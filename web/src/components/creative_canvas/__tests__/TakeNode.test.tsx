/**
 * The take card: a note on the paused moment, the pick, and the new take with
 * the direction as the creator left it.
 */

import React, { useEffect, useRef } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import type { NodeProps } from "@xyflow/react";
import type { Shot } from "@nodetool-ai/protocol";
import mockTheme from "../../../__mocks__/themeMock";

const mockVideo: { current: HTMLVideoElement | null } = { current: null };
jest.mock("@xyflow/react", () => ({
  Handle: () => null,
  Position: { Top: "top" },
  useReactFlow: () => ({ fitView: jest.fn() })
}));
jest.mock("../../ui_primitives/VideoPlayer", () => ({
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
      Object.defineProperty(element, "duration", { value: 9 });
      Object.defineProperty(element, "readyState", { value: 1 });
      element.pause = () => undefined;
      mockVideo.current = element;
      elementRef?.(element);
      return () => elementRef?.(null);
    }, [elementRef]);
    return <video ref={ref} />;
  }
}));
jest.mock("../../../hooks/useResolvedMediaUri", () => ({
  useResolvedMediaUri: () => "blob:take"
}));
jest.mock("../../storyboard/lastFrame", () => ({
  captureFrameAt: jest.fn(async () => new File(["f"], "f.png"))
}));
jest.mock("../../storyboard/clipEdit/clipEditView", () => ({
  ...jest.requireActual("../../storyboard/clipEdit/clipEditView"),
  markedFrameDataUrl: jest.fn(async () => "data:image/jpeg;base64,MARKED")
}));
const mockPersist = jest.fn(async () => undefined);
jest.mock("../StoryboardStripNode", () => ({
  persistStoryboard: (...args: unknown[]) => mockPersist(...(args as []))
}));
jest.mock("../../../hooks/storyboard/useGenerateShot", () => ({
  useGenerateShot: () => ({ retryFailedRequest: jest.fn() })
}));
const mockSend = jest.fn(async (_origin: unknown) => undefined);
jest.mock("../../../hooks/storyboard/useRenderTake", () => ({
  useRenderTake: () => ({
    prompt: "A kitchen at dawn.",
    modelName: "Test Video",
    seconds: 9,
    cost: 1.5,
    blocker: null,
    send: mockSend
  })
}));
const mockPick = jest.fn(async () => undefined);
const mockWrite = jest.fn(async () => ({
  text: "The clock lies flat.",
  written: true
}));
jest.mock("../../../stores/storyboard/takeActions", () => ({
  ...jest.requireActual("../../../stores/storyboard/takeActions"),
  pickTake: (...args: unknown[]) => mockPick(...(args as [])),
  writeTakeDirection: (...args: unknown[]) => mockWrite(...(args as []))
}));
jest.mock("../../../trpc/client", () => ({ trpc: {}, trpcClient: {} }));

import {
  createCreativeCanvasStore,
  CreativeCanvasStoreContext,
  emptyDocument
} from "../CreativeCanvasStore";
import type { CanvasNode } from "../CanvasNodes";
import { TakeNode } from "../TakeNode";
import type { TakeItem } from "../types";
import { useStoryboardStore } from "../../../stores/storyboard/StoryboardStore";
import { useNotificationStore } from "../../../stores/NotificationStore";

const BOARD = "board-take-node";

const clip = (id: string) => ({
  type: "video" as const,
  uri: `asset://${id}`,
  asset_id: id,
});

const card = (patch: Partial<TakeItem> = {}): TakeItem => ({
  id: "card",
  type: "take",
  x: 0,
  y: 0,
  width: 480,
  height: 400,
  storyboardId: BOARD,
  shotId: "own",
  createdBy: "user",
  assetId: "t1",
  ...patch
});

const setup = (item: TakeItem) => {
  const store = createCreativeCanvasStore({
    ...emptyDocument("canvas"),
    items: [item]
  });
  render(
    <ThemeProvider theme={mockTheme}>
      <CreativeCanvasStoreContext.Provider value={store}>
        <TakeNode
          {...({ id: item.id, data: { item }, selected: false } as unknown as NodeProps<CanvasNode>)}
        />
      </CreativeCanvasStoreContext.Provider>
    </ThemeProvider>
  );
  return store;
};

const owner = (): Shot =>
  useStoryboardStore.getState().getBoard(BOARD)!.shots[0];

beforeEach(() => {
  jest.clearAllMocks();
  useNotificationStore.setState({ notifications: [] });
  useStoryboardStore.setState({ boards: {}, serverRevisions: {}, history: {} });
  const store = useStoryboardStore.getState();
  store.ensureBoard(BOARD);
  store.upsertShot(BOARD, {
    type: "shot",
    id: "own",
    index: 0,
    action: "a",
    status: "rendered",
    clip: clip("t1"),
    clip_versions: [clip("t1"), clip("t2")]
  });
});

it("writes a note on the moment that is showing", async () => {
  setup(card());
  act(() => {
    mockVideo.current!.currentTime = 2;
    mockVideo.current!.dispatchEvent(new Event("seeked"));
  });
  await userEvent.click(screen.getByRole("button", { name: /^Add note at/ }));
  await userEvent.keyboard("the clock must lie flat");

  expect(owner().take_notes).toEqual([
    expect.objectContaining({
      take_asset_id: "t1",
      seconds: 2,
      text: "the clock must lie flat"
    })
  ]);
});

it("puts another take into the film only when asked", async () => {
  setup(card({ assetId: "t2" }));
  expect(screen.getByText("Take 2")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Use this take" }));
  expect(mockPick).toHaveBeenCalledWith({ boardId: BOARD, shotId: "own" }, "t2");
});

it("renders the new take with the direction as the creator left it", async () => {
  const store = setup(card());
  await userEvent.click(screen.getByRole("button", { name: "New take" }));
  const field = await screen.findByLabelText("Direction for the new take");
  expect(field).toHaveValue("The clock lies flat.");
  expect(mockSend).not.toHaveBeenCalled();

  await userEvent.type(field, " Slower.");
  await userEvent.click(screen.getByRole("button", { name: /^Render take · \$1\.50/ }));

  await waitFor(() => expect(store.getState().items).toHaveLength(2));
  const origin = mockSend.mock.calls[0][0] as { id: string };
  expect(origin).toMatchObject({
    from_asset_id: "t1",
    direction: "The clock lies flat. Slower."
  });
  expect(store.getState().items[1]).toMatchObject({ takeId: origin.id });
});

it("turns a still's card into the clip, and starts the clip from that still", async () => {
  const store = setup(card({ assetId: undefined, stillAssetId: "still-2" }));
  expect(screen.getByText("New clip")).toBeInTheDocument();
  await userEvent.type(
    screen.getByLabelText("What happens in this clip"),
    "She turns."
  );
  expect(mockSend).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: /^Render clip/ }));

  await waitFor(() => expect(mockSend).toHaveBeenCalled());
  const origin = mockSend.mock.calls[0][0] as { id: string };
  expect(origin).toMatchObject({
    from_asset_id: "still-2",
    still_asset_id: "still-2",
    direction: "She turns."
  });
  expect(store.getState().items).toEqual([
    expect.objectContaining({ id: "card", takeId: origin.id })
  ]);
});

it("remembers which take leaves the film after pickTake succeeds", async () => {
  mockPick.mockImplementationOnce(async () => {
    useStoryboardStore.getState().acceptClipVersion(BOARD, "own", 1);
  });
  const store = setup(card({ assetId: "t2" }));
  act(() => store.getState().addItems([card({ id: "first" })]));
  await userEvent.click(screen.getByRole("button", { name: "Use this take" }));
  await waitFor(() => {
    expect(
      store.getState().items.find((item) => item.id === "first")
    ).toMatchObject({ wasInFilm: true });
  });
  expect(
    store.getState().items.find((item) => item.id === "card")
  ).not.toMatchObject({ wasInFilm: true });
});

it("does not mark the previous film take when pickTake fails (O-FE-29)", async () => {
  mockPick.mockRejectedValueOnce(new Error("Timeline sync failed"));
  const store = setup(card({ assetId: "t2" }));
  act(() => store.getState().addItems([card({ id: "first" })]));
  await userEvent.click(screen.getByRole("button", { name: "Use this take" }));

  await waitFor(() => {
    expect(useNotificationStore.getState().notifications).toHaveLength(1);
  });
  expect(
    store.getState().items.find((item) => item.id === "first")
  ).not.toMatchObject({ wasInFilm: true });
  expect(mockPersist).not.toHaveBeenCalled();
});

it("says why a card shows no video", () => {
  setup(card({ assetId: "gone" }));
  expect(
    screen.getByText("This take was deleted in the storyboard.")
  ).toBeInTheDocument();
});
