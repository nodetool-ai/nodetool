import { stub } from "../../../test-utils/doubles";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import type { Data, DefaultComponents } from "@puckeditor/core";
import type { AppDocMeta } from "@nodetool-ai/app-runtime";
import { applicationUpdateInput } from "@nodetool-ai/protocol/api-schemas/applications.js";

import mockTheme from "../../../__mocks__/themeMock";
import type { Workflow } from "../../../stores/ApiTypes";
import type { AppDocument } from "../appData";

const setCurrentWorkflowId = jest.fn();

jest.mock("../../../contexts/WorkflowManagerContext", () => ({
  useWorkflowManager: <T,>(
    selector: (state: { setCurrentWorkflowId: unknown }) => T
  ) => selector({ setCurrentWorkflowId })
}));

jest.mock("../../panels/FrontendToolRuntimeSync", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);

/**
 * The layout Puck emits once the author has picked a theme: the shell seeds
 * the theme id onto the root as a field, so it rides back in the root props
 * that Puck's own `Data` does not declare.
 */
type ThemedData = Data<DefaultComponents, { title?: string; theme: string }>;

/**
 * Stands in for Puck: a Save button that emits a layout the editor produced,
 * and a Meta button that mutates operations/resources/variables the way the
 * agent's `ui_app_*` tools do.
 */
const EDITED_UI: Data = stub<Data>({
  root: { props: { title: "Edited" } },
  content: [{ type: "Text", props: { id: "t1" } }],
  zones: {}
});

const EDITED_META: AppDocMeta = {
  operations: [
    {
      id: "main",
      name: "Run",
      workflowId: "wf-1",
      inputs: {},
      outputs: {},
      policy: "replace"
    }
  ],
  resources: [
    {
      id: "res-1",
      name: "Images",
      kind: "asset",
      scope: { projectId: "default" },
      operations: ["read"]
    }
  ],
  variables: [
    {
      id: "var-1",
      name: "count",
      type: { type: "int" },
      scope: "instance",
      persist: false
    }
  ]
};

jest.mock("../puck/PuckAppEditor", () => ({
  __esModule: true,
  default: ({
    data,
    onPublish,
    onMetaChange,
    onClose,
    dataPanel
  }: {
    data: Data;
    onPublish: (data: Data) => void;
    onMetaChange?: (meta: AppDocMeta) => void;
    onClose?: () => void;
    dataPanel?: React.ReactNode;
  }) => (
    <div>
      <section aria-label="App data panel">{dataPanel}</section>
      <button type="button" onClick={() => onMetaChange?.(EDITED_META)}>
        Edit meta
      </button>
      <button type="button" onClick={() => onPublish(EDITED_UI)}>
        Save
      </button>
      <button
        type="button"
        onClick={() => {
          // Mirrors @puckeditor/core's root update: writes into `root.props`
          // when present, otherwise emits flat legacy keys on `root`.
          const updated: Data = data.root?.props
            ? {
                ...data,
                root: {
                  ...data.root,
                  props: { ...data.root.props, title: "Renamed" }
                }
              }
            : ({
                ...data,
                root: { ...data.root, title: "Renamed" }
              } as Data);
          onPublish(updated);
        }}
      >
        Rename root and save
      </button>
      <button
        type="button"
        onClick={() =>
          onPublish(
            stub<ThemedData>({
              ...EDITED_UI,
              root: { props: { ...EDITED_UI.root.props, theme: "card" } }
            })
          )
        }
      >
        Save with theme
      </button>
      {onClose && (
        <button type="button" onClick={onClose}>
          Back
        </button>
      )}
    </div>
  )
}));

jest.mock("../AppDataPanel", () => ({
  __esModule: true,
  default: () => <div>App data fields</div>
}));

import AppBuilderShell from "../AppBuilderShell";

const workflow: Workflow = {
  id: "wf-1",
  name: "Workflow",
  description: "",
  graph: { nodes: [], edges: [] },
  access: "private",
  created_at: "",
  updated_at: ""
};

const document: AppDocument = {
  schemaVersion: 3,
  ui: { root: { props: { title: "Start" } }, content: [], zones: {} },
  operations: [],
  resources: [],
  variables: [],
  theme: { id: "dark" }
};

const renderShell = (onSave = jest.fn()) => {
  render(
    <ThemeProvider theme={mockTheme}>
      <AppBuilderShell
        applicationId="app-1"
        document={document}
        workflow={workflow}
        agentWorkflowId="wf-1"
        onSave={onSave}
      />
    </ThemeProvider>
  );
  return onSave;
};

beforeEach(() => {
  jest.clearAllMocks();
});

describe("AppBuilderShell", () => {
  it("preserves Recipe metadata through a UI-only edit and save", async () => {
    const user = userEvent.setup();
    const recipe: NonNullable<AppDocument["recipe"]> = {
      schemaVersion: 1, slug: "price-drop", inputs: [], operations: [], outputs: [],
      mediaPolicy: { defaultStrategy: "still_motion_graphics", allowGeneratedVideo: false }
    };
    const onSave = jest.fn();
    render(
      <ThemeProvider theme={mockTheme}>
        <AppBuilderShell applicationId="recipe-1" document={{ ...document, schemaVersion: 5, recipe }} workflow={workflow} agentWorkflowId="wf-1" onSave={onSave} />
      </ThemeProvider>
    );
    await user.click(screen.getByRole("button", { name: "Save with theme" }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ recipe, schemaVersion: 5 }));
  });

  it("saves the whole document, not just the layout", async () => {
    const user = userEvent.setup();
    const onSave = renderShell();

    await user.click(screen.getByRole("button", { name: "Edit meta" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(onSave).toHaveBeenCalledWith({
      schemaVersion: 3,
      theme: { id: "dark" },
      ui: EDITED_UI,
      operations: EDITED_META.operations,
      resources: EDITED_META.resources,
      variables: EDITED_META.variables
    });
  });

  it("reports the operations upward as the agent binds them", async () => {
    const user = userEvent.setup();
    const onOperationsChange = jest.fn();
    render(
      <ThemeProvider theme={mockTheme}>
        <AppBuilderShell
          applicationId="app-1"
          document={document}
          workflow={workflow}
          agentWorkflowId="wf-1"
          onSave={jest.fn()}
          onOperationsChange={onOperationsChange}
        />
      </ThemeProvider>
    );

    // The seed first, so the parent starts from what the canvas actually holds.
    expect(onOperationsChange).toHaveBeenCalledWith([]);

    await user.click(screen.getByRole("button", { name: "Edit meta" }));

    // Then the bound operation, long before any save — this is what lets the
    // parent load wf-1's graph and answer the agent's binding targets.
    expect(onOperationsChange).toHaveBeenLastCalledWith(EDITED_META.operations);
  });

  it("writes the theme the author picked on the root back to the document", async () => {
    const user = userEvent.setup();
    const onSave = renderShell();

    await user.click(screen.getByRole("button", { name: "Save with theme" }));

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ theme: { id: "card" } })
    );
  });

  it("points the agent's workflow tools at the bound workflow", () => {
    renderShell();

    expect(setCurrentWorkflowId).toHaveBeenCalledWith("wf-1");
  });

  it("defaults missing ui.root.props so strict applications.update accepts root edits", async () => {
    const user = userEvent.setup();
    const onSave = jest.fn();
    const importedDoc: AppDocument = {
      schemaVersion: 3,
      ui: { root: {}, content: [] } as unknown as AppDocument["ui"],
      operations: [],
      resources: [],
      variables: []
    };
    render(
      <ThemeProvider theme={mockTheme}>
        <AppBuilderShell
          applicationId="app-imported"
          document={importedDoc}
          workflow={workflow}
          onSave={onSave}
        />
      </ThemeProvider>
    );

    await user.click(
      screen.getByRole("button", { name: "Rename root and save" })
    );

    expect(onSave).toHaveBeenCalledTimes(1);
    const savedDoc = onSave.mock.calls[0][0] as AppDocument;
    expect(savedDoc.ui.root).toEqual({ props: { title: "Renamed" } });
    const parsed = applicationUpdateInput.safeParse({
      id: "app-imported",
      document: { ...savedDoc, ui: { ...savedDoc.ui } }
    });
    expect(parsed.success).toBe(true);
  });

  it("does not point graph tools at a placeholder when no workflow is bound", () => {
    render(
      <ThemeProvider theme={mockTheme}>
        <AppBuilderShell
          applicationId="app-1"
          document={document}
          workflow={workflow}
          onSave={jest.fn()}
        />
      </ThemeProvider>
    );

    expect(setCurrentWorkflowId).not.toHaveBeenCalled();
  });
});

it("hands App Data to the editor to dock beside the canvas", () => {
  renderShell();
  expect(screen.getByRole("region", { name: "App data panel" })).toHaveTextContent("App data fields");
});
