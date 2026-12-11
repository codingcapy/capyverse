import { zValidator } from "@hono/zod-validator";
import { createInsertSchema } from "drizzle-zod";
import { Hono } from "hono";
import { comments as commentsTable } from "../schemas/comments";
import { mightFail } from "might-fail";
import { db } from "../db";
import { HTTPException } from "hono/http-exception";
import {
  assertIsParsableInt,
  membershipOn,
  optionalUser,
  requireUser,
  visiblePost,
} from "./posts";
import {
  and,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { users as usersTable } from "../schemas/users";
import z from "zod";
import { savedComments as savedCommentsTable } from "../schemas/savedComments";
import { posts as postsTable } from "../schemas/posts";
import { communities as communitiesTable } from "../schemas/communities";
import { communityUsers as communityUsersTable } from "../schemas/communityusers";

const COMMENT_MAX_LENGTH = 10000;
const DELETED_COMMENT = "[This comment has been deleted by the user]";

const contentSchema = z.string().trim().min(1).max(COMMENT_MAX_LENGTH);

// Only these fields come from the client: level, score and status are ours
const createCommentSchema = createInsertSchema(commentsTable)
  .pick({ postId: true, parentCommentId: true })
  .extend({ content: contentSchema });

const deleteCommentSchema = z.object({
  commentId: z.number(),
});

const updateCommentSchema = z.object({
  commentId: z.number(),
  content: contentSchema,
});

const saveCommentSchema = z.object({
  commentId: z.number(),
});

async function assertCanViewPost(postId: number, userId?: string) {
  const { result, error } = await mightFail(
    db
      .select({ postId: postsTable.postId })
      .from(postsTable)
      .leftJoin(
        communitiesTable,
        eq(postsTable.communityId, communitiesTable.communityId),
      )
      .leftJoin(communityUsersTable, membershipOn(userId))
      .where(and(eq(postsTable.postId, postId), visiblePost()))
      .limit(1),
  );
  if (error) {
    throw new HTTPException(500, {
      message: "Error checking post access",
      cause: error,
    });
  }
  if (result.length === 0) {
    throw new HTTPException(404, { message: "Post not found" });
  }
}

export const commentsRouter = new Hono()
  .post("/", zValidator("json", createCommentSchema), async (c) => {
    const decodedUser = requireUser(c);
    const values = c.req.valid("json");
    await assertCanViewPost(values.postId, decodedUser.id);

    let level = 0;
    if (values.parentCommentId != null) {
      const { result: parents, error: parentError } = await mightFail(
        db
          .select({ level: commentsTable.level })
          .from(commentsTable)
          .where(
            and(
              eq(commentsTable.commentId, values.parentCommentId),
              eq(commentsTable.postId, values.postId),
            ),
          )
          .limit(1),
      );
      if (parentError) {
        throw new HTTPException(500, {
          message: "error creating comment",
          cause: parentError,
        });
      }
      const parent = parents[0];
      if (!parent) {
        throw new HTTPException(404, { message: "Parent comment not found" });
      }
      level = parent.level + 1;
    }

    const { error: commentInsertError, result: commentInsertResult } =
      await mightFail(
        db
          .insert(commentsTable)
          .values({ ...values, level, userId: decodedUser.id })
          .returning(),
      );
    if (commentInsertError)
      throw new HTTPException(500, {
        message: "error creating comment",
        cause: commentInsertError,
      });
    return c.json({ comment: commentInsertResult });
  })
  .get("/", async (c) => {
    const user = optionalUser(c);
    const limit = Math.min(Number(c.req.query("limit") ?? 50), 100);
    const cursorCommentId = c.req.query("cursorCommentId");
    const { result: commentsQueryResult, error: commentsQueryError } =
      await mightFail(
        db
          .select(getTableColumns(commentsTable))
          .from(commentsTable)
          .innerJoin(postsTable, eq(commentsTable.postId, postsTable.postId))
          .leftJoin(
            communitiesTable,
            eq(postsTable.communityId, communitiesTable.communityId),
          )
          .leftJoin(communityUsersTable, membershipOn(user?.id))
          .where(
            and(
              cursorCommentId
                ? lt(commentsTable.commentId, Number(cursorCommentId))
                : undefined,
              visiblePost(),
            ),
          )
          .orderBy(desc(commentsTable.commentId))
          .limit(limit + 1),
      );
    if (commentsQueryError)
      throw new HTTPException(500, {
        message: "error querying comments",
        cause: commentsQueryError,
      });
    const hasNextPage = commentsQueryResult.length > limit;
    const pageItems = hasNextPage
      ? commentsQueryResult.slice(0, limit)
      : commentsQueryResult;
    const last = pageItems.at(-1);
    return c.json({
      comments: pageItems,
      nextCursor: hasNextPage ? { commentId: last!.commentId } : null,
    });
  })
  // Pages over top-level comments and returns each one with all its replies,
  // so a reply is never separated from its parent
  .get("/:postId", async (c) => {
    const { postId: postIdString } = c.req.param();
    const postId = assertIsParsableInt(postIdString);
    await assertCanViewPost(postId, optionalUser(c)?.id);
    const limit = Math.min(Number(c.req.query("limit") ?? 50), 100);
    const cursorCommentId = c.req.query("cursorCommentId");
    const { result: roots, error: rootsError } = await mightFail(
      db
        .select()
        .from(commentsTable)
        .where(
          and(
            eq(commentsTable.postId, postId),
            isNull(commentsTable.parentCommentId),
            cursorCommentId
              ? lt(commentsTable.commentId, Number(cursorCommentId))
              : undefined,
          ),
        )
        .orderBy(desc(commentsTable.commentId))
        .limit(limit + 1),
    );
    if (rootsError)
      throw new HTTPException(500, {
        message: "error querying comments",
        cause: rootsError,
      });
    const hasNextPage = roots.length > limit;
    const pageRoots = hasNextPage ? roots.slice(0, limit) : roots;
    const pageItems = [...pageRoots];
    let parentIds = pageRoots.map((comment) => comment.commentId);
    while (parentIds.length > 0) {
      const { result: replies, error: repliesError } = await mightFail(
        db
          .select()
          .from(commentsTable)
          .where(
            and(
              eq(commentsTable.postId, postId),
              inArray(commentsTable.parentCommentId, parentIds),
            ),
          ),
      );
      if (repliesError)
        throw new HTTPException(500, {
          message: "error querying replies",
          cause: repliesError,
        });
      pageItems.push(...replies);
      parentIds = replies.map((comment) => comment.commentId);
    }
    const lastRoot = pageRoots.at(-1);
    return c.json({
      comments: pageItems,
      nextCursor: hasNextPage ? { commentId: lastRoot!.commentId } : null,
    });
  })
  .get("/user/comments/:username", async (c) => {
    const viewer = optionalUser(c);
    const username = c.req.param("username");
    const limit = Math.min(Number(c.req.query("limit") ?? 20), 50);
    const cursorCommentId = c.req.query("cursorCommentId");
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
    const user = users[0];
    if (!user) {
      throw new HTTPException(404, { message: "User not found" });
    }
    const { result: comments, error: commentsError } = await mightFail(
      db
        .select(getTableColumns(commentsTable))
        .from(commentsTable)
        .innerJoin(postsTable, eq(commentsTable.postId, postsTable.postId))
        .leftJoin(
          communitiesTable,
          eq(postsTable.communityId, communitiesTable.communityId),
        )
        .leftJoin(communityUsersTable, membershipOn(viewer?.id))
        .where(
          and(
            eq(commentsTable.userId, user.userId),
            cursorCommentId
              ? lt(commentsTable.commentId, Number(cursorCommentId))
              : undefined,
            visiblePost(),
          ),
        )
        .orderBy(desc(commentsTable.commentId))
        .limit(limit + 1),
    );
    if (commentsError) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching comments by username",
        cause: commentsError,
      });
    }
    const hasNextPage = comments.length > limit;
    const pageItems = hasNextPage ? comments.slice(0, limit) : comments;
    const last = pageItems.at(-1);
    return c.json({
      comments: pageItems,
      nextCursor: hasNextPage ? { commentId: last!.commentId } : null,
    });
  })
  .post(
    "/comment/delete",
    zValidator("json", deleteCommentSchema),
    async (c) => {
      const decodedUser = requireUser(c);
      const values = c.req.valid("json");
      const { error: commentDeleteError, result: commentDeleteResult } =
        await mightFail(
          db
            .update(commentsTable)
            .set({ content: DELETED_COMMENT, status: "deleted" })
            .where(
              and(
                eq(commentsTable.commentId, values.commentId),
                eq(commentsTable.userId, decodedUser.id),
                ne(commentsTable.status, "deleted"),
              ),
            )
            .returning(),
        );
      if (commentDeleteError) {
        console.log("Error while deleting comment");
        console.log(commentDeleteError);
        throw new HTTPException(500, {
          message: "Error while deleting comment",
          cause: commentDeleteError,
        });
      }
      if (commentDeleteResult.length === 0) {
        throw new HTTPException(404, { message: "Comment not found" });
      }
      return c.json({ commentResult: commentDeleteResult[0] }, 200);
    },
  )
  .post(
    "/comment/update",
    zValidator("json", updateCommentSchema),
    async (c) => {
      const decodedUser = requireUser(c);
      const values = c.req.valid("json");
      const { error: commentEditError, result: commentEditResult } =
        await mightFail(
          db
            .update(commentsTable)
            .set({ content: values.content })
            .where(
              and(
                eq(commentsTable.commentId, values.commentId),
                eq(commentsTable.userId, decodedUser.id),
                ne(commentsTable.status, "deleted"),
              ),
            )
            .returning(),
        );
      if (commentEditError) {
        console.log("Error while editing comment");
        console.log(commentEditError);
        throw new HTTPException(500, {
          message: "Error while editing comment",
          cause: commentEditError,
        });
      }
      if (commentEditResult.length === 0) {
        throw new HTTPException(404, { message: "Comment not found" });
      }
      return c.json({ commentResult: commentEditResult[0] }, 200);
    },
  )
  .get("/user/profile", async (c) => {
    const decodedUser = requireUser(c);
    const limit = Math.min(Number(c.req.query("limit") ?? 20), 50);
    const cursorCommentId = c.req.query("cursorCommentId");
    const { result: commentsQueryResult, error: commentsQueryError } =
      await mightFail(
        db
          .select()
          .from(commentsTable)
          .where(
            and(
              eq(commentsTable.userId, decodedUser.id),
              cursorCommentId
                ? lt(commentsTable.commentId, Number(cursorCommentId))
                : undefined,
            ),
          )
          .orderBy(desc(commentsTable.commentId))
          .limit(limit + 1),
      );
    if (commentsQueryError) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching comments by user id",
        cause: commentsQueryError,
      });
    }
    const hasNextPage = commentsQueryResult.length > limit;
    const pageItems = hasNextPage
      ? commentsQueryResult.slice(0, limit)
      : commentsQueryResult;
    const last = pageItems.at(-1);
    return c.json({
      comments: pageItems,
      nextCursor: hasNextPage ? { commentId: last!.commentId } : null,
    });
  })
  .get("/post/count/:postId", async (c) => {
    const { postId: postIdString } = c.req.param();
    const postId = assertIsParsableInt(postIdString);
    await assertCanViewPost(postId, optionalUser(c)?.id);
    const { result: countResult, error: commentsQueryError } = await mightFail(
      db
        .select({ count: sql<number>`count(*)` })
        .from(commentsTable)
        .where(eq(commentsTable.postId, postId)),
    );
    if (commentsQueryError)
      throw new HTTPException(500, {
        message: "error querying comments",
        cause: commentsQueryError,
      });
    return c.json({ commentsLength: Number(countResult[0]?.count ?? 0) });
  })
  .post("/save", zValidator("json", saveCommentSchema), async (c) => {
    const decodedUser = requireUser(c);
    const saveValues = c.req.valid("json");
    const { result: savedCommentQueryResult, error: savedCommentsQueryError } =
      await mightFail(
        db
          .select()
          .from(savedCommentsTable)
          .where(
            and(
              eq(savedCommentsTable.userId, decodedUser.id),
              eq(savedCommentsTable.commentId, saveValues.commentId),
            ),
          ),
      );
    if (savedCommentsQueryError) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching saved comment",
        cause: savedCommentsQueryError,
      });
    }
    if (savedCommentQueryResult.length > 0) {
      throw new HTTPException(409, { message: "Saved comment already exists" });
    }
    const { error: commentSaveError, result: commentSaveResult } =
      await mightFail(
        db
          .insert(savedCommentsTable)
          .values({ ...saveValues, userId: decodedUser.id })
          .returning(),
      );
    if (commentSaveError) {
      console.log("Error while creating saved comment");
      console.log(commentSaveError);
      throw new HTTPException(500, {
        message: "Error while creating saved comment",
        cause: commentSaveError,
      });
    }
    return c.json({ commentResult: commentSaveResult[0] }, 200);
  });
