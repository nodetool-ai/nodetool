import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import { usePanelStore } from "../../../stores/PanelStore";
import useCanvasChatDockStore from "../../../stores/CanvasChatDockStore";
import FirstWorkflowGuide from "../FirstWorkflowGuide";
import { TOOLBAR_WIDTH } from "../../../config/constants";

const renderGuide = (
  overrides: Partial<React.ComponentProps<typeof FirstWorkflowGuide>> = {}
) => {
  const props: React.ComponentProps<typeof FirstWorkflowGuide> = {
    hasSavedWorkflows: false,
    started: false,
    readiness: {
      input: false,
      output: false,
      connection: false,
      saved: false,
      run: false
    },
    onStart: jest.fn(),
    onChooseOwn: jest.fn(),
    onClose: jest.fn(),
    ...overrides
  };
  render(
    <ThemeProvider theme={mockTheme}>
      <FirstWorkflowGuide {...props} />
    </ThemeProvider>
  );
  return props;
};

describe("FirstWorkflowGuide", () => {
  it("appears only when the saved workflow list is empty", () => {
    renderGuide({ hasSavedWorkflows: true });
    expect(
      screen.queryByText("Build your first useful workflow")
    ).not.toBeInTheDocument();
  });

  it("waits for the saved workflow count before appearing", () => {
    renderGuide({ hasSavedWorkflows: undefined });
    expect(
      screen.queryByText("Build your first useful workflow")
    ).not.toBeInTheDocument();
  });

  it("offers an outcome-based starter and a manual path", async () => {
    const user = userEvent.setup();
    const props = renderGuide();

    expect(
      screen.getByText(/starter needs no model or provider setup/i)
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Add the two-node starter" })
    );
    await user.click(
      screen.getByRole("button", { name: "Choose my own nodes" })
    );

    expect(props.onStart).toHaveBeenCalledTimes(1);
    expect(props.onChooseOwn).toHaveBeenCalledTimes(1);
  });

  it("surfaces a direct button to browse shipped templates when provided", async () => {
    const user = userEvent.setup();
    const onBrowseTemplates = jest.fn();
    renderGuide({ onBrowseTemplates });

    await user.click(
      screen.getByRole("button", { name: "Start from a template" })
    );
    expect(onBrowseTemplates).toHaveBeenCalledTimes(1);
  });

  it("shows task readiness through the first completed run", () => {
    renderGuide({
      started: true,
      readiness: {
        input: true,
        output: true,
        connection: true,
        saved: true,
        run: false
      }
    });

    expect(screen.getByText("Input added")).toBeInTheDocument();
    expect(screen.getByText("Input connected to output")).toBeInTheDocument();
    expect(screen.getByText("Workflow saved")).toBeInTheDocument();
    expect(screen.getByText("Workflow run completed")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Close guide" })
    ).toBeInTheDocument();
  });

  it("centers in the canvas the open left panel leaves visible", () => {
    usePanelStore.setState((state) => ({
      panel: { ...state.panel, isVisible: true, panelSize: 450 }
    }));

    renderGuide();

    // Centered on the whole canvas, an open Library panel covered the
    // guide's title and its starter button.
    const guide = screen.getByLabelText("First workflow guide");
    expect(getComputedStyle(guide).left).toContain("450px");
  });

  it("leaves room for the open canvas chat window at its default place", () => {
    usePanelStore.setState((state) => ({
      panel: { ...state.panel, isVisible: false }
    }));
    useCanvasChatDockStore.setState({
      conversationCollapsed: false,
      position: { x: 0, y: 0 },
      windowWidth: 420
    });

    renderGuide();

    // The chat window floats over the canvas's right side; centered on the
    // whole canvas, it covered the guide's right half. Rail + 420px window
    // + 16px gap.
    const guide = screen.getByLabelText("First workflow guide");
    expect(getComputedStyle(guide).left).toContain(`${TOOLBAR_WIDTH + 436}px`);
  });

  it("ignores a closed canvas chat window", () => {
    usePanelStore.setState((state) => ({
      panel: { ...state.panel, isVisible: false }
    }));
    useCanvasChatDockStore.setState({ conversationCollapsed: true });

    renderGuide();

    const guide = screen.getByLabelText("First workflow guide");
    expect(getComputedStyle(guide).left).not.toContain("486px");
  });
});
