/**
 * Starting a project: what Start creates, what the agent is handed, and which
 * ways to start Home shows before and after "Show all ways to start".
 */
import { useState } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import mockTheme from "../../../__mocks__/themeMock";
import useModelPreferencesStore from "../../../stores/ModelPreferencesStore";
import { useBugReportStore } from "../../../stores/BugReportStore";

// Each test renders the whole start page, studios row included, and drives it
// with userEvent, so a test takes several seconds and slower CI runners pass
// the 10 s default.
jest.setTimeout(30_000);

jest.mock("../CurrentProjectDocuments", () => ({
  __esModule: true,
  default: () => <div data-testid="current-project-documents" />
}));

jest.mock("../RecentProjects", () => ({
  __esModule: true,
  default: () => <div data-testid="recent-projects" />
}));
jest.mock("../../onboarding/LocalAgentsCard", () => ({
  __esModule: true,
  default: () => <div data-testid="local-agents-card" />
}));
jest.mock("../RecentChats", () => ({
  __esModule: true,
  default: () => <div data-testid="recent-chats" />
}));

jest.mock("../../portal/DashboardTemplates", () => ({
  __esModule: true,
  default: () => <div>Workflow examples</div>
}));

jest.mock("../../portal/DashboardExampleStoryboards", () => ({
  __esModule: true,
  default: () => <div>Storyboard examples</div>
}));

jest.mock("../../portal/DashboardExampleTimelines", () => ({
  __esModule: true,
  default: () => <div>Timeline examples</div>
}));

jest.mock("../../portal/DashboardExampleGames", () => ({
  __esModule: true,
  default: ({ onMakeGame }: { onMakeGame?: () => void }) => (
    <div>
      Game examples
      <button type="button" onClick={onMakeGame}>
        Make a game
      </button>
    </div>
  )
}));

const createProject = jest.fn(async () => ({
  id: "p9",
  name: "A spot for our desk lamp",
  kind: "launch-commercial",
  threadId: null,
  createdAt: "",
  updatedAt: ""
}));
const openProject = jest.fn(async () => true);
const createNewThread = jest.fn(async () => "chat-1");
// Image, Video and Read aloud open Create tabs; that module has its own suite.
const openCreateSession = jest.fn(async (..._args: unknown[]) => "session-1");
jest.mock("../../create/openCreateSession", () => ({
  ...jest.requireActual("../../create/openCreateSession"),
  openCreateSession: (...args: unknown[]) => openCreateSession(...args)
}));

// The Workflow card creates through the manager store, as the workspace's own
// surfaces do; the provider is mounted app-wide in `index.tsx`.
const managerCreateWorkflow = jest.fn(async () => ({ id: "wf-new" }));
jest.mock("../../../contexts/WorkflowManagerContext", () => ({
  __esModule: true,
  useWorkflowManager: <T,>(selector: (state: { create: jest.Mock }) => T) =>
    selector({ create: managerCreateWorkflow })
}));

jest.mock("../../../hooks/useProjects", () => ({
  useCreateProject: () => ({ mutateAsync: createProject }),
  useOpenProject: () => openProject,
  useProjectSummaries: () => ({ data: [] })
}));

let skills: { id: string; name: string; description: string; updatedAt: string; system: boolean }[] = [
  {
    id: "system:launch-commercial",
    name: "launch-commercial",
    description: "Turn a product page into a finished launch commercial.",
    updatedAt: "",
    system: true
  },
  {
    id: "s1",
    name: "house-style",
    description: "Our house grade and typography.",
    updatedAt: "",
    system: false
  }
];
const useSkillsOptions = jest.fn();
jest.mock("../../../hooks/skills/useSkills", () => ({
  useSkills: (options: unknown) => {
    useSkillsOptions(options);
    return { data: skills };
  }
}));

let mockNoEntities = false;
jest.mock("../../../serverState/useEntities", () => ({
  useEntities: () => ({
    data: mockNoEntities ? [] : [
      {
        id: "e1",
        kind: "prop",
        name: "Aurora lamp",
        descriptor: "a warm desk lamp",
        reference_images: [
          {
            type: "image",
            uri: "asset://entity-ref",
            asset_id: "entity-ref"
          }
        ]
      }
    ]
  })
}));

const createWorkflow = jest.fn(async () => undefined);
const createModelDocument = jest.fn(async () => undefined);
const catalogOptions = jest.fn();
jest.mock("../../workspace/newDocumentCatalog", () => ({
  TEXT_FILE_TEMPLATES: [
    { label: "Markdown (.md)", filename: "Untitled.md", mimeType: "text/markdown", content: "" }
  ],
  useNewDocumentCatalog: (options: unknown, onCreated?: () => void) => {
    catalogOptions(options);
    return {
      entries: [
        {
          key: "workflow",
          label: "Workflow",
          menuLabel: "New workflow",
          type: "workflow",
          icon: null,
          create: async () => {
            await createWorkflow();
            onCreated?.();
          }
        },
        {
          key: "text",
          label: "Text",
          menuLabel: "New text file…",
          type: "text",
          icon: null,
          submenu: "texts"
        },
        {
          key: "model3d",
          label: "3D model",
          menuLabel: "New 3D model",
          type: "model3d",
          icon: null,
          create: async () => {
            await createModelDocument();
            onCreated?.();
          }
        }
      ],
      createTextFile: jest.fn(),
      createBlankStoryboard: jest.fn(),
      installStoryboardExample: jest.fn(),
      creating: null
    };
  }
}));

const createAsset = jest.fn();
const getAsset = jest.fn();
jest.mock("../../../stores/AssetStore", () => ({
  useAssetStore: Object.assign(
    <T,>(selector: (state: { get: jest.Mock }) => T) => selector({ get: getAsset }),
    { getState: () => ({ createAsset }) }
  )
}));

const createStoryboard = jest.fn(async () => ({
  id: "b7",
  projectId: "p9",
  name: "A spot for our desk lamp"
}));
jest.mock("../../../hooks/storyboard/useStoryboards", () => ({
  useExampleStoryboards: () => ({ data: [], isLoading: false }),
  useCreateStoryboard: () => ({ mutateAsync: createStoryboard })
}));

// The other document flows' creates. Each card makes its document before the
// surface becomes the flow, so the surface renders these hooks on every mount.
const createTimeline = jest.fn(async () => ({ id: "seq-1" }));
const seedTimelineDetail = jest.fn();
const deleteTimeline = jest.fn(async () => undefined);
jest.mock("../../../hooks/useTimelineSequence", () => ({
  __esModule: true,
  useCreateTimeline: () => ({ mutateAsync: createTimeline }),
  useDeleteTimeline: () => ({ mutateAsync: deleteTimeline }),
  useSeedTimelineDetail: () => seedTimelineDetail
}));
const createScript = jest.fn(async () => ({ id: "script-1" }));
jest.mock("../../../hooks/script/useScripts", () => ({
  __esModule: true,
  useCreateScript: () => ({ mutateAsync: createScript })
}));
const patchedSequence = {
  id: "seq-1",
  setup: { stage: "idea" as const, brief: "b7" }
};
const timelineUpdate = jest.fn().mockResolvedValue(patchedSequence);
// "Change flow" takes the brief the host hands it, then deletes the draft and
// the project row the card made.
const storyboardDelete = jest.fn().mockResolvedValue({ ok: true });
const workflowDelete = jest.fn().mockResolvedValue({ ok: true });
const projectDelete = jest.fn().mockResolvedValue({ ok: true });
const createGame = jest.fn(async () => ({ game: { id: "game-1" } }));
let mockDocumentTotal: number | null = 3;
jest.mock("../../../trpc/client", () => ({
  __esModule: true,
  trpc: {
    projects: {
      documentPage: {
        useQuery: () => ({
          data:
            mockDocumentTotal === null
              ? undefined
              : { total: mockDocumentTotal, documents: [] }
        })
      }
    }
  },
  trpcClient: {
    games: { create: { mutate: createGame } },
    timeline: { update: { mutate: timelineUpdate } },
    storyboards: {
      delete: { mutate: (input: { id: string }) => storyboardDelete(input) }
    },
    workflows: {
      delete: { mutate: (input: { id: string }) => workflowDelete(input) }
    },
    projects: {
      delete: { mutate: (input: { id: string }) => projectDelete(input) }
    }
  }
}));

// Each flow's host is exercised by its own suite; here they only have to be
// the thing the surface swapped itself for.
jest.mock("../../setup/video/VideoSetupHost", () => ({
  __esModule: true,
  default: ({
    sequenceId,
    active = true,
    onStartFromScript
  }: {
    sequenceId: string;
    active?: boolean;
    onStartFromScript?: (
      brief: string,
      creativeContext?: { schema_version: 1; tone?: string }
    ) => void;
  }) => (
    <div data-testid="setup-flow" data-active={String(active)}>
      {sequenceId}
      <button
        type="button"
        onClick={() => onStartFromScript?.("A spot for our desk lamp")}
      >
        Start from a script
      </button>
      <button
        type="button"
        onClick={() =>
          onStartFromScript?.("A spot for our desk lamp", {
            schema_version: 1,
            tone: "Warm, minimal, night-time mood"
          })
        }
      >
        Start from a script with context
      </button>
    </div>
  )
}));
jest.mock("../../setup/entity/EntitySetupHost", () => ({
  __esModule: true,
  default: ({ initialDescriptor }: { initialDescriptor: string }) => (
    <div data-testid="setup-flow">entity:{initialDescriptor}</div>
  )
}));
jest.mock("../../setup/script/ScriptSetupHost", () => ({
  __esModule: true,
  default: ({ scriptId }: { scriptId: string }) => (
    <div data-testid="setup-flow">{scriptId}</div>
  )
}));
const exampleCopyId = jest.fn();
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
      package_name?: string;
      tags?: string[];
      description?: string;
    }) => Promise<string | null>;
    onFinish: (result: null) => void;
  }) => (
    <div data-testid="setup-flow">
      {workflowId}
      <button
        type="button"
        // As the real flow does: the copy resolves, then it finishes — in the
        // same tick, which is what the stale-target bug rode on.
        onClick={() =>
          void onStartFromExample({
            id: "movie_posters.json",
            name: "Movie Posters",
            package_name: "nodetool-base",
            tags: [],
            description: "Posters from a logline"
          }).then((id) => {
            exampleCopyId(id);
            onFinish(null);
          })
        }
      >
        Copy the example
      </button>
      <button type="button" onClick={() => onFinish(null)}>
        Build
      </button>
    </div>
  )
}));

jest.mock("../../setup/app/AppSetupHost", () => ({
  __esModule: true,
  default: ({
    initialBrief,
    onFinish
  }: {
    initialBrief: string;
    onFinish: (app: { appId: string; name: string }) => void;
  }) => (
    <div data-testid="app-setup-flow">
      {initialBrief}
      <button
        type="button"
        onClick={() => onFinish({ appId: "app-1", name: "Blurb page" })}
      >
        Finish app
      </button>
    </div>
  )
}));

jest.mock("../../setup/game/GameSetupHost", () => ({
  __esModule: true,
  default: ({ workflowId }: { workflowId: string }) => (
    <div data-testid="game-setup-flow">{workflowId}</div>
  )
}));

// The flow's real host runs the board's server sync and agent bridge; this
// suite only asks whether the surface swapped itself for it.
jest.mock("../../setup/storyboard/StoryboardSetupHost", () => ({
  __esModule: true,
  default: ({
    boardId,
    onChangeFlow
  }: {
    boardId: string;
    onChangeFlow?: (brief: string) => void | Promise<void>;
  }) => (
    <div data-testid="setup-flow">
      {boardId}
      {/* The real host reads the live store; here it just hands over what the
          creator would have typed into step 1. */}
      <button
        type="button"
        onClick={() => void onChangeFlow?.("A board I did not want")}
      >
        Change flow
      </button>
    </div>
  )
}));

const closeTab = jest.fn();
const openTab = jest.fn();
const setActiveTab = jest.fn();
const setActiveProjectId = jest.fn();
const setGuidedFlowTarget = jest.fn();
// The tab on screen. Opening a guided tab makes it the active one, as the
// real store does; a test moves it elsewhere to put the flow in the background.
let mockActiveTabId: string | null = null;
const mockTabsStoreState = () => ({
  closeTab,
  openTab,
  openForegroundTab: openTab,
  tabs: [] as [],
  personalProjectId: null,
  activeTabId: mockActiveTabId,
  setActiveTab,
  setActiveProjectId,
  setGuidedFlowTarget
});
jest.mock("../../../stores/WorkspaceTabsStore", () => ({
  ...jest.requireActual("../../../stores/WorkspaceTabsStore"),
  useWorkspaceTabsStore: Object.assign(
    <T,>(selector: (s: ReturnType<typeof mockTabsStoreState>) => T) =>
      selector(mockTabsStoreState()),
    { getState: mockTabsStoreState }
  )
}));

const addNotification = jest.fn();
const removeNotificationsByKey = jest.fn();
jest.mock("../../../stores/NotificationStore", () => ({
  useNotificationStore: <T,>(
    selector: (s: {
      addNotification: jest.Mock;
      removeNotificationsByKey: jest.Mock;
    }) => T
  ) => selector({ addNotification, removeNotificationsByKey })
}));

// The surface reads the chat's model selection to decide whether the project
// agent could actually send its opening turn, and writes it back when a model
// is picked from this screen's own menu.
let selectedModel: { provider: string; id: string; name?: string } = {
  provider: "anthropic",
  id: "claude-sonnet-5"
};
const setSelectedModel = jest.fn();
const mockChatStoreState = () => ({
  selectedModel,
  setSelectedModel,
  createNewThread
});
jest.mock("../../../stores/GlobalChatStore", () => ({
  __esModule: true,
  default: Object.assign(
    <T,>(selector: (s: ReturnType<typeof mockChatStoreState>) => T) =>
      selector(mockChatStoreState()),
    { getState: mockChatStoreState }
  )
}));

// The real dialog fans out a query per provider; this surface only needs the
// picked model to reach the store.
jest.mock("../../model_menu/LanguageModelMenuDialog", () => ({
  __esModule: true,
  default: ({
    open,
    onModelChange,
    selectedModel: current
  }: {
    open: boolean;
    onModelChange?: (model: unknown) => void;
    selectedModel?: { id: string; provider?: string };
  }) =>
    open ? (
      <>
      {current && (
        <span data-testid="picker-current">
          {`${current.provider}/${current.id}`}
        </span>
      )}
      <button
        type="button"
        onClick={() =>
          onModelChange?.({
            type: "language_model",
            provider: "anthropic",
            id: "claude-sonnet-5",
            name: "Claude Sonnet 5"
          })
        }
      >
        Pick Claude
      </button>
      </>
    ) : null
}));

let hasConfiguredProvider = true;
jest.mock("../../../hooks/useHasConfiguredProvider", () => ({
  useHasConfiguredProvider: () => hasConfiguredProvider,
  useLanguageProviderReadiness: () => ({
    ready: hasConfiguredProvider,
    loading: false
  })
}));

const openPageTab = jest.fn();
const openExamplesTab = jest.fn();
jest.mock("../../workspace/openPageTab", () => ({
  openPageTab: (key: string) => openPageTab(key),
  openExamplesTab: (tab?: string) => openExamplesTab(tab)
}));

// The `@` picker's search fans out to the asset store and the entity library;
// this surface only needs the picked row to reach the prompt.
let mockMentionAssets: unknown[] = [];
jest.mock(
  "../../node_types/editing/promptComposer/useAssetMentionSearch",
  () => ({
    useAssetMentionSearch: (query: string | null) => ({
      activeTab: "recent",
      setActiveTab: jest.fn(),
      entities:
        query === null
          ? []
          : [
              {
                id: "e1",
                kind: "prop",
                name: "Aurora lamp",
                descriptor: "a warm desk lamp",
                reference_images: []
              }
            ],
      displayedAssets: query === null ? [] : mockMentionAssets,
      hasMoreSaved: false,
      loadMoreSaved: jest.fn(),
      handleRename: jest.fn()
    })
  })
);

const handleCreateNewWorkflow = jest.fn(async () => undefined);
jest.mock("../../../hooks/useWorkflowActions", () => ({
  useWorkflowActions: () => ({ handleCreateNewWorkflow })
}));

import NewProjectSurface from "../NewProjectSurface";
import { clearChatTurn, peekChatTurn } from "../../chat/pendingChatTurn";
import useOnboardingStore from "../../../stores/OnboardingStore";
import { useNewTabMenuStore } from "../../../stores/NewTabMenuStore";
import { useProviderOnboardingStore } from "../../../stores/ProviderOnboardingStore";
import type { Asset } from "../../../stores/ApiTypes";
import useSubscriptionOnboardingStore from "../../../stores/SubscriptionOnboardingStore";

// The real tab store behind the suite's selector mock: `creationProjectId`
// reads it, so a "current project" pick files where these tests point it.
const actualTabsStore: typeof import("../../../stores/WorkspaceTabsStore") =
  jest.requireActual("../../../stores/WorkspaceTabsStore");

type FlowTab = { ref: string; setupTarget: NonNullable<import("../../../stores/WorkspaceTabsStore").WorkspaceTab["setupTarget"]> };

/** A flow card by its kind: the four primary cards read "Create <kind>". */
const flowCardName = (title: string): RegExp =>
  new RegExp(`^(Create )?${title} `, "i");

/**
 * Renders Home. Most tests drive what sits behind "Show all ways to start"
 * (skill chips, Studios, examples), so the fold opens unless `unfold` is
 * false; the fold has its own tests.
 */
const renderSurface = (
  initialFlowTab: FlowTab | null = null,
  expandFormats = true,
  unfold = true
) => {
  const client = new QueryClient();
  let activateFlowTab: (tab: FlowTab) => void = () => {};
  mockActiveTabId = initialFlowTab ? `guided-flow:${initialFlowTab.ref}` : null;
  const Surface = () => {
    const [flowTab, setFlowTab] = useState(initialFlowTab);
    activateFlowTab = setFlowTab;
    return flowTab
      ? <NewProjectSurface key={flowTab.ref} flowRef={flowTab.ref} initialSetupTarget={flowTab.setupTarget} />
      : <NewProjectSurface />;
  };
  openTab.mockImplementation((input: { type: string; ref: string; setupTarget?: FlowTab["setupTarget"] }) => {
    if (input.type === "guided-flow" && input.setupTarget) {
      mockActiveTabId = `guided-flow:${input.ref}`;
      activateFlowTab({ ref: input.ref, setupTarget: input.setupTarget });
    }
    return `${input.type}:${input.ref}`;
  });
  const view = render(
    <ThemeProvider theme={mockTheme}>
      <Surface />
    </ThemeProvider>,
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      )
    }
  );
  const moreFormats = screen.queryByRole("button", { name: /^More creation types/ });
  if (expandFormats && moreFormats) {
    fireEvent.click(moreFormats);
  }
  const showAllWays = screen.queryByRole("button", { name: "Show all ways to start" });
  if (unfold && showAllWays) {
    fireEvent.click(showAllWays);
  }
  return {
    ...view,
    refresh: () => view.rerender(
      <ThemeProvider theme={mockTheme}>
        <Surface />
      </ThemeProvider>
    )
  };
};

beforeEach(() => {
  jest.clearAllMocks();
  mockMentionAssets = [];
  localStorage.clear();
  sessionStorage.clear();
  openProject.mockResolvedValue(true);
  hasConfiguredProvider = true;
  selectedModel = { provider: "anthropic", id: "claude-sonnet-5" };
  mockDocumentTotal = 3;
  useModelPreferencesStore.setState({ defaults: {} });
  actualTabsStore.useWorkspaceTabsStore.setState({ activeProjectId: null, personalProjectId: null });
  clearChatTurn("chat-1");
  // Most tests describe the surface after a first result, where the
  // getting-started checklist shows. The first-run starters have their own.
  useOnboardingStore.setState({
    completedSteps: [],
    dismissed: false,
    ideaDescribed: false,
    firstResult: true
  });
  skills = [
    {
      id: "system:launch-commercial",
      name: "launch-commercial",
      description: "Turn a product page into a finished launch commercial.",
      updatedAt: "",
      system: true
    },
    {
      id: "s1",
      name: "house-style",
      description: "Our house grade and typography.",
      updatedAt: "",
      system: false
    }
  ];
  useProviderOnboardingStore.setState({ open: false });
  mockNoEntities = false;
});

describe("NewProjectSurface", () => {
  // UX research study 4: newcomers read the home box as a document builder
  // and went looking for a chat to ask their question.
  it("says the home box answers questions as well as making things", () => {
    renderSurface();

    expect(
      screen.getByText(/Ask a question, or describe what to make/)
    ).toBeInTheDocument();
  });

  it("offers every skill as a starter, the user's own and the shipped ones", () => {
    renderSurface();
    expect(useSkillsOptions).toHaveBeenCalledWith({ includeSystem: true });
    expect(
      screen.getByRole("button", { name: "Launch commercial" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "House style" })
    ).toBeInTheDocument();
  });

  // A pill is a shortcut for typing the command: the prompt stays the one
  // record of what the agent is handed.
  it("writes the picked starter into the prompt, and says what it does", async () => {
    renderSurface();
    const prompt = screen.getByPlaceholderText(/Describe what you want to create/);
    expect(
      screen.getByText(/Pick a skill to start from/)
    ).toBeInTheDocument();

    await userEvent.type(prompt, "A spot for our desk lamp");
    const pill = screen.getByRole("button", { name: "Launch commercial" });
    await userEvent.click(pill);
    expect(prompt).toHaveValue("/launch-commercial A spot for our desk lamp");
    expect(pill).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByText("Turn a product page into a finished launch commercial.")
    ).toBeInTheDocument();
    // The caret is back in the box, so the user keeps typing.
    expect(prompt).toHaveFocus();

    // Pressing the picked starter again takes the command out.
    await userEvent.click(pill);
    expect(prompt).toHaveValue("A spot for our desk lamp");
    expect(pill).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByText(/Pick a skill to start from/)
    ).toBeInTheDocument();
  });

  it("swaps one starter for another in place", async () => {
    renderSurface();
    const prompt = screen.getByPlaceholderText(/Describe what you want to create/);
    await userEvent.click(
      screen.getByRole("button", { name: "Launch commercial" })
    );
    await userEvent.click(screen.getByRole("button", { name: "House style" }));
    expect(prompt).toHaveValue("/house-style ");
    expect(
      screen.getByRole("button", { name: "Launch commercial" })
    ).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByRole("button", { name: "House style" })
    ).toHaveAttribute("aria-pressed", "true");
  });

  // BUG: a starter picked from `/` stayed the project's kind after its command
  // was deleted from the prompt, and a hand-typed one never counted at all.
  it("lights the pill for a hand-typed command and clears it when deleted", async () => {
    renderSurface();
    const prompt = screen.getByPlaceholderText(/Describe what you want to create/);
    await userEvent.type(prompt, "/house-style{Escape} our lamp");
    expect(
      screen.getByRole("button", { name: "House style" })
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByText("Our house grade and typography.")
    ).toBeInTheDocument();

    await userEvent.clear(prompt);
    await userEvent.type(prompt, "our lamp");
    expect(
      screen.getByRole("button", { name: "House style" })
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("folds the row past eight starters, keeping the picked one in view", async () => {
    skills = Array.from({ length: 12 }, (_, index) => ({
      id: `s${index}`,
      name: `skill-${String.fromCharCode(97 + index)}`,
      description: `Skill ${index}.`,
      updatedAt: "",
      system: true
    }));
    renderSurface();
    const row = screen.getByRole("group", { name: "Start from a skill" });
    expect(within(row).getAllByRole("button")).toHaveLength(9);
    expect(
      within(row).queryByRole("button", { name: "Skill l" })
    ).not.toBeInTheDocument();

    // Typed from `/`, a hidden starter is shown lit rather than left folded.
    await userEvent.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "/skill-l{Escape} our lamp"
    );
    expect(
      within(row).getByRole("button", { name: "Skill l" })
    ).toHaveAttribute("aria-pressed", "true");

    await userEvent.click(within(row).getByRole("button", { name: "3 more" }));
    expect(within(row).getAllByRole("button")).toHaveLength(13);
    await userEvent.click(
      within(row).getByRole("button", { name: "Show fewer" })
    );
    expect(within(row).getAllByRole("button")).toHaveLength(10);
  });

  it("shows no starter row when there are no skills", () => {
    skills = [];
    renderSurface();
    expect(
      screen.queryByText(/Pick a skill to start from/)
    ).not.toBeInTheDocument();
  });

  it("shows no estimate when no past project of the starter was priced", () => {
    renderSurface();
    expect(screen.queryByText(/est\. \$/)).not.toBeInTheDocument();
  });

  it("cannot start until something is asked for", async () => {
    renderSurface();
    expect(screen.getByRole("button", { name: "Send to chat" })).toBeDisabled();
    await userEvent.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "A spot for our desk lamp"
    );
    expect(screen.getByRole("button", { name: "Send to chat" })).toBeEnabled();
  });

  it("opens a normal chat in the current project with the composed turn", async () => {
    actualTabsStore.useWorkspaceTabsStore.setState({ activeProjectId: "current-project" });
    renderSurface();
    await userEvent.click(
      screen.getByRole("button", { name: "Launch commercial" })
    );
    await userEvent.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "A spot for our desk lamp"
    );
    await userEvent.click(screen.getByRole("button", { name: "References · none" }));
    await userEvent.click(screen.getByText("Aurora lamp"));
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: /^References for this project/ })
      ).not.toBeInTheDocument()
    );
    await userEvent.click(screen.getByRole("button", { name: "Send to chat" }));

    await waitFor(() => expect(createNewThread).toHaveBeenCalledWith(
      undefined, null, { projectId: "current-project" }
    ));
    expect(openTab).toHaveBeenCalledWith({
      type: "chat",
      ref: "chat-1",
      mode: "view",
      title: "New chat",
      projectId: "current-project"
    });
    expect(createProject).not.toHaveBeenCalled();
    expect(openProject).not.toHaveBeenCalled();
    expect(closeTab).toHaveBeenCalledWith("project-new:new");

    // The staged turn is the prompt as written, command and all, plus the
    // entities picked from the button as `entity://<id>` tokens, the form the
    // chat composer writes.
    const staged = peekChatTurn("chat-1");
    expect(staged).not.toBeNull();
    const text = staged?.[0].type === "text" ? staged[0].text : "";
    expect(text).toBe(
      "/launch-commercial A spot for our desk lamp\n\n" +
        "Use these entities: entity://e1."
    );
  });

  it("starts the chat in a new project only when the New project pill is on", async () => {
    actualTabsStore.useWorkspaceTabsStore.setState({ activeProjectId: "current-project" });
    renderSurface();
    await userEvent.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "A spot for our desk lamp"
    );
    const pill = screen.getByRole("button", { name: "New project" });
    expect(pill).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(pill);
    expect(pill).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByRole("button", { name: "Send to chat" }));

    await waitFor(() =>
      expect(createProject).toHaveBeenCalledWith({ name: "A spot for our desk lamp" })
    );
    await waitFor(() =>
      expect(createNewThread).toHaveBeenCalledWith(undefined, null, { projectId: "p9" })
    );
    expect(openProject).toHaveBeenCalledWith({
      id: "p9",
      name: "A spot for our desk lamp"
    });
    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: "chat", ref: "chat-1", projectId: "p9" })
    );
  });

  it("starts a guided flow in a new project when the New project pill is on", async () => {
    actualTabsStore.useWorkspaceTabsStore.setState({ activeProjectId: "current-project" });
    renderSurface();
    await userEvent.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "A spot for our desk lamp"
    );
    await userEvent.click(screen.getByRole("button", { name: "New project" }));
    const cards = screen.getByRole("group", { name: "Start with a guided flow" });
    await userEvent.click(within(cards).getByRole("button", { name: /^Create image / }));

    await waitFor(() => expect(openCreateSession).toHaveBeenCalled());
    expect(createProject).toHaveBeenCalledWith({ name: "A spot for our desk lamp" });
    expect(openCreateSession).toHaveBeenCalledWith(
      "p9",
      expect.objectContaining({ title: "A spot for our desk lamp", mode: "image" })
    );
  });

  it("uploads reference images before staging the opening chat turn", async () => {
    createAsset.mockResolvedValue({
      id: "reference-asset",
      name: "lamp.png",
      content_type: "image/png",
      thumb_url: "https://example.test/lamp-thumb.png",
      get_url: "https://example.test/lamp.png"
    });
    renderSurface();
    await userEvent.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "Make a lamp ad"
    );
    await userEvent.upload(
      screen.getByLabelText("Attach files"),
      new File(["image bytes"], "lamp.png", { type: "image/png" })
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Files · 1" })).toBeInTheDocument()
    );
    await userEvent.click(screen.getByRole("button", { name: "Send to chat" }));

    await waitFor(() => expect(peekChatTurn("chat-1")).not.toBeNull());
    expect(createAsset.mock.calls[0]?.[0]).toMatchObject({ name: "lamp.png" });
    expect(peekChatTurn("chat-1")?.[1]).toEqual({
      type: "image_url",
      image: { type: "image", uri: "asset://reference-asset.png" }
    });
  });

  // UX research study 15: people asked the home box about a notes file, and
  // its only attach control refused anything but a picture.
  it("attaches a text file as a named file, next to a picture", async () => {
    createAsset.mockImplementation(async (file: File) => ({
      id: file.name === "lamp.png" ? "lamp-asset" : "notes-asset",
      name: file.name,
      content_type: file.type
    }));
    renderSurface();
    await userEvent.upload(screen.getByLabelText("Attach files"), [
      new File(["notes"], "meeting-notes.txt", { type: "text/plain" }),
      new File(["image bytes"], "lamp.png", { type: "image/png" })
    ]);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Files · 2" })).toBeInTheDocument()
    );
    expect(createAsset).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "meeting-notes.txt" })).toBeInTheDocument();
    expect(addNotification).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "warning" })
    );
  });

  it("leaves a text file out of the image flow's references and says so", async () => {
    createAsset.mockImplementation(async (file: File) => ({
      id: file.name === "lamp.png" ? "lamp-asset" : "notes-asset",
      name: file.name,
      content_type: file.type
    }));
    renderSurface();
    await userEvent.upload(screen.getByLabelText("Attach files"), [
      new File(["notes"], "meeting-notes.txt", { type: "text/plain" }),
      new File(["image bytes"], "lamp.png", { type: "image/png" })
    ]);
    await screen.findByRole("button", { name: "Files · 2" });
    const cards = screen.getByRole("group", {
      name: "Start with a guided flow"
    });
    await userEvent.click(within(cards).getByRole("button", { name: /^Create image / }));

    await waitFor(() => expect(openCreateSession).toHaveBeenCalled());
    expect(openCreateSession).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        mode: "image_edit",
        references: [expect.objectContaining({ assetId: "lamp-asset" })]
      })
    );
    await waitFor(() =>
      expect(addNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining("Left on this screen: 1 attached file.")
        })
      )
    );
  });

  // Files with no prompt leave the chat send off. The composer says so and
  // offers a one-click start for what was attached instead of a faded button.
  describe("next step for attached files", () => {
    const attach = async (...files: File[]): Promise<HTMLElement> => {
      createAsset.mockImplementation(async (file: File) => ({
        id: `${file.name}-asset`,
        name: file.name,
        content_type: file.type
      }));
      renderSurface();
      await userEvent.upload(screen.getByLabelText("Attach files"), files);
      return screen.findByRole("group", { name: "Start from your files" });
    };
    const actionNames = (group: HTMLElement): string[] =>
      within(group)
        .getAllByRole("button")
        .map((button) => button.textContent ?? "");

    it("animates attached pictures, and hides once the prompt has words", async () => {
      const actions = await attach(
        new File(["image bytes"], "shot-10.jpg", { type: "image/jpeg" })
      );
      expect(
        within(actions).getByText(/Files attached\. Describe what to make/)
      ).toBeInTheDocument();
      expect(actionNames(actions)).toEqual([
        "Animate into a video",
        "Make new images",
        "Ask about them"
      ]);

      await userEvent.type(screen.getByLabelText("Chat prompt"), "a fox");
      expect(
        screen.queryByRole("group", { name: "Start from your files" })
      ).not.toBeInTheDocument();
      await userEvent.clear(screen.getByLabelText("Chat prompt"));

      await userEvent.click(
        within(
          screen.getByRole("group", { name: "Start from your files" })
        ).getByRole("button", { name: "Animate into a video" })
      );
      await waitFor(() => expect(openCreateSession).toHaveBeenCalled());
      expect(openCreateSession).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          mode: "image_to_video",
          references: [expect.objectContaining({ assetId: "shot-10.jpg-asset" })]
        })
      );
    });

    it("opens an attached clip as a retake of that clip", async () => {
      const actions = await attach(
        new File(["video bytes"], "take-3.mp4", { type: "video/mp4" })
      );
      expect(actionNames(actions)).toEqual(["Edit the video", "Ask about them"]);

      await userEvent.click(
        within(actions).getByRole("button", { name: "Edit the video" })
      );
      await waitFor(() => expect(openCreateSession).toHaveBeenCalled());
      expect(openCreateSession).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          mode: "retake",
          references: [
            expect.objectContaining({
              assetId: "take-3.mp4-asset",
              contentType: "video/mp4"
            })
          ]
        })
      );
    });

    it("turns an attached document into a script that carries it", async () => {
      const actions = await attach(
        new File(["scene one"], "pilot.docx", {
          type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        })
      );
      expect(actionNames(actions)).toEqual(["Turn into a script", "Ask about them"]);

      await userEvent.click(
        within(actions).getByRole("button", { name: "Turn into a script" })
      );
      await waitFor(() => expect(createScript).toHaveBeenCalled());
      expect(JSON.stringify(createScript.mock.calls[0])).toContain(
        "pilot.docx-asset"
      );
    });

    it("writes a question about an archive into the prompt and enables send", async () => {
      const actions = await attach(
        new File(["zip bytes"], "assets.zip", { type: "application/zip" })
      );
      expect(actionNames(actions)).toEqual(["Ask about them"]);

      await userEvent.click(
        within(actions).getByRole("button", { name: "Ask about them" })
      );
      const promptBox = screen.getByLabelText("Chat prompt");
      expect(promptBox).toHaveValue(
        "Look at the attached files and suggest what I could make from them."
      );
      expect(promptBox).toHaveFocus();
      expect(screen.getByRole("button", { name: "Send to chat" })).toBeEnabled();
    });
  });

  // A card started mid-upload would take only the images already uploaded,
  // and say it took them all.
  it("holds the entry cards while reference images upload", async () => {
    let finishUpload: (() => void) | undefined;
    createAsset.mockImplementation(
      () => new Promise((resolve) => {
        finishUpload = () => resolve({
          id: "reference-asset",
          name: "lamp.png",
          content_type: "image/png"
        });
      })
    );
    renderSurface();
    await userEvent.upload(
      screen.getByLabelText("Attach files"),
      new File(["image bytes"], "lamp.png", { type: "image/png" })
    );
    const cards = screen.getByRole("group", {
      name: "Start with a guided flow"
    });

    expect(
      within(cards).getByRole("button", { name: /^Create image / })
    ).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(within(cards).getByRole("button", { name: /^Create image / }));

    finishUpload?.();
    await waitFor(() =>
      expect(
        within(cards).getByRole("button", { name: /^Create image / })
      ).not.toHaveAttribute("aria-disabled", "true")
    );
  });

  // The image flow takes three references; the rest are named, not dropped
  // without a word.
  it("says which reference images the image flow leaves behind", async () => {
    let count = 0;
    createAsset.mockImplementation(async () => {
      count += 1;
      return { id: `ref-${count}`, name: `ref-${count}.png`, content_type: "image/png" };
    });
    renderSurface();
    await userEvent.upload(
      screen.getByLabelText("Attach files"),
      [1, 2, 3, 4, 5].map(
        (n) => new File(["bytes"], `ref-${n}.png`, { type: "image/png" })
      )
    );
    await screen.findByRole("button", { name: "Files · 5" });
    const cards = screen.getByRole("group", {
      name: "Start with a guided flow"
    });
    await userEvent.click(within(cards).getByRole("button", { name: /^Create image / }));

    await waitFor(() =>
      expect(addNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining("Left on this screen: 2 attached files.")
        })
      )
    );
  });

  it("waits for reference image uploads before chat can start", async () => {
    let finishUpload: (() => void) | undefined;
    createAsset.mockImplementation(
      () => new Promise((resolve) => {
        finishUpload = () => resolve({
          id: "reference-asset",
          name: "lamp.png",
          content_type: "image/png"
        });
      })
    );
    renderSurface();
    await userEvent.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "Make a lamp ad"
    );
    await userEvent.upload(
      screen.getByLabelText("Attach files"),
      new File(["image bytes"], "lamp.png", { type: "image/png" })
    );

    expect(screen.getByRole("button", { name: "Send to chat" })).toBeDisabled();
    expect(createNewThread).not.toHaveBeenCalled();
    finishUpload?.();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Send to chat" })).toBeEnabled()
    );
  });

  it("starts on Ctrl+Enter, and keeps Enter for a new line", async () => {
    renderSurface();
    const prompt = screen.getByPlaceholderText(/Describe what you want to create/);
    await userEvent.type(prompt, "A spot for our desk lamp{Enter}warm");
    expect(createNewThread).not.toHaveBeenCalled();
    expect(prompt).toHaveValue("A spot for our desk lamp\nwarm");

    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(createNewThread).toHaveBeenCalled());
  });

  it("starts with no starter, and then sends the prompt alone", async () => {
    renderSurface();
    await userEvent.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "A spot for our desk lamp"
    );
    await userEvent.click(screen.getByRole("button", { name: "Send to chat" }));

    await waitFor(() => expect(createNewThread).toHaveBeenCalled());
    const staged = peekChatTurn("chat-1");
    const text = staged?.[0].type === "text" ? staged[0].text : "";
    expect(text).toBe("A spot for our desk lamp");
  });

  it("opens the prompt in a Create tab when a media goal is picked", async () => {
    renderSurface();
    const goals = screen.getByRole("group", { name: "What to start" });
    expect(within(goals).getByRole("button", { name: "Chat" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "A desk lamp at dusk"
    );
    await userEvent.click(within(goals).getByRole("button", { name: "Video" }));
    await userEvent.click(screen.getByRole("button", { name: "Open in Create" }));

    await waitFor(() => expect(openCreateSession).toHaveBeenCalled());
    expect(openCreateSession).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ mode: "video", prompt: "A desk lamp at dusk" })
    );
    expect(createNewThread).not.toHaveBeenCalled();
  });

  // Study 25 C1: "+ New" lists the same blank documents, so Home has no grid.
  it("shows no blank-document grid, unfolded or not", () => {
    renderSurface();
    expect(screen.queryByRole("button", { name: /^Workflow$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Text ▸$/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/opens as a loose tab/)).not.toBeInTheDocument();
    expect(catalogOptions).not.toHaveBeenCalledWith({ projectId: "default" });
  });

  it("starts Game from its card with the current project's brief", async () => {
    actualTabsStore.useWorkspaceTabsStore.setState({ activeProjectId: "project-current" });
    renderSurface();
    await userEvent.type(screen.getByRole("textbox", { name: "Chat prompt" }), "A fox collects acorns");
    const cards = screen.getByRole("group", { name: "Start with a guided flow" });
    const game = within(cards).getByRole("button", { name: /^Game / });
    game.focus();
    await userEvent.keyboard("{Enter}");

    expect(await screen.findByTestId("game-setup-flow")).toHaveTextContent("wf-new");
    expect(managerCreateWorkflow).toHaveBeenCalledWith(expect.objectContaining({
      project_id: "project-current",
      settings: expect.objectContaining({
        game: expect.objectContaining({ brief: "A fox collects acorns" })
      })
    }));
    expect(createProject).not.toHaveBeenCalled();
  });

  it("opens a blank 3D model from Home without a provider or a prompt", async () => {
    hasConfiguredProvider = false;
    renderSurface();
    const cards = screen.getByRole("group", { name: "Start with a guided flow" });
    const model = within(cards).getByRole("button", { name: /^3D model / });
    model.focus();
    await userEvent.keyboard("{Enter}");

    expect(createModelDocument).toHaveBeenCalledTimes(1);
    expect(catalogOptions).toHaveBeenCalledWith({});
    expect(useProviderOnboardingStore.getState().open).toBe(false);
    expect(createProject).not.toHaveBeenCalled();
    expect(createNewThread).not.toHaveBeenCalled();
  });

  it("blocks duplicate creation and other starts while a Home model opens", async () => {
    let finishCreation: () => void = () => {};
    createModelDocument.mockImplementationOnce(() => new Promise<undefined>((resolve) => {
      finishCreation = () => resolve(undefined);
    }));
    renderSurface();
    await userEvent.type(screen.getByRole("textbox", { name: "Chat prompt" }), "A new game");
    const cards = screen.getByRole("group", { name: "Start with a guided flow" });
    const model = within(cards).getByRole("button", { name: /^3D model / });
    await userEvent.dblClick(model);

    expect(createModelDocument).toHaveBeenCalledTimes(1);
    // A card that turns off gains a tooltip, which remounts it: query again.
    const modelCard = (): HTMLElement =>
      within(cards).getByRole("button", { name: /^3D model / });
    expect(modelCard()).toHaveAttribute("aria-disabled", "true");
    const game = within(cards).getByRole("button", { name: /^Game / });
    expect(game).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "Send to chat" })).toBeDisabled();
    await userEvent.click(game);
    expect(managerCreateWorkflow).not.toHaveBeenCalled();
    finishCreation();
    await waitFor(() => expect(modelCard()).not.toHaveAttribute("aria-disabled"));
  });

  it("does not complete describe-idea when chat merely starts", async () => {
    renderSurface();
    await userEvent.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "A spot for our desk lamp"
    );
    await userEvent.click(screen.getByRole("button", { name: "Send to chat" }));

    await waitFor(() => expect(createNewThread).toHaveBeenCalled());
    expect(openProject).not.toHaveBeenCalled();
    expect(useOnboardingStore.getState().completedSteps).not.toContain(
      "describe-idea"
    );
    // The finished run that follows completes it (see workflowUpdates).
    expect(useOnboardingStore.getState().ideaDescribed).toBe(true);
  });

  it("does not complete a guided flow when an entry card starts", async () => {
    const user = userEvent.setup();
    renderSurface();
    const cards = screen.getByRole("group", {
      name: "Start with a guided flow"
    });
    await user.click(
      within(cards).getByRole("button", { name: /^Create storyboard / })
    );


    await waitFor(() => expect(createStoryboard).toHaveBeenCalled());
    expect(useOnboardingStore.getState().completedSteps).not.toContain(
      "start-guided-flow"
    );
  });

  it("guides from the checklist pills to the cards, the composer, and + New", async () => {
    const user = userEvent.setup();
    renderSurface();
    await user.click(
      screen.getByRole("button", { name: "Start a guided flow" })
    );
    expect(document.getElementById("guided-flows")).not.toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Describe what you want to make" })
    );
    expect(screen.getByPlaceholderText(/Describe what you want to create/)).toHaveFocus();
    // Study 25 C1: the blank documents and examples live in the tab bar's
    // "+ New" menu, so the pill opens it.
    expect(useNewTabMenuStore.getState().open).toBe(false);
    await user.click(
      screen.getByRole("button", { name: "Open an example or a blank doc" })
    );
    expect(useNewTabMenuStore.getState().open).toBe(true);
    expect(openPageTab).not.toHaveBeenCalledWith("examples");
  });

  // UX study 17: the plan sign-ins no longer open on launch, so on a local
  // install the checklist's connect pill is where they are offered.
  it("offers the plan sign-ins from the connect pill on a local install", async () => {
    hasConfiguredProvider = false;
    useSubscriptionOnboardingStore.setState({ open: false });
    const user = userEvent.setup();
    renderSurface();
    await user.click(screen.getByRole("button", { name: "Connect an AI provider" }));
    expect(useSubscriptionOnboardingStore.getState().open).toBe(true);
  });

  // Plan A6/A7: before a first result, the starters take the checklist's
  // place, and the guided first task starts a chat with its filled-in prompt.
  it("starts the guided first task as a chat before the first result", async () => {
    useOnboardingStore.setState({ firstResult: false });
    renderSurface();
    const starters = screen.getByRole("region", { name: "Start with a result" });
    expect(
      screen.queryByRole("region", { name: "Getting started checklist" })
    ).not.toBeInTheDocument();
    await userEvent.click(within(starters).getByRole("button", { name: "Send it" }));
    await waitFor(() => expect(peekChatTurn("chat-1")).not.toBeNull());
    const staged = peekChatTurn("chat-1");
    const text = staged?.[0].type === "text" ? staged[0].text : "";
    expect(text).toMatch(/three ideas for a 30-second video about a fox/);
  });

  // Study 17: newcomers met about ninety choices on Home and could not name
  // "References · none" (study-17-I4) or tell Studios from examples (I5).
  // Before a first result, Home keeps the starters, the prompt, the kinds and
  // the creation cards, and folds the rest behind one button.
  it("folds the secondary ways to start until the first result", async () => {
    useOnboardingStore.setState({ firstResult: false });
    mockNoEntities = true;
    renderSurface(null, true, false);
    expect(screen.queryByRole("group", { name: "Start from a skill" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Studios" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("current-project-documents")).not.toBeInTheDocument();
    expect(screen.queryByTestId("recent-projects")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^References · none/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New project" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Workflow$/ })).not.toBeInTheDocument();
    // Help stays in view: what the picked kind does, and where to learn.
    expect(
      screen.getByText("Ask a question or talk through an idea. The answer appears as a chat.")
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tutorials" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Create image / })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Image" }));
    expect(
      // The chip's tooltip repeats the line while the pointer rests on it.
      screen.getByText("Describe a picture. Send opens the image maker with your words filled in.", {
        selector: "[aria-live='polite']"
      })
    ).toBeInTheDocument();
    // Study 26: the picked mode shows in the box people type in.
    expect(screen.getByLabelText("Chat prompt")).toHaveAttribute(
      "placeholder",
      "Describe the picture you want"
    );
    expect(screen.getByLabelText("Chat prompt")).toHaveFocus();

    await userEvent.click(screen.getByRole("button", { name: "Show all ways to start" }));
    expect(screen.getByRole("group", { name: "Start from a skill" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Studios" })).toBeInTheDocument();
    expect(screen.getByTestId("current-project-documents")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^References · none/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New project" })).toBeInTheDocument();
  });

  // Study 25 C4: the coding-agent card pushed the prompt to the fold on a
  // first run, so it waits for the first result.
  it("shows the coding-agent card only after the first result", () => {
    useOnboardingStore.setState({ firstResult: false });
    const { unmount } = renderSurface(null, true, false);
    expect(screen.queryByTestId("local-agents-card")).not.toBeInTheDocument();
    unmount();

    useOnboardingStore.setState({ firstResult: true });
    renderSurface(null, true, false);
    expect(screen.getByTestId("local-agents-card")).toBeInTheDocument();
  });

  // Study 25 C5: returning Home folds Studios, the example galleries and the
  // skill chips behind the first-run control, and keeps the prompt, the
  // creation cards, the creation-types bar and recent work in view.
  it.each([
    ["with the checklist open", false],
    ["once onboarding is done", true]
  ])("folds returning Home's other starts, %s", async (_state, dismissed) => {
    useOnboardingStore.setState({ firstResult: true, dismissed });
    renderSurface(null, false, false);

    expect(screen.getByPlaceholderText(/Describe what you want to create/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Attach/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^References · / })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Model · / })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New project" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Create image / })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^More creation types/ })).toBeInTheDocument();
    expect(screen.getByTestId("recent-projects")).toBeInTheDocument();
    expect(screen.getByTestId("current-project-documents")).toBeInTheDocument();
    expect(screen.getByTestId("recent-chats")).toBeInTheDocument();

    expect(screen.queryByRole("group", { name: "Start from a skill" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Studios" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Explore examples" })).not.toBeInTheDocument();
    expect(screen.getByText("Studios, skills and ready-made examples")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Show all ways to start" }));
    expect(screen.getByRole("group", { name: "Start from a skill" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Studios" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Explore examples" })).toBeInTheDocument();
    // One fold: the control is gone once open, and recent work is not doubled.
    expect(screen.queryByRole("button", { name: "Show all ways to start" })).not.toBeInTheDocument();
    expect(screen.getAllByTestId("recent-projects")).toHaveLength(1);
    expect(screen.getAllByTestId("current-project-documents")).toHaveLength(1);
  });

  it("keeps the entities pill on a first run once an entity exists", () => {
    useOnboardingStore.setState({ firstResult: false });
    renderSurface();
    expect(screen.getByRole("button", { name: /^References · none/ })).toBeInTheDocument();
  });

  it("shows the checklist until onboarding is done", () => {
    renderSurface();
    expect(
      screen.getByRole("region", { name: "Getting started checklist" })
    ).toBeInTheDocument();
  });

  it("hides the checklist once dismissed", () => {
    useOnboardingStore.setState({ dismissed: true });
    renderSurface();
    expect(
      screen.queryByRole("region", { name: "Getting started checklist" })
    ).not.toBeInTheDocument();
  });

  // Study 25 C2: examples are reached from the "Ready-made examples" card
  // and the rail, so the footer keeps only Tutorials.
  it("opens tutorials from the footer, which has no examples link", async () => {
    useOnboardingStore.setState({ dismissed: true });
    renderSurface();
    expect(screen.queryByRole("button", { name: "Browse examples" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Tutorials" }));
    expect(openPageTab).toHaveBeenCalledWith("tutorials");
  });

  it("opens the Examples page on the kind a card names", async () => {
    const user = userEvent.setup();
    renderSurface();

    const examples = screen.getByRole("group", { name: "Explore examples" });
    for (const [name, tab] of [
      [/^Image gallery/, "sketches"],
      [/^Video examples/, "timelines"],
      [/^App examples/, "apps"],
      [/^Workflow examples/, "workflows"]
    ] as const) {
      await user.click(within(examples).getByRole("button", { name }));
      expect(openExamplesTab).toHaveBeenLastCalledWith(tab);
    }
    await user.click(screen.getByRole("button", { name: "View all examples" }));
    expect(openExamplesTab).toHaveBeenLastCalledWith(undefined);
  });

  it("parks a start on provider onboarding and resumes once connected", async () => {
    hasConfiguredProvider = false;
    const { refresh } = renderSurface();
    await userEvent.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "A spot for our desk lamp"
    );
    await userEvent.click(screen.getByRole("button", { name: "Send to chat" }));

    expect(createNewThread).not.toHaveBeenCalled();
    expect(useProviderOnboardingStore.getState().open).toBe(true);

    hasConfiguredProvider = true;
    refresh();
    await waitFor(() => expect(createNewThread).toHaveBeenCalled());
  });

  // QA round 7: once the key verified, the model menu opened over the still
  // open provider dialog, and the dialog stayed over the started chat.
  it("closes the provider dialog when the parked start resumes", async () => {
    hasConfiguredProvider = false;
    selectedModel = { provider: "empty", id: "gpt-4o" };
    const { refresh } = renderSurface();
    await userEvent.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "A spot for our desk lamp"
    );
    await userEvent.click(screen.getByRole("button", { name: "Send to chat" }));
    expect(useProviderOnboardingStore.getState().open).toBe(true);

    hasConfiguredProvider = true;
    refresh();
    expect(
      await screen.findByRole("button", { name: "Pick Claude" })
    ).toBeInTheDocument();
    expect(useProviderOnboardingStore.getState().open).toBe(false);
  });

  // A configured provider does not mean a model was picked.
  it("refuses to start with no model selected, and stages nothing", async () => {
    selectedModel = { provider: "empty", id: "gpt-4o" };
    renderSurface();
    await userEvent.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "A spot for our desk lamp"
    );
    await userEvent.click(screen.getByRole("button", { name: "Send to chat" }));

    expect(createNewThread).not.toHaveBeenCalled();
    expect(openProject).not.toHaveBeenCalled();
    expect(peekChatTurn("chat-1")).toBeNull();
    expect(addNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "info",
        content: "Pick a language model and the chat starts."
      })
    );
  });

  // 11 of 12 study sessions stopped here after connecting a key.
  it("starts with the Settings default language model instead of opening the picker", async () => {
    selectedModel = { provider: "empty", id: "gpt-4o" };
    useModelPreferencesStore.getState().setDefault("language_model", {
      provider: "openai",
      id: "gpt-5",
      name: "GPT-5"
    });
    renderSurface();
    await userEvent.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "A spot for our desk lamp"
    );
    await userEvent.click(screen.getByRole("button", { name: "Send to chat" }));

    await waitFor(() => expect(createNewThread).toHaveBeenCalled());
    expect(setSelectedModel).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "openai", id: "gpt-5" })
    );
    expect(screen.queryByRole("button", { name: "Pick Claude" })).toBeNull();
    expect(addNotification).not.toHaveBeenCalledWith(
      expect.objectContaining({
        content: "Pick a language model and the chat starts."
      })
    );
  });

  // Recent projects and examples follow the creation cards, as in the start
  // page mockup; the open project's own documents come after them.
  it("puts the project's documents after the cards and examples", () => {
    renderSurface();
    const flows = document.getElementById("guided-flows") as HTMLElement;
    const examples = screen.getByRole("region", { name: "Explore examples" });
    const docs = screen.getByTestId("current-project-documents");
    expect(
      flows.compareDocumentPosition(examples) & 4 /* DOCUMENT_POSITION_FOLLOWING */
    ).toBeTruthy();
    expect(
      examples.compareDocumentPosition(docs) & 4 /* DOCUMENT_POSITION_FOLLOWING */
    ).toBeTruthy();
  });

  // A first-time user who sends before picking a model got an error and had
  // to send again after picking one. The start now resumes on the pick.
  it("starts the parked chat once a model is picked", async () => {
    selectedModel = { provider: "empty", id: "gpt-4o" };
    const { refresh } = renderSurface();
    await userEvent.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "A spot for our desk lamp"
    );
    await userEvent.click(screen.getByRole("button", { name: "Send to chat" }));
    expect(createNewThread).not.toHaveBeenCalled();

    await userEvent.click(
      await screen.findByRole("button", { name: "Pick Claude" })
    );
    selectedModel = { provider: "anthropic", id: "claude-sonnet-5" };
    refresh();
    await waitFor(() => expect(createNewThread).toHaveBeenCalled());
    // Round 6 F2: the "pick a model" notice stayed over the started chat.
    const notice = addNotification.mock.calls
      .map(([n]) => n)
      .find((n) => n.content === "Pick a language model and the chat starts.");
    expect(notice?.dedupeKey).toBeDefined();
    expect(removeNotificationsByKey).toHaveBeenCalledWith(notice.dedupeKey);
  });

  // BUG F1: the refusal was a dead end — no picker on this screen, and a
  // message pointing at a composer that is not on it.
  it("carries the model picker, and opens it when Start is refused", async () => {
    selectedModel = { provider: "empty", id: "gpt-4o" };
    renderSurface();
    expect(
      screen.getByRole("button", { name: "Select a model" })
    ).toBeInTheDocument();

    await userEvent.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "A spot for our desk lamp"
    );
    await userEvent.click(screen.getByRole("button", { name: "Send to chat" }));

    await userEvent.click(
      await screen.findByRole("button", { name: "Pick Claude" })
    );
    expect(setSelectedModel).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "anthropic", id: "claude-sonnet-5" })
    );
  });

  it("names the picked model on the chip", () => {
    selectedModel = {
      provider: "anthropic",
      id: "claude-sonnet-5",
      name: "Claude Sonnet 5"
    };
    renderSurface();
    expect(
      screen.getByRole("button", { name: "Model · Claude Sonnet 5" })
    ).toBeInTheDocument();
  });

  // UX study 4 D6: the picker opened here marked the current model only with
  // a pin, where a node's picker marks it with a check.
  it("tells the picker which model is current", async () => {
    selectedModel = {
      provider: "anthropic",
      id: "claude-sonnet-5",
      name: "Claude Sonnet 5"
    };
    renderSurface();
    await userEvent.click(
      screen.getByRole("button", { name: "Model · Claude Sonnet 5" })
    );
    expect(await screen.findByTestId("picker-current")).toHaveTextContent(
      "anthropic/claude-sonnet-5"
    );
  });

  it("keeps the compose tab when a chat cannot be created", async () => {
    createNewThread.mockRejectedValueOnce(new Error("offline"));
    renderSurface();
    await userEvent.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "A spot for our desk lamp"
    );
    await userEvent.click(screen.getByRole("button", { name: "Send to chat" }));

    await waitFor(() => expect(createNewThread).toHaveBeenCalled());
    expect(closeTab).not.toHaveBeenCalled();
    expect(peekChatTurn("chat-1")).toBeNull();
    // The prompt is still on the screen, so Start can be pressed again.
    expect(
      screen.getByPlaceholderText(/Describe what you want to create/)
    ).toHaveValue("A spot for our desk lamp");
  });
  // The prompt box is the project's composer, so it carries the composer's own
  // triggers rather than making the user reach for the buttons beside it.
  it("completes a skill from `/` and starts the project on it", async () => {
    const user = userEvent.setup();
    renderSurface(null, false);
    const prompt = screen.getByPlaceholderText(/Describe what you want to create/);
    await user.type(prompt, "/launch");

    await user.click(
      await screen.findByTestId("skill-option-launch-commercial")
    );
    expect(prompt).toHaveValue("/launch-commercial ");

    await user.paste("A spot for our desk lamp");
    await user.click(screen.getByRole("button", { name: "Send to chat" }));

    await waitFor(() => expect(createNewThread).toHaveBeenCalled());
    expect(createProject).not.toHaveBeenCalled();
    const staged = peekChatTurn("chat-1");
    // The `/name` the user typed is the only one — the starter is not written
    // in a second time.
    expect(staged?.[0]).toEqual({
      type: "text",
      text: "/launch-commercial A spot for our desk lamp"
    });
  });

  // UX research study 4: a text file picked with `@` showed as a broken
  // picture and was counted as "Files · 1".
  it("shows a file picked with `@` by its name, not as a reference image", async () => {
    const user = userEvent.setup();
    mockMentionAssets = [
      {
        id: "notes-asset",
        name: "meeting-notes.txt",
        content_type: "text/plain",
        get_url: "https://example.test/meeting-notes.txt"
      } as Asset
    ];
    renderSurface(null, false);
    const prompt = screen.getByPlaceholderText(/Describe what you want to create/);
    await user.click(prompt);
    await user.paste("When is the next meeting? ");
    await user.type(prompt, "@meet");
    await screen.findByText("meeting-notes.txt");
    // The entity row comes first; the file is the second row.
    await user.keyboard("{ArrowDown}{Enter}");

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "meeting-notes.txt" })).toBeInTheDocument()
    );
    expect(screen.getByRole("button", { name: "Files · 1" })).toBeInTheDocument();
  });

  // UX research study 23: the raw `entity://e1` token read as broken text,
  // and only the pill reached the picture maker.
  it("writes an entity picked from `@` by name and adds it to the pill", async () => {
    renderSurface();
    const prompt = screen.getByPlaceholderText(/Describe what you want to create/);
    await userEvent.type(prompt, "A spot lit by @auro");

    const menu = await screen.findByRole("listbox", { name: "References" });
    await userEvent.click(within(menu).getByText("Aurora lamp"));

    expect(prompt).toHaveValue("A spot lit by Aurora lamp ");
    expect(
      screen.getByRole("button", { name: /· Aurora lamp/ })
    ).toBeInTheDocument();
  });

  // The composer opens chat; the guided cards open their own flows.
  it.each([
    ["a plain prompt", "A spot for our desk lamp"],
    ["a `/skill` prompt", "/launch-commercial A spot for our desk lamp"]
  ])("opens normal chat for %s and never mounts the flow", async (
    _name,
    promptText
  ) => {
    const user = userEvent.setup();
    renderSurface();
    await user.click(screen.getByPlaceholderText(/Describe what you want to create/));
    await user.paste(promptText);
    await user.click(screen.getByRole("button", { name: "Send to chat" }));

    await waitFor(() => expect(createNewThread).toHaveBeenCalled());
    expect(peekChatTurn("chat-1")?.[0]).toEqual({
      type: "text",
      text: promptText
    });
    expect(createProject).not.toHaveBeenCalled();
    expect(openProject).not.toHaveBeenCalled();
    expect(createStoryboard).not.toHaveBeenCalled();
    expect(screen.queryByTestId("setup-flow")).not.toBeInTheDocument();
  });

  it("keeps home available while two guided flows open in separate tabs", async () => {
    openTab.mockImplementation((input: { type: string; ref: string }) => `${input.type}:${input.ref}`);
    const client = new QueryClient();
    render(
      <ThemeProvider theme={mockTheme}>
        <NewProjectSurface />
      </ThemeProvider>,
      { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> }
    );

    await userEvent.click(screen.getByRole("button", { name: /^More creation types/ }));
    await userEvent.click(screen.getByRole("button", { name: /^Create storyboard Plan scenes/ }));

    await waitFor(() => expect(openTab).toHaveBeenCalledWith(expect.objectContaining({ type: "guided-flow", setupTarget: expect.objectContaining({ kind: "storyboard" }) })));

    await userEvent.click(await screen.findByRole("button", { name: /^Create app / }));

    await waitFor(() => expect(openTab.mock.calls.filter(([input]) => input.type === "guided-flow")).toHaveLength(2));

    const flowTabs = openTab.mock.calls.filter(([input]) => input.type === "guided-flow").map(([input]) => input);
    expect(flowTabs[0].ref).not.toBe(flowTabs[1].ref);
    expect(flowTabs.map((tab) => tab.setupTarget.kind)).toEqual(["storyboard", "app"]);
    expect(await screen.findByRole("group", { name: "Start with a guided flow" })).toBeInTheDocument();
  });

  it("opens the Effects gallery from its studio instead of a guided flow", async () => {
    renderSurface();
    const studios = screen.getByRole("region", { name: "Studios" });
    await userEvent.click(
      within(studios).getByRole("button", { name: /^Animate a photo/ })
    );
    expect(openPageTab).toHaveBeenCalledWith("effects");
    expect(createStoryboard).not.toHaveBeenCalled();
    expect(createProject).not.toHaveBeenCalled();
  });

  it("puts a skill studio's starter in the prompt and keeps it on a second click", async () => {
    renderSurface();
    const prompt = screen.getByPlaceholderText(/Describe what you want to create/);
    await userEvent.type(prompt, "A spot for our desk lamp");
    const tile = within(screen.getByRole("region", { name: "Studios" })).getByRole(
      "button",
      { name: /^Product ad/ }
    );
    await userEvent.click(tile);
    expect(prompt).toHaveValue("/launch-commercial A spot for our desk lamp");
    await userEvent.click(tile);
    expect(prompt).toHaveValue("/launch-commercial A spot for our desk lamp");
  });

  it("starts the storyboard flow from the Film a scene studio", async () => {
    renderSurface();
    await userEvent.click(
      within(screen.getByRole("region", { name: "Studios" })).getByRole("button", {
        name: /^Film a scene/
      })
    );
    await waitFor(() => expect(createStoryboard).toHaveBeenCalled());
  });

  it("starts a guided card in the current project without a destination dialog", async () => {
    renderSurface();
    await userEvent.click(
      screen.getByRole("button", { name: /^Create storyboard Plan scenes/ })
    );
    expect(screen.queryByText("Start Storyboard in…")).not.toBeInTheDocument();
    await waitFor(() => expect(createStoryboard).toHaveBeenCalled());
    expect(createProject).not.toHaveBeenCalled();
  });

  // Study 6: a pill then a guided card put "/game-direction" in the flow's
  // idea field and its tab name. The flow takes the ask, not the command.
  it("leaves a starter's command out of the idea a guided card carries", async () => {
    renderSurface();
    const prompt = screen.getByPlaceholderText(/Describe what you want to create/);
    await userEvent.type(prompt, "A spot for our desk lamp");
    await userEvent.click(
      screen.getByRole("button", { name: "Launch commercial" })
    );
    expect(prompt).toHaveValue("/launch-commercial A spot for our desk lamp");
    await userEvent.click(
      screen.getByRole("button", {
        name: /^Create storyboard Plan scenes/
      })
    );

    await waitFor(() => expect(createStoryboard).toHaveBeenCalled());
    expect(createStoryboard).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "A spot for our desk lamp",
        document: expect.objectContaining({ brief: "A spot for our desk lamp" })
      })
    );
  });

  it("opens the storyboard flow on the card, carrying the typed prompt", async () => {
    renderSurface();
    await userEvent.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "A spot for our desk lamp"
    );
    await userEvent.click(
      screen.getByRole("button", {
        name: /^Create storyboard Plan scenes/
      })
    );


    expect(createProject).not.toHaveBeenCalled();
    expect(createStoryboard).toHaveBeenCalledWith({
      name: "A spot for our desk lamp",
      projectId: "default",
      document: expect.objectContaining({
        brief: "A spot for our desk lamp",
        setupStage: "idea"
      })
    });
    // The tab is the flow now, and the project agent was never started.
    expect(await screen.findByTestId("setup-flow")).toHaveTextContent("b7");
    expect(openProject).not.toHaveBeenCalled();
  });

  it("mounts a hidden video flow tab as an inactive timeline", async () => {
    render(
      <ThemeProvider theme={mockTheme}>
        <QueryClientProvider client={new QueryClient()}>
          <NewProjectSurface
            flowRef="flow-v"
            active={false}
            initialSetupTarget={{
              kind: "video",
              id: "seq-v",
              projectId: "p1",
              name: "Video",
              ownsProject: false
            }}
          />
        </QueryClientProvider>
      </ThemeProvider>
    );

    expect(await screen.findByTestId("setup-flow")).toHaveAttribute(
      "data-active",
      "false"
    );
  });

  it("restores a guided tab from its saved target after remounting", async () => {
    const first = renderSurface();
    await userEvent.click(
      screen.getByRole("button", {
        name: /^Create storyboard Plan scenes/
      })
    );


    expect(await screen.findByTestId("setup-flow")).toHaveTextContent("b7");
    expect(createStoryboard).toHaveBeenCalledTimes(1);

    const createdTab = openTab.mock.calls.find(([input]) => input.type === "guided-flow")?.[0] as FlowTab | undefined;
    expect(createdTab).toBeDefined();

    first.unmount();
    renderSurface(createdTab ? { ref: createdTab.ref, setupTarget: createdTab.setupTarget } : null);

    expect(await screen.findByTestId("setup-flow")).toHaveTextContent("b7");
    expect(createStoryboard).toHaveBeenCalledTimes(1);
  });

  // All seven flows are built, so no card names a phase any more. The check
  // that matters now is that each one starts its own document kind rather than
  // falling through to the project agent (D2).
  it("offers all seven flows, none of them disabled", () => {
    renderSurface();
    const cards = screen.getByRole("group", {
      name: "Start with a guided flow"
    });
    for (const title of [
      "Reference",
      "Storyboard",
      "Video",
      "Script",
      "Image",
      "Workflow",
      "Game",
      "App"
    ]) {
      expect(
        within(cards).getByRole("button", { name: flowCardName(title) })
      ).not.toHaveAttribute("aria-disabled");
    }
  });

  it("opens a Video generation tab when clicking the Create video card", async () => {
    const user = userEvent.setup();
    renderSurface();
    const cards = screen.getByRole("group", {
      name: "Start with a guided flow"
    });

    await user.click(within(cards).getByRole("button", { name: /^Create video / }));

    await waitFor(() =>
      expect(openCreateSession).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ mode: "video" })
      )
    );
    expect(createNewThread).not.toHaveBeenCalled();
  });

  it("reports an error when opening the Video generation tab fails", async () => {
    const user = userEvent.setup();
    openCreateSession.mockRejectedValueOnce(new Error("Thread refused"));
    renderSurface();
    const cards = screen.getByRole("group", {
      name: "Start with a guided flow"
    });

    await user.click(within(cards).getByRole("button", { name: /^Create video / }));

    await waitFor(() =>
      expect(addNotification).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error" })
      )
    );
  });

  it.each([
    ["Reference", () => openTab],
    ["Video", () => openCreateSession],
    ["Script", () => createScript],
    ["Image", () => openCreateSession],
    ["Workflow", () => managerCreateWorkflow],
    ["Game", () => managerCreateWorkflow]
  ])("starts the %s flow from its own card", async (title, mock) => {
    const user = userEvent.setup();
    renderSurface();
    const cards = screen.getByRole("group", {
      name: "Start with a guided flow"
    });

    await user.click(
      within(cards).getByRole("button", { name: flowCardName(title) })
    );


    await waitFor(() => expect(mock()).toHaveBeenCalled());
  });

  it("starts the entity flow with the project prompt as its descriptor", async () => {
    const user = userEvent.setup();
    renderSurface();
    await user.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "A red fox in a blue coat"
    );

    await user.click(
      screen.getByRole("button", {
        name: /^Reference Create a reusable character/
      })
    );


    expect(createProject).not.toHaveBeenCalled();
    expect(await screen.findByTestId("setup-flow")).toHaveTextContent(
      "entity:A red fox in a blue coat"
    );
  });

  it("starts the game flow on a workflow that carries the brief", async () => {
    const user = userEvent.setup();
    renderSurface();
    await user.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "A fox collects acorns"
    );
    const cards = screen.getByRole("group", {
      name: "Start with a guided flow"
    });

    await user.click(within(cards).getByRole("button", { name: /^Game / }));

    expect(await screen.findByTestId("game-setup-flow")).toHaveTextContent(
      "wf-new"
    );
    expect(managerCreateWorkflow).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: expect.objectContaining({
          game: expect.objectContaining({
            stage: "idea",
            brief: "A fox collects acorns",
            template: "topdown"
          })
        })
      })
    );
    expect(createGame).not.toHaveBeenCalled();
    expect(createProject).not.toHaveBeenCalled();
  });

  // Study 6 (I1): a page with a box, a button and a result had no entry on
  // home, and the blank app builder ran nothing.
  it("starts the App flow with the brief and opens the built app", async () => {
    const user = userEvent.setup();
    renderSurface(null, false);
    await user.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "A page that writes a product blurb"
    );
    const cards = screen.getByRole("group", {
      name: "Start with a guided flow"
    });
    await user.click(within(cards).getByRole("button", { name: /^Create app / }));

    expect(await screen.findByTestId("app-setup-flow")).toHaveTextContent(
      "A page that writes a product blurb"
    );
    await user.click(screen.getByRole("button", { name: "Finish app" }));
    await waitFor(() =>
      expect(openTab).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "application",
          ref: "app-1",
          mode: "view"
        })
      )
    );
  });

  // Study 6 (I6): people looking for the game maker missed the Game card
  // behind "More formats". The bar that folds it away names games, and opens
  // onto the card.
  it("names games on the creation-types bar and starts Game from it", async () => {
    const user = userEvent.setup();
    renderSurface(null, false);
    const more = screen.getByRole("button", {
      name: /^More creation types .*games/
    });
    expect(more).toHaveAttribute("aria-expanded", "false");

    await user.click(more);
    await user.click(screen.getByRole("button", { name: /^Game / }));

    expect(await screen.findByTestId("game-setup-flow")).toHaveTextContent(
      "wf-new"
    );
  });

  it.each(["Workflow", "Game"])(
    "assigns a current-project %s document to that project",
    async (title) => {
      const user = userEvent.setup();
      actualTabsStore.useWorkspaceTabsStore.setState({
        activeProjectId: "current-project"
      });
      renderSurface();
      const cards = screen.getByRole("group", {
        name: "Start with a guided flow"
      });

      await user.click(
        within(cards).getByRole("button", { name: flowCardName(title) })
      );


      await waitFor(() =>
        expect(managerCreateWorkflow).toHaveBeenCalledWith(
          expect.objectContaining({ project_id: "current-project" })
        )
      );
    }
  );

  // BUG: the video flow's enabled "Start from a script" card did nothing —
  // the host was rendered without the callback it hands the brief to.
  it("hands the video brief to the script flow", async () => {
    const user = userEvent.setup();
    renderSurface({
      ref: "flow-vid-1",
      setupTarget: {
        kind: "video",
        id: "seq-1",
        projectId: "default",
        name: "A spot for our desk lamp",
        ownsProject: false
      }
    });

    await screen.findByTestId("setup-flow");
    await user.click(
      screen.getByRole("button", { name: "Start from a script" })
    );

    await waitFor(() =>
      expect(createScript).toHaveBeenCalledWith({
        name: "A spot for our desk lamp",
        projectId: "default",
        document: expect.objectContaining({
          setup: { stage: "idea", brief: "A spot for our desk lamp" }
        })
      })
    );
    // The tab is the script flow now.
    expect(await screen.findByTestId("setup-flow")).toHaveTextContent(
      "script-1"
    );
  });

  // The creative context typed on the video flow's step 1 was dropped when
  // the draft was discarded for a script.
  it("carries the video flow's creative context into the script it starts", async () => {
    const user = userEvent.setup();
    renderSurface({
      ref: "flow-vid-2",
      setupTarget: {
        kind: "video",
        id: "seq-1",
        projectId: "default",
        name: "A spot for our desk lamp",
        ownsProject: false
      }
    });

    await screen.findByTestId("setup-flow");
    await user.click(
      screen.getByRole("button", { name: "Start from a script with context" })
    );

    await waitFor(() =>
      expect(createScript).toHaveBeenCalledWith(
        expect.objectContaining({
          document: expect.objectContaining({
            creative_context: {
              schema_version: 1,
              tone: "Warm, minimal, night-time mood"
            }
          })
        })
      )
    );
  });

  // The video card took the picked entity, so the script it hands off to
  // carries it too, the way the Script card would have.
  it("carries the video card's entities into the script it starts", async () => {
    const user = userEvent.setup();
    renderSurface({
      ref: "flow-vid-3",
      setupTarget: {
        kind: "video",
        id: "seq-1",
        projectId: "default",
        name: "A spot for our desk lamp",
        ownsProject: false,
        carried: {
          references: [],
          entityIds: ["e1"]
        }
      }
    });

    await screen.findByTestId("setup-flow");
    await user.click(
      screen.getByRole("button", { name: "Start from a script" })
    );

    await waitFor(() =>
      expect(createScript).toHaveBeenCalledWith(
        expect.objectContaining({
          document: expect.objectContaining({
            setup: expect.objectContaining({ entity_ids: ["e1"] })
          })
        })
      )
    );
  });

  // BUG: every card stayed visually live while `starting` made its handler a
  // no-op, so a second click looked accepted and did nothing.
  it("marks the chosen card busy and turns the other cards off", async () => {
    const user = userEvent.setup();
    let release: (script: { id: string }) => void = () => {};
    createScript.mockImplementationOnce(
      () =>
        new Promise<{ id: string }>((resolve) => {
          release = resolve;
        })
    );
    renderSurface();
    const cards = screen.getByRole("group", {
      name: "Start with a guided flow"
    });

    await user.click(within(cards).getByRole("button", { name: /^Script / }));

    expect(createProject).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        within(cards).getByRole("button", { name: /^Script / })
      ).toHaveAttribute("aria-disabled", "true")
    );
    expect(within(cards).getByText("Creating…")).toBeInTheDocument();
    expect(
      within(cards).getByRole("button", { name: /^Script / })
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      within(cards).getByRole("button", { name: /^Create video / })
    ).toHaveAttribute("aria-disabled", "true");

    // A competing card is inert while the first flow is in flight.
    await user.click(within(cards).getByRole("button", { name: /^Create video / }));
    expect(createTimeline).not.toHaveBeenCalled();

    release({ id: "script-1" });
    expect(await screen.findByTestId("setup-flow")).toHaveTextContent(
      "script-1"
    );
  });

  // The tab already points at the copy when the placeholder is discarded, so
  // a failed discard has to leave the copy opening rather than a blank tab.
  it("opens the example copy even when the placeholder cannot be removed", async () => {
    const user = userEvent.setup();
    renderSurface();
    const cards = screen.getByRole("group", {
      name: "Start with a guided flow"
    });

    await user.click(within(cards).getByRole("button", { name: /^Create workflow / }));

    await screen.findByTestId("setup-flow");
    managerCreateWorkflow.mockResolvedValueOnce({ id: "wf-example" });
    workflowDelete.mockRejectedValueOnce(new Error("offline"));
    await user.click(screen.getByRole("button", { name: "Copy the example" }));

    await waitFor(() => expect(exampleCopyId).toHaveBeenCalledWith("wf-example"));
    expect(addNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "warning",
        content: expect.stringContaining("offline")
      })
    );
    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: "workflow", ref: "wf-example" })
    );
  });

  // PRD § 11.1: the listed example carries an empty graph, so the copy is a
  // new row and the placeholder the card made has to go — with its project.
  it("copies the picked example and discards the placeholder workflow", async () => {
    const user = userEvent.setup();
    renderSurface();
    const cards = screen.getByRole("group", {
      name: "Start with a guided flow"
    });

    await user.click(within(cards).getByRole("button", { name: /^Create workflow / }));

    await screen.findByTestId("setup-flow");
    // The copy is a second create, and it lands in its own row.
    managerCreateWorkflow.mockResolvedValueOnce({ id: "wf-example" });
    await user.click(screen.getByRole("button", { name: "Copy the example" }));

    await waitFor(() => expect(exampleCopyId).toHaveBeenCalledWith("wf-example"));
    // Copied from the package and seed, because the listing has no graph.
    expect(managerCreateWorkflow).toHaveBeenLastCalledWith(
      expect.objectContaining({
        name: "Movie Posters",
        project_id: "default"
      }),
      "nodetool-base",
      "movie_posters"
    );
    // The empty placeholder is gone; the project the creator asked for stays
    // and is what the copy opens in.
    expect(workflowDelete).toHaveBeenCalledWith({ id: "wf-new" });
    expect(projectDelete).not.toHaveBeenCalled();
    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "workflow",
        ref: "wf-example",
        projectId: "default"
      })
    );
  });

  it("opens the finished document without switching projects", async () => {
    const user = userEvent.setup();
    renderSurface();
    const cards = screen.getByRole("group", {
      name: "Start with a guided flow"
    });

    await user.click(within(cards).getByRole("button", { name: /^Create workflow / }));

    await screen.findByTestId("setup-flow");
    managerCreateWorkflow.mockResolvedValueOnce({ id: "wf-example" });
    await user.click(screen.getByRole("button", { name: "Copy the example" }));

    await waitFor(() => expect(openTab).toHaveBeenCalled());
    expect(openProject).not.toHaveBeenCalled();
    const documentCall = openTab.mock.calls.findIndex(([input]) => input.type === "workflow");
    expect(documentCall).toBeGreaterThan(-1);
    expect(closeTab).toHaveBeenCalled();
    expect(useOnboardingStore.getState().completedSteps).toContain("start-guided-flow");
  });

  // Every tab stays mounted, so a flow can finish while the creator is in
  // another tab. Its hand-off waits, rather than pulling them away.
  it("holds a finish that lands while the guided tab is in the background", async () => {
    const user = userEvent.setup();
    const view = renderSurface();
    const cards = screen.getByRole("group", {
      name: "Start with a guided flow"
    });
    await user.click(within(cards).getByRole("button", { name: /^Create workflow / }));
    await screen.findByTestId("setup-flow");
    const guidedTab = mockActiveTabId;
    mockActiveTabId = "chat:elsewhere";
    view.refresh();

    managerCreateWorkflow.mockResolvedValueOnce({ id: "wf-example" });
    await user.click(screen.getByRole("button", { name: "Copy the example" }));
    await waitFor(() => expect(exampleCopyId).toHaveBeenCalled());
    expect(
      openTab.mock.calls.some(([input]) => input.type === "workflow")
    ).toBe(false);
    expect(openProject).not.toHaveBeenCalled();

    mockActiveTabId = guidedTab;
    view.refresh();
    await waitFor(() =>
      expect(
        openTab.mock.calls.some(([input]) => input.type === "workflow")
      ).toBe(true)
    );
  });

  // The build opens the flow's own workflow so its node tools can reach the
  // canvas. The creator is then looking at the document the flow made, so the
  // hand-off goes ahead and the guided tab closes instead of staying beside it.
  it("finishes while the flow's own workflow tab is in front", async () => {
    const user = userEvent.setup();
    const view = renderSurface();
    const cards = screen.getByRole("group", {
      name: "Start with a guided flow"
    });
    await user.click(within(cards).getByRole("button", { name: /^Create workflow / }));
    await screen.findByTestId("setup-flow");
    const guidedTab = mockActiveTabId;
    mockActiveTabId = "workflow:wf-new";
    view.refresh();

    await user.click(screen.getByRole("button", { name: "Build" }));

    await waitFor(() => expect(closeTab).toHaveBeenCalledWith(guidedTab));
    expect(
      openTab.mock.calls.some(([input]) => input.type === "workflow")
    ).toBe(true);
  });

  // The document is done, so the flow has no step left: a failed project
  // open keeps a way to try the hand-off again instead of a blank tab.
  it("offers to open the document again when its project did not open", async () => {
    const user = userEvent.setup();
    actualTabsStore.useWorkspaceTabsStore.setState({ activeProjectId: "other-project" });
    renderSurface();
    const cards = screen.getByRole("group", {
      name: "Start with a guided flow"
    });
    await user.click(within(cards).getByRole("button", { name: /^Create workflow / }));
    await screen.findByTestId("setup-flow");
    actualTabsStore.useWorkspaceTabsStore.setState({ activeProjectId: "current-project" });

    openProject.mockResolvedValueOnce(false);
    managerCreateWorkflow.mockResolvedValueOnce({ id: "wf-example" });
    await user.click(screen.getByRole("button", { name: "Copy the example" }));

    const retry = await screen.findByRole("button", {
      name: "Open your workflow"
    });
    expect(
      openTab.mock.calls.some(([input]) => input.type === "workflow")
    ).toBe(false);
    await user.click(retry);
    await waitFor(() =>
      expect(
        openTab.mock.calls.some(([input]) => input.type === "workflow")
      ).toBe(true)
    );
  });

  // The flow's last button goes with the flow, so focus would drop to the
  // page. It moves to the one control that retries the hand-off.
  it("puts focus on the retry when the finished document's project did not open", async () => {
    const user = userEvent.setup();
    actualTabsStore.useWorkspaceTabsStore.setState({ activeProjectId: "other-project" });
    renderSurface();
    const cards = screen.getByRole("group", {
      name: "Start with a guided flow"
    });
    await user.click(within(cards).getByRole("button", { name: /^Create workflow / }));
    await screen.findByTestId("setup-flow");
    actualTabsStore.useWorkspaceTabsStore.setState({ activeProjectId: "current-project" });

    openProject.mockResolvedValueOnce(false);
    managerCreateWorkflow.mockResolvedValueOnce({ id: "wf-example" });
    await user.click(screen.getByRole("button", { name: "Copy the example" }));

    const retry = await screen.findByRole("button", {
      name: "Open your workflow"
    });
    await waitFor(() => expect(retry).toHaveFocus());
  });

  // Every error surface carries a Report control (components/AGENTS.md).
  it("lets the creator report a hand-off whose project did not open", async () => {
    const user = userEvent.setup();
    actualTabsStore.useWorkspaceTabsStore.setState({ activeProjectId: "other-project" });
    renderSurface();
    const cards = screen.getByRole("group", {
      name: "Start with a guided flow"
    });
    await user.click(within(cards).getByRole("button", { name: /^Create workflow / }));
    await screen.findByTestId("setup-flow");
    actualTabsStore.useWorkspaceTabsStore.setState({ activeProjectId: "current-project" });

    openProject.mockResolvedValueOnce(false);
    managerCreateWorkflow.mockResolvedValueOnce({ id: "wf-example" });
    await user.click(screen.getByRole("button", { name: "Copy the example" }));
    await screen.findByRole("button", { name: "Open your workflow" });

    await user.click(
      screen.getByRole("button", { name: "Report this failure" })
    );
    expect(useBugReportStore.getState().context).toMatchObject({
      source: "manual",
      errorText: "Your workflow is ready, but its project did not open."
    });
  });

  it("opens the image generation tab in the selected project", async () => {
    const user = userEvent.setup();
    renderSurface();
    const cards = screen.getByRole("group", {
      name: "Start with a guided flow"
    });

    await user.click(within(cards).getByRole("button", { name: /^Create image / }));


    await waitFor(() =>
      expect(openCreateSession).toHaveBeenCalledWith(
        "default",
        expect.objectContaining({ mode: "image" })
      )
    );
    expect(openProject).not.toHaveBeenCalled();
    expect(useOnboardingStore.getState().completedSteps).not.toContain("start-guided-flow");
  });

  // "Change flow" on step 1: the brief comes back to the composer and the
  // draft leaves nothing behind — no document, and no empty project row.
  it("returns to the composer with the brief, and deletes the draft", async () => {
    const user = userEvent.setup();
    renderSurface();
    await user.click(
      screen.getByRole("button", {
        name: /^Create storyboard Plan scenes/
      })
    );

    await screen.findByTestId("setup-flow");

    await user.click(screen.getByRole("button", { name: "Change flow" }));

    expect(projectDelete).not.toHaveBeenCalled();
    expect(storyboardDelete).toHaveBeenCalledWith({ id: "b7" });
    // The entry cards are back, with what was typed in step 1 in the box.
    expect(
      await screen.findByRole("group", { name: "Start with a guided flow" })
    ).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Describe what you want to create/)).toHaveValue(
      "A board I did not want"
    );
  });

  // The flow runs in its own tab, whose composer starts empty. Change flow
  // refills it with the references and entities the Home composer held (O6).
  it("brings the references and entities back with the brief", async () => {
    createAsset.mockResolvedValue({
      id: "reference-asset",
      name: "lamp.png",
      content_type: "image/png"
    });
    const user = userEvent.setup();
    renderSurface();
    await user.upload(
      screen.getByLabelText("Attach files"),
      new File(["image bytes"], "lamp.png", { type: "image/png" })
    );
    await screen.findByRole("button", { name: "Files · 1" });
    await user.click(screen.getByRole("button", { name: /^References · none/ }));
    await user.click(screen.getByRole("button", { name: "Aurora lamp" }));
    await user.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: /^References for this project/ })
      ).not.toBeInTheDocument()
    );
    await user.click(
      screen.getByRole("button", {
        name: /^Create storyboard Plan scenes/
      })
    );

    await screen.findByTestId("setup-flow");
    await user.click(screen.getByRole("button", { name: "Change flow" }));

    expect(
      await screen.findByRole("button", { name: "Files · 1" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^References · Aurora lamp/ })
    ).toBeInTheDocument();
  });

  // The composer's own context: the board takes the picked entities, and the
  // flows with nowhere to put a reference image say so rather than drop it.
  it("carries the picked entities into the board", async () => {
    const user = userEvent.setup();
    renderSurface();
    await user.click(
      screen.getByRole("button", { name: /^References · none/ })
    );
    await user.click(screen.getByRole("button", { name: "Aurora lamp" }));
    await user.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: /^References for this project/ })
      ).not.toBeInTheDocument()
    );

    await user.click(
      screen.getByRole("button", {
        name: /^Create storyboard Plan scenes/
      })
    );


    await waitFor(() =>
      expect(createStoryboard).toHaveBeenCalledWith(
        expect.objectContaining({
          document: expect.objectContaining({ entityIds: ["e1"] })
        })
      )
    );
  });

  it("opens the video generation tab when entities are picked on Home", async () => {
    const user = userEvent.setup();
    renderSurface();
    await user.click(screen.getByRole("button", { name: /^References · none/ }));
    await user.click(screen.getByRole("button", { name: "Aurora lamp" }));
    await user.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: /^References for this project/ })
      ).not.toBeInTheDocument()
    );

    await user.click(
      screen.getByRole("button", {
        name: /^Create video /
      })
    );

    await waitFor(() =>
      expect(openCreateSession).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ mode: "video" })
      )
    );
    // Create carries the picked entity as its token, which the server
    // expands when the take is generated (UX research study 23).
    expect(openCreateSession).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ prompt: expect.stringContaining("entity://e1") })
    );
    expect(addNotification).not.toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringContaining("Aurora lamp") })
    );
  });

  // A flow filed into the open project leaves that project where it is:
  // "Change flow" drops the draft but never the row it did not make.
  it("files into the open project and leaves it on change flow", async () => {
    actualTabsStore.useWorkspaceTabsStore.setState({
      activeProjectId: "p-current"
    });
    renderSurface();
    await userEvent.type(
      screen.getByPlaceholderText(/Describe what you want to create/),
      "A spot for our desk lamp"
    );
    await userEvent.click(
      screen.getByRole("button", {
        name: /^Create storyboard Plan scenes/
      })
    );


    // No project row is made — the board is filed into the open project.
    await waitFor(() =>
      expect(createStoryboard).toHaveBeenCalledWith({
        name: "A spot for our desk lamp",
        projectId: "p-current",
        document: expect.objectContaining({
          brief: "A spot for our desk lamp",
          setupStage: "idea"
        })
      })
    );
    expect(createProject).not.toHaveBeenCalled();
    expect(await screen.findByTestId("setup-flow")).toHaveTextContent("b7");

    await userEvent.click(
      screen.getByRole("button", { name: "Change flow" })
    );

    await waitFor(() =>
      expect(storyboardDelete).toHaveBeenCalledWith({ id: "b7" })
    );
    expect(projectDelete).not.toHaveBeenCalled();
    expect(
      await screen.findByRole("group", { name: "Start with a guided flow" })
    ).toBeInTheDocument();
  });
});

it("leads with five creation types and reveals the others on request", async () => {
    renderSurface(null, false);
    const cards = screen.getByRole("group", { name: "Start with a guided flow" });
    for (const title of ["image", "video", "storyboard", "app", "workflow"]) {
      expect(
        within(cards).getByRole("button", { name: new RegExp(`^Create ${title} `) })
      ).toBeInTheDocument();
    }
    expect(within(cards).queryByRole("button", { name: /^Read aloud/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /^More creation types/ }));
    for (const title of ["Script", "Read aloud", "Game", "Reference", "3D model"]) {
      expect(
        within(cards).getByRole("button", { name: new RegExp(`^${title} `) })
      ).toBeInTheDocument();
    }
    await userEvent.click(screen.getByRole("combobox", { name: "Game type" }));
    await userEvent.click(screen.getByRole("option", { name: "3D exploration" }));
    expect(within(cards).getByRole("button", { name: /Game Start with a playable 3D exploration scene/ })).toBeInTheDocument();
  });

  // UX research study 13: people who wanted something ready-made unfolded the
  // creation types first, and the examples were not among them.
  it("names the examples on the creation types bar and opens them from it", async () => {
    renderSurface(null, false);
    const bar = screen.getByRole("button", { name: /^More creation types/ });
    expect(bar).toHaveTextContent("Ready-made examples");
    await userEvent.click(bar);
    const cards = screen.getByRole("group", { name: "Start with a guided flow" });
    await userEvent.click(
      within(cards).getByRole("button", { name: /^Ready-made examples / })
    );

    expect(openExamplesTab).toHaveBeenCalledWith("workflows");
    expect(createProject).not.toHaveBeenCalled();
    expect(createNewThread).not.toHaveBeenCalled();
  });

  // UX research study 26 (I5, I11): people who wanted a blank document opened
  // the creation types first, and Home's blank-document grid is gone (C1).
  it("names blank documents on the creation types bar and opens the + New menu from it", async () => {
    useNewTabMenuStore.getState().setOpen(false);
    renderSurface(null, false);
    const bar = screen.getByRole("button", { name: /^More creation types/ });
    expect(bar).toHaveTextContent("blank documents");
    await userEvent.click(bar);
    const cards = screen.getByRole("group", { name: "Start with a guided flow" });
    await userEvent.click(within(cards).getByRole("button", { name: /^Blank document / }));
    expect(useNewTabMenuStore.getState().open).toBe(true);
    expect(createProject).not.toHaveBeenCalled();
    expect(createNewThread).not.toHaveBeenCalled();
  });
