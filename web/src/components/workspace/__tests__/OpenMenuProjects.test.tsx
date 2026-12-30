/**
 * The `[+]` menu creates blank documents. Starting a project lives on the
 * project selector.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";

const createWorkflow = jest.fn(async () => undefined);
const createDocument = jest.fn(async () => undefined);
jest.mock("../newDocumentCatalog", () => ({
  TEXT_FILE_TEMPLATES: [],
  useNewDocumentCatalog: () => ({
    entries: [
      {
        key: "workflow",
        label: "Workflow",
        menuLabel: "New workflow",
        type: "workflow",
        icon: null,
        create: createWorkflow
      },
      {
        key: "document",
        label: "Document",
        menuLabel: "New document",
        type: "text",
        icon: null,
        create: createDocument
      }
    ],
    createTextFile: jest.fn(),
    createBlankStoryboard: jest.fn(),
    installStoryboardExample: jest.fn(),
    creating: null
  })
}));

jest.mock("../../../editor_host/storyboard/useStoryboards", () => ({
  useExampleStoryboards: () => ({ data: undefined, isLoading: false })
}));

jest.mock("../useGuidedFlowStarters", () => ({
  useGuidedFlowStarters: () => ({
    starters: [],
    starting: null
  })
}));

jest.mock("../../../stores/WorkspaceTabsStore", () => ({
  useWorkspaceTabsStore: <T,>(selector: (s: { openTab: jest.Mock }) => T): T =>
    selector({ openTab: jest.fn() })
}));

import OpenMenu from "../OpenMenu";

const onClose = jest.fn();
const renderMenu = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <OpenMenu anchorEl={document.body} open onClose={onClose} />
    </ThemeProvider>
  );

beforeEach(() => {
  jest.clearAllMocks();
});

describe("OpenMenu projects", () => {
  it("does not start a project from the New menu", () => {
    renderMenu();
    expect(screen.queryByText("Start a project…")).not.toBeInTheDocument();
  });

  it("creates a workflow from the root menu and a blank document from the submenu", async () => {
    renderMenu();
    await userEvent.click(screen.getByText("More formats"));
    await userEvent.click(screen.getByText("Workflow"));
    expect(createWorkflow).toHaveBeenCalled();

    if (!screen.queryByText("Blank document")) {
      await userEvent.click(screen.getByText("More formats"));
    }
    await userEvent.click(screen.getByText("Blank document"));
    await userEvent.click(screen.getByText("New document"));
    expect(createDocument).toHaveBeenCalled();
  });
});
