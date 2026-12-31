import { ThemeRoot } from "@nodetool-ai/ui";
import { act, fireEvent, render, screen } from "@testing-library/react";

import {
  TimelineProvider,
  createTimelineInstance
} from "../../../editor_host/timeline/TimelineInstance";
import { timelineTemporalOf } from "../../../editor_host/timeline/TimelineStore";
import { TimelineBatchedColorInput } from "@nodetool-ai/timeline-editor/inspector";
import { BatchedColorInput } from "../BatchedColorInput";

describe("BatchedColorInput (F46)", () => {
  it("invokes onGestureStart and onGestureEnd once for a picker drag without timeline coupling", () => {
    const onChange = jest.fn();
    const onGestureStart = jest.fn();
    const onGestureEnd = jest.fn();

    render(
      <ThemeRoot>
        <BatchedColorInput
          value="#000000"
          onChange={onChange}
          onGestureStart={onGestureStart}
          onGestureEnd={onGestureEnd}
          ariaLabel="Pick"
        />
      </ThemeRoot>
    );
    const input = screen.getByLabelText("Pick");

    for (const color of ["#111111", "#222222", "#333333"]) {
      fireEvent.input(input, { target: { value: color } });
    }
    act(() => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });

    expect(onGestureStart).toHaveBeenCalledTimes(1);
    expect(onGestureEnd).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith("#333333");
    expect(onChange.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("coalesces a timeline picker drag into one write and one undo entry", () => {
    const instance = createTimelineInstance();
    instance.doc.setState({ markers: [] });
    const onChange = jest.fn((color: string) => {
      instance.doc.setState({
        markers: [{ id: "m", timeMs: 0, label: color }] as never
      });
    });
    render(
      <ThemeRoot>
        <TimelineProvider instance={instance}>
          <TimelineBatchedColorInput value="#000000" onChange={onChange} ariaLabel="Pick" />
        </TimelineProvider>
      </ThemeRoot>
    );
    const input = screen.getByLabelText("Pick");
    const depth = () => timelineTemporalOf(instance.doc).pastStates.length;
    const before = depth();

    for (const color of ["#111111", "#222222", "#333333"]) {
      fireEvent.input(input, { target: { value: color } });
    }
    act(() => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });

    expect(onChange).toHaveBeenLastCalledWith("#333333");
    expect(onChange.mock.calls.length).toBeLessThanOrEqual(2);
    expect(depth() - before).toBe(1);
  });
});
