jest.mock("../../../../contexts/WorkflowManagerContext", () => ({
  useWorkflowManager: (selector: (state: { create: jest.Mock }) => unknown) =>
    selector({ create: jest.fn() })
}));
/**
 * @jest-environment jsdom
 *
 * PRD § 10.7, criteria 1 and 2 — where the flow opens.
 *
 * A document resumes at the step its stage names, and a document with no
 * `setup` at all opens as the plain editor: the stage is persisted, never
 * inferred from what is on the canvas (D3).
 */
import React from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

jest.mock("../../../../hooks/useResolvedMediaUri");

jest.mock("../../../../lib/websocket/rpcRequest", () => ({
  rpcRequest: jest.fn(async () => ({ data: {} }))
}));

jest.mock("../../../../serverState/useStylePresets", () => ({
  ...jest.requireActual("../../../../serverState/useStylePresets"),
  useStylePresets: () => ({ data: [] })
}));
jest.mock("../../../../serverState/useEntities", () => ({
  useEntities: () => ({ data: [] }),
  useSaveEntity: () => ({ mutateAsync: jest.fn() })
}));
// The look step reads the whole query result, not just the models, so the
// mock answers with every field the four availability states are read from.
const mockImageModels: Array<{
  type: string;
  id: string;
  name: string;
  provider: string;
}> = [];
const mockProviders: string[] = [];
const mockRefetchModels = jest.fn(async () => {});
jest.mock("../../../../hooks/useModelsByProvider", () => ({
  useLanguageModelsByProvider: () => ({ models: [] }),
  useProviderModelLookup: (
    kind: string,
    provider?: string | null,
    id?: string | null
  ) =>
    kind === "image"
      ? mockImageModels.find((m) => m.provider === provider && m.id === id)
      : undefined,
  useImageModelsByProvider: () => ({
    models: mockImageModels,
    providers: mockProviders,
    isLoading: false,
    isFetching: false,
    error: null,
    refetch: mockRefetchModels
  })
}));

jest.mock("../../../model_menu/LanguageModelMenuDialog", () => ({
  __esModule: true,
  default: ({
    open,
    onModelChange
  }: {
    open: boolean;
    onModelChange: (model: {
      id: string;
      provider: string;
      name: string;
    }) => void;
  }) =>
    open ? (
      <button
        onClick={() =>
          onModelChange({
            id: "brief-model",
            provider: "openai",
            name: "Brief model"
          })
        }
      >
        Choose brief model
      </button>
    ) : null
}));

jest.mock("../../../model_menu/ImageModelMenuDialog", () => ({
  __esModule: true,
  default: ({
    open,
    onModelChange,
    task
  }: {
    open: boolean;
    onModelChange: (model: {
      id: string;
      provider: string;
      name: string;
    }) => void;
    task: string;
  }) =>
    open ? (
      <button
        onClick={() =>
          onModelChange({
            id: "model-1",
            provider: "prov",
            name: "Model One"
          })
        }
      >
        Choose {task} model
      </button>
    ) : null
}));

const createAsset = jest.fn(async (file: File) => ({
  id: "asset-upload",
  get_url: "https://example.test/asset-upload.png",
  name: file.name
}));
jest.mock("../../../../stores/AssetStore", () => ({
  useAssetStore: { getState: () => ({ createAsset }) }
}));

import * as imageSetupFlow from "../useImageSetupFlow";
import * as generateVariationsModule from "../../../../editor_host/sketch/hooks/useGenerateVariations";
import { useOnboardingStore } from "../../../../stores/OnboardingStore";
import { useSketchSessionStore } from "../../../../editor_host/sketch/stores/SketchSessionStore";
import mockTheme from "../../../../__mocks__/themeMock";
import { ImageSetupOverlay } from "../ImageSetupOverlay";
import { useSketchStore } from "../../../../editor_host/sketch/stores/SketchInstance";
import { createDefaultDocument } from "@nodetool-ai/sketch-editor/model";
import type { SketchSetup } from "@nodetool-ai/protocol/api-schemas/sketch.js";
import useGlobalChatStore from "../../../../stores/GlobalChatStore";
import { rpcRequest } from "../../../../lib/websocket/rpcRequest";

const renderOverlay = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <ImageSetupOverlay />
    </ThemeProvider>
  );

/** A document as the server hands it back, with the stage the flow resumes at. */
const seed = (setup?: SketchSetup): void => {
  const document = createDefaultDocument(1024, 1024);
  if (setup) {
    document.setup = setup;
  }
  act(() => {
    useSketchStore.getState().setDocument(document);
  });
};

const setModels = (
  models: Array<{ type: string; id: string; name: string; provider: string }>
): void => {
  mockImageModels.splice(0, mockImageModels.length, ...models);
  mockProviders.splice(
    0,
    mockProviders.length,
    ...new Set(models.map((model) => model.provider))
  );
};

beforeEach(() => {
  createAsset.mockClear();
  mockRefetchModels.mockClear();
  setModels([]);
  seed();
});

describe("resume by stage (criterion 2)", () => {
  it.each(["useCase", "review"] as const)(
    "offers a language model picker at %s and uses the choice for refinement",
    async (stage) => {
      useGlobalChatStore.setState({ selectedModel: undefined });
      seed({ stage, brief: "a dripper", use_case: "product" });
      renderOverlay();
      await userEvent.click(
        screen.getByRole("button", { name: /Brief model/ })
      );
      await userEvent.click(
        screen.getByRole("button", { name: "Choose brief model" })
      );
      expect(useGlobalChatStore.getState().selectedModel?.id).toBe(
        "brief-model"
      );
      jest.mocked(rpcRequest).mockClear();
      await userEvent.click(
        screen.getByRole("button", {
          name: stage === "review" ? "Re-refine" : "Refine the brief"
        })
      );
      await waitFor(() =>
        expect(rpcRequest).toHaveBeenCalledWith(
          "generate_text",
          expect.objectContaining({ model: "brief-model", provider: "openai" }),
          undefined,
          expect.any(AbortSignal)
        )
      );
    }
  );
  it("opens as the editor when the document has no setup", () => {
    const { container } = renderOverlay();
    expect(container).toBeEmptyDOMElement();
  });

  it("opens as the editor at stage done", () => {
    seed({ stage: "done", brief: "a dripper" });
    const { container } = renderOverlay();
    expect(container).toBeEmptyDOMElement();
  });

  it("resumes at the idea step", () => {
    seed({ stage: "idea", brief: "a dripper" });
    renderOverlay();
    expect(
      screen.getByRole("heading", { name: "What image do you want?" })
    ).toBeInTheDocument();
  });

  it("resumes at the use-case step", () => {
    seed({ stage: "useCase", brief: "a dripper" });
    renderOverlay();
    expect(
      screen.getByRole("heading", { name: "What is it for?" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Refine the brief" })
    ).toBeInTheDocument();
  });

  it("resumes at the review step with the refined fields", () => {
    seed({
      stage: "review",
      brief: "a dripper",
      use_case: "product",
      variations: 4,
      refined: {
        subject: "a ceramic pour-over dripper",
        composition: "centred on seamless white",
        lighting: "soft window light",
        style_words: "85mm",
        negative: "hands"
      }
    });
    renderOverlay();
    expect(screen.getByLabelText("Subject")).toHaveValue(
      "a ceramic pour-over dripper"
    );
    expect(
      screen.getByRole("button", { name: "Re-refine" })
    ).toBeInTheDocument();
  });

  it("resumes at the look step", () => {
    seed({ stage: "look", brief: "a dripper", use_case: "product" });
    renderOverlay();
    expect(
      screen.getByRole("heading", { name: "Choose the look" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Generate your image" })
    ).toBeInTheDocument();
  });
});

// The use case is one choice out of seven, so the cards are radios in a named
// radio group, not buttons — `OptionCardGrid` reads that off `selectedId`.
describe("use-case cards", () => {
  it("writes the use case, its variation count and its size", async () => {
    seed({ stage: "useCase", brief: "a dripper" });
    renderOverlay();
    await userEvent.click(screen.getByRole("radio", { name: /Key art/ }));
    expect(useSketchStore.getState().document.setup).toMatchObject({
      use_case: "key-art",
      variations: 2
    });
    expect(useSketchStore.getState().document.canvas).toMatchObject({
      width: 1024,
      height: 1536
    });
    // The pick is visible as a pick, not only as a document write.
    expect(screen.getByRole("radio", { name: /Key art/ })).toHaveAttribute(
      "aria-checked",
      "true"
    );
  });

  it("offers all seven in one radio group", () => {
    seed({ stage: "useCase", brief: "a dripper" });
    renderOverlay();
    const group = screen.getByRole("radiogroup", { name: "Use case" });
    expect(group).toBeInTheDocument();
    for (const title of [
      "Product shot",
      "Portrait",
      "Key art",
      "Social post",
      "Logo",
      "Concept art",
      "Texture"
    ]) {
      expect(
        screen.getByRole("radio", { name: new RegExp(title) })
      ).toBeInTheDocument();
    }
  });
});

describe("review step", () => {
  const reviewing: SketchSetup = {
    stage: "review",
    brief: "a dripper",
    use_case: "product",
    variations: 4,
    refined: {
      subject: "a ceramic pour-over dripper",
      composition: "centred",
      lighting: "soft",
      style_words: "85mm",
      negative: "hands"
    }
  };

  it("writes an edited field straight back onto the document", async () => {
    seed(reviewing);
    renderOverlay();
    const lighting = screen.getByLabelText("Lighting");
    await userEvent.clear(lighting);
    await userEvent.type(lighting, "hard");
    expect(useSketchStore.getState().document.setup?.refined?.lighting).toBe(
      "hard"
    );
  });

  // The count is one choice of three, so the row is a radio group and the
  // chosen count is checked — not three independent toggles (F26).
  it("offers 1, 2 and 4 variations as one radio group and records the pick", async () => {
    seed(reviewing);
    renderOverlay();
    const group = screen.getByRole("radiogroup", { name: "Variations" });
    expect(within(group).getAllByRole("radio")).toHaveLength(3);
    expect(within(group).getByRole("radio", { name: "4" })).toHaveAttribute(
      "aria-checked",
      "true"
    );

    await userEvent.click(within(group).getByRole("radio", { name: "2" }));
    expect(useSketchStore.getState().document.setup?.variations).toBe(2);
    expect(within(group).getByRole("radio", { name: "2" })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    expect(within(group).getByRole("radio", { name: "4" })).toHaveAttribute(
      "aria-checked",
      "false"
    );
  });

  // The summary under a finished brief describes a second pass. The first-pass
  // copy ("You read and fix the brief next") is wrong once the brief exists,
  // and it pushed the count below the footer (A1/S023).
  it("shows re-refine copy, not the first-pass copy, under the finished brief", () => {
    useGlobalChatStore.setState({
      selectedModel: { id: "m", provider: "openai", name: "M", type: "language_model" } as never
    });
    seed(reviewing);
    renderOverlay();
    expect(screen.queryByText(/five-field brief/)).not.toBeInTheDocument();
    expect(screen.queryByText(/You read and fix the brief next/)).not.toBeInTheDocument();
    const region = screen.getByRole("region", { name: "Before you generate" });
    expect(region).toHaveTextContent("Re-refine writes a new brief from your edits");
    useGlobalChatStore.setState({ selectedModel: undefined });
  });

  it("puts the variation count above the cost summary so it stays above the footer", () => {
    useGlobalChatStore.setState({
      selectedModel: { id: "m", provider: "openai", name: "M", type: "language_model" } as never
    });
    seed(reviewing);
    renderOverlay();
    const group = screen.getByRole("radiogroup", { name: "Variations" });
    const region = screen.getByRole("region", { name: "Before you generate" });
    expect(
      group.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    useGlobalChatStore.setState({ selectedModel: undefined });
  });
});

describe("step 1 alternatives (criterion 1)", () => {
  it("a blank canvas finishes the flow at stage done", async () => {
    seed({ stage: "idea", brief: "" });
    renderOverlay();
    await userEvent.click(
      screen.getByRole("button", { name: /Start with a blank canvas/ })
    );
    expect(useSketchStore.getState().document.setup?.stage).toBe("done");
  });

  // The editor's window shortcuts would act on the hidden document (nudge,
  // clear layer, undo), so the host pauses them while the flow covers it.
  it("reports when it covers the editor and when it hands back", async () => {
    seed({ stage: "idea", brief: "" });
    const onCoveringChange = jest.fn();
    render(
      <ThemeProvider theme={mockTheme}>
        <ImageSetupOverlay onCoveringChange={onCoveringChange} />
      </ThemeProvider>
    );
    expect(onCoveringChange).toHaveBeenLastCalledWith(true);

    await userEvent.click(
      screen.getByRole("button", { name: /Start with a blank canvas/ })
    );
    expect(onCoveringChange).toHaveBeenLastCalledWith(false);
  });

  it("an upload lands as the first layer and opens the editor", async () => {
    seed({ stage: "idea", brief: "" });
    renderOverlay();
    const file = new File(["bytes"], "reference.png", { type: "image/png" });
    const input = screen.getByLabelText("Upload an image to edit");

    // jsdom decodes no pixels, so the natural size is measured off a stubbed
    // load — the flow only needs the number, not the bitmap.
    const original = Object.getOwnPropertyDescriptor(
      globalThis.Image.prototype,
      "src"
    );
    Object.defineProperty(globalThis.Image.prototype, "src", {
      configurable: true,
      set(this: HTMLImageElement) {
        Object.defineProperty(this, "naturalWidth", { value: 800 });
        Object.defineProperty(this, "naturalHeight", { value: 600 });
        setTimeout(() => this.onload?.(new Event("load")));
      }
    });
    globalThis.URL.createObjectURL = jest.fn(() => "blob:reference");
    globalThis.URL.revokeObjectURL = jest.fn();

    await userEvent.upload(input, file);

    await waitFor(() => {
      expect(createAsset).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(useSketchStore.getState().document.setup?.stage).toBe("done");
    });
    const first = useSketchStore.getState().document.layers[0];
    expect(first.imageReference?.uri).toBe("asset://asset-upload");
    expect(useSketchStore.getState().document.canvas).toMatchObject({
      width: 800,
      height: 600
    });

    if (original) {
      Object.defineProperty(globalThis.Image.prototype, "src", original);
    }
  });
});

/**
 * F14 — the model list is a query with four answers, and the step says which
 * one it got instead of showing an empty grid under a dead button.
 * F28 — "No style" is a choice, so it is a tile that can look chosen.
 */
describe("look step", () => {
  const atLook = (): void => {
    seed({ stage: "look", brief: "a dripper", use_case: "product" });
  };

  it("explains an unconnected provider instead of showing an empty grid", () => {
    atLook();
    renderOverlay();
    expect(
      screen.getByText(/No image provider is connected/)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Generate your image" })
    ).toBeDisabled();
  });

  it("offers No style as a selectable option and records it", async () => {
    atLook();
    setModels([
      {
        type: "image_model",
        id: "model-1",
        name: "Model One",
        provider: "prov"
      }
    ]);
    renderOverlay();

    const noStyle = screen.getByRole("radio", { name: /No style/ });
    await userEvent.click(noStyle);
    expect(useSketchStore.getState().document.setup).toMatchObject({
      style_entity_id: "no-style"
    });
    expect(screen.getByRole("radio", { name: /No style/ })).toHaveAttribute(
      "aria-checked",
      "true"
    );
  });

  it("persists the model choice on the document", async () => {
    atLook();
    setModels([
      {
        type: "image_model",
        id: "model-1",
        name: "Model One",
        provider: "prov"
      }
    ]);
    renderOverlay();

    expect(
      screen.queryByRole("radiogroup", { name: "Image model" })
    ).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Select image model" })
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Choose text_to_image model" })
    );
    expect(
      screen.getByRole("button", { name: "Model One" })
    ).toBeInTheDocument();
    expect(useSketchStore.getState().document.setup).toMatchObject({
      image_provider: "prov",
      image_model: "model-1"
    });
    expect(
      screen.getByRole("button", { name: "Generate your image" })
    ).toBeEnabled();
  });
});

/**
 * F4 — the composer's reference images and entities travel on the document,
 * and step 1 shows them, so the creator does not attach the same picture
 * twice.
 */
describe("context carried from the composer", () => {
  it("shows the attached references on the idea step", () => {
    seed({
      stage: "idea",
      brief: "a dripper",
      references: [
        {
          uri: "data:image/png;base64,AAA",
          name: "counter.png",
          type: "image/png"
        }
      ],
      entity_ids: ["entity-1"]
    });
    renderOverlay();

    expect(
      screen.getByRole("heading", { name: "Came with your prompt" })
    ).toBeInTheDocument();
    expect(screen.getByAltText("counter.png")).toBeInTheDocument();
  });

  it("says nothing when the composer carried nothing", () => {
    seed({ stage: "idea", brief: "a dripper" });
    renderOverlay();
    expect(
      screen.queryByRole("heading", { name: "Came with your prompt" })
    ).not.toBeInTheDocument();
  });
});

describe("guided completion", () => {
  it("completes only when a rendered variation is picked", async () => {
    useOnboardingStore.setState({ completedSteps: [] });
    seed({ stage: "look", brief: "a dripper", use_case: "product" });
    const original = imageSetupFlow.useImageSetupFlow;
    let generated: ((layerIds: readonly string[]) => void) | undefined;
    const spy = jest
      .spyOn(imageSetupFlow, "useImageSetupFlow")
      .mockImplementation((options) => {
        generated = options.onGenerated;
        return original(options);
      });
    try {
      renderOverlay();
      expect(useOnboardingStore.getState().completedSteps).not.toContain(
        "start-guided-flow"
      );
      const layerId = useSketchStore.getState().addLayer("Variation 1");
      act(() => {
        useSketchSessionStore.setState({
          bindings: {
            [layerId]: {
              layerId,
              kind: "text-to-image",
              prompt: "a dripper",
              provider: "prov",
              model: "model-1",
              width: 1024,
              height: 1024,
              seed: 1,
              status: "generated",
              currentAssetId: "rendered-image",
              versions: []
            }
          }
        });
        generated?.([layerId]);
      });
      expect(useOnboardingStore.getState().completedSteps).not.toContain(
        "start-guided-flow"
      );
      await userEvent.click(
        screen.getByRole("button", { name: "Sketch editor" })
      );
      expect(useOnboardingStore.getState().completedSteps).toContain(
        "start-guided-flow"
      );
    } finally {
      spy.mockRestore();
    }
  });
});

/** jsdom decodes no pixels, so a load is stubbed with a natural size. */
const stubImageLoad = (): (() => void) => {
  const original = Object.getOwnPropertyDescriptor(
    globalThis.Image.prototype,
    "src"
  );
  Object.defineProperty(globalThis.Image.prototype, "src", {
    configurable: true,
    set(this: HTMLImageElement) {
      Object.defineProperty(this, "naturalWidth", { value: 800 });
      Object.defineProperty(this, "naturalHeight", { value: 600 });
      setTimeout(() => this.onload?.(new Event("load")));
    }
  });
  globalThis.URL.createObjectURL = jest.fn(() => "blob:reference");
  globalThis.URL.revokeObjectURL = jest.fn();
  return () => {
    if (original) {
      Object.defineProperty(globalThis.Image.prototype, "src", original);
    }
  };
};

// F17: an upload ends the flow when it lands, so the step waits for it and
// a canceled upload places nothing.
describe("upload in flight", () => {
  it("holds Continue while uploading and places nothing once canceled", async () => {
    seed({ stage: "idea", brief: "a dripper" });
    let finishUpload: () => void = () => {};
    createAsset.mockImplementationOnce(
      (file: File) =>
        new Promise((resolve) => {
          finishUpload = () =>
            resolve({
              id: "asset-upload",
              get_url: "https://example.test/asset-upload.png",
              name: file.name
            });
        })
    );
    const restore = stubImageLoad();
    try {
      renderOverlay();
      await userEvent.upload(
        screen.getByLabelText("Upload an image to edit"),
        new File(["bytes"], "reference.png", { type: "image/png" })
      );
      await waitFor(() => expect(createAsset).toHaveBeenCalled());
      expect(
        screen.getByRole("button", { name: "Refine step by step" })
      ).toBeDisabled();

      await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await act(async () => {
        finishUpload();
        await Promise.resolve();
      });
      expect(useSketchStore.getState().document.setup?.stage).toBe("idea");
      expect(
        useSketchStore.getState().document.layers[0].imageReference
      ).toBeUndefined();
    } finally {
      restore();
    }
  });
});

// F13: a batch picked after `Back to generation settings` hides the batch
// before it, which the new sheet no longer lists.
describe("picking from a second batch", () => {
  it("hides every variation from the session but the pick", async () => {
    seed({ stage: "look", brief: "a dripper", use_case: "product" });
    const original = imageSetupFlow.useImageSetupFlow;
    let generated: ((layerIds: readonly string[]) => void) | undefined;
    const spy = jest
      .spyOn(imageSetupFlow, "useImageSetupFlow")
      .mockImplementation((options) => {
        generated = options.onGenerated;
        return original(options);
      });
    const landed = (layerId: string, assetId: string) => ({
      layerId,
      kind: "text-to-image" as const,
      prompt: "a dripper",
      provider: "prov",
      model: "model-1",
      width: 1024,
      height: 1024,
      seed: 1,
      status: "generated" as const,
      currentAssetId: assetId,
      versions: []
    });
    try {
      renderOverlay();
      const first = useSketchStore.getState().addLayer("Variation 1");
      act(() => {
        useSketchSessionStore.setState({
          bindings: { [first]: landed(first, "first-image") }
        });
        useSketchStore.getState().setSetup({ stage: "done" });
        generated?.([first]);
      });
      await userEvent.click(
        screen.getByRole("button", { name: "Back to generation settings" })
      );
      const second = useSketchStore.getState().addLayer("Variation 2");
      act(() => {
        useSketchSessionStore.setState({
          bindings: {
            [first]: landed(first, "first-image"),
            [second]: landed(second, "second-image")
          }
        });
        useSketchStore.getState().setSetup({ stage: "done" });
        generated?.([second]);
      });
      await userEvent.click(
        screen.getByRole("button", { name: "Sketch editor" })
      );
      const layers = useSketchStore.getState().document.layers;
      expect(layers.find((layer) => layer.id === first)?.visible).toBe(false);
      expect(layers.find((layer) => layer.id === second)?.visible).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});

// The overlay pulls focus in from the editor underneath, but a step field that
// already took focus on mount (the brief) keeps it.
describe("focus on entry", () => {
  it("leaves focus on the brief field", () => {
    seed({ stage: "idea", brief: "a dripper" });
    renderOverlay();
    expect(screen.getByRole("textbox", { name: "Your image" })).toHaveFocus();
  });
});

// F4: a "Make more" batch that lands after the creator left the sheet must
// not bring the sheet back over the look step.
describe("make more after leaving the sheet", () => {
  it("keeps the look step when the late batch lands", async () => {
    seed({ stage: "look", brief: "a dripper", use_case: "product" });
    const original = imageSetupFlow.useImageSetupFlow;
    let generated: ((layerIds: readonly string[]) => void) | undefined;
    let landMore: (layerIds: string[]) => void = () => {};
    const generateMore = jest.fn(
      () =>
        new Promise<string[]>((resolve) => {
          landMore = resolve;
        })
    );
    const spy = jest
      .spyOn(imageSetupFlow, "useImageSetupFlow")
      .mockImplementation((options) => {
        generated = options.onGenerated;
        const flow = original(options);
        return { ...flow, look: { ...flow.look, generate: generateMore } };
      });
    try {
      renderOverlay();
      const first = useSketchStore.getState().addLayer("Variation 1");
      act(() => {
        useSketchStore.getState().setSetup({ stage: "done" });
        generated?.([first]);
      });
      await userEvent.click(
        screen.getByRole("button", { name: "Make more variations" })
      );
      expect(generateMore).toHaveBeenCalledTimes(1);
      await userEvent.click(
        screen.getByRole("button", { name: "Back to generation settings" })
      );
      const second = useSketchStore.getState().addLayer("Variation 2");
      await act(async () => {
        landMore([second]);
        await Promise.resolve();
      });
      expect(
        screen.getByRole("heading", { name: "Choose the look" })
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Make more variations" })
      ).not.toBeInTheDocument();
    } finally {
      spy.mockRestore();
    }
  });
});

// "Make more" adds its layers before their start requests return. A pick made
// in that window must hide them, or they cover the pick in the editor.
describe("picking while more variations start", () => {
  it("hides the new batch's layers too", async () => {
    seed({ stage: "look", brief: "a dripper", use_case: "product" });
    const original = imageSetupFlow.useImageSetupFlow;
    let generated: ((layerIds: readonly string[]) => void) | undefined;
    let more = "";
    const generateMore = jest.fn(
      (onCreated?: (layerIds: readonly string[]) => void) => {
        more = useSketchStore.getState().addLayer("Variation 2");
        onCreated?.([more]);
        // The start requests are still out.
        return new Promise<string[]>(() => {});
      }
    );
    const spy = jest
      .spyOn(imageSetupFlow, "useImageSetupFlow")
      .mockImplementation((options) => {
        generated = options.onGenerated;
        const flow = original(options);
        return { ...flow, look: { ...flow.look, generate: generateMore } };
      });
    try {
      renderOverlay();
      const first = useSketchStore.getState().addLayer("Variation 1");
      act(() => {
        useSketchSessionStore.setState({
          bindings: {
            [first]: {
              layerId: first,
              kind: "text-to-image",
              prompt: "a dripper",
              provider: "prov",
              model: "model-1",
              width: 1024,
              height: 1024,
              seed: 1,
              status: "generated",
              currentAssetId: "first-image",
              versions: []
            }
          }
        });
        useSketchStore.getState().setSetup({ stage: "done" });
        generated?.([first]);
      });
      await userEvent.click(
        screen.getByRole("button", { name: "Make more variations" })
      );
      // The new tile shows at once, still rendering, and offers no Pick yet.
      expect(
        screen.getByRole("group", { name: "Variation 2 preview" })
      ).toBeInTheDocument();
      const pickButtons = screen.getAllByRole("button", {
        name: "Sketch editor"
      });
      expect(pickButtons).toHaveLength(1);
      await userEvent.click(pickButtons[0]);
      const layers = useSketchStore.getState().document.layers;
      expect(layers.find((layer) => layer.id === first)?.visible).toBe(true);
      expect(layers.find((layer) => layer.id === more)?.visible).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

// A refinement that failed on the use-case step reported on the shell's
// button. Returning to the brief already written must not show it again.
describe("a use-case refinement failure", () => {
  it("does not follow the creator to the review", async () => {
    useGlobalChatStore.setState({ selectedModel: undefined });
    seed({
      stage: "useCase",
      brief: "a dripper",
      use_case: "product",
      refined_from: "a dripper␟product",
      refined: {
        subject: "a ceramic pour-over dripper",
        composition: "centred",
        lighting: "soft",
        style_words: "85mm",
        negative: "hands"
      }
    });
    jest
      .mocked(rpcRequest)
      .mockRejectedValueOnce(new Error("The provider is down."));
    renderOverlay();
    await userEvent.click(screen.getByRole("radio", { name: /Key art/ }));
    await userEvent.click(
      screen.getByRole("button", { name: "Refine the brief" })
    );
    expect(await screen.findByText("The provider is down.")).toBeInTheDocument();
    // Back on the use case the brief was written from, the button continues
    // to that brief (it still reads "Try again" after the failure).
    await userEvent.click(screen.getByRole("radio", { name: /Product shot/ }));
    jest.mocked(rpcRequest).mockClear();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(rpcRequest).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Subject")).toHaveValue(
      "a ceramic pour-over dripper"
    );
    expect(screen.queryByText("The provider is down.")).not.toBeInTheDocument();
  });
});

// A failed Re-refine shows under its button on the review. Once the creator
// moved on with the brief they had, coming back must not show it again.
describe("a failed Re-refine", () => {
  it("is gone when the creator comes back to the review", async () => {
    useGlobalChatStore.setState({ selectedModel: undefined });
    seed({
      stage: "review",
      brief: "a dripper",
      use_case: "product",
      refined: {
        subject: "a ceramic pour-over dripper",
        composition: "centred",
        lighting: "soft",
        style_words: "85mm",
        negative: "hands"
      }
    });
    jest
      .mocked(rpcRequest)
      .mockRejectedValueOnce(new Error("The provider is down."));
    renderOverlay();
    await userEvent.click(screen.getByRole("button", { name: "Re-refine" }));
    expect(await screen.findByText("The provider is down.")).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: "Continue to look" })
    );
    expect(useSketchStore.getState().document.setup?.stage).toBe("look");
    await userEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(screen.getByLabelText("Subject")).toHaveValue(
      "a ceramic pour-over dripper"
    );
    expect(screen.queryByText("The provider is down.")).not.toBeInTheDocument();
  });
});

// Swapping the flow for the sheet (and back) removes the control that was
// pressed. Focus goes to the new view's heading, not to the page.
describe("focus across the sheet", () => {
  it("lands on each view's heading", async () => {
    seed({ stage: "look", brief: "a dripper", use_case: "product" });
    const original = imageSetupFlow.useImageSetupFlow;
    let generated: ((layerIds: readonly string[]) => void) | undefined;
    const spy = jest
      .spyOn(imageSetupFlow, "useImageSetupFlow")
      .mockImplementation((options) => {
        generated = options.onGenerated;
        return original(options);
      });
    try {
      renderOverlay();
      const first = useSketchStore.getState().addLayer("Variation 1");
      act(() => {
        useSketchStore.getState().setSetup({ stage: "done" });
        generated?.([first]);
      });
      expect(
        screen.getByRole("heading", { name: "Pick your image" })
      ).toHaveFocus();
      await userEvent.click(
        screen.getByRole("button", { name: "Back to generation settings" })
      );
      expect(
        screen.getByRole("heading", { name: "Choose the look" })
      ).toHaveFocus();
    } finally {
      spy.mockRestore();
    }
  });
});

// The quick path: the idea step renders the sentence with the look's defaults,
// and the full path is one click away.
describe("quick path from the idea step", () => {
  const MODEL = {
    type: "image_model",
    id: "model-1",
    name: "Model One",
    provider: "prov"
  };

  const spyGenerate = () => {
    const generateVariations = jest.fn(
      async (
        _request: generateVariationsModule.VariationRequest,
        _options?: generateVariationsModule.GenerateVariationsOptions
      ): Promise<generateVariationsModule.GeneratedVariation[]> => []
    );
    const spy = jest
      .spyOn(generateVariationsModule, "useGenerateVariations")
      .mockReturnValue({ generateVariations });
    return { generateVariations, spy };
  };

  it("generates the typed brief with the footer's model", async () => {
    setModels([MODEL]);
    seed({
      stage: "idea",
      brief: "a dripper",
      image_provider: "prov",
      image_model: "model-1",
      // Written from another sentence, so it must not render.
      refined: {
        subject: "a teapot",
        composition: "",
        lighting: "",
        style_words: "",
        negative: ""
      },
      refined_from: "stale"
    });
    const { generateVariations, spy } = spyGenerate();
    jest.mocked(rpcRequest).mockClear();
    try {
      renderOverlay();
      expect(
        screen.getByRole("button", { name: "Model One" })
      ).toBeInTheDocument();
      await userEvent.click(
        screen.getByRole("button", { name: "Generate your image" })
      );
      await waitFor(() => expect(generateVariations).toHaveBeenCalled());
      expect(generateVariations).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: "a dripper",
          provider: "prov",
          model: "model-1",
          width: 1024,
          height: 1024,
          count: 1
        }),
        expect.anything()
      );
      expect(rpcRequest).not.toHaveBeenCalledWith(
        "generate_text",
        expect.anything(),
        undefined,
        expect.any(AbortSignal)
      );
      expect(useSketchStore.getState().document.setup?.stage).toBe("idea");
    } finally {
      spy.mockRestore();
    }
  });

  it("moves the canvas to a size the model accepts", async () => {
    setModels([{ ...MODEL, aspect_ratios: ["3:2"] } as typeof MODEL]);
    seed({
      stage: "idea",
      brief: "a dripper",
      image_provider: "prov",
      image_model: "model-1"
    });
    const { generateVariations, spy } = spyGenerate();
    try {
      renderOverlay();
      await userEvent.click(
        screen.getByRole("button", { name: "Generate your image" })
      );
      await waitFor(() => expect(generateVariations).toHaveBeenCalled());
      const canvas = useSketchStore.getState().document.canvas;
      expect(canvas.width).toBeGreaterThan(canvas.height);
      expect(generateVariations).toHaveBeenCalledWith(
        expect.objectContaining({ aspectRatio: "3:2" }),
        expect.anything()
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("takes the full path without a model call", async () => {
    jest.mocked(rpcRequest).mockClear();
    seed({ stage: "idea", brief: "a dripper" });
    renderOverlay();
    await userEvent.click(
      screen.getByRole("button", { name: "Refine step by step" })
    );
    expect(
      screen.getByRole("heading", { name: "What is it for?" })
    ).toBeInTheDocument();
    expect(useSketchStore.getState().document.setup?.stage).toBe("useCase");
    expect(rpcRequest).not.toHaveBeenCalled();
  });

  it("says why it cannot generate when no image provider is connected", () => {
    seed({ stage: "idea", brief: "a dripper" });
    renderOverlay();
    expect(screen.getByText(/No image provider is connected/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Generate your image" })
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Refine step by step" })
    ).toBeEnabled();
  });

  it("asks for a brief before anything else", () => {
    setModels([MODEL]);
    seed({
      stage: "idea",
      brief: "",
      image_provider: "prov",
      image_model: "model-1"
    });
    renderOverlay();
    expect(
      screen.getByText("Describe the image, or upload one to edit")
    ).toBeInTheDocument();
    // The refinement the step-by-step path leads to is written from the brief.
    expect(
      screen.getByRole("button", { name: "Refine step by step" })
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Generate your image" })
    ).toBeDisabled();
  });
});
