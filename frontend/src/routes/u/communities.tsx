import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import defaultProfile from "/capypaul01.jpg";
import useAuthStore from "../../store/AuthStore";
import {
  getCommunitiesByUserIdQueryOptions,
  useJoinCommunityMutation,
  useLeaveCommunityMutation,
} from "../../lib/api/communities";
import { imageSrc } from "../../lib/imageSrc";

export const Route = createFileRoute("/u/communities")({
  component: RouteComponent,
});

function RouteComponent() {
  const { user } = useAuthStore();
  const navigate = useNavigate();
  const {
    data: communities,
    isLoading: communitiesLoading,
    error: communitiesError,
  } = useQuery(getCommunitiesByUserIdQueryOptions(user?.userId ?? ""));
  const [rows, setRows] = useState<NonNullable<typeof communities>>([]);
  const [actionError, setActionError] = useState("");
  const {
    mutate: joinCommunity,
    isPending: joinPending,
    variables: joining,
  } = useJoinCommunityMutation(setActionError);
  const {
    mutate: leaveCommunity,
    isPending: leavePending,
    variables: leaving,
  } = useLeaveCommunityMutation(setActionError);

  useEffect(() => {
    if (!user) navigate({ to: "/login" });
  }, [user]);

  // Remember every community seen on this visit so a left one can be rejoined
  useEffect(() => {
    if (!communities) return;
    setRows((previous) => [
      ...previous.map(
        (row) =>
          communities.find((c) => c.communityId === row.communityId) ?? row,
      ),
      ...communities.filter(
        (c) => !previous.some((row) => row.communityId === c.communityId),
      ),
    ]);
  }, [communities]);

  return (
    <div className="pt-[88px] px-2 md:px-0 mx-auto w-full md:w-[50%] 2xl:w-[40%]">
      <div className="text-xl md:text-3xl font-bold">Manage Communities</div>
      {actionError && <div className="mt-3 text-red-400">{actionError}</div>}
      {communitiesLoading || communitiesError ? null : rows.length === 0 ? (
        <div>
          <div className="text-lg md:text-xl font-bold text-center mt-10">
            No communities yet!
          </div>
          <div className="text-center my-2">
            Join a community to see popular posts about topics that interest
            you.
          </div>
        </div>
      ) : (
        rows.map(({ communityId, icon }) => {
          const joined = !!communities?.some(
            (c) => c.communityId === communityId,
          );
          const busy = joined
            ? leavePending && leaving?.communityId === communityId
            : joinPending && joining?.communityId === communityId;
          return (
            <div className="flex justify-between my-5" key={communityId}>
              <Link to="/c/$communityId" params={{ communityId }}>
                <div className="flex hover:text-cyan-500 transition-all ease-in-out duration-300">
                  <img
                    src={imageSrc(icon, defaultProfile)}
                    alt=""
                    className="rounded-full w-[30px] h-[30px] object-cover object-center"
                  />
                  <div className="ml-1 pt-1">c/{communityId}</div>
                </div>
              </Link>
              <button
                type="button"
                disabled={joinPending || leavePending}
                onClick={() => {
                  setActionError("");
                  if (joined) leaveCommunity({ communityId });
                  else joinCommunity({ communityId });
                }}
                className={`px-3 py-1 rounded-full cursor-pointer transition-all ease-in-out duration-300 ${
                  joined
                    ? "border hover:bg-[#333333]"
                    : "bg-cyan-700 hover:bg-cyan-500"
                }`}
              >
                {joined
                  ? busy
                    ? "Leaving..."
                    : "Joined"
                  : busy
                    ? "Joining..."
                    : "Join"}
              </button>
            </div>
          );
        })
      )}
    </div>
  );
}
