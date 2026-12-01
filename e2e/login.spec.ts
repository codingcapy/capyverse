import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

async function submitLogin(page: Page, email: string, password: string) {
  await page.getByPlaceholder("email", { exact: true }).fill(email);
  await page.getByPlaceholder("password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "LOGIN" }).click();
}

test.describe("login", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
  });

  test("logs in with valid credentials", async ({ page, account }) => {
    await submitLogin(page, account.email, account.password);

    await expect(page).toHaveURL("/");
    await expect(
      page.locator("header").getByText(account.username),
    ).toBeVisible();
  });

  test("shows an error for a wrong password", async ({ page, account }) => {
    await submitLogin(page, account.email, "not-the-password");

    await expect(page.getByText("Invalid login credentials")).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
  });

  test("shows an error for an unknown email", async ({ page }) => {
    await submitLogin(page, "nobody@example.com", "password1234");

    await expect(page.getByText("Invalid login credentials")).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
  });

  test("keeps the session after a page reload", async ({ page, account }) => {
    await submitLogin(page, account.email, account.password);
    await expect(
      page.locator("header").getByText(account.username),
    ).toBeVisible();

    await page.reload();

    await expect(
      page.locator("header").getByText(account.username),
    ).toBeVisible();
  });

  test("logout ends the session", async ({ page, account }) => {
    await submitLogin(page, account.email, account.password);
    await page.locator("header").getByText(account.username).click();
    await page.getByText("Logout", { exact: true }).click();

    await expect(
      page.getByRole("link", { name: "Login", exact: true }),
    ).toBeVisible();

    await page.reload();

    await expect(
      page.getByRole("link", { name: "Login", exact: true }),
    ).toBeVisible();
  });

  test("links to the signup page", async ({ page }) => {
    await page.getByRole("link", { name: "Signup" }).click();
    await expect(page).toHaveURL(/\/signup$/);
  });
});
