/**
 * @jest-environment jsdom
 */
import { act, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../../../__mocks__/themeMock";

import { DirectGenLayerPanel } from "../DirectGenLayerPanel";
import type { Layer } from "@nodetool-ai/sketch-editor/model";

// The prompt box offers `@` entities from the library, which reads TanStack
// Query; these tests mount no QueryClientProvider.
jest.mock("../../../../../serverState/useEntities", () => ({
  useEntities: () => ({ data: [] })
}));

jest.mock("../../../../../components/properties/ImageModelSelect", () =>
  jest.requireActual("../../../../../test-utils/nullComponentMock").nullComponentMock()
);

jest.mock("../../../hooks/useDirectGenJob", () => ({
  useDirectGenJob: () => ({ start: jest.fn(), cancel: jest.fn() }),
  directGenFailure: () => null,
  describeDirectGenFailure: () => ""
}));

jest.mock("../../../../../hooks/useModelsByProvider", () => ({
  __esModule: true,
  useMediaOptions: () => ({ data: undefined })
}));

jest.mock("../../../hooks/useLayerCostEstimate", () => ({
  useLayerCostEstimate: () => null
}));

const layer = {
  id: "edit",
  name: "Image-to-Image",
  type: "raster",
  visible: true,
  opacity: 1,
  locked: false,
  alphaLock: false,
  blendMode: "normal",
  data: null,
  transform: { x: 0, y: 0 },
  contentBounds: { x: 0, y: 0, width: 1024, height: 1024 }
} as unknown as Layer;

describe("DirectGenLayerPanel", () => {
  it("allows an uploaded source image without a source layer", () => {
    render(
      <ThemeProvider theme={mockTheme}>
        <DirectGenLayerPanel
          layer={layer}
          binding={{
            layerId: "edit",
            kind: "image-to-image",
            provider: "openai",
            model: "test-image-model",
            prompt: "Watercolour painting style",
            sourceAssetId: "0123456789abcdef0123456789abcdef",
            sourceLayerId: null,
            status: "draft",
            versions: []
          }}
        />
      </ThemeProvider>
    );
    expect(screen.getByRole("button", { name: "Generate" })).toBeEnabled();
  });

  // Round 6 F4: on a 900-pixel screen the layer's Generate button sat below
  // the inspector's fold, and the participant used the tool bar's Generate,
  // which opens a separate, empty text-to-image form.
  it("brings Generate into view when the prompt is focused", () => {
    const scrollIntoView = jest.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    render(
      <ThemeProvider theme={mockTheme}>
        <DirectGenLayerPanel
          layer={layer}
          binding={{
            layerId: "edit",
            kind: "image-to-image",
            provider: "openai",
            model: "test-image-model",
            prompt: "",
            status: "draft",
            versions: []
          }}
        />
      </ThemeProvider>
    );
    act(() => {
      screen.getByPlaceholderText("Describe the image…").focus();
    });
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    expect(scrollIntoView.mock.contexts[0]).toBe(
      screen.getByTestId("direct-gen-generate")
    );
  });

  // Study 4 E1-24: at 1440 × 900 a new layer from "From image" opened with
  // Generate clipped at the inspector's bottom edge until the prompt took focus.
  it("brings Generate into view when a new layer opens", () => {
    const scrollIntoView = jest.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    render(
      <ThemeProvider theme={mockTheme}>
        <DirectGenLayerPanel
          layer={layer}
          binding={{
            layerId: "edit",
            kind: "image-to-image",
            provider: "",
            model: "",
            prompt: "",
            status: "draft",
            versions: []
          }}
        />
      </ThemeProvider>
    );
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    expect(scrollIntoView.mock.contexts[0]).toBe(
      screen.getByTestId("direct-gen-generate")
    );
  });

  it("leaves the scroll alone when an existing layer is selected", () => {
    const scrollIntoView = jest.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    render(
      <ThemeProvider theme={mockTheme}>
        <DirectGenLayerPanel
          layer={layer}
          binding={{
            layerId: "edit",
            kind: "image-to-image",
            provider: "openai",
            model: "test-image-model",
            prompt: "Watercolour painting style",
            status: "generated",
            currentAssetId: "abc",
            versions: []
          }}
        />
      </ThemeProvider>
    );
    expect(scrollIntoView).not.toHaveBeenCalled();
  });
});
