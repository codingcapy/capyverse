import { useQuery } from "@tanstack/react-query";
import {
  getUserVoteByCommentIdQueryOptions,
  useCreateVoteMutation,
  useUpdateVoteMutation,
} from "../lib/api/votes";
import useAuthStore from "../store/AuthStore";
import { useNavigate } from "@tanstack/react-router";
import { PiArrowFatUp } from "react-icons/pi";
import { PiArrowFatDown } from "react-icons/pi";
import { PiArrowFatUpFill } from "react-icons/pi";
import { PiArrowFatDownFill } from "react-icons/pi";
import { Comment } from "@server/schemas/comments";

export function CommentVotesComponent(props: { comment: Comment }) {
  const { mutate: createVote, isPending: createVotePending } =
    useCreateVoteMutation();
  const { mutate: updateVote, isPending: updateVotePending } =
    useUpdateVoteMutation();
  const { user } = useAuthStore();
  const navigate = useNavigate();

  const {
    data: userVote,
    isLoading: userVoteLoading,
    error: userVoteError,
  } = useQuery({
    ...getUserVoteByCommentIdQueryOptions(
      props.comment.commentId,
      user?.userId ?? "",
    ),
    enabled: !!user,
  });

  const currentValue = userVote?.value ?? 0;
  const isPending = createVotePending || updateVotePending;
  const pendingClass = isPending ? "opacity-50" : "";

  // Clicking the arrow that is already active removes the vote (value 0)
  function handleVote(e: React.MouseEvent<HTMLDivElement>, clicked: 1 | -1) {
    e.preventDefault();
    e.stopPropagation();
    if (isPending) return;
    if (!user) {
      navigate({ to: "/login" });
      return;
    }
    if (userVoteLoading || userVoteError) return;
    const value = currentValue === clicked ? 0 : clicked;
    if (userVote?.voted) {
      updateVote({ voteId: userVote.voteId!, value });
    } else {
      createVote({
        postId: props.comment.postId,
        commentId: props.comment.commentId,
        value,
      });
    }
  }

  return (
    <div data-testid="comment-votes">
      <div className="flex w-fit rounded-full py-1 justify-center">
        <div
          data-testid="vote-up"
          data-active={currentValue === 1}
          onClick={(e) => handleVote(e, 1)}
          className={`pr-2 cursor-pointer hover:text-cyan-500 transition-all ease-in-out duration-300 ${pendingClass}`}
        >
          {currentValue === 1 ? (
            <PiArrowFatUpFill size={20} />
          ) : (
            <PiArrowFatUp size={20} />
          )}
        </div>
        <div data-testid="vote-score">{props.comment.score ?? 0}</div>
        <div
          data-testid="vote-down"
          data-active={currentValue === -1}
          onClick={(e) => handleVote(e, -1)}
          className={`px-2 cursor-pointer hover:text-cyan-500 transition-all ease-in-out duration-300 ${pendingClass}`}
        >
          {currentValue === -1 ? (
            <PiArrowFatDownFill size={20} />
          ) : (
            <PiArrowFatDown size={20} />
          )}
        </div>
      </div>
    </div>
  );
}
