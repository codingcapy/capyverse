import { randomUUID } from "crypto";
import { expect, type APIRequestContext, type Page } from "@playwright/test";

export type Visibility = "public" | "restricted" | "private";

// Ids must start with "e2e_" so e2e/cleanup.ts can find them
export const uniqueCommunityId = () => `e2e_${randomUUID().slice(0, 8)}`;

export const authHeader = (token: string) => ({
  Authorization: `Bearer ${token}`,
});

// The access token is a JWT whose payload carries the user id
export function userIdFromToken(token: string) {
  const payload = JSON.parse(
    Buffer.from(token.split(".")[1]!, "base64url").toString(),
  );
  return payload.id as string;
}

export async function createCommunityViaApi(
  request: APIRequestContext,
  token: string,
  community: {
    communityId?: string;
    description?: string;
    visibility?: Visibility;
    mature?: boolean;
  } = {},
) {
  const communityId = community.communityId ?? uniqueCommunityId();
  const res = await request.post("/api/v0/communities", {
    headers: authHeader(token),
    data: {
      communityId,
      description: community.description ?? "",
      visibility: community.visibility ?? "public",
      mature: community.mature ?? false,
    },
  });
  expect(res.status()).toBe(200);
  return communityId;
}

export async function joinCommunityViaApi(
  request: APIRequestContext,
  token: string,
  communityId: string,
) {
  const res = await request.post("/api/v0/communities/join", {
    headers: authHeader(token),
    data: { communityId },
  });
  expect(res.status()).toBe(200);
}

// Pages through the public community list
export async function communityIsListed(
  request: APIRequestContext,
  communityId: string,
) {
  let cursor: string | null = null;
  do {
    const res = await request.get("/api/v0/communities", {
      params: cursor ? { cursor } : {},
    });
    expect(res.status()).toBe(200);
    const body: {
      communities: { communityId: string }[];
      nextCursor: string | null;
    } = await res.json();
    if (body.communities.some((c) => c.communityId === communityId)) {
      return true;
    }
    cursor = body.nextCursor;
  } while (cursor);
  return false;
}

// Opens the community page, then Mod Tools through the link
export async function openModTools(page: Page, communityId: string) {
  await page.goto(`/c/${communityId}`);
  await page.getByTestId("mod-tools-link").click();
  await expect(page).toHaveURL(`/mod/${communityId}`);
  await expect(page.getByTestId("mod-tab-mods")).toBeVisible();
}

// Uploads a community image through a file input and returns its URL
export async function uploadCommunityImage(
  page: Page,
  inputTestId: string,
  file: Parameters<ReturnType<Page["getByTestId"]>["setInputFiles"]>[0],
) {
  const [response] = await Promise.all([
    page.waitForResponse((r) =>
      r.url().endsWith("/api/v0/images/community-upload"),
    ),
    page.getByTestId(inputTestId).setInputFiles(file),
  ]);
  expect(response.status()).toBe(200);
  return (await response.json()).cloudFrontUrl as string;
}
