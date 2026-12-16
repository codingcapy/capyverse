import type { Page } from "@playwright/test";
import { test, expect, login, apiLogin, pngFile } from "./fixtures";
import {
  authHeader,
  communityIsListed,
  createCommunityViaApi,
  joinCommunityViaApi,
  openModTools,
  uniqueCommunityId,
  uploadCommunityImage,
  userIdFromToken,
} from "./community-helpers";

const save = (page: Page) => page.getByText("Save", { exact: true });
const cancel = (page: Page) => page.getByText("Cancel", { exact: true });
const usernameCell = (page: Page, username: string) =>
  page.getByTestId("member-username").filter({ hasText: username });

test.describe("edit community", () => {
  test("edits the description", async ({ page, request, account }) => {
    const communityId = await createCommunityViaApi(
      request,
      await apiLogin(request, account),
      { description: "original description" },
    );
    await login(page, account);
    await openModTools(page, communityId);
    await expect(page.getByTestId("mod-description")).toHaveText(
      "original description",
    );

    await page.getByTestId("mod-edit-description").click();
    const input = page.getByTestId("mod-description-input");
    await expect(input).toHaveValue("original description");
    await input.fill("edited description");
    await save(page).click();

    await expect(input).toHaveCount(0);
    await expect(page.getByTestId("mod-description")).toHaveText(
      "edited description",
    );
    const { community } = await (
      await request.get(`/api/v0/communities/${communityId}`)
    ).json();
    expect(community.description).toBe("edited description");
  });

  test("cancel discards the description draft", async ({
    page,
    request,
    account,
  }) => {
    const communityId = await createCommunityViaApi(
      request,
      await apiLogin(request, account),
      { description: "original description" },
    );
    await login(page, account);
    await openModTools(page, communityId);

    await page.getByTestId("mod-edit-description").click();
    await page.getByTestId("mod-description-input").fill("discarded text");
    await cancel(page).click();

    await expect(page.getByTestId("mod-description-input")).toHaveCount(0);
    await expect(page.getByTestId("mod-description")).toHaveText(
      "original description",
    );
    // Reopening must show the saved description, not the old draft
    await page.getByTestId("mod-edit-description").click();
    await expect(page.getByTestId("mod-description-input")).toHaveValue(
      "original description",
    );
  });

  test("toggles the mature setting", async ({ page, request, account }) => {
    const communityId = await createCommunityViaApi(
      request,
      await apiLogin(request, account),
    );
    await login(page, account);
    await openModTools(page, communityId);
    await expect(page.getByTestId("mod-mature")).toHaveText("Off");

    await page.getByTestId("mod-edit-mature").click();
    await page.getByTestId("mature-toggle").click();
    await save(page).click();
    await expect(page.getByTestId("mod-mature")).toHaveText("On");

    await page.getByTestId("mod-edit-mature").click();
    await page.getByTestId("mature-toggle").click();
    await save(page).click();
    await expect(page.getByTestId("mod-mature")).toHaveText("Off");
  });

  test("making a community private hides it from everyone but members", async ({
    page,
    request,
    account,
    otherAccount,
  }) => {
    const token = await apiLogin(request, account);
    const otherToken = await apiLogin(request, otherAccount);
    const communityId = await createCommunityViaApi(request, token);
    expect(await communityIsListed(request, communityId)).toBe(true);
    await login(page, account);
    await openModTools(page, communityId);

    await page.getByTestId("mod-edit-visibility").click();
    await page.getByTestId("visibility-option-private").click();
    await save(page).click();

    await expect(page.getByTestId("mod-visibility")).toHaveText("private");
    expect(await communityIsListed(request, communityId)).toBe(false);
    const url = `/api/v0/communities/${communityId}`;
    expect((await request.get(url)).status()).toBe(403);
    expect(
      (await request.get(url, { headers: authHeader(otherToken) })).status(),
    ).toBe(403);
    expect(
      (await request.get(url, { headers: authHeader(token) })).status(),
    ).toBe(200);
  });

  test("changes the community icon", async ({ page, request, account }) => {
    const communityId = await createCommunityViaApi(
      request,
      await apiLogin(request, account),
    );
    await login(page, account);
    await page.goto(`/c/${communityId}`);
    const icon = page.getByTestId("community-icon");

    const first = await uploadCommunityImage(
      page,
      "community-icon-input",
      pngFile("first.png"),
    );
    await expect(icon).toHaveAttribute("src", "https://" + first);
    await page.reload();
    await expect(icon).toHaveAttribute("src", "https://" + first);

    const second = await uploadCommunityImage(
      page,
      "community-icon-input",
      pngFile("second.png"),
    );
    expect(second).not.toBe(first);
    await expect(icon).toHaveAttribute("src", "https://" + second);
  });

  test("invites a moderator", async ({
    page,
    request,
    account,
    otherAccount,
  }) => {
    const communityId = await createCommunityViaApi(
      request,
      await apiLogin(request, account),
    );
    await login(page, account);
    await openModTools(page, communityId);
    await expect(usernameCell(page, otherAccount.username)).toHaveCount(0);

    await page.getByTestId("invite-mod-button").click();
    await page.getByPlaceholder("Username").fill(otherAccount.username);
    await page.getByText("Invite", { exact: true }).click();

    await expect(page.getByPlaceholder("Username")).toHaveCount(0);
    await expect(usernameCell(page, otherAccount.username)).toBeVisible();
    // The new moderator can now edit the community
    const res = await request.post("/api/v0/communities/update/description", {
      headers: authHeader(await apiLogin(request, otherAccount)),
      data: { communityId, description: "edited by the new mod" },
    });
    expect(res.status()).toBe(200);
  });

  test("shows an error when inviting an unknown user", async ({
    page,
    request,
    account,
  }) => {
    const communityId = await createCommunityViaApi(
      request,
      await apiLogin(request, account),
    );
    await login(page, account);
    await openModTools(page, communityId);

    await page.getByTestId("invite-mod-button").click();
    await page.getByPlaceholder("Username").fill("e2e_nobody_here");
    await page.getByText("Invite", { exact: true }).click();

    await expect(page.getByTestId("invite-mod-error")).toHaveText(
      "User not found",
    );
    await expect(page.getByPlaceholder("Username")).toBeVisible();
  });

  test("shows an error when inviting someone who is already in the community", async ({
    page,
    request,
    account,
    otherAccount,
  }) => {
    const communityId = await createCommunityViaApi(
      request,
      await apiLogin(request, account),
    );
    await joinCommunityViaApi(
      request,
      await apiLogin(request, otherAccount),
      communityId,
    );
    await login(page, account);
    await openModTools(page, communityId);

    await page.getByTestId("invite-mod-button").click();
    await page.getByPlaceholder("Username").fill(otherAccount.username);
    await page.getByText("Invite", { exact: true }).click();

    await expect(page.getByTestId("invite-mod-error")).toHaveText(
      "User is already in this community",
    );
  });

  test("lists members separately from moderators", async ({
    page,
    request,
    account,
    otherAccount,
  }) => {
    const communityId = await createCommunityViaApi(
      request,
      await apiLogin(request, account),
    );
    await joinCommunityViaApi(
      request,
      await apiLogin(request, otherAccount),
      communityId,
    );
    await login(page, account);
    await openModTools(page, communityId);

    await expect(usernameCell(page, account.username)).toBeVisible();
    await expect(usernameCell(page, otherAccount.username)).toHaveCount(0);

    await page.getByTestId("mod-tab-members").click();
    await expect(usernameCell(page, otherAccount.username)).toBeVisible();
    await expect(usernameCell(page, account.username)).toHaveCount(0);
  });

  test("hides Mod Tools and icon editing from a regular member", async ({
    page,
    request,
    account,
    otherAccount,
  }) => {
    const communityId = await createCommunityViaApi(
      request,
      await apiLogin(request, account),
    );
    await joinCommunityViaApi(
      request,
      await apiLogin(request, otherAccount),
      communityId,
    );
    await login(page, otherAccount);
    await page.goto(`/c/${communityId}`);

    await expect(page.getByText("Joined", { exact: true })).toBeVisible();
    await expect(page.getByTestId("community-icon")).toBeVisible();
    await expect(page.getByTestId("mod-tools-link")).toHaveCount(0);
    await expect(page.getByTestId("community-icon-input")).toHaveCount(0);
  });

  test("sends a non-moderator away from the mod page", async ({
    page,
    request,
    account,
    otherAccount,
  }) => {
    const communityId = await createCommunityViaApi(
      request,
      await apiLogin(request, account),
    );
    await login(page, otherAccount);
    await page.goto(`/mod/${communityId}`);

    await expect(page).toHaveURL("/");
  });

  test("the only moderator can't leave until someone else moderates", async ({
    request,
    account,
    otherAccount,
  }) => {
    const token = await apiLogin(request, account);
    const otherToken = await apiLogin(request, otherAccount);
    const communityId = await createCommunityViaApi(request, token);
    const leave = (t: string) =>
      request.post("/api/v0/communities/leave", {
        headers: authHeader(t),
        data: { communityId },
      });

    expect((await leave(token)).status()).toBe(409);

    const invite = await request.post("/api/v0/communities/moderators/invite", {
      headers: authHeader(token),
      data: { communityId, username: otherAccount.username },
    });
    expect(invite.status()).toBe(200);

    expect((await leave(token)).status()).toBe(200);
    expect((await leave(token)).status()).toBe(404);
    // Now the other account is the only moderator
    expect((await leave(otherToken)).status()).toBe(409);
  });

  test("shows an error when the only moderator tries to leave", async ({
    page,
    request,
    account,
  }) => {
    const communityId = await createCommunityViaApi(
      request,
      await apiLogin(request, account),
    );
    await login(page, account);
    await page.goto(`/c/${communityId}`);

    await page.getByText("Joined", { exact: true }).click();

    await expect(page.getByTestId("community-action-error")).toContainText(
      "only moderator",
    );
    await expect(page.getByText("Joined", { exact: true })).toBeVisible();
  });

  test("API: only moderators can edit a community", async ({
    request,
    account,
    otherAccount,
  }) => {
    const token = await apiLogin(request, account);
    const otherToken = await apiLogin(request, otherAccount);
    const communityId = await createCommunityViaApi(request, token, {
      description: "original description",
    });
    // A plain member must be rejected as well
    await joinCommunityViaApi(request, otherToken, communityId);

    const edits: [string, object][] = [
      ["/update/description", { description: "hijacked" }],
      ["/update/visibility", { visibility: "private" }],
      ["/update/mature", { mature: true }],
      [
        "/update/settings",
        { description: "hijacked", visibility: "private", mature: true },
      ],
      ["/moderators/invite", { username: otherAccount.username }],
    ];
    for (const [path, body] of edits) {
      const url = `/api/v0/communities${path}`;
      const data = { communityId, ...body };
      const anon = await request.post(url, { data });
      expect(anon.status(), `anon ${path}`).toBe(401);
      const member = await request.post(url, {
        headers: authHeader(otherToken),
        data,
      });
      expect(member.status(), `member ${path}`).toBe(403);
    }

    const { community } = await (
      await request.get(`/api/v0/communities/${communityId}`)
    ).json();
    expect(community.description).toBe("original description");
    expect(community.visibility).toBe("public");
    expect(community.mature).toBe(false);
  });

  test("API: rejects invalid edits", async ({ request, account }) => {
    const token = await apiLogin(request, account);
    const communityId = await createCommunityViaApi(request, token);
    const post = (path: string, body: object) =>
      request.post(`/api/v0/communities${path}`, {
        headers: authHeader(token),
        data: { communityId, ...body },
      });

    expect(
      (
        await post("/update/description", { description: "a".repeat(501) })
      ).status(),
    ).toBe(400);
    expect(
      (await post("/update/visibility", { visibility: "secret" })).status(),
    ).toBe(400);
    expect(
      (
        await post("/update/settings", {
          description: "",
          visibility: "secret",
          mature: false,
        })
      ).status(),
    ).toBe(400);
    expect(
      (
        await post("/update/icon", { icon: "https://example.com/x.png" })
      ).status(),
    ).toBe(400);
    expect(
      (
        await post("/update/icon", { icon: "data:image/png;base64,AAAA" })
      ).status(),
    ).toBe(400);
  });

  test("API: private communities are closed to non-members", async ({
    request,
    account,
    otherAccount,
  }) => {
    const token = await apiLogin(request, account);
    const otherToken = await apiLogin(request, otherAccount);
    const communityId = await createCommunityViaApi(request, token, {
      visibility: "private",
    });

    for (const path of [
      `/api/v0/communities/${communityId}`,
      `/api/v0/communities/moderators/${communityId}`,
      `/api/v0/communities/members/${communityId}`,
    ]) {
      expect((await request.get(path)).status(), `anon ${path}`).toBe(403);
      expect(
        (await request.get(path, { headers: authHeader(otherToken) })).status(),
        `other ${path}`,
      ).toBe(403);
      expect(
        (await request.get(path, { headers: authHeader(token) })).status(),
        `owner ${path}`,
      ).toBe(200);
    }

    const join = await request.post("/api/v0/communities/join", {
      headers: authHeader(otherToken),
      data: { communityId },
    });
    expect(join.status()).toBe(403);
  });

  test("API: a user's private memberships aren't visible to others", async ({
    request,
    account,
    otherAccount,
  }) => {
    const token = await apiLogin(request, account);
    const privateId = await createCommunityViaApi(request, token, {
      visibility: "private",
    });
    const publicId = await createCommunityViaApi(request, token);
    const url = `/api/v0/communities/user/${userIdFromToken(token)}`;
    const ids = async (headers?: Record<string, string>) =>
      (
        (await (await request.get(url, { headers })).json()).communities as {
          communityId: string;
        }[]
      ).map((c) => c.communityId);

    const anon = await ids();
    expect(anon).toContain(publicId);
    expect(anon).not.toContain(privateId);
    const other = await ids(authHeader(await apiLogin(request, otherAccount)));
    expect(other).not.toContain(privateId);
    const self = await ids(authHeader(token));
    expect(self).toContain(privateId);
    expect(self).toContain(publicId);
  });
});
