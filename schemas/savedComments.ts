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
import { comments } from "./comments";

export const savedComments = pgTable(
  "saved_comments",
  {
    savedCommentId: serial("saved_comment_id").primaryKey(),
    userId: varchar("user_id")
      .notNull()
      .references(() => users.userId, { onDelete: "cascade" }),
    commentId: integer("comment_id")
      .notNull()
      .references(() => comments.commentId, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("saved_comments_user_comment_unique").on(
      table.userId,
      table.commentId,
    ),
    index("saved_comments_user_created_idx").on(table.userId, table.createdAt),
    index("saved_comments_comment_id_idx").on(table.commentId),
  ],
);

export type SavedComment = InferSelectModel<typeof savedComments>;
