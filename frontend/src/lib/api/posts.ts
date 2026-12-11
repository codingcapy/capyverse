import {
  infiniteQueryOptions,
  queryOptions,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { ArgumentTypes, client, ExtractData } from "./client";
import { Post } from "@server/schemas/posts";

type CreatePostArgs = ArgumentTypes<
  typeof client.api.v0.posts.$post
>[0]["json"];

type DeletePostArgs = ArgumentTypes<
  typeof client.api.v0.posts.post.delete.$post
>[0]["json"];

type UpdatePostArgs = ArgumentTypes<
  typeof client.api.v0.posts.post.update.$post
>[0]["json"];

type SavePostArgs = ArgumentTypes<
  typeof client.api.v0.posts.save.$post
>[0]["json"];

type UnsavePostArgs = ArgumentTypes<
  typeof client.api.v0.posts.unsave.$post
>[0]["json"];

type SerializePost = ExtractData<
  Awaited<ReturnType<typeof client.api.v0.posts.$get>>
>["posts"][number];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function mapSerializedPostToSchema(serialized: any): Post {
  return { ...serialized, createdAt: new Date(serialized.createdAt) };
}

export type SerializeEnrichedPost = ExtractData<
  Awaited<ReturnType<typeof client.api.v0.posts.$get>>
>["posts"][number];

export type EnrichedPost = Omit<SerializeEnrichedPost, "createdAt"> & {
  createdAt: Date;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function mapSerializedEnrichedPostToSchema(
  serialized: any,
): EnrichedPost {
  return { ...serialized, createdAt: new Date(serialized.createdAt) };
}

export function getSession() {
  return getAccessToken();
}

// Every cached list that can contain a post. Used after editing or deleting a
// post so the feeds don't keep showing its old content.
function invalidatePostLists(queryClient: QueryClient) {
  for (const key of [
    "posts",
    "new-posts",
    "popular-posts",
    "community-posts",
    "community-popular-posts",
    "recent-posts",
    "user-posts",
    "saved-posts",
  ]) {
    queryClient.invalidateQueries({ queryKey: [key] });
  }
}

async function createPost(args: CreatePostArgs) {
  const token = getSession();
  const res = await client.api.v0.posts.$post(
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
      "There was an issue creating your post :( We'll look into it ASAP!";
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
  if (!result.postResult) {
    throw new Error("Invalid response from server");
  }
  return result.postResult;
}

export const useCreatePostMutation = (onError?: (message: string) => void) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createPost,
    onSettled: () => invalidatePostLists(queryClient),
    onError: (error) => {
      if (onError) {
        onError(error.message);
      }
    },
  });
};

async function getPosts() {
  const token = getSession();
  const res = await client.api.v0.posts.$get(
    token
      ? {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      : undefined,
  );
  if (!res.ok) {
    throw new Error("Error getting posts");
  }
  const { posts } = await res.json();
  return posts.map(mapSerializedPostToSchema);
}

export function getPostsQueryOptions() {
  return queryOptions({
    queryKey: ["posts"],
    queryFn: () => getPosts(),
  });
}

export type NewPostsCursor = {
  postId: number;
} | null;

export async function getNewPostsPage({
  pageParam,
}: {
  pageParam: NewPostsCursor;
}) {
  const token = getSession();
  const res = await client.api.v0.posts.$get(
    {
      query: pageParam ? { cursorPostId: String(pageParam.postId) } : {},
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
    throw new Error("Error getting posts");
  }
  const { posts, nextCursor } = await res.json();
  return {
    posts: posts.map(mapSerializedEnrichedPostToSchema),
    nextCursor,
  };
}

import type { QueryClient, QueryFunctionContext } from "@tanstack/react-query";
import { getAccessToken } from "../../services/jwt.service";

export async function getNewCommunityPostsPage(ctx: QueryFunctionContext) {
  const token = getSession();
  const { pageParam, queryKey } = ctx;
  const [, communityId] = queryKey as ["community-posts", number];
  const cursor =
    pageParam && typeof pageParam === "object"
      ? (pageParam as NewPostsCursor)
      : null;
  const res = await client.api.v0.posts.community[":communityId"].$get(
    {
      param: { communityId: String(communityId) },
      query: cursor ? { cursorPostId: String(cursor.postId) } : {},
    },
    token
      ? {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      : undefined,
  );
  if (!res.ok) throw new Error("Error getting posts");
  const { posts, nextCursor } = await res.json();
  return {
    posts: posts.map(mapSerializedEnrichedPostToSchema),
    nextCursor,
  };
}

export type PopularPostsCursor = {
  score: number;
  postId: number;
} | null;

export async function getPopularPostsPage({
  pageParam,
}: {
  pageParam: PopularPostsCursor;
}) {
  const token = getSession();
  const res = await client.api.v0.posts.popular.$get(
    {
      query: pageParam
        ? {
            cursorScore: String(pageParam.score),
            cursorPostId: String(pageParam.postId),
          }
        : {},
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
    throw new Error("Error getting popular posts");
  }
  const { posts, nextCursor } = await res.json();
  return {
    posts: posts.map(mapSerializedEnrichedPostToSchema),
    nextCursor,
  };
}

export async function getPopularCommunityPostsPage(ctx: QueryFunctionContext) {
  const token = getSession();
  const { pageParam, queryKey } = ctx;
  const [, communityId] = queryKey as ["community-popular-posts", number];
  const cursor =
    pageParam && typeof pageParam === "object"
      ? (pageParam as PopularPostsCursor)
      : null;
  const res = await client.api.v0.posts.community.popular[":communityId"].$get(
    {
      param: { communityId: String(communityId) },
      query: cursor
        ? {
            cursorScore: String(cursor.score),
            cursorPostId: String(cursor.postId),
          }
        : {},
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
    throw new Error("Error getting popular community posts");
  }
  const { posts, nextCursor } = await res.json();
  return {
    posts: posts.map(mapSerializedEnrichedPostToSchema),
    nextCursor,
  };
}

async function getPostById(postId: number) {
  const token = getSession();
  const res = await client.api.v0.posts[":postId"].$get(
    {
      param: { postId: postId.toString() },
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
    throw new Error("Error getting post by id");
  }
  const { post } = await res.json();
  return mapSerializedPostToSchema(post as SerializePost);
}

export const getPostByIdQueryOptions = (postId: number) =>
  queryOptions({
    queryKey: ["posts", postId],
    queryFn: () => getPostById(postId),
  });

async function deletePost(args: DeletePostArgs) {
  const token = getSession();
  const res = await client.api.v0.posts.post.delete.$post(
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
      "There was an issue deleting your post :( We'll look into it ASAP!";
    console.log(args);
    try {
    } catch (error) {
      console.log(error);
    }
    throw new Error(errorMessage);
  }
  const result = await res.json();
  return result;
}

export const useDeletePostMutation = (onError?: (message: string) => void) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: deletePost,
    onSettled: (_data, _error) => {
      if (!_data) return console.log("No data, returning");
      queryClient.invalidateQueries({
        queryKey: ["posts", _data.postResult.postId],
      });
      invalidatePostLists(queryClient);
    },
    onError: (error) => {
      if (onError) {
        onError(error.message);
      }
    },
  });
};

async function updatePost(args: UpdatePostArgs) {
  const token = getSession();
  const res = await client.api.v0.posts.post.update.$post(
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
      "There was an issue updating your post :( We'll look into it ASAP!";
    console.log(args);
    try {
    } catch (error) {
      console.log(error);
    }
    throw new Error(errorMessage);
  }
  const result = await res.json();
  return result;
}

export const useUpdatePostMutation = (onError?: (message: string) => void) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: updatePost,
    onSettled: (_data, _error) => {
      if (!_data) return console.log("No data, returning");
      queryClient.invalidateQueries({
        queryKey: ["posts", _data.postResult.postId],
      });
      invalidatePostLists(queryClient);
    },
    onError: (error) => {
      if (onError) {
        onError(error.message);
      }
    },
  });
};

export type UserPostCursor = {
  postId: number;
} | null;

async function getPostsByUserIdPage(userId: string, cursor: UserPostCursor) {
  const token = getSession();
  const res = await client.api.v0.posts.user[":userId"].$get(
    {
      param: { userId: userId.toString() },
      query: cursor ? { cursorPostId: String(cursor.postId) } : {},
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
    throw new Error("Error getting posts by user id");
  }
  const { posts, nextCursor } = await res.json();
  return {
    posts: posts.map(mapSerializedEnrichedPostToSchema),
    nextCursor,
  };
}

export const getPostsByUserIdInfiniteQueryOptions = (userId: string) =>
  infiniteQueryOptions({
    queryKey: ["posts", userId, "infinite"],
    queryFn: ({ pageParam }) => getPostsByUserIdPage(userId, pageParam),
    initialPageParam: null as UserPostCursor,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? null,
  });

async function savePost(args: SavePostArgs) {
  const token = getSession();
  const res = await client.api.v0.posts.save.$post(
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
      "There was an issue saving your post :( We'll look into it ASAP!";
    console.log(args);
    try {
    } catch (error) {
      console.log(error);
    }
    throw new Error(errorMessage);
  }
  const result = await res.json();
  return result;
}

export const useSavePostMutation = (onError?: (message: string) => void) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: savePost,
    onSettled: (_data, _error) => {
      if (!_data) return console.log("No data, returning");
      queryClient.invalidateQueries({
        queryKey: ["posts", _data.postResult.postId],
      });
      queryClient.invalidateQueries({
        queryKey: ["posts"],
      });
      invalidatePostLists(queryClient);
    },
    onError: (error) => {
      if (onError) {
        onError(error.message);
      }
    },
  });
};

async function getSavedPostsByUserId(userId: string) {
  const token = getSession();
  const res = await client.api.v0.posts.saved[":userId"].$get(
    { param: { userId: userId.toString() } },
    token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
  );

  if (!res.ok) {
    throw new Error("Error getting saved posts by user id");
  }
  const { posts } = await res.json();
  return posts.map(mapSerializedPostToSchema);
}

export const getSavedPostsByUserIdQueryOptions = (userId: string) =>
  queryOptions({
    queryKey: ["saved-posts", userId],
    queryFn: () => getSavedPostsByUserId(userId),
  });

export type SavedPostsCursor = {
  createdAt: string;
} | null;

async function getSavedPostsByUserIdPage(
  userId: string,
  cursor: SavedPostsCursor,
) {
  const token = getSession();
  const res = await client.api.v0.posts.saved[":userId"].$get(
    {
      param: { userId: userId.toString() },
      query: cursor ? { cursorCreatedAt: cursor.createdAt } : {},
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
    throw new Error("Error getting saved posts by user id");
  }
  const { posts, nextCursor } = await res.json();
  return {
    posts: posts.map(mapSerializedEnrichedPostToSchema),
    nextCursor,
  };
}

export const getSavedPostsByUserIdInfiniteQueryOptions = (userId: string) =>
  infiniteQueryOptions({
    queryKey: ["saved-posts", userId, "infinite"],
    queryFn: ({ pageParam }) => getSavedPostsByUserIdPage(userId, pageParam),
    initialPageParam: null as SavedPostsCursor,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? null,
  });

async function unsavePost(args: UnsavePostArgs) {
  const token = getSession();
  const res = await client.api.v0.posts.unsave.$post(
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
      "There was an issue unsaving your post :( We'll look into it ASAP!";
    console.log(args);
    try {
    } catch (error) {
      console.log(error);
    }
    throw new Error(errorMessage);
  }
  const result = await res.json();
  return result;
}

export const useUnsavePostMutation = (onError?: (message: string) => void) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: unsavePost,
    onSettled: (_data, _error) => {
      if (!_data) return console.log("No data, returning");
      queryClient.invalidateQueries({
        queryKey: ["posts", _data.postResult.postId],
      });
      queryClient.invalidateQueries({
        queryKey: ["posts"],
      });
      invalidatePostLists(queryClient);
    },
    onError: (error) => {
      if (onError) {
        onError(error.message);
      }
    },
  });
};

async function getRecentPosts() {
  const token = getSession();
  const res = await client.api.v0.posts.recent.$get(
    token
      ? {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      : undefined,
  );
  if (!res.ok) {
    throw new Error("Error getting posts");
  }
  const { posts } = await res.json();
  return posts.map(mapSerializedPostToSchema);
}

export const getRecentPostsQueryOptions = () =>
  queryOptions({
    queryKey: ["recent-posts"],
    queryFn: () => getRecentPosts(),
  });

async function getPostsByUsernamePage(
  username: string,
  cursor: UserPostCursor,
) {
  const token = getSession();
  const res = await client.api.v0.posts.user.posts[":username"].$get(
    {
      param: { username: username.toString() },
      query: cursor ? { cursorPostId: String(cursor.postId) } : {},
    } as any,
    token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
  );

  if (!res.ok) {
    throw new Error("Error getting posts by user id");
  }
  const { posts, nextCursor } = await res.json();
  return {
    posts: posts.map(mapSerializedEnrichedPostToSchema),
    nextCursor,
  };
}

export const getPostsByUsernameInfiniteQueryOptions = (username: string) =>
  infiniteQueryOptions({
    queryKey: ["user-posts", username, "infinite"],
    queryFn: ({ pageParam }) => getPostsByUsernamePage(username, pageParam),
    initialPageParam: null as UserPostCursor,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? null,
  });
