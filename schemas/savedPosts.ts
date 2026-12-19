import {
  pgTable,
  varchar,
  timestamp,
  serial,
  integer,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { InferSelectModel } from "drizzle-orm";
import { users } from "./users";
import { posts } from "./posts";

export const savedPosts = pgTable(
  "saved_posts",
  {
    savedPostId: serial("saved_post_id").primaryKey(),
    userId: varchar("user_id")
      .notNull()
      .references(() => users.userId, { onDelete: "cascade" }),
    postId: integer("post_id")
      .notNull()
      .references(() => posts.postId, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("saved_posts_user_post_unique").on(table.userId, table.postId),
    index("saved_posts_user_created_idx").on(table.userId, table.createdAt),
    index("saved_posts_post_id_idx").on(table.postId),
  ],
);

export type SavedPost = InferSelectModel<typeof savedPosts>;
