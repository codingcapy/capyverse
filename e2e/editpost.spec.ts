import { randomUUID } from "crypto";
import type { Page } from "@playwright/test";
import { test, expect, login, apiLogin, createPostViaApi } from "./fixtures";
import { feedCard, openPost, openPostMenu, showNewPosts } from "./post-helpers";

const uniqueTitle = (label: string) =>
  `e2e ${label} ${randomUUID().slice(0, 8)}`;

const editor = (page: Page) => page.locator(".ProseMirror");

async function startEditing(page: Page) {
  await openPostMenu(page);
  await page.getByTestId("menu-edit").click();
  await expect(editor(page)).toBeVisible();
}

test.describe("edit post", () => {
  test("edits the post content", async ({ page, request, account }) => {
    const postId = await createPostViaApi(
      request,
      await apiLogin(request, account),
      { title: uniqueTitle("edit"), content: "original content" },
    );
    await login(page, account);
    await openPost(page, postId, account);
    await expect(page.getByText("original content")).toBeVisible();

    await startEditing(page);
    await editor(page).fill("edited content");
    await page.getByRole("button", { name: "Save" }).click();

    await expect(editor(page)).toHaveCount(0);
    await expect(page.getByText("edited content")).toBeVisible();
    await expect(page.getByText("original content")).toHaveCount(0);

    await page.reload();
    await expect(page.getByText("edited content")).toBeVisible();
  });

  test("cancel discards the draft", async ({ page, request, account }) => {
    const postId = await createPostViaApi(
      request,
      await apiLogin(request, account),
      { title: uniqueTitle("edit cancel"), content: "original content" },
    );
    await login(page, account);
    await openPost(page, postId, account);

    await startEditing(page);
    await editor(page).fill("discarded text");
    await page.getByText("Cancel", { exact: true }).click();

    await expect(editor(page)).toHaveCount(0);
    await expect(page.getByText("original content")).toBeVisible();
    await expect(page.getByText("discarded text")).toHaveCount(0);

    // Reopening the editor must show the saved content, not the old draft
    await startEditing(page);
    await expect(editor(page)).toHaveText("original content");
  });

  test("rejects content longer than 10,000 characters", async ({
    page,
    request,
    account,
  }) => {
    const postId = await createPostViaApi(
      request,
      await apiLogin(request, account),
      { title: uniqueTitle("edit too long"), content: "original content" },
    );
    await login(page, account);
    await openPost(page, postId, account);

    await startEditing(page);
    await editor(page).fill("a".repeat(10001));
    await page.getByRole("button", { name: "Save" }).click();

    await expect(
      page.getByText("Post content length max character limit is 10,000"),
    ).toBeVisible();
    await expect(editor(page)).toBeVisible();

    await page.reload();
    await expect(page.getByText("original content")).toBeVisible();
  });

  test("opens the editor from the feed menu", async ({
    page,
    request,
    account,
  }) => {
    const title = uniqueTitle("edit from feed");
    const postId = await createPostViaApi(
      request,
      await apiLogin(request, account),
      { title, content: "original content" },
    );
    await login(page, account);
    await showNewPosts(page);

    const card = feedCard(page, title);
    await card.getByTestId("post-menu-button").click();
    await card.getByTestId("menu-edit").click();

    await expect(page).toHaveURL(`/posts/${postId}`);
    await expect(editor(page)).toBeVisible();
  });

  test("hides edit and delete from a non-owner", async ({
    page,
    request,
    account,
    otherAccount,
  }) => {
    const postId = await createPostViaApi(
      request,
      await apiLogin(request, account),
      { title: uniqueTitle("not mine"), content: "original content" },
    );
    await login(page, otherAccount);
    await openPost(page, postId, otherAccount);

    await openPostMenu(page);

    await expect(page.getByTestId("menu-edit")).toHaveCount(0);
    await expect(page.getByTestId("menu-delete")).toHaveCount(0);
  });

  test("API: rejects an update from a non-owner", async ({
    request,
    account,
    otherAccount,
  }) => {
    const postId = await createPostViaApi(
      request,
      await apiLogin(request, account),
      { title: uniqueTitle("hijack"), content: "original content" },
    );

    const res = await request.post("/api/v0/posts/post/update", {
      headers: {
        Authorization: `Bearer ${await apiLogin(request, otherAccount)}`,
      },
      data: { postId, content: "hijacked" },
    });

    expect(res.status()).toBe(404);
    const { post } = await (
      await request.get(`/api/v0/posts/${postId}`)
    ).json();
    expect(post.content).toBe("original content");
  });

  test("API: rejects an update without a token", async ({
    request,
    account,
  }) => {
    const postId = await createPostViaApi(
      request,
      await apiLogin(request, account),
      { title: uniqueTitle("no token") },
    );

    const res = await request.post("/api/v0/posts/post/update", {
      data: { postId, content: "nope" },
    });

    expect(res.status()).toBe(401);
  });

  test("API: rejects content longer than 10,000 characters", async ({
    request,
    account,
  }) => {
    const token = await apiLogin(request, account);
    const postId = await createPostViaApi(request, token, {
      title: uniqueTitle("api too long"),
    });

    const res = await request.post("/api/v0/posts/post/update", {
      headers: { Authorization: `Bearer ${token}` },
      data: { postId, content: "a".repeat(10001) },
    });

    expect(res.status()).toBe(400);
  });
});
