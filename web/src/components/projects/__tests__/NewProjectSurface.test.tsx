/**
 * @jest-environment jsdom
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import useOnboardingStore from "../../../stores/OnboardingStore";
import { useBugReportStore } from "../../../stores/BugReportStore";
import type { GuidedFlowTarget } from "../../../stores/WorkspaceTabsStore";

const openTab = jest.fn();
const closeTab = jest.fn();
const setActiveTab = jest.fn();
const setActiveProjectId = jest.fn();
const setGuidedFlowTarget = jest.fn();
const openPageTab = jest.fn();
const openProject = jest.fn(async () => true);
const addNotification = jest.fn();
const createScript = jest.fn();
const managerCreateWorkflow = jest.fn();
const storyboardDelete = jest.fn<Promise<undefined>, unknown[]>(async () => undefined);
const scriptDelete = jest.fn<Promise<undefined>, unknown[]>(async () => undefined);
const timelineDelete = jest.fn<Promise<undefined>, unknown[]>(async () => undefined);
const workflowDelete = jest.fn<Promise<undefined>, unknown[]>(async () => undefined);
const projectDelete = jest.fn<Promise<undefined>, unknown[]>(async () => undefined);
const gameCreate = jest.fn();
const exampleCopyId = jest.fn();
const noteFirstRunViewed = jest.fn();

let mockActiveTabId: string | null = null;
let mockActiveProjectId: string | null = "default";
let mockHasHomeTab = true;

jest.mock("../../create/CreateSurface", () => ({
  __esModule: true,
  default: ({
    home,
    headerAction
  }: {
    home?: boolean;
    headerAction?: React.ReactNode;
  }) => (
    <div data-testid="create-surface" data-home={home ? "true" : "false"}>
      {headerAction}
    </div>
  )
}));

jest.mock("../../onboarding/HomeSetupMenu", () => ({
  __esModule: true,
  default: () => <div data-testid="home-setup-menu" />
}));

jest.mock("../../../lib/analytics", () => ({
  noteFirstRunViewed: () => noteFirstRunViewed()
}));

jest.mock("../../../stores/WorkspaceTabsStore", () => {
  const actual = jest.requireActual("../../../stores/WorkspaceTabsStore");
  return {
    ...actual,
    useWorkspaceTabsStore: <T,>(
      selector: (state: {
        tabs: Array<{ id: string }>;
        activeTabId: string | null;
        activeProjectId: string | null;
        personalProjectId: string | null;
        openTab: typeof openTab;
        closeTab: typeof closeTab;
        setActiveTab: typeof setActiveTab;
        setActiveProjectId: typeof setActiveProjectId;
        setGuidedFlowTarget: typeof setGuidedFlowTarget;
      }) => T
    ) =>
      selector({
        tabs: mockHasHomeTab ? [{ id: "project-new:new" }] : [],
        activeTabId: mockActiveTabId,
        activeProjectId: mockActiveProjectId,
        personalProjectId: "personal:u1",
        openTab,
        closeTab,
        setActiveTab,
        setActiveProjectId,
        setGuidedFlowTarget
      })
  };
});

jest.mock("../../../stores/NotificationStore", () => ({
  useNotificationStore: <T,>(
    selector: (state: { addNotification: typeof addNotification }) => T
  ) => selector({ addNotification })
}));

jest.mock("../../../hooks/useProjects", () => ({
  useOpenProject: () => openProject,
  useProjectSummaries: () => ({
    data: [{ project: { id: "other-project", name: "Other Project" } }]
  })
}));

jest.mock("../../../editor_host/script/useScripts", () => ({
  useCreateScript: () => ({ mutateAsync: createScript })
}));

jest.mock("../../../contexts/WorkflowManagerContext", () => ({
  useWorkflowManager: <T,>(
    selector: (state: { create: typeof managerCreateWorkflow }) => T
  ) => selector({ create: managerCreateWorkflow })
}));

jest.mock("../../workspace/openPageTab", () => ({
  openPageTab: (...args: unknown[]) => openPageTab(...args)
}));

jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    storyboards: { delete: { mutate: (...args: unknown[]) => storyboardDelete(...args) } },
    scripts: { delete: { mutate: (...args: unknown[]) => scriptDelete(...args) } },
    timeline: { delete: { mutate: (...args: unknown[]) => timelineDelete(...args) } },
    workflows: { delete: { mutate: (...args: unknown[]) => workflowDelete(...args) } },
    projects: { delete: { mutate: (...args: unknown[]) => projectDelete(...args) } },
    games: { create: { mutate: (...args: unknown[]) => gameCreate(...args) } }
  }
}));

jest.mock("../../setup/storyboard/StoryboardSetupHost", () => ({
  __esModule: true,
  default: ({
    boardId,
    onFinish,
    onChangeFlow
  }: {
    boardId: string;
    onFinish: () => void;
    onChangeFlow: (brief: string) => void;
  }) => (
    <div data-testid="setup-flow" data-kind="storyboard">
      {boardId}
      <button type="button" onClick={onFinish}>
        Finish storyboard
      </button>
      <button type="button" onClick={() => void onChangeFlow("A board I did not want")}>
        Change flow
      </button>
    </div>
  )
}));

jest.mock("../../setup/video/VideoSetupHost", () => ({
  __esModule: true,
  default: ({
    sequenceId,
    active,
    onStartFromScript
  }: {
    sequenceId: string;
    active: boolean;
    onStartFromScript: (brief: string, creativeContext?: { mood?: string }) => void;
  }) => (
    <div
      data-testid="setup-flow"
      data-kind="video"
      data-active={String(active)}
    >
      {sequenceId}
      <button
        type="button"
        onClick={() => onStartFromScript("Storm at dawn", { mood: "tense" })}
      >
        Start from script
      </button>
    </div>
  )
}));

jest.mock("../../setup/script/ScriptSetupHost", () => ({
  __esModule: true,
  default: ({ scriptId }: { scriptId: string }) => (
    <div data-testid="setup-flow" data-kind="script">
      {scriptId}
    </div>
  )
}));

jest.mock("../../setup/workflow/WorkflowSetupHost", () => ({
  __esModule: true,
  default: ({
    workflowId,
    onStartFromExample,
    onFinish
  }: {
    workflowId: string;
    onStartFromExample: (example: {
      id: string;
      name: string;
      description: string;
      package_name: string;
      tags: string[];
    }) => Promise<string | null>;
    onFinish: (result?: unknown) => void;
  }) => (
    <div data-testid="setup-flow" data-kind="workflow">
      {workflowId}
      <button
        type="button"
        onClick={async () => {
          const id = await onStartFromExample({
            id: "ex-1",
            name: "Upscale flow",
            description: "Upscales pictures",
            package_name: "nodetool-base",
            tags: []
          });
          exampleCopyId(id);
          onFinish(null);
        }}
      >
        Copy the example
      </button>
      <button type="button" onClick={() => onFinish(null)}>
        Build
      </button>
    </div>
  )
}));

jest.mock("../../setup/game/GameSetupHost", () => ({
  __esModule: true,
  default: ({
    workflowId,
    onStartAlternative
  }: {
    workflowId: string;
    onStartAlternative: (kind: "blank-2d" | "blank-3d") => void;
  }) => (
    <div data-testid="setup-flow" data-kind="game">
      {workflowId}
      <button type="button" onClick={() => void onStartAlternative("blank-2d")}>
        Blank 2D
      </button>
    </div>
  )
}));

jest.mock("../../setup/app/AppSetupHost", () => ({
  __esModule: true,
  default: ({
    onFinish
  }: {
    onFinish: (app: { appId: string; name: string }) => void;
  }) => (
    <div data-testid="setup-flow" data-kind="app">
      <button
        type="button"
        onClick={() => onFinish({ appId: "app-42", name: "Invoice helper" })}
      >
        Finish app
      </button>
    </div>
  )
}));

jest.mock("../../setup/entity/EntitySetupHost", () => ({
  __esModule: true,
  default: ({ onFinish }: { onFinish: () => void }) => (
    <div data-testid="setup-flow" data-kind="entity">
      <button type="button" onClick={onFinish}>
        Finish entity
      </button>
    </div>
  )
}));

import NewProjectSurface from "../NewProjectSurface";

const renderSurface = (props?: {
  flowRef?: string;
  initialSetupTarget?: GuidedFlowTarget | null;
  active?: boolean;
}) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <QueryClientProvider client={new QueryClient()}>
        <NewProjectSurface {...props} />
      </QueryClientProvider>
    </ThemeProvider>
  );

describe("NewProjectSurface", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.sessionStorage.clear();
    mockActiveTabId = null;
    mockActiveProjectId = "default";
    mockHasHomeTab = true;
    useOnboardingStore.setState({
      completedSteps: [],
      dismissed: false,
      firstResult: false
    });
    useBugReportStore.getState().close();
    openTab.mockReturnValue("guided-flow:migrated");
    openProject.mockResolvedValue(true);
    managerCreateWorkflow.mockResolvedValue({ id: "wf-example", name: "Upscale flow" });
    createScript.mockResolvedValue({ id: "script-9", projectId: "p1" });
    gameCreate.mockResolvedValue({ game: { id: "game-7", name: "Dungeon" } });
  });

  it("renders the Create feed and HomeSetupMenu in home mode by default and notes first run", async () => {
    renderSurface();

    const surface = await screen.findByTestId("create-surface");
    expect(surface).toHaveAttribute("data-home", "true");
    expect(screen.getByTestId("home-setup-menu")).toBeInTheDocument();
    expect(noteFirstRunViewed).toHaveBeenCalledTimes(1);
  });

  it("does not note first run once a first result has already been seen", async () => {
    useOnboardingStore.setState({ firstResult: true });
    renderSurface();

    await screen.findByTestId("create-surface");
    expect(screen.getByTestId("home-setup-menu")).toBeInTheDocument();
    expect(noteFirstRunViewed).not.toHaveBeenCalled();
  });

  it("migrates a legacy sessionStorage guided target into a guided-flow tab", async () => {
    window.sessionStorage.setItem(
      "nodetool-guided-setup-target",
      JSON.stringify({
        version: 1,
        target: {
          kind: "storyboard",
          id: "board-1",
          projectId: "p1",
          name: "Opening",
          ownsProject: false
        }
      })
    );

    renderSurface();

    await waitFor(() =>
      expect(openTab).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "guided-flow",
          title: "Opening",
          projectId: "p1"
        })
      )
    );
    expect(window.sessionStorage.getItem("nodetool-guided-setup-target")).toBeNull();
  });

  it("mounts a hidden video flow tab as an inactive timeline", () => {
    renderSurface({
      flowRef: "flow-v",
      active: false,
      initialSetupTarget: {
        kind: "video",
        id: "seq-v",
        projectId: "p1",
        name: "Video",
        ownsProject: false
      }
    });

    expect(screen.getByTestId("setup-flow")).toHaveAttribute("data-active", "false");
  });

  it("hands the video brief, creative context, and carried entities to the script flow", async () => {
    const user = userEvent.setup();
    mockActiveTabId = "guided-flow:flow-v";
    renderSurface({
      flowRef: "flow-v",
      initialSetupTarget: {
        kind: "video",
        id: "seq-v",
        projectId: "p1",
        name: "Video",
        ownsProject: false,
        carried: { references: [], entityIds: ["e1"] }
      }
    });

    await user.click(screen.getByRole("button", { name: "Start from script" }));

    await waitFor(() =>
      expect(createScript).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: "p1",
          document: expect.objectContaining({
            creative_context: { mood: "tense" },
            setup: expect.objectContaining({
              brief: "Storm at dawn",
              entity_ids: ["e1"]
            })
          })
        })
      )
    );
    expect(timelineDelete).toHaveBeenCalledWith({ id: "seq-v" });
    expect(screen.getByTestId("setup-flow")).toHaveAttribute("data-kind", "script");
  });

  it("copies an example workflow, discards the placeholder, and opens the finished tab", async () => {
    const user = userEvent.setup();
    mockActiveTabId = "guided-flow:flow-wf";
    renderSurface({
      flowRef: "flow-wf",
      initialSetupTarget: {
        kind: "workflow",
        id: "wf-placeholder",
        projectId: "default",
        name: "My flow",
        ownsProject: false
      }
    });

    await user.click(screen.getByRole("button", { name: "Copy the example" }));

    await waitFor(() =>
      expect(openTab).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "workflow",
          ref: "wf-example",
          projectId: "default"
        })
      )
    );
    expect(workflowDelete).toHaveBeenCalledWith({ id: "wf-placeholder" });
    expect(closeTab).toHaveBeenCalledWith("guided-flow:flow-wf");
    expect(useOnboardingStore.getState().completedSteps).toContain("start-guided-flow");
  });

  it("warns and still opens the example copy if deleting the placeholder fails", async () => {
    const user = userEvent.setup();
    workflowDelete.mockRejectedValueOnce(new Error("boom"));
    mockActiveTabId = "guided-flow:flow-wf";
    renderSurface({
      flowRef: "flow-wf",
      initialSetupTarget: {
        kind: "workflow",
        id: "wf-placeholder",
        projectId: "default",
        name: "My flow",
        ownsProject: false
      }
    });

    await user.click(screen.getByRole("button", { name: "Copy the example" }));

    await waitFor(() => expect(addNotification).toHaveBeenCalled());
    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: "workflow", ref: "wf-example" })
    );
  });

  it("holds a finish while the guided tab is in the background and completes on focus", async () => {
    const user = userEvent.setup();
    mockActiveTabId = "chat:elsewhere";
    const target: GuidedFlowTarget = {
      kind: "workflow",
      id: "wf-new",
      projectId: "default",
      name: "My flow",
      ownsProject: false
    };
    const view = renderSurface({ flowRef: "flow-wf", initialSetupTarget: target });

    await user.click(screen.getByRole("button", { name: "Build" }));
    expect(openTab).not.toHaveBeenCalled();

    mockActiveTabId = "guided-flow:flow-wf";
    view.rerender(
      <ThemeProvider theme={mockTheme}>
        <QueryClientProvider client={new QueryClient()}>
          <NewProjectSurface flowRef="flow-wf" initialSetupTarget={target} />
        </QueryClientProvider>
      </ThemeProvider>
    );

    await waitFor(() =>
      expect(openTab).toHaveBeenCalledWith(
        expect.objectContaining({ type: "workflow", ref: "wf-new" })
      )
    );
  });

  it("finishes immediately when the flow's own workflow tab is active", async () => {
    const user = userEvent.setup();
    mockActiveTabId = "workflow:wf-new";
    renderSurface({
      flowRef: "flow-wf",
      initialSetupTarget: {
        kind: "workflow",
        id: "wf-new",
        projectId: "default",
        name: "My flow",
        ownsProject: false
      }
    });

    await user.click(screen.getByRole("button", { name: "Build" }));

    await waitFor(() => expect(closeTab).toHaveBeenCalledWith("guided-flow:flow-wf"));
    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: "workflow", ref: "wf-new" })
    );
  });

  it("offers a focused retry and bug report when opening the target project fails", async () => {
    const user = userEvent.setup();
    mockActiveTabId = "guided-flow:flow-wf";
    mockActiveProjectId = "current-project";
    openProject.mockResolvedValueOnce(false);
    renderSurface({
      flowRef: "flow-wf",
      initialSetupTarget: {
        kind: "workflow",
        id: "wf-new",
        projectId: "other-project",
        name: "My flow",
        ownsProject: false
      }
    });

    await user.click(screen.getByRole("button", { name: "Build" }));

    const retry = await screen.findByRole("button", { name: "Open your workflow" });
    await waitFor(() => expect(retry).toHaveFocus());
    expect(openTab).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Report this failure" }));
    expect(useBugReportStore.getState().context).toMatchObject({
      source: "manual",
      errorText: "Your workflow is ready, but its project did not open."
    });

    await user.click(retry);
    await waitFor(() =>
      expect(openTab).toHaveBeenCalledWith(
        expect.objectContaining({ type: "workflow", ref: "wf-new" })
      )
    );
  });

  it("opens a built app in view mode and opens the entities page after entity setup", async () => {
    const user = userEvent.setup();
    mockActiveTabId = "guided-flow:flow-app";
    const first = renderSurface({
      flowRef: "flow-app",
      initialSetupTarget: {
        kind: "app",
        id: "app-draft",
        projectId: "default",
        name: "New app",
        ownsProject: false
      }
    });
    await user.click(screen.getByRole("button", { name: "Finish app" }));
    await waitFor(() =>
      expect(openTab).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "application",
          ref: "app-42",
          mode: "view",
          title: "Invoice helper"
        })
      )
    );
    first.unmount();

    mockActiveTabId = "guided-flow:flow-entity";
    renderSurface({
      flowRef: "flow-entity",
      initialSetupTarget: {
        kind: "entity",
        id: "entity-draft",
        projectId: "default",
        name: "New reference",
        ownsProject: false
      }
    });
    await user.click(screen.getByRole("button", { name: "Finish entity" }));
    expect(openPageTab).toHaveBeenCalledWith("entities");
    expect(closeTab).toHaveBeenCalledWith("guided-flow:flow-entity");
  });

  it("creates a blank game and discards the setup workflow", async () => {
    const user = userEvent.setup();
    mockActiveTabId = "guided-flow:flow-game";
    renderSurface({
      flowRef: "flow-game",
      initialSetupTarget: {
        kind: "game",
        id: "wf-game",
        projectId: "default",
        name: "Dungeon",
        ownsProject: false
      }
    });

    await user.click(screen.getByRole("button", { name: "Blank 2D" }));

    await waitFor(() =>
      expect(openTab).toHaveBeenCalledWith(
        expect.objectContaining({ type: "game", ref: "game-7", title: "Dungeon" })
      )
    );
    expect(workflowDelete).toHaveBeenCalledWith({ id: "wf-game" });
  });

  it("deletes the draft document and closes the guided tab on Change flow", async () => {
    const user = userEvent.setup();
    mockActiveTabId = "guided-flow:flow-sb";
    renderSurface({
      flowRef: "flow-sb",
      initialSetupTarget: {
        kind: "storyboard",
        id: "b7",
        projectId: "p-current",
        name: "Board",
        ownsProject: false
      }
    });

    await user.click(screen.getByRole("button", { name: "Change flow" }));

    await waitFor(() => expect(storyboardDelete).toHaveBeenCalledWith({ id: "b7" }));
    expect(projectDelete).not.toHaveBeenCalled();
    expect(closeTab).toHaveBeenCalledWith("guided-flow:flow-sb");
  });
});
