import { ThemeRoot } from "@nodetool-ai/ui";
import fs from "node:fs";
import path from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import mockTheme from "../../../__mocks__/themeMock";
import CreateSurface from "../CreateSurface";
import { useAssetStore } from "../../../stores/AssetStore";
import useMediaGenerationStore from "../../../stores/MediaGenerationStore";
import { useRecentAssetsStore } from "../../../stores/RecentAssetsStore";
import { useAuth } from "../../../stores/useAuth";
import { useOnboardingStore } from "../../../stores/OnboardingStore";
import { useSettingsPageStore } from "../../../stores/SettingsPageStore";
import { useWorkspaceTabsStore } from "../../../stores/WorkspaceTabsStore";
import {
  EMPTY_CREATE_DRAFT,
  GLOBAL_CREATE_SESSION,
  createDraftOf,
  useCreateViewStore,
  type CreateDraft
} from "../../../stores/CreateViewStore";
import {
  useGenerationActivityStore,
  type GenerationActivity
} from "../../../stores/GenerationActivityStore";
import { globalWebSocketManager } from "../../../lib/websocket/GlobalWebSocketManager";
import type { ExtensionStatus } from "../../../serverState/useExtensionStatus";

jest.mock("../../../lib/websocket/GlobalWebSocketManager", () => ({
  globalWebSocketManager: { send: jest.fn().mockResolvedValue(undefined) }
}));

const mockRecordFirstResult = jest.fn();
jest.mock("../../../lib/firstResult", () => ({
  noteFirstResult: (...args: unknown[]) => mockRecordFirstResult(...args)
}));
let assetListData: { assets: unknown[] } | undefined = { assets: [] };
let sessionRecords: unknown[] = [];
let mentionEntityAssets: Array<{
  id: string;
  name: string;
  content_type: string;
  project_id?: string | null;
  metadata?: Record<string, unknown> | null;
}> = [];
const mockAssetListCalls: Array<{
  input: { content_type: string; project_id?: string };
  options?: { enabled?: boolean };
}> = [];
const mockProviderModelLookup = jest.fn<
  { id: string; provider: string; name: string; supported_tasks?: string[] } | undefined,
  [string, string | null | undefined, string | null | undefined]
>(() => undefined);
const mockAssetSearch = jest.fn(async () => ({ assets: [] as unknown[], next_cursor: null }));
const mockNameSession = jest.fn(async (..._args: [string, string]) => undefined);
// Only a media thread's messages are read, and these tabs have none.
jest.mock("../../../stores/GlobalChatStore", () => {
  const { create } = jest.requireActual("zustand");
  return { __esModule: true, default: create(() => ({ messageCache: {} })) };
});
jest.mock("../openCreateSession", () => ({
  nameSessionAfterPrompt: (...args: [string, string]) => mockNameSession(...args)
}));
jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    assets: {
      search: {
        query: async () => ({ assets: mentionEntityAssets, next_cursor: null })
      },
      get: {
        query: async ({ id }: { id: string }) =>
          mentionEntityAssets.find((asset) => asset.id === id) ?? null
      }
    }
  },
  trpc: {
    generations: {
      list: {
        useQuery: ({ thread_id }: { thread_id: string }) => ({
          data: {
            generations: sessionRecords.filter(
              (record) => (record as { thread_id: string }).thread_id === thread_id
            )
          },
          isLoading: false,
          error: null,
          refetch: jest.fn()
        })
      }
    },
    assets: {
      list: {
        useQuery: (
          input: { content_type: string; project_id?: string },
          options?: { enabled?: boolean }
        ) => {
          mockAssetListCalls.push({ input, options });
          const { content_type, project_id } = input;
          return {
            data: {
              assets: (assetListData?.assets ?? []).filter((asset) => {
                const record = asset as { content_type: string; project_id?: string | null };
                if (!record.content_type.startsWith(content_type)) {
                  return false;
                }
                if (!project_id) {
                  return true;
                }
                if (project_id.startsWith("personal:")) {
                  return (
                    record.project_id === project_id ||
                    record.project_id === "default" ||
                    record.project_id === null ||
                    record.project_id === undefined
                  );
                }
                return record.project_id === project_id;
              })
            },
            isLoading: false,
            error: null,
            refetch: jest.fn()
          };
        }
      }
    }
  }
}));

// The chips are the composer's own and are covered by its tests; here they
// would pull in the model and provider queries.
jest.mock("../../chat/composer/ModeChips", () => ({
  __esModule: true,
  default: () => <div data-testid="mode-chips" />
}));
jest.mock("../../chat/composer/MediaCostEstimate", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
const mockUseExtensionStatus = jest.fn<
  { status: ExtensionStatus | undefined; isLoading: boolean },
  [boolean?]
>(() => ({
  status: {
    connected: true,
    hostInstalled: true,
    distPath: "",
    distExists: true,
    connectedVersion: null,
    bundledVersion: null,
    updateAvailable: false
  },
  isLoading: false
}));
jest.mock("../../../serverState/useExtensionStatus", () => ({
  ...jest.requireActual("../../../serverState/useExtensionStatus"),
  useExtensionStatus: (enabled?: boolean) => mockUseExtensionStatus(enabled)
}));
jest.mock("../../../lib/appNavigation", () => ({
  navigateTo: jest.fn()
}));
jest.mock("../../chat/composer/useModeProviderSetup", () => ({
  useModeProviderSetup: () => ({ needsSetup: false, reason: null, openSetup: jest.fn() })
}));
jest.mock("../useCreateModelDefaults", () => ({ useCreateModelDefaults: jest.fn() }));
jest.mock("../../../hooks/useModelsByProvider", () => ({
  useProviderModelLookup: (
    kind: string,
    provider: string | null | undefined,
    id: string | null | undefined
  ) => mockProviderModelLookup(kind, provider, id)
}));
jest.mock("../../../contexts/WorkflowManagerContext", () => ({
  useWorkflowManager: () => jest.fn()
}));
const mockEditVideoAsset = jest.fn();
jest.mock("../../../hooks/useEditVideoAsset", () => ({
  useEditVideoAsset: () => mockEditVideoAsset
}));
const send = jest.mocked(globalWebSocketManager.send);

const generation = (
  id: string,
  overrides: Partial<GenerationActivity> = {}
): GenerationActivity => ({
  id,
  channel: "rpc",
  status: "generated",
  kind: "image",
  prompt: `prompt ${id}`,
  model: "flux",
  source: null,
  threadId: null,
  startedAt: 1,
  endedAt: 2,
  assetIds: [`asset-${id}`],
  error: null,
  request: { mode: "image", provider: "fake", model: "flux", width: 1024, height: 1024 },
  ...overrides
});

const seedGenerations = (...items: GenerationActivity[]) =>
  useGenerationActivityStore.setState({
    generations: Object.fromEntries(items.map((item) => [item.id, item]))
  });

const renderSurface = (
  props: {
    sessionId?: string;
    projectId?: string;
    home?: boolean;
    projectName?: string;
    headerAction?: React.ReactNode;
  } = {}
) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ThemeRoot>
        <CreateSurface {...props} />
      </ThemeRoot>
    </QueryClientProvider>
  );

/** Set the draft of the Create view that has no session. */
const setDraft = (patch: Partial<CreateDraft>, sessionId: string = GLOBAL_CREATE_SESSION) =>
  useCreateViewStore.setState((state) => ({
    drafts: { ...state.drafts, [sessionId]: { ...createDraftOf(state, sessionId), ...patch } }
  }));

const draft = (sessionId: string = GLOBAL_CREATE_SESSION) =>
  createDraftOf(useCreateViewStore.getState(), sessionId);

const originalAssetGet = useAssetStore.getState().get;

describe("CreateSurface", () => {
  let pauseSpy: jest.SpyInstance;

  beforeAll(() => {
    pauseSpy = jest
      .spyOn(HTMLMediaElement.prototype, "pause")
      .mockImplementation(() => undefined);
  });

  afterAll(() => {
    pauseSpy.mockRestore();
  });

  beforeEach(() => {
    send.mockClear();
    mockNameSession.mockClear();
    useOnboardingStore.setState({ firstResult: false });
    mockAssetListCalls.length = 0;
    assetListData = { assets: [] };
    mentionEntityAssets = [];
    sessionRecords = [];
    mockProviderModelLookup.mockReset();
    mockProviderModelLookup.mockReturnValue(undefined);
    mockAssetSearch.mockReset();
    mockAssetSearch.mockResolvedValue({ assets: [], next_cursor: null });
    useAssetStore.setState({ search: mockAssetSearch as never, get: originalAssetGet });
    useRecentAssetsStore.setState({ recentAssets: [] });
    seedGenerations();
    useCreateViewStore.setState({ drafts: {} });
    useWorkspaceTabsStore.setState({
      activeProjectId: null,
      personalProjectId: null
    });
    useAuth.setState({ user: null });
    useMediaGenerationStore.setState({
      image: {
        ...useMediaGenerationStore.getState().image,
        model: { type: "image_model", id: "flux", provider: "fake" as never, name: "Flux", path: "" }
      }
    });
  });

  describe("submission", () => {
    it("sends one generate_media request per take with distinct seeds, and no chat turn", async () => {
      const user = userEvent.setup();
      setDraft({ batch: 3 });
      renderSurface();
      await user.type(screen.getByRole("textbox"), "a lighthouse at dusk");
      await user.click(screen.getByRole("button", { name: "Generate" }));

      expect(send).toHaveBeenCalledTimes(3);
      const messages = send.mock.calls.map(([message]) => message);
      expect(messages.every((message) => message.command === "generate_media")).toBe(true);
      const data = messages.map(
        (message) => message.data as { prompt: string; seed: number; variations: number }
      );
      expect(data.map((entry) => entry.prompt)).toEqual(Array(3).fill("a lighthouse at dusk"));
      expect(new Set(data.map((entry) => entry.seed)).size).toBe(3);
      expect(data.every((entry) => entry.variations === 1)).toBe(true);
    });

    it("says what is missing instead of sending an empty prompt", async () => {
      const user = userEvent.setup();
      renderSurface();
      await user.click(screen.getByRole("button", { name: "Generate" }));
      expect(send).not.toHaveBeenCalled();
      expect(screen.getByText("Write a prompt to generate.")).toBeInTheDocument();
    });

    it("clears that message with the next edit", async () => {
      const user = userEvent.setup();
      renderSurface();
      await user.click(screen.getByRole("button", { name: "Generate" }));
      await user.type(screen.getByRole("textbox"), "x");
      expect(screen.queryByText("Write a prompt to generate.")).not.toBeInTheDocument();
    });

    it("reports a take that never reached the server", async () => {
      const user = userEvent.setup();
      send.mockRejectedValueOnce(new Error("socket closed"));
      setDraft({ batch: 2, prompt: "x" });
      renderSurface();
      await user.click(screen.getByRole("button", { name: "Generate" }));
      expect(await screen.findByText(/Started 0 of 2 takes/)).toBeInTheDocument();
    });

    it("submits on Enter and inserts a newline on Shift+Enter", async () => {
      const user = userEvent.setup();
      renderSurface();
      const textbox = screen.getByRole("textbox");
      await user.click(textbox);
      await user.keyboard("first line{Shift>}{Enter}{/Shift}second line");
      expect(send).not.toHaveBeenCalled();
      expect(textbox).toHaveValue("first line\nsecond line");

      await user.keyboard("{Enter}");
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][0].data).toMatchObject({
        mode: "image",
        prompt: "first line\nsecond line"
      });
    });
  });

  describe("modes", () => {
    it("hides attachment-inferred sub-modes, keeps Audio Speech/Music, and shows Change/Extend only when a video is attached", async () => {
      const user = userEvent.setup();
      renderSurface();
      const kinds = screen.getByRole("group", { name: "What to create" });

      // Image with no attachments has no sub-mode strip.
      expect(
        screen.queryByRole("group", { name: "How to create it" })
      ).not.toBeInTheDocument();

      // Video with no attachments has no 5-button sub-mode strip.
      await user.click(within(kinds).getByRole("button", { name: "Video" }));
      expect(draft().mode).toBe("video");
      expect(
        screen.queryByRole("group", { name: "How to create it" })
      ).not.toBeInTheDocument();

      // Audio keeps its Speech / Music switch and remembers Music across kind switches.
      await user.click(within(kinds).getByRole("button", { name: "Audio" }));
      const audioModes = screen.getByRole("group", { name: "How to create it" });
      await user.click(within(audioModes).getByRole("button", { name: "Music" }));
      expect(draft().mode).toBe("music");
      await user.click(within(kinds).getByRole("button", { name: "Image" }));
      expect(draft().mode).toBe("image");
      await user.click(within(kinds).getByRole("button", { name: "Audio" }));
      expect(draft().mode).toBe("music");

      // Attaching a video in Video kind defaults to retake and shows only Change / Extend.
      await user.click(within(kinds).getByRole("button", { name: "Video" }));
      act(() => {
        useCreateViewStore.getState().addReferences(GLOBAL_CREATE_SESSION, [
          { assetId: "clip-1", contentType: "video/mp4", name: "clip.mp4" }
        ]);
      });
      await waitFor(() => expect(draft().mode).toBe("retake"));
      const videoModes = screen.getByRole("group", { name: "How to create it" });
      expect(
        within(videoModes).getAllByRole("button").map((btn) => btn.textContent)
      ).toEqual(["Change", "Extend"]);

      await user.click(within(videoModes).getByRole("button", { name: "Extend" }));
      expect(draft().mode).toBe("extend");
      await user.click(within(kinds).getByRole("button", { name: "Audio" }));
      expect(draft().mode).toBe("music");
      await user.click(within(kinds).getByRole("button", { name: "Video" }));
      expect(draft().mode).toBe("extend");

      // Removing the clip returns to text-to-video and hides the clip toggle.
      await user.click(screen.getByRole("button", { name: "Remove clip.mp4" }));
      expect(draft().mode).toBe("video");
      expect(
        screen.queryByRole("group", { name: "How to create it" })
      ).not.toBeInTheDocument();
    });

    it("infers image mode instead of blocking on a missing picture when no image is attached", async () => {
      const user = userEvent.setup();
      setDraft({ mode: "image_edit", prompt: "make it night" });
      renderSurface();
      await waitFor(() => expect(draft().mode).toBe("image"));
      expect(screen.queryByText("Add the picture to edit.")).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Generate" }));
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][0].data).toMatchObject({
        mode: "image",
        prompt: "make it night"
      });
    });

    it("infers image_edit when an image is attached, reverts on removal, and keeps prompt text", async () => {
      const user = userEvent.setup();
      useMediaGenerationStore.setState({
        imageEdit: {
          ...useMediaGenerationStore.getState().imageEdit,
          model: { type: "image_model", id: "kontext", provider: "fake" as never, name: "Kontext", path: "" }
        }
      });
      setDraft({
        mode: "image",
        prompt: "make it night",
        references: [{ assetId: "pic", contentType: "image/png", name: "pic" }]
      });
      renderSurface();
      await waitFor(() => expect(draft().mode).toBe("image_edit"));
      expect(screen.getByText("Source image")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Generate" }));
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][0].data).toMatchObject({
        mode: "image_edit",
        model: "kontext",
        source_asset_id: "pic",
        prompt: "make it night"
      });

      // Removing the attached image switches back to image mode without dropping prompt text.
      await user.click(screen.getByRole("button", { name: "Remove pic" }));
      expect(draft().mode).toBe("image");
      expect(screen.getByRole("textbox")).toHaveValue("make it night");
    });

    it("keeps explicit Edit this picture follow-up working with the attached image", async () => {
      const user = userEvent.setup();
      seedGenerations(generation("a"));
      renderSurface();
      await user.click(screen.getByRole("button", { name: "More actions for prompt a" }));
      await user.click(screen.getByRole("menuitem", { name: "Edit this picture" }));
      const state = draft();
      expect(state.mode).toBe("image_edit");
      expect(state.references).toEqual([
        { assetId: "asset-a", contentType: "image/png", name: "prompt a" }
      ]);
      expect(screen.getByText("Source image")).toBeInTheDocument();
      expect(
        screen.queryByRole("group", { name: "How to create it" })
      ).not.toBeInTheDocument();
    });

    it("infers video sub-modes across 0, 1, and 2 images and reverts cleanly on removal without losing prompt text", async () => {
      const user = userEvent.setup();
      setDraft({ mode: "video", prompt: "camera pans left" });
      renderSurface();

      expect(draft().mode).toBe("video");
      expect(
        screen.queryByRole("group", { name: "How to create it" })
      ).not.toBeInTheDocument();

      act(() => {
        useCreateViewStore.getState().addReferences(GLOBAL_CREATE_SESSION, [
          { assetId: "img-1", contentType: "image/png", name: "frame-1.png" }
        ]);
      });
      await waitFor(() => expect(draft().mode).toBe("image_to_video"));
      expect(screen.getByText("Start frame")).toBeInTheDocument();
      expect(
        screen.queryByRole("group", { name: "How to create it" })
      ).not.toBeInTheDocument();

      act(() => {
        useCreateViewStore.getState().addReferences(GLOBAL_CREATE_SESSION, [
          { assetId: "img-2", contentType: "image/png", name: "frame-2.png" }
        ]);
      });
      await waitFor(() => expect(draft().mode).toBe("reference_to_video"));
      expect(screen.getAllByText("Reference")).toHaveLength(2);
      expect(
        screen.queryByRole("group", { name: "How to create it" })
      ).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Remove frame-2.png" }));
      expect(draft().mode).toBe("image_to_video");
      expect(screen.getByRole("textbox")).toHaveValue("camera pans left");

      await user.click(screen.getByRole("button", { name: "Remove frame-1.png" }));
      expect(draft().mode).toBe("video");
      expect(screen.getByRole("textbox")).toHaveValue("camera pans left");
    });
  });

  describe("grid feed", () => {
    it("lists tracked generations merged with Library assets, newest first", () => {
      seedGenerations(
        generation("old", { startedAt: 100 }),
        generation("new", { startedAt: 300 })
      );
      assetListData = {
        assets: [
          {
            id: "render-1",
            name: "image_1",
            content_type: "image/png",
            created_at: new Date(200).toISOString(),
            metadata: {
              prompt: "prompt render",
              generation: { provider: "fake", model: "flux", capability: "text_to_image" }
            }
          },
          { id: "upload", name: "photo", content_type: "image/png", created_at: new Date(250).toISOString(), metadata: null }
        ]
      };
      renderSurface();
      const items = within(screen.getByRole("list", { name: "Generations" })).getAllByRole("listitem");
      expect(items.map((item) => item.textContent)).toEqual([
        expect.stringContaining("prompt new"),
        expect.stringContaining("photo"),
        expect.stringContaining("prompt render"),
        expect.stringContaining("prompt old")
      ]);
    });

    it("shows a running generation with its status and a stop control", () => {
      seedGenerations(generation("run", { status: "generating", assetIds: [], endedAt: null }));
      renderSurface();
      expect(screen.getByText("generating")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Stop generating" })).toBeInTheDocument();
    });

    it("offers an empty state that leads to the prompt", async () => {
      const user = userEvent.setup();
      renderSurface();
      await user.click(screen.getByRole("button", { name: "Write a prompt" }));
      expect(screen.getByRole("textbox")).toHaveFocus();
    });
  });

  describe("item actions", () => {
    it("retakes from More with the same settings and a new seed", async () => {
      const user = userEvent.setup();
      seedGenerations(
        generation("a", { request: { mode: "image", provider: "fake", model: "flux", seed: 5, width: 512 } })
      );
      renderSurface();
      expect(screen.queryByRole("button", { name: /^Retake prompt a/ })).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "More actions for prompt a" }));
      await user.click(screen.getByRole("menuitem", { name: "Retake with the same settings" }));
      expect(send).toHaveBeenCalledTimes(1);
      const data = send.mock.calls[0][0].data as Record<string, unknown>;
      expect(data).toMatchObject({ mode: "image", model: "flux", width: 512, prompt: "prompt a" });
      expect(data.seed).not.toBe(5);
    });

    it("keeps Retake up front on a failed take", async () => {
      const user = userEvent.setup();
      seedGenerations(
        generation("failed-a", {
          status: "failed",
          assetIds: [],
          error: "provider error",
          request: { mode: "image", provider: "fake", model: "flux", seed: 5 }
        })
      );
      renderSurface();
      await user.click(screen.getByRole("button", { name: /^Retake prompt failed-a/ }));
      expect(send).toHaveBeenCalledTimes(1);
    });

    it("keeps Use, Edit, Download, and More up front without duplicating Download in More", async () => {
      const user = userEvent.setup();
      seedGenerations(generation("a"));
      renderSurface();
      expect(screen.queryByRole("button", { name: /Send .* to a timeline/ })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^Use prompt a/ })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^Edit prompt a/ })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^Download prompt a/ })).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "More actions for prompt a" }));
      expect(screen.queryByRole("menuitem", { name: "Download" })).not.toBeInTheDocument();
      expect(screen.queryByRole("menuitem", { name: "Send to timeline" })).not.toBeInTheDocument();
      expect(screen.getByRole("menuitem", { name: "Retake with the same settings" })).toBeInTheDocument();
      await user.keyboard("{Escape}");

      await user.click(screen.getByRole("button", { name: /^Use prompt a/ }));
      expect(draft().prompt).toBe("prompt a");
      expect(draft().mode).toBe("image");
    });

    it("merges Library assets into All takes and shows Use, Edit, and Download on hover/tap in Home", async () => {
      const user = userEvent.setup();
      useWorkspaceTabsStore.setState({
        activeProjectId: "proj-a",
        personalProjectId: "personal:u1"
      });
      assetListData = {
        assets: [
          {
            id: "upload-1",
            name: "studio-shot.png",
            content_type: "image/png",
            project_id: "proj-a",
            created_at: "2026-06-02T00:00:00Z",
            metadata: {}
          }
        ]
      };
      renderSurface({ home: true });

      expect(screen.getByRole("button", { name: /^Use studio-shot\.png/ })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^Edit studio-shot\.png/ })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^Download studio-shot\.png/ })).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: /^Use studio-shot\.png/ }));
      expect(draft().references).toContainEqual(
        expect.objectContaining({ assetId: "upload-1" })
      );
    });

    it("opens a generated video's Edit in a timeline and keeps Open as workflow under More", async () => {
      const user = userEvent.setup();
      mockEditVideoAsset.mockClear();
      const video = { id: "asset-v", name: "v.mp4", content_type: "video/mp4" };
      const get = jest.fn(async () => video);
      useAssetStore.setState({ get: get as never });
      seedGenerations(
        generation("v", {
          kind: "video",
          preset_ids: ["camera.arc"],
          request: { mode: "video", provider: "fake", model: "wan" }
        })
      );
      renderSurface();
      expect(screen.queryByRole("button", { name: /Open prompt v as a workflow/ })).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: /^Edit prompt v/ }));
      await waitFor(() => expect(mockEditVideoAsset).toHaveBeenCalledWith(video));

      await user.click(screen.getByRole("button", { name: "More actions for prompt v" }));
      expect(screen.getByRole("menuitem", { name: "Open as workflow" })).toBeInTheDocument();
      expect(screen.queryByRole("menuitem", { name: "Send to timeline" })).not.toBeInTheDocument();
    });

    it("opens a generated picture's Edit in the image editor", async () => {
      const user = userEvent.setup();
      useAssetStore.setState({
        get: jest.fn(async () => ({
          id: "asset-a",
          name: "a.png",
          content_type: "image/png",
          project_id: null
        })) as never
      });
      seedGenerations(generation("a"));
      renderSurface();

      await user.click(screen.getByRole("button", { name: /^Edit prompt a/ }));
      await waitFor(() =>
        expect(useWorkspaceTabsStore.getState().tabs).toContainEqual(
          expect.objectContaining({ type: "image", ref: "asset-a", mode: "edit" })
        )
      );
      expect(useWorkspaceTabsStore.getState().tabs.some((tab) => tab.type === "workflow")).toBe(false);
    });

    it("animates a picture from its More menu", async () => {
      const user = userEvent.setup();
      seedGenerations(generation("a"));
      renderSurface();
      await user.click(screen.getByRole("button", { name: "More actions for prompt a" }));
      await user.click(screen.getByRole("menuitem", { name: "Animate this picture" }));
      const state = draft();
      expect(state.mode).toBe("image_to_video");
      expect(state.references).toEqual([
        { assetId: "asset-a", contentType: "image/png", name: "prompt a" }
      ]);
      expect(screen.getByText("Start frame")).toBeInTheDocument();
    });

    it("plays an audio take in place rather than opening it", () => {
      seedGenerations(
        generation("s", { kind: "audio", request: { mode: "audio", provider: "fake", model: "tts" } })
      );
      renderSurface();
      expect(screen.queryByRole("button", { name: "Open prompt s" })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^Download prompt s/ })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "More actions for prompt s" })).toBeInTheDocument();
    });
  });
  describe("session tab", () => {
    const record = (id: string, overrides: Record<string, unknown> = {}) => ({
      generation_id: id,
      thread_id: "s1",
      request_id: null,
      status: "completed",
      model: "flux",
      capability: "text_to_image",
      prompt: `prompt ${id}`,
      asset_ids: [`asset-${id}`],
      started_at: new Date(50).toISOString(),
      generation_error: null,
      provider_error: null,
      submission_error: null,
      output_error: null,
      ...overrides
    });

    it("tags every take with its thread and project, and names the tab after the prompt", async () => {
      const user = userEvent.setup();
      setDraft({ batch: 2 }, "s1");
      renderSurface({ sessionId: "s1", projectId: "p1" });
      await user.type(screen.getByRole("textbox"), "a lighthouse");
      await user.click(screen.getByRole("button", { name: "Generate" }));
      expect(send).toHaveBeenCalledTimes(2);
      for (const [message] of send.mock.calls) {
        expect(message.data).toMatchObject({ thread_id: "s1", project_id: "p1" });
      }
      expect(mockNameSession).toHaveBeenCalledWith("s1", "a lighthouse");
      // The view without a session kept its own empty draft.
      expect(draft()).toBe(EMPTY_CREATE_DRAFT);
    });

    it("lists only its own takes, from the tracker and the server, until All takes is chosen", async () => {
      const user = userEvent.setup();
      seedGenerations(
        generation("mine", { threadId: "s1", startedAt: 100 }),
        generation("other", { threadId: "s2", startedAt: 200 }),
        // Recorded by the server too: listed once, as the tracked take.
        generation("tracked", { threadId: "s1", startedAt: 300 })
      );
      sessionRecords = [record("reloaded"), record("dupe", { request_id: "tracked" })];
      renderSurface({ sessionId: "s1" });
      const list = () => within(screen.getByRole("list", { name: "Generations" })).getAllByRole("listitem");
      expect(list().map((item) => item.textContent)).toEqual([
        expect.stringContaining("prompt tracked"),
        expect.stringContaining("prompt mine"),
        expect.stringContaining("prompt reloaded")
      ]);
      await user.click(screen.getByRole("button", { name: "All takes" }));
      expect(draft("s1").scope).toBe("all");
      expect(list().map((item) => item.textContent)).toEqual([
        expect.stringContaining("prompt tracked"),
        expect.stringContaining("prompt other"),
        expect.stringContaining("prompt mine")
      ]);
    });

    // UX review, Home F1: a finished take retires Home's first-run starters.
    it("records a first result once its own take has finished", () => {
      mockRecordFirstResult.mockClear();
      sessionRecords = [record("done")];
      renderSurface({ sessionId: "s1" });
      expect(mockRecordFirstResult).toHaveBeenCalledWith("create");
    });

    it("records no first result before a take has finished", () => {
      mockRecordFirstResult.mockClear();
      sessionRecords = [record("running", { status: "running", asset_ids: [] })];
      renderSurface({ sessionId: "s1" });
      expect(mockRecordFirstResult).not.toHaveBeenCalled();
    });

    // UX review, Home F7: a carried-in prompt is already written.
    it("points an empty tab with a written prompt at Generate", () => {
      setDraft({ prompt: "a red bicycle" }, "s1");
      renderSurface({ sessionId: "s1" });
      expect(screen.getByText(/Press Generate to make your first take/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Write a prompt" })).not.toBeInTheDocument();
    });

    it("has no scope choice in the Create view without a session", () => {
      renderSurface();
      expect(screen.queryByRole("group", { name: "Which takes to show" })).not.toBeInTheDocument();
    });
  });

  describe("home feed", () => {
    it("queries and displays assets and tracked generations scoped to the active project", () => {
      useWorkspaceTabsStore.setState({
        activeProjectId: "proj-a",
        personalProjectId: "personal:u1"
      });
      seedGenerations(
        generation("gen-a", {
          startedAt: 300,
          request: { mode: "image", provider: "fake", model: "flux", project_id: "proj-a" }
        }),
        generation("gen-b", {
          startedAt: 400,
          request: { mode: "image", provider: "fake", model: "flux", project_id: "proj-b" }
        })
      );
      assetListData = {
        assets: [
          {
            id: "asset-a",
            name: "project-a-photo.png",
            content_type: "image/png",
            project_id: "proj-a",
            created_at: new Date(200).toISOString(),
            metadata: null
          },
          {
            id: "asset-b",
            name: "project-b-photo.png",
            content_type: "image/png",
            project_id: "proj-b",
            created_at: new Date(250).toISOString(),
            metadata: null
          }
        ]
      };

      renderSurface({ home: true });

      const queriedTypes = mockAssetListCalls.slice(-3).map((call) => ({
        content_type: call.input.content_type,
        project_id: call.input.project_id,
        enabled: call.options?.enabled
      }));
      expect(queriedTypes).toEqual([
        { content_type: "image", project_id: "proj-a", enabled: true },
        { content_type: "video", project_id: "proj-a", enabled: true },
        { content_type: "audio", project_id: "proj-a", enabled: true }
      ]);

      const items = within(screen.getByRole("list", { name: "Generations" })).getAllByRole("listitem");
      expect(items.map((item) => item.textContent)).toEqual([
        expect.stringContaining("prompt gen-a"),
        expect.stringContaining("project-a-photo.png")
      ]);
    });

    it("switches cleanly between named projects and Personal and resets kind filter", async () => {
      const user = userEvent.setup();
      useWorkspaceTabsStore.setState({
        activeProjectId: "proj-a",
        personalProjectId: "personal:u1"
      });
      assetListData = {
        assets: [
          {
            id: "a-img",
            name: "alpha-still.png",
            content_type: "image/png",
            project_id: "proj-a",
            created_at: new Date(200).toISOString(),
            metadata: null
          },
          {
            id: "a-vid",
            name: "alpha-clip.mp4",
            content_type: "video/mp4",
            project_id: "proj-a",
            created_at: new Date(210).toISOString(),
            metadata: null
          },
          {
            id: "p-img",
            name: "personal-still.png",
            content_type: "image/png",
            project_id: "personal:u1",
            created_at: new Date(220).toISOString(),
            metadata: null
          }
        ]
      };

      renderSurface({ home: true });
      await user.click(screen.getByRole("button", { name: "Videos" }));
      expect(
        within(screen.getByRole("list", { name: "Generations" }))
          .getAllByRole("listitem")
          .map((item) => item.textContent)
      ).toEqual([expect.stringContaining("alpha-clip.mp4")]);

      act(() => {
        useWorkspaceTabsStore.getState().setActiveProjectId("personal:u1");
      });

      // Filter resets to All so Personal's image is immediately shown.
      const items = within(screen.getByRole("list", { name: "Generations" })).getAllByRole("listitem");
      expect(items.map((item) => item.textContent)).toEqual([
        expect.stringContaining("personal-still.png")
      ]);
    });

    it("falls back to personal:<userId> before personalProjectId is resolved", () => {
      useAuth.setState({ user: { id: "u42" } as never });
      renderSurface({ home: true });
      const latestCalls = mockAssetListCalls.slice(-3);
      expect(latestCalls.every((call) => call.input.project_id === "personal:u42")).toBe(true);
    });

    it("tags Home submissions with the active project id", async () => {
      const user = userEvent.setup();
      useWorkspaceTabsStore.setState({
        activeProjectId: "proj-home",
        personalProjectId: "personal:u1"
      });
      renderSurface({ home: true });
      await user.type(screen.getByRole("textbox"), "harbor dawn");
      await user.click(screen.getByRole("button", { name: "Generate" }));

      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][0].data).toMatchObject({
        prompt: "harbor dawn",
        project_id: "proj-home"
      });
    });

    it("starts compact while idle on Home, expands on focus, and keeps variable trays above mode controls", async () => {
      const user = userEvent.setup();
      const { container } = renderSurface({ home: true });

      const floating = container.querySelector(".create-floating-prompt") as HTMLElement;
      expect(floating).not.toBeNull();
      expect(container.querySelector(".create-floating-fade")).not.toBeNull();
      const createSurfaceCss = fs.readFileSync(
        path.resolve(__dirname, "../CreateSurface.css"),
        "utf8"
      );
      expect(createSurfaceCss).toMatch(
        /\.create-floating-prompt\s*\{[^}]*bottom:\s*var\(--nt-space-xl\);/
      );
      expect(container.querySelector(".create-variable-tray")).toBeNull();
      // Idle Home bar starts compact without mounting the secondary mode/settings rows.
      expect(container.querySelector(".create-prompt-bar")).toHaveAttribute("data-compact", "true");
      expect(container.querySelector(".create-mode-row")).toBeNull();

      // Focusing the prompt expands the floating composer cleanly without losing focus.
      const textbox = screen.getByRole("textbox");
      await user.click(textbox);
      expect(textbox).toHaveFocus();
      expect(container.querySelector(".create-prompt-bar")).not.toHaveAttribute("data-compact");

      // Attaching a picture infers Image Edit and mounts the references tray above mode controls.
      act(() => {
        useCreateViewStore.getState().addReferences(GLOBAL_CREATE_SESSION, [
          { assetId: "pic-home", contentType: "image/png", name: "pic-home.png" }
        ]);
      });
      await waitFor(() => expect(draft().mode).toBe("image_edit"));

      const tray = container.querySelector(".create-variable-tray");
      const modeRow = container.querySelector(".create-mode-row");
      const settingsRow = container.querySelector(".create-settings-row");
      expect(tray).not.toBeNull();
      expect(modeRow).not.toBeNull();
      expect(settingsRow).not.toBeNull();

      // In floating mode, the variable tray precedes the mode row so expanding
      // upward keeps the mode buttons, prompt, and settings row stationary.
      expect(
        tray!.compareDocumentPosition(modeRow!) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();

      // Mode row and settings row stay single-line on desktop.
      const promptModeCss = fs.readFileSync(
        path.resolve(__dirname, "../../chat/composer/PromptModeSwitch.css"),
        "utf8"
      );
      expect(promptModeCss).toMatch(/\.create-mode-row\s*\{[^}]*flex-wrap:\s*nowrap;/);
      expect(modeRow).not.toHaveAttribute("data-compact", "true");
      expect(settingsRow).not.toHaveClass("nt-flex-wrap");

      // Primary Generate CTA stays prominent (contained primary button).
      const generateBtn = screen.getByRole("button", { name: "Generate" });
      expect(generateBtn).toHaveClass("nt-editor-button--contained");
      expect(generateBtn).toHaveClass("nt-editor-button--color-primary");
    });

    it("keeps mode controls at the top in a non-floating Create tab", async () => {
      const { container } = renderSurface();
      act(() => {
        useCreateViewStore.getState().addReferences(GLOBAL_CREATE_SESSION, [
          { assetId: "pic-tab", contentType: "image/png", name: "pic-tab.png" }
        ]);
      });
      await waitFor(() => expect(draft().mode).toBe("image_edit"));

      const tray = container.querySelector(".create-variable-tray");
      const modeRow = container.querySelector(".create-mode-row");
      expect(tray).not.toBeNull();
      expect(modeRow).not.toBeNull();
      expect(
        modeRow!.compareDocumentPosition(tray!) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    });

    it("uses the hover waveform player on Home audio tiles with labels visible at rest", () => {
      useWorkspaceTabsStore.setState({
        activeProjectId: "proj-a",
        personalProjectId: "personal:u1"
      });
      assetListData = {
        assets: [
          {
            id: "audio-1",
            name: "podcast.wav",
            content_type: "audio/wav",
            project_id: "proj-a",
            get_url: "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=",
            thumb_url: "data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=",
            created_at: new Date(200).toISOString(),
            metadata: null
          },
          {
            id: "img-1",
            name: "still.png",
            content_type: "image/png",
            project_id: "proj-a",
            get_url: "data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=",
            thumb_url: "data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=",
            created_at: new Date(100).toISOString(),
            metadata: null
          }
        ]
      };

      const { container } = renderSurface({ home: true });
      const items = container.querySelectorAll("[data-testid='create-grid-item']");
      expect(items).toHaveLength(2);
      const audioItem = items[0];
      const imageItem = items[1];

      const audio = audioItem.querySelector("audio");
      expect(audio).not.toBeNull();
      expect(audio!.hasAttribute("controls")).toBe(false);
      expect(screen.getByRole("button", { name: "Play podcast.wav" })).toBeInTheDocument();

      const createGridItemCss = fs.readFileSync(
        path.resolve(__dirname, "../CreateGridItem.css"),
        "utf8"
      );
      const mediaThumbCss = fs.readFileSync(
        path.resolve(__dirname, "../../ui_primitives/MediaThumbnail.css"),
        "utf8"
      );
      expect(mediaThumbCss).toMatch(
        /\.nt-media-thumbnail\s+\.media-thumbnail-label\s*\{[^}]*bottom:\s*0;/
      );
      expect(createGridItemCss).toMatch(
        /\.nt-web-create-grid-item--compact\s+\.media-thumbnail-label\s*\{[^}]*opacity:\s*1;/
      );
      expect(createGridItemCss).toMatch(
        /\.nt-web-create-grid-item--reveal-label\s+\.media-thumbnail-label\s*\{[^}]*opacity:\s*0;/
      );

      const audioLabel = audioItem.querySelector(".media-thumbnail-label");
      expect(audioLabel).not.toBeNull();
      expect(audioItem).toHaveClass("nt-web-create-grid-item--compact");
      expect(audioItem).not.toHaveClass("nt-web-create-grid-item--reveal-label");

      const imageLabel = imageItem.querySelector(".media-thumbnail-label");
      expect(imageLabel).not.toBeNull();
      expect(imageItem).toHaveClass("nt-web-create-grid-item--compact");
      expect(imageItem).toHaveClass("nt-web-create-grid-item--reveal-label");
    });

    it("renders the deterministic waveform fallback and visible filename pill on Home audio tiles without a stored thumbnail", () => {
      useWorkspaceTabsStore.setState({
        activeProjectId: "proj-a",
        personalProjectId: "personal:u1"
      });
      assetListData = {
        assets: [
          {
            id: "audio-no-thumb",
            name: "podcast_episode_12.mp3",
            content_type: "audio/mpeg",
            project_id: "proj-a",
            get_url: "data:audio/mpeg;base64,SUQz",
            thumb_url: null,
            created_at: new Date(200).toISOString(),
            metadata: null
          }
        ]
      };

      const { container } = renderSurface({ home: true });
      const audioItem = container.querySelector("[data-testid='create-grid-item']") as HTMLElement;
      expect(audioItem).not.toBeNull();
      expect(within(audioItem).getByTestId("audio-waveform-fallback")).toBeInTheDocument();
      expect(within(audioItem).getByTestId("audio-waveform-baseline")).toBeInTheDocument();
      expect(within(audioItem).getByTestId("audio-waveform-badge")).toBeInTheDocument();
      expect(within(audioItem).getByText("podcast_episode_12.mp3")).toBeInTheDocument();
      const label = audioItem.querySelector(".media-thumbnail-label") as HTMLElement;
      expect(label).not.toBeNull();
      expect(audioItem).toHaveClass("nt-web-create-grid-item--compact");
      expect(audioItem).not.toHaveClass("nt-web-create-grid-item--reveal-label");
    });

    it("enables lazy hover video preview on Home video tiles", () => {
      const playSpy = jest
        .spyOn(HTMLMediaElement.prototype, "play")
        .mockResolvedValue(undefined);
      try {
        useWorkspaceTabsStore.setState({
          activeProjectId: "proj-a",
          personalProjectId: "personal:u1"
        });
        assetListData = {
          assets: [
            {
              id: "vid-1",
              name: "clip.mp4",
              content_type: "video/mp4",
              project_id: "proj-a",
              get_url: "https://example.test/clip.mp4",
              proxy_status: "ready",
              proxy_url: "https://example.test/clip_proxy.mp4",
              thumb_url: "data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=",
              created_at: new Date(200).toISOString(),
              metadata: null
            }
          ]
        };

        const { container } = renderSurface({ home: true });
        expect(container.querySelector("video")).toBeNull();

        const tile = container.querySelector("[data-testid='create-grid-item'] [role='button']")!;
        const thumb = tile.firstElementChild as HTMLElement;
        fireEvent.mouseEnter(thumb);
        const video = container.querySelector("video");
        expect(video).not.toBeNull();
        expect(video!.getAttribute("src")).toBe("https://example.test/clip_proxy.mp4");

        fireEvent.mouseLeave(thumb);
        expect(container.querySelector("video")).toBeNull();
      } finally {
        playSpy.mockRestore();
      }
    });

    it("shows headerAction until OnboardingStore.firstResult is true and hides it afterward", () => {
      useWorkspaceTabsStore.setState({
        activeProjectId: "proj-a",
        personalProjectId: "personal:u1"
      });
      useOnboardingStore.setState({ firstResult: false });
      const { container, unmount } = renderSurface({
        home: true,
        headerAction: <button type="button">Set up</button>
      });
      const emptyHeader = container.querySelector(".create-home-header");
      expect(emptyHeader).not.toBeNull();
      expect(within(emptyHeader as HTMLElement).getByRole("button", { name: "Set up" })).toBeInTheDocument();
      expect(within(emptyHeader as HTMLElement).queryByRole("group")).not.toBeInTheDocument();
      unmount();

      assetListData = {
        assets: [
          {
            id: "asset-a",
            name: "still.png",
            content_type: "image/png",
            project_id: "proj-a",
            created_at: new Date(200).toISOString(),
            metadata: null
          }
        ]
      };
      const populatedBeforeFirstResult = renderSurface({
        home: true,
        headerAction: <button type="button">Set up</button>
      });
      const header = populatedBeforeFirstResult.container.querySelector(".create-home-header");
      expect(header).not.toBeNull();
      expect(within(header as HTMLElement).getByRole("button", { name: "Set up" })).toBeInTheDocument();
      expect(within(header as HTMLElement).getByRole("button", { name: "Images" })).toBeInTheDocument();
      populatedBeforeFirstResult.unmount();

      // Once OnboardingStore.firstResult is true, Set up is hidden cleanly.
      useOnboardingStore.setState({ firstResult: true });
      const afterFirstResult = renderSurface({
        home: true,
        headerAction: <button type="button">Set up</button>
      });
      const afterHeader = afterFirstResult.container.querySelector(".create-home-header");
      expect(afterHeader).not.toBeNull();
      expect(within(afterHeader as HTMLElement).queryByRole("button", { name: "Set up" })).not.toBeInTheDocument();
      expect(within(afterHeader as HTMLElement).getByRole("button", { name: "Images" })).toBeInTheDocument();
    });

    it("offers a quiet ready-made example link beneath HomeStarters that opens Examples", async () => {
      const user = userEvent.setup();
      useWorkspaceTabsStore.setState({
        tabs: [],
        activeTabId: null,
        activeProjectId: "proj-a",
        personalProjectId: "personal:u1"
      });
      renderSurface({ home: true });

      await user.click(
        screen.getByRole("button", { name: /Or open a ready-made example/ })
      );

      const state = useWorkspaceTabsStore.getState();
      expect(state.activeTabId).toBe("page:examples");
      expect(state.tabs).toContainEqual(
        expect.objectContaining({
          type: "page",
          ref: "examples",
          title: "Examples"
        })
      );
    });

    it("omits the redundant project scope eyebrow and opens the Documents tab from the mobile View all documents link", async () => {
      const user = userEvent.setup();
      useWorkspaceTabsStore.setState({
        tabs: [],
        activeTabId: null,
        activeProjectId: "proj-a",
        personalProjectId: "personal:u1"
      });
      const { container } = renderSurface({ home: true, projectName: "Launch Video" });

      expect(screen.queryByText("Launch Video · Home")).not.toBeInTheDocument();
      const documentsLinkWrapper = container.querySelector(".create-home-documents-link");
      expect(documentsLinkWrapper).not.toBeNull();
      await user.click(
        screen.getByRole("button", { name: /View all documents/ })
      );

      const state = useWorkspaceTabsStore.getState();
      expect(state.activeTabId).toBe("page:documents");
      expect(state.tabs).toContainEqual(
        expect.objectContaining({
          type: "page",
          ref: "documents",
          title: "Documents"
        })
      );
    });

    it("warns with a Browser extension settings link when an extension-backed model is selected while disconnected", async () => {
      const user = userEvent.setup();
      useSettingsPageStore.setState({
        section: "general",
        anchor: null,
        anchorRequestId: 0
      });
      mockUseExtensionStatus.mockReturnValue({
        status: { connected: false, hostInstalled: false, distPath: "", distExists: false },
        isLoading: false
      });
      useMediaGenerationStore.setState({
        image: {
          ...useMediaGenerationStore.getState().image,
          model: {
            type: "image_model",
            id: "gemini-web-image",
            provider: "gemini_web",
            name: "Gemini Web",
            path: ""
          }
        }
      });

      renderSurface({ home: true });

      expect(screen.getByText("Extension not connected")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Browser extension" }));
      expect(useSettingsPageStore.getState()).toMatchObject({
        section: "integrations",
        anchor: "browser-extension"
      });
    });

    it("exposes a Browser extension link on failed compact Home tiles when the extension is disconnected", async () => {
      const user = userEvent.setup();
      useSettingsPageStore.setState({
        section: "general",
        anchor: null,
        anchorRequestId: 0
      });
      mockUseExtensionStatus.mockReturnValue({
        status: { connected: true, hostInstalled: true, distPath: "", distExists: true },
        isLoading: false
      });
      useWorkspaceTabsStore.setState({
        activeProjectId: "proj-a",
        personalProjectId: "personal:u1"
      });
      useGenerationActivityStore.setState({
        generations: {
          "gen-ext-fail": {
            id: "gen-ext-fail",
            channel: "rpc",
            status: "failed",
            kind: "image",
            prompt: "Cabin in snow",
            model: "chatgpt-image",
            source: null,
            threadId: null,
            request: { project_id: "proj-a", provider: "chatgpt", mode: "image" },
            startedAt: 500,
            endedAt: 600,
            assetIds: [],
            error: "The NodeTool browser extension is not connected."
          }
        }
      });

      renderSurface({ home: true });

      await user.click(screen.getByRole("button", { name: "Browser extension" }));
      expect(useSettingsPageStore.getState()).toMatchObject({
        section: "integrations",
        anchor: "browser-extension"
      });
    });

    it("shows a non-blocking update banner with an Update extension link when an extension-backed model is connected on an older build", async () => {
      const user = userEvent.setup();
      useSettingsPageStore.setState({
        section: "general",
        anchor: null,
        anchorRequestId: 0
      });
      mockUseExtensionStatus.mockReturnValue({
        status: {
          connected: true,
          hostInstalled: true,
          distPath: "",
          distExists: true,
          connectedVersion: "2.0.9",
          bundledVersion: "2.1.0",
          updateAvailable: true
        },
        isLoading: false
      });
      useMediaGenerationStore.setState({
        image: {
          ...useMediaGenerationStore.getState().image,
          model: {
            type: "image_model",
            id: "nano-banana-3",
            provider: "google_flow",
            name: "Nano Banana 3",
            path: ""
          }
        }
      });

      renderSurface({ home: true });

      expect(
        screen.getByText("Extension update available (v2.0.9 → v2.1.0)")
      ).toBeInTheDocument();
      // Notice is non-blocking: Generate remains enabled and submitting still works.
      const promptBox = screen.getByRole("textbox");
      await user.type(promptBox, "Desert skyline");
      await user.click(screen.getByRole("button", { name: /Generate/i }));
      await waitFor(() => {
        expect(globalWebSocketManager.send).toHaveBeenCalled();
      });

      await user.click(screen.getByRole("button", { name: "Update extension" }));
      expect(useSettingsPageStore.getState()).toMatchObject({
        section: "integrations",
        anchor: "browser-extension"
      });
    });

    it("shows the bundled version update banner for legacy pre-handshake extensions without connectedVersion", () => {
      mockUseExtensionStatus.mockReturnValue({
        status: {
          connected: true,
          hostInstalled: true,
          distPath: "",
          distExists: true,
          connectedVersion: null,
          bundledVersion: "2.1.0",
          updateAvailable: true
        },
        isLoading: false
      });
      useMediaGenerationStore.setState({
        image: {
          ...useMediaGenerationStore.getState().image,
          model: {
            type: "image_model",
            id: "nano-banana-3",
            provider: "google_flow",
            name: "Nano Banana 3",
            path: ""
          }
        }
      });

      renderSurface({ home: true });

      expect(
        screen.getByText("Extension update available (v2.1.0)")
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Update extension" })
      ).toBeInTheDocument();
    });

    it("shows a non-blocking warning banner for ahead and host_outdated extension mismatches", async () => {
      const user = userEvent.setup();
      useSettingsPageStore.setState({
        section: "general",
        anchor: null,
        anchorRequestId: 0
      });
      mockUseExtensionStatus.mockReturnValue({
        status: {
          connected: true,
          hostInstalled: true,
          distPath: "",
          distExists: true,
          connectedVersion: "2.3.0",
          bundledVersion: "2.2.0",
          updateAvailable: false,
          versionMismatch: "ahead"
        },
        isLoading: false
      });
      useMediaGenerationStore.setState({
        image: {
          ...useMediaGenerationStore.getState().image,
          model: {
            type: "image_model",
            id: "nano-banana-3",
            provider: "google_flow",
            name: "Nano Banana 3",
            path: ""
          }
        }
      });

      const { unmount } = renderSurface({ home: true });
      expect(
        screen.getByText(
          "Extension v2.3.0 is newer than this NodeTool build (v2.2.0)"
        )
      ).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Browser extension" }));
      expect(useSettingsPageStore.getState()).toMatchObject({
        section: "integrations",
        anchor: "browser-extension"
      });
      unmount();

      useSettingsPageStore.setState({
        section: "general",
        anchor: null,
        anchorRequestId: 0
      });
      mockUseExtensionStatus.mockReturnValue({
        status: {
          connected: true,
          hostInstalled: true,
          distPath: "",
          distExists: true,
          connectedVersion: null,
          bundledVersion: "2.2.0",
          updateAvailable: true,
          versionMismatch: "host_outdated"
        },
        isLoading: false
      });

      renderSurface({ home: true });
      expect(
        screen.getByText("Browser bridge needs reconnect after NodeTool update")
      ).toBeInTheDocument();
      await user.click(
        screen.getByRole("button", { name: "Reconnect extension" })
      );
      expect(useSettingsPageStore.getState()).toMatchObject({
        section: "integrations",
        anchor: "browser-extension"
      });
    });
  });

  describe("@ mention picker and multi-reference forwarding", () => {
    const martaEntityAsset = {
      id: "entity-marta",
      name: "Marta.png",
      content_type: "image/png",
      project_id: "proj-a",
      metadata: {
        nodetool_entity: {
          kind: "character",
          name: "Marta",
          descriptor: "red-haired detective in a wool coat"
        }
      }
    };

    const photoAsset = {
      id: "asset-photo-1",
      name: "harbor-still.png",
      content_type: "image/png",
      project_id: "proj-a"
    };

    const secondPhotoAsset = {
      id: "asset-photo-2",
      name: "neon-alley.png",
      content_type: "image/png",
      project_id: "proj-a"
    };

    it("opens the @ menu on Home from compact idle, lists references and assets, and picks a reference with Enter without submitting", async () => {
      const user = userEvent.setup();
      useWorkspaceTabsStore.setState({
        activeProjectId: "proj-a",
        personalProjectId: "personal:u1"
      });
      mentionEntityAssets = [martaEntityAsset];
      mockAssetSearch.mockResolvedValue({
        assets: [photoAsset],
        next_cursor: null
      });

      const { container } = renderSurface({ home: true });
      expect(container.querySelector(".create-prompt-bar")).toHaveAttribute(
        "data-compact",
        "true"
      );

      const textbox = screen.getByRole("textbox");
      await user.click(textbox);
      await user.type(textbox, "Portrait of @");

      expect(container.querySelector(".create-prompt-bar")).not.toHaveAttribute(
        "data-compact"
      );

      // Menu shows BOTH the Reference entity (Marta) and the Saved project asset.
      expect(await screen.findByText("Marta")).toBeInTheDocument();
      expect(await screen.findByText("harbor-still.png")).toBeInTheDocument();
      expect(document.querySelector(".asset-mention-menu")).not.toBeNull();

      // Clicking inside the menu keeps the floating composer expanded.
      fireEvent.blur(textbox, {
        relatedTarget: document.querySelector(".asset-mention-menu")
      });
      expect(container.querySelector(".create-prompt-bar")).not.toHaveAttribute(
        "data-compact"
      );

      // Enter selects Marta (entities come first) without submitting a generation.
      await user.keyboard("{Enter}");
      expect(send).not.toHaveBeenCalled();
      expect(textbox).toHaveValue("Portrait of Marta ");
      expect(draft().prompt).toBe("Portrait of Marta \n\nentity://entity-marta");
      expect(document.querySelector(".asset-mention-menu")).toBeNull();

      // MentionedEntities renders Marta's chip below the box, and Generate sends the entity:// token.
      expect(await screen.findByText("Marta")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Generate" }));
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][0].data).toMatchObject({
        mode: "image",
        prompt: "Portrait of Marta \n\nentity://entity-marta",
        project_id: "proj-a"
      });
    });

    it("attaches an @-picked image asset and forwards reference_images in image mode when the model supports image_to_image", async () => {
      const user = userEvent.setup();
      useWorkspaceTabsStore.setState({
        activeProjectId: "proj-a",
        personalProjectId: "personal:u1"
      });
      useMediaGenerationStore.setState({
        image: {
          ...useMediaGenerationStore.getState().image,
          model: {
            type: "image_model",
            id: "nano-banana-3",
            provider: "google_flow" as never,
            name: "Nano Banana 3",
            path: ""
          }
        }
      });
      mockProviderModelLookup.mockImplementation((kind, provider, id) => {
        if (kind === "image" && provider === "google_flow" && id === "nano-banana-3") {
          return {
            id: "nano-banana-3",
            provider: "google_flow",
            name: "Nano Banana 3",
            supported_tasks: ["text_to_image", "image_to_image"]
          };
        }
        return undefined;
      });
      mockAssetSearch.mockResolvedValue({
        assets: [photoAsset, secondPhotoAsset],
        next_cursor: null
      });

      renderSurface({ home: true });
      const textbox = screen.getByRole("textbox");
      await user.type(textbox, "Scene in rain @");

      const firstTile = await screen.findByRole("option", {
        name: /harbor-still\.png/
      });
      await user.click(firstTile);

      expect(draft().mode).toBe("image");
      expect(draft().references).toEqual([
        {
          assetId: "asset-photo-1",
          contentType: "image/png",
          name: "harbor-still.png"
        }
      ]);
      expect(screen.getByText("Reference")).toBeInTheDocument();
      expect(screen.queryByText("Not used in this mode")).not.toBeInTheDocument();

      // Pick a second reference image via keyboard navigation + Enter.
      await user.type(textbox, " @");
      await screen.findByText("neon-alley.png");
      await user.keyboard("{ArrowDown}{Enter}");
      expect(send).not.toHaveBeenCalled();

      expect(draft().references).toHaveLength(2);
      await user.click(screen.getByRole("button", { name: "Generate" }));
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][0].data).toMatchObject({
        mode: "image",
        provider: "google_flow",
        model: "nano-banana-3",
        prompt: "Scene in rain",
        reference_images: [
          { type: "image", asset_id: "asset-photo-1" },
          { type: "image", asset_id: "asset-photo-2" }
        ]
      });
    });

    it("auto-switches video/image_to_video to reference_to_video when a 2nd image is attached on a reference_to_video model", async () => {
      const user = userEvent.setup();
      useWorkspaceTabsStore.setState({
        activeProjectId: "proj-a",
        personalProjectId: "personal:u1"
      });
      useMediaGenerationStore.setState({
        video: {
          ...useMediaGenerationStore.getState().video,
          model: {
            type: "video_model",
            id: "veo-3.1-fast",
            provider: "google_flow",
            name: "Veo 3.1 Fast"
          }
        },
        imageToVideo: {
          ...useMediaGenerationStore.getState().imageToVideo,
          model: null
        },
        referenceToVideo: {
          ...useMediaGenerationStore.getState().referenceToVideo,
          model: null
        }
      });
      mockProviderModelLookup.mockImplementation((kind, provider, id) => {
        if (kind === "video" && provider === "google_flow" && id === "veo-3.1-fast") {
          return {
            id: "veo-3.1-fast",
            provider: "google_flow",
            name: "Veo 3.1 Fast",
            supported_tasks: ["text_to_video", "image_to_video", "reference_to_video"]
          };
        }
        return undefined;
      });
      mockAssetSearch.mockResolvedValue({
        assets: [photoAsset, secondPhotoAsset],
        next_cursor: null
      });
      setDraft({ mode: "video" });

      renderSurface({ home: true });
      const textbox = screen.getByRole("textbox");

      // 1st image switches video -> image_to_video and carries Veo into imageToVideo.
      await user.type(textbox, "Camera tracks across @");
      await user.click(
        await screen.findByRole("option", { name: /harbor-still\.png/ })
      );
      expect(draft().mode).toBe("image_to_video");
      expect(useMediaGenerationStore.getState().imageToVideo.model).toMatchObject({
        id: "veo-3.1-fast",
        provider: "google_flow"
      });

      // 2nd image switches image_to_video -> reference_to_video and carries Veo over.
      await user.type(textbox, " @");
      await user.click(
        await screen.findByRole("option", { name: /neon-alley\.png/ })
      );
      await waitFor(() => expect(draft().mode).toBe("reference_to_video"));
      expect(useMediaGenerationStore.getState().referenceToVideo.model).toMatchObject({
        id: "veo-3.1-fast",
        provider: "google_flow"
      });
      expect(screen.getAllByText("Reference")).toHaveLength(2);
      expect(screen.queryByText("Not used in this mode")).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Generate" }));
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][0].data).toMatchObject({
        mode: "video",
        capability: "reference_to_video",
        provider: "google_flow",
        model: "veo-3.1-fast",
        prompt: "Camera tracks across",
        reference_images: [
          { type: "image", asset_id: "asset-photo-1" },
          { type: "image", asset_id: "asset-photo-2" }
        ]
      });
    });
  });
});
