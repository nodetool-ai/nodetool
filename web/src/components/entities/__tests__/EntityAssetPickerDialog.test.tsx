/**
 * @jest-environment jsdom
 */
import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import mockTheme from "../../../__mocks__/themeMock";
import { useWorkspaceTabsStore } from "../../../stores/WorkspaceTabsStore";

jest.mock("../../node/ImageRefPreview", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);

const mockSearch = jest.fn();
const mockGet = jest.fn();
const mockCopy = jest.fn();

jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    assets: {
      get: { query: (input: unknown, opts?: unknown) => mockGet(input, opts) },
      search: {
        query: (input: unknown, opts?: unknown) => mockSearch(input, opts)
      },
      copyToProject: { mutate: (input: unknown) => mockCopy(input) }
    }
  }
}));

const mockCreateAsset = jest.fn();
jest.mock("../../../stores/AssetStore", () => ({
  useAssetStore: {
    getState: () => ({ createAsset: mockCreateAsset })
  }
}));

import EntityAssetPickerDialog from "../EntityAssetPickerDialog";

const PROJECT_A = "project-a";
const PERSONAL = "personal-1";

const image = (id: string, name: string) => ({
  id,
  name,
  content_type: "image/png",
  thumb_url: null,
  get_url: null
});

const LISTS: Record<string, ReturnType<typeof image>[]> = {
  [PROJECT_A]: [image("own-1", "Own still")],
  [PERSONAL]: [image("lib-1", "Library fox")]
};

function renderPicker(
  onPick: (id: string) => void,
  extraProps: Partial<React.ComponentProps<typeof EntityAssetPickerDialog>> = {}
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  });
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider theme={mockTheme}>
        <EntityAssetPickerDialog
          open
          onClose={() => {}}
          onPick={onPick}
          {...extraProps}
        />
      </ThemeProvider>
    </QueryClientProvider>
  );
}

describe("EntityAssetPickerDialog in a named project", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSearch.mockImplementation(async ({ project_id }: { project_id: string }) => ({
      assets: LISTS[project_id] ?? []
    }));
    mockCopy.mockResolvedValue({
      asset: image("copy-1", "Library fox"),
      copied: true
    });
    useWorkspaceTabsStore.setState({
      activeProjectId: PROJECT_A,
      personalProjectId: PERSONAL
    });
  });

  it("hands over the project's own image as it is", async () => {
    const onPick = jest.fn();
    renderPicker(onPick);

    await userEvent.click(
      await screen.findByRole("button", { name: /Own still/ })
    );

    expect(onPick).toHaveBeenCalledWith("own-1");
    expect(mockCopy).not.toHaveBeenCalled();
  });

  it("copies an image picked from Personal into the project and hands over the copy's id", async () => {
    const onPick = jest.fn();
    renderPicker(onPick);

    await userEvent.click(await screen.findByRole("tab", { name: "Personal" }));
    expect(
      screen.getByText("Picking from Personal copies the file into this project.")
    ).toBeInTheDocument();
    await userEvent.click(
      await screen.findByRole("button", { name: /Library fox/ })
    );

    await waitFor(() => expect(onPick).toHaveBeenCalledWith("copy-1"));
    expect(mockCopy).toHaveBeenCalledWith({
      asset_id: "lib-1",
      project_id: PROJECT_A
    });
    expect(mockSearch).toHaveBeenCalledWith(
      expect.objectContaining({
        project_id: PERSONAL,
        content_type: "image/",
        page_size: 200
      }),
      { signal: expect.any(AbortSignal) }
    );
  });

  it("reports a failed copy and hands over nothing", async () => {
    mockCopy.mockRejectedValue(new Error("Project folder not found"));
    const onPick = jest.fn();
    renderPicker(onPick);

    await userEvent.click(await screen.findByRole("tab", { name: "Personal" }));
    await userEvent.click(
      await screen.findByRole("button", { name: /Library fox/ })
    );

    expect(
      await screen.findByText("Could not copy the asset into this project.")
    ).toBeInTheDocument();
    expect(onPick).not.toHaveBeenCalled();
  });

  it("shows one list without tabs in Personal itself", async () => {
    useWorkspaceTabsStore.setState({ activeProjectId: PERSONAL });
    renderPicker(jest.fn());

    expect(
      await screen.findByRole("button", { name: /Library fox/ })
    ).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Personal" })).not.toBeInTheDocument();
  });
});

// UX research study 23: with nothing in the library, the picker was a dead
// end for a person holding a photo of their cat.
describe("EntityAssetPickerDialog upload", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSearch.mockResolvedValue({ assets: [] });
    useWorkspaceTabsStore.setState({
      activeProjectId: PERSONAL,
      personalProjectId: PERSONAL
    });
  });

  it("uploads a picture into the project and picks it", async () => {
    mockCreateAsset.mockResolvedValue(image("up-1", "miso.jpg"));
    const onPick = jest.fn();
    const { container } = renderPicker(onPick);

    expect(
      await screen.findByText("Upload a picture of it from your computer, or generate one first.")
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Upload a picture/ })).toBeInTheDocument();
    const input = container.ownerDocument.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const file = new File(["cat"], "miso.jpg", { type: "image/jpeg" });
    await userEvent.upload(input, file);

    await waitFor(() => expect(onPick).toHaveBeenCalledWith("up-1"));
    expect(mockCreateAsset).toHaveBeenCalledWith(
      file,
      undefined,
      undefined,
      undefined,
      "file",
      PERSONAL
    );
  });

  it("reports a failed upload and picks nothing", async () => {
    mockCreateAsset.mockRejectedValue(new Error("disk full"));
    const onPick = jest.fn();
    const { container } = renderPicker(onPick);
    await screen.findByRole("button", { name: /Upload a picture/ });
    const input = container.ownerDocument.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    await userEvent.upload(input, new File(["cat"], "miso.jpg", { type: "image/jpeg" }));

    expect(
      await screen.findByText("The picture was not uploaded. Try again.")
    ).toBeInTheDocument();
    expect(onPick).not.toHaveBeenCalled();
  });
});

describe("EntityAssetPickerDialog pagination and explicit ids", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useWorkspaceTabsStore.setState({
      activeProjectId: PROJECT_A,
      personalProjectId: PERSONAL
    });
  });

  it("filters images on the server, skips excluded pages, and loads more via cursor", async () => {
    const page1 = Array.from({ length: 40 }, (_, idx) =>
      image(`img-${idx}`, `Still ${idx}`)
    );
    mockSearch
      .mockResolvedValueOnce({
        assets: [image("excluded-1", "Already tagged")],
        next_cursor: "cursor-1"
      })
      .mockResolvedValueOnce({
        assets: page1,
        next_cursor: "cursor-2"
      })
      .mockResolvedValueOnce({
        assets: [image("older-1", "Older still")],
        next_cursor: null
      });

    renderPicker(jest.fn(), { excludedAssetIds: ["excluded-1"] });

    expect(
      await screen.findByRole("button", { name: /Still 0/ })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Already tagged/ })
    ).not.toBeInTheDocument();
    expect(mockSearch).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        content_type: "image/",
        page_size: 200,
        project_id: PROJECT_A
      }),
      { signal: expect.any(AbortSignal) }
    );
    expect(mockSearch).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        content_type: "image/",
        page_size: 200,
        project_id: PROJECT_A,
        cursor: "cursor-1"
      }),
      { signal: expect.any(AbortSignal) }
    );

    await userEvent.click(screen.getByTestId("entity-asset-picker-load-more"));

    expect(
      await screen.findByRole("button", { name: /Older still/ })
    ).toBeInTheDocument();
    expect(mockSearch).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        content_type: "image/",
        cursor: "cursor-2"
      }),
      { signal: expect.any(AbortSignal) }
    );
  });

  it("fetches explicitly allowed assetIds directly via assets.get", async () => {
    mockGet.mockResolvedValueOnce(image("explicit-1", "Explicit hero"));

    const onPick = jest.fn();
    renderPicker(onPick, { assetIds: ["explicit-1"] });

    await userEvent.click(
      await screen.findByRole("button", { name: /Explicit hero/ })
    );

    expect(onPick).toHaveBeenCalledWith("explicit-1");
    expect(mockGet).toHaveBeenCalledWith(
      { id: "explicit-1" },
      { signal: expect.any(AbortSignal) }
    );
    expect(mockSearch).not.toHaveBeenCalled();
  });
});
