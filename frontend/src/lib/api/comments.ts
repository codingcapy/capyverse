import {
  infiniteQueryOptions,
  QueryClient,
  queryOptions,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { ArgumentTypes, client, ExtractData } from "./client";
import { getSession } from "./posts";

type CreateCommentArgs = ArgumentTypes<
  typeof client.api.v0.comments.$post
>[0]["json"];

type DeleteCommentArgs = ArgumentTypes<
  typeof client.api.v0.comments.comment.delete.$post
>[0]["json"];

type UpdateCommentArgs = ArgumentTypes<
  typeof client.api.v0.comments.comment.update.$post
>[0]["json"];

export type SerializeComment = ExtractData<
  Awaited<ReturnType<typeof client.api.v0.comments.$get>>
>["comments"][number];

export function mapSerializedCommentToSchema(
  SerializedComment: SerializeComment,
) {
  return {
    ...SerializedComment,
    createdAt: new Date(SerializedComment.createdAt),
  };
}

export type CommentCursor = {
  commentId: number;
} | null;

function invalidateCommentQueries(queryClient: QueryClient) {
  const keys = [
    "comments",
    "comments-length",
    "profile-comments",
    "user-comments",
    "posts",
  ];
  return Promise.all(
    keys.map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
  );
}

async function createComment(args: CreateCommentArgs) {
  const token = getSession();
  const res = await client.api.v0.comments.$post(
    { json: args },
    token
      ? {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      : undefined,
  );
  if (!res.ok) {
    let errorMessage =
      "There was an issue creating your comment :( We'll look into it ASAP!";
    try {
      const errorResponse = await res.json();
      if (
        errorResponse &&
        typeof errorResponse === "object" &&
        "message" in errorResponse
      ) {
        errorMessage = String(errorResponse.message);
      }
    } catch (error) {
      console.error("Failed to parse error response:", error);
    }
    throw new Error(errorMessage);
  }
  const result = await res.json();
  return result;
}

export const useCreateCommentMutation = (
  onError?: (message: string) => void,
) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createComment,
    onSettled: () => invalidateCommentQueries(queryClient),
    onError: (error) => {
      if (onError) {
        onError(error.message);
      }
    },
  });
};

async function getCommentsByPostIdPage(postId: number, cursor: CommentCursor) {
  const token = getSession();
  const res = await client.api.v0.comments[":postId"].$get(
    {
      param: { postId: postId.toString() },
      query: cursor ? { cursorCommentId: String(cursor.commentId) } : {},
    } as any,
    token
      ? {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      : undefined,
  );
  if (!res.ok) {
    throw new Error("Error getting comments by id");
  }
  const { comments, nextCursor } = await res.json();
  return {
    comments: comments.map(mapSerializedCommentToSchema),
    nextCursor: nextCursor ?? null,
  };
}

export const getCommentsByPostIdInfiniteQueryOptions = (postId: number) =>
  infiniteQueryOptions({
    queryKey: ["comments", postId],
    queryFn: ({ pageParam }) => getCommentsByPostIdPage(postId, pageParam),
    initialPageParam: null as CommentCursor,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? null,
  });

async function deleteComment(args: DeleteCommentArgs) {
  const token = getSession();
  const res = await client.api.v0.comments.comment.delete.$post(
    { json: args },
    token
      ? {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      : undefined,
  );
  if (!res.ok) {
    throw new Error(
      "There was an issue deleting your comment :( We'll look into it ASAP!",
    );
  }
  const result = await res.json();
  return result;
}

export const useDeleteCommentMutation = (
  onError?: (message: string) => void,
) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: deleteComment,
    onSettled: () => invalidateCommentQueries(queryClient),
    onError: (error) => {
      if (onError) {
        onError(error.message);
      }
    },
  });
};

async function updateComment(args: UpdateCommentArgs) {
  const token = getSession();
  const res = await client.api.v0.comments.comment.update.$post(
    { json: args },
    token
      ? {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      : undefined,
  );
  if (!res.ok) {
    throw new Error(
      "There was an issue updating your comment :( We'll look into it ASAP!",
    );
  }
  const result = await res.json();
  return result;
}

export const useUpdateCommentMutation = (
  onError?: (message: string) => void,
) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: updateComment,
    onSettled: () => invalidateCommentQueries(queryClient),
    onError: (error) => {
      if (onError) {
        onError(error.message);
      }
    },
  });
};

async function getCommentsByUserProfilePage(cursor: CommentCursor) {
  const token = getSession();
  const res = await client.api.v0.comments.user.profile.$get(
    {
      query: cursor ? { cursorCommentId: String(cursor.commentId) } : {},
    },
    token
      ? {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      : undefined,
  );

  if (!res.ok) {
    throw new Error("Error getting comments by user profile");
  }
  const { comments, nextCursor } = await res.json();
  return {
    comments: comments.map(mapSerializedCommentToSchema),
    nextCursor,
  };
}

export const getCommentsByUserProfileInfiniteQueryOptions = () =>
  infiniteQueryOptions({
    queryKey: ["profile-comments"],
    queryFn: ({ pageParam }) => getCommentsByUserProfilePage(pageParam),
    initialPageParam: null as CommentCursor,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? null,
  });

async function getCommentsLengthByPostId(postId: number) {
  const token = getSession();
  const res = await client.api.v0.comments.post.count[":postId"].$get(
    { param: { postId: postId.toString() } },
    token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
  );
  if (!res.ok) {
    throw new Error("Error getting comments by id");
  }
  const { commentsLength } = await res.json();
  return commentsLength;
}

export const getCommentsLengthByPostIdQueryOptions = (postId: number) =>
  queryOptions({
    queryKey: ["comments-length", postId],
    queryFn: () => getCommentsLengthByPostId(postId),
  });

async function getCommentsByUsernamePage(
  username: string,
  cursor: CommentCursor,
) {
  const token = getSession();
  const res = await client.api.v0.comments.user.comments[":username"].$get(
    {
      param: { username: username.toString() },
      query: cursor ? { cursorCommentId: String(cursor.commentId) } : {},
    } as any,
    token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
  );

  if (!res.ok) {
    throw new Error("Error getting comments by username");
  }
  const { comments, nextCursor } = await res.json();
  return {
    comments: comments.map(mapSerializedCommentToSchema),
    nextCursor,
  };
}

export const getCommentsByUsernameInfiniteQueryOptions = (username: string) =>
  infiniteQueryOptions({
    queryKey: ["user-comments", username],
    queryFn: ({ pageParam }) => getCommentsByUsernamePage(username, pageParam),
    initialPageParam: null as CommentCursor,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? null,
  });
