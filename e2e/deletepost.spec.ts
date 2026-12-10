import { randomUUID } from "crypto";
import type { Page } from "@playwright/test";
import {
  test,
  expect,
  login,
  apiLogin,
  createPostViaApi,
  pngFile,
} from "./fixtures";
import {
  DELETED_PLACEHOLDER,
  feedCard,
  openPost,
  openPostMenu,
  showNewPosts,
} from "./post-helpers";

const uniqueTitle = (label: string) =>
  `e2e ${label} ${randomUUID().slice(0, 8)}`;

const uuidOf = (url: string) =>
  url.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/)![0];

// Creates a post with one image through the UI, then opens it from the feed.
// Returns the post id and the uuid in the image's URL.
async function createPostWithImage(page: Page, title: string) {
  await page.getByRole("link", { name: "+ Create" }).click();
  await expect(page).toHaveURL(/\/createpost$/);
  const [upload] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/v0/images/upload")),
    page.getByTestId("image-upload-input").setInputFiles(pngFile()),
  ]);
  expect(upload.status()).toBe(200);
  const { cloudFrontUrl } = await upload.json();
  await expect(page.getByTestId("image-dot")).toHaveCount(1);

  await page.getByPlaceholder("Title").fill(title);
  await page.getByRole("button", { name: "POST", exact: true }).click();
  await expect(page).toHaveURL("/");

  await showNewPosts(page);
  await feedCard(page, title).getByText(title).click();
  await expect(page).toHaveURL(/\/posts\/\d+$/);
  // The URL changes before the post route finishes loading; wait until the
  // feed is gone so later locators can't match feed cards.
  await expect(page.getByTestId("post-thumbnail")).toHaveCount(0);
  return {
    postId: Number(page.url().match(/\/posts\/(\d+)$/)![1]),
    imageUuid: uuidOf(cloudFrontUrl),
  };
}

test.describe("delete post", () => {
  test("cancel keeps the post", async ({ page, request, account }) => {
    const postId = await createPostViaApi(
      request,
      await apiLogin(request, account),
      { title: uniqueTitle("delete cancel"), content: "original content" },
    );
    await login(page, account);
    await openPost(page, postId, account);

    await openPostMenu(page);
    await page.getByTestId("menu-delete").click();
    await expect(page.getByText("Delete Post?")).toBeVisible();
    await page.getByText("CANCEL", { exact: true }).click();

    await expect(page.getByText("Delete Post?")).toHaveCount(0);
    await expect(page.getByText("original content")).toBeVisible();
    await expect(page.getByText(DELETED_PLACEHOLDER)).toHaveCount(0);
  });

  test("deletes a post from its page", async ({ page, request, account }) => {
    const title = uniqueTitle("delete");
    const postId = await createPostViaApi(
      request,
      await apiLogin(request, account),
      { title, content: "original content" },
    );
    await login(page, account);
    await openPost(page, postId, account);

    await openPostMenu(page);
    await page.getByTestId("menu-delete").click();
    await page.getByText("DELETE", { exact: true }).click();

    await expect(page.getByText(DELETED_PLACEHOLDER)).toBeVisible();
    await expect(page.getByText("original content")).toHaveCount(0);

    await page.reload();
    await expect(page.getByText(title)).toBeVisible();
    await expect(page.getByText(DELETED_PLACEHOLDER)).toBeVisible();
    await expect(page.getByText("original content")).toHaveCount(0);
  });

  test("deletes a post from the feed", async ({ page, request, account }) => {
    const title = uniqueTitle("delete from feed");
    await createPostViaApi(request, await apiLogin(request, account), {
      title,
      content: "original content",
    });
    await login(page, account);
    await showNewPosts(page);

    const card = feedCard(page, title);
    await expect(card).toContainText("original content");
    await card.getByTestId("post-menu-button").click();
    await card.getByTestId("menu-delete").click();
    await card.getByText("DELETE", { exact: true }).click();

    await expect(card).toContainText(DELETED_PLACEHOLDER);
    await expect(card).not.toContainText("original content");
  });

  test("removes the post's images", async ({ page, account }) => {
    await login(page, account);
    const { imageUuid } = await createPostWithImage(
      page,
      uniqueTitle("delete with image"),
    );
    const image = page.locator(`img[src*="${imageUuid}"]`);
    await expect(image.first()).toBeVisible();

    await openPostMenu(page);
    await page.getByTestId("menu-delete").click();
    await page.getByText("DELETE", { exact: true }).click();

    await expect(page.getByText(DELETED_PLACEHOLDER)).toBeVisible();
    await expect(image).toHaveCount(0);

    await page.reload();
    await expect(page.getByText(DELETED_PLACEHOLDER)).toBeVisible();
    await expect(image).toHaveCount(0);
  });

  test("API: a non-owner can't delete a post or its images", async ({
    page,
    request,
    account,
    otherAccount,
  }) => {
    const title = uniqueTitle("not yours");
    await login(page, account);
    const { postId, imageUuid } = await createPostWithImage(page, title);

    const res = await request.post("/api/v0/posts/post/delete", {
      headers: {
        Authorization: `Bearer ${await apiLogin(request, otherAccount)}`,
      },
      data: { postId },
    });
    expect(res.status()).toBe(404);

    await page.reload();
    await expect(page.getByText(title)).toBeVisible();
    await expect(page.getByText(DELETED_PLACEHOLDER)).toHaveCount(0);
    await expect(
      page.locator(`img[src*="${imageUuid}"]`).first(),
    ).toBeVisible();
  });

  test("API: rejects a delete without a token", async ({
    request,
    account,
  }) => {
    const postId = await createPostViaApi(
      request,
      await apiLogin(request, account),
      { title: uniqueTitle("no token") },
    );

    const res = await request.post("/api/v0/posts/post/delete", {
      data: { postId },
    });

    expect(res.status()).toBe(401);
  });
});
