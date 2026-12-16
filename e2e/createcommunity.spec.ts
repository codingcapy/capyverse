import type { Page } from "@playwright/test";
import { test, expect, login, apiLogin, pngFile } from "./fixtures";
import {
  authHeader,
  communityIsListed,
  createCommunityViaApi,
  uniqueCommunityId,
  uploadCommunityImage,
} from "./community-helpers";

async function openCreateCommunity(page: Page) {
  // Client-side navigation: a hard goto can redirect to /login before the
  // session has been restored.
  await page.getByRole("link", { name: "Start a Community" }).click();
  await expect(page).toHaveURL(/\/createcommunity$/);
}

const submit = (page: Page) => page.getByTestId("create-community-submit");
const formError = (page: Page) => page.getByTestId("create-community-error");

test.describe("create community", () => {
  test("redirects to login when logged out", async ({ page }) => {
    await page.goto("/createcommunity");
    await expect(page).toHaveURL(/\/login$/);
  });

  test("API: rejects a create without a token", async ({ request }) => {
    const res = await request.post("/api/v0/communities", {
      data: { communityId: uniqueCommunityId(), description: "" },
    });
    expect(res.status()).toBe(401);
  });

  test("API: rejects invalid community ids", async ({ request, account }) => {
    const token = await apiLogin(request, account);
    for (const communityId of [
      "ab",
      "has space",
      "a/b",
      "a?b",
      "x".repeat(33),
    ]) {
      const res = await request.post("/api/v0/communities", {
        headers: authHeader(token),
        data: { communityId, description: "" },
      });
      expect(res.status(), communityId).toBe(400);
    }
  });

  test("API: rejects a description longer than 500 characters", async ({
    request,
    account,
  }) => {
    const res = await request.post("/api/v0/communities", {
      headers: authHeader(await apiLogin(request, account)),
      data: { communityId: uniqueCommunityId(), description: "a".repeat(501) },
    });
    expect(res.status()).toBe(400);
  });

  test("API: rejects an unknown visibility", async ({ request, account }) => {
    const res = await request.post("/api/v0/communities", {
      headers: authHeader(await apiLogin(request, account)),
      data: {
        communityId: uniqueCommunityId(),
        description: "",
        visibility: "secret",
      },
    });
    expect(res.status()).toBe(400);
  });

  test("API: rejects icons and banners that weren't uploaded through Capyverse", async ({
    request,
    account,
  }) => {
    const token = await apiLogin(request, account);
    for (const image of [
      "https://example.com/icon.png",
      "data:image/png;base64,iVBORw0KGgo=",
    ]) {
      for (const field of ["icon", "banner"]) {
        const res = await request.post("/api/v0/communities", {
          headers: authHeader(token),
          data: {
            communityId: uniqueCommunityId(),
            description: "",
            [field]: image,
          },
        });
        expect(res.status(), `${field} ${image}`).toBe(400);
      }
    }
  });

  test("API: rejects a duplicate community id", async ({
    request,
    account,
    otherAccount,
  }) => {
    const communityId = await createCommunityViaApi(
      request,
      await apiLogin(request, account),
    );
    const res = await request.post("/api/v0/communities", {
      headers: authHeader(await apiLogin(request, otherAccount)),
      data: { communityId, description: "" },
    });
    expect(res.status()).toBe(409);
  });

  test("API: the creator becomes the only moderator", async ({
    request,
    account,
  }) => {
    const communityId = await createCommunityViaApi(
      request,
      await apiLogin(request, account),
    );
    const res = await request.get(
      `/api/v0/communities/moderators/${communityId}`,
    );
    expect(res.status()).toBe(200);
    const { moderators } = await res.json();
    expect(moderators.map((m: { username: string }) => m.username)).toEqual([
      account.username,
    ]);
  });

  test.describe("logged in", () => {
    test.beforeEach(async ({ page, account }) => {
      await login(page, account);
      await openCreateCommunity(page);
    });

    test("creates a community with just a name", async ({ page }) => {
      const communityId = uniqueCommunityId();
      await page.getByTestId("community-name-input").fill(communityId);
      await submit(page).click();

      await expect(page).toHaveURL(`/c/${communityId}`);
      await expect(page.getByTestId("community-title")).toHaveText(
        `c/${communityId}`,
      );
      // The creator is joined and moderates it
      await expect(page.getByText("Joined", { exact: true })).toBeVisible();
      await expect(page.getByTestId("mod-tools-link")).toBeVisible();
    });

    test("creates a community with a description, images and settings", async ({
      page,
    }) => {
      const communityId = uniqueCommunityId();
      await page.getByTestId("community-name-input").fill(communityId);
      await page
        .getByTestId("community-description-input")
        .fill("a community made by e2e");
      const iconUrl = await uploadCommunityImage(
        page,
        "community-icon-input",
        pngFile("icon.png"),
      );
      await expect(page.getByTestId("community-icon-preview")).toBeVisible();
      const bannerUrl = await uploadCommunityImage(
        page,
        "community-banner-input",
        pngFile("banner.png"),
      );
      await expect(page.getByTestId("community-banner-preview")).toBeVisible();
      await page.getByTestId("visibility-option-restricted").click();
      await page.getByTestId("mature-toggle").click();
      await submit(page).click();

      await expect(page).toHaveURL(`/c/${communityId}`);
      await expect(page.getByTestId("community-icon")).toHaveAttribute(
        "src",
        "https://" + iconUrl,
      );
      await expect(page.getByTestId("community-banner")).toHaveAttribute(
        "src",
        "https://" + bannerUrl,
      );

      await page.getByTestId("mod-tools-link").click();
      await expect(page.getByTestId("mod-description")).toHaveText(
        "a community made by e2e",
      );
      await expect(page.getByTestId("mod-visibility")).toHaveText("restricted");
      await expect(page.getByTestId("mod-mature")).toHaveText("On");
    });

    test("lists a public community on the communities page", async ({
      page,
      request,
    }) => {
      const communityId = uniqueCommunityId();
      await page.getByTestId("community-name-input").fill(communityId);
      await submit(page).click();
      await expect(page).toHaveURL(`/c/${communityId}`);

      expect(await communityIsListed(request, communityId)).toBe(true);

      // The list is paginated, so keep loading until the community shows up
      await page.goto("/communities");
      const link = page
        .getByTestId("community-list-link")
        .filter({ hasText: `c/${communityId}` });
      const loadMore = page.getByRole("button", { name: "Load More" });
      for (let i = 0; i < 50; i++) {
        await expect(link.or(loadMore)).toBeVisible();
        if (await link.isVisible()) break;
        await loadMore.click();
      }
      await expect(link).toBeVisible();
    });

    test("doesn't list a private community", async ({ page, request }) => {
      const communityId = uniqueCommunityId();
      await page.getByTestId("community-name-input").fill(communityId);
      await page.getByTestId("visibility-option-private").click();
      await submit(page).click();
      await expect(page).toHaveURL(`/c/${communityId}`);
      await expect(page.getByTestId("community-title")).toBeVisible();

      expect(await communityIsListed(request, communityId)).toBe(false);
    });

    test("rejects a duplicate community id", async ({
      page,
      request,
      otherAccount,
    }) => {
      const communityId = await createCommunityViaApi(
        request,
        await apiLogin(request, otherAccount),
      );
      await page.getByTestId("community-name-input").fill(communityId);
      await submit(page).click();

      await expect(formError(page)).toHaveText("Community ID already exists");
      await expect(page).toHaveURL(/\/createcommunity$/);
    });

    test("strips characters that aren't allowed in a name", async ({
      page,
    }) => {
      const input = page.getByTestId("community-name-input");
      await input.fill("e2e bad!na/me?");
      await expect(input).toHaveValue("e2ebadname");
    });

    test("requires at least 3 characters", async ({ page }) => {
      await page.getByTestId("community-name-input").fill("ab");
      await submit(page).click();

      await expect(formError(page)).toContainText("at least 3 characters");
      await expect(page).toHaveURL(/\/createcommunity$/);
    });

    test("rejects a description longer than 500 characters", async ({
      page,
    }) => {
      await page.getByTestId("community-name-input").fill(uniqueCommunityId());
      await page
        .getByTestId("community-description-input")
        .fill("a".repeat(501));
      await submit(page).click();

      await expect(formError(page)).toContainText("500 characters");
      await expect(page).toHaveURL(/\/createcommunity$/);
    });

    test("removes an uploaded icon", async ({ page }) => {
      await uploadCommunityImage(page, "community-icon-input", pngFile());
      await expect(page.getByTestId("community-icon-preview")).toBeVisible();

      await page.getByTestId("remove-icon").click();

      await expect(page.getByTestId("community-icon-preview")).toHaveCount(0);
      await expect(page.getByTestId("community-icon-input")).toBeVisible();
    });

    test("rejects an icon over 1MB without uploading it", async ({ page }) => {
      await page.getByTestId("community-icon-input").setInputFiles({
        name: "big.png",
        mimeType: "image/png",
        buffer: Buffer.alloc(1024 * 1024 + 1),
      });

      await expect(formError(page)).toContainText("File size exceeds 1MB");
      await expect(page.getByTestId("community-icon-preview")).toHaveCount(0);
    });

    test("rejects a non-image file", async ({ page }) => {
      const [response] = await Promise.all([
        page.waitForResponse((r) =>
          r.url().endsWith("/api/v0/images/community-upload"),
        ),
        page.getByTestId("community-icon-input").setInputFiles({
          name: "notes.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("not an image"),
        }),
      ]);

      expect(response.status()).toBe(400);
      await expect(formError(page)).toHaveText("Invalid file type");
      await expect(page.getByTestId("community-icon-preview")).toHaveCount(0);
    });
  });
});
