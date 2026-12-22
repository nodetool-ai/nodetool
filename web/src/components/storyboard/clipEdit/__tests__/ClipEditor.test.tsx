/**
 * The range editor: a comment or a drawing starts an edit over the current
 * shot's window, the range follows the keyboard, and the frame fix and the
 * range run are handed the right things.
 */

import React, { useEffect, useRef } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../../__mocks__/themeMock";

const mockVideoElement: { current: HTMLVideoElement | null } = {
  current: null
};

jest.mock("../../../ui_primitives/VideoPlayer", () => ({
  __esModule: true,
  VideoPlayer: ({
    elementRef
  }: {
    elementRef?: (element: HTMLVideoElement | null) => void;
  }) => {
    const ref = useRef<HTMLVideoElement>(null);
    useEffect(() => {
      const element = ref.current;
      if (!element) {
        return;
      }
      Object.defineProperty(element, "duration", {
        configurable: true,
        value: 10
      });
      Object.defineProperty(element, "readyState", {
        configurable: true,
        value: 1
      });
      element.pause = () => undefined;
      mockVideoElement.current = element;
      elementRef?.(element);
      return () => elementRef?.(null);
    }, [elementRef]);
    return <video ref={ref} />;
  }
}));
jest.mock("../../../ui_primitives/ResponsiveImage", () => ({
  __esModule: true,
  ResponsiveImage: ({ locator, alt }: { locator: string; alt: string }) => (
    <img data-locator={locator} alt={alt} />
  )
}));
jest.mock("../../../properties/ImageModelSelect", () => ({
  __esModule: true,
  default: () => <div />
}));
jest.mock("../../../properties/VideoModelSelect", () => ({
  __esModule: true,
  default: () => <div />
}));
jest.mock("../../../../hooks/useModelsByProvider", () => ({
  useVideoModelsByProvider: () => ({
    models: [
      {
        id: "text-only",
        provider: "fake",
        name: "Text only",
        supported_tasks: ["text_to_video"]
      },
      {
        id: "editor",
        provider: "fake",
        name: "Editor",
        supported_tasks: ["video_to_video", "video_to_video_reference"]
      }
    ]
  }),
  // Image providers declare `image_to_image`; none declares `image_edit`.
  useImageModelsByProvider: ({ task }: { task: string }) => ({
    models:
      task === "image_to_image"
        ? [{ id: "painter", provider: "fake", name: "Painter" }]
        : []
  })
}));
jest.mock("../../../../hooks/useResolvedMediaUri", () => ({
  useResolvedMediaUri: () => "blob:clip"
}));
jest.mock("../../lastFrame", () => ({
  captureFrameAt: jest.fn(
    async () => new File(["frame"], "frame.png", { type: "image/png" })
  )
}));
jest.mock("../clipEditView", () => ({
  ...jest.requireActual("../clipEditView"),
  markedFrameDataUrl: jest.fn(async () => "data:image/jpeg;base64,MARKED")
}));
const mockCreateAsset = jest.fn(async () => ({ id: "clean-frame" }));
jest.mock("../../../../stores/AssetStore", () => ({
  useAssetStore: { getState: () => ({ createAsset: mockCreateAsset }) }
}));
const mockWrite = jest.fn(async () => undefined);
const mockPropose = jest.fn(async () => undefined);
const mockRun = jest.fn(async () => undefined);
jest.mock("../../../../stores/storyboard/clipEditActions", () => ({
  ...jest.requireActual("../../../../stores/storyboard/clipEditActions"),
  writeClipEditInstruction: (...args: unknown[]) => mockWrite(...(args as [])),
  proposeClipEditFrame: (...args: unknown[]) => mockPropose(...(args as [])),
  runClipEdit: (...args: unknown[]) => mockRun(...(args as []))
}));
jest.mock("../../../../stores/GlobalChatStore", () => ({
  __esModule: true,
  default: { getState: () => ({ selectedModel: null }) }
}));
jest.mock("../../../../trpc/client", () => ({ trpc: {}, trpcClient: {} }));
jest.mock("../../../../lib/websocket/GlobalWebSocketManager", () => ({
  globalWebSocketManager: {
    ensureConnection: jest.fn(),
    send: jest.fn(),
    subscribe: jest.fn(() => () => {})
  }
}));

import type { Shot } from "@nodetool-ai/protocol";
import { ClipEditor } from "../ClipEditor";
import { useStoryboardStore } from "../../../../stores/storyboard/StoryboardStore";
import { useClipEditJobStore } from "../../../../stores/storyboard/ClipEditJobStore";

const BOARD = "board-clip-editor";

const video = {
  type: "video" as const,
  uri: "asset://clip",
  asset_id: "clip",
  duration: 10
};

const shots = (): Shot[] => [
  {
    type: "shot",
    id: "owner",
    index: 0,
    action: "a",
    duration_seconds: 4,
    status: "rendered",
    clip: video
  } as Shot,
  {
    type: "shot",
    id: "covered",
    index: 1,
    action: "b",
    duration_seconds: 6,
    status: "rendered",
    covered_by: { shot_id: "owner", start_seconds: 4, end_seconds: 10 }
  } as unknown as Shot
];

const edits = () =>
  useStoryboardStore.getState().boards[BOARD]?.shots[0]?.clip_edits ?? [];

const renderEditor = (atSeconds?: number) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <ClipEditor
        boardId={BOARD}
        ownerShotId="owner"
        atSeconds={atSeconds}
        onClose={() => undefined}
      />
    </ThemeProvider>
  );

describe("ClipEditor", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useStoryboardStore.setState({ boards: {} });
    useStoryboardStore.getState().ensureBoard(BOARD);
    useStoryboardStore.setState((state) => ({
      boards: {
        ...state.boards,
        [BOARD]: { ...state.boards[BOARD], shots: shots() }
      }
    }));
  });

  it("starts an edit from a comment, over the window at the paused time", async () => {
    renderEditor(6);
    await userEvent.type(
      screen.getByLabelText(/what should change/i),
      "remove this"
    );
    expect(edits()).toHaveLength(1);
    expect(edits()[0]).toMatchObject({
      comment: "remove this",
      start_seconds: 4,
      end_seconds: 10,
      frame_seconds: 6,
      status: "open",
      base_asset_id: "clip"
    });
  });

  it("moves the range from the keyboard", async () => {
    renderEditor(1);
    await userEvent.type(screen.getByLabelText(/what should change/i), "x");
    const end = screen.getByRole("slider", { name: /end of the range/i });
    expect(end).toHaveAttribute("aria-valuenow", "4");
    act(() => {
      fireEvent.keyDown(end, { key: "ArrowRight", shiftKey: true });
    });
    expect(edits()[0]?.end_seconds).toBeCloseTo(5);
    act(() => {
      fireEvent.keyDown(end, { key: "PageUp" });
    });
    expect(edits()[0]?.end_seconds).toBe(10);
  });

  it("writes the instruction from the marked frame and fixes the clean one", async () => {
    renderEditor(2);
    await userEvent.type(
      screen.getByLabelText(/what should change/i),
      "remove this"
    );
    await userEvent.click(
      screen.getByRole("button", { name: /fix this frame/i })
    );
    const id = edits()[0]?.id;
    expect(mockWrite).toHaveBeenCalledWith(
      { boardId: BOARD, shotId: "owner" },
      id,
      "data:image/jpeg;base64,MARKED"
    );
    expect(mockPropose).toHaveBeenCalledWith(
      { boardId: BOARD, shotId: "owner" },
      id,
      {
        cleanFrameAssetId: "clean-frame",
        model: { id: "painter", provider: "fake", name: "Painter" }
      }
    );
    expect(mockRun).not.toHaveBeenCalled();
  });

  it("runs the range only on a model that edits video", async () => {
    renderEditor(2);
    await userEvent.type(
      screen.getByLabelText(/what should change/i),
      "remove this"
    );
    await userEvent.click(
      screen.getByRole("button", { name: /edit this range/i })
    );
    expect(mockRun).toHaveBeenCalledWith(
      { boardId: BOARD, shotId: "owner" },
      edits()[0]?.id,
      expect.objectContaining({
        clipSeconds: 10,
        model: expect.objectContaining({ id: "editor" })
      })
    );
    // The clean frame is never uploaded for a run without a frame fix.
    expect(mockCreateAsset).not.toHaveBeenCalled();
  });

  it("shows a fixed frame in place and takes it only when approved", async () => {
    renderEditor(2);
    await userEvent.type(
      screen.getByLabelText(/what should change/i),
      "remove this"
    );
    const id = edits()[0]?.id as string;
    act(() => {
      useClipEditJobStore.setState({ proposals: { [id]: "fixed-frame" } });
    });
    const stage = screen.getByTestId("clip-stage");
    expect(
      stage.querySelector('img[data-locator="asset://fixed-frame"]')
    ).not.toBeNull();
    expect(edits()[0]?.frame_asset_id).toBeFalsy();
    expect(
      screen.getByRole("button", { name: /edit this range/i })
    ).toBeDisabled();

    await userEvent.click(
      screen.getByRole("button", { name: /use this frame/i })
    );
    expect(edits()[0]?.frame_asset_id).toBe("fixed-frame");
    expect(screen.getByRole("switch", { name: /fixed frame/i })).toBeChecked();
  });
});
