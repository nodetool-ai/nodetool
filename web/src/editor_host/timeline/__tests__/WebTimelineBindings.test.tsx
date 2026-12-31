import { act, renderHook } from "@testing-library/react";
import { useLocation } from "react-router-dom";
import {
  useClipError,
  useTimelineBindings
} from "@nodetool-ai/timeline-editor/bindings";

import useErrorStore from "../../../stores/ErrorStore";
import useWorkflowRunsStore from "../../../stores/WorkflowRunsStore";
import { stub } from "../../../test-utils/doubles";
import { WebTimelineTestProvider } from "../../../test-utils/WebTimelineTestProvider";
import { createTimelineInstance } from "../TimelineInstance";
import { bindTimelineAgentHandler, type TimelineAgentHandler } from "../timelineAgentBridge";

afterEach(() => {
  useWorkflowRunsStore.setState({ focusedJob: {} });
  useErrorStore.setState({ errors: {} });
});

it("reports only the workflow's focused run and follows focus and error changes", () => {
  const { result } = renderHook(() => useClipError("flow"), { wrapper: WebTimelineTestProvider });
  act(() => {
    const { setError } = useErrorStore.getState();
    setError("flow", "first", "node", "old error");
    setError("other", "second", "node", "unrelated");
  });
  expect(result.current).toBeNull();
  act(() => useWorkflowRunsStore.setState({ focusedJob: { flow: "first" } }));
  expect(result.current).toBe("old error");
  act(() => useWorkflowRunsStore.setState({ focusedJob: { flow: "second" } }));
  expect(result.current).toBeNull();
  act(() => useErrorStore.getState().setError("flow", "second", "node", "new error"));
  expect(result.current).toBe("new error");
});

it("carries the source sequence and clip when opening the workflow", () => {
  const { result } = renderHook(
    () => ({ bindings: useTimelineBindings(), location: useLocation() }),
    { wrapper: WebTimelineTestProvider }
  );
  act(() => result.current.bindings.openWorkflow?.("flow", "sequence", "clip"));
  expect(result.current.location).toMatchObject({
    pathname: "/editor/flow",
    search: "?from=timeline:sequence:clip"
  });
});

it("keeps local operations with their view when a second editor opens the same sequence", async () => {
  const first = createTimelineInstance();
  const second = createTimelineInstance();
  const applyFirst = jest.fn(async () => ({}));
  const applySecond = jest.fn(async () => ({}));
  const unbindFirst = bindTimelineAgentHandler(
    "sequence", first.doc, stub<TimelineAgentHandler>({ applyOp: applyFirst })
  );
  const unbindSecond = bindTimelineAgentHandler(
    "sequence", second.doc, stub<TimelineAgentHandler>({ applyOp: applySecond })
  );
  try {
    const { result } = renderHook(useTimelineBindings, {
      wrapper: ({ children }) => (
        <WebTimelineTestProvider instance={first}>{children}</WebTimelineTestProvider>
      )
    });
    await result.current.applyOp?.({ op: "list_step_patterns" });
    expect(applyFirst).toHaveBeenCalledWith({ op: "list_step_patterns" });
    expect(applySecond).not.toHaveBeenCalled();
  } finally {
    unbindSecond();
    unbindFirst();
  }
});
