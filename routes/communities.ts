import { zValidator } from "@hono/zod-validator";
import { createInsertSchema } from "drizzle-zod";
import { Hono, type Context } from "hono";
import { communities as communitiesTable } from "../schemas/communities";
import { mightFail } from "might-fail";
import { db } from "../db";
import { HTTPException } from "hono/http-exception";
import { assertIsParsableInt, optionalUser, requireUser } from "./posts";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { communityUsers as communityUsersTable } from "../schemas/communityusers";
import z from "zod";
import { users as usersTable } from "../schemas/users";
import { LRUCache } from "../cache";
import { deleteImageFromS3 } from "./images";

// Cache up to 500 community records for 5 minutes
const communityCache = new LRUCache<
  string,
  typeof communitiesTable.$inferSelect
>(500, 5 * 60 * 1000);

function isHostedImageUrl(url: string) {
  const base = process.env.AWS_CLOUDFRONT_URL;
  return !!base && url.startsWith(`${base}/`);
}

function isUniqueViolation(error: unknown) {
  const e = error as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}

// Loads a community (cache first) and enforces the private-community rule.
// Used by every read endpoint so they can't drift apart.
async function getVisibleCommunity(c: Context, communityId: string) {
  const user = optionalUser(c);
  let community = communityCache.get(communityId);
  if (!community) {
    const { result, error } = await mightFail(
      db
        .select()
        .from(communitiesTable)
        .where(eq(communitiesTable.communityId, communityId))
        .limit(1),
    );
    if (error) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching community",
        cause: error,
      });
    }
    if (!result[0]) {
      throw new HTTPException(404, { message: "Community not found" });
    }
    community = result[0];
    communityCache.set(communityId, community);
  }
  if (community.visibility === "private") {
    if (!user) {
      throw new HTTPException(403, { message: "This community is private" });
    }
    const { result: membership, error: membershipError } = await mightFail(
      db
        .select({ id: communityUsersTable.communityUserId })
        .from(communityUsersTable)
        .where(
          and(
            eq(communityUsersTable.communityId, communityId),
            eq(communityUsersTable.userId, user.id),
            eq(communityUsersTable.status, "active"),
          ),
        )
        .limit(1),
    );
    if (membershipError) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching community",
        cause: membershipError,
      });
    }
    if (membership.length === 0) {
      throw new HTTPException(403, { message: "This community is private" });
    }
  }
  return community;
}

const visibilitySchema = z.enum(["public", "restricted", "private"]);
const descriptionSchema = z
  .string()
  .max(500, "Description must be 500 characters or fewer");
const optionalImageSchema = z
  .string()
  .refine(
    (url) => url === "" || isHostedImageUrl(url),
    "Image must be uploaded through Capyverse",
  );

const createCommunitySchema = z.object({
  communityId: z
    .string()
    .regex(
      /^[A-Za-z0-9_-]{3,32}$/,
      "Community names must be 3-32 characters: letters, numbers, underscores or hyphens",
    ),
  description: descriptionSchema,
  category: z.string().optional(),
  visibility: visibilitySchema.default("public"),
  mature: z.boolean().optional(),
  icon: optionalImageSchema.optional(),
  banner: optionalImageSchema.optional(),
});

const updateIconSchema = z.object({
  communityId: z.string(),
  icon: z
    .string()
    .refine(isHostedImageUrl, "Image must be uploaded through Capyverse"),
});

const updateDescriptionSchema = z.object({
  communityId: z.string(),
  description: descriptionSchema,
});

const updateSettingsSchema = z.object({
  communityId: z.string(),
  description: descriptionSchema,
  visibility: visibilitySchema,
  mature: z.boolean(),
});

const joinCommunitySchema = z.object({
  communityId: z.string(),
});

const updateVisibilitySchema = z.object({
  communityId: z.string(),
  visibility: visibilitySchema,
});

const updateMatureSchema = z.object({
  communityId: z.string(),
  mature: z.boolean(),
});

const inviteModeratorSchema = z.object({
  communityId: z.string(),
  username: z.string().min(1).max(32),
});

async function requireModerator(c: Context, communityId: string) {
  const decodedUser = requireUser(c);
  const { result, error } = await mightFail(
    db
      .select({ communityUserId: communityUsersTable.communityUserId })
      .from(communityUsersTable)
      .where(
        and(
          eq(communityUsersTable.communityId, communityId),
          eq(communityUsersTable.userId, decodedUser.id),
          eq(communityUsersTable.role, "moderator"),
          eq(communityUsersTable.status, "active"),
        ),
      )
      .limit(1),
  );
  if (error) {
    throw new HTTPException(500, { message: "Error checking permissions" });
  }
  if (result.length === 0) {
    throw new HTTPException(403, { message: "Forbidden" });
  }
  return decodedUser;
}

export const communitiesRouter = new Hono()
  .post("/", zValidator("json", createCommunitySchema), async (c) => {
    const decodedUser = requireUser(c);
    const values = c.req.valid("json");
    const { result: community, error } = await mightFail(
      db.transaction(async (tx) => {
        const [created] = await tx
          .insert(communitiesTable)
          .values({
            communityId: values.communityId,
            description: values.description,
            category: values.category,
            visibility: values.visibility,
            mature: values.mature,
            icon: values.icon || null,
            banner: values.banner || null,
          })
          .returning();
        await tx.insert(communityUsersTable).values({
          userId: decodedUser.id,
          communityId: values.communityId,
          role: "moderator",
        });
        return created!;
      }),
    );
    if (error) {
      if (isUniqueViolation(error)) {
        throw new HTTPException(409, {
          message: "Community ID already exists",
        });
      }
      console.error("Error while creating community", error);
      throw new HTTPException(500, {
        message: "Error while creating community",
        cause: error,
      });
    }
    communityCache.set(community.communityId, community);
    return c.json({ communityResult: community }, 200);
  })
  .get("/", async (c) => {
    const PAGE_SIZE = 50;
    const cursor = c.req.query("cursor"); // last communityId seen
    const cursorWhere = cursor
      ? sql`${communitiesTable.communityId} > ${cursor}`
      : undefined;
    const { result: communities, error: communitiesError } = await mightFail(
      db
        .select()
        .from(communitiesTable)
        .where(
          cursorWhere
            ? sql`${cursorWhere} AND ${ne(communitiesTable.visibility, "private")}`
            : ne(communitiesTable.visibility, "private"),
        )
        .orderBy(asc(communitiesTable.communityId))
        .limit(PAGE_SIZE + 1),
    );
    if (communitiesError) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching communities",
        cause: communitiesError,
      });
    }
    const hasNextPage = communities.length > PAGE_SIZE;
    const pageItems = hasNextPage
      ? communities.slice(0, PAGE_SIZE)
      : communities;
    const last = pageItems.at(-1);
    return c.json({
      communities: pageItems,
      nextCursor: hasNextPage ? last!.communityId : null,
    });
  })
  .get("/user/:userId", async (c) => {
    const userId = c.req.param("userId");
    const isSelf = optionalUser(c)?.id === userId;
    const { result: userCommunitiesResult, error: userCommunitiesError } =
      await mightFail(
        db
          .select({
            communityId: communitiesTable.communityId,
            icon: communitiesTable.icon,
            description: communitiesTable.description,
            status: communitiesTable.status,
            createdAt: communitiesTable.createdAt,
            role: communityUsersTable.role,
          })
          .from(communityUsersTable)
          .innerJoin(
            communitiesTable,
            eq(communityUsersTable.communityId, communitiesTable.communityId),
          )
          .where(
            isSelf
              ? eq(communityUsersTable.userId, userId)
              : and(
                  eq(communityUsersTable.userId, userId),
                  ne(communitiesTable.visibility, "private"),
                ),
          )
          .orderBy(desc(communityUsersTable.createdAt)),
      );
    if (userCommunitiesError) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching user communities",
        cause: userCommunitiesError,
      });
    }
    return c.json({
      communities: userCommunitiesResult,
    });
  })
  .get("/moderators/:communityId", async (c) => {
    const { communityId } = c.req.param();
    await getVisibleCommunity(c, communityId);
    const limit = Math.min(Number(c.req.query("limit") ?? 50), 100);
    const cursorCommunityUserId = c.req.query("cursorCommunityUserId");
    const { result: moderatorsQueryResult, error: moderatorsQueryError } =
      await mightFail(
        db
          .select({
            communityUserId: communityUsersTable.communityUserId,
            communityId: communityUsersTable.communityId,
            role: communityUsersTable.role,
            status: communityUsersTable.status,
            createdAt: communityUsersTable.createdAt,
            username: usersTable.username,
            profilePic: usersTable.profilePic,
          })
          .from(communityUsersTable)
          .innerJoin(
            usersTable,
            eq(communityUsersTable.userId, usersTable.userId),
          )
          .where(
            cursorCommunityUserId
              ? and(
                  eq(communityUsersTable.communityId, communityId),
                  eq(communityUsersTable.role, "moderator"),
                  sql`${communityUsersTable.communityUserId} < ${Number(cursorCommunityUserId)}`,
                )
              : and(
                  eq(communityUsersTable.communityId, communityId),
                  eq(communityUsersTable.role, "moderator"),
                ),
          )
          .orderBy(desc(communityUsersTable.communityUserId))
          .limit(limit + 1),
      );
    if (moderatorsQueryError) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching moderators",
        cause: moderatorsQueryError,
      });
    }
    const hasNextPage = moderatorsQueryResult.length > limit;
    const pageItems = hasNextPage
      ? moderatorsQueryResult.slice(0, limit)
      : moderatorsQueryResult;
    const last = pageItems.at(-1);
    return c.json({
      moderators: pageItems,
      nextCursor: hasNextPage
        ? { communityUserId: last!.communityUserId }
        : null,
    });
  })
  .get("/members/:communityId", async (c) => {
    const { communityId } = c.req.param();
    await getVisibleCommunity(c, communityId);
    const limit = Math.min(Number(c.req.query("limit") ?? 50), 100);
    const cursorCommunityUserId = c.req.query("cursorCommunityUserId");
    const { result: membersQueryResult, error: membersQueryError } =
      await mightFail(
        db
          .select({
            communityUserId: communityUsersTable.communityUserId,
            communityId: communityUsersTable.communityId,
            role: communityUsersTable.role,
            status: communityUsersTable.status,
            createdAt: communityUsersTable.createdAt,
            username: usersTable.username,
            profilePic: usersTable.profilePic,
          })
          .from(communityUsersTable)
          .innerJoin(
            usersTable,
            eq(communityUsersTable.userId, usersTable.userId),
          )
          .where(
            cursorCommunityUserId
              ? and(
                  eq(communityUsersTable.communityId, communityId),
                  eq(communityUsersTable.role, "member"),
                  sql`${communityUsersTable.communityUserId} < ${Number(cursorCommunityUserId)}`,
                )
              : and(
                  eq(communityUsersTable.communityId, communityId),
                  eq(communityUsersTable.role, "member"),
                ),
          )
          .orderBy(desc(communityUsersTable.communityUserId))
          .limit(limit + 1),
      );
    if (membersQueryError) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching members",
        cause: membersQueryError,
      });
    }
    const hasNextPage = membersQueryResult.length > limit;
    const pageItems = hasNextPage
      ? membersQueryResult.slice(0, limit)
      : membersQueryResult;
    const last = pageItems.at(-1);
    return c.json({
      members: pageItems,
      nextCursor: hasNextPage
        ? { communityUserId: last!.communityUserId }
        : null,
    });
  })
  .get("/:communityId", async (c) => {
    const community = await getVisibleCommunity(c, c.req.param("communityId"));
    return c.json({ community });
  })
  .post("/update/icon", zValidator("json", updateIconSchema), async (c) => {
    const updateValues = c.req.valid("json");
    await requireModerator(c, updateValues.communityId);
    const previous = await getVisibleCommunity(c, updateValues.communityId);
    const { error: queryError, result: newCommunityResult } = await mightFail(
      db
        .update(communitiesTable)
        .set({ icon: updateValues.icon })
        .where(eq(communitiesTable.communityId, updateValues.communityId))
        .returning(),
    );
    if (queryError) {
      throw new HTTPException(500, {
        message: "Error updating communities table",
        cause: queryError,
      });
    }
    communityCache.set(updateValues.communityId, newCommunityResult[0]!);
    if (
      previous.icon &&
      previous.icon !== updateValues.icon &&
      isHostedImageUrl(previous.icon)
    ) {
      void deleteImageFromS3(previous.icon);
    }
    return c.json({ newCommunity: newCommunityResult[0] }, 200);
  })
  .post(
    "/update/description",
    zValidator("json", updateDescriptionSchema),
    async (c) => {
      const updateValues = c.req.valid("json");
      await requireModerator(c, updateValues.communityId);
      const { error: queryError, result: newCommunityResult } = await mightFail(
        db
          .update(communitiesTable)
          .set({ description: updateValues.description })
          .where(eq(communitiesTable.communityId, updateValues.communityId))
          .returning(),
      );
      if (queryError) {
        throw new HTTPException(500, {
          message: "Error updating communities table",
          cause: queryError,
        });
      }
      communityCache.set(updateValues.communityId, newCommunityResult[0]!);
      return c.json({ newCommunity: newCommunityResult[0] }, 200);
    },
  )
  .post(
    "/update/settings",
    zValidator("json", updateSettingsSchema),
    async (c) => {
      const updateValues = c.req.valid("json");
      await requireModerator(c, updateValues.communityId);
      const { error: queryError, result: newCommunityResult } = await mightFail(
        db
          .update(communitiesTable)
          .set({
            description: updateValues.description,
            visibility: updateValues.visibility,
            mature: updateValues.mature,
          })
          .where(eq(communitiesTable.communityId, updateValues.communityId))
          .returning(),
      );
      if (queryError) {
        throw new HTTPException(500, {
          message: "Error updating communities table",
          cause: queryError,
        });
      }
      communityCache.set(updateValues.communityId, newCommunityResult[0]!);
      return c.json({ newCommunity: newCommunityResult[0] }, 200);
    },
  )
  .post("/join", zValidator("json", joinCommunitySchema), async (c) => {
    const decodedUser = requireUser(c);
    const insertValues = c.req.valid("json");
    const { result: target, error: targetError } = await mightFail(
      db
        .select({ visibility: communitiesTable.visibility })
        .from(communitiesTable)
        .where(eq(communitiesTable.communityId, insertValues.communityId))
        .limit(1),
    );
    if (targetError) {
      throw new HTTPException(500, { message: "Error fetching community" });
    }
    if (!target[0]) {
      throw new HTTPException(404, { message: "Community not found" });
    }
    if (target[0].visibility === "private") {
      throw new HTTPException(403, { message: "This community is private" });
    }
    const { result: communitiesQueryResult, error: communitiesQueryError } =
      await mightFail(
        db
          .select()
          .from(communityUsersTable)
          .where(
            and(
              eq(communityUsersTable.communityId, insertValues.communityId),
              eq(communityUsersTable.userId, decodedUser.id),
            ),
          ),
      );
    if (communitiesQueryError) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching community user",
        cause: communitiesQueryError,
      });
    }
    if (communitiesQueryResult.length > 0)
      throw new HTTPException(409, {
        message: "User is already in community",
        cause: Error(),
      });
    const {
      error: communityUserInsertError,
      result: communityUserInsertResult,
    } = await mightFail(
      db
        .insert(communityUsersTable)
        .values({ ...insertValues, userId: decodedUser.id })
        .onConflictDoNothing()
        .returning(),
    );
    if (communityUserInsertError) {
      console.error("Error while creating community user");
      console.error(communityUserInsertError);
      throw new HTTPException(500, {
        message: "Error while creating community user",
        cause: communityUserInsertError,
      });
    }
    if (!communityUserInsertResult[0]) {
      throw new HTTPException(409, { message: "User is already in community" });
    }
    return c.json({ communityResult: communityUserInsertResult[0] }, 200);
  })
  .post("/leave", zValidator("json", joinCommunitySchema), async (c) => {
    const decodedUser = requireUser(c);
    const { communityId } = c.req.valid("json");
    const { result: activeMods, error: modsError } = await mightFail(
      db
        .select({ userId: communityUsersTable.userId })
        .from(communityUsersTable)
        .where(
          and(
            eq(communityUsersTable.communityId, communityId),
            eq(communityUsersTable.role, "moderator"),
            eq(communityUsersTable.status, "active"),
          ),
        )
        .limit(2),
    );
    if (modsError) {
      throw new HTTPException(500, {
        message: "Error checking moderators",
        cause: modsError,
      });
    }
    if (activeMods.length === 1 && activeMods[0]!.userId === decodedUser.id) {
      throw new HTTPException(409, {
        message:
          "You're the only moderator. Invite another moderator before leaving.",
      });
    }
    const { error: deleteError, result: deleteResult } = await mightFail(
      db
        .delete(communityUsersTable)
        .where(
          and(
            eq(communityUsersTable.communityId, communityId),
            eq(communityUsersTable.userId, decodedUser.id),
          ),
        )
        .returning(),
    );
    if (deleteError) {
      console.error("Error while leaving community", deleteError);
      throw new HTTPException(500, {
        message: "Error while leaving community",
        cause: deleteError,
      });
    }
    if (deleteResult.length === 0) {
      throw new HTTPException(404, {
        message: "You are not a member of this community",
      });
    }
    return c.json({ communityResult: deleteResult[0] }, 200);
  })
  .post(
    "/update/visibility",
    zValidator("json", updateVisibilitySchema),
    async (c) => {
      const updateValues = c.req.valid("json");
      await requireModerator(c, updateValues.communityId);
      const { error: queryError, result: newCommunityResult } = await mightFail(
        db
          .update(communitiesTable)
          .set({ visibility: updateValues.visibility })
          .where(eq(communitiesTable.communityId, updateValues.communityId))
          .returning(),
      );
      if (queryError) {
        throw new HTTPException(500, {
          message: "Error updating community visibility",
          cause: queryError,
        });
      }
      communityCache.set(updateValues.communityId, newCommunityResult[0]!);
      return c.json({ newCommunity: newCommunityResult[0] }, 200);
    },
  )
  .post("/update/mature", zValidator("json", updateMatureSchema), async (c) => {
    const updateValues = c.req.valid("json");
    await requireModerator(c, updateValues.communityId);
    const { error: queryError, result: newCommunityResult } = await mightFail(
      db
        .update(communitiesTable)
        .set({ mature: updateValues.mature })
        .where(eq(communitiesTable.communityId, updateValues.communityId))
        .returning(),
    );
    if (queryError) {
      throw new HTTPException(500, {
        message: "Error updating community mature",
        cause: queryError,
      });
    }
    communityCache.set(updateValues.communityId, newCommunityResult[0]!);
    return c.json({ newCommunity: newCommunityResult[0] }, 200);
  })
  .post(
    "/moderators/invite",
    zValidator("json", inviteModeratorSchema),
    async (c) => {
      const insertValues = c.req.valid("json");
      await requireModerator(c, insertValues.communityId);
      const { result: targetUsers, error: targetUserError } = await mightFail(
        db
          .select({ userId: usersTable.userId })
          .from(usersTable)
          .where(eq(usersTable.username, insertValues.username))
          .limit(1),
      );
      if (targetUserError) {
        throw new HTTPException(500, {
          message: "Error looking up user",
          cause: targetUserError,
        });
      }
      if (targetUsers.length === 0) {
        throw new HTTPException(404, { message: "User not found" });
      }
      const targetUserId = targetUsers[0]!.userId;
      const { result: existingMembership, error: membershipError } =
        await mightFail(
          db
            .select({ communityUserId: communityUsersTable.communityUserId })
            .from(communityUsersTable)
            .where(
              and(
                eq(communityUsersTable.communityId, insertValues.communityId),
                eq(communityUsersTable.userId, targetUserId),
              ),
            )
            .limit(1),
        );
      if (membershipError) {
        throw new HTTPException(500, {
          message: "Error checking community membership",
          cause: membershipError,
        });
      }
      if (existingMembership.length > 0) {
        throw new HTTPException(409, {
          message: "User is already in this community",
        });
      }
      const {
        error: communityUserInsertError,
        result: communityUserInsertResult,
      } = await mightFail(
        db
          .insert(communityUsersTable)
          .values({
            communityId: insertValues.communityId,
            userId: targetUserId,
            role: "moderator",
          })
          .returning(),
      );
      if (communityUserInsertError) {
        throw new HTTPException(500, {
          message: "Error while inviting moderator",
          cause: communityUserInsertError,
        });
      }
      if (!communityUserInsertResult[0]) {
        throw new HTTPException(409, {
          message: "User is already in this community",
        });
      }
      return c.json({ communityResult: communityUserInsertResult[0] }, 200);
    },
  );
