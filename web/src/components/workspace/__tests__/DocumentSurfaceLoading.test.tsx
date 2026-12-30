/**
 * Document surfaces hold their content behind the initial server load.
 *
 * The store seeds an empty document on mount, so a surface that renders
 * straight away shows an empty board/script — indistinguishable from one that
 * really is empty. Each waits on its sync hook instead.
 */

import userEvent from "@testing-library/user-event";
import { render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";

import StoryboardSurface from "../StoryboardSurface";
import ScriptSurface from "../ScriptSurface";
import mockTheme from "../../../__mocks__/themeMock";
import type { DocumentLoadState } from "../../../stores/documentSync";

const boardTab = {
  id: "storyboard:board-1",
  type: "storyboard" as const,
  ref: "board-1",
  mode: "edit" as const,
  title: "Board"
};

jest.mock("../WorkspaceDocumentBar", () => ({
  __esModule: true,
  default: ({ tab }: { tab: { title: string } }) => (
    <div role="toolbar" aria-label={`${tab.title} document`} />
  )
}));

const scriptTab = {
  id: "script:script-1",
  type: "script" as const,
  ref: "script-1",
  mode: "edit" as const,
  title: "Script"
};

jest.mock("../../../hooks/useMediaQuery", () => ({
  __esModule: true,
  default: () => false,
  useMediaQuery: () => false
}));

let storyboardLoadState: DocumentLoadState = "loading";
let scriptLoadState: DocumentLoadState = "loading";

const mockStoryboardSync = jest.fn(() => ({
  ready: Promise.resolve(storyboardLoadState),
  dispose: jest.fn()
}));
jest.mock("../../../editor_host/storyboard/useStoryboardServerSync", () => ({
  useWebStoryboardBinding: (documentId: string) => ({
    documentId,
    host: jest.requireActual("../../../editor_host/webEditorHost").getWebEditorHost(),
    acquire: mockStoryboardSync
  })
}));
jest.mock("../../../editor_host/script/useScriptServerSync", () => ({
  useWebScriptBinding: (documentId: string) => ({
    documentId,
    host: jest.requireActual("../../../editor_host/webEditorHost").getWebEditorHost(),
    acquire: () => ({ready: Promise.resolve(scriptLoadState), dispose: jest.fn()})
  })
}));

jest.mock("../../../editor_host/storyboard/useStoryboardAgentBridge", () => ({
  useStoryboardAgentBridge: jest.fn()
}));
jest.mock("../../../editor_host/script/useScriptAgentBridge", () => ({
  useScriptAgentBridge: jest.fn()
}));
jest.mock("../../../hooks/useDocumentUndoShortcuts", () => ({
  useDocumentUndoShortcuts: jest.fn()
}));
jest.mock("../../../editor_host/storyboard/StoryboardGenerationStore", () => ({
  useStoryboardGenerationSubscriptions: jest.fn()
}));
jest.mock("../../../editor_host/storyboard/useDirectScreenplay", () => ({
  useDirectScreenplay: () => ({
    direct: jest.fn(),
    directing: false,
    error: null
  })
}));
jest.mock("../../../editor_host/storyboard/useAssembleTimeline", () => ({
  useAssembleTimeline: () => ({
    assemble: jest.fn(),
    assembling: false,
    error: null
  })
}));

jest.mock("../../../editor_host/storyboard/StoryboardBoard", () => ({
  __esModule: true,
  default: () => <div>storyboard board</div>
}));
jest.mock("../../../editor_host/storyboard/StoryboardQueueOverlay", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../../../editor_host/storyboard/StoryboardAgentPanel", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../../../editor_host/script/ScriptDocumentPane", () => ({
  __esModule: true,
  default: () => <div>script document</div>
}));
jest.mock("../../../editor_host/script/ScriptCastPanel", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../../../editor_host/script/ScriptAgentPanel", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);

const withTheme = (ui: React.ReactElement) =>
  render(<ThemeProvider theme={mockTheme}>{ui}</ThemeProvider>);

describe("document surfaces during the initial load", () => {
  it("retries a failed storyboard load without closing the tab", async () => {
    storyboardLoadState = "error";
    withTheme(<StoryboardSurface refId="board-1" mode="edit" active tab={boardTab} />);
    await userEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(mockStoryboardSync).toHaveBeenCalledTimes(2);
  });

  it("shows a spinner instead of an empty storyboard", () => {
    storyboardLoadState = "loading";
    withTheme(<StoryboardSurface refId="board-1" mode="edit" active tab={boardTab} />);

    expect(screen.getByText("Loading storyboard")).toBeInTheDocument();
    expect(screen.queryByText("storyboard board")).not.toBeInTheDocument();
  });

  it("renders the storyboard once the load lands", async () => {
    storyboardLoadState = "ready";
    withTheme(<StoryboardSurface refId="board-1" mode="edit" active tab={boardTab} />);

    expect(await screen.findByText("storyboard board")).toBeInTheDocument();
    expect(screen.queryByText("Loading storyboard")).not.toBeInTheDocument();
  });

  it("says so when a storyboard cannot be loaded", async () => {
    storyboardLoadState = "error";
    withTheme(<StoryboardSurface refId="board-1" mode="edit" active tab={boardTab} />);

    expect(
      await screen.findByText("Could not load this storyboard")
    ).toBeInTheDocument();
  });

  it("shows a spinner instead of an empty script", () => {
    scriptLoadState = "loading";
    withTheme(
      <ScriptSurface refId="script-1" mode="edit" active tab={scriptTab} />
    );

    expect(screen.getByText("Loading script")).toBeInTheDocument();
    expect(screen.queryByText("script document")).not.toBeInTheDocument();
  });

  it("renders the script once the load lands", async () => {
    scriptLoadState = "ready";
    withTheme(
      <ScriptSurface refId="script-1" mode="edit" active tab={scriptTab} />
    );

    expect(await screen.findByText("script document")).toBeInTheDocument();
  });
});
