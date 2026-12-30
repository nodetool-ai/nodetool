import { ThemeRoot } from "@nodetool-ai/ui";
import { createRef } from "react";
import { render, screen } from "@testing-library/react";
import { TreeRow } from "../TreeRow";

describe("TreeRow", () => {
  it("renders children and forwards its ref", () => {
    const ref = createRef<HTMLDivElement>();
    render(
      <ThemeRoot>
        <TreeRow ref={ref}>Layer</TreeRow>
      </ThemeRoot>
    );
    expect(screen.getByText("Layer")).toBeInTheDocument();
    expect(ref.current).toBe(screen.getByText("Layer"));
  });

  it("keeps interaction semantics under editor control", () => {
    render(
      <ThemeRoot>
        <TreeRow role="button" tabIndex={0} aria-pressed selected interactive>
          Object
        </TreeRow>
      </ThemeRoot>
    );
    expect(screen.getByRole("button", { name: "Object" })).toHaveAttribute("aria-pressed", "true");
  });
});
