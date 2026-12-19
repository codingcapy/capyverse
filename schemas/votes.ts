import {
  pgTable,
  varchar,
  timestamp,
  integer,
  serial,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { type InferSelectModel, sql } from "drizzle-orm";
import { users } from "./users";
import { posts } from "./posts";
import { comments } from "./comments";

export const votes = pgTable(
  "votes",
  {
    voteId: serial("vote_id").primaryKey(),
    userId: varchar("user_id")
      .notNull()
      .references(() => users.userId, { onDelete: "cascade" }),
    postId: integer("post_id")
      .notNull()
      .references(() => posts.postId, { onDelete: "cascade" }),
    commentId: integer("comment_id").references(() => comments.commentId, {
      onDelete: "cascade",
    }),
    value: integer("value"),
    status: varchar("status").default("active").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    // Lookups by post (vote summary, existence checks)
    index("votes_post_comment_idx").on(table.postId, table.commentId),
    // Lookups by comment (comment vote summary)
    index("votes_comment_id_idx").on(table.commentId),
    // One vote per user per post (post votes have no comment)
    uniqueIndex("votes_user_post_unique")
      .on(table.userId, table.postId)
      .where(sql`comment_id IS NULL`),
    // One vote per user per comment
    uniqueIndex("votes_user_comment_unique")
      .on(table.userId, table.commentId)
      .where(sql`comment_id IS NOT NULL`),
    // Fast post score totals
    index("votes_post_score_idx")
      .on(table.postId, table.value)
      .where(sql`comment_id IS NULL`),
  ],
);

export type Vote = InferSelectModel<typeof votes>;
