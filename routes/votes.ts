import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { votes as votesTable } from "../schemas/votes";
import { posts as postsTable } from "../schemas/posts";
import { comments as commentsTable } from "../schemas/comments";
import { mightFail } from "might-fail";
import { db } from "../db";
import { HTTPException } from "hono/http-exception";
import { and, eq, isNull, sql } from "drizzle-orm";
import z from "zod";
import { assertIsParsableInt, requireUser } from "./posts";

// -1 = downvote, 0 = vote removed, 1 = upvote
const voteValueSchema = z.number().int().min(-1).max(1);

const createVoteSchema = z.object({
  postId: z.number().int(),
  commentId: z.number().int().nullish(),
  value: voteValueSchema,
});

const updateVoteSchema = z.object({
  voteId: z.number().int(),
  value: voteValueSchema,
});

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Keeps the denormalized score on the post or comment in sync with its votes
async function applyScoreDelta(
  tx: Tx,
  target: { postId: number; commentId: number | null },
  delta: number,
) {
  if (delta === 0) return;
  if (target.commentId !== null) {
    await tx
      .update(commentsTable)
      .set({ score: sql`${commentsTable.score} + ${delta}` })
      .where(eq(commentsTable.commentId, target.commentId));
  } else {
    await tx
      .update(postsTable)
      .set({ score: sql`${postsTable.score} + ${delta}` })
      .where(eq(postsTable.postId, target.postId));
  }
}

function toHttpException(error: Error, message: string) {
  return error instanceof HTTPException
    ? error
    : new HTTPException(500, { message, cause: error });
}

export const votesRouter = new Hono()
  .post("/", zValidator("json", createVoteSchema), async (c) => {
    const decodedUser = requireUser(c);
    const { postId, value } = c.req.valid("json");
    const commentId = c.req.valid("json").commentId ?? null;

    const { result: vote, error } = await mightFail(
      db.transaction(async (tx) => {
        const [post] = await tx
          .select({ postId: postsTable.postId })
          .from(postsTable)
          .where(eq(postsTable.postId, postId))
          .limit(1);
        if (!post) {
          throw new HTTPException(404, { message: "Post not found" });
        }
        if (commentId !== null) {
          const [comment] = await tx
            .select({ commentId: commentsTable.commentId })
            .from(commentsTable)
            .where(
              and(
                eq(commentsTable.commentId, commentId),
                eq(commentsTable.postId, postId),
              ),
            )
            .limit(1);
          if (!comment) {
            throw new HTTPException(404, { message: "Comment not found" });
          }
        }
        const [existing] = await tx
          .select({ voteId: votesTable.voteId })
          .from(votesTable)
          .where(
            and(
              eq(votesTable.userId, decodedUser.id),
              eq(votesTable.postId, postId),
              commentId === null
                ? isNull(votesTable.commentId)
                : eq(votesTable.commentId, commentId),
            ),
          )
          .limit(1);
        if (existing) {
          throw new HTTPException(409, { message: "Vote already exists" });
        }
        const [inserted] = await tx
          .insert(votesTable)
          .values({ postId, commentId, value, userId: decodedUser.id })
          .returning();
        await applyScoreDelta(tx, { postId, commentId }, value);
        return inserted!;
      }),
    );
    if (error) {
      throw toHttpException(error, "Error while creating vote");
    }
    return c.json({ vote }, 200);
  })
  .post("/update", zValidator("json", updateVoteSchema), async (c) => {
    const decodedUser = requireUser(c);
    const { voteId, value } = c.req.valid("json");

    const { result: vote, error } = await mightFail(
      db.transaction(async (tx) => {
        // Lock the row so concurrent updates can't apply the same delta twice
        const [oldVote] = await tx
          .select()
          .from(votesTable)
          .where(
            and(
              eq(votesTable.voteId, voteId),
              eq(votesTable.userId, decodedUser.id),
            ),
          )
          .limit(1)
          .for("update");
        if (!oldVote) {
          throw new HTTPException(404, { message: "Vote not found" });
        }
        const [updated] = await tx
          .update(votesTable)
          .set({ value })
          .where(eq(votesTable.voteId, voteId))
          .returning();
        await applyScoreDelta(tx, oldVote, value - (oldVote.value ?? 0));
        return updated!;
      }),
    );
    if (error) {
      throw toHttpException(error, "Error while updating vote");
    }
    return c.json({ vote }, 200);
  })
  .get("/post/summary/:postId", async (c) => {
    const postId = assertIsParsableInt(c.req.param("postId"));
    const { result, error } = await mightFail(
      db
        .select({
          upvotes: sql<number>`SUM(CASE WHEN ${votesTable.value} = 1 THEN 1 ELSE 0 END)`,
          downvotes: sql<number>`SUM(CASE WHEN ${votesTable.value} = -1 THEN 1 ELSE 0 END)`,
          score: sql<number>`COALESCE(SUM(${votesTable.value}), 0)`,
        })
        .from(votesTable)
        .where(
          and(eq(votesTable.postId, postId), isNull(votesTable.commentId)),
        ),
    );
    if (error) {
      throw new HTTPException(500, {
        message: "Error fetching vote summary",
        cause: error,
      });
    }
    return c.json(
      result[0] ?? {
        upvotes: 0,
        downvotes: 0,
        score: 0,
      },
    );
  })
  .get("/post/user/:postId/:userId", async (c) => {
    const postId = assertIsParsableInt(c.req.param("postId"));
    const userId = c.req.param("userId");
    const { result, error } = await mightFail(
      db
        .select({
          voteId: votesTable.voteId,
          value: votesTable.value,
        })
        .from(votesTable)
        .where(
          and(
            eq(votesTable.postId, postId),
            eq(votesTable.userId, userId),
            isNull(votesTable.commentId),
          ),
        )
        .limit(1),
    );
    if (error) {
      throw new HTTPException(500, {
        message: "Error fetching user vote",
        cause: error,
      });
    }
    return c.json({
      voted: result.length > 0,
      value: result[0]?.value ?? null, // 1 | -1 | null
      voteId: result[0]?.voteId ?? null,
    });
  })
  .get("/comment/summary/:commentId", async (c) => {
    const commentId = assertIsParsableInt(c.req.param("commentId"));
    const { result, error } = await mightFail(
      db
        .select({
          upvotes: sql<number>`SUM(CASE WHEN ${votesTable.value} = 1 THEN 1 ELSE 0 END)`,
          downvotes: sql<number>`SUM(CASE WHEN ${votesTable.value} = -1 THEN 1 ELSE 0 END)`,
          score: sql<number>`COALESCE(SUM(${votesTable.value}), 0)`,
        })
        .from(votesTable)
        .where(eq(votesTable.commentId, commentId)),
    );
    if (error) {
      throw new HTTPException(500, {
        message: "Error fetching comment vote summary",
        cause: error,
      });
    }
    return c.json(result[0] ?? { upvotes: 0, downvotes: 0, score: 0 });
  })
  .get("/comment/user/:commentId/:userId", async (c) => {
    const commentId = assertIsParsableInt(c.req.param("commentId"));
    const userId = c.req.param("userId");
    const { result, error } = await mightFail(
      db
        .select({
          voteId: votesTable.voteId,
          value: votesTable.value,
        })
        .from(votesTable)
        .where(
          and(
            eq(votesTable.commentId, commentId),
            eq(votesTable.userId, userId),
          ),
        )
        .limit(1),
    );
    if (error) {
      throw new HTTPException(500, {
        message: "Error fetching user comment vote",
        cause: error,
      });
    }
    return c.json({
      voted: result.length > 0,
      value: result[0]?.value ?? null,
      voteId: result[0]?.voteId ?? null,
    });
  });
