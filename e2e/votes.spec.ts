import { randomUUID } from "crypto";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import {
  test,
  expect,
  login,
  apiLogin,
  createPostViaApi,
  createCommentViaApi,
  type Account,
} from "./fixtures";
import { feedCard, openPost, showNewPosts } from "./post-helpers";

const uniqueTitle = (label: string) =>
  `e2e ${label} ${randomUUID().slice(0, 8)}`;

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

// A fresh post with one comment, both owned by `account`
async function seed(request: APIRequestContext, account: Account) {
  const token = await apiLogin(request, account);
  const postId = await createPostViaApi(request, token, {
    title: uniqueTitle("votes"),
  });
  const commentId = await createCommentViaApi(
    request,
    token,
    postId,
    "vote on me",
  );
  return { token, postId, commentId };
}

const castVote = (
  request: APIRequestContext,
  token: string,
  data: { postId: number; commentId?: number; value: unknown },
) => request.post("/api/v0/votes", { headers: auth(token), data });

const changeVote = (
  request: APIRequestContext,
  token: string,
  voteId: number,
  value: unknown,
) =>
  request.post("/api/v0/votes/update", {
    headers: auth(token),
    data: { voteId, value },
  });

const voteIdOf = async (res: { json: () => Promise<any> }) =>
  (await res.json()).vote.voteId as number;

// Denormalized score stored on the post
async function postScore(request: APIRequestContext, postId: number) {
  const { post } = await (await request.get(`/api/v0/posts/${postId}`)).json();
  return post.score as number;
}

// Score computed from the votes table
async function summaryScore(request: APIRequestContext, postId: number) {
  const res = await request.get(`/api/v0/votes/post/summary/${postId}`);
  expect(res.status()).toBe(200);
  return Number((await res.json()).score);
}

// Denormalized score stored on the comment
async function commentScore(
  request: APIRequestContext,
  postId: number,
  commentId: number,
) {
  const res = await request.get(`/api/v0/comments/${postId}`);
  expect(res.status()).toBe(200);
  const { comments } = await res.json();
  return comments.find((c: { commentId: number }) => c.commentId === commentId)
    .score as number;
}

// Both representations of the post score must agree
async function expectPostScore(
  request: APIRequestContext,
  postId: number,
  expected: number,
) {
  expect(await postScore(request, postId)).toBe(expected);
  expect(await summaryScore(request, postId)).toBe(expected);
}

const postVotes = (page: Page) => page.getByTestId("post-votes");
// The comment itself, without its replies
const commentVotes = (page: Page, id: number) =>
  page.getByTestId(`comment-${id}`).getByTestId("comment-votes");
const upArrow = (votes: Locator) => votes.getByTestId("vote-up");
const downArrow = (votes: Locator) => votes.getByTestId("vote-down");

async function expectVote(
  votes: Locator,
  state: { score: number; active: "up" | "down" | null },
) {
  await expect(votes.getByTestId("vote-score")).toHaveText(String(state.score));
  await expect(upArrow(votes)).toHaveAttribute(
    "data-active",
    String(state.active === "up"),
  );
  await expect(downArrow(votes)).toHaveAttribute(
    "data-active",
    String(state.active === "down"),
  );
}

// After a hard reload the session is restored asynchronously; wait for it so
// "no active vote" assertions can't pass before the user is known.
async function reloadAs(page: Page, account: Account) {
  await page.reload();
  await expect(
    page.locator("header").getByText(account.username),
  ).toBeVisible();
}

test.describe("post votes", () => {
  test("upvotes a post", async ({ page, request, account }) => {
    const { postId } = await seed(request, account);
    await login(page, account);
    await openPost(page, postId, account);
    const votes = postVotes(page);
    await expectVote(votes, { score: 0, active: null });

    await upArrow(votes).click();

    await expectVote(votes, { score: 1, active: "up" });
    await reloadAs(page, account);
    await expectVote(votes, { score: 1, active: "up" });
    await expectPostScore(request, postId, 1);
  });

  test("downvotes a post", async ({ page, request, account }) => {
    const { postId } = await seed(request, account);
    await login(page, account);
    await openPost(page, postId, account);
    const votes = postVotes(page);

    await downArrow(votes).click();

    await expectVote(votes, { score: -1, active: "down" });
    await reloadAs(page, account);
    await expectVote(votes, { score: -1, active: "down" });
    await expectPostScore(request, postId, -1);
  });

  test("removes an upvote", async ({ page, request, account }) => {
    const { postId } = await seed(request, account);
    await login(page, account);
    await openPost(page, postId, account);
    const votes = postVotes(page);
    await upArrow(votes).click();
    await expectVote(votes, { score: 1, active: "up" });

    await upArrow(votes).click();

    await expectVote(votes, { score: 0, active: null });
    await reloadAs(page, account);
    await expectVote(votes, { score: 0, active: null });
    await expectPostScore(request, postId, 0);
  });

  test("removes a downvote", async ({ page, request, account }) => {
    const { postId } = await seed(request, account);
    await login(page, account);
    await openPost(page, postId, account);
    const votes = postVotes(page);
    await downArrow(votes).click();
    await expectVote(votes, { score: -1, active: "down" });

    await downArrow(votes).click();

    await expectVote(votes, { score: 0, active: null });
    await reloadAs(page, account);
    await expectVote(votes, { score: 0, active: null });
    await expectPostScore(request, postId, 0);
  });

  test("switches between upvote and downvote", async ({
    page,
    request,
    account,
  }) => {
    const { postId } = await seed(request, account);
    await login(page, account);
    await openPost(page, postId, account);
    const votes = postVotes(page);
    await upArrow(votes).click();
    await expectVote(votes, { score: 1, active: "up" });

    await downArrow(votes).click();
    await expectVote(votes, { score: -1, active: "down" });

    await upArrow(votes).click();
    await expectVote(votes, { score: 1, active: "up" });
    await expectPostScore(request, postId, 1);
  });

  test("can vote again after removing a vote", async ({
    page,
    request,
    account,
  }) => {
    const { postId } = await seed(request, account);
    await login(page, account);
    await openPost(page, postId, account);
    const votes = postVotes(page);
    await upArrow(votes).click();
    await expectVote(votes, { score: 1, active: "up" });
    await upArrow(votes).click();
    await expectVote(votes, { score: 0, active: null });

    await downArrow(votes).click();

    await expectVote(votes, { score: -1, active: "down" });
    await expectPostScore(request, postId, -1);
  });

  test("counts each user's vote separately", async ({
    page,
    request,
    account,
    otherAccount,
  }) => {
    const { token, postId } = await seed(request, account);
    expect(
      (await castVote(request, token, { postId, value: 1 })).status(),
    ).toBe(200);
    await login(page, otherAccount);
    await openPost(page, postId, otherAccount);
    const votes = postVotes(page);
    // Someone else's upvote counts toward the score but isn't "mine"
    await expectVote(votes, { score: 1, active: null });

    await upArrow(votes).click();
    await expectVote(votes, { score: 2, active: "up" });

    await upArrow(votes).click();
    await expectVote(votes, { score: 1, active: null });
    await expectPostScore(request, postId, 1);
  });

  test("votes and removes a vote from the feed", async ({
    page,
    request,
    account,
  }) => {
    const title = uniqueTitle("feed vote");
    const postId = await createPostViaApi(
      request,
      await apiLogin(request, account),
      { title },
    );
    await login(page, account);
    await showNewPosts(page);
    const votes = feedCard(page, title).getByTestId("post-votes");
    await expectVote(votes, { score: 0, active: null });

    await upArrow(votes).click();
    await expectVote(votes, { score: 1, active: "up" });
    // The vote buttons sit inside the card's link; they must not navigate
    await expect(page).toHaveURL("/");

    await upArrow(votes).click();
    await expectVote(votes, { score: 0, active: null });
    await expectPostScore(request, postId, 0);
  });

  test("redirects to login when logged out", async ({
    page,
    request,
    account,
  }) => {
    const { postId } = await seed(request, account);
    await page.goto(`/posts/${postId}`);

    await upArrow(postVotes(page)).click();

    await expect(page).toHaveURL(/\/login$/);
    await expectPostScore(request, postId, 0);
  });
});

test.describe("comment votes", () => {
  test("upvotes, switches and removes a comment vote", async ({
    page,
    request,
    account,
  }) => {
    const { postId, commentId } = await seed(request, account);
    await login(page, account);
    await openPost(page, postId, account);
    const votes = commentVotes(page, commentId);
    await expectVote(votes, { score: 0, active: null });

    await upArrow(votes).click();
    await expectVote(votes, { score: 1, active: "up" });
    expect(await commentScore(request, postId, commentId)).toBe(1);

    await downArrow(votes).click();
    await expectVote(votes, { score: -1, active: "down" });
    expect(await commentScore(request, postId, commentId)).toBe(-1);

    await downArrow(votes).click();
    await expectVote(votes, { score: 0, active: null });
    await reloadAs(page, account);
    await expectVote(votes, { score: 0, active: null });
    expect(await commentScore(request, postId, commentId)).toBe(0);
  });

  test("keeps the vote after a reload", async ({ page, request, account }) => {
    const { postId, commentId } = await seed(request, account);
    await login(page, account);
    await openPost(page, postId, account);
    const votes = commentVotes(page, commentId);

    await upArrow(votes).click();
    await expectVote(votes, { score: 1, active: "up" });
    await reloadAs(page, account);

    await expectVote(votes, { score: 1, active: "up" });
  });

  test("doesn't change the post's score", async ({
    page,
    request,
    account,
  }) => {
    const { postId, commentId } = await seed(request, account);
    await login(page, account);
    await openPost(page, postId, account);
    const votes = commentVotes(page, commentId);

    await upArrow(votes).click();
    await expectVote(votes, { score: 1, active: "up" });

    await expectPostScore(request, postId, 0);
    await expectVote(postVotes(page), { score: 0, active: null });
  });

  test("redirects to login when logged out", async ({
    page,
    request,
    account,
  }) => {
    const { postId, commentId } = await seed(request, account);
    await page.goto(`/posts/${postId}`);

    await upArrow(commentVotes(page, commentId)).click();

    await expect(page).toHaveURL(/\/login$/);
    expect(await commentScore(request, postId, commentId)).toBe(0);
  });
});

test.describe("votes API", () => {
  test("rejects requests without a token", async ({ request, account }) => {
    const { token, postId } = await seed(request, account);
    const voteId = await voteIdOf(
      await castVote(request, token, {
        postId,
        value: 1,
      }),
    );

    const created = await request.post("/api/v0/votes", {
      data: { postId, value: 1 },
    });
    const updated = await request.post("/api/v0/votes/update", {
      data: { voteId, value: -1 },
    });

    expect(created.status()).toBe(401);
    expect(updated.status()).toBe(401);
    await expectPostScore(request, postId, 1);
  });

  test("rejects invalid vote values", async ({ request, account }) => {
    const { token, postId, commentId } = await seed(request, account);

    for (const value of [2, -2, 999, 0.5, "1", null]) {
      const post = await castVote(request, token, { postId, value });
      expect(post.status(), `post value ${value}`).toBe(400);
      const comment = await castVote(request, token, {
        postId,
        commentId,
        value,
      });
      expect(comment.status(), `comment value ${value}`).toBe(400);
    }
    await expectPostScore(request, postId, 0);
    expect(await commentScore(request, postId, commentId)).toBe(0);

    const voteId = await voteIdOf(
      await castVote(request, token, {
        postId,
        value: 1,
      }),
    );
    for (const value of [5, -5, 0.5, "0"]) {
      const res = await changeVote(request, token, voteId, value);
      expect(res.status(), `update value ${value}`).toBe(400);
    }
    await expectPostScore(request, postId, 1);
  });

  test("rejects a second vote on the same post or comment", async ({
    request,
    account,
  }) => {
    const { token, postId, commentId } = await seed(request, account);

    expect(
      (await castVote(request, token, { postId, value: 1 })).status(),
    ).toBe(200);
    expect(
      (await castVote(request, token, { postId, value: 1 })).status(),
    ).toBe(409);
    expect(
      (
        await castVote(request, token, { postId, commentId, value: -1 })
      ).status(),
    ).toBe(200);
    expect(
      (
        await castVote(request, token, { postId, commentId, value: -1 })
      ).status(),
    ).toBe(409);

    await expectPostScore(request, postId, 1);
    expect(await commentScore(request, postId, commentId)).toBe(-1);
  });

  test("rejects a vote on a missing post or a comment of another post", async ({
    request,
    account,
  }) => {
    const { token, postId } = await seed(request, account);
    const other = await seed(request, account);

    const missingPost = await castVote(request, token, {
      postId: 2_000_000_000,
      value: 1,
    });
    const wrongPost = await castVote(request, token, {
      postId,
      commentId: other.commentId,
      value: 1,
    });

    expect(missingPost.status()).toBe(404);
    expect(wrongPost.status()).toBe(404);
    expect(await commentScore(request, other.postId, other.commentId)).toBe(0);
    await expectPostScore(request, postId, 0);
  });

  test("a non-owner can't change someone else's vote", async ({
    request,
    account,
    otherAccount,
  }) => {
    const { token, postId } = await seed(request, account);
    const voteId = await voteIdOf(
      await castVote(request, token, {
        postId,
        value: 1,
      }),
    );
    const otherToken = await apiLogin(request, otherAccount);

    const res = await changeVote(request, otherToken, voteId, -1);

    expect(res.status()).toBe(404);
    await expectPostScore(request, postId, 1);
  });

  test("updating an unknown vote returns 404", async ({ request, account }) => {
    const { token } = await seed(request, account);

    const res = await changeVote(request, token, 2_000_000_000, 1);

    expect(res.status()).toBe(404);
  });

  test("keeps the score in sync through every transition", async ({
    request,
    account,
    otherAccount,
  }) => {
    const { token, postId } = await seed(request, account);
    const otherToken = await apiLogin(request, otherAccount);

    const mine = await voteIdOf(
      await castVote(request, token, {
        postId,
        value: 1,
      }),
    );
    await expectPostScore(request, postId, 1);

    expect((await changeVote(request, token, mine, -1)).status()).toBe(200);
    await expectPostScore(request, postId, -1);

    expect((await changeVote(request, token, mine, 0)).status()).toBe(200);
    await expectPostScore(request, postId, 0);

    expect((await changeVote(request, token, mine, 1)).status()).toBe(200);
    await expectPostScore(request, postId, 1);

    await castVote(request, otherToken, { postId, value: -1 });
    await expectPostScore(request, postId, 0);
  });
});
