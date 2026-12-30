import { act, render } from "@testing-library/react";
import {
  createTimelineInstance,
  TimelineProvider
} from "../../../editor_host/timeline/TimelineInstance";
import TimelineAgentPanel from "../../../editor_host/timeline/components/TimelineAgentPanel";

const mockCaptureSelection = jest.fn<void, [() => unknown]>();
jest.mock("../../chat/assistant/AssistantChatPanel", () => ({
  __esModule: true,
  default: ({ getSelection }: { getSelection: () => unknown }) => {
    mockCaptureSelection(getSelection);
    return null;
  }
}));

it("reads the submitting timeline's latest selection after another view becomes active", () => {
  const first = createTimelineInstance();
  const second = createTimelineInstance();
  render(
    <TimelineProvider instance={first}>
      <TimelineAgentPanel />
    </TimelineProvider>
  );
  const getSelection = mockCaptureSelection.mock.calls[0][0];
  render(
    <TimelineProvider instance={second}>
      <div />
    </TimelineProvider>
  );
  act(() => {
    first.ui.getState().selectClip("original");
    second.ui.getState().selectClip("other");
  });
  expect(getSelection()).toEqual({ clip_ids: ["original"] });
});
