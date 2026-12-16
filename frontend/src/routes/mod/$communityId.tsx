import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import useAuthStore from "../../store/AuthStore";
import { useEffect, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  getCommunitiesByUserIdQueryOptions,
  getCommunityByIdQueryOptions,
  getMembersInfiniteQueryOptions,
  getModeratorsInfiniteQueryOptions,
  useInviteModeratorMutation,
  useUpdateDescriptionMutation,
  useUpdateMatureMutation,
  useUpdateVisibilityMutation,
} from "../../lib/api/communities";
import { PiCaretDownBold } from "react-icons/pi";
import defaultProfile from "/capypaul01.jpg";

type MembersMode = "mods" | "members";
type EditMode = "none" | "description" | "visibility" | "mature" | "inviteMod";

type Visibility = "public" | "restricted" | "private";

// The DB column is a plain varchar, so narrow it before sending it to the API
function asVisibility(value: string): Visibility {
  return value === "restricted" || value === "private" ? value : "public";
}

export const Route = createFileRoute("/mod/$communityId")({
  component: CommunityModTools,
});

function CommunityModTools() {
  const { communityId } = Route.useParams();
  const navigate = useNavigate();
  const { user } = useAuthStore();
  const {
    data: moderatorsData,
    isLoading: moderatorsLoading,
    error: moderatorsError,
    hasNextPage: hasNextModeratorsPage,
    fetchNextPage: fetchNextModeratorsPage,
    isFetchingNextPage: isFetchingNextModeratorsPage,
  } = useInfiniteQuery(getModeratorsInfiniteQueryOptions(communityId));
  const {
    data: membersData,
    isLoading: membersLoading,
    error: membersError,
    hasNextPage: hasNextMembersPage,
    fetchNextPage: fetchNextMembersPage,
    isFetchingNextPage: isFetchingNextMembersPage,
  } = useInfiniteQuery(getMembersInfiniteQueryOptions(communityId));
  const {
    data: community,
    isLoading: communityLoading,
    error: communityError,
  } = useQuery(getCommunityByIdQueryOptions(communityId));
  const {
    data: userCommunities,
    isFetching: userCommunitiesFetching,
    error: userCommunitiesError,
  } = useQuery(getCommunitiesByUserIdQueryOptions(user?.userId ?? ""));
  const [membersMode, setMembersMode] = useState<MembersMode>("mods");
  const [editMode, setEditMode] = useState<EditMode>("none");
  const [descriptionContent, setDescriptionContent] = useState(
    community ? community.description : "",
  );
  const [visibility, setVisibility] = useState<Visibility>(
    community ? asVisibility(community.visibility) : "public",
  );
  const [matureContent, setMatureContent] = useState(
    community ? community.mature : false,
  );
  const { mutate: updateMature, isPending: updateMaturePending } =
    useUpdateMatureMutation();
  const { mutate: updateVisibility, isPending: updateVisibilityPending } =
    useUpdateVisibilityMutation();
  const { mutate: updateDescription, isPending: updateDescriptionPending } =
    useUpdateDescriptionMutation();
  const [inviteError, setInviteError] = useState("");
  const { mutate: inviteMod, isPending: inviteModPending } =
    useInviteModeratorMutation(setInviteError);
  const [inviteModContent, setInviteModContent] = useState("");

  const moderators =
    moderatorsData?.pages.flatMap((page) => page.moderators) ?? [];
  const members = membersData?.pages.flatMap((page) => page.members) ?? [];

  useEffect(() => {
    if (!user || userCommunitiesError) {
      navigate({ to: "/" });
      return;
    }
    if (!userCommunities || userCommunitiesFetching) return;
    const isModerator = userCommunities.some(
      (c) => c.communityId === communityId && c.role === "moderator",
    );
    if (!isModerator) navigate({ to: "/" });
  }, [
    user,
    userCommunities,
    userCommunitiesFetching,
    userCommunitiesError,
    communityId,
  ]);

  function submitInvite(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const username = inviteModContent.trim();
    if (inviteModPending || !username) return;
    inviteMod(
      { communityId, username },
      {
        onSuccess: () => {
          setEditMode("none");
          setInviteModContent("");
        },
      },
    );
  }

  useEffect(() => {
    if (community) {
      setDescriptionContent(community.description);
      setVisibility(asVisibility(community.visibility));
      setMatureContent(community.mature);
    }
  }, [community]);

  return (
    <div className="pt-[70px] mx-auto">
      {communityLoading ? (
        <div className="p-5 lg:pl-[170px]">Loading community...</div>
      ) : communityError ? (
        <div className="p-5 lg:pl-[170px]">Error loading community</div>
      ) : community ? (
        <div className="p-5 lg:px-0 lg:pl-[170px]">
          <div className="text-3xl font-bold">Settings</div>
          <div className="my-5">
            <div className="flex justify-between max-w-[700px] w-[70vw] 2xl:max-w-[1000px] my-2">
              <div className="">Display name</div>
              <div>{community.communityId}</div>
            </div>
            <div className="flex justify-between max-w-[700px] 2xl:max-w-[1000px]">
              <div className="mr-10">Description</div>
              <div className="flex">
                <div
                  data-testid="mod-description"
                  className="line-clamp-1 mr-2"
                >
                  {community.description}
                </div>
                <div
                  data-testid="mod-edit-description"
                  onClick={() => setEditMode("description")}
                  className="rotate-270 hover:bg-[#666666] p-2 rounded-full cursor-pointer"
                >
                  <PiCaretDownBold />
                </div>
              </div>
            </div>
            <div className="flex justify-between max-w-[700px] 2xl:max-w-[1000px]">
              <div className="">Community Type</div>
              <div className="flex">
                <div data-testid="mod-visibility" className="capitalize mr-2">
                  {community.visibility}
                </div>
                <div
                  data-testid="mod-edit-visibility"
                  onClick={() => setEditMode("visibility")}
                  className="rotate-270 hover:bg-[#666666] p-2 rounded-full cursor-pointer"
                >
                  <PiCaretDownBold />
                </div>
              </div>
            </div>
            <div className="flex justify-between max-w-[700px] 2xl:max-w-[1000px]">
              <div className="">Mature (18+)</div>
              <div className="flex">
                <div data-testid="mod-mature" className="mr-2">
                  {community.mature ? "On" : "Off"}
                </div>
                <div
                  data-testid="mod-edit-mature"
                  onClick={() => setEditMode("mature")}
                  className="rotate-270 hover:bg-[#666666] p-2 rounded-full cursor-pointer"
                >
                  <PiCaretDownBold />
                </div>
              </div>
            </div>
          </div>
          <div className="text-3xl font-bold">Mods & Members</div>
          <div className="my-5 flex">
            <div
              data-testid="mod-tab-mods"
              onClick={() => setMembersMode("mods")}
              className={`pr-2 cursor-pointer ${membersMode === "mods" && "underline font-bold"}`}
            >
              Moderators
            </div>
            <div
              data-testid="mod-tab-members"
              onClick={() => setMembersMode("members")}
              className={`px-2 cursor-pointer ${membersMode === "members" && "underline font-bold"}`}
            >
              Members
            </div>
          </div>
          {membersMode === "mods" && (
            <div
              data-testid="invite-mod-button"
              onClick={() => {
                setInviteError("");
                setEditMode("inviteMod");
              }}
              className="mb-5 w-[130px] text-center py-1 rounded-full bg-cyan-600 hover:bg-cyan-500 transition-all ease-in-out duration-300 cursor-pointer"
            >
              + Invite Mod
            </div>
          )}
          <div className="flex justify-between font-bold border-y border-[#555555] py-2 mb-5">
            <div>USERNAME</div>
            <div>JOINED</div>
          </div>
          {membersMode === "mods" ? (
            moderatorsLoading ? (
              <div>Loading moderators...</div>
            ) : moderatorsError ? (
              <div>Error loading moderators</div>
            ) : moderators ? (
              membersMode === "mods" ? (
                moderators.map((m) => {
                  const createdAt = new Date(m.createdAt);
                  return (
                    <div
                      key={m.communityUserId}
                      className="flex justify-between"
                    >
                      <Link
                        to="/u/$username"
                        params={{
                          username: m.username.toString(),
                        }}
                      >
                        <div className="flex">
                          <img
                            src={m.profilePic || defaultProfile}
                            alt=""
                            className="w-6 h-6 rounded-full object-cover object-center"
                          />
                          <div data-testid="member-username" className="ml-2">
                            {m.username}
                          </div>
                        </div>
                      </Link>
                      <div>{createdAt.toLocaleString()}</div>
                    </div>
                  );
                })
              ) : (
                <div></div>
              )
            ) : (
              <div></div>
            )
          ) : membersLoading ? (
            <div>Loading members...</div>
          ) : membersError ? (
            <div>Error loading memberes</div>
          ) : members ? (
            members.map((m) => {
              const createdAt = new Date(m.createdAt);
              return (
                <div key={m.communityUserId} className="flex justify-between">
                  <Link
                    to="/u/$username"
                    params={{
                      username: m.username.toString(),
                    }}
                  >
                    <div className="flex">
                      <img
                        src={m.profilePic || defaultProfile}
                        alt=""
                        className="w-6 h-6 rounded-full object-cover object-center"
                      />
                      <div data-testid="member-username" className="ml-2">
                        {m.username}
                      </div>
                    </div>
                  </Link>
                  <div>{createdAt.toLocaleString()}</div>
                </div>
              );
            })
          ) : (
            <div></div>
          )}
          {membersMode === "mods" && hasNextModeratorsPage && (
            <div className="flex justify-center mt-6">
              <button
                onClick={() => fetchNextModeratorsPage()}
                disabled={isFetchingNextModeratorsPage}
                className="bg-cyan-600 px-5 py-2 rounded-full font-bold cursor-pointer hover:bg-cyan-500 transition-all ease-in-out duration-300 disabled:opacity-50"
              >
                {isFetchingNextModeratorsPage ? "Loading..." : "Load More"}
              </button>
            </div>
          )}
          {membersMode === "members" && hasNextMembersPage && (
            <div className="flex justify-center mt-6">
              <button
                onClick={() => fetchNextMembersPage()}
                disabled={isFetchingNextMembersPage}
                className="bg-cyan-600 px-5 py-2 rounded-full font-bold cursor-pointer hover:bg-cyan-500 transition-all ease-in-out duration-300 disabled:opacity-50"
              >
                {isFetchingNextMembersPage ? "Loading..." : "Load More"}
              </button>
            </div>
          )}
          {editMode === "description" ? (
            <div>
              <div className="fixed top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 bg-[#222222] p-6 rounded shadow-lg w-[90%] max-w-md  z-100">
                <form className="flex flex-col">
                  <div className="text-2xl mb-5">Description</div>
                  <textarea
                    className="bg-[#444444] p-3 mx-auto mb-5 w-full rounded-xl"
                    value={descriptionContent}
                    maxLength={500}
                    data-testid="mod-description-input"
                    onChange={(e) => setDescriptionContent(e.target.value)}
                  />
                  <div className="flex justify-end">
                    <div
                      onClick={() => {
                        setEditMode("none");
                        setDescriptionContent(community.description);
                      }}
                      className="mx-1 bg-[#444444] hover:bg-[#555555] px-2 py-1 rounded-full cursor-pointer transition-all ease-in-out duration-300"
                    >
                      Cancel
                    </div>
                    <div
                      onClick={() => {
                        if (updateDescriptionPending) return;
                        updateDescription(
                          {
                            communityId: community.communityId,
                            description: descriptionContent,
                          },
                          {
                            onSuccess: () => {
                              setEditMode("none");
                            },
                          },
                        );
                      }}
                      className="mx-1 bg-cyan-600 hover:bg-cyan-500 px-2 py-1 rounded-full cursor-pointer transition-all ease-in-out duration-300"
                    >
                      {updateDescriptionPending ? "Saving..." : "Save"}
                    </div>
                  </div>
                </form>
              </div>
              <div className="fixed inset-0 bg-black opacity-50 z-90"></div>
            </div>
          ) : editMode === "mature" ? (
            <div>
              <div className="fixed top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 bg-[#222222] p-6 rounded shadow-lg w-[90%] max-w-md  z-100">
                <form className="flex flex-col">
                  <div className="text-2xl mb-5">Mature (18+)</div>
                  <div
                    data-testid="mature-toggle"
                    onClick={() => setMatureContent(!matureContent)}
                    className=""
                  >
                    <div
                      className={`inline-flex items-center justify-center gap-0 mb-2 ${matureContent ? "bg-cyan-500" : "bg-[#666666]"} rounded-full shadow-[inset_-1px_0px_4.8px_rgba(0,0,0,0.5)]`}
                    >
                      <div
                        className={`h-[25px] w-[25px] rounded-full font-bold text-lg tracking-wide transition-all duration-300 ease-in-out ${
                          !matureContent ? "bg-white" : "bg-transparent"
                        }`}
                        style={{ fontFamily: "'Nunito Sans', sans-serif" }}
                      ></div>
                      <div
                        className={`h-[25px] w-[25px] rounded-full font-bold text-lg tracking-wide transition-all duration-300 ease-in-out ${
                          matureContent ? "bg-white" : "bg-transparent"
                        }`}
                        style={{ fontFamily: "'Nunito Sans', sans-serif" }}
                      ></div>
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <div
                      onClick={() => {
                        setEditMode("none");
                        setMatureContent(community.mature);
                      }}
                      className="mx-1 bg-[#444444] hover:bg-[#555555] px-2 py-1 rounded-full cursor-pointer transition-all ease-in-out duration-300"
                    >
                      Cancel
                    </div>
                    <div
                      onClick={() => {
                        if (updateMaturePending) return;
                        updateMature(
                          {
                            communityId: community.communityId,
                            mature: matureContent,
                          },
                          {
                            onSuccess: () => {
                              setEditMode("none");
                            },
                          },
                        );
                      }}
                      className="mx-1 bg-cyan-600 hover:bg-cyan-500 px-2 py-1 rounded-full cursor-pointer transition-all ease-in-out duration-300"
                    >
                      {updateMaturePending ? "Saving..." : "Save"}
                    </div>
                  </div>
                </form>
              </div>
              <div className="fixed inset-0 bg-black opacity-50 z-90"></div>
            </div>
          ) : editMode === "visibility" ? (
            <div className="">
              <div className="fixed top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 bg-[#222222] p-6 rounded shadow-lg w-[90%] max-w-md  z-100">
                <form className="flex flex-col">
                  <div className="text-2xl mb-5">Visibility</div>
                  <div
                    data-testid="visibility-option-public"
                    onClick={() => setVisibility("public")}
                    className={`p-2 cursor-pointer ${visibility === "public" && "bg-[#555555]"}`}
                  >
                    <div>Public</div>
                    <div className="text-xs">
                      Anyone can view, post and comment
                    </div>
                  </div>
                  <div
                    data-testid="visibility-option-restricted"
                    onClick={() => setVisibility("restricted")}
                    className={`p-2 cursor-pointer ${visibility === "restricted" && "bg-[#555555]"}`}
                  >
                    <div>Restricted</div>
                    <div className="text-xs">
                      Anyone can view, but only approved users can contribute
                    </div>
                  </div>
                  <div
                    data-testid="visibility-option-private"
                    onClick={() => setVisibility("private")}
                    className={`p-2 cursor-pointer mb-5 ${visibility === "private" && "bg-[#555555]"}`}
                  >
                    <div>Private</div>
                    <div className="text-xs">
                      Only approved users can view and contribute
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <div
                      onClick={() => {
                        setEditMode("none");
                        setVisibility(asVisibility(community.visibility));
                      }}
                      className="mx-1 bg-[#444444] hover:bg-[#555555] px-2 py-1 rounded-full cursor-pointer transition-all ease-in-out duration-300"
                    >
                      Cancel
                    </div>
                    <div
                      onClick={() => {
                        if (updateVisibilityPending) return;
                        updateVisibility(
                          {
                            communityId: community.communityId,
                            visibility: visibility,
                          },
                          {
                            onSuccess: () => {
                              setEditMode("none");
                            },
                          },
                        );
                      }}
                      className="mx-1 bg-cyan-600 hover:bg-cyan-500 px-2 py-1 rounded-full cursor-pointer transition-all ease-in-out duration-300"
                    >
                      {updateVisibilityPending ? "Saving..." : "Save"}
                    </div>
                  </div>
                </form>
              </div>
              <div className="fixed inset-0 bg-black opacity-50 z-90"></div>
            </div>
          ) : editMode === "inviteMod" ? (
            <div className="">
              <div className="fixed top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 bg-[#222222] p-6 rounded shadow-lg w-[90%] max-w-md  z-100">
                <form onSubmit={submitInvite} className="flex flex-col">
                  {inviteError && (
                    <div
                      data-testid="invite-mod-error"
                      className="mb-3 text-red-400"
                    >
                      {inviteError}
                    </div>
                  )}
                  <input
                    type="text"
                    placeholder="Username"
                    value={inviteModContent}
                    onChange={(e) => setInviteModContent(e.target.value)}
                    className="border border-[#77777777] rounded mb-5 px-2 py-1"
                  />
                  <div className="flex justify-end">
                    <div
                      onClick={() => {
                        setEditMode("none");
                        setInviteModContent("");
                      }}
                      className="mx-1 bg-[#444444] hover:bg-[#555555] px-2 py-1 rounded-full cursor-pointer transition-all ease-in-out duration-300"
                    >
                      Cancel
                    </div>
                    <button
                      type="submit"
                      className="mx-1 bg-cyan-600 hover:bg-cyan-500 px-2 py-1 rounded-full cursor-pointer transition-all ease-in-out duration-300"
                    >
                      {inviteModPending ? "Inviting..." : "Invite"}
                    </button>
                  </div>
                </form>
              </div>
              <div className="fixed inset-0 bg-black opacity-50 z-90"></div>
            </div>
          ) : (
            <div></div>
          )}
        </div>
      ) : (
        <div></div>
      )}
    </div>
  );
}
