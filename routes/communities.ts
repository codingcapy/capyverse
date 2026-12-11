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

// Cache up to 500 community records for 5 minutes
const communityCache = new LRUCache<
  string,
  typeof communitiesTable.$inferSelect
>(500, 5 * 60 * 1000);

const createCommunitySchema = z.object({
  communityId: z.string(),
  description: z.string(),
  category: z.string().optional(),
  visibility: z.string().optional(),
  mature: z.boolean().optional(),
  icon: z.string().optional(),
  banner: z.string().optional(),
});

const updateIconSchema = z.object({
  communityId: z.string(),
  icon: z.string(),
});

const updateDescriptionSchema = z.object({
  communityId: z.string(),
  description: z.string(),
});

const updateSettingsSchema = z.object({
  communityId: z.string(),
  description: z.string(),
  visibility: z.string(),
  mature: z.boolean(),
});

const joinCommunitySchema = z.object({
  communityId: z.string(),
});

const updateVisibilitySchema = z.object({
  communityId: z.string(),
  visibility: z.string(),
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
    const insertValues = c.req.valid("json");
    const { result: communitiesQueryResult, error: communitiesQueryError } =
      await mightFail(
        db
          .select()
          .from(communitiesTable)
          .where(eq(communitiesTable.communityId, insertValues.communityId)),
      );
    if (communitiesQueryError) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching community",
        cause: communitiesQueryError,
      });
    }
    if (communitiesQueryResult.length > 0)
      throw new HTTPException(409, {
        message: "Community ID already exists",
        cause: Error(),
      });
    const { error: communityInsertError, result: communityInsertResult } =
      await mightFail(
        db
          .insert(communitiesTable)
          .values({
            communityId: insertValues.communityId,
            description: insertValues.description,
            category: insertValues.category,
            visibility: insertValues.visibility,
            mature: insertValues.mature,
            icon: insertValues.icon,
            banner: insertValues.banner,
          })
          .returning(),
      );
    if (communityInsertError) {
      console.error("Error while creating community");
      console.error(communityInsertError);
      throw new HTTPException(500, {
        message: "Error while creating community",
        cause: communityInsertError,
      });
    }
    const {
      error: communityUserInsertError,
      result: communityUserInsertResult,
    } = await mightFail(
      db
        .insert(communityUsersTable)
        .values({
          userId: decodedUser.id,
          communityId: insertValues.communityId,
          role: "moderator",
        })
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
    return c.json({ communityResult: communityInsertResult[0] }, 200);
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
    const { result: userCommunitiesResult, error: userCommunitiesError } =
      await mightFail(
        db
          .select({
            communityId: communitiesTable.communityId,
            icon: communitiesTable.icon,
            description: communitiesTable.description,
            status: communitiesTable.status,
            createdAt: communitiesTable.createdAt,
          })
          .from(communityUsersTable)
          .innerJoin(
            communitiesTable,
            eq(communityUsersTable.communityId, communitiesTable.communityId),
          )
          .where(eq(communityUsersTable.userId, userId))
          .orderBy(desc(communityUsersTable.createdAt)),
      );
    if (userCommunitiesError) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching saved posts",
        cause: userCommunitiesError,
      });
    }
    return c.json({
      communities: userCommunitiesResult,
    });
  })
  .get("/moderators/:communityId", async (c) => {
    const { communityId } = c.req.param();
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
    const { communityId } = c.req.param();
    const user = optionalUser(c);

    const cached = communityCache.get(communityId);
    if (cached) {
      if (cached.visibility === "private") {
        if (!user) {
          throw new HTTPException(403, {
            message: "This community is private",
          });
        }
        const { result: membershipQueryResult, error: membershipQueryError } =
          await mightFail(
            db
              .select()
              .from(communityUsersTable)
              .where(
                and(
                  eq(communityUsersTable.communityId, communityId),
                  eq(communityUsersTable.userId, user.id),
                  eq(communityUsersTable.status, "active"),
                ),
              ),
          );
        if (membershipQueryError)
          throw new HTTPException(500, {
            message: "Error occurred when fetching community",
            cause: membershipQueryError,
          });
        if (membershipQueryResult.length === 0)
          throw new HTTPException(403, {
            message: "This community is private",
          });
      }
      return c.json({ community: cached });
    }

    const { result: communitiesQueryResult, error: communitiesQueryError } =
      await mightFail(
        db
          .select()
          .from(communitiesTable)
          .where(eq(communitiesTable.communityId, communityId)),
      );
    if (communitiesQueryError) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching community",
        cause: communitiesQueryError,
      });
    }
    if (communitiesQueryResult.length === 0) {
      throw new HTTPException(404, {
        message: "Community not found",
      });
    }
    if (communitiesQueryResult[0]?.visibility === "private") {
      if (!user) {
        throw new HTTPException(403, {
          message: "This community is private",
        });
      }
      const { result: membershipQueryResult, error: membershipQueryError } =
        await mightFail(
          db
            .select()
            .from(communityUsersTable)
            .where(
              and(
                eq(communityUsersTable.communityId, communityId),
                eq(communityUsersTable.userId, user.id),
                eq(communityUsersTable.status, "active"),
              ),
            ),
        );
      if (membershipQueryError)
        throw new HTTPException(500, {
          message: "Error occurred when fetching community",
          cause: membershipQueryError,
        });
      if (membershipQueryResult.length === 0)
        throw new HTTPException(403, {
          message: "This community is private",
        });
    }
    communityCache.set(communityId, communitiesQueryResult[0]!);
    return c.json({
      community: communitiesQueryResult[0],
    });
  })
  .post("/update/icon", zValidator("json", updateIconSchema), async (c) => {
    const updateValues = c.req.valid("json");
    await requireModerator(c, updateValues.communityId);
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
    return c.json({ communityResult: communityUserInsertResult[0] }, 200);
  })
  .post("/leave", zValidator("json", joinCommunitySchema), async (c) => {
    const decodedUser = requireUser(c);
    const insertValues = c.req.valid("json");
    const {
      error: communityUserDeleteError,
      result: communityUserDeleteResult,
    } = await mightFail(
      db
        .delete(communityUsersTable)
        .where(
          and(
            eq(communityUsersTable.communityId, insertValues.communityId),
            eq(communityUsersTable.userId, decodedUser.id),
          ),
        )
        .returning(),
    );
    if (communityUserDeleteError) {
      console.log("Error while creating community user");
      console.log(communityUserDeleteError);
      throw new HTTPException(500, {
        message: "Error while creating community user",
        cause: communityUserDeleteError,
      });
    }
    return c.json({ communityResult: communityUserDeleteResult[0] }, 200);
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
      return c.json({ communityResult: communityUserInsertResult[0] }, 200);
    },
  );
