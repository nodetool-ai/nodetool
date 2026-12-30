/**
 * PRD § 8.7 criterion 6 and D14: the landing strip offers `Retry N failed`
 * while clips failed, the next steps once the cut is whole, and a typical
 * duration **only** where one was measured.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../../__mocks__/themeMock";
import { useTimelineStore } from "../../../../editor_host/timeline/TimelineStore";
import { useDirectGenPendingStore } from "../../../../editor_host/timeline/hooks/directGenPending";
import {
  LANDING_DISMISSED,
  VideoLandingStrip,
  remainingMs
} from "../VideoLandingStrip";

const start = jest.fn(async (clipId: string) => clipId);
jest.mock("../../../../editor_host/timeline/useTimelineDirectGenJob", () => ({
  useTimelineDirectGenJob: () => ({ start, cancel: jest.fn() })
}));

const clip = (over: Record<string, unknown>) => ({
  id: "c1",
  trackId: "t1",
  name: "Beat 1",
  startMs: 0,
  durationMs: 4000,
  mediaType: "video" as const,
  sourceType: "generated" as const,
  bindingKind: "text-to-video" as const,
  model: "nodetool/kling-turbo",
  status: "generated" as const,
  locked: false,
  versions: [],
  ...over
});

const renderStrip = (onExport = jest.fn()) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <VideoLandingStrip onExport={onExport} />
    </ThemeProvider>
  );

beforeEach(() => {
  start.mockClear();
  useTimelineStore.getState().reset();
  useDirectGenPendingStore.setState({ pending: {}, durationSamples: {} });
});

describe("VideoLandingStrip", () => {
  it("renders nothing on a sequence that never went through the flow", () => {
    const { container } = renderStrip();
    expect(container).toBeEmptyDOMElement();
  });

  it("offers Retry N failed while clips have failed", async () => {
    useTimelineStore.getState().setSetup({ stage: "done" });
    useTimelineStore
      .getState()
      .addClips([
        clip({ id: "c1", status: "failed" }),
        clip({ id: "c2", status: "failed" })
      ]);
    renderStrip();

    const button = screen.getByRole("button", { name: "Retry 2 failed clips" });
    await userEvent.click(button);
    expect(start.mock.calls.map(([id]) => id).sort()).toEqual(["c1", "c2"]);
  });

  it("shows how many clips are rendering", () => {
    useTimelineStore.getState().setSetup({ stage: "done" });
    useTimelineStore
      .getState()
      .addClips([clip({ id: "c1", status: "generating" })]);
    renderStrip();
    expect(screen.getByText(/Rendering 1 clip/)).toBeInTheDocument();
  });

  it("says nothing about duration when nothing was measured (D14)", () => {
    useTimelineStore.getState().setSetup({ stage: "done" });
    useTimelineStore
      .getState()
      .addClips([clip({ id: "c1", status: "generating" })]);
    renderStrip();
    expect(screen.queryByText(/typical duration/)).toBeNull();
  });

  it("names a measured duration as typical rather than as time left (F23)", () => {
    useTimelineStore.getState().setSetup({ stage: "done" });
    useTimelineStore
      .getState()
      .addClips([clip({ id: "c1", status: "generating" })]);
    useDirectGenPendingStore.setState({
      pending: {},
      durationSamples: { "text-to-video:nodetool/kling-turbo": [30_000] }
    });
    renderStrip();
    expect(screen.getByText(/typical duration 30s/)).toBeInTheDocument();
    expect(screen.queryByText(/left/)).toBeNull();
  });

  it("offers the next steps once the cut is whole", async () => {
    const onExport = jest.fn();
    useTimelineStore.getState().setSetup({ stage: "done" });
    useTimelineStore.getState().addClips([clip({ id: "c1" })]);
    renderStrip(onExport);

    await userEvent.click(screen.getByRole("button", { name: "Export" }));
    expect(onExport).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Add captions" }));
    expect(useTimelineStore.getState().scriptEnabled).toBe(true);
  });

  it("offers no Export on a timeline with no clips", () => {
    useTimelineStore.getState().setSetup({ stage: "done" });
    renderStrip();
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Add captions" })
    ).toBeInTheDocument();
  });

  it("stays dismissed once the creator closes it", async () => {
    useTimelineStore.getState().setSetup({ stage: "done" });
    useTimelineStore.getState().addClips([clip({ id: "c1" })]);
    const { container, unmount } = renderStrip();

    await userEvent.click(
      screen.getByRole("button", { name: "Hide next steps" })
    );
    expect(container).toBeEmptyDOMElement();
    expect(useTimelineStore.getState().setup?.[LANDING_DISMISSED]).toBe(true);

    unmount();
    expect(renderStrip().container).toBeEmptyDOMElement();
  });

  it("still offers Retry after the strip was dismissed", () => {
    useTimelineStore
      .getState()
      .setSetup({ stage: "done", [LANDING_DISMISSED]: true } as never);
    useTimelineStore
      .getState()
      .addClips([clip({ id: "c1", status: "failed" })]);
    renderStrip();

    expect(
      screen.getByRole("button", { name: "Retry 1 failed clip" })
    ).toBeInTheDocument();
    expect(screen.queryByText("Next:")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Hide next steps" })
    ).not.toBeInTheDocument();
  });

  it("holds the next steps back while anything is still rendering", () => {
    useTimelineStore.getState().setSetup({ stage: "done" });
    useTimelineStore
      .getState()
      .addClips([clip({ id: "c1", status: "generating" })]);
    renderStrip();
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
  });
});

describe("remainingMs (D14)", () => {
  it("is null when no bucket was measured", () => {
    expect(remainingMs(["video:m"], {})).toBeNull();
  });

  it("is the longest measured bucket still running", () => {
    expect(
      remainingMs(["a", "b"], { a: [10_000], b: [40_000, 20_000, 30_000] })
    ).toBe(30_000);
  });

  it("ignores a bucket nothing measured", () => {
    expect(remainingMs(["a", "b"], { a: [10_000] })).toBe(10_000);
  });
});
