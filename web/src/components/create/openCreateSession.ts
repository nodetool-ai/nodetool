/**
 * Routes media creation entry points (`+ New`, Command menu, Studios, Chat
 * "Open in Create") straight into the project's Home media feed instead of
 * spawning a new "New image" / "New video" tab on every run.
 *
 * Results land directly in the project's unified media grid (Create's takes
 * merged with Library assets). Legacy saved `create` session tabs keep their
 * own thread naming via `nameSessionAfterPrompt`.
 */
import { queryClient } from "../../queryClient";
import { trpcClient } from "../../trpc/client";
import {
  GLOBAL_CREATE_SESSION,
  useCreateViewStore,
  type CreateMode,
  type CreateReference
} from "../../stores/CreateViewStore";
import {
  LOOSE_PROJECT_ID,
  PROJECT_NEW_REF,
  useWorkspaceTabsStore
} from "../../stores/WorkspaceTabsStore";
import { parseAssetUri } from "../node_types/editing/promptComposer/promptTokens";
import type { DroppedFile } from "../chat/types/chat.types";
import type { MessageContent } from "../../stores/ApiTypes";

/** Fallback titles for legacy Create session tabs. */
export const CREATE_SESSION_TITLES: Record<CreateMode, string> = {
  image: "New image",
  image_edit: "New image",
  video: "New video",
  image_to_video: "New video",
  reference_to_video: "New video",
  retake: "New video",
  extend: "New video",
  audio: "Read aloud",
  music: "New music"
};

/** Longest tab title taken from a prompt. */
const PROMPT_TITLE_MAX = 60;

export interface OpenCreateSessionOptions {
  mode: CreateMode;
  /** Retained for caller compatibility; Home media feed stays titled "Home". */
  title?: string;
  prompt?: string;
  references?: readonly CreateReference[];
}

/**
 * The attachments a composer carried, as Create references. Only library
 * assets carry over: a file still being read has no asset id to send.
 */
export const referencesFromAttachments = (
  attachments: readonly DroppedFile[] | undefined
): CreateReference[] =>
  (attachments ?? []).flatMap((file) =>
    file.assetUri
      ? [{ assetId: parseAssetUri(file.assetUri).assetId, contentType: file.type, name: file.name }]
      : []
  );

/**
 * What "Open in Create" carries from a chat reply: its prompt, and its stored
 * pictures as sources to edit, or its first clip to retake. Audio carries the
 * prompt only. `generatedMode` is the mode the reply was generated in, if any.
 */
export const createSeedFromMedia = (
  prompt: string,
  media: readonly MessageContent[],
  generatedMode?: string | null
): OpenCreateSessionOptions => {
  const images: CreateReference[] = [];
  const videos: CreateReference[] = [];
  for (const item of media) {
    if (item.type === "image_url" && item.image?.asset_id) {
      images.push({ assetId: item.image.asset_id, contentType: "image/png", name: "Generated image" });
    } else if (item.type === "video" && item.video?.asset_id) {
      videos.push({ assetId: item.video.asset_id, contentType: "video/mp4", name: "Generated video" });
    }
  }
  if (images.length > 0) {
    return { mode: "image_edit", prompt, references: images };
  }
  if (videos.length > 0) {
    return { mode: "retake", prompt, references: videos.slice(0, 1) };
  }
  return { mode: generatedMode === "music" ? "music" : "audio", prompt };
};

/**
 * Seeds the project's Home media feed prompt bar with `options`, switches to
 * `projectId` if needed, and focuses Home without creating a new "New image"
 * tab or thread row.
 */
export const openCreateSession = async (
  projectId: string,
  options: OpenCreateSessionOptions
): Promise<string> => {
  const createStore = useCreateViewStore.getState();
  createStore.startSession(GLOBAL_CREATE_SESSION, {
    mode: options.mode,
    prompt: options.prompt ?? "",
    references: options.references ?? []
  });
  createStore.requestFocus();

  const tabStore = useWorkspaceTabsStore.getState();
  if (
    projectId &&
    projectId !== LOOSE_PROJECT_ID &&
    tabStore.activeProjectId !== projectId
  ) {
    tabStore.setActiveProjectId(projectId);
  }
  tabStore.openTab({
    type: "project-new",
    ref: PROJECT_NEW_REF,
    mode: "view",
    title: "Home"
  });
  return GLOBAL_CREATE_SESSION;
};

export const openProjectMediaFeed = openCreateSession;

/** A tab title from a prompt: its first line, cut to a tab's width. */
export const titleFromPrompt = (prompt: string): string => {
  const line = prompt.trim().split("\n")[0]?.replace(/\s+/g, " ") ?? "";
  return line.length > PROMPT_TITLE_MAX ? `${line.slice(0, PROMPT_TITLE_MAX - 3)}...` : line;
};

/**
 * Name a legacy session tab after the first prompt it sent, on the thread row
 * and the tab. A session already named keeps its name.
 */
export const nameSessionAfterPrompt = async (
  sessionId: string,
  prompt: string
): Promise<void> => {
  if (sessionId === GLOBAL_CREATE_SESSION) {
    return;
  }
  const store = useCreateViewStore.getState();
  if (store.drafts[sessionId]?.titled) {
    return;
  }
  const title = titleFromPrompt(prompt);
  if (!title) {
    return;
  }
  store.markTitled(sessionId);
  useWorkspaceTabsStore.getState().setTitle(sessionId, "create", title);
  await trpcClient.threads.update.mutate({ id: sessionId, title });
  void queryClient.invalidateQueries({ queryKey: [["threads"]] });
};
