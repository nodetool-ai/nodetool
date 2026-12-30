import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { SourceViewerPanel } from "../../editor_host/timeline/components/SourceViewerPanel";

const mockSetSourceRange = jest.fn((range) => {
  mockSourceRange = range;
});
let mockSourceRange: { assetId: string; inMs: number; outMs: number } | null = null;
const mockUIStoreApi = { getState: () => ({ sourceRange: mockSourceRange, setSourceRange: mockSetSourceRange, selectClip: jest.fn() }) };
const mockPerformSourceEdit = jest.fn((_kind: unknown, _context: unknown) => "clip-1");
const mockAsset = {
  id: "beach",
  name: "Beach scene",
  content_type: "video/mp4",
  duration: null
};

let mockActiveView = "library";
jest.mock("@mui/material/styles", () => ({ useTheme: () => ({ vars: { palette: { text: { primary: "#fff" }, background: { default: "#000" } } }, shape: { borderRadius: 4 } }) }));
jest.mock("../../stores/PanelStore", () => ({ usePanelStore: (selector: (state: unknown) => unknown) => selector({ panel: { activeView: mockActiveView } }) }));
jest.mock("../../stores/AssetGridStore", () => ({
  useLibrarySelectedAsset: () => mockAsset
}));
jest.mock("../../editor_host/timeline/TimelineUIStore", () => ({
  useTimelineUIStore: (selector: (state: unknown) => unknown) => selector({ sourceRange: mockSourceRange, setSourceRange: mockSetSourceRange }),
  useTimelineUIStoreApi: () => mockUIStoreApi
}));
jest.mock("../../editor_host/timeline/TimelineStore", () => ({ useTimelineStoreApi: () => ({ getState: () => ({}) }) }));
jest.mock("../../editor_host/timeline/TimelinePlaybackStore", () => ({ useTimelinePlaybackStoreApi: () => ({ getState: () => ({ currentTimeMs: 0 }) }) }));
jest.mock("../../stores/SettingsStore", () => ({ useSettingsStore: (selector: (state: unknown) => unknown) => selector({ settings: { timelineKeyboardPreset: "premiere" } }) }));
jest.mock("@nodetool-ai/timeline-editor/components/dnd/assetToClipAdapter", () => ({ assetMediaType: () => "video" }));
jest.mock("@nodetool-ai/timeline-editor/components/sourceEdit", () => ({
  performSourceEdit: (kind: unknown, context: unknown) => mockPerformSourceEdit(kind, context),
  sourceRangeFor: (asset: { duration: number | null }, range: { inMs: number; outMs: number } | null) => ({ inMs: range?.inMs ?? 1000, outMs: range?.outMs ?? (asset.duration ?? 5) * 1000 })
}));
jest.mock("../ui_primitives", () => ({
  AudioPlayback: () => null,
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...props}>{children}</button>,
  Caption: ({ children }: React.PropsWithChildren) => <span>{children}</span>,
  FlexColumn: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  FlexRow: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  ResponsiveImage: () => null,
  ShortcutHint: () => null,
  Text: ({ children }: React.PropsWithChildren) => <span>{children}</span>,
  Tooltip: ({ children }: React.PropsWithChildren) => <>{children}</>,
  TruncatedText: ({ children }: React.PropsWithChildren) => <span>{children}</span>,
  VideoPlayer: ({ onDurationChange, onTimeUpdate }: { onDurationChange?: (duration: number) => void; onTimeUpdate?: (time: number) => void }) => <button aria-label="Video player" onClick={() => { onDurationChange?.(5); onTimeUpdate?.(2); }}>Video</button>,
  FONT_WEIGHT: { medium: 500 },
  SPACING: { md: 1, xs: 1, sm: 1 },
  getSpacingPx: () => "1px"
}));
jest.mock("../../editor_host/timeline/components/Inspector/InspectorPrimitives", () => ({
  InspectorPillInput: ({ ariaLabel, value, onCommit }: { ariaLabel: string; value: string; onCommit: (value: string) => void }) => <input aria-label={ariaLabel} defaultValue={value} onBlur={(event) => onCommit(event.currentTarget.value)} />,
  InspectorRow: ({ children }: React.PropsWithChildren) => <div>{children}</div>
}));
jest.mock("@nodetool-ai/timeline-editor/components/Inspector/InspectorPrimitives.helpers", () => ({ parseSeconds: (value: string) => Math.round(Number(value) * 1000) }));
jest.mock("@nodetool-ai/timeline-editor/components/timelineKeymap", () => ({ TIMELINE_KEYMAPS: { premiere: { sourceAppend: ["A"], sourceInsert: ["I"], sourceOverwrite: ["O"] } }, bindingKeys: () => "A" }));

describe("SourceViewerPanel", () => {
  beforeEach(() => {
    mockActiveView = "library";
    mockSourceRange = null;
    mockSetSourceRange.mockClear();
    mockPerformSourceEdit.mockClear();
  });

  it("displays the Library selection for both library and legacy assets views", () => {
    const view = render(<SourceViewerPanel />);
    expect(screen.getByText("Beach scene")).toBeInTheDocument();

    mockActiveView = "assets";
    view.rerender(<SourceViewerPanel />);
    expect(screen.getByText("Beach scene")).toBeInTheDocument();
  });

  it("passes entered seconds to Append as milliseconds", () => {
    mockSourceRange = { assetId: "beach", inMs: 1000, outMs: 5000 };
    const view = render(<SourceViewerPanel />);
    fireEvent.change(screen.getByLabelText("Source in point"), { target: { value: "1" } });
    fireEvent.blur(screen.getByLabelText("Source in point"));
    view.rerender(<SourceViewerPanel />);
    fireEvent.change(screen.getByLabelText("Source in point"), { target: { value: "1" } });
    fireEvent.blur(screen.getByLabelText("Source in point"));
    view.rerender(<SourceViewerPanel />);
    fireEvent.change(screen.getByLabelText("Source out point"), { target: { value: "2" } });
    fireEvent.blur(screen.getByLabelText("Source out point"));
    view.rerender(<SourceViewerPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Append" }));
    expect(mockPerformSourceEdit).toHaveBeenCalledWith("append", expect.objectContaining({ ui: expect.objectContaining({ sourceRange: { assetId: "beach", inMs: 1000, outMs: 2000 } }) }));
  });
});


it("marks the source playhead with I/O without forwarding to the timeline", () => {
  mockSourceRange = null;
  render(<SourceViewerPanel />);
  fireEvent.click(screen.getByRole("button", { name: "Video player" }));
  mockSetSourceRange.mockClear();
  const forwarded = jest.fn();
  window.addEventListener("keydown", forwarded);
  try {
    fireEvent.keyDown(screen.getByTestId("source-viewer"), { key: "i" });
    expect(mockSetSourceRange).toHaveBeenLastCalledWith({ assetId: "beach", inMs: 2000, outMs: 5000 });
    fireEvent.keyDown(screen.getByTestId("source-viewer"), { key: "o" });
    expect(mockSetSourceRange).toHaveBeenLastCalledWith({ assetId: "beach", inMs: 2000, outMs: 2000 });
    expect(forwarded).not.toHaveBeenCalled();
    mockSetSourceRange.mockClear();
    fireEvent.keyDown(screen.getByLabelText("Source in point"), { key: "i" });
    fireEvent.keyDown(screen.getByTestId("source-viewer"), { key: "i", ctrlKey: true });
    expect(mockSetSourceRange).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("keydown", forwarded);
  }
});


it("keeps marks on the same asset when the panel remounts", () => {
  mockSetSourceRange.mockClear();
  mockSourceRange = { assetId: "beach", inMs: 1000, outMs: 2000 };
  const view = render(<SourceViewerPanel />);
  view.unmount();
  render(<SourceViewerPanel />);
  expect(mockSetSourceRange).not.toHaveBeenCalledWith(null);
  expect(mockSourceRange).toEqual({ assetId: "beach", inMs: 1000, outMs: 2000 });
});

it("clears marks left on a different asset", () => {
  mockSetSourceRange.mockClear();
  mockSourceRange = { assetId: "other", inMs: 1000, outMs: 2000 };
  render(<SourceViewerPanel />);
  expect(mockSetSourceRange).toHaveBeenCalledWith(null);
});
