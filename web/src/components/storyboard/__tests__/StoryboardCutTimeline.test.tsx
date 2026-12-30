import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";

const mockCreate = jest.fn();
const mockUpdate = jest.fn();
const mockDelete = jest.fn();
const mockGetTimeline = jest.fn();
const mockGetStoryboard = jest.fn();

jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    timeline: {
      create: { mutate: (...args: unknown[]) => mockCreate(...args) },
      update: { mutate: (...args: unknown[]) => mockUpdate(...args) },
      delete: { mutate: (...args: unknown[]) => mockDelete(...args) },
      get: { query: (...args: unknown[]) => mockGetTimeline(...args) }
    },
    storyboards: {
      get: { query: (...args: unknown[]) => mockGetStoryboard(...args) }
    }
  }
}));

jest.mock("../../../editor_host/storyboardTimelineSync", () => ({
  invalidateTimelineGetQuery: jest.fn()
}));

import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";
import { StoryboardCrossEditorProvider } from "../../../editor_host/storyboard/storyboardCrossEditorContext";
import { StoryboardCutTimeline } from "../../../editor_host/storyboard/StoryboardCutTimeline";
import {
  buildInitialBoardTimeline,
  resetSyncedTimelineSignatures
} from "../../../editor_host/storyboard/useEnsureBoardTimeline";

const BOARD_ID = "board-cut-1";

function renderCut(onOpenTimelineTab?: () => void) {
  return render(
    <ThemeProvider theme={mockTheme}>
      <StoryboardCrossEditorProvider
        value={{
          renderCutTimelineEditor: ({ sequenceId, embedded }) => (
            <div
              data-testid="mock-timeline-editor"
              data-sequence-id={sequenceId}
              data-embedded={String(Boolean(embedded))}
            />
          )
        }}
      >
        <StoryboardCutTimeline
          boardId={BOARD_ID}
          onOpenTimelineTab={onOpenTimelineTab}
        />
      </StoryboardCrossEditorProvider>
    </ThemeProvider>
  );
}

beforeEach(() => {
  resetSyncedTimelineSignatures();
  useStoryboardStore.setState({ boards: {} });
  useStoryboardStore.getState().ensureBoard(BOARD_ID);
  mockCreate.mockReset();
  mockUpdate.mockReset();
  mockDelete.mockReset();
  mockGetTimeline.mockReset();
  mockGetStoryboard.mockReset();
  mockGetStoryboard.mockResolvedValue({ projectId: "proj-1" });
  mockCreate.mockResolvedValue({ id: "seq-new-1", projectId: "proj-1" });
  mockUpdate.mockResolvedValue({});
  mockDelete.mockResolvedValue({});
  mockGetTimeline.mockResolvedValue({
    id: "seq-existing",
    updatedAt: "2026-12-19T00:00:00Z",
    width: 1920,
    height: 1080,
    durationMs: 0,
    tracks: [],
    clips: [],
    markers: []
  });
});

describe("StoryboardCutTimeline", () => {
  it("creates and links a timeline on the fly from planned shots and mounts TimelineEditor embedded", async () => {
    const store = useStoryboardStore.getState();
    store.setTitle(BOARD_ID, "Midnight Laundry");
    store.setScreenplay(BOARD_ID, {
      type: "screenplay",
      id: "sp-1",
      title: "Midnight Laundry",
      shots: [
        {
          type: "shot",
          id: "shot-1",
          index: 0,
          slug: "Wave",
          action: "Ocean wave inside the drum",
          duration_seconds: 2,
          status: "planned"
        },
        {
          type: "shot",
          id: "shot-2",
          index: 1,
          slug: "Door",
          action: "Washer door swings open on its own",
          duration_seconds: 4,
          status: "planned"
        }
      ]
    });

    renderCut();

    const editor = await screen.findByTestId("mock-timeline-editor");
    expect(editor).toHaveAttribute("data-sequence-id", "seq-new-1");
    expect(editor).toHaveAttribute("data-embedded", "true");
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "seq-new-1",
        durationMs: 6000,
        document: expect.objectContaining({
          clips: expect.arrayContaining([
            expect.objectContaining({
              name: "Wave",
              durationMs: 2000,
              status: "draft",
              storyboardShotId: "shot-1"
            }),
            expect.objectContaining({
              name: "Door",
              durationMs: 4000,
              status: "draft",
              storyboardShotId: "shot-2"
            })
          ])
        })
      })
    );
    expect(useStoryboardStore.getState().getBoard(BOARD_ID)?.timelineId).toBe(
      "seq-new-1"
    );
  });

  it("populates draft clips from beats when the board has no shots yet", () => {
    const store = useStoryboardStore.getState();
    store.setBeats(BOARD_ID, [
      {
        id: "b1",
        label: "Hook",
        line: "Wave builds in the chrome washer.",
        duration_seconds: 2
      },
      {
        id: "b2",
        label: "Loop",
        line: "Whirlpool drains into the tile.",
        duration_seconds: 3
      }
    ]);
    const board = useStoryboardStore.getState().getBoard(BOARD_ID)!;
    const initial = buildInitialBoardTimeline(board);
    expect(initial.usedRenderedMedia).toBe(false);
    expect(initial.durationMs).toBe(5000);
    expect(initial.clips.map((c) => [c.name, c.durationMs, c.status])).toEqual([
      ["Hook", 2000, "draft"],
      ["Loop", 3000, "draft"]
    ]);
  });

  it("reuses an existing linked timeline without creating a new one", async () => {
    useStoryboardStore.getState().setTimelineLink(BOARD_ID, "seq-existing");
    const onOpenTab = jest.fn();
    renderCut(onOpenTab);

    const editor = await screen.findByTestId("mock-timeline-editor");
    expect(editor).toHaveAttribute("data-sequence-id", "seq-existing");
    expect(mockCreate).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Open in tab" }));
    expect(onOpenTab).toHaveBeenCalledTimes(1);
  });

  it("shows an error banner with retry if timeline creation fails", async () => {
    mockCreate.mockRejectedValueOnce(new Error("Server offline"));
    renderCut();

    expect(await screen.findByText("Server offline")).toBeInTheDocument();

    mockCreate.mockResolvedValueOnce({ id: "seq-retry", projectId: "proj-1" });
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() =>
      expect(screen.getByTestId("mock-timeline-editor")).toHaveAttribute(
        "data-sequence-id",
        "seq-retry"
      )
    );
  });

  it("live-syncs beat edits automatically into the linked timeline", async () => {
    const store = useStoryboardStore.getState();
    store.setTimelineLink(BOARD_ID, "seq-existing");
    store.setScreenplay(BOARD_ID, {
      type: "screenplay",
      id: "sp-live",
      title: "Midnight Laundry",
      shots: [
        {
          type: "shot",
          id: "shot-1",
          index: 0,
          slug: "Hook",
          action: "Wave inside drum",
          duration_seconds: 2,
          status: "planned"
        }
      ]
    });
    store.setBeats(BOARD_ID, [
      {
        id: "beat-1",
        label: "Hook",
        line: "Wave inside drum",
        duration_seconds: 2,
        shot_id: "shot-1"
      }
    ]);

    renderCut();
    await screen.findByTestId("mock-timeline-editor");

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1), {
      timeout: 2000
    });

    mockUpdate.mockClear();
    store.updateBeat(BOARD_ID, "beat-1", {
      line: "Door swings open on its own",
      duration_seconds: 5
    });

    await waitFor(
      () =>
        expect(mockUpdate).toHaveBeenCalledWith(
          expect.objectContaining({
            id: "seq-existing",
            durationMs: 5000,
            document: expect.objectContaining({
              clips: expect.arrayContaining([
                expect.objectContaining({
                  storyboardShotId: "shot-1",
                  durationMs: 5000,
                  prompt: "Door swings open on its own"
                })
              ])
            })
          })
        ),
      { timeout: 2000 }
    );
  });
});
