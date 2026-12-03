import type { Page } from "@playwright/test";
import { randomUUID } from "crypto";
import { test, expect, login, pngFile } from "./fixtures";

const uniqueTitle = (label: string) =>
  `e2e ${label} ${randomUUID().slice(0, 8)}`;

const uuidOf = (url: string) =>
  url.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/)![0];

const dots = (page: Page) => page.getByTestId("image-dot");
const previewImage = (page: Page) => page.getByTestId("preview-image");
const nextArrow = (page: Page) => page.getByRole("button", { name: "›" });
const prevArrow = (page: Page) => page.getByRole("button", { name: "‹" });

async function openCreatePost(page: Page) {
  // Client-side navigation: a hard page.goto("/createpost") can redirect to
  // /login before the session has been restored.
  await page.getByRole("link", { name: "+ Create" }).click();
  await expect(page).toHaveURL(/\/createpost$/);
}

async function uploadImage(page: Page, file = pngFile()) {
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/v0/images/upload")),
    page.getByTestId("image-upload-input").setInputFiles(file),
  ]);
  return response;
}

// Uploads sequentially (the page ignores a file chosen while an upload is
// pending) and returns the CloudFront URLs in upload order.
async function uploadImages(page: Page, count: number) {
  const urls: string[] = [];
  for (let i = 0; i < count; i++) {
    const res = await uploadImage(page, pngFile(`img-${i}.png`));
    expect(res.status()).toBe(200);
    urls.push((await res.json()).cloudFrontUrl);
    await expect(dots(page)).toHaveCount(i + 1);
  }
  return urls;
}

async function submitPost(page: Page) {
  await page.getByRole("button", { name: "POST", exact: true }).click();
}

async function showNewPosts(page: Page) {
  await page.getByTestId("sort-toggle").click();
  await page.getByTestId("sort-option-new").click();
}

// The title also shows up in the sidebar's recent posts, and the feed renders
// before the sidebar, so .first() is the feed entry.
const feedTitle = (page: Page, title: string) => page.getByText(title).first();

test.describe("create post", () => {
  test("redirects to login when logged out", async ({ page }) => {
    await page.goto("/createpost");
    await expect(page).toHaveURL(/\/login$/);
  });

  test.describe("logged in", () => {
    test.beforeEach(async ({ page, account }) => {
      await login(page, account);
      await openCreatePost(page);
    });

    test("creates a text-only post", async ({ page }) => {
      const title = uniqueTitle("text only");
      await page.getByPlaceholder("Title").fill(title);
      await page.locator(".ProseMirror").fill("hello from e2e");
      await submitPost(page);

      await expect(page).toHaveURL("/");
      await showNewPosts(page);
      await expect(feedTitle(page, title)).toBeVisible();
    });

    test("rejects a title longer than 400 characters", async ({ page }) => {
      await page.getByPlaceholder("Title").fill("a".repeat(401));
      await submitPost(page);

      await expect(
        page.getByText("Title content length max character limit is 400"),
      ).toBeVisible();
      await expect(page).toHaveURL(/\/createpost$/);
    });

    test("rejects content longer than 10,000 characters", async ({ page }) => {
      await page.getByPlaceholder("Title").fill(uniqueTitle("long content"));
      await page.locator(".ProseMirror").fill("a".repeat(10001));
      await submitPost(page);

      await expect(
        page.getByText("Post content length max character limit is 10,000"),
      ).toBeVisible();
      await expect(page).toHaveURL(/\/createpost$/);
    });

    test("creates a post with one image", async ({ page }) => {
      const title = uniqueTitle("one image");
      const [url] = await uploadImages(page, 1);
      await expect(previewImage(page)).toBeVisible();

      await page.getByPlaceholder("Title").fill(title);
      await submitPost(page);

      await expect(page).toHaveURL("/");
      await showNewPosts(page);
      await expect(feedTitle(page, title)).toBeVisible();
      await expect(
        page.locator(`img[src*="${uuidOf(url!)}"]`).first(),
      ).toBeVisible();
    });

    test("creates a post with several images and shows the first upload in the feed", async ({
      page,
    }) => {
      const title = uniqueTitle("three images");
      const urls = await uploadImages(page, 3);

      // Carousel navigation
      await expect(prevArrow(page)).toBeVisible();
      const firstSrc = await previewImage(page).getAttribute("src");
      await nextArrow(page).click();
      await expect(previewImage(page)).not.toHaveAttribute("src", firstSrc!);
      await prevArrow(page).click();
      await expect(previewImage(page)).toHaveAttribute("src", firstSrc!);

      await page.getByPlaceholder("Title").fill(title);
      await submitPost(page);

      await expect(page).toHaveURL("/");
      await showNewPosts(page);
      await expect(feedTitle(page, title)).toBeVisible();
      // The feed uses the image with the lowest imageId, i.e. the first upload
      await expect(
        page.locator(`img[src*="${uuidOf(urls[0]!)}"]`).first(),
      ).toBeVisible();
    });

    test("removes an image before posting", async ({ page }) => {
      const title = uniqueTitle("delete image");
      await uploadImages(page, 2);
      const removedSrc = await previewImage(page).getAttribute("src");

      await page.getByTestId("delete-image-button").click();

      await expect(dots(page)).toHaveCount(1);
      await expect(nextArrow(page)).toHaveCount(0);
      await expect(previewImage(page)).not.toHaveAttribute("src", removedSrc!);

      await page.getByPlaceholder("Title").fill(title);
      await submitPost(page);

      await expect(page).toHaveURL("/");
      await showNewPosts(page);
      await expect(feedTitle(page, title)).toBeVisible();
      await expect(
        page.locator(`img[src*="${uuidOf(removedSrc!)}"]`),
      ).toHaveCount(0);
    });

    // Known bug: activeImageIndex isn't clamped after deleting the last item
    test.fixme("shows the remaining image after deleting the last one in the carousel", async ({
      page,
    }) => {
      await uploadImages(page, 2);
      await nextArrow(page).click();
      await page.getByTestId("delete-image-button").click();

      await expect(dots(page)).toHaveCount(1);
      await expect(previewImage(page)).toBeVisible();
    });

    test("rejects a sixth image", async ({ page }) => {
      await uploadImages(page, 5);

      const res = await uploadImage(page, pngFile("sixth.png"));

      expect(res.status()).toBe(409);
      await expect(dots(page)).toHaveCount(5);
    });

    test("rejects a non-image file", async ({ page }) => {
      const res = await uploadImage(page, {
        name: "notes.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("not an image"),
      });

      expect(res.status()).toBe(400);
      await expect(dots(page)).toHaveCount(0);
      await expect(
        page.getByText("Drag and drop or upload images"),
      ).toBeVisible();
    });
  });
});
