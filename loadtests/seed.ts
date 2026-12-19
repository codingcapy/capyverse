import { randomBytes, randomUUID, scrypt } from "crypto";
import { promisify } from "util";
import { writeFileSync } from "fs";
import jwt from "jsonwebtoken";
import { db, pool } from "../db";
import { users } from "../schemas/users";
import { posts } from "../schemas/posts";
import { comments } from "../schemas/comments";
import { communities } from "../schemas/communities";

// Refuse to touch anything that isn't a dedicated load test database
if (!process.env.LOCALCONNECTIONSTRING?.endsWith("/capyverse_loadtest")) {
  console.error("LOCALCONNECTIONSTRING must point to capyverse_loadtest");
  process.exit(1);
}

const USERS = Number(process.argv[2] ?? 200);
const POSTS = Number(process.argv[3] ?? 2000);
const COMMENTS = Number(process.argv[4] ?? 6000);
const PASSWORD = "loadtest-password-123";

const scryptAsync = promisify(scrypt);
const salt = randomBytes(16).toString("hex");
const key = (await scryptAsync(PASSWORD, salt, 64)) as Buffer;
const password = `${salt}:${key.toString("hex")}`;

const pick = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)]!;
const run = randomBytes(3).toString("hex");

const userRows = Array.from({ length: USERS }, (_, i) => ({
  userId: randomUUID(),
  username: `lt_${run}_${i}`,
  email: `lt_${run}_${i}@loadtest.local`,
  password,
}));
for (let i = 0; i < userRows.length; i += 500) {
  await db.insert(users).values(userRows.slice(i, i + 500));
}

await db
  .insert(communities)
  .values({
    communityId: "loadtest",
    description: "Load test community",
    visibility: "public",
  })
  .onConflictDoNothing();

const postIds: number[] = [];
for (let i = 0; i < POSTS; i += 500) {
  const batch = Array.from({ length: Math.min(500, POSTS - i) }, (_, j) => ({
    userId: pick(userRows).userId,
    communityId: Math.random() < 0.3 ? "loadtest" : null,
    title: `Load test post ${i + j}`,
    content: "<p>Seeded content for load testing.</p>".repeat(5),
    score: Math.floor(Math.random() * 500),
  }));
  const inserted = await db
    .insert(posts)
    .values(batch)
    .returning({ postId: posts.postId });
  postIds.push(...inserted.map((p) => p.postId));
}

// The newest posts are "hot": most traffic and most comments land on them
const hotPostIds = postIds.slice(-100);

// Half top-level comments, then half replies to them
let parents: { commentId: number; postId: number }[] = [];
for (const level of [0, 1]) {
  const created: typeof parents = [];
  for (let i = 0; i < COMMENTS / 2; i += 500) {
    const batch = Array.from(
      { length: Math.min(500, COMMENTS / 2 - i) },
      () => {
        const parent = level === 1 ? pick(parents) : null;
        return {
          userId: pick(userRows).userId,
          postId: parent?.postId ?? pick(hotPostIds),
          parentCommentId: parent?.commentId ?? null,
          level,
          content: "Seeded comment",
        };
      },
    );
    created.push(
      ...(await db.insert(comments).values(batch).returning({
        commentId: comments.commentId,
        postId: comments.postId,
      })),
    );
  }
  parents = created;
}

writeFileSync(
  `${import.meta.dir}/data.json`,
  JSON.stringify({
    password: PASSWORD,
    users: userRows.map((u) => ({
      userId: u.userId,
      email: u.email,
      token: jwt.sign({ id: u.userId }, process.env.JWT_SECRET!, {
        expiresIn: "4h",
      }),
    })),
    hotPostIds,
  }),
);

console.log(`Seeded ${USERS} users, ${POSTS} posts, ${COMMENTS} comments`);
await pool.end();
