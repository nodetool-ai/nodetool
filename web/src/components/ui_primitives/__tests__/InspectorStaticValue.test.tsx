import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import { InspectorStaticValue } from "../InspectorStaticValue";

const formInputsCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/styles/formInputs.css"),
  "utf8"
);

const cssRuleBody = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return match?.[1] ?? "";
};

describe("InspectorStaticValue", () => {
  it("shows the value with the full text as its tooltip", () => {
    render(
      <ThemeProvider theme={mockTheme}>
        <InspectorStaticValue value="clip_0123456789abcdef" />
      </ThemeProvider>
    );
    const value = screen.getByText("clip_0123456789abcdef");
    expect(value).toHaveAttribute("title", "clip_0123456789abcdef");
    expect(value).toHaveClass("nt-inspector-static-value");
    const rule = cssRuleBody(formInputsCss, ".nt-inspector-static-value");
    expect(rule).toContain("text-overflow: ellipsis");
    expect(rule).toContain("white-space: nowrap");
  });
});
