import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";

const openTab = jest.fn();
let activeProjectId: string | null = "p1";
let personalProjectId: string | null = "personal";
let documentCount = 1;
let extraDocuments: Record<string, unknown>[] = [];
const documentPage = jest.fn(
  (input: { id: string; offset: number; limit: number }) => {
    const boards = Array.from({ length: documentCount }, (_, index) => ({
      type: "storyboard",
      ref: `${input.id}-board-${index + 1}`,
      name: `${input.id} board${documentCount > 1 ? ` ${index + 1}` : ""}`,
      updatedAt: `2026-12-0${Math.max(1, 5 - index)}T10:00:00Z`,
      thumbnails: [],
      preview: null
    }));
    const all = [...extraDocuments, ...boards];
    return {
      data: {
        documents: all.slice(input.offset, input.offset + input.limit),
        total: all.length,
        partial: false
      },
      isPending: false,
      error: null
    };
  }
);
let threads: Record<string, unknown>[] = [];
const threadList = jest.fn((input: { project_id: string; limit: number }) => ({
  data: { threads: threads.slice(0, input.limit), next: null }
}));
const handleViewChange = jest.fn();
const renameDocument = jest.fn();

jest.mock("../../../hooks/useRenameDocument", () => ({
  useRenameDocument: () => renameDocument
}));

jest.mock("../../../stores/WorkspaceTabsStore", () => ({
  LOOSE_PROJECT_ID: "default",
  useWorkspaceTabsStore: <T,>(
    selector: (state: {
      activeProjectId: string | null;
      personalProjectId: string | null;
      openTab: jest.Mock;
    }) => T
  ) => selector({ activeProjectId, personalProjectId, openTab })
}));

jest.mock("../../../trpc/client", () => ({
  trpc: {
    projects: {
      documentPage: {
        useQuery: (input: { id: string; offset: number; limit: number }) =>
          documentPage(input)
      }
    },
    threads: {
      list: {
        useQuery: (input: { project_id: string; limit: number }) => threadList(input)
      }
    }
  }
}));

jest.mock("../../../hooks/useProjects", () => ({
  useProjectSummaries: () => ({
    data: [{ project: { id: "p1", name: "Launch film" } }]
  })
}));

jest.mock("../../../stores/PanelStore", () => ({
  usePanelStore: <T,>(selector: (state: { handleViewChange: jest.Mock }) => T) =>
    selector({ handleViewChange })
}));

jest.mock("../ProjectDocumentCard", () => ({
  __esModule: true,
  default: ({
    document,
    onOpen,
    onRename,
    compact
  }: {
    document: { name: string };
    onOpen: (document: { name: string }) => void;
    onRename: (document: { name: string }, name: string) => void;
    compact: boolean;
  }) => (
    <>
      <button
        type="button"
        data-compact={compact}
        onClick={() => onOpen(document)}
      >
        {document.name}
      </button>
      <button type="button" onClick={() => onRename(document, "Renamed")}>
        Rename card
      </button>
    </>
  )
}));


import CurrentProjectDocuments from "../CurrentProjectDocuments";

const renderDocuments = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <CurrentProjectDocuments />
    </ThemeProvider>
  );

beforeEach(() => {
  jest.clearAllMocks();
  activeProjectId = "p1";
  personalProjectId = "personal";
  documentCount = 1;
  extraDocuments = [];
  threads = [];
});

it("shows and opens documents from the active project, under its name, with no project picker", async () => {
  renderDocuments();
  expect(documentPage).toHaveBeenCalledWith({ id: "p1", offset: 0, limit: 4 });
  expect(screen.getByRole("heading", { name: "Recent in Launch film" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Switch project|Personal/ })).toBeNull();
  const document = screen.getByRole("button", { name: "p1 board" });
  expect(document).toHaveAttribute("data-compact", "true");
  await userEvent.click(document);
  expect(openTab).toHaveBeenCalledWith({
    type: "storyboard",
    ref: "p1-board-1",
    title: "p1 board",
    projectId: "p1"
  });
});

it("renames a card's document by type and id", async () => {
  renderDocuments();
  await userEvent.click(screen.getByRole("button", { name: "Rename card" }));
  expect(renameDocument).toHaveBeenCalledWith(
    { type: "storyboard", ref: "p1-board-1", currentName: "p1 board" },
    "Renamed"
  );
});

it("uses the personal project when no project is selected", () => {
  activeProjectId = null;
  renderDocuments();
  expect(documentPage).toHaveBeenCalledWith({ id: "personal", offset: 0, limit: 4 });
  expect(threadList).toHaveBeenCalledWith({ project_id: "personal", limit: 4 });
  expect(screen.getByRole("button", { name: "personal board" })).toBeInTheDocument();
});

it("merges documents and chats newest first, four cards, with no pager (Home F4)", async () => {
  documentCount = 4;
  threads = [
    { id: "t1", title: "Launch plan", kind: "chat", project_id: "p1", updated_at: "2026-12-06T09:00:00Z" },
    { id: "t2", title: "Old chat", kind: "chat", project_id: "p1", updated_at: "2026-11-01T09:00:00Z" }
  ];
  renderDocuments();
  const cards = screen.getAllByRole("button", { name: /p1 board|Launch plan|Old chat/ });
  expect(cards.map((card) => card.getAttribute("aria-label") ?? card.textContent)).toEqual([
    "Launch plan",
    "p1 board 1",
    "p1 board 2",
    "p1 board 3"
  ]);
  expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
  expect(screen.getByText("Documents and chats, most recent first")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Launch plan" }));
  expect(openTab).toHaveBeenCalledWith(
    expect.objectContaining({ type: "chat", ref: "t1", projectId: "p1" })
  );
});

it("opens Project files for the full list", async () => {
  renderDocuments();
  await userEvent.click(screen.getByRole("button", { name: /All in Project files/ }));
  expect(handleViewChange).toHaveBeenCalledWith("files");
});

it("lists a saved text file and opens it in its text tab (study-7-I5)", async () => {
  extraDocuments = [
    {
      type: "text",
      ref: "text-1",
      name: "Notes.md",
      updatedAt: "2026-12-06T10:00:00Z",
      thumbnails: [],
      preview: null
    }
  ];
  renderDocuments();
  expect(screen.queryByText("No documents in this project yet")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Notes.md" }));
  expect(openTab).toHaveBeenCalledWith({
    type: "text",
    ref: "text-1",
    title: "Notes.md",
    projectId: "p1"
  });
});
