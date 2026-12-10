import type { Page } from "@playwright/test";
import { expect, type Account } from "./fixtures";

export const DELETED_PLACEHOLDER = "[This post has been deleted by the user]";

// Hard-loads a post page. Pass the logged-in account so we wait for the
// session to be restored (it happens asynchronously after a hard load);
// otherwise "no Edit option" assertions could pass before the user is known.
export async function openPost(page: Page, postId: number, as?: Account) {
  await page.goto(`/posts/${postId}`);
  if (as) {
    await expect(page.locator("header").getByText(as.username)).toBeVisible();
  }
}

export async function openPostMenu(page: Page) {
  await page.getByTestId("post-menu-button").click();
  await expect(page.getByTestId("post-menu")).toBeVisible();
}

export async function showNewPosts(page: Page) {
  await page.getByTestId("sort-toggle").click();
  await page.getByTestId("sort-option-new").click();
}

// The feed card of a post, found by its (unique) title
export const feedCard = (page: Page, title: string) =>
  page.getByTestId("post-thumbnail").filter({ hasText: title });
