import type { Page } from "@playwright/test";
import { test, expect, makeAccount, type Account } from "./fixtures";

async function submitSignup(page: Page, a: Account) {
  await page.getByPlaceholder("username", { exact: true }).fill(a.username);
  await page.getByPlaceholder("email", { exact: true }).fill(a.email);
  await page.getByPlaceholder("password", { exact: true }).fill(a.password);
  await page.getByRole("button", { name: /sign up/i }).click();
}

test.describe("register", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/signup");
  });

  test("creates an account and logs the user in", async ({ page }) => {
    const newUser = makeAccount();
    await submitSignup(page, newUser);

    await expect(page).toHaveURL("/");
    await expect(
      page.locator("header").getByText(newUser.username),
    ).toBeVisible();
  });

  test("rejects an email that is already registered", async ({
    page,
    account,
  }) => {
    await submitSignup(page, { ...makeAccount(), email: account.email });

    await expect(
      page.getByText("An account with this email already exists"),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/signup$/);
  });

  test("rejects a username that is already taken", async ({
    page,
    account,
  }) => {
    await submitSignup(page, { ...makeAccount(), username: account.username });

    await expect(
      page.getByText("An account with this username already exists"),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/signup$/);
  });

  test("rejects a password shorter than 8 characters", async ({ page }) => {
    await submitSignup(page, { ...makeAccount(), password: "short" });

    // zValidator's 400 body has no `message`, so the frontend shows its generic text
    await expect(page.getByText(/issue creating your account/i)).toBeVisible();
    await expect(page).toHaveURL(/\/signup$/);
  });

  test("links to the login page", async ({ page }) => {
    await page
      .getByRole("link", { name: "Login", exact: true })
      .first()
      .click();
    await expect(page).toHaveURL(/\/login$/);
  });
});
