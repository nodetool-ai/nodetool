import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen } from "@testing-library/react";

import FindInWorkflowDialog from "../FindInWorkflowDialog";

jest.mock("../../../hooks/useFindInWorkflow", () => ({
  useFindInWorkflow: () => ({
    isOpen: true,
    searchTerm: "",
    results: [],
    selectedIndex: 0,
    closeFind: jest.fn(),
    performSearch: jest.fn(),
    goToSelected: jest.fn(),
    navigateNext: jest.fn(),
    navigatePrevious: jest.fn(),
    clearSearch: jest.fn(),
    activateResult: jest.fn(),
    getNodeDisplayName: () => ""
  })
}));

describe("FindInWorkflowDialog", () => {
  it("shows translated labels, not raw translation keys", () => {
    render(
      <ThemeRoot>
        <FindInWorkflowDialog workflowId="wf" />
      </ThemeRoot>
    );
    expect(screen.getByRole("textbox", { name: "Find nodes" })).toBeInTheDocument();
    expect(screen.getByText("Type to search nodes")).toBeInTheDocument();
    expect(screen.queryByText(/findInWorkflow\./)).not.toBeInTheDocument();
  });
});
