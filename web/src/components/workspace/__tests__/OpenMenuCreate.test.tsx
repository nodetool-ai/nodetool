/**
 * Creating a chat or sketch from `+ New` must stamp the selected project on
 * the tab. Without it the tab bar hides the new document and the click looks
 * like a no-op.
 */
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  mockCreationProjectId,
  mockOpenMenu,
  renderOpenMenu
} from "../openMenuTestHarness";
import useOnboardingStore from "../../../stores/OnboardingStore";
import { useSettingsStore } from "../../../stores/SettingsStore";

const stubCanvas = () => {
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({ fillRect: jest.fn(), fillStyle: "" })
  });
  Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
    configurable: true,
    value: (done: (blob: Blob | null) => void) => {
      done(new Blob(["png"], { type: "image/png" }));
    }
  });
};

describe("OpenMenu create into the selected project", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useSettingsStore.getState().setWorkbenchLayout(false);
    mockCreationProjectId.value = "p1";
    mockOpenMenu.createNewThread.mockResolvedValue("thread-1");
    mockOpenMenu.createAsset.mockResolvedValue({
      id: "img-1",
      name: "Untitled.png"
    });
    stubCanvas();
  });

  afterEach(() => {
    mockCreationProjectId.value = "default";
  });

  it("opens a new chat in the selected project", async () => {
    const user = userEvent.setup();
    renderOpenMenu();
    await user.click(screen.getByText("Chat"));

    await waitFor(() =>
      expect(mockOpenMenu.openTab).toHaveBeenCalledWith({
        type: "chat",
        ref: "thread-1",
        mode: "view",
        title: "New chat",
        projectId: "p1"
      })
    );
    expect(mockOpenMenu.createNewThread).toHaveBeenCalledWith(
      undefined,
      undefined,
      { projectId: "p1" }
    );
  });

  // Home's checklist pill "Open an example or a blank doc" opens this menu,
  // so a document made here finishes that step.
  it("marks the keep-creating onboarding step once a document opens", async () => {
    useOnboardingStore.setState({ completedSteps: [] });
    const user = userEvent.setup();
    renderOpenMenu();
    await user.click(screen.getByText("Chat"));

    await waitFor(() =>
      expect(useOnboardingStore.getState().completedSteps).toContain("keep-creating")
    );
  });

  it("offers no chat mode submenu and no separate Create row", async () => {
    const user = userEvent.setup();
    renderOpenMenu();
    await user.click(screen.getByText("More formats"));
    await user.click(screen.getByText("Blank document"));
    // Generating media starts from Image or video, which opens Create;
    // a chat is only a chat.
    expect(screen.queryByText("New chat…")).not.toBeInTheDocument();
    expect(screen.queryByText("Create images and videos")).not.toBeInTheDocument();
    expect(screen.queryByText("Generate videos")).not.toBeInTheDocument();
  });

  it("opens a new sketch directly from the root menu when Workbench layout is off", async () => {
    const user = userEvent.setup();
    renderOpenMenu();
    await user.click(screen.getByText("Sketch"));

    await waitFor(() =>
      expect(mockOpenMenu.createAsset).toHaveBeenCalledWith(
        expect.any(File),
        undefined,
        undefined,
        undefined,
        undefined,
        "p1"
      )
    );
    expect(mockOpenMenu.openTab).toHaveBeenCalledWith({
      type: "image",
      ref: "img-1",
      mode: "edit",
      title: "Untitled.png",
      projectId: "p1"
    });
  });

  it("opens a new sketch from Blank document when Workbench layout is on", async () => {
    useSettingsStore.getState().setWorkbenchLayout(true);
    const user = userEvent.setup();
    renderOpenMenu();
    await user.click(screen.getByText("Blank document"));
    await user.click(screen.getByText("New sketch"));

    await waitFor(() =>
      expect(mockOpenMenu.createAsset).toHaveBeenCalledWith(
        expect.any(File),
        undefined,
        undefined,
        undefined,
        undefined,
        "p1"
      )
    );
    expect(mockOpenMenu.openTab).toHaveBeenCalledWith({
      type: "image",
      ref: "img-1",
      mode: "edit",
      title: "Untitled.png",
      projectId: "p1"
    });
  });
});
