import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor
} from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import * as THREE from "three";
import mockTheme from "../../../__mocks__/themeMock";
import { initKeyListeners } from "../../../stores/KeyPressedStore";
import Model3DEditor from "@nodetool-ai/model3d-editor/Model3DEditor";
import { model3DControls } from "../Model3DControls";
import { getModel3DToolHandler } from "../model3DToolBridge";
import { exportSceneToGltf } from "@nodetool-ai/model3d-editor/exportGltf";
import { saveBlobAsFile } from "../../../utils/downloadResponse";

const mockCanvasProps = jest.fn();
jest.mock("@nodetool-ai/editor-kit/host", () => ({
  useHost: () => ({ media: { readBytes: jest.fn() } })
}));
jest.mock("@react-three/fiber", () => ({
  Canvas: (props: { frameloop?: string }) => {
    mockCanvasProps(props);
    return null;
  },
  useThree: () => ({})
}));

jest.mock("@react-three/drei/web/Html.js", () => ({ Html: () => null }));
jest.mock("@react-three/drei/core/OrbitControls.js", () => ({
  OrbitControls: () => null
}));
jest.mock("@react-three/drei/core/Grid.js", () => ({ Grid: () => null }));
jest.mock("@react-three/drei/core/TransformControls.js", () => ({
  TransformControls: () => null
}));
jest.mock("@react-three/drei/core/GizmoHelper.js", () => ({
  GizmoHelper: () => null
}));
jest.mock("@react-three/drei/core/GizmoViewport.js", () => ({
  GizmoViewport: () => null
}));
jest.mock("@react-three/drei/core/Environment.js", () => ({
  Environment: () => null
}));
jest.mock("@react-three/drei/core/Lightformer.js", () => ({
  Lightformer: () => null
}));

// Set per test: `animated` adds a clip that lifts Box to y = 5; `outcome`
// makes the load fail or never finish.
const mockLoader: { animated: boolean; outcome: "load" | "fail" | "pending" } =
  {
    animated: false,
    outcome: "load"
  };

jest.mock("three/examples/jsm/loaders/GLTFLoader.js", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const three = require("three") as typeof THREE;
  return {
    GLTFLoader: jest.fn().mockImplementation(() => ({
      loadAsync: async () => {
        if (mockLoader.outcome === "fail") {
          throw new Error("404 Not Found");
        }
        if (mockLoader.outcome === "pending") {
          return new Promise<never>(() => undefined);
        }
        const scene = new three.Group();
        const box = new three.Mesh();
        box.name = "Box";
        scene.add(box);
        const animations = mockLoader.animated
          ? [
              new three.AnimationClip("Lift", 1, [
                new three.VectorKeyframeTrack(
                  "Box.position",
                  [0, 1],
                  [0, 5, 0, 0, 5, 0]
                )
              ])
            ]
          : [];
        return { scene, animations };
      }
    }))
  };
});

jest.mock("@nodetool-ai/model3d-editor/exportGltf", () => ({
  exportSceneToGlb: jest.fn(() => Promise.resolve(new Blob(["glb"]))),
  exportSceneToGltf: jest.fn(() => Promise.resolve(new Blob(["glb"])))
}));

// The other loaders and exporters ship as untransformed ESM too.
jest.mock("three/examples/jsm/loaders/OBJLoader.js", () => ({
  OBJLoader: jest.fn()
}));
jest.mock("three/examples/jsm/loaders/MTLLoader.js", () => ({
  MTLLoader: jest.fn()
}));
jest.mock("three/examples/jsm/loaders/FBXLoader.js", () => ({
  FBXLoader: jest.fn()
}));
jest.mock("three/examples/jsm/loaders/STLLoader.js", () => ({
  STLLoader: jest.fn()
}));
jest.mock("three/examples/jsm/loaders/PLYLoader.js", () => ({
  PLYLoader: jest.fn()
}));
jest.mock("three/examples/jsm/loaders/ColladaLoader.js", () => ({
  ColladaLoader: jest.fn()
}));
jest.mock("three/examples/jsm/loaders/3MFLoader.js", () => ({
  ThreeMFLoader: jest.fn()
}));
jest.mock("three/examples/jsm/loaders/USDLoader.js", () => ({
  USDLoader: jest.fn()
}));
jest.mock("three/examples/jsm/exporters/OBJExporter.js", () => ({
  OBJExporter: jest.fn()
}));
jest.mock("three/examples/jsm/exporters/STLExporter.js", () => ({
  STLExporter: jest.fn()
}));
jest.mock("three/examples/jsm/exporters/PLYExporter.js", () => ({
  PLYExporter: jest.fn()
}));
jest.mock("three/examples/jsm/exporters/USDZExporter.js", () => ({
  USDZExporter: jest.fn()
}));

jest.mock("../../../utils/downloadResponse", () => ({
  saveBlobAsFile: jest.fn()
}));

jest.mock("../Model3DChatPanel", () =>
  jest
    .requireActual("../../../test-utils/nullComponentMock")
    .nullComponentMock()
);

jest.mock("../AiRenderPanel", () =>
  jest
    .requireActual("../../../test-utils/nullComponentMock")
    .nullComponentMock()
);

const renderEditor = async (
  props: Partial<React.ComponentProps<typeof Model3DEditor>> = {},
  wrap: (ui: React.ReactElement) => React.ReactElement = (ui) => ui
) => {
  const onSave = jest.fn();
  const view = render(
    <ThemeProvider theme={mockTheme}>
      {wrap(
        <Model3DEditor
          slots={model3DControls}
          url="model.glb"
          onSave={onSave}
          onClose={jest.fn()}
          {...props}
        />
      )}
    </ThemeProvider>
  );
  if (mockLoader.outcome === "load") {
    await view.findByLabelText("Filter scene objects");
  }
  return { ...view, onSave };
};

const pressSave = () => {
  fireEvent.keyDown(window, { key: "Control", ctrlKey: true });
  fireEvent.keyDown(window, { key: "s", ctrlKey: true });
  fireEvent.keyUp(window, { key: "s", ctrlKey: true });
  fireEvent.keyUp(window, { key: "Control" });
};

describe("Model3DEditor", () => {
  let detachKeys: () => void;

  beforeEach(() => {
    detachKeys = initKeyListeners();
  });

  afterEach(() => {
    detachKeys();
    mockLoader.animated = false;
    mockLoader.outcome = "load";
  });

  it.each(["fail", "pending"] as const)(
    "does not overwrite the file with an empty scene when the load did %s",
    async (outcome) => {
      mockLoader.outcome = outcome;
      const { onSave, getByRole } = await renderEditor();

      await act(async () => {
        pressSave();
      });

      expect(getByRole("button", { name: "Save" })).toBeDisabled();
      expect(onSave).not.toHaveBeenCalled();
    }
  );

  it("downloads the scene from the Export dialog without saving the asset", async () => {
    const { onSave, getByRole, findByRole } = await renderEditor({
      name: "chair.glb"
    });
    await waitFor(() =>
      expect(getByRole("button", { name: "Save" })).toBeEnabled()
    );

    fireEvent.click(getByRole("button", { name: "Export…" }));
    await findByRole("dialog");
    // Nothing is selected, so only the whole scene can be exported.
    expect(getByRole("radio", { name: /Selection only/ })).toBeDisabled();
    expect(getByRole("radio", { name: /Whole scene/ })).toBeChecked();
    expect(getByRole("radio", { name: /^GLB/ })).toBeChecked();
    await act(async () => {
      fireEvent.click(getByRole("button", { name: "Export" }));
    });

    await waitFor(() =>
      expect(saveBlobAsFile).toHaveBeenCalledWith(expect.any(Blob), "chair.glb")
    );
    expect(exportSceneToGltf).toHaveBeenCalledWith(
      expect.any(THREE.Group),
      [],
      {
        binary: true,
        onlyVisible: true
      }
    );
    expect(onSave).not.toHaveBeenCalled();
  });

  it("stops rendering frames while the editor is a background tab", async () => {
    const { rerender } = await renderEditor({ active: false });
    expect(mockCanvasProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ frameloop: "never" })
    );
    rerender(
      <ThemeProvider theme={mockTheme}>
        <Model3DEditor
          slots={model3DControls}
          url="model.glb"
          onSave={jest.fn()}
          onClose={jest.fn()}
          active
        />
      </ThemeProvider>
    );
    expect(mockCanvasProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ frameloop: "always" })
    );
  });

  it("offers a reload when the file changed outside the editor", async () => {
    const onReloadExternal = jest.fn();
    const { getByRole, getByText } = await renderEditor({
      externallyChanged: true,
      onReloadExternal
    });
    expect(getByText(/changed outside the editor/)).toBeInTheDocument();
    fireEvent.click(getByRole("button", { name: "Reload" }));
    expect(onReloadExternal).toHaveBeenCalled();
  });

  it("tells the host when the scene gains and loses unsaved edits", async () => {
    const onDirtyChange = jest.fn();
    const { unmount } = await renderEditor({ onDirtyChange });
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    act(() => {
      getModel3DToolHandler().setTransform("Box", { position: [1, 0, 0] });
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    await act(async () => {
      pressSave();
    });
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));

    act(() => {
      getModel3DToolHandler().setTransform("Box", { position: [2, 0, 0] });
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    unmount();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it("saves on Ctrl+S when it is the visible tab", async () => {
    const { onSave } = await renderEditor();

    await act(async () => {
      pressSave();
    });

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  });

  it("leaves Ctrl+S to the visible tab while it sits in an inert background tab", async () => {
    const { onSave } = await renderEditor({}, (ui) => <div inert>{ui}</div>);

    await act(async () => {
      pressSave();
    });

    expect(onSave).not.toHaveBeenCalled();
  });

  it("serves the agent's 3D tools only while active", async () => {
    const { rerender, onSave } = await renderEditor({ active: false });
    expect(() => getModel3DToolHandler()).toThrow("No 3D model editor is open");

    rerender(
      <ThemeProvider theme={mockTheme}>
        <Model3DEditor
          slots={model3DControls}
          url="model.glb"
          onSave={onSave}
          onClose={jest.fn()}
          active
        />
      </ThemeProvider>
    );
    expect(
      getModel3DToolHandler()
        .listScene()
        .map((node) => node.name)
    ).toEqual(["Box"]);
  });

  const press = (
    key: string,
    modifiers: { ctrlKey?: boolean; shiftKey?: boolean } = {}
  ) => {
    if (modifiers.ctrlKey) {
      fireEvent.keyDown(window, { key: "Control", ctrlKey: true });
    }
    fireEvent.keyDown(window, { key, ...modifiers });
    fireEvent.keyUp(window, { key, ...modifiers });
    if (modifiers.ctrlKey) {
      fireEvent.keyUp(window, { key: "Control" });
    }
  };

  it("undoes and redoes an agent edit from the keyboard", async () => {
    await renderEditor();
    const handler = getModel3DToolHandler();

    act(() => {
      handler.setTransform("Box", { position: [1, 2, 3] });
    });
    expect(handler.listScene()[0].position).toEqual([1, 2, 3]);

    act(() => press("z", { ctrlKey: true }));
    expect(handler.listScene()[0].position).toEqual([0, 0, 0]);

    act(() => press("y", { ctrlKey: true }));
    expect(handler.listScene()[0].position).toEqual([1, 2, 3]);
  });

  it("marks unsaved changes and clears the mark after saving", async () => {
    const { onSave, findByLabelText, queryByLabelText } = await renderEditor();
    expect(queryByLabelText("Unsaved changes")).toBeNull();

    act(() => {
      getModel3DToolHandler().addPrimitive("sphere");
    });
    expect(await findByLabelText("Unsaved changes")).toBeInTheDocument();

    await act(async () => {
      pressSave();
    });
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(queryByLabelText("Unsaved changes")).toBeNull());
  });

  it("asks before closing with unsaved changes", async () => {
    const onClose = jest.fn();
    const { getByRole, findByText } = await renderEditor({ onClose });

    act(() => {
      getModel3DToolHandler().deleteObject("Box");
    });
    fireEvent.click(getByRole("button", { name: "Close editor" }));

    expect(await findByText("Discard unsaved changes?")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(getByRole("button", { name: "Discard and close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes at once when nothing changed", async () => {
    const onClose = jest.fn();
    const { getByRole } = await renderEditor({ onClose });

    fireEvent.click(getByRole("button", { name: "Close editor" }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("duplicates the selection with its own name and undoes it", async () => {
    await renderEditor();
    const handler = getModel3DToolHandler();
    act(() => {
      handler.selectObject("Box");
    });

    act(() => press("d", { ctrlKey: true }));
    expect(handler.listScene().map((n) => n.name)).toEqual(["Box", "Box 2"]);

    act(() => press("z", { ctrlKey: true }));
    expect(handler.listScene().map((n) => n.name)).toEqual(["Box"]);
  });

  it("duplicates the selection from the Inspector's Duplicate button", async () => {
    // The toolbar's icon button is also named Duplicate; this one has a text label.
    const { getByText, queryByText } = await renderEditor();
    const handler = getModel3DToolHandler();
    expect(queryByText("Duplicate", { selector: "button" })).toBeNull();

    act(() => {
      handler.selectObject("Box");
    });
    const duplicate = getByText("Duplicate", { selector: "button" });
    fireEvent.mouseOver(duplicate);
    expect(
      await screen.findByRole("tooltip", {
        name: "Duplicate the selected object (Ctrl+D)"
      })
    ).toBeInTheDocument();
    fireEvent.click(duplicate);

    expect(handler.listScene().map((n) => n.name)).toEqual(["Box", "Box 2"]);
    expect(getByText("Delete", { selector: "button" })).toBeEnabled();
  });

  it("labels the viewport's framing controls", async () => {
    const { getByRole } = await renderEditor();
    const frame = getByRole("button", { name: /Frame selection/ });
    expect(frame).toHaveTextContent("Frame selection");
    expect(frame).toBeDisabled();
    expect(getByRole("button", { name: /Frame all/ })).toHaveTextContent(
      "Frame all"
    );

    act(() => {
      getModel3DToolHandler().selectObject("Box");
    });
    expect(frame).toBeEnabled();
    fireEvent.mouseOver(frame);
    expect(
      await screen.findByRole("tooltip", { name: "Frame selection (F)" })
    ).toBeInTheDocument();
  });

  it("lets the agent parent, restyle and undo through the shared history", async () => {
    await renderEditor();
    const handler = getModel3DToolHandler();
    act(() => {
      handler.addPrimitive("empty", "Props");
      handler.addPrimitive("box", "Crate");
      handler.setParent("Crate", "Props");
    });
    expect(handler.getObject("Crate").parentUuid).toBe(
      handler.getObject("Props").uuid
    );
    expect(handler.getObject("Props").children).toEqual(["Crate"]);

    const roughness = handler.getObject("Crate").materials?.[0].roughness;
    act(() => {
      handler.setMaterial("Crate", { roughness: 0.2, color: "#ff0000" });
    });
    expect(handler.getObject("Crate").materials?.[0]).toMatchObject({
      roughness: 0.2,
      color: "#ff0000"
    });

    let result: ReturnType<typeof handler.undo> | undefined;
    act(() => {
      result = handler.undo();
    });
    expect(result?.applied).toBe("Edit material of Crate");
    expect(handler.getObject("Crate").materials?.[0].roughness).toBe(roughness);

    act(() => {
      handler.undo();
    });
    expect(handler.getObject("Crate").parentUuid).toBeNull();
  });

  it("saves on Ctrl+S while an input in the editor has focus", async () => {
    const { onSave, getByLabelText } = await renderEditor();
    const filter = getByLabelText("Filter scene objects");
    act(() => filter.focus());

    await act(async () => {
      pressSave();
    });

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  });

  it("keeps a transform made during animation playback when saving", async () => {
    mockLoader.animated = true;
    const { onSave, getByRole } = await renderEditor();
    const handler = getModel3DToolHandler();

    act(() => {
      fireEvent.click(getByRole("button", { name: "Play animation" }));
    });
    expect(handler.listScene()[0].position).toEqual([0, 5, 0]);

    act(() => {
      handler.setTransform("Box", { position: [1, 2, 3] });
    });
    await act(async () => {
      pressSave();
    });

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(handler.listScene()[0].position).toEqual([1, 2, 3]);
  });

  it("refuses to parent an object under its own child", async () => {
    await renderEditor();
    const handler = getModel3DToolHandler();
    act(() => {
      handler.addPrimitive("empty", "Child");
      handler.setParent("Child", "Box");
    });
    expect(() => handler.setParent("Box", "Child")).toThrow(
      "one of its children"
    );
  });
});
