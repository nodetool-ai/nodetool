import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import { useDocumentDraftStore } from "../../../stores/DocumentDraftStore";
import { useNotificationStore } from "../../../stores/NotificationStore";
import { tabId } from "../../../stores/WorkspaceTabsStore";
import { buildWorkspaceFileRef } from "../workspaceFileRef";
import WorkspaceFileText from "../WorkspaceFileText";

jest.mock("../MonacoPane", () => ({
  __esModule: true,
  default: ({
    value,
    onChange,
    onSave
  }: {
    value: string;
    onChange?: (next: string) => void;
    onSave?: () => void;
  }) => (
    <div>
      <textarea
        data-testid="monaco"
        aria-label="workspace file content"
        value={value}
        onChange={(event) => onChange?.(event.target.value)}
      />
      {onSave && (
        <button type="button" onClick={onSave}>
          Trigger save shortcut
        </button>
      )}
    </div>
  )
}));

const mockReadFile = jest.fn();
const mockWriteFile = jest.fn();

jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    workspace: {
      readFile: {
        query: (...args: unknown[]) => mockReadFile(...args)
      },
      writeFile: {
        mutate: (...args: unknown[]) => mockWriteFile(...args)
      }
    }
  }
}));

const renderFile = (
  props: {
    workspaceId?: string;
    path?: string;
    kind?: "markdown" | "csv" | "code" | "text";
    mode?: "edit" | "view";
  } = {},
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } }
  })
) => {
  const workspaceId = props.workspaceId ?? "ws-1";
  const path = props.path ?? "notes.md";
  const kind = props.kind ?? "markdown";
  const mode = props.mode ?? "edit";
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={mockTheme}>
        <WorkspaceFileText
          workspaceId={workspaceId}
          path={path}
          kind={kind}
          mode={mode}
        />
      </ThemeProvider>
    </QueryClientProvider>
  );
  return { ...view, queryClient, workspaceId, path };
};

describe("WorkspaceFileText", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useDocumentDraftStore.setState({
      dirtyTabs: {},
      savingTabs: {},
      codeDrafts: {}
    });
    useNotificationStore.setState({ notifications: [] });
  });

  it("ASTRA-WEB-UI-2: publishes dirty and saving state to DocumentDraftStore for manually saved files", async () => {
    const fileTabId = tabId(
      "workspace-file",
      buildWorkspaceFileRef("ws-1", "notes.md")
    );
    mockReadFile.mockResolvedValue({
      content: "Initial text",
      size: 12,
      modified_at: "2026-01-01T00:00:00.000Z",
      truncated: false
    });

    let resolveWrite!: (entry: {
      name: string;
      path: string;
      size: number;
      is_dir: boolean;
      modified_at: string;
    }) => void;
    mockWriteFile.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveWrite = resolve;
        })
    );

    const { unmount } = renderFile({ path: "notes.md", kind: "markdown", mode: "edit" });
    const editor = await screen.findByTestId("monaco");
    expect(editor).toHaveValue("Initial text");
    expect(useDocumentDraftStore.getState().dirtyTabs[fileTabId]).toBe(false);

    await userEvent.type(editor, " updated");
    expect(useDocumentDraftStore.getState().dirtyTabs[fileTabId]).toBe(true);

    // Trigger manual save and verify saving state is published.
    await userEvent.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() =>
      expect(useDocumentDraftStore.getState().savingTabs[fileTabId]).toBe(true)
    );

    await act(async () => {
      resolveWrite({
        name: "notes.md",
        path: "notes.md",
        size: 20,
        is_dir: false,
        modified_at: "2026-01-01T00:01:00.000Z"
      });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(useDocumentDraftStore.getState().dirtyTabs[fileTabId]).toBe(false);
      expect(useDocumentDraftStore.getState().savingTabs[fileTabId]).toBe(false);
    });

    // Make dirty again and unmount: dirty flag clears on teardown.
    await userEvent.type(editor, "!");
    expect(useDocumentDraftStore.getState().dirtyTabs[fileTabId]).toBe(true);
    unmount();
    expect(useDocumentDraftStore.getState().dirtyTabs[fileTabId]).toBe(false);
  });

  it("ASTRA-WEB-UI-5: adopts newer disk content on refetch when clean", async () => {
    mockReadFile
      .mockResolvedValueOnce({
        content: "Disk A",
        size: 6,
        modified_at: "2026-01-01T00:00:00.000Z",
        truncated: false
      })
      .mockResolvedValueOnce({
        content: "Disk B",
        size: 6,
        modified_at: "2026-01-01T00:02:00.000Z",
        truncated: false
      });

    const { queryClient } = renderFile({ path: "app.ts", kind: "code", mode: "edit" });
    expect(await screen.findByTestId("monaco")).toHaveValue("Disk A");

    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["workspaceFile", "ws-1", "app.ts"]
      });
    });

    await waitFor(() =>
      expect(screen.getByTestId("monaco")).toHaveValue("Disk B")
    );
    expect(screen.queryByRole("button", { name: /reload from disk/i })).toBeNull();
  });

  it("ASTRA-WEB-UI-5 & ASTRA-R2-WEB-7: uses atomic conditional writeFile with expected_content_hash, surfaces conflict without overwriting disk, and reserves unconditional write for Overwrite disk", async () => {
    mockReadFile.mockResolvedValueOnce({
      content: "Disk A",
      size: 6,
      modified_at: "2026-01-01T00:00:00.000Z",
      content_hash: "hash-A",
      truncated: false
    });

    // Server atomically rejects the write when another writer updated disk to C.
    mockWriteFile
      .mockRejectedValueOnce(
        Object.assign(new Error("File was modified on disk since it was loaded"), {
          data: {
            code: "CONFLICT",
            conflictCode: "WORKSPACE_FILE_CONFLICT",
            currentUpdatedAt: "2026-01-01T00:02:00.000Z",
            details: {
              content: "Disk C",
              modified_at: "2026-01-01T00:02:00.000Z",
              content_hash: "hash-C",
              truncated: false
            }
          }
        })
      )
      .mockResolvedValueOnce({
        name: "app.ts",
        path: "app.ts",
        size: 12,
        is_dir: false,
        modified_at: "2026-01-01T00:03:00.000Z",
        content_hash: "hash-local"
      });

    renderFile({ path: "app.ts", kind: "code", mode: "edit" });
    const editor = await screen.findByTestId("monaco");
    await userEvent.clear(editor);
    await userEvent.paste("Local edit A+");

    await userEvent.click(screen.getByRole("button", { name: /^save$/i }));

    // Atomic conditional write sends expected_content_hash directly without a separate pre-write readFile.
    expect(mockReadFile).toHaveBeenCalledTimes(1);
    expect(mockWriteFile).toHaveBeenNthCalledWith(1, {
      id: "ws-1",
      path: "app.ts",
      content: "Local edit A+",
      expected_content_hash: "hash-A"
    });

    // Conflict banner appears and dirty local draft is preserved.
    expect(await screen.findByRole("button", { name: /reload from disk/i })).toBeInTheDocument();
    expect(editor).toHaveValue("Local edit A+");

    // User explicitly chooses Overwrite disk -> sends unconditional write without CAS precondition.
    await userEvent.click(screen.getByRole("button", { name: /overwrite disk/i }));
    await waitFor(() =>
      expect(mockWriteFile).toHaveBeenNthCalledWith(2, {
        id: "ws-1",
        path: "app.ts",
        content: "Local edit A+"
      })
    );
  });

  it("ASTRA-WEB-UI-5: preserves dirty draft on external refetch and lets the user reload from disk", async () => {
    mockReadFile
      .mockResolvedValueOnce({
        content: "Disk A",
        size: 6,
        modified_at: "2026-01-01T00:00:00.000Z",
        truncated: false
      })
      .mockResolvedValueOnce({
        content: "Disk B",
        size: 6,
        modified_at: "2026-01-01T00:02:00.000Z",
        truncated: false
      });

    const { queryClient } = renderFile({ path: "notes.md", kind: "markdown", mode: "edit" });
    const editor = await screen.findByTestId("monaco");
    await userEvent.clear(editor);
    await userEvent.paste("Unsaved local draft");

    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["workspaceFile", "ws-1", "notes.md"]
      });
    });

    expect(await screen.findByRole("button", { name: /reload from disk/i })).toBeInTheDocument();
    expect(editor).toHaveValue("Unsaved local draft");

    await userEvent.click(screen.getByRole("button", { name: /reload from disk/i }));
    expect(editor).toHaveValue("Disk B");
  });

  it("ASTRA-WEB-UI-3: serializes CSV edits made during an in-flight autosave when closing the tab", async () => {
    jest.useFakeTimers();
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    try {
      let diskContent = "a,b\n1,2";
      mockReadFile.mockImplementation(async () => ({
        content: diskContent,
        size: diskContent.length,
        modified_at: "2026-01-01T00:00:00.000Z",
        truncated: false
      }));

      let resolveFirstWrite!: (entry: {
        name: string;
        path: string;
        size: number;
        is_dir: boolean;
        modified_at: string;
      }) => void;
      const writes: string[] = [];
      mockWriteFile.mockImplementation(({ content }: { content: string }) => {
        writes.push(content);
        diskContent = content;
        if (writes.length === 1) {
          return new Promise((resolve) => {
            resolveFirstWrite = resolve;
          });
        }
        return Promise.resolve({
          name: "data.csv",
          path: "data.csv",
          size: content.length,
          is_dir: false,
          modified_at: "2026-01-01T00:02:00.000Z"
        });
      });

      const { unmount } = renderFile({ path: "data.csv", kind: "csv", mode: "edit" });
      const editor = await screen.findByTestId("monaco");

      // Edit 1 -> starts in-flight autosave after 1000ms.
      await user.clear(editor);
      await user.paste("a,b\n1,3");
      await act(async () => {
        jest.advanceTimersByTime(1000);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(writes).toEqual(["a,b\n1,3"]);

      // Edit 2 during in-flight save, then unmount immediately.
      await user.clear(editor);
      await user.paste("a,b\n1,4");
      unmount();

      // Must NOT fire edit 2 concurrently while edit 1 is still in flight.
      expect(writes).toEqual(["a,b\n1,3"]);

      await act(async () => {
        resolveFirstWrite({
          name: "data.csv",
          path: "data.csv",
          size: 7,
          is_dir: false,
          modified_at: "2026-01-01T00:01:00.000Z"
        });
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(writes).toEqual(["a,b\n1,3", "a,b\n1,4"]);
    } finally {
      jest.useRealTimers();
    }
  });
});
