import { ThemeRoot } from "@nodetool-ai/ui";
import React from "react";
import { act, render, screen } from "@testing-library/react";
import { MobileBottomSheet } from "../MobileBottomSheet";
import { ScrollArea } from "../ScrollArea";

const makeScrollable = (element: HTMLElement) => {
  Object.defineProperty(element, "scrollHeight", { value: 1000 });
  Object.defineProperty(element, "clientHeight", { value: 200 });
  Object.defineProperty(element, "clientWidth", { value: 300 });
};

const touch = (target: Element, clientY: number) =>
  ({ identifier: 0, target, clientX: 100, clientY, pageX: 100, pageY: clientY }) as unknown as Touch;

// Dispatches an upward swipe (scrolling the list down) and returns whether
// the drawer blocked native scrolling on any touchmove.
const swipeUp = (target: Element) => {
  const dispatch = (event: TouchEvent) => {
    act(() => {
      target.dispatchEvent(event);
    });
  };
  dispatch(
    new TouchEvent("touchstart", {
      bubbles: true,
      cancelable: true,
      touches: [touch(target, 500)]
    })
  );
  let prevented = false;
  for (const y of [490, 470, 440]) {
    const move = new TouchEvent("touchmove", {
      bubbles: true,
      cancelable: true,
      touches: [touch(target, y)]
    });
    dispatch(move);
    prevented = prevented || move.defaultPrevented;
  }
  dispatch(
    new TouchEvent("touchend", {
      bubbles: true,
      cancelable: true,
      changedTouches: [touch(target, 440)]
    })
  );
  return prevented;
};

const renderSheet = (content: React.ReactNode) =>
  render(
    <ThemeRoot>
      <MobileBottomSheet open onClose={jest.fn()} title="Documents">
        {content}
      </MobileBottomSheet>
    </ThemeRoot>
  );

describe("MobileBottomSheet", () => {
  it("closes on the browser's back and drops its entry when closed in place", () => {
    jest.useFakeTimers();
    const onClose = jest.fn();
    const startLength = window.history.length;
    const back = jest.spyOn(window.history, "back").mockImplementation(() => {});
    const { rerender } = render(
      <ThemeRoot>
        <MobileBottomSheet open onClose={onClose} title="Documents">
          <div />
        </MobileBottomSheet>
      </ThemeRoot>
    );
    expect(window.history.length).toBe(startLength + 1);
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(
      <ThemeRoot>
        <MobileBottomSheet open={false} onClose={onClose} title="Documents">
          <div />
        </MobileBottomSheet>
      </ThemeRoot>
    );
    act(() => {
      jest.runOnlyPendingTimers();
    });
    // Closed by back: the entry is already gone, so nothing goes back again.
    expect(back).not.toHaveBeenCalled();

    rerender(
      <ThemeRoot>
        <MobileBottomSheet open onClose={onClose} title="Documents">
          <div />
        </MobileBottomSheet>
      </ThemeRoot>
    );
    rerender(
      <ThemeRoot>
        <MobileBottomSheet open={false} onClose={onClose} title="Documents">
          <div />
        </MobileBottomSheet>
      </ThemeRoot>
    );
    act(() => {
      jest.runOnlyPendingTimers();
    });
    expect(back).toHaveBeenCalledTimes(1);
    back.mockRestore();
    jest.useRealTimers();
  });

  it("lets a ScrollArea inside the sheet scroll natively on touch", () => {
    renderSheet(
      <ScrollArea data-testid="list" thin>
        <div data-testid="row">Row</div>
      </ScrollArea>
    );
    makeScrollable(screen.getByTestId("list"));

    expect(swipeUp(screen.getByTestId("row"))).toBe(false);
  });

  it("still claims swipes that start outside scrollable content", () => {
    renderSheet(<div data-testid="static">Static</div>);

    expect(swipeUp(screen.getByTestId("static"))).toBe(true);
  });

  it("puts header actions in the title row, ahead of the close button", () => {
    render(
      <ThemeRoot>
        <MobileBottomSheet
          open
          onClose={jest.fn()}
          title="References"
          headerActions={<button type="button">New reference</button>}
          headerExtras={<div data-testid="rail" />}
        >
          body
        </MobileBottomSheet>
      </ThemeRoot>
    );

    const header = screen.getByText("References").closest(".sheet-header");
    expect(header).not.toBeNull();
    const buttons = Array.from(header!.querySelectorAll("button"));
    expect(buttons.map((b) => b.textContent || b.getAttribute("aria-label"))).toEqual([
      "New reference",
      "Close"
    ]);
    expect(screen.getByTestId("rail").closest(".sheet-header")).toBeNull();
  });
});
