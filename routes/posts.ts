import { zValidator } from "@hono/zod-validator";
import { createInsertSchema } from "drizzle-zod";
import { Hono, type Context } from "hono";
import { posts as postsTable } from "../schemas/posts";
import { users as usersTable } from "../schemas/users";
import { images as imagesTable } from "../schemas/images";
import { mightFail, mightFailSync } from "might-fail";
import { db } from "../db";
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  sql,
  or,
  lt,
} from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { deleteImageFromS3 } from "./images";
import { savedPosts as savedPostsTable } from "../schemas/savedPosts";
import jwt from "jsonwebtoken";
import { communities as communitiesTable } from "../schemas/communities";
import { communityUsers as communityUsersTable } from "../schemas/communityusers";
import { comments as commentsTable } from "../schemas/comments";

const deletePostSchema = z.object({
  postId: z.number(),
});

const updatePostSchema = z.object({
  postId: z.number(),
  content: z.string(),
});

const savePostSchema = z.object({
  postId: z.number(),
});

export function assertIsParsableInt(id: string): number {
  const { result: parsedId, error: parseIdError } = mightFailSync(() =>
    z.coerce.number().int().parse(id),
  );
  if (parseIdError) {
    throw new HTTPException(400, {
      message: `Id ${id} cannot be parsed into a number.`,
      cause: parseIdError,
    });
  }
  return parsedId;
}

export function requireUser(c: Context) {
  const authHeader = c.req.header("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    throw new HTTPException(401, { message: "Unauthorized" });
  }
  try {
    return jwt.verify(authHeader.split(" ")[1]!, process.env.JWT_SECRET!) as {
      id: string;
    };
  } catch {
    throw new HTTPException(401, { message: "Invalid token" });
  }
}

export function optionalUser(c: Context) {
  const authHeader = c.req.header("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return null;
  }
  try {
    return jwt.verify(authHeader.split(" ")[1]!, process.env.JWT_SECRET!) as {
      id: string;
    };
  } catch {
    return null;
  }
}

export const membershipOn = (userId?: string) =>
  and(
    eq(communityUsersTable.communityId, postsTable.communityId),
    userId ? eq(communityUsersTable.userId, userId) : sql`false`,
    eq(communityUsersTable.status, "active"),
  );

export const visiblePost = () =>
  or(
    isNull(postsTable.communityId),
    ne(communitiesTable.visibility, "private"),
    isNotNull(communityUsersTable.userId),
  );

async function assertCanPostIn(communityId: string, userId: string) {
  const { result, error } = await mightFail(
    db
      .select({
        visibility: communitiesTable.visibility,
        memberUserId: communityUsersTable.userId,
      })
      .from(communitiesTable)
      .leftJoin(
        communityUsersTable,
        and(
          eq(communityUsersTable.communityId, communitiesTable.communityId),
          eq(communityUsersTable.userId, userId),
          eq(communityUsersTable.status, "active"),
        ),
      )
      .where(eq(communitiesTable.communityId, communityId))
      .limit(1),
  );
  if (error) {
    throw new HTTPException(500, { message: "Error checking membership" });
  }
  const community = result[0];
  if (!community) {
    throw new HTTPException(404, { message: "Community not found" });
  }
  if (community.visibility === "private" && !community.memberUserId) {
    throw new HTTPException(403, { message: "This community is private" });
  }
}

async function batchEnrichPosts(postIds: number[], userIds: string[]) {
  const [
    { result: commentCounts, error: commentCountsError },
    { result: firstImages, error: firstImagesError },
    { result: postUsers, error: postUsersError },
  ] = await Promise.all([
    mightFail(
      db
        .select({
          postId: commentsTable.postId,
          count: sql<number>`count(*)`,
        })
        .from(commentsTable)
        .where(inArray(commentsTable.postId, postIds))
        .groupBy(commentsTable.postId),
    ),
    mightFail(
      db
        .select({
          postId: imagesTable.postId,
          imageUrl: imagesTable.imageUrl,
        })
        .from(imagesTable)
        .where(
          and(
            inArray(imagesTable.postId, postIds),
            eq(imagesTable.posted, true),
          ),
        )
        .orderBy(imagesTable.postId, imagesTable.imageId),
    ),
    mightFail(
      db
        .select({
          userId: usersTable.userId,
          username: usersTable.username,
          profilePic: usersTable.profilePic,
        })
        .from(usersTable)
        .where(inArray(usersTable.userId, userIds)),
    ),
  ]);
  if (commentCountsError || firstImagesError || postUsersError) {
    throw new HTTPException(500, { message: "Error enriching posts" });
  }
  const commentCountMap = new Map(
    commentCounts.map((r) => [r.postId, Number(r.count)]),
  );
  const firstImageMap = new Map<number, string | null>();
  for (const img of firstImages) {
    if (img.postId !== null && !firstImageMap.has(img.postId)) {
      firstImageMap.set(img.postId, img.imageUrl);
    }
  }
  const userMap = new Map(postUsers.map((u) => [u.userId, u]));
  return { commentCountMap, firstImageMap, userMap };
}

export const postsRouter = new Hono()
  .post(
    "/",
    zValidator(
      "json",
      createInsertSchema(postsTable).omit({
        userId: true,
        postId: true,
        status: true,
        score: true,
        createdAt: true,
      }),
    ),
    async (c) => {
      const decodedUser = requireUser(c);
      const insertValues = c.req.valid("json");
      if (insertValues.content && insertValues.content.length > 10000)
        throw new HTTPException(400, {
          message: "Post content length exceeds max char limit",
          cause: Error(),
        });
      if (insertValues.title && insertValues.title.length > 400)
        throw new HTTPException(400, {
          message: "Post title length exceeds max char limit",
          cause: Error(),
        });
      if (insertValues.communityId)
        await assertCanPostIn(insertValues.communityId, decodedUser.id);
      const { error: postInsertError, result: postInsertResult } =
        await mightFail(
          db
            .insert(postsTable)
            .values({ ...insertValues, userId: decodedUser.id })
            .returning(),
        );
      if (postInsertError) {
        console.log("Error while creating post");
        console.log(postInsertError);
        throw new HTTPException(500, {
          message: "Error while creating post",
          cause: postInsertError,
        });
      }
      const { error: imageUpdateError, result: imageUpdateResult } =
        await mightFail(
          db
            .update(imagesTable)
            .set({
              postId: postInsertResult[0] && postInsertResult[0].postId,
              posted: true,
            })
            .where(
              and(
                eq(imagesTable.userId, decodedUser.id),
                eq(imagesTable.posted, false),
              ),
            )
            .returning(),
        );
      if (imageUpdateError) {
        console.log("Error while updating image");
        throw new HTTPException(500, {
          message: "Error while updating image",
          cause: imageUpdateResult,
        });
      }
      return c.json({ postResult: postInsertResult[0] }, 200);
    },
  )
  .get("/", async (c) => {
    const user = optionalUser(c);
    const limit = Math.min(Number(c.req.query("limit") ?? 10), 50);
    const cursorPostId = c.req.query("cursorPostId");
    const cursorWhere = cursorPostId
      ? sql`${postsTable.postId} < ${Number(cursorPostId)}`
      : undefined;
    const visibilityFilter = or(
      isNull(postsTable.communityId),
      ne(communitiesTable.visibility, "private"),
      isNotNull(communityUsersTable.userId),
    );
    const { result, error } = await mightFail(
      db
        .select({
          post: postsTable,
          communityIcon: communitiesTable.icon,
        })
        .from(postsTable)
        .leftJoin(
          communitiesTable,
          eq(postsTable.communityId, communitiesTable.communityId),
        )
        .leftJoin(
          communityUsersTable,
          and(
            eq(communityUsersTable.communityId, postsTable.communityId),
            user ? eq(communityUsersTable.userId, user.id) : sql`false`,
            eq(communityUsersTable.status, "active"),
          ),
        )
        .where(
          cursorWhere ? and(cursorWhere, visibilityFilter) : visibilityFilter,
        )
        .orderBy(desc(postsTable.postId))
        .limit(limit + 1),
    );
    if (error) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching posts",
        cause: error,
      });
    }
    const hasNextPage = result.length > limit;
    const pageItems = hasNextPage ? result.slice(0, limit) : result;
    const last = pageItems.at(-1);
    if (pageItems.length === 0) {
      return c.json({ posts: [], nextCursor: null });
    }
    const postIds = pageItems.map((r) => r.post.postId);
    const userIds = [...new Set(pageItems.map((r) => r.post.userId))];
    const { commentCountMap, firstImageMap, userMap } = await batchEnrichPosts(
      postIds,
      userIds,
    );
    return c.json({
      posts: pageItems.map((row) => ({
        ...row.post,
        communityIcon: row.communityIcon ?? null,
        posterUsername: userMap.get(row.post.userId)?.username ?? null,
        posterProfilePic: userMap.get(row.post.userId)?.profilePic ?? null,
        commentCount: commentCountMap.get(row.post.postId) ?? 0,
        firstImageUrl: firstImageMap.get(row.post.postId) ?? null,
      })),
      nextCursor: hasNextPage ? { postId: last!.post.postId } : null,
    });
  })
  .get("/popular", async (c) => {
    const user = optionalUser(c);
    const limit = Math.min(Number(c.req.query("limit") ?? 10), 50);
    const cursorScore = c.req.query("cursorScore");
    const cursorPostId = c.req.query("cursorPostId");
    const cursorWhere =
      cursorScore && cursorPostId
        ? or(
            sql`${postsTable.score} < ${Number(cursorScore)}`,
            and(
              sql`${postsTable.score} = ${Number(cursorScore)}`,
              sql`${postsTable.postId} < ${Number(cursorPostId)}`,
            ),
          )
        : undefined;
    const visibilityFilter = or(
      isNull(postsTable.communityId),
      ne(communitiesTable.visibility, "private"),
      isNotNull(communityUsersTable.userId),
    );
    const { result, error } = await mightFail(
      db
        .select({
          post: postsTable,
          communityIcon: communitiesTable.icon,
        })
        .from(postsTable)
        .leftJoin(
          communitiesTable,
          eq(postsTable.communityId, communitiesTable.communityId),
        )
        .leftJoin(
          communityUsersTable,
          and(
            eq(communityUsersTable.communityId, postsTable.communityId),
            user ? eq(communityUsersTable.userId, user.id) : sql`false`,
            eq(communityUsersTable.status, "active"),
          ),
        )
        .where(
          cursorWhere ? and(cursorWhere, visibilityFilter) : visibilityFilter,
        )
        .orderBy(desc(postsTable.score), desc(postsTable.postId))
        .limit(limit + 1),
    );
    if (error) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching popular posts",
        cause: error,
      });
    }
    const hasNextPage = result.length > limit;
    const pageItems = hasNextPage ? result.slice(0, limit) : result;
    const last = pageItems.at(-1);
    if (pageItems.length === 0) {
      return c.json({ posts: [], nextCursor: null });
    }
    const postIds = pageItems.map((r) => r.post.postId);
    const userIds = [...new Set(pageItems.map((r) => r.post.userId))];
    const { commentCountMap, firstImageMap, userMap } = await batchEnrichPosts(
      postIds,
      userIds,
    );
    return c.json({
      posts: pageItems.map((row) => ({
        ...row.post,
        communityIcon: row.communityIcon ?? null,
        posterUsername: userMap.get(row.post.userId)?.username ?? null,
        posterProfilePic: userMap.get(row.post.userId)?.profilePic ?? null,
        commentCount: commentCountMap.get(row.post.postId) ?? 0,
        firstImageUrl: firstImageMap.get(row.post.postId) ?? null,
      })),
      nextCursor: hasNextPage
        ? {
            score: last!.post.score,
            createdAt: last!.post.createdAt,
            postId: last!.post.postId,
          }
        : null,
    });
  })
  .get("/user/:userId", async (c) => {
    const viewer = optionalUser(c);
    const userId = c.req.param("userId");
    const limit = Math.min(Number(c.req.query("limit") ?? 20), 50);
    const cursorPostId = c.req.query("cursorPostId");
    const cursorWhere = cursorPostId
      ? sql`${postsTable.postId} < ${Number(cursorPostId)}`
      : undefined;
    const { result: postsQueryResult, error: postsQueryError } =
      await mightFail(
        db
          .select({
            post: postsTable,
            communityIcon: communitiesTable.icon,
          })
          .from(postsTable)
          .leftJoin(
            communitiesTable,
            eq(postsTable.communityId, communitiesTable.communityId),
          )
          .leftJoin(communityUsersTable, membershipOn(viewer?.id))
          .where(and(cursorWhere, eq(postsTable.userId, userId), visiblePost()))
          .orderBy(desc(postsTable.postId))
          .limit(limit + 1),
      );
    if (postsQueryError) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching posts by user id",
        cause: postsQueryError,
      });
    }
    const hasNextPage = postsQueryResult.length > limit;
    const pageItems = hasNextPage
      ? postsQueryResult.slice(0, limit)
      : postsQueryResult;
    const last = pageItems.at(-1);
    if (pageItems.length === 0) {
      return c.json({ posts: [], nextCursor: null });
    }
    const postIds = pageItems.map((r) => r.post.postId);
    const userIds = [...new Set(pageItems.map((r) => r.post.userId))];
    const { commentCountMap, firstImageMap, userMap } = await batchEnrichPosts(
      postIds,
      userIds,
    );
    return c.json({
      posts: pageItems.map((row) => ({
        ...row.post,
        communityIcon: row.communityIcon ?? null,
        posterUsername: userMap.get(row.post.userId)?.username ?? null,
        posterProfilePic: userMap.get(row.post.userId)?.profilePic ?? null,
        commentCount: commentCountMap.get(row.post.postId) ?? 0,
        firstImageUrl: firstImageMap.get(row.post.postId) ?? null,
      })),
      nextCursor: hasNextPage ? { postId: last!.post.postId } : null,
    });
  })
  .get("/user/posts/:username", async (c) => {
    const username = c.req.param("username");
    const viewer = optionalUser(c);
    const { result: users, error: userError } = await mightFail(
      db
        .select({ userId: usersTable.userId })
        .from(usersTable)
        .where(eq(usersTable.username, username))
        .limit(1),
    );
    if (userError) {
      throw new HTTPException(500, {
        message: "Error fetching user by username",
        cause: userError,
      });
    }
    if (users.length === 0) {
      throw new HTTPException(404, {
        message: "User not found",
      });
    }
    const user = users[0];
    if (!user) {
      throw new HTTPException(404, { message: "User not found" });
    }
    const limit = Math.min(Number(c.req.query("limit") ?? 20), 50);
    const cursorPostId = c.req.query("cursorPostId");
    const { result: posts, error: postsError } = await mightFail(
      db
        .select({
          post: postsTable,
          communityIcon: communitiesTable.icon,
        })
        .from(postsTable)
        .leftJoin(
          communitiesTable,
          eq(postsTable.communityId, communitiesTable.communityId),
        )
        .leftJoin(communityUsersTable, membershipOn(viewer?.id))
        .where(
          and(
            cursorPostId
              ? lt(postsTable.postId, Number(cursorPostId))
              : undefined,
            eq(postsTable.userId, user.userId),
            visiblePost(),
          ),
        )
        .orderBy(desc(postsTable.postId))
        .limit(limit + 1),
    );
    if (postsError) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching posts by user id",
        cause: postsError,
      });
    }
    const hasNextPage = posts.length > limit;
    const pageItems = hasNextPage ? posts.slice(0, limit) : posts;
    const last = pageItems.at(-1);
    if (pageItems.length === 0) {
      return c.json({ posts: [], nextCursor: null });
    }
    const postIds = pageItems.map((r) => r.post.postId);
    const userIds = [...new Set(pageItems.map((r) => r.post.userId))];
    const { commentCountMap, firstImageMap, userMap } = await batchEnrichPosts(
      postIds,
      userIds,
    );
    return c.json({
      posts: pageItems.map((row) => ({
        ...row.post,
        communityIcon: row.communityIcon ?? null,
        posterUsername: userMap.get(row.post.userId)?.username ?? null,
        posterProfilePic: userMap.get(row.post.userId)?.profilePic ?? null,
        commentCount: commentCountMap.get(row.post.postId) ?? 0,
        firstImageUrl: firstImageMap.get(row.post.postId) ?? null,
      })),
      nextCursor: hasNextPage ? { postId: last!.post.postId } : null,
    });
  })
  .get("/recent", async (c) => {
    const user = optionalUser(c);
    const visibilityFilter = or(
      isNull(postsTable.communityId),
      ne(communitiesTable.visibility, "private"),
      isNotNull(communityUsersTable.userId),
    );
    const { result, error } = await mightFail(
      db
        .select({
          post: postsTable,
        })
        .from(postsTable)
        .leftJoin(
          communitiesTable,
          eq(postsTable.communityId, communitiesTable.communityId),
        )
        .leftJoin(
          communityUsersTable,
          and(
            eq(communityUsersTable.communityId, postsTable.communityId),
            user ? eq(communityUsersTable.userId, user.id) : sql`false`,
            eq(communityUsersTable.status, "active"),
          ),
        )
        .where(visibilityFilter)
        .orderBy(desc(postsTable.postId))
        .limit(10),
    );
    if (error) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching recent posts",
        cause: error,
      });
    }
    return c.json({
      posts: result.map((row) => row.post),
    });
  })
  .get("/:postId", async (c) => {
    const { postId: postIdString } = c.req.param();
    const user = optionalUser(c);
    const postId = assertIsParsableInt(postIdString);
    const { result, error } = await mightFail(
      db
        .select({
          post: postsTable,
          visibility: communitiesTable.visibility,
          memberUserId: communityUsersTable.userId,
          communityId: postsTable.communityId,
        })
        .from(postsTable)
        .leftJoin(
          communitiesTable,
          eq(postsTable.communityId, communitiesTable.communityId),
        )
        .leftJoin(
          communityUsersTable,
          and(
            eq(communityUsersTable.communityId, postsTable.communityId),
            user ? eq(communityUsersTable.userId, user.id) : sql`false`,
            eq(communityUsersTable.status, "active"),
          ),
        )
        .where(eq(postsTable.postId, postId))
        .limit(1),
    );
    if (error) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching post",
        cause: error,
      });
    }
    const row = result?.[0];
    if (!row) {
      throw new HTTPException(404, { message: "Post not found" });
    }
    if (row.communityId === null) {
      return c.json({ post: row.post });
    }
    if (row.visibility !== "private") {
      return c.json({ post: row.post });
    }
    if (row.memberUserId) {
      return c.json({ post: row.post });
    }
    throw new HTTPException(404, { message: "Post not found" });
  })
  .get(
    "/community/:communityId",
    zValidator(
      "query",
      z.object({
        cursorPostId: z.string().optional(),
        limit: z.string().optional(),
      }),
    ),
    async (c) => {
      const user = optionalUser(c);
      const limit = Math.min(Number(c.req.query("limit") ?? 10), 50);
      const cursorPostId = c.req.query("cursorPostId");
      const cursorWhere = cursorPostId
        ? sql`${postsTable.postId} < ${Number(cursorPostId)}`
        : undefined;
      const { communityId } = c.req.param();
      const { result: communityResult, error: communityError } =
        await mightFail(
          db
            .select({
              visibility: communitiesTable.visibility,
              icon: communitiesTable.icon,
            })
            .from(communitiesTable)
            .where(eq(communitiesTable.communityId, communityId))
            .limit(1),
        );
      if (communityError) {
        throw new HTTPException(500, { message: "Error fetching community" });
      }
      const community = communityResult[0];
      if (!community) {
        throw new HTTPException(404, { message: "Community not found" });
      }
      if (community.visibility === "private") {
        if (!user) {
          throw new HTTPException(403, {
            message: "This community is private",
          });
        }
        const { result: membership, error: membershipError } = await mightFail(
          db
            .select({ communityUserId: communityUsersTable.communityUserId })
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
            message: "Error checking membership",
          });
        }
        if (membership.length === 0) {
          throw new HTTPException(403, {
            message: "This community is private",
          });
        }
      }
      const { result, error } = await mightFail(
        db
          .select()
          .from(postsTable)
          .where(and(cursorWhere, eq(postsTable.communityId, communityId)))
          .orderBy(desc(postsTable.postId))
          .limit(limit + 1),
      );
      if (error) {
        throw new HTTPException(500, {
          message: "Error occurred when fetching posts",
          cause: error,
        });
      }
      const hasNextPage = result.length > limit;
      const pageItems = hasNextPage ? result.slice(0, limit) : result;
      const last = pageItems.at(-1);
      if (pageItems.length === 0) {
        return c.json({ posts: [], nextCursor: null });
      }
      const postIds = pageItems.map((r) => r.postId);
      const userIds = [...new Set(pageItems.map((r) => r.userId))];
      const { commentCountMap, firstImageMap, userMap } =
        await batchEnrichPosts(postIds, userIds);
      return c.json({
        posts: pageItems.map((post) => ({
          ...post,
          communityIcon: community.icon ?? null,
          posterUsername: userMap.get(post.userId)?.username ?? null,
          posterProfilePic: userMap.get(post.userId)?.profilePic ?? null,
          commentCount: commentCountMap.get(post.postId) ?? 0,
          firstImageUrl: firstImageMap.get(post.postId) ?? null,
        })),
        nextCursor: hasNextPage ? { postId: last!.postId } : null,
      });
    },
  )
  .get(
    "/community/popular/:communityId",
    zValidator(
      "query",
      z.object({
        cursorScore: z.string().optional(),
        cursorPostId: z.string().optional(),
        limit: z.string().optional(),
      }),
    ),
    async (c) => {
      const user = optionalUser(c);
      const limit = Math.min(Number(c.req.query("limit") ?? 10), 50);
      const cursorScore = c.req.query("cursorScore");
      const { communityId } = c.req.param();
      const cursorPostId = c.req.query("cursorPostId");
      const { result: communityResult, error: communityError } =
        await mightFail(
          db
            .select({
              visibility: communitiesTable.visibility,
              icon: communitiesTable.icon,
            })
            .from(communitiesTable)
            .where(eq(communitiesTable.communityId, communityId))
            .limit(1),
        );
      if (communityError) {
        throw new HTTPException(500, { message: "Error fetching community" });
      }
      const community = communityResult[0];
      if (!community) {
        throw new HTTPException(404, { message: "Community not found" });
      }
      if (community.visibility === "private") {
        if (!user) {
          throw new HTTPException(403, {
            message: "This community is private",
          });
        }
        const { result: membership, error: membershipError } = await mightFail(
          db
            .select({ communityUserId: communityUsersTable.communityUserId })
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
            message: "Error checking membership",
          });
        }
        if (membership.length === 0) {
          throw new HTTPException(403, {
            message: "This community is private",
          });
        }
      }
      const cursorWhere =
        cursorScore && cursorPostId
          ? or(
              sql`${postsTable.score} < ${Number(cursorScore)}`,
              and(
                sql`${postsTable.score} = ${Number(cursorScore)}`,
                sql`${postsTable.postId} < ${Number(cursorPostId)}`,
              ),
            )
          : undefined;
      const { result, error } = await mightFail(
        db
          .select({ post: postsTable })
          .from(postsTable)
          .where(
            cursorWhere
              ? and(cursorWhere, eq(postsTable.communityId, communityId))
              : eq(postsTable.communityId, communityId),
          )
          .orderBy(desc(postsTable.score), desc(postsTable.postId))
          .limit(limit + 1),
      );
      if (error) {
        throw new HTTPException(500, {
          message: "Error occurred when fetching popular posts",
          cause: error,
        });
      }
      const hasNextPage = result.length > limit;
      const pageItems = hasNextPage ? result.slice(0, limit) : result;
      const last = pageItems.at(-1);
      if (pageItems.length === 0) {
        return c.json({ posts: [], nextCursor: null });
      }
      const postIds = pageItems.map((r) => r.post.postId);
      const userIds = [...new Set(pageItems.map((r) => r.post.userId))];
      const { commentCountMap, firstImageMap, userMap } =
        await batchEnrichPosts(postIds, userIds);
      return c.json({
        posts: pageItems.map((row) => ({
          ...row.post,
          communityIcon: community.icon ?? null,
          posterUsername: userMap.get(row.post.userId)?.username ?? null,
          posterProfilePic: userMap.get(row.post.userId)?.profilePic ?? null,
          commentCount: commentCountMap.get(row.post.postId) ?? 0,
          firstImageUrl: firstImageMap.get(row.post.postId) ?? null,
        })),
        nextCursor: hasNextPage
          ? {
              score: last!.post.score,
              postId: last!.post.postId,
            }
          : null,
      });
    },
  )
  .post("/post/delete", zValidator("json", deletePostSchema), async (c) => {
    const decodedUser = requireUser(c);
    const deleteValues = c.req.valid("json");
    const { error: postDeleteError, result: postDeleteResult } =
      await mightFail(
        db
          .update(postsTable)
          .set({ content: "[This post has been deleted by the user]" })
          .where(
            and(
              eq(postsTable.postId, deleteValues.postId),
              eq(postsTable.userId, decodedUser.id),
            ),
          )
          .returning(),
      );
    if (postDeleteError) {
      console.log("Error while deleting post");
      console.log(postDeleteError);
      throw new HTTPException(500, {
        message: "Error while deleting post",
        cause: postDeleteError,
      });
    }
    // Nothing matched: the post doesn't exist or belongs to someone else.
    // Stop here so we never touch another user's images.
    if (postDeleteResult.length === 0) {
      throw new HTTPException(404, { message: "Post not found" });
    }
    const { error: imageDeleteError, result: imageDeleteResult } =
      await mightFail(
        db
          .delete(imagesTable)
          .where(and(eq(imagesTable.postId, deleteValues.postId)))
          .returning(),
      );
    if (imageDeleteError) {
      console.log("Error while updating image");
      throw new HTTPException(500, {
        message: "Error while updating image",
        cause: imageDeleteError,
      });
    }
    imageDeleteResult.map((image) => deleteImageFromS3(image.imageUrl));
    return c.json({ postResult: postDeleteResult[0] }, 200);
  })
  .post("/post/update", zValidator("json", updatePostSchema), async (c) => {
    const decodedUser = requireUser(c);
    const updateValues = c.req.valid("json");
    if (updateValues.content.length > 10000)
      throw new HTTPException(400, {
        message: "Post content length exceeds max char limit",
      });
    const { error: postUpdateError, result: postUpdateResult } =
      await mightFail(
        db
          .update(postsTable)
          .set({ content: updateValues.content })
          .where(
            and(
              eq(postsTable.postId, updateValues.postId),
              eq(postsTable.userId, decodedUser.id),
            ),
          )
          .returning(),
      );
    if (postUpdateError) {
      console.log("Error while updatng post");
      console.log(postUpdateError);
      throw new HTTPException(500, {
        message: "Error while updating post",
        cause: postUpdateError,
      });
    }
    if (postUpdateResult.length === 0) {
      throw new HTTPException(404, { message: "Post not found" });
    }
    return c.json({ postResult: postUpdateResult[0] }, 200);
  })
  .post("/save", zValidator("json", savePostSchema), async (c) => {
    const decodedUser = requireUser(c);
    const saveValues = c.req.valid("json");
    const { result: savedPostQueryResult, error: savedPostsQueryError } =
      await mightFail(
        db
          .select()
          .from(savedPostsTable)
          .where(
            and(
              eq(savedPostsTable.userId, decodedUser.id),
              eq(savedPostsTable.postId, saveValues.postId),
            ),
          ),
      );
    if (savedPostsQueryError) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching saved post",
        cause: savedPostsQueryError,
      });
    }
    if (savedPostQueryResult.length > 0) {
      throw new HTTPException(409, {
        message: "Saved post already exists",
        cause: savedPostsQueryError,
      });
    }
    const { error: postSaveError, result: postSaveResult } = await mightFail(
      db
        .insert(savedPostsTable)
        .values({ postId: saveValues.postId, userId: decodedUser.id })
        .returning(),
    );
    if (postSaveError) {
      console.log("Error while creating post");
      console.log(postSaveError);
      throw new HTTPException(500, {
        message: "Error while creating post",
        cause: postSaveError,
      });
    }
    return c.json({ postResult: postSaveResult[0] }, 200);
  })
  .get("/saved/:userId", async (c) => {
    const userId = c.req.param("userId");
    const viewer = requireUser(c);
    if (viewer.id !== userId) {
      throw new HTTPException(403, { message: "Forbidden" });
    }
    const limit = Math.min(Number(c.req.query("limit") ?? 20), 50);
    const cursorCreatedAt = c.req.query("cursorCreatedAt");
    const cursorWhere = cursorCreatedAt
      ? lt(savedPostsTable.createdAt, new Date(cursorCreatedAt))
      : undefined;
    const { result: savedPostsResult, error: savedPostsError } =
      await mightFail(
        db
          .select({
            post: postsTable,
            communityIcon: communitiesTable.icon,
            savedAt: savedPostsTable.createdAt,
          })
          .from(savedPostsTable)
          .innerJoin(postsTable, eq(savedPostsTable.postId, postsTable.postId))
          .leftJoin(
            communitiesTable,
            eq(postsTable.communityId, communitiesTable.communityId),
          )
          .leftJoin(communityUsersTable, membershipOn(viewer.id))
          .where(
            and(cursorWhere, eq(savedPostsTable.userId, userId), visiblePost()),
          )
          .orderBy(desc(savedPostsTable.createdAt))
          .limit(limit + 1),
      );
    if (savedPostsError) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching saved posts",
        cause: savedPostsError,
      });
    }
    const hasNextPage = savedPostsResult.length > limit;
    const pageItems = hasNextPage
      ? savedPostsResult.slice(0, limit)
      : savedPostsResult;
    const last = pageItems.at(-1);
    if (pageItems.length === 0) {
      return c.json({ posts: [], nextCursor: null });
    }
    const postIds = pageItems.map((r) => r.post.postId);
    const userIds = [...new Set(pageItems.map((r) => r.post.userId))];
    const { commentCountMap, firstImageMap, userMap } = await batchEnrichPosts(
      postIds,
      userIds,
    );
    return c.json({
      posts: pageItems.map((row) => ({
        ...row.post,
        communityIcon: row.communityIcon ?? null,
        posterUsername: userMap.get(row.post.userId)?.username ?? null,
        posterProfilePic: userMap.get(row.post.userId)?.profilePic ?? null,
        commentCount: commentCountMap.get(row.post.postId) ?? 0,
        firstImageUrl: firstImageMap.get(row.post.postId) ?? null,
      })),
      nextCursor: hasNextPage ? { createdAt: last!.savedAt } : null,
    });
  })
  .post("/unsave", zValidator("json", savePostSchema), async (c) => {
    const decodedUser = requireUser(c);
    const saveValues = c.req.valid("json");
    const { error: postUnsaveError, result: postUnsaveResult } =
      await mightFail(
        db
          .delete(savedPostsTable)
          .where(
            and(
              eq(savedPostsTable.postId, saveValues.postId),
              eq(savedPostsTable.userId, decodedUser.id),
            ),
          )
          .returning(),
      );
    if (postUnsaveError) {
      console.log("Error while creating post");
      console.log(postUnsaveError);
      throw new HTTPException(500, {
        message: "Error while creating post",
        cause: postUnsaveError,
      });
    }
    return c.json({ postResult: postUnsaveResult[0] }, 200);
  });
