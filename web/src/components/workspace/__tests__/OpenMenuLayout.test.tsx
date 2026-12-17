/**
 * The root view lists the creation starters, a Blank document submenu, and an
 * Examples shortcut. Opening a submenu replaces every parent row so Back
 * returns cleanly.
 */
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { mockGuidedStarters, renderOpenMenu } from "../openMenuTestHarness";

describe("OpenMenu layout", () => {
  beforeEach(() => {
    mockGuidedStarters.value = ["image", "entity", "storyboard", "app", "game"].map(
      (id) => ({
        id,
        title: `Guided ${id}`,
        description: `Start a ${id}`,
        start: jest.fn()
      })
    );
  });

  afterEach(() => {
    mockGuidedStarters.value = [];
  });

  it("replaces every row when a nested submenu opens and navigates Back one level at a time", async () => {
    renderOpenMenu();

    await userEvent.click(screen.getByText("More formats"));
    await userEvent.click(screen.getByText("Blank document"));
    await userEvent.click(screen.getByText("New text file…"));

    expect(screen.getByText("Markdown (.md)")).toBeInTheDocument();
    expect(screen.queryByText("New 3D model")).toBeNull();

    await userEvent.click(screen.getByText("Back"));
    expect(screen.getByText("New 3D model")).toBeInTheDocument();

    await userEvent.click(screen.getByText("Back"));
    expect(screen.getByText("Timeline")).toBeInTheDocument();
    expect(screen.getByText("Storyboard")).toBeInTheDocument();
    expect(screen.getByText("Workflow")).toBeInTheDocument();
    expect(screen.getByText("App")).toBeInTheDocument();
    expect(screen.getByText("Chat")).toBeInTheDocument();
    expect(screen.getByText("Start from an example")).toBeInTheDocument();
  });

  it("tucks developer formats under More formats and omits duplicate New sketch from Blank document", async () => {
    renderOpenMenu();

    expect(screen.getByText("Sketch")).toBeInTheDocument();
    expect(screen.queryByText("Game")).toBeNull();
    expect(screen.queryByText("Blank document")).toBeNull();

    await userEvent.click(screen.getByText("More formats"));
    expect(screen.getByText("Game")).toBeInTheDocument();
    expect(screen.getByText("Workflow")).toBeInTheDocument();

    await userEvent.click(screen.getByText("Blank document"));
    expect(screen.queryByText("New sketch")).toBeNull();
    expect(screen.getByText("New 3D model")).toBeInTheDocument();
    expect(screen.getByText("New JS script")).toBeInTheDocument();
    expect(screen.getByText("New skill")).toBeInTheDocument();

    await userEvent.click(screen.getByText("Back"));
    expect(screen.getByText("Workflow")).toBeInTheDocument();
    expect(screen.getByText("Blank document")).toBeInTheDocument();
  });
});
