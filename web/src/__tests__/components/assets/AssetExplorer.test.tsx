import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "@mui/material/styles";
import ThemeNodetool from "../../../components/themes/ThemeNodetool";
import AssetExplorer from "../../../components/assets/AssetExplorer";
import type { Asset } from "../../../stores/ApiTypes";

// Mock child components and hooks to isolate AssetExplorer behavior
const assetGridSpy = jest.fn();

jest.mock("../../../components/assets/AssetGrid", () => ({
  __esModule: true,
  default: (props: {
    sortedAssets?: Asset[];
    isFullscreenAssets?: boolean;
    isHorizontal?: boolean;
  }) => {
    assetGridSpy(props);
    return (
      <div data-testid="asset-grid">
        fullscreen:{String(Boolean(props.isFullscreenAssets))}
      </div>
    );
  }
}));

jest.mock("../../../components/assets/StorageAnalytics", () => ({
  __esModule: true,
  default: ({ assets }: { assets: Asset[] }) => (
    <div data-testid="storage-analytics">storage-analytics:{assets.length}</div>
  )
}));

jest.mock("../../../serverState/useAssets", () => ({
  __esModule: true,
  default: () => ({ folderFiles: [{ id: "a1" }, { id: "a2" }] })
}));

jest.mock("../../../contexts/WorkflowManagerContext", () => ({
  useWorkflowManager: (
    sel: (state: { currentWorkflowId: string }) => unknown
  ) => sel({ currentWorkflowId: "wf-1" })
}));

jest.mock("react-router-dom", () => ({
  ...jest.requireActual("react-router-dom"),
  useNavigate: () => jest.fn()
}));

describe("AssetExplorer", () => {
  beforeEach(() => {
    assetGridSpy.mockClear();
  });

  it("renders fullscreen AssetGrid without overriding sortedAssets and passes assets to StorageAnalytics", () => {
    render(
      <MemoryRouter>
        <ThemeProvider theme={ThemeNodetool}>
          <AssetExplorer />
        </ThemeProvider>
      </MemoryRouter>
    );
    const grid = screen.getByTestId("asset-grid");
    expect(grid).toHaveTextContent("fullscreen:true");
    expect(assetGridSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        isFullscreenAssets: true,
        isHorizontal: true
      })
    );
    expect(assetGridSpy.mock.calls[0]?.[0]?.sortedAssets).toBeUndefined();
    expect(screen.getByTestId("storage-analytics")).toHaveTextContent(
      "storage-analytics:2"
    );
  });
});
