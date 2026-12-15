import {
  test as base,
  expect,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { randomUUID } from "crypto";
import { S3Client, DeleteObjectsCommand } from "@aws-sdk/client-s3";

export type Account = { username: string; email: string; password: string };

export function makeAccount(): Account {
  const id = randomUUID().replace(/-/g, "").slice(0, 12);
  return {
    username: `e2e_${id}`,
    email: `e2e_${id}@example.com`,
    password: "password1234",
  };
}

export async function login(page: Page, a: Account) {
  await page.goto("/login");
  await page.getByPlaceholder("email", { exact: true }).fill(a.email);
  await page.getByPlaceholder("password", { exact: true }).fill(a.password);
  await page.getByRole("button", { name: "LOGIN" }).click();
  await expect(page.locator("header").getByText(a.username)).toBeVisible();
}

// 1x1 transparent PNG. The server only checks the mime type, not the bytes.
const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export function pngFile(name = "test.png") {
  return {
    name,
    mimeType: "image/png",
    buffer: Buffer.from(PNG_1X1, "base64"),
  };
}

// Server keys look like `${NODE_ENV}/images/${uuid}-${timestamp}.${ext}`
const KEY_PATTERN =
  /^[^/]+\/images\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-\d+\.(png|jpe?g|gif|webp)$/;

function keyFromUrl(url: string): string | null {
  const key = url.match(/[^/]+\/images\/[^/]+$/)?.[0];
  if (!key || !KEY_PATTERN.test(key)) return null;
  const prefix = process.env.E2E_S3_PREFIX;
  if (prefix && !key.startsWith(`${prefix}/`)) return null;
  return key;
}

async function deleteS3Keys(keys: string[]) {
  const bucket = process.env.AWS_IMAGE_BUCKET_NAME;
  const region = process.env.AWS_IMAGE_BUCKET_REGION;
  const accessKeyId = process.env.AWS_ACCESS_KEY;
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
  if (!bucket || !region || !accessKeyId || !secretAccessKey) {
    throw new Error(
      `S3 cleanup needs the AWS_* env vars in the Playwright process. Leaked keys: ${keys.join(", ")}`,
    );
  }
  const s3 = new S3Client({
    region,
    credentials: { accessKeyId, secretAccessKey },
  });
  const out = await s3.send(
    new DeleteObjectsCommand({
      Bucket: bucket,
      Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
    }),
  );
  if (out.Errors?.length) {
    throw new Error(`S3 cleanup failed: ${JSON.stringify(out.Errors)}`);
  }
}

// Logs in through the API and returns the access token
export async function apiLogin(request: APIRequestContext, a: Account) {
  const res = await request.post("/api/v0/user/login", {
    data: { email: a.email, password: a.password },
  });
  expect(res.status()).toBe(200);
  const token = (await res.json()).result.token as string | null;
  expect(token).toBeTruthy();
  return token!;
}

// Creates a text post through the API and returns its id
export async function createPostViaApi(
  request: APIRequestContext,
  token: string,
  post: { title: string; content?: string },
) {
  const res = await request.post("/api/v0/posts", {
    headers: { Authorization: `Bearer ${token}` },
    data: { title: post.title, content: post.content ?? "", communityId: null },
  });
  expect(res.status()).toBe(200);
  return (await res.json()).postResult.postId as number;
}

// Creates a comment through the API and returns its id
export async function createCommentViaApi(
  request: APIRequestContext,
  token: string,
  postId: number,
  content: string,
  parentCommentId?: number,
) {
  const res = await request.post("/api/v0/comments", {
    headers: { Authorization: `Bearer ${token}` },
    data: { postId, content, parentCommentId },
  });
  expect(res.status()).toBe(200);
  return (await res.json()).comment[0].commentId as number;
}

export const test = base.extend<{
  account: Account;
  otherAccount: Account;
  uploadedKeys: string[];
}>({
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
  // A second pre-registered user, for authorization tests
  otherAccount: async ({ request }, use) => {
    const account = makeAccount();
    const res = await request.post("/api/v0/users", { data: account });
    expect(res.status()).toBe(200);
    await use(account);
  },
  // Records every successful image upload made by the page and deletes those
  // objects from S3 afterwards, even if the test failed before posting.
  uploadedKeys: [
    async ({ page }, use) => {
      const keys: string[] = [];
      const pending: Promise<void>[] = [];
      page.on("response", (res) => {
        if (
          res.request().method() !== "POST" ||
          !/\/api\/v0\/images\/(community-)?upload$/.test(res.url())
        )
          return;
        pending.push(
          (async () => {
            try {
              const body = await res.json();
              if (!body?.success || !body.cloudFrontUrl) return;
              const key = keyFromUrl(body.cloudFrontUrl);
              if (key) keys.push(key);
              else
                console.warn(
                  `Refusing to track unexpected S3 key for ${body.cloudFrontUrl}`,
                );
            } catch {
              // non-JSON response, nothing was uploaded
            }
          })(),
        );
      });
      await use(keys);
      await Promise.all(pending);
      if (keys.length > 0) await deleteS3Keys(keys);
    },
    { auto: true },
  ],
});

export { expect };
