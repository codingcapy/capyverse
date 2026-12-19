import {
  pgTable,
  varchar,
  timestamp,
  serial,
  index,
  integer,
} from "drizzle-orm/pg-core";
import type { InferSelectModel } from "drizzle-orm";
import { users } from "./users";
import { communities } from "./communities";

export const posts = pgTable(
  "posts",
  {
    postId: serial("post_id").primaryKey(),
    userId: varchar("user_id")
      .notNull()
      .references(() => users.userId, { onDelete: "cascade" }),
    communityId: varchar("community_id").references(
      () => communities.communityId,
      { onDelete: "set null" },
    ),
    title: varchar("title").notNull(),
    content: varchar("content").notNull().default(""),
    status: varchar("status").default("active").notNull(),
    score: integer("score").default(0).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("posts_user_post_idx").on(table.userId, table.postId),
    index("posts_community_post_idx").on(table.communityId, table.postId),
    index("posts_score_post_idx").on(table.score, table.postId),
    index("posts_community_score_idx").on(
      table.communityId,
      table.score,
      table.postId,
    ),
  ],
);

export type Post = InferSelectModel<typeof posts>;
