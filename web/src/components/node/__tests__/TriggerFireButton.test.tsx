import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import ThemeNodetool from "../../../components/themes/ThemeNodetool";
import TriggerFireButton from "../TriggerFireButton";

const mockRun = jest.fn();
const mockGetState = jest.fn();

jest.mock("../../../contexts/NodeContext", () => ({
  useNodeStoreRef: () => ({
    getState: mockGetState
  })
}));

jest.mock("../../../stores/WorkflowRunner", () => ({
  useWebsocketRunner: (selector: (state: { run: typeof mockRun }) => unknown) =>
    selector({ run: mockRun })
}));

describe("TriggerFireButton", () => {
  beforeEach(() => {
    mockRun.mockReset();
    mockGetState.mockReturnValue({
      workflow: { id: "wf-1", name: "Manual Job" },
      nodes: [
        {
          id: "start",
          type: "nodetool.triggers.ManualTrigger",
          position: { x: 0, y: 0 },
          data: { name: "run_button" }
        }
      ],
      edges: []
    });
  });

  it("fires the workflow with a triggerEvent targeting this trigger node", () => {
    render(
      <ThemeProvider theme={ThemeNodetool}>
        <TriggerFireButton id="start" />
      </ThemeProvider>
    );

    const button = screen.getByRole("button");
    fireEvent.click(button);

    expect(mockRun).toHaveBeenCalledTimes(1);
    const args = mockRun.mock.calls[0];
    expect(args[1]).toEqual({ id: "wf-1", name: "Manual Job" });
    expect(args[8]).toEqual({
      triggerEvent: expect.objectContaining({
        node_id: "start",
        payload: {},
        input_id: expect.stringMatching(/^start-\d+$/)
      })
    });
  });
});
