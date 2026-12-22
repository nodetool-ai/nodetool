import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import { SceneClipBracket } from "../SceneClipBracket";
import type { SceneClipBracketProps } from "../SceneClipBracket";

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
          progress={null}
          playing={false}
          current={false}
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
