import { render, screen } from "@testing-library/react";
import { webcrypto } from "node:crypto";
import {
  createMemoryHost,
  type MemoryHost
} from "@nodetool-ai/editor-host-memory";
import {
  createModel3DFile,
  serializeModel3D,
  buildModel3dSceneFromGltf
} from "@nodetool-ai/model3d";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import Model3DSurface from "../Model3DSurface";
import { useDocumentDraftStore } from "../../../stores/DocumentDraftStore";
import {
  clearDocumentSyncSubscribers,
  handleDocumentResourceChange
} from "../../../stores/documentSync";
jest.mock("../WorkspaceDocumentBar", () => ({
  __esModule: true,
  default: ({ tab }: { tab: { title: string } }) => (
    <div role="toolbar" aria-label={`${tab.title} document`} />
  )
}));
const tab = {
  id: "model3d:model-1",
  type: "model3d" as const,
  ref: "model-1",
  mode: "edit" as const,
  title: "Doc"
};
const mockQuery = jest.fn();
const mockRefetch = jest.fn();
jest.mock("../../../serverState/useAssetById", () => ({
  useAssetById: () => mockQuery()
}));
jest.mock("../../asset_viewer/LazyModel3DViewer", () => ({
  __esModule: true,
  default: () => <div>Model loaded</div>
}));
jest.mock("../../../stores/AssetStore", () => ({
  useAssetStore: (select: (s: unknown) => unknown) =>
    select({ update: jest.fn(), invalidateQueries: jest.fn() })
}));
it.each(["404", "403", "network"])(
  "renders a settled %s metadata failure and can retry",
  async (failure) => {
    mockQuery.mockReturnValue({
      data: undefined,
      isPending: false,
      isError: true,
      error: new Error(failure),
      refetch: mockRefetch
    });
    const page = render(
      <ThemeProvider theme={mockTheme}>
        <Model3DSurface tab={tab} refId="model-1" mode="view" active />
      </ThemeProvider>
    );
    expect(
      screen.getByText("Could not load this 3D asset")
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(mockRefetch).toHaveBeenCalled();
    mockQuery.mockReturnValue({
      data: { id: "model-1", content_type: "model/gltf-binary", name: "Model" },
      isPending: false
    });
    page.rerender(
      <ThemeProvider theme={mockTheme}>
        <Model3DSurface tab={tab} refId="model-1" mode="view" active />
      </ThemeProvider>
    );
    expect(screen.getByText("Model loaded")).toBeInTheDocument();
  }
);

const mockEditorMount = jest.fn();
const mockEditorUnmount = jest.fn();
const mockEditorActive = jest.fn();
let mockHost: MemoryHost;
jest.mock("../../../editor_host/webEditorHost", () => ({
  useWebEditorHost: () => mockHost
}));
jest.mock("../../../editor_host/model3d/Model3DControls", () => ({
  model3DControls: {}
}));
const createUrl = URL.createObjectURL;
const revokeUrl = URL.revokeObjectURL;
const originalCrypto = window.crypto;
beforeEach(() => {
  const file = createModel3DFile("Model");
  file.format = "glb";
  const id = "model-1";
  mockHost = createMemoryHost({
    documents: [
      {
        id,
        kind: "model3d",
        document: { id, scene: buildModel3dSceneFromGltf(file.json) },
        fileBytes: serializeModel3D(file)
      }
    ]
  });
  let generation = 0;
  URL.createObjectURL = jest.fn(() => `blob:model-${++generation}`);
  URL.revokeObjectURL = jest.fn();
  Object.defineProperty(window, "crypto", {
    configurable: true,
    value: webcrypto
  });
});
afterEach(() => {
  mockHost.dispose();
  URL.createObjectURL = createUrl;
  URL.revokeObjectURL = revokeUrl;
  Object.defineProperty(window, "crypto", {
    configurable: true,
    value: originalCrypto
  });
});

jest.mock("@nodetool-ai/model3d-editor/Model3DEditor", () => {
  const ReactActual = jest.requireActual<typeof import("react")>("react");
  function MockModel3DEditor({
    url,
    active,
    onDirtyChange,
    externallyChanged
  }: {
    url: string;
    active?: boolean;
    onDirtyChange?: (dirty: boolean) => void;
    externallyChanged?: boolean;
  }) {
    mockEditorActive(active);
    ReactActual.useEffect(() => {
      mockEditorMount(url);
      return () => {
        mockEditorUnmount(url);
        onDirtyChange?.(false);
      };
    }, [url, onDirtyChange]);
    return (
      <>
        <button type="button" onClick={() => onDirtyChange?.(true)}>
          {`Editing ${url}`}
        </button>
        {externallyChanged && <span>Changed outside the editor</span>}
      </>
    );
  }
  return {
    __esModule: true,
    default: MockModel3DEditor
  };
});

const signedAsset = (signature: string) => ({
  data: {
    id: "model-1",
    content_type: "model/gltf-binary",
    name: "Model.glb",
    get_url: `https://bucket.example/model-1.glb?sig=${signature}`
  },
  isPending: false
});

const renderSurface = (mode: "edit" | "view") => (
  <ThemeProvider theme={mockTheme}>
    <Model3DSurface tab={tab} refId="model-1" mode={mode} active />
  </ThemeProvider>
);

it("keeps the open editor on its first URL when a refetch signs a new one", async () => {
  mockQuery.mockReturnValue(signedAsset("first"));
  const page = render(renderSurface("edit"));
  expect(await screen.findByText("Editing blob:model-1")).toBeInTheDocument();

  mockQuery.mockReturnValue(signedAsset("second"));
  page.rerender(renderSurface("edit"));
  expect(screen.getByText("Editing blob:model-1")).toBeInTheDocument();

  // Staying mounted across View/Edit switches keeps the pinned editor URL alive.
  page.rerender(renderSurface("view"));
  expect(screen.getByText("Model loaded")).toBeInTheDocument();
  page.rerender(renderSurface("edit"));
  expect(await screen.findByText("Editing blob:model-1")).toBeInTheDocument();
  expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
});

it("ASTRA-WEB-UI-1: preserves mounted Model3DEditor, unsaved edits, and dirty state across View/Edit switches", async () => {
  mockEditorMount.mockClear();
  mockEditorUnmount.mockClear();
  mockEditorActive.mockClear();
  useDocumentDraftStore.setState({
    dirtyTabs: {},
    savingTabs: {},
    codeDrafts: {}
  });
  mockQuery.mockReturnValue(signedAsset("first"));

  const page = render(renderSurface("edit"));
  await userEvent.click(await screen.findByRole("button", { name: /Editing/ }));
  expect(useDocumentDraftStore.getState().dirtyTabs["model3d:model-1"]).toBe(
    true
  );
  expect(mockEditorMount).toHaveBeenCalledTimes(1);

  // Switch to View: editor stays mounted (hidden, inactive) and dirty state stays intact.
  page.rerender(renderSurface("view"));
  expect(screen.getByText("Model loaded")).toBeInTheDocument();
  expect(mockEditorUnmount).not.toHaveBeenCalled();
  expect(useDocumentDraftStore.getState().dirtyTabs["model3d:model-1"]).toBe(
    true
  );
  expect(mockEditorActive).toHaveBeenLastCalledWith(false);

  // Return to Edit: same mounted instance becomes active again without reloading.
  page.rerender(renderSurface("edit"));
  expect(mockEditorMount).toHaveBeenCalledTimes(1);
  expect(mockEditorUnmount).not.toHaveBeenCalled();
  expect(mockEditorActive).toHaveBeenLastCalledWith(true);
  expect(useDocumentDraftStore.getState().dirtyTabs["model3d:model-1"]).toBe(
    true
  );

  // Closing the surface unmounts the editor and clears dirty protection.
  page.unmount();
  expect(mockEditorUnmount).toHaveBeenCalledTimes(1);
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:model-1");
  expect(useDocumentDraftStore.getState().dirtyTabs["model3d:model-1"]).toBe(
    false
  );
});

it("marks the tab dirty while the editor has unsaved edits", async () => {
  mockQuery.mockReturnValue(signedAsset("first"));
  render(renderSurface("edit"));
  await userEvent.click(await screen.findByRole("button", { name: /Editing/ }));
  expect(useDocumentDraftStore.getState().dirtyTabs["model3d:model-1"]).toBe(
    true
  );
});

const versionedAsset = (updatedAt: string) => ({
  data: {
    id: "model-1",
    content_type: "model/gltf-binary",
    name: "Model.glb",
    get_url: "https://host.example/model-1.glb",
    updated_at: updatedAt
  },
  isPending: false
});

it("reloads a clean editor when the file is written from elsewhere", async () => {
  mockQuery.mockReturnValue(versionedAsset("t1"));
  const page = render(renderSurface("edit"));
  expect(await screen.findByText("Editing blob:model-1")).toBeInTheDocument();

  mockQuery.mockReturnValue(versionedAsset("t2"));
  page.rerender(renderSurface("edit"));

  expect(await screen.findByText("Editing blob:model-2")).toBeInTheDocument();
  expect(screen.queryByText("Changed outside the editor")).toBeNull();
});

it("warns instead of reloading when the editor has unsaved edits", async () => {
  mockQuery.mockReturnValue(versionedAsset("t1"));
  const page = render(renderSurface("edit"));
  await userEvent.click(await screen.findByRole("button", { name: /Editing/ }));

  mockQuery.mockReturnValue(versionedAsset("t2"));
  page.rerender(renderSurface("edit"));

  expect(
    await screen.findByText("Changed outside the editor")
  ).toBeInTheDocument();
  expect(screen.getByText("Editing blob:model-1")).toBeInTheDocument();
});

it("refetches immediately when an external asset documentSync notice arrives", async () => {
  mockRefetch.mockClear();
  mockQuery.mockReturnValue({
    ...versionedAsset("t1"),
    refetch: mockRefetch
  });
  const { unmount } = render(renderSurface("edit"));
  expect(await screen.findByText("Editing blob:model-1")).toBeInTheDocument();

  handleDocumentResourceChange("asset", {
    event: "updated",
    id: "model-1",
    updatedAt: "t2"
  });
  expect(mockRefetch).toHaveBeenCalledTimes(1);

  // Own revision echo is ignored.
  handleDocumentResourceChange("asset", {
    event: "updated",
    id: "model-1",
    updatedAt: "t1"
  });
  expect(mockRefetch).toHaveBeenCalledTimes(1);

  unmount();
  clearDocumentSyncSubscribers();
});

it("reloads a clean editor when content_hash changes even with the same updated_at", async () => {
  mockQuery.mockReturnValue({
    data: { ...versionedAsset("t1").data, content_hash: "hash-a" },
    isPending: false,
    refetch: mockRefetch
  });
  const page = render(renderSurface("edit"));
  expect(await screen.findByText("Editing blob:model-1")).toBeInTheDocument();

  mockQuery.mockReturnValue({
    data: { ...versionedAsset("t1").data, content_hash: "hash-b" },
    isPending: false,
    refetch: mockRefetch
  });
  page.rerender(renderSurface("edit"));

  expect(await screen.findByText("Editing blob:model-2")).toBeInTheDocument();
});
