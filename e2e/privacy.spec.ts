import { randomUUID } from "crypto";
import type { APIRequestContext } from "@playwright/test";
import { test, expect, apiLogin, type Account } from "./fixtures";

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

// A private community owned by `account`, with one post and one comment
async function seedPrivate(request: APIRequestContext, account: Account) {
  const token = await apiLogin(request, account);
  const headers = auth(token);
  const communityId = `e2e_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

  const community = await request.post("/api/v0/communities", {
    headers,
    data: {
      communityId,
      description: `e2e ${communityId}`,
      visibility: "private",
    },
  });
  expect(community.status(), await community.text()).toBe(200);

  const post = await request.post("/api/v0/posts", {
    headers,
    data: { title: `secret ${communityId}`, content: "", communityId },
  });
  expect(post.status()).toBe(200);
  const { postId, userId } = (await post.json()).postResult as {
    postId: number;
    userId: string;
  };

  const comment = await request.post("/api/v0/comments", {
    headers,
    data: { postId, content: "secret comment" },
  });
  expect(comment.status()).toBe(200);
  const commentId = (await comment.json()).comment[0].commentId as number;

  return { token, communityId, postId, userId, commentId };
}

async function ids(
  request: APIRequestContext,
  url: string,
  key: "posts" | "comments",
  headers: Record<string, string> = {},
) {
  const res = await request.get(url, { headers });
  expect(res.status()).toBe(200);
  const items = (await res.json())[key] as Record<string, number>[];
  return items.map((item) => item[key === "posts" ? "postId" : "commentId"]);
}

test.describe("private community access", () => {
  test("only members can read the post and its comments", async ({
    request,
    account,
    otherAccount,
  }) => {
    const { token, postId } = await seedPrivate(request, account);
    const outsider = auth(await apiLogin(request, otherAccount));

    for (const url of [
      `/api/v0/posts/${postId}`,
      `/api/v0/comments/${postId}`,
      `/api/v0/comments/post/count/${postId}`,
    ]) {
      expect((await request.get(url)).status()).toBe(404);
      expect((await request.get(url, { headers: outsider })).status()).toBe(
        404,
      );
      expect((await request.get(url, { headers: auth(token) })).status()).toBe(
        200,
      );
    }
  });

  test("profile lists hide private content from outsiders", async ({
    request,
    account,
    otherAccount,
  }) => {
    const { token, postId, userId, commentId } = await seedPrivate(
      request,
      account,
    );
    const outsider = auth(await apiLogin(request, otherAccount));

    for (const [url, key, id] of [
      [`/api/v0/posts/user/${userId}`, "posts", postId],
      [`/api/v0/posts/user/posts/${account.username}`, "posts", postId],
      [
        `/api/v0/comments/user/comments/${account.username}`,
        "comments",
        commentId,
      ],
    ] as const) {
      expect(await ids(request, url, key)).not.toContain(id);
      expect(await ids(request, url, key, outsider)).not.toContain(id);
      expect(await ids(request, url, key, auth(token))).toContain(id);
    }
  });

  test("outsiders can't join, post or comment", async ({
    request,
    account,
    otherAccount,
  }) => {
    const { communityId, postId } = await seedPrivate(request, account);
    const headers = auth(await apiLogin(request, otherAccount));

    const join = await request.post("/api/v0/communities/join", {
      headers,
      data: { communityId },
    });
    expect(join.status()).toBe(403);

    const post = await request.post("/api/v0/posts", {
      headers,
      data: { title: "intruder", content: "", communityId },
    });
    expect(post.status()).toBe(403);

    const comment = await request.post("/api/v0/comments", {
      headers,
      data: { postId, content: "intruder" },
    });
    expect(comment.status()).toBe(404);
  });

  test("saved posts are visible to their owner only", async ({
    request,
    account,
    otherAccount,
  }) => {
    const { token, postId, userId } = await seedPrivate(request, account);
    const saved = await request.post("/api/v0/posts/save", {
      headers: auth(token),
      data: { postId },
    });
    expect(saved.status()).toBe(200);
    const url = `/api/v0/posts/saved/${userId}`;

    expect((await request.get(url)).status()).toBe(401);
    const outsider = auth(await apiLogin(request, otherAccount));
    expect((await request.get(url, { headers: outsider })).status()).toBe(403);
    expect(await ids(request, url, "posts", auth(token))).toContain(postId);
  });
});
