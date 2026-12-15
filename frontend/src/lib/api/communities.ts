import {
  infiniteQueryOptions,
  queryOptions,
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { Community } from "@server/schemas/communities";
import { ArgumentTypes, client, ExtractData } from "./client";
import { getSession } from "./posts";

type CreateCommunityArgs = ArgumentTypes<
  typeof client.api.v0.communities.$post
>[0]["json"];

type JoinCommunityArgs = ArgumentTypes<
  typeof client.api.v0.communities.join.$post
>[0]["json"];

type LeaveCommunityArgs = ArgumentTypes<
  typeof client.api.v0.communities.leave.$post
>[0]["json"];

type SerializeCommunity = ExtractData<
  Awaited<ReturnType<typeof client.api.v0.communities.$get>>
>["communities"][number];

type UpdateIconArgs = ArgumentTypes<
  typeof client.api.v0.communities.update.icon.$post
>[0]["json"];

type UpdateDescriptionArgs = ArgumentTypes<
  typeof client.api.v0.communities.update.description.$post
>[0]["json"];

type UpdateVisibilityArgs = ArgumentTypes<
  typeof client.api.v0.communities.update.visibility.$post
>[0]["json"];

type UpdateMatureArgs = ArgumentTypes<
  typeof client.api.v0.communities.update.mature.$post
>[0]["json"];

type UpdateSettingsArgs = ArgumentTypes<
  typeof client.api.v0.communities.update.settings.$post
>[0]["json"];

type InviteModeratorArgs = ArgumentTypes<
  typeof client.api.v0.communities.moderators.invite.$post
>[0]["json"];

type CommunityUsersCursor = {
  communityUserId: number;
} | null;

export type CommunitiesCursor = string | null;

export function mapSerializedCommunityToSchema(
  serialized: SerializeCommunity,
): Community {
  return {
    ...serialized,
    createdAt: new Date(serialized.createdAt),
  };
}

function authInit() {
  const token = getSession();
  return token ? { headers: { Authorization: `Bearer ${token}` } } : undefined;
}

// The server answers errors with plain text (HTTPException) or JSON, so accept both
async function readErrorMessage(
  res: { text(): Promise<string> },
  fallback: string,
) {
  try {
    const text = await res.text();
    try {
      const parsed = JSON.parse(text);
      return typeof parsed?.message === "string" ? parsed.message : fallback;
    } catch {
      return text && text.length < 200 ? text : fallback;
    }
  } catch {
    return fallback;
  }
}

function invalidateCommunity(queryClient: QueryClient, communityId: string) {
  queryClient.invalidateQueries({ queryKey: ["community", communityId] });
  queryClient.invalidateQueries({ queryKey: ["communities"] });
  queryClient.invalidateQueries({ queryKey: ["user-communities"] });
}

function invalidateMembership(queryClient: QueryClient, communityId: string) {
  invalidateCommunity(queryClient, communityId);
  queryClient.invalidateQueries({ queryKey: ["moderators", communityId] });
  queryClient.invalidateQueries({ queryKey: ["members", communityId] });
}

// Uploads a community icon/banner and returns its CloudFront URL
export async function uploadCommunityImage(file: File) {
  const res = await client.api.v0.images["community-upload"].$post(
    { form: { file } },
    authInit(),
  );
  const body = (await res.json().catch(() => null)) as {
    success?: boolean;
    cloudFrontUrl?: string;
    error?: unknown;
  } | null;
  if (!res.ok || !body?.success || !body.cloudFrontUrl) {
    throw new Error(
      typeof body?.error === "string" ? body.error : "Image upload failed",
    );
  }
  return body.cloudFrontUrl;
}

async function createCommunity(args: CreateCommunityArgs) {
  const res = await client.api.v0.communities.$post({ json: args }, authInit());
  if (!res.ok) {
    throw new Error(
      await readErrorMessage(
        res,
        "There was an issue creating your community :( We'll look into it ASAP!",
      ),
    );
  }
  const { communityResult } = await res.json();
  if (!communityResult) throw new Error("Invalid response from server");
  return communityResult;
}

export const useCreateCommunityMutation = (
  onError?: (message: string) => void,
) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createCommunity,
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["communities"] });
      queryClient.invalidateQueries({ queryKey: ["user-communities"] });
    },
    onError: (error) => onError?.(error.message),
  });
};

async function getCommunities(cursor: CommunitiesCursor) {
  const res = await client.api.v0.communities.$get({
    query: cursor ? { cursor } : {},
  });
  if (!res.ok) throw new Error("Error getting communities");
  const { communities, nextCursor } = await res.json();
  return {
    communities: communities.map(mapSerializedCommunityToSchema),
    nextCursor: nextCursor ?? null,
  };
}

export const getCommunitiesInfiniteQueryOptions = () =>
  infiniteQueryOptions({
    queryKey: ["communities"],
    queryFn: ({ pageParam }) => getCommunities(pageParam),
    initialPageParam: null as CommunitiesCursor,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });

async function getCommunityById(communityId: string) {
  const res = await client.api.v0.communities[":communityId"].$get(
    { param: { communityId } },
    authInit(),
  );
  if (!res.ok) throw new Error("Error getting community by id");
  const { community } = await res.json();
  return mapSerializedCommunityToSchema(community as SerializeCommunity);
}

export const getCommunityByIdQueryOptions = (communityId: string) =>
  queryOptions({
    queryKey: ["community", communityId],
    queryFn: () => getCommunityById(communityId),
    staleTime: 5 * 60 * 1000,
  });

async function getCommunitiesByUserId(userId: string) {
  const res = await client.api.v0.communities.user[":userId"].$get(
    { param: { userId: userId.toString() } },
    authInit(),
  );
  if (!res.ok) throw new Error("Error getting communities by user id");
  const { communities } = await res.json();
  return communities;
}

export const getCommunitiesByUserIdQueryOptions = (userId: string | null) =>
  queryOptions({
    queryKey: ["user-communities", userId],
    queryFn: () => getCommunitiesByUserId(userId!),
    enabled: !!userId,
  });

async function joinCommunity(args: JoinCommunityArgs) {
  const res = await client.api.v0.communities.join.$post(
    { json: args },
    authInit(),
  );
  if (!res.ok) {
    throw new Error(
      await readErrorMessage(
        res,
        "There was an issue joining the community :( We'll look into it ASAP!",
      ),
    );
  }
  const { communityResult } = await res.json();
  if (!communityResult) throw new Error("Invalid response from server");
  return communityResult;
}

export const useJoinCommunityMutation = (
  onError?: (message: string) => void,
) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: joinCommunity,
    onSettled: (_data, _error, vars) =>
      invalidateMembership(queryClient, vars.communityId),
    onError: (error) => onError?.(error.message),
  });
};

async function leaveCommunity(args: LeaveCommunityArgs) {
  const res = await client.api.v0.communities.leave.$post(
    { json: args },
    authInit(),
  );
  if (!res.ok) {
    throw new Error(
      await readErrorMessage(
        res,
        "There was an issue leaving the community :( We'll look into it ASAP!",
      ),
    );
  }
  const { communityResult } = await res.json();
  if (!communityResult) throw new Error("Invalid response from server");
  return communityResult;
}

export const useLeaveCommunityMutation = (
  onError?: (message: string) => void,
) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: leaveCommunity,
    onSettled: (_data, _error, vars) =>
      invalidateMembership(queryClient, vars.communityId),
    onError: (error) => onError?.(error.message),
  });
};

async function getModerators(communityId: string) {
  const res = await client.api.v0.communities.moderators[":communityId"].$get(
    { param: { communityId: communityId.toString() } },
    authInit(),
  );
  if (!res.ok) throw new Error("Error getting moderators");
  const { moderators } = await res.json();
  return moderators;
}

export const getModeratorsQueryOptions = (communityId: string) =>
  queryOptions({
    queryKey: ["moderators", communityId],
    queryFn: () => getModerators(communityId),
  });

async function getModeratorsPage(
  communityId: string,
  cursor: CommunityUsersCursor,
) {
  const res = await client.api.v0.communities.moderators[":communityId"].$get(
    {
      param: { communityId: communityId.toString() },
      query: cursor
        ? { cursorCommunityUserId: String(cursor.communityUserId) }
        : {},
    } as any,
    authInit(),
  );
  if (!res.ok) throw new Error("Error getting moderators");
  const { moderators, nextCursor } = await res.json();
  return { moderators, nextCursor: nextCursor ?? null };
}

export const getModeratorsInfiniteQueryOptions = (communityId: string) =>
  infiniteQueryOptions({
    queryKey: ["moderators", communityId, "infinite"],
    queryFn: ({ pageParam }) => getModeratorsPage(communityId, pageParam),
    initialPageParam: null as CommunityUsersCursor,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });

async function getMembers(communityId: string) {
  const res = await client.api.v0.communities.members[":communityId"].$get(
    { param: { communityId: communityId.toString() } },
    authInit(),
  );
  if (!res.ok) throw new Error("Error getting members");
  const { members } = await res.json();
  return members;
}

export const getMembersQueryOptions = (communityId: string) =>
  queryOptions({
    queryKey: ["members", communityId],
    queryFn: () => getMembers(communityId),
  });

async function getMembersPage(
  communityId: string,
  cursor: CommunityUsersCursor,
) {
  const res = await client.api.v0.communities.members[":communityId"].$get(
    {
      param: { communityId: communityId.toString() },
      query: cursor
        ? { cursorCommunityUserId: String(cursor.communityUserId) }
        : {},
    } as any,
    authInit(),
  );
  if (!res.ok) throw new Error("Error getting members");
  const { members, nextCursor } = await res.json();
  return { members, nextCursor: nextCursor ?? null };
}

export const getMembersInfiniteQueryOptions = (communityId: string) =>
  infiniteQueryOptions({
    queryKey: ["members", communityId, "infinite"],
    queryFn: ({ pageParam }) => getMembersPage(communityId, pageParam),
    initialPageParam: null as CommunityUsersCursor,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });

function useCommunityUpdateMutation<
  TArgs extends { communityId: string },
  TResult,
>(
  mutationFn: (args: TArgs) => Promise<TResult>,
  onError?: (message: string) => void,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSettled: (_data, _error, vars) =>
      invalidateCommunity(queryClient, vars.communityId),
    onError: (error) => onError?.(error.message),
  });
}

async function updateIcon(args: UpdateIconArgs) {
  const res = await client.api.v0.communities.update.icon.$post(
    { json: args },
    authInit(),
  );
  if (!res.ok) {
    throw new Error(
      await readErrorMessage(res, "Error updating community icon."),
    );
  }
  return (await res.json()).newCommunity;
}

export const useUpdateIconMutation = (onError?: (message: string) => void) =>
  useCommunityUpdateMutation(updateIcon, onError);

async function updateDescription(args: UpdateDescriptionArgs) {
  const res = await client.api.v0.communities.update.description.$post(
    { json: args },
    authInit(),
  );
  if (!res.ok) {
    throw new Error(
      await readErrorMessage(res, "Error updating community description."),
    );
  }
  return (await res.json()).newCommunity;
}

export const useUpdateDescriptionMutation = (
  onError?: (message: string) => void,
) => useCommunityUpdateMutation(updateDescription, onError);

async function updateSettings(args: UpdateSettingsArgs) {
  const res = await client.api.v0.communities.update.settings.$post(
    { json: args },
    authInit(),
  );
  if (!res.ok) {
    throw new Error(
      await readErrorMessage(res, "Error updating community settings."),
    );
  }
  return (await res.json()).newCommunity;
}

export const useUpdateSettingsMutation = (
  onError?: (message: string) => void,
) => useCommunityUpdateMutation(updateSettings, onError);

async function updateVisibility(args: UpdateVisibilityArgs) {
  const res = await client.api.v0.communities.update.visibility.$post(
    { json: args },
    authInit(),
  );
  if (!res.ok) {
    throw new Error(
      await readErrorMessage(res, "Error updating community visibility."),
    );
  }
  return (await res.json()).newCommunity;
}

export const useUpdateVisibilityMutation = (
  onError?: (message: string) => void,
) => useCommunityUpdateMutation(updateVisibility, onError);

async function updateMature(args: UpdateMatureArgs) {
  const res = await client.api.v0.communities.update.mature.$post(
    { json: args },
    authInit(),
  );
  if (!res.ok) {
    throw new Error(
      await readErrorMessage(res, "Error updating community mature setting."),
    );
  }
  return (await res.json()).newCommunity;
}

export const useUpdateMatureMutation = (onError?: (message: string) => void) =>
  useCommunityUpdateMutation(updateMature, onError);

async function inviteModerator(args: InviteModeratorArgs) {
  const res = await client.api.v0.communities.moderators.invite.$post(
    { json: args },
    authInit(),
  );
  if (!res.ok) {
    throw new Error(
      await readErrorMessage(
        res,
        "There was an issue inviting that moderator :( We'll look into it ASAP!",
      ),
    );
  }
  const { communityResult } = await res.json();
  if (!communityResult) throw new Error("Invalid response from server");
  return communityResult;
}

export const useInviteModeratorMutation = (
  onError?: (message: string) => void,
) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: inviteModerator,
    onSettled: (_data, _error, vars) => {
      queryClient.invalidateQueries({
        queryKey: ["moderators", vars.communityId],
      });
      queryClient.invalidateQueries({
        queryKey: ["members", vars.communityId],
      });
    },
    onError: (error) => onError?.(error.message),
  });
};
