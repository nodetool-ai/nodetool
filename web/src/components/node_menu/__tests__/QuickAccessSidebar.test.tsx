import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import type { LeftPanelView } from "../../../stores/PanelStore";
import QuickAccessSidebar from "../QuickAccessSidebar";

const renderSidebar = (
  onCategoryClick = jest.fn(),
  activeCategory: LeftPanelView | "" = "files",
  hiddenViews: readonly LeftPanelView[] = []
) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <QuickAccessSidebar
        activeCategory={activeCategory}
        onCategoryClick={onCategoryClick}
        hiddenViews={hiddenViews}
      />
    </ThemeProvider>
  );

describe("QuickAccessSidebar", () => {
  it("shows Docs, Refs, divider, Chats, Library, More, and Nodes last", () => {
    renderSidebar();
    expect(
      screen
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label"))
    ).toEqual([
      "Docs",
      "Refs",
      "Chats",
      "Library",
      "More",
      "Nodes"
    ]);
    expect(screen.getByRole("separator")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Files" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Scenes" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Apps" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Workflows" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Assets" })).toBeNull();
  });

  it("keeps every rail button keyboard-focusable without tabIndex=-1", () => {
    renderSidebar();

    for (const button of screen.getAllByRole("button")) {
      expect(button.tabIndex).toBe(0);
    }
  });

  it("shows each destination's concise 1-word label as visible text and exposes the full label and description in its tooltip", async () => {
    const user = userEvent.setup();
    renderSidebar();

    for (const label of ["Docs", "Refs", "Chats", "Library", "More", "Nodes"]) {
      expect(screen.getByText(label, { exact: true })).toBeVisible();
    }

    const docsButton = screen.getByRole("button", { name: "Docs" });
    await user.hover(docsButton);
    const docsTooltip = await screen.findByRole("tooltip");
    expect(docsTooltip).toHaveTextContent("Documents");
    expect(docsTooltip).toHaveTextContent(
      "Browse every document in the current project."
    );
    await user.unhover(docsButton);
    await waitFor(() => {
      expect(screen.queryByRole("tooltip")).toBeNull();
    });

    await user.hover(screen.getByRole("button", { name: "Refs" }));
    const refsTooltip = await screen.findByRole("tooltip");
    expect(refsTooltip).toHaveTextContent("References");
    expect(refsTooltip).toHaveTextContent(
      "Reusable characters, locations, styles, and props for prompts and shots."
    );
  });

  it("marks only the active view selected", () => {
    renderSidebar(jest.fn(), "library");

    const pressed = screen
      .getAllByRole("button")
      .filter((button) => button.getAttribute("aria-pressed") === "true");
    expect(pressed.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Library"
    ]);
    expect(screen.getByRole("button", { name: "Library" })).toHaveClass(
      "active"
    );
  });

  it("marks More active when Files or Skills (nested More panel) is open, and Chats active on its own", () => {
    const { rerender } = renderSidebar(jest.fn(), "files");

    expect(screen.getByRole("button", { name: "More" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByRole("button", { name: "Chats" })).toHaveAttribute(
      "aria-pressed",
      "false"
    );

    rerender(
      <ThemeProvider theme={mockTheme}>
        <QuickAccessSidebar
          activeCategory="skills"
          onCategoryClick={jest.fn()}
          hiddenViews={[]}
        />
      </ThemeProvider>
    );

    expect(screen.getByRole("button", { name: "More" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    rerender(
      <ThemeProvider theme={mockTheme}>
        <QuickAccessSidebar
          activeCategory="chats"
          onCategoryClick={jest.fn()}
          hiddenViews={[]}
        />
      </ThemeProvider>
    );

    expect(screen.getByRole("button", { name: "Chats" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByRole("button", { name: "More" })).toHaveAttribute(
      "aria-pressed",
      "false"
    );
  });

  it("marks Nodes active when the node panel is open", () => {
    renderSidebar(jest.fn(), "nodes");

    expect(screen.getByRole("button", { name: "Nodes" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByRole("button", { name: "More" })).toHaveAttribute(
      "aria-pressed",
      "false"
    );
  });

  it("omits workflow-only shortcuts when they are hidden", () => {
    renderSidebar(jest.fn(), "library", ["nodes"]);

    expect(screen.queryByRole("button", { name: "Nodes" })).toBeNull();
    expect(screen.getByRole("button", { name: "More" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Library" })).toBeVisible();
  });

  it("selects a view from either rail group", async () => {
    const user = userEvent.setup();
    const onCategoryClick = jest.fn();
    renderSidebar(onCategoryClick);

    await user.click(screen.getByRole("button", { name: "Docs" }));
    await user.click(screen.getByRole("button", { name: "Chats" }));
    await user.click(screen.getByRole("button", { name: "More" }));

    expect(onCategoryClick).toHaveBeenNthCalledWith(1, "documents");
    expect(onCategoryClick).toHaveBeenNthCalledWith(2, "chats");
    expect(onCategoryClick).toHaveBeenNthCalledWith(3, "more");
  });
});
