import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { CountBadge } from "../CountBadge";
import { StatusDot } from "../StatusDot";
import { MediaLabel } from "../MediaLabel";
import mockTheme from "../../../__mocks__/themeMock";

const surfacesFeedbackCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/styles/surfacesFeedback.css"),
  "utf8"
);

const cssRuleBody = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return Array.from(css.matchAll(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "g")))
    .map((m) => m[1] ?? "")
    .join("\n");
};

const renderWithTheme = (ui: React.ReactElement) =>
  render(<ThemeProvider theme={mockTheme}>{ui}</ThemeProvider>);

describe("CountBadge", () => {
  it("anchors the count to its children", () => {
    renderWithTheme(
      <CountBadge count={3}>
        <button>Inbox</button>
      </CountBadge>
    );
    expect(screen.getByText("3")).toBeInTheDocument();
    expect(screen.getByText("Inbox")).toBeInTheDocument();
  });

  it("caps the count at max", () => {
    renderWithTheme(
      <CountBadge count={120} max={99}>
        <button>Inbox</button>
      </CountBadge>
    );
    expect(screen.getByText("99+")).toBeInTheDocument();
  });

  it("renders a standalone pill without children", () => {
    const { container } = renderWithTheme(<CountBadge count={5} />);
    expect(container.textContent).toBe("5");
  });

  it("hides a standalone zero count unless showZero is set", () => {
    const { container, rerender } = renderWithTheme(<CountBadge count={0} />);
    expect(container.textContent).toBe("");
    rerender(
      <ThemeProvider theme={mockTheme}>
        <CountBadge count={0} showZero />
      </ThemeProvider>
    );
    expect(container.textContent).toBe("0");
  });
});

describe("StatusDot", () => {
  it("is hidden from assistive tech without a label", () => {
    const { container } = renderWithTheme(<StatusDot tone="error" />);
    expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
  });

  it("is an image with the label as its name", () => {
    renderWithTheme(<StatusDot tone="warning" label="Unsaved changes" />);
    expect(screen.getByRole("img", { name: "Unsaved changes" })).toBeInTheDocument();
  });

  it("uses a larger circle for the medium size", () => {
    const { container } = renderWithTheme(
      <>
        <StatusDot data-testid="s" />
        <StatusDot data-testid="m" size="medium" />
      </>
    );
    const small = container.querySelector('[data-testid="s"]');
    const medium = container.querySelector('[data-testid="m"]');
    expect(small).toHaveAttribute("data-nt-size", "small");
    expect(small).toHaveClass("nt-status-dot", "nt-status-dot--small");
    expect(medium).toHaveAttribute("data-nt-size", "medium");
    expect(medium).toHaveClass("nt-status-dot", "nt-status-dot--medium");
  });

  it("adds an animation only when it pulses", () => {
    const { container } = renderWithTheme(
      <>
        <StatusDot data-testid="static" />
        <StatusDot data-testid="pulsing" pulse />
      </>
    );
    expect(container.querySelector('[data-testid="static"]')).not.toHaveClass(
      "nt-status-dot--pulse"
    );
    expect(container.querySelector('[data-testid="pulsing"]')).toHaveClass(
      "nt-status-dot--pulse"
    );
  });
});

describe("MediaLabel", () => {
  it("renders its text", () => {
    renderWithTheme(<MediaLabel>640 × 480</MediaLabel>);
    expect(screen.getByText("640 × 480")).toBeInTheDocument();
  });

  it("pins to a corner and ignores pointer events", () => {
    renderWithTheme(<MediaLabel corner="bottom-right">1 × 1</MediaLabel>);
    const label = screen.getByText("1 × 1");
    expect(label).toHaveClass("nt-media-label", "nt-media-label--bottom-right");
    expect(surfacesFeedbackCss).toMatch(
      /\.nt-media-label--bottom-right\s*\{\s*position:\s*absolute;\s*pointer-events:\s*none;/
    );
    const cornerRule = cssRuleBody(
      surfacesFeedbackCss,
      ".nt-media-label--bottom-right"
    );
    expect(cornerRule).toContain("bottom: var(--nt-space-micro)");
    expect(cornerRule).toContain("right: var(--nt-space-micro)");
  });

  it("flows inline without a corner", () => {
    renderWithTheme(<MediaLabel>0:12</MediaLabel>);
    const label = screen.getByText("0:12");
    expect(label).toHaveClass("nt-media-label");
    expect(label).not.toHaveClass(
      "nt-media-label--top-left",
      "nt-media-label--top-right",
      "nt-media-label--bottom-left",
      "nt-media-label--bottom-right"
    );
  });
});
