import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import { SceneClipBracket } from "../../../editor_host/storyboard/SceneClipBracket";
import type { SceneClipBracketProps } from "../../../editor_host/storyboard/SceneClipBracket";

const renderBracket = (props: Partial<SceneClipBracketProps> = {}) => {
  const callbacks = {
    onResizeStart: jest.fn(),
    onResizeStep: jest.fn(),
    onTransitionChange: jest.fn(),
    onSplit: jest.fn(),
    onCellClick: jest.fn()
  };
  render(
    <ThemeProvider theme={mockTheme}>
      <div onClick={callbacks.onCellClick}>
        <SceneClipBracket
          groupId="c1"
          status="planned"
          statusLabel="not rendered"
          lengthLabel="3 shots · 9s"
          shotNumber={1}
          first
          last
          overhang={8}
          transition=""
          actions={[
            { key: "split-1", label: "Split", onSelect: callbacks.onSplit }
          ]}
          onTransitionChange={callbacks.onTransitionChange}
          onResizeStart={callbacks.onResizeStart}
          onResizeStep={callbacks.onResizeStep}
          {...props}
        />
      </div>
    </ThemeProvider>
  );
  return callbacks;
};

const startHandle = () => screen.getByRole("button", { name: /Move the start/ });
const endHandle = () => screen.getByRole("button", { name: /Move the end/ });

describe("SceneClipBracket", () => {
  it("starts a drag from either handle without reaching the cell", () => {
    const calls = renderBracket();

    fireEvent.pointerDown(startHandle());
    fireEvent.pointerDown(endHandle());
    fireEvent.click(endHandle());

    expect(calls.onResizeStart.mock.calls.map(([edge]) => edge)).toEqual([
      "start",
      "end"
    ]);
    expect(calls.onCellClick).not.toHaveBeenCalled();
  });

  it("steps an end with the arrow keys", () => {
    const calls = renderBracket();

    fireEvent.keyDown(startHandle(), { key: "ArrowRight" });
    fireEvent.keyDown(endHandle(), { key: "ArrowLeft" });
    fireEvent.keyDown(endHandle(), { key: "ArrowUp" });

    expect(calls.onResizeStep.mock.calls).toEqual([
      ["start", 1],
      ["end", -1]
    ]);
  });

  it("runs a menu action", async () => {
    const calls = renderBracket();

    await userEvent.click(
      screen.getByRole("button", { name: "Scene clip actions" })
    );
    await userEvent.click(screen.getByRole("menuitem", { name: "Split" }));

    expect(calls.onSplit).toHaveBeenCalledTimes(1);
  });

  it("offers no handles on a read-only board or inside a run", () => {
    renderBracket({ readOnly: true });
    expect(
      screen.queryByRole("button", { name: /Move the/ })
    ).not.toBeInTheDocument();
  });

  const player = {
    startSeconds: 0,
    endSeconds: 4,
    totalSeconds: 9,
    atSeconds: 2,
    playing: false,
    current: true,
    onToggle: jest.fn(),
    onSeek: jest.fn(),
    openLabel: "Takes",
    onOpen: jest.fn()
  };

  it("shows a rendered run as a player with named controls", async () => {
    renderBracket({ status: "rendered", player });

    expect(screen.getByTestId("scene-clip-time")).toHaveTextContent(
      "0:02 / 0:09"
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Play scene clip" })
    );
    expect(player.onToggle).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Takes" }));
    expect(player.onOpen).toHaveBeenCalledTimes(1);
    // A resize handle would read as a second playhead.
    expect(
      screen.queryByRole("button", { name: /Move the/ })
    ).not.toBeInTheDocument();
  });

  it("seeks from the pointer and the keyboard", () => {
    document.elementFromPoint = () => null;
    renderBracket({ status: "rendered", player });
    const bar = screen.getByRole("slider");
    bar.getBoundingClientRect = () => ({ left: 100, width: 200 }) as DOMRect;

    // jsdom has no pointer events with a position.
    fireEvent(
      bar,
      new MouseEvent("pointerdown", { bubbles: true, clientX: 250 })
    );
    fireEvent.keyDown(bar, { key: "ArrowRight" });
    expect(player.onSeek.mock.calls).toEqual([[3], [3]]);
  });

  it("commits a transition on Enter and drops it on Escape", async () => {
    const calls = renderBracket({ last: false });
    const field = screen.getByRole("textbox");

    await userEvent.type(field, "wipe{Escape}");
    await userEvent.tab();
    expect(calls.onTransitionChange).not.toHaveBeenCalled();

    await userEvent.type(field, "pan{Enter}");
    expect(calls.onTransitionChange).toHaveBeenCalledWith("pan");
  });
});
