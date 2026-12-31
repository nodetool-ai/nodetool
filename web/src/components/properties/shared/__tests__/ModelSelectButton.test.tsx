import { ThemeRoot } from "@nodetool-ai/ui";
import { act, render, screen } from "@testing-library/react";
import ModelSelectButton from "../ModelSelectButton";

describe("ModelSelectButton", () => {
  // UX study 4 D15: Escape from the picker returns focus to the field, and
  // the button's pulsating focus ripple read as a grey text highlight over
  // the model name.
  it("shows no focus ripple when focus returns to the field", async () => {
    // jsdom has no focus-visible heuristics. Focus restored after a key press
    // matches :focus-visible in a browser, so the test says it does here.
    const matches = Element.prototype.matches;
    jest
      .spyOn(Element.prototype, "matches")
      .mockImplementation(function (this: Element, selector: string) {
        return selector === ":focus-visible" || matches.call(this, selector);
      });
    render(
      <ThemeRoot>
        <ModelSelectButton
          label="Test Chat Model"
          secondaryLabel="OpenAI"
          onClick={jest.fn()}
        />
      </ThemeRoot>
    );
    const button = screen.getByRole("button", { name: /Test Chat Model/ });
    await act(async () => {
      button.focus();
    });
    expect(button).toHaveFocus();
    expect(button.matches(":focus-visible")).toBe(true);
    expect(
      button.querySelector(".MuiTouchRipple-ripplePulsate")
    ).not.toBeInTheDocument();
    expect(
      button.querySelector(".MuiTouchRipple-root")
    ).not.toBeInTheDocument();
    jest.restoreAllMocks();
  });
});
