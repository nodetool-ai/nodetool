/**
 * The `[+]` menu's root starters: Image, video or audio, Reference, Timeline,
 * Storyboard, Workflow, App, Chat, Blank document, and Start from an example.
 */
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  mockCreationProjectId,
  mockGuidedStarters,
  mockGuidedStarting,
  mockOpenMenu,
  renderOpenMenu
} from "../openMenuTestHarness";
import { useSettingsStore } from "../../../stores/SettingsStore";

const startImage = jest.fn(async () => undefined);
const startEntity = jest.fn(async () => undefined);
const startStoryboard = jest.fn(async () => undefined);
const startApp = jest.fn(async () => undefined);
const startGame = jest.fn(async () => undefined);

describe("OpenMenu guided flows", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useSettingsStore.getState().setWorkbenchLayout(true);
    mockCreationProjectId.value = "p1";
    mockOpenMenu.createNew.mockResolvedValue({
      id: "wf-1",
      name: "Untitled workflow"
    });
    mockOpenMenu.createNewThread.mockResolvedValue("thread-1");
    mockOpenMenu.createTimeline.mockResolvedValue({
      id: "tl-1",
      name: "Untitled timeline",
      projectId: "p1"
    });
    mockGuidedStarters.value = [
      {
        id: "image",
        title: "Image",
        description: "Generate images.",
        start: startImage
      },
      {
        id: "entity",
        title: "Reference",
        description: "Reusable reference.",
        start: startEntity
      },
      {
        id: "storyboard",
        title: "Storyboard",
        description: "From a sentence to a rendered board in four steps.",
        start: startStoryboard
      },
      {
        id: "app",
        title: "App",
        description: "Build a mini app.",
        start: startApp
      },
      {
        id: "game",
        title: "Game",
        description: "Build a game.",
        start: startGame
      }
    ];
  });

  afterEach(() => {
    mockCreationProjectId.value = "default";
    mockGuidedStarters.value = [];
    mockGuidedStarting.value = null;
  });

  // The menu stays open while a draft is created, so the item being started
  // says so instead of only going grey with the rest (O7).
  it("shows progress on the flow being started", () => {
    mockGuidedStarting.value = "image";
    renderOpenMenu();

    expect(screen.getByText("Creating…")).toBeInTheDocument();
    expect(
      screen.getByText("Plan shots on a board before cutting.")
    ).toBeInTheDocument();
    expect(
      screen.getByText("Arrange and cut clips and audio in sequence.")
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Generate or transform media directly")
    ).toBeNull();
  });

  it("shows concise everyday actions and folds developer formats behind More formats when Workbench layout is off", async () => {
    useSettingsStore.getState().setWorkbenchLayout(false);
    const user = userEvent.setup();
    renderOpenMenu();

    const collapsedItems = screen
      .getAllByRole("menuitem")
      .map((item) => item.querySelector(".MuiListItemText-primary")?.textContent);

    expect(collapsedItems).toEqual([
      "Image, video or audio",
      "Chat",
      "Storyboard",
      "App",
      "Sketch",
      "More formats",
      "Start from an example"
    ]);
    expect(screen.queryByText("Workflow")).toBeNull();
    expect(screen.queryByText("Game")).toBeNull();
    expect(screen.queryByText("Timeline")).toBeNull();
    expect(screen.queryByText("Reference")).toBeNull();
    expect(screen.queryByText("Blank document")).toBeNull();

    await user.click(screen.getByText("More formats"));

    const expandedItems = screen
      .getAllByRole("menuitem")
      .map((item) => item.querySelector(".MuiListItemText-primary")?.textContent);

    expect(expandedItems).toEqual([
      "Image, video or audio",
      "Chat",
      "Storyboard",
      "App",
      "Sketch",
      "More formats",
      "Reference",
      "Timeline",
      "Workflow",
      "Game",
      "Blank document",
      "Start from an example"
    ]);

    await user.click(screen.getByText("More formats"));
    expect(screen.queryByText("Workflow")).toBeNull();
    expect(screen.queryByText("Blank document")).toBeNull();
  });

  it("uses unified root nouns in order and offers Start from an example when Workbench layout is on", () => {
    renderOpenMenu();

    const items = screen
      .getAllByRole("menuitem")
      .map((item) => item.querySelector(".MuiListItemText-primary")?.textContent);

    expect(items).toEqual([
      "Image, video or audio",
      "Reference",
      "Timeline",
      "Storyboard",
      "Workflow",
      "App",
      "Game",
      "Chat",
      "Blank document",
      "Start from an example"
    ]);
    expect(
      screen.getByText("Generate or transform media directly")
    ).toBeInTheDocument();
    expect(
      screen.getByText("Arrange and cut clips and audio in sequence.")
    ).toBeInTheDocument();
    expect(
      screen.getByText("Plan shots on a board before cutting.")
    ).toBeInTheDocument();
    expect(
      screen.getByText("Connect AI and media nodes on a canvas.")
    ).toBeInTheDocument();
    expect(
      screen.getByText("A simple screen anyone can run.")
    ).toBeInTheDocument();
    expect(
      screen.getByText("Build and playtest a 2D or 3D game.")
    ).toBeInTheDocument();
    expect(
      screen.getByText("Ask questions or build with an assistant.")
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("AccountTreeOutlinedIcon")
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("AddOutlinedIcon")
    ).toBeNull();
    expect(screen.queryByText("Image or video")).toBeNull();
    expect(screen.queryByText("New timeline")).toBeNull();
    expect(screen.queryByText("New storyboard")).toBeNull();
    expect(screen.queryByText("Tool")).toBeNull();
    expect(screen.queryByText("Scene")).toBeNull();
    expect(screen.queryByText("New scene")).toBeNull();
  });

  it("shows an icon for every guided starter", () => {
    mockGuidedStarters.value = [
      {
        id: "storyboard",
        title: "Storyboard",
        description: "From a sentence to a rendered board in four steps.",
        icon: <span data-testid="guided-icon" />,
        start: startStoryboard
      }
    ];
    renderOpenMenu();

    expect(screen.getByTestId("guided-icon")).toBeInTheDocument();
  });

  it("starts the storyboard guided flow from Storyboard", async () => {
    const user = userEvent.setup();
    const onClose = jest.fn();
    renderOpenMenu(onClose);
    await user.click(screen.getByText("Storyboard"));

    await waitFor(() => expect(startStoryboard).toHaveBeenCalledTimes(1));
    expect(startImage).not.toHaveBeenCalled();
    expect(mockOpenMenu.createTimeline).not.toHaveBeenCalled();
  });

  it("starts the app guided flow from App", async () => {
    const user = userEvent.setup();
    renderOpenMenu();
    await user.click(screen.getByText("App"));

    await waitFor(() => expect(startApp).toHaveBeenCalledTimes(1));
  });

  it("opens the Examples page tab and closes the menu from Start from an example", async () => {
    const user = userEvent.setup();
    const onClose = jest.fn();
    renderOpenMenu(onClose);
    await user.click(screen.getByText("Start from an example"));

    expect(mockOpenMenu.openPageTab).toHaveBeenCalledWith("examples");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("creates and opens a timeline in the selected project from Timeline", async () => {
    const user = userEvent.setup();
    const onClose = jest.fn();
    renderOpenMenu(onClose);
    await user.click(screen.getByText("Timeline"));

    await waitFor(() =>
      expect(mockOpenMenu.createTimeline).toHaveBeenCalledWith({
        name: "Untitled timeline",
        projectId: "p1"
      })
    );
    expect(mockOpenMenu.openTab).toHaveBeenCalledWith({
      type: "timeline",
      ref: "tl-1",
      mode: "edit",
      title: "Untitled timeline",
      projectId: "p1"
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(startStoryboard).not.toHaveBeenCalled();
  });

  it("shows progress on Timeline while creation is in flight", async () => {
    let resolveTimeline!: (value: { id: string; name: string; projectId: string }) => void;
    mockOpenMenu.createTimeline.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveTimeline = resolve;
        })
    );
    const user = userEvent.setup();
    renderOpenMenu();

    await user.click(screen.getByText("Timeline"));

    expect(screen.getByText("Creating…")).toBeInTheDocument();
    expect(
      screen.queryByText("Arrange and cut clips and audio in sequence.")
    ).toBeNull();
    expect(
      screen.getByText("Plan shots on a board before cutting.")
    ).toBeInTheDocument();

    resolveTimeline({ id: "tl-2", name: "Untitled timeline", projectId: "p1" });
    await waitFor(() =>
      expect(mockOpenMenu.openTab).toHaveBeenCalledWith(
        expect.objectContaining({ type: "timeline", ref: "tl-2" })
      )
    );
  });

  it("creates and opens a workflow in the selected project from Workflow", async () => {
    const user = userEvent.setup();
    const onClose = jest.fn();
    renderOpenMenu(onClose);

    await user.click(screen.getByText("Workflow"));

    await waitFor(() =>
      expect(mockOpenMenu.createNew).toHaveBeenCalledWith("p1")
    );
    expect(mockOpenMenu.openTab).toHaveBeenCalledWith({
      type: "workflow",
      ref: "wf-1",
      mode: "edit",
      title: "Untitled workflow",
      projectId: "p1"
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("creates and opens a chat in the selected project from Chat", async () => {
    const user = userEvent.setup();
    const onClose = jest.fn();
    renderOpenMenu(onClose);

    await user.click(screen.getByText("Chat"));

    await waitFor(() =>
      expect(mockOpenMenu.createNewThread).toHaveBeenCalledWith(
        undefined,
        undefined,
        { projectId: "p1" }
      )
    );
    expect(mockOpenMenu.openTab).toHaveBeenCalledWith({
      type: "chat",
      ref: "thread-1",
      mode: "view",
      title: "New chat",
      projectId: "p1"
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
