import { test as base, expect } from "@playwright/test";
import { randomUUID } from "crypto";

export type Account = { username: string; email: string; password: string };

export function makeAccount(): Account {
  const id = randomUUID().replace(/-/g, "").slice(0, 12);
  return {
    username: `e2e_${id}`,
    email: `e2e_${id}@example.com`,
    password: "password1234",
  };
}

export const test = base.extend<{ account: Account }>({
  // Unique fake IP per test so the rate limiters never trip
  extraHTTPHeaders: async ({}, use) => {
    await use({ "x-forwarded-for": `e2e-${randomUUID()}` });
  },
  // Pre-registered user, created through the API (only runs when a test asks for it)
  account: async ({ request }, use) => {
    const account = makeAccount();
    const res = await request.post("/api/v0/users", { data: account });
    expect(res.status()).toBe(200);
    await use(account);
  },
});

export { expect };
