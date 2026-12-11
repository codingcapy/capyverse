import { randomUUID } from "crypto";
import type { APIRequestContext, Page } from "@playwright/test";
import {
  test,
  expect,
  login,
  apiLogin,
  createPostViaApi,
  type Account,
} from "./fixtures";
import { openPost } from "./post-helpers";

const DELETED = "[This comment has been deleted by the user]";
const TOO_LONG = "Comment content length max character limit is 10,000";

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function createCommentViaApi(
  request: APIRequestContext,
  token: string,
  postId: number,
  content: string,
  parentCommentId?: number,
) {
  const res = await request.post("/api/v0/comments", {
    headers: auth(token),
    data: { postId, content, parentCommentId },
  });
  expect(res.status()).toBe(200);
  return (await res.json()).comment[0].commentId as number;
}

// A fresh post with one comment, both owned by `account`
async function seed(request: APIRequestContext, account: Account) {
  const token = await apiLogin(request, account);
  const postId = await createPostViaApi(request, token, {
    title: `e2e comments ${randomUUID().slice(0, 8)}`,
  });
  const commentId = await createCommentViaApi(
    request,
    token,
    postId,
    "original comment",
  );
  return { token, postId, commentId };
}

async function getComments(
  request: APIRequestContext,
  postId: number,
  query = "",
) {
  const res = await request.get(`/api/v0/comments/${postId}${query}`);
  expect(res.status()).toBe(200);
  return (await res.json()).comments as {
    commentId: number;
    parentCommentId: number | null;
    content: string;
    level: number;
    score: number;
  }[];
}

// The comment itself, without its replies
const comment = (page: Page, id: number) => page.getByTestId(`comment-${id}`);
const newComment = (page: Page) => page.getByTestId("comment-form");
const newCommentInput = (page: Page) =>
  page.getByPlaceholder("Join the conversation");

async function chooseFromMenu(
  page: Page,
  testId: string,
  action: "edit" | "delete",
) {
  const scope = page.getByTestId(testId);
  await scope.getByTestId("comment-menu-button").click();
  await scope.getByTestId(`comment-menu-${action}`).click();
}

test.describe("add comment", () => {
  test("adds a top-level comment", async ({ page, request, account }) => {
    const { postId } = await seed(request, account);
    await login(page, account);
    await openPost(page, postId, account);

    await newCommentInput(page).click();
    await newCommentInput(page).fill("a brand new comment");
    await newComment(page)
      .getByRole("button", { name: "Comment", exact: true })
      .click();

    await expect(page.getByText("a brand new comment")).toBeVisible();
    await expect(newCommentInput(page)).toHaveValue("");
    await page.reload();
    await expect(page.getByText("a brand new comment")).toBeVisible();
  });

  test("replies to a comment", async ({ page, request, account }) => {
    const { postId, commentId } = await seed(request, account);
    await login(page, account);
    await openPost(page, postId, account);

    const parent = comment(page, commentId);
    await parent.getByText("Reply", { exact: true }).click();
    await parent.getByPlaceholder("Add your reply").fill("nested reply");
    await parent.getByRole("button", { name: "Comment", exact: true }).click();

    await expect(page.getByText("nested reply")).toBeVisible();
    await expect(parent.getByPlaceholder("Add your reply")).toHaveCount(0);

    const reply = (await getComments(request, postId)).find(
      (c) => c.content === "nested reply",
    );
    expect(reply).toMatchObject({ parentCommentId: commentId, level: 1 });
  });

  test("cancel discards the draft", async ({ page, request, account }) => {
    const { postId } = await seed(request, account);
    await login(page, account);
    await openPost(page, postId, account);

    await newCommentInput(page).click();
    await newCommentInput(page).fill("never posted");
    await newComment(page).getByText("Cancel", { exact: true }).click();

    await expect(newCommentInput(page)).toHaveValue("");
    expect(await getComments(request, postId)).toHaveLength(1);
  });

  test("rejects a comment longer than 10,000 characters", async ({
    page,
    request,
    account,
  }) => {
    const { postId } = await seed(request, account);
    await login(page, account);
    await openPost(page, postId, account);

    await newCommentInput(page).click();
    await newCommentInput(page).fill("a".repeat(10001));
    await newComment(page)
      .getByRole("button", { name: "Comment", exact: true })
      .click();

    await expect(page.getByText(TOO_LONG)).toBeVisible();
    expect(await getComments(request, postId)).toHaveLength(1);
  });

  test("redirects to login when logged out", async ({
    page,
    request,
    account,
  }) => {
    const { postId } = await seed(request, account);
    await page.goto(`/posts/${postId}`);

    await newCommentInput(page).click();

    await expect(page).toHaveURL(/\/login$/);
  });
});

test.describe("edit comment", () => {
  test("saves the new content", async ({ page, request, account }) => {
    const { postId, commentId } = await seed(request, account);
    await login(page, account);
    await openPost(page, postId, account);

    await chooseFromMenu(page, `comment-${commentId}`, "edit");
    const input = comment(page, commentId).getByPlaceholder(
      "Edit your comment",
    );
    await expect(input).toHaveValue("original comment");
    await input.fill("edited comment");
    await page.getByRole("button", { name: "Save Edits" }).click();

    await expect(input).toHaveCount(0);
    await expect(page.getByText("edited comment")).toBeVisible();
    await page.reload();
    await expect(page.getByText("edited comment")).toBeVisible();
    await expect(page.getByText("original comment")).toHaveCount(0);
  });

  test("cancel discards the draft", async ({ page, request, account }) => {
    const { postId, commentId } = await seed(request, account);
    await login(page, account);
    await openPost(page, postId, account);

    await chooseFromMenu(page, `comment-${commentId}`, "edit");
    const own = comment(page, commentId);
    const input = own.getByPlaceholder("Edit your comment");
    await input.fill("discarded text");
    await own.getByText("Cancel", { exact: true }).click();

    await expect(own.getByText("original comment")).toBeVisible();
    await chooseFromMenu(page, `comment-${commentId}`, "edit");
    await expect(input).toHaveValue("original comment");
  });

  test("opening a reply keeps the edit draft", async ({
    page,
    request,
    account,
  }) => {
    const { postId, commentId } = await seed(request, account);
    await login(page, account);
    await openPost(page, postId, account);

    await chooseFromMenu(page, `comment-${commentId}`, "edit");
    const own = comment(page, commentId);
    await own.getByPlaceholder("Edit your comment").fill("my draft");
    await own.getByText("Reply", { exact: true }).click();

    await expect(own.getByPlaceholder("Edit your comment")).toHaveValue(
      "my draft",
    );
    await expect(own.getByPlaceholder("Add your reply")).toHaveValue("");
  });

  test("rejects content longer than 10,000 characters", async ({
    page,
    request,
    account,
  }) => {
    const { postId, commentId } = await seed(request, account);
    await login(page, account);
    await openPost(page, postId, account);

    await chooseFromMenu(page, `comment-${commentId}`, "edit");
    await page.getByPlaceholder("Edit your comment").fill("a".repeat(10001));
    await page.getByRole("button", { name: "Save Edits" }).click();

    await expect(page.getByText(TOO_LONG)).toBeVisible();
    const [saved] = await getComments(request, postId);
    expect(saved!.content).toBe("original comment");
  });

  test("opens the editor from a profile page", async ({
    page,
    request,
    account,
  }) => {
    const { postId, commentId } = await seed(request, account);
    await login(page, account);
    await page.goto(`/u/${account.username}`);

    await chooseFromMenu(page, `comment-thumbnail-${commentId}`, "edit");

    await expect(page).toHaveURL(`/posts/${postId}`);
    await expect(page.getByPlaceholder("Edit your comment")).toHaveValue(
      "original comment",
    );
  });
});

test.describe("delete comment", () => {
  test("deletes and locks the comment", async ({ page, request, account }) => {
    const { postId, commentId } = await seed(request, account);
    await login(page, account);
    await openPost(page, postId, account);

    await chooseFromMenu(page, `comment-${commentId}`, "delete");
    await page.getByText("DELETE", { exact: true }).click();

    const own = comment(page, commentId);
    await expect(own.getByText(DELETED)).toBeVisible();
    await expect(own.getByTestId("comment-menu-button")).toHaveCount(0);
    await expect(own.getByText("Reply", { exact: true })).toBeVisible();
    await page.reload();
    await expect(own.getByText(DELETED)).toBeVisible();
    await expect(page.getByText("original comment")).toHaveCount(0);
  });

  test("cancel keeps the comment", async ({ page, request, account }) => {
    const { postId, commentId } = await seed(request, account);
    await login(page, account);
    await openPost(page, postId, account);

    await chooseFromMenu(page, `comment-${commentId}`, "delete");
    await page.getByText("CANCEL", { exact: true }).click();

    await expect(page.getByText("Delete Comment?")).toHaveCount(0);
    await expect(page.getByText("original comment")).toBeVisible();
  });

  test("keeps the replies", async ({ page, request, account }) => {
    const { token, postId, commentId } = await seed(request, account);
    await createCommentViaApi(
      request,
      token,
      postId,
      "surviving reply",
      commentId,
    );
    await login(page, account);
    await openPost(page, postId, account);

    await chooseFromMenu(page, `comment-${commentId}`, "delete");
    await page.getByText("DELETE", { exact: true }).click();

    await expect(page.getByText(DELETED)).toBeVisible();
    await expect(page.getByText("surviving reply")).toBeVisible();
  });

  test("deletes from a profile page", async ({ page, request, account }) => {
    const { commentId } = await seed(request, account);
    await login(page, account);
    await page.goto(`/u/${account.username}`);

    await chooseFromMenu(page, `comment-thumbnail-${commentId}`, "delete");
    await page.getByText("DELETE", { exact: true }).click();

    const thumbnail = page.getByTestId(`comment-thumbnail-${commentId}`);
    await expect(thumbnail.getByText(DELETED)).toBeVisible();
    await expect(thumbnail.getByTestId("comment-menu-button")).toHaveCount(0);
  });
});

test.describe("comment permissions and API", () => {
  test("hides the menu from a non-owner", async ({
    page,
    request,
    account,
    otherAccount,
  }) => {
    const { postId, commentId } = await seed(request, account);
    await login(page, otherAccount);
    await openPost(page, postId, otherAccount);

    const own = comment(page, commentId);
    await expect(own.getByText("original comment")).toBeVisible();
    await expect(own.getByTestId("comment-menu-button")).toHaveCount(0);
  });

  test("rejects changes from a non-owner or without a token", async ({
    request,
    account,
    otherAccount,
  }) => {
    const { postId, commentId } = await seed(request, account);
    const other = auth(await apiLogin(request, otherAccount));
    const update = "/api/v0/comments/comment/update";
    const remove = "/api/v0/comments/comment/delete";

    for (const [headers, status] of [
      [other, 404],
      [{}, 401],
    ] as const) {
      const updated = await request.post(update, {
        headers,
        data: { commentId, content: "hijacked" },
      });
      expect(updated.status()).toBe(status);
      const removed = await request.post(remove, {
        headers,
        data: { commentId },
      });
      expect(removed.status()).toBe(status);
    }

    const [saved] = await getComments(request, postId);
    expect(saved!.content).toBe("original comment");
  });

  test("a deleted comment can't be changed but can be replied to", async ({
    request,
    account,
  }) => {
    const { token, postId, commentId } = await seed(request, account);
    const headers = auth(token);
    const remove = () =>
      request.post("/api/v0/comments/comment/delete", {
        headers,
        data: { commentId },
      });

    expect((await remove()).status()).toBe(200);
    expect((await remove()).status()).toBe(404);
    const updated = await request.post("/api/v0/comments/comment/update", {
      headers,
      data: { commentId, content: "back again" },
    });
    expect(updated.status()).toBe(404);
    await createCommentViaApi(request, token, postId, "reply", commentId);
  });

  test("validates content and parent", async ({ request, account }) => {
    const { token, postId, commentId } = await seed(request, account);
    const headers = auth(token);

    for (const content of ["", "   ", "a".repeat(10001)]) {
      const created = await request.post("/api/v0/comments", {
        headers,
        data: { postId, content },
      });
      expect(created.status()).toBe(400);
      const updated = await request.post("/api/v0/comments/comment/update", {
        headers,
        data: { commentId, content },
      });
      expect(updated.status()).toBe(400);
    }

    // A parent that belongs to a different post
    const otherPost = await seed(request, account);
    const res = await request.post("/api/v0/comments", {
      headers,
      data: { postId, content: "x", parentCommentId: otherPost.commentId },
    });
    expect(res.status()).toBe(404);
  });

  test("ignores a client-supplied score and level", async ({
    request,
    account,
  }) => {
    const { token, postId } = await seed(request, account);
    const res = await request.post("/api/v0/comments", {
      headers: auth(token),
      data: { postId, content: "cheater", score: 999, level: 7 },
    });
    expect(res.status()).toBe(200);
    expect((await res.json()).comment[0]).toMatchObject({
      score: 0,
      level: 0,
    });
  });

  test("keeps replies on the same page as their parent", async ({
    request,
    account,
  }) => {
    const { token, postId, commentId } = await seed(request, account);
    const newer = await createCommentViaApi(request, token, postId, "newer");
    const reply = await createCommentViaApi(
      request,
      token,
      postId,
      "late reply",
      commentId,
    );

    const first = await getComments(request, postId, "?limit=1");
    expect(first.map((c) => c.commentId)).toEqual([newer]);
    const second = await getComments(
      request,
      postId,
      `?limit=1&cursorCommentId=${newer}`,
    );
    expect(second.map((c) => c.commentId)).toEqual([commentId, reply]);
  });
});
