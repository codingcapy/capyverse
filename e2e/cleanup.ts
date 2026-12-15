import "dotenv/config";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { like, or } from "drizzle-orm";
import { users } from "../schemas/users";
import { posts } from "../schemas/posts";
import { communities } from "../schemas/communities";
import { communityUsers } from "../schemas/communityusers";

// "_" is a LIKE wildcard, so it is escaped
const E2E_USERNAME = "e2e\\_%";
const E2E_EMAIL = "e2e\\_%@example.com";
const E2E_COMMUNITY = "e2e\\_%";

// Hard-deletes everything created by e2e tests. Test users cascade to their
// posts, comments, votes, saves, memberships, images rows and refresh tokens.
// Communities have no owner column, so tests must prefix their ids with "e2e_".
export async function cleanupE2eData() {
  const connectionString = process.env.LOCALCONNECTIONSTRING;
  if (!connectionString) throw new Error("LOCALCONNECTIONSTRING is not set");

  const pool = new pg.Pool({ connectionString });
  const db = drizzle(pool);
  try {
    await db.transaction(async (tx) => {
      // Delete posts first, otherwise deleting the community would
      // set their community_id to null and leak them into the public feed
      await tx.delete(posts).where(like(posts.communityId, E2E_COMMUNITY));
      await tx
        .delete(communityUsers)
        .where(like(communityUsers.communityId, E2E_COMMUNITY));
      await tx
        .delete(communities)
        .where(like(communities.communityId, E2E_COMMUNITY));
      await tx
        .delete(users)
        .where(
          or(like(users.username, E2E_USERNAME), like(users.email, E2E_EMAIL)),
        );
    });
  } finally {
    await pool.end();
  }
}
