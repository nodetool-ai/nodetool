import { ThemeRoot } from "@nodetool-ai/ui";
import React from "react";
import { fireEvent, render } from "@testing-library/react";
import EditorActivationCover from "../EditorActivationCover";

describe("EditorActivationCover", () => {
  it("hands the click point to the owner", () => {
    const onActivate = jest.fn();
    const { container } = render(
      <ThemeRoot>
        <EditorActivationCover onActivate={onActivate} />
      </ThemeRoot>
    );
    const cover = container.querySelector(".editor-activation-cover");
    expect(cover).not.toBeNull();
    fireEvent.click(cover as Element, { clientX: 40, clientY: 12 });
    expect(onActivate).toHaveBeenCalledWith(40, 12);
  });

  it("takes no canvas behavior classes", () => {
    const { container } = render(
      <ThemeRoot>
        <EditorActivationCover onActivate={jest.fn()} />
      </ThemeRoot>
    );
    const cover = container.querySelector(".editor-activation-cover");
    expect(cover).not.toHaveClass("nowheel");
    expect(cover).not.toHaveClass("nodrag");
  });
});
