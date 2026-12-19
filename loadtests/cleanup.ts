import { eq, like, sql } from "drizzle-orm";
import { db, pool } from "../db";
import { users } from "../schemas/users";
import { communities } from "../schemas/communities";

if (!process.env.LOCALCONNECTIONSTRING?.endsWith("/capyverse_loadtest")) {
  console.error("LOCALCONNECTIONSTRING must point to capyverse_loadtest");
  process.exit(1);
}

// Posts, comments, votes, tokens and memberships cascade from users
await db.transaction(async (tx) => {
  await tx.execute(sql`SET LOCAL statement_timeout = 0`);
  await tx.delete(users).where(like(users.email, "%@loadtest.local"));
  await tx.delete(communities).where(eq(communities.communityId, "loadtest"));
});

console.log("Load test data deleted");
await pool.end();
