import React from "react";
import { render } from "@testing-library/react";
import type { Config, Data } from "@puckeditor/core";

const mockDispatch = jest.fn();
const mockPuckState = {
  appState: {
    data: {
      root: { props: { title: "App" } },
      content: [],
      zones: {}
    } as Data
  },
  selectedItem: null,
  dispatch: mockDispatch,
  getSelectorForId: jest.fn(() => null)
};

jest.mock("@puckeditor/core", () => ({
  usePuck: () => mockPuckState
}));

jest.mock("../../useOperationScripts", () => ({
  useOperationScripts: () => new Map()
}));

import PuckAgentBinder from "../PuckAgentBinder";
import {
  getPuckAgentHandler,
  setPuckAgentHandler
} from "../puckAgentBridge";

const config: Config = {
  components: {
    Text: {
      fields: { label: { type: "text" } },
      render: () => <div />
    }
  }
};

describe("PuckAgentBinder history recording", () => {
  beforeEach(() => {
    mockDispatch.mockReset();
    mockPuckState.appState.data = {
      root: { props: { title: "App" } },
      content: [],
      zones: {}
    };
  });

  afterEach(() => {
    setPuckAgentHandler("app-history", null);
  });

  it("dispatches user/agent edits with recordHistory: true so Undo is enabled", () => {
    render(
      <PuckAgentBinder
        config={config}
        applicationId="app-history"
        workflowId="wf-1"
        meta={{ operations: [], resources: [], variables: [] }}
        onMetaChange={jest.fn()}
        workflowState={{ inputs: [], outputs: [], nodes: [] } as never}
        workflowStates={new Map()}
      />
    );

    const handler = getPuckAgentHandler("app-history");
    const added = handler.addComponent({
      type: "Text",
      props: { label: "Hello" }
    });

    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "setData",
        recordHistory: true
      })
    );

    mockDispatch.mockClear();
    handler.updateComponent(added.id, { label: "Updated" });
    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "setData",
        recordHistory: true
      })
    );

    mockDispatch.mockClear();
    handler.removeComponent(added.id);
    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "setData",
        recordHistory: true
      })
    );
  });

  it("dispatches applyExternalDocument with recordHistory: false", () => {
    render(
      <PuckAgentBinder
        config={config}
        applicationId="app-history"
        workflowId="wf-1"
        meta={{ operations: [], resources: [], variables: [] }}
        onMetaChange={jest.fn()}
        workflowState={{ inputs: [], outputs: [], nodes: [] } as never}
        workflowStates={new Map()}
      />
    );

    const handler = getPuckAgentHandler("app-history");
    handler.applyExternalDocument({
      schemaVersion: 3,
      ui: {
        root: { props: { title: "Remote" } },
        content: [],
        zones: {}
      },
      operations: [],
      resources: [],
      variables: []
    });

    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "setData",
        recordHistory: false
      })
    );
  });
});
