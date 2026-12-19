import {
  pgTable,
  varchar,
  timestamp,
  integer,
  serial,
  index,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { InferSelectModel } from "drizzle-orm";
import { users } from "./users";
import { posts } from "./posts";

export const comments = pgTable(
  "comments",
  {
    commentId: serial("comment_id").primaryKey(),
    userId: varchar("user_id")
      .notNull()
      .references(() => users.userId, { onDelete: "cascade" }),
    postId: integer("post_id")
      .notNull()
      .references(() => posts.postId, { onDelete: "cascade" }),
    parentCommentId: integer("parent_comment_id").references(
      (): AnyPgColumn => comments.commentId,
      { onDelete: "cascade" },
    ),
    level: integer("level").default(0).notNull(),
    content: varchar("content"),
    status: varchar("status").default("active").notNull(),
    score: integer("score").default(0).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("comments_post_comment_idx").on(table.postId, table.commentId),
    index("comments_user_comment_idx").on(table.userId, table.commentId),
    index("comments_parent_comment_id_idx").on(table.parentCommentId),
    index("comments_score_idx").on(table.score),
  ],
);

export type Comment = InferSelectModel<typeof comments>;
