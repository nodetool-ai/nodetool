import { installGlobal, stub } from "../../../test-utils/doubles";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import type { Asset } from "../../../stores/ApiTypes";
import type { WorkspaceTab } from "../../../stores/WorkspaceTabsStore";

jest.mock("../../../hooks/useRenameDocument", () => ({
  useRenameDocument: () => jest.fn()
}));

// Monaco is stood in for by a textarea, so an edit is a real typed change.
jest.mock("../MonacoPane", () => ({
  __esModule: true,
  default: ({
    value,
    onChange
  }: {
    value: string;
    onChange?: (next: string) => void;
  }) => (
    <textarea
      data-testid="monaco"
      aria-label="svg source"
      value={value}
      onChange={(event) => onChange?.(event.target.value)}
    />
  )
}));

jest.mock("../AssetAgentPanel", () => ({
  __esModule: true,
  default: ({ type, assetId }: { type: string; assetId: string }) => (
    <div>{`${type} assistant for ${assetId}`}</div>
  )
}));

const mockTrpcUpdate = jest.fn();
jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    assets: {
      update: {
        mutate: (...args: unknown[]) => mockTrpcUpdate(...args)
      }
    }
  }
}));

const mockAdd = jest.fn();
const mockCreateAsset = jest.fn();
jest.mock("../../../stores/AssetStore", () => ({
  useAssetStore: Object.assign(
    <T,>(selector: (s: { add: unknown; createAsset: unknown }) => T) =>
      selector({ add: mockAdd, createAsset: mockCreateAsset }),
    {
      getState: () => ({ add: mockAdd, createAsset: mockCreateAsset })
    }
  )
}));
jest.mock("../../../stores/NotificationStore", () => ({
  useNotificationStore: <T,>(selector: (s: { addNotification: unknown }) => T) =>
    selector({ addNotification: jest.fn() })
}));

let currentAsset: Asset = stub<Asset>({
  id: "svg-1",
  name: "logo.svg",
  content_type: "image/svg+xml",
  get_url: "http://localhost/logo.svg",
  updated_at: "2026-01-01T00:00:00.000Z"
});
const mockRefetchAsset = jest.fn();

jest.mock("../../../serverState/useAssetById", () => ({
  useAssetById: () => ({
    data: currentAsset,
    isLoading: false,
    error: null,
    refetch: mockRefetchAsset
  })
}));

import SvgSurface from "../SvgSurface";
import { useDocumentDraftStore } from "../../../stores/DocumentDraftStore";
import {
  getSvgAgentHandler,
  hasSvgAgentHandler
} from "../svgAgentBridge";
import { act } from "@testing-library/react";

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4"/></svg>';

const renderSurface = (mode: "view" | "edit") => {
  const tab: WorkspaceTab = {
    id: "svg:svg-1",
    type: "svg",
    ref: "svg-1",
    mode,
    title: "logo.svg"
  };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } }
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={mockTheme}>
        <SvgSurface refId="svg-1" mode={mode} active tab={tab} />
      </ThemeProvider>
    </QueryClientProvider>
  );
};

describe("SvgSurface", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useDocumentDraftStore.setState({ dirtyTabs: {}, savingTabs: {}, codeDrafts: {} });
    currentAsset = stub<Asset>({
      id: "svg-1",
      name: "logo.svg",
      content_type: "image/svg+xml",
      get_url: "http://localhost/logo.svg",
      updated_at: "2026-01-01T00:00:00.000Z"
    });
    mockTrpcUpdate.mockResolvedValue({
      ...currentAsset,
      updated_at: "2026-01-01T00:01:00.000Z"
    });
    mockCreateAsset.mockResolvedValue(
      stub<Asset>({ id: "svg-copy-1", name: "logo (Copy).svg" })
    );
    installGlobal(
      "fetch",
      jest.fn().mockResolvedValue({ ok: true, text: async () => SVG })
    );
  });

  it("paints the vector in view mode", async () => {
    const { container } = renderSurface("view");
    await waitFor(() =>
      expect(container.querySelector("svg rect")).not.toBeNull()
    );
    expect(screen.queryByTestId("monaco")).toBeNull();
  });

  it("shows the source beside a live preview in edit mode", async () => {
    const { container } = renderSurface("edit");
    expect(await screen.findByTestId("monaco")).toHaveValue(SVG);
    expect(container.querySelector("svg rect")).not.toBeNull();
  });

  it("previews the edited markup before it is saved", async () => {
    const { container } = renderSurface("edit");
    const source = await screen.findByTestId("monaco");

    await userEvent.clear(source);
    await userEvent.paste(
      '<svg xmlns="http://www.w3.org/2000/svg"><circle r="2"/></svg>'
    );

    await waitFor(() =>
      expect(container.querySelector("svg circle")).not.toBeNull()
    );
    expect(container.querySelector("svg rect")).toBeNull();
    // Nothing was written: the preview reflects the buffer, not the asset.
    expect(mockTrpcUpdate).not.toHaveBeenCalled();
  });

  it("saves the edited markup a moment after typing stops", async () => {
    renderSurface("edit");
    const source = await screen.findByTestId("monaco");

    await userEvent.clear(source);
    await userEvent.paste("<svg><circle r=\"2\"/></svg>");
    // No Save button: the edit saves itself.
    expect(screen.queryByRole("button", { name: /^save$/i })).toBeNull();

    await waitFor(
      () =>
        expect(mockTrpcUpdate).toHaveBeenCalledWith({
          id: "svg-1",
          name: "logo.svg",
          parent_id: undefined,
          data: "<svg><circle r=\"2\"/></svg>",
          content_type: "image/svg+xml",
          expected_updated_at: "2026-01-01T00:00:00.000Z"
        }),
      { timeout: 3000 }
    );
    expect(mockTrpcUpdate).toHaveBeenCalledTimes(1);
  });

  it("shows the save state and history in the document bar", async () => {
    renderSurface("edit");
    const source = await screen.findByTestId("monaco");
    const bar = screen.getByRole("toolbar", { name: "logo.svg document" });
    expect(bar).toHaveTextContent("Saved");

    await userEvent.type(source, " ");

    expect(bar).toHaveTextContent("Unsaved changes");
    expect(
      screen.getByRole("button", { name: /undo/i })
    ).toBeInTheDocument();
    await waitFor(() => expect(bar).toHaveTextContent("Saved"), { timeout: 3000 });
  });

  it("docks the assistant beside the editor in edit mode", async () => {
    renderSurface("edit");
    await screen.findByTestId("monaco");
    expect(screen.getByText("svg assistant for svg-1")).toBeInTheDocument();
  });

  it("serves the agent tools only in edit mode", async () => {
    const view = renderSurface("view");
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(hasSvgAgentHandler("svg-1")).toBe(false);
    view.unmount();

    const edit = renderSurface("edit");
    await screen.findByTestId("monaco");
    expect(hasSvgAgentHandler("svg-1")).toBe(true);
    edit.unmount();
    expect(hasSvgAgentHandler("svg-1")).toBe(false);
  });

  it("applies agent edits to the draft and saves them", async () => {
    const { container } = renderSurface("edit");
    await screen.findByTestId("monaco");
    const handler = getSvgAgentHandler("svg-1");
    expect(handler.getSnapshot()).toMatchObject({ markup: SVG, dirty: false });

    const next = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="2"/></svg>';
    act(() => {
      expect(handler.setMarkup(next)).toMatchObject({
        markup: next,
        dirty: true
      });
    });
    expect(screen.getByTestId("monaco")).toHaveValue(next);
    expect(container.querySelector("svg circle")).not.toBeNull();
    expect(mockTrpcUpdate).not.toHaveBeenCalled();

    let saved: unknown;
    await act(async () => {
      saved = await getSvgAgentHandler("svg-1").save();
    });
    expect(mockTrpcUpdate).toHaveBeenCalledWith({
      id: "svg-1",
      name: "logo.svg",
      parent_id: undefined,
      data: next,
      content_type: "image/svg+xml",
      expected_updated_at: "2026-01-01T00:00:00.000Z"
    });
    expect(saved).toMatchObject({ dirty: false });
  });

  it("keeps the view bar to the title and View/Edit", async () => {
    renderSurface("view");
    const bar = await screen.findByRole("toolbar", {
      name: "logo.svg document"
    });
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
    expect(bar).not.toHaveTextContent("Saved");
    expect(screen.queryByRole("button", { name: /save/i })).toBeNull();
  });

  it("does not run script in markup it paints", async () => {
    installGlobal(
      "fetch",
      jest.fn().mockResolvedValue({
        ok: true,
        text: async () =>
          '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script>' +
          '<rect onload="1" width="4" height="4"/></svg>'
      })
    );
    const { container } = renderSurface("view");
    await waitFor(() =>
      expect(container.querySelector("svg rect")).not.toBeNull()
    );
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("[onload]")).toBeNull();
  });

  it("ASTRA-WEB-UI-4: forwards expected_updated_at, advances baseline after save, and recovers from CAS conflicts", async () => {
    const conflictError = Object.assign(
      new Error("Asset was modified since last read (optimistic concurrency conflict)"),
      { data: { code: "CONFLICT", apiCode: "ALREADY_EXISTS" } }
    );
    mockTrpcUpdate
      .mockResolvedValueOnce({
        ...currentAsset,
        updated_at: "2026-01-01T00:01:00.000Z"
      })
      .mockRejectedValueOnce(conflictError);

    renderSurface("edit");
    const source = await screen.findByTestId("monaco");

    // First edit saves against initial baseline rev-1 and advances baseline to rev-2.
    await userEvent.clear(source);
    await userEvent.paste("<svg><rect width=\"10\"/></svg>");
    await waitFor(() => expect(mockTrpcUpdate).toHaveBeenCalledTimes(1), {
      timeout: 3000
    });
    expect(mockTrpcUpdate.mock.calls[0][0].expected_updated_at).toBe(
      "2026-01-01T00:00:00.000Z"
    );

    // Second edit sends rev-2; server returns CONFLICT.
    await userEvent.clear(source);
    await userEvent.paste("<svg><rect width=\"20\"/></svg>");
    await waitFor(() => expect(mockTrpcUpdate).toHaveBeenCalledTimes(2), {
      timeout: 3000
    });
    expect(mockTrpcUpdate.mock.calls[1][0].expected_updated_at).toBe(
      "2026-01-01T00:01:00.000Z"
    );

    // Draft is preserved, conflict banner offers Save as copy / Reload latest, and tab stays dirty.
    expect(source).toHaveValue("<svg><rect width=\"20\"/></svg>");
    expect(await screen.findByRole("button", { name: /save as copy/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /reload latest/i })).toBeInTheDocument();
    expect(useDocumentDraftStore.getState().dirtyTabs["svg:svg-1"]).toBe(true);

    // Save as copy writes a new SVG asset with the preserved local draft.
    await userEvent.click(screen.getByRole("button", { name: /save as copy/i }));
    await waitFor(() => expect(mockCreateAsset).toHaveBeenCalledTimes(1));
    const createdFile = mockCreateAsset.mock.calls[0][0] as File;
    expect(createdFile.name).toBe("logo (Copy).svg");

    // Reload latest replaces the conflicted draft with the newest server markup.
    const latestServerSvg = "<svg><polygon points=\"0,0 4,4 0,4\"/></svg>";
    currentAsset = stub<Asset>({
      ...currentAsset,
      updated_at: "2026-01-01T00:05:00.000Z"
    });
    installGlobal(
      "fetch",
      jest.fn().mockResolvedValue({ ok: true, text: async () => latestServerSvg })
    );
    await userEvent.click(screen.getByRole("button", { name: /reload latest/i }));
    await waitFor(() =>
      expect(screen.getByTestId("monaco")).toHaveValue(latestServerSvg)
    );
    expect(screen.queryByRole("button", { name: /save as copy/i })).toBeNull();
  });
});
