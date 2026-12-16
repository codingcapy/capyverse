import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import useAuthStore from "../store/AuthStore";
import {
  uploadCommunityImage,
  useCreateCommunityMutation,
} from "../lib/api/communities";
import { FaTrashCan } from "react-icons/fa6";
import { imageSrc } from "../lib/imageSrc";

export const Route = createFileRoute("/createcommunity")({
  component: CreateCommunityPage,
});

export type Visibility = "public" | "restricted" | "private";

const MIN_NAME_LENGTH = 3;
const MAX_NAME_LENGTH = 32;
const MAX_DESCRIPTION_LENGTH = 500;
const IMAGE_ACCEPT = "image/png, image/jpeg, image/gif, image/webp";

const VISIBILITY_OPTIONS: { value: Visibility; label: string; help: string }[] =
  [
    {
      value: "public",
      label: "Public",
      help: "Anyone can view, post and comment to this community",
    },
    {
      value: "restricted",
      label: "Restricted",
      help: "Anyone can view, but only approved users can contribute",
    },
    {
      value: "private",
      label: "Private",
      help: "Only approved users can view and contribute",
    },
  ];

function ImageDropZone({
  label,
  testId,
  busy,
  className = "",
  onFile,
}: {
  label: string;
  testId: string;
  busy: boolean;
  className?: string;
  onFile: (file: File | undefined) => void;
}) {
  const [isDragOver, setIsDragOver] = useState(false);
  return (
    <div
      onDragEnter={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragOver(false);
        onFile(e.dataTransfer.files?.[0]);
      }}
      className={`border border-dashed w-full h-[125px] rounded-xl ${
        isDragOver ? "bg-[#242424]" : ""
      } ${className}`}
    >
      <div className="relative w-full h-full">
        <div className="text-center pt-[50px]">
          {busy ? "Uploading..." : label}
        </div>
        <input
          type="file"
          data-testid={testId}
          disabled={busy}
          className="absolute top-0 left-0 w-full h-full py-2 opacity-0 cursor-pointer appearance-none file:hidden"
          accept={IMAGE_ACCEPT}
          onChange={(e) => {
            onFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>
    </div>
  );
}

function CreateCommunityPage() {
  const navigate = useNavigate();
  const { user } = useAuthStore();
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [matureContent, setMatureContent] = useState(false);
  const [visibility, setVisibility] = useState<Visibility>("public");
  const [iconUrl, setIconUrl] = useState("");
  const [bannerUrl, setBannerUrl] = useState("");
  const [iconBusy, setIconBusy] = useState(false);
  const [bannerBusy, setBannerBusy] = useState(false);
  const [error, setError] = useState("");
  const { mutate: createCommunity, isPending: createCommunityPending } =
    useCreateCommunityMutation(setError);

  async function uploadImage(
    file: File | undefined,
    maxMb: number,
    setUrl: (url: string) => void,
    setBusy: (busy: boolean) => void,
  ) {
    if (!file) return;
    if (file.size > maxMb * 1024 * 1024) {
      setError(`File size exceeds ${maxMb}MB. Please upload a smaller file.`);
      return;
    }
    setError("");
    setBusy(true);
    try {
      setUrl(await uploadCommunityImage(file));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Image upload failed");
    } finally {
      setBusy(false);
    }
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (createCommunityPending || iconBusy || bannerBusy) return;
    if (title.length < MIN_NAME_LENGTH) {
      setError(
        `Community names must be at least ${MIN_NAME_LENGTH} characters.`,
      );
      return;
    }
    if (content.length > MAX_DESCRIPTION_LENGTH) {
      setError(
        `Description must be ${MAX_DESCRIPTION_LENGTH} characters or fewer.`,
      );
      return;
    }
    setError("");
    createCommunity(
      {
        communityId: title,
        description: content,
        mature: matureContent,
        visibility,
        icon: iconUrl || undefined,
        banner: bannerUrl || undefined,
      },
      {
        onSuccess: () =>
          navigate({ to: "/c/$communityId", params: { communityId: title } }),
      },
    );
  }

  useEffect(() => {
    if (!user) navigate({ to: "/login" });
  }, [user]);

  return (
    <div className="pt-20 w-[80%] lg:w-[50%] 2xl:w-[30%] mx-auto">
      <div className="text-center font-bold text-cyan-500 text-2xl mb-5">
        Create Community
      </div>
      <form onSubmit={handleSubmit} className="flex flex-col mx-auto ">
        <div className="p-2 border border-[#c4c4c4] rounded-xl my-2 flex">
          <div className="text-[#919191]">c/</div>
          <input
            type="text"
            name="titleinput"
            id="title"
            data-testid="community-name-input"
            required
            maxLength={MAX_NAME_LENGTH}
            value={title}
            onChange={(e) =>
              setTitle(e.target.value.replace(/[^A-Za-z0-9_-]/g, ""))
            }
            className="w-full outline-none"
            placeholder="Community name "
          />
        </div>
        {iconUrl !== "" ? (
          <div className="my-5 relative">
            <FaTrashCan
              size={20}
              data-testid="remove-icon"
              className="text-red-400 absolute top-2 right-2 bg-zinc-700 p-[4px] rounded z-10 cursor-pointer"
              onClick={() => setIconUrl("")}
            />
            <img
              src={imageSrc(iconUrl, "")}
              data-testid="community-icon-preview"
              className="rounded-full w-[100px] h-[100px] object-cover object-center"
            />
          </div>
        ) : (
          <ImageDropZone
            label="Drag and drop or upload community icon"
            testId="community-icon-input"
            busy={iconBusy}
            className="my-5"
            onFile={(file) => uploadImage(file, 1, setIconUrl, setIconBusy)}
          />
        )}
        {bannerUrl !== "" ? (
          <div className="my-5 relative">
            <FaTrashCan
              size={20}
              data-testid="remove-banner"
              className="text-red-400 absolute top-2 right-2 bg-zinc-700 p-[4px] rounded z-10 cursor-pointer"
              onClick={() => setBannerUrl("")}
            />
            <img
              src={imageSrc(bannerUrl, "")}
              data-testid="community-banner-preview"
              className="object-cover object-center"
            />
          </div>
        ) : (
          <ImageDropZone
            label="Drag and drop or upload community banner"
            testId="community-banner-input"
            busy={bannerBusy}
            className="mb-5"
            onFile={(file) => uploadImage(file, 2, setBannerUrl, setBannerBusy)}
          />
        )}
        <textarea
          data-testid="community-description-input"
          className="border border-[#c4c4c4] rounded-xl my-2 p-2 h-[200px]"
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder="Description"
        />
        <div className="my-2">
          <div className="text-xl mb-2 font-semibold">Visibility</div>
          {VISIBILITY_OPTIONS.map((option) => (
            <div
              key={option.value}
              data-testid={`visibility-option-${option.value}`}
              onClick={() => setVisibility(option.value)}
              className={`p-2 cursor-pointer ${visibility === option.value && "bg-[#555555]"}`}
            >
              <div>{option.label}</div>
              <div className="text-sm">{option.help}</div>
            </div>
          ))}
        </div>
        <div className="my-3">
          <div>Mature (18+)</div>
          <div className="text-sm">
            Users must be over 18 to view and contribute
          </div>
          <div
            data-testid="mature-toggle"
            onClick={() => setMatureContent(!matureContent)}
            className="mt-2"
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
        </div>
        {error && (
          <div
            data-testid="create-community-error"
            className="text-red-400 text-center"
          >
            {error}
          </div>
        )}
        <button
          data-testid="create-community-submit"
          disabled={createCommunityPending || iconBusy || bannerBusy}
          className="bg-cyan-600 px-5 py-2 rounded-full font-bold my-5 cursor-pointer hover:bg-cyan-500 transition-all ease-in-out duration-300 disabled:opacity-50"
        >
          {createCommunityPending ? "Creating..." : "Create Community"}
        </button>
      </form>
    </div>
  );
}
