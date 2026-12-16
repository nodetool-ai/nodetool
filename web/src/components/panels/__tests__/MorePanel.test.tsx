import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import { useSettingsStore } from "../../../stores/SettingsStore";
import MorePanel from "../MorePanel";

const mockOpenPageTab = jest.fn();
jest.mock("../../workspace/openPageTab", () => ({
  openPageTab: (key: string) => mockOpenPageTab(key)
}));

jest.mock("../../../serverState/useAdminUsers", () => ({
  useIsAdmin: () => false
}));

const renderPanel = (
  onSelectView = jest.fn(),
  onAppPageAction = jest.fn()
) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <MorePanel
        onSelectView={onSelectView}
        onAppPageAction={onAppPageAction}
      />
    </ThemeProvider>
  );

describe("MorePanel", () => {
  beforeEach(() => {
    mockOpenPageTab.mockClear();
    useSettingsStore.getState().setWorkbenchLayout(false);
  });

  it("hides Files and Skills sections when Workbench layout is off while keeping Application pages", () => {
    renderPanel();

    expect(screen.queryByText("Project")).toBeNull();
    expect(screen.queryByRole("button", { name: /Files/ })).toBeNull();
    expect(screen.queryByText("Agent tools")).toBeNull();
    expect(screen.queryByRole("button", { name: /Skills/ })).toBeNull();

    expect(screen.getByRole("button", { name: /^Examples$/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Tutorials$/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Costs$/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Help$/ })).toBeInTheDocument();
  });

  it("holds Files, Skills, and global app pages when Workbench layout is on while omitting removed groups", () => {
    useSettingsStore.getState().setWorkbenchLayout(true);
    renderPanel();

    expect(screen.getByText("Project")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Files/ })).toBeInTheDocument();
    expect(screen.getByText("Agent tools")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Skills/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Examples$/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Tutorials$/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Costs$/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Collections$/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Memory$/ })).toBeInTheDocument();

    // Removed legacy groups and direct rail items do not appear in More.
    expect(screen.queryByText("Documents")).toBeNull();
    expect(screen.queryByText("Workflow tools")).toBeNull();
    expect(screen.queryByRole("button", { name: /Sketches/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Timelines/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Scripts/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /JS scripts/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Chats/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Favorite nodes/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Recent nodes/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Workflow settings/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Library/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^References/ })).toBeNull();
  });

  it("lists Help, Tutorials, Downloads and Examples once, without Settings or Assets", () => {
    renderPanel();

    expect(screen.getAllByRole("button", { name: /^Help$/ })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^Tutorials$/ })).toHaveLength(
      1
    );
    expect(screen.getAllByRole("button", { name: /^Downloads/ })).toHaveLength(
      1
    );
    expect(screen.getAllByRole("button", { name: /^Examples$/ })).toHaveLength(
      1
    );
    expect(screen.queryByRole("button", { name: /^Settings$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Assets$/ })).toBeNull();
  });

  it("opens Files and Skills as nested panels when Workbench layout is on and opens Examples as a workspace tab", async () => {
    useSettingsStore.getState().setWorkbenchLayout(true);
    const user = userEvent.setup();
    const onSelectView = jest.fn();
    const onAppPageAction = jest.fn();
    renderPanel(onSelectView, onAppPageAction);

    await user.click(screen.getByRole("button", { name: /Files/ }));
    expect(onSelectView).toHaveBeenCalledWith("files");

    await user.click(screen.getByRole("button", { name: /Skills/ }));
    expect(onSelectView).toHaveBeenCalledWith("skills");

    await user.click(screen.getByRole("button", { name: /^Examples$/ }));
    expect(mockOpenPageTab).toHaveBeenCalledWith("examples");
    expect(onAppPageAction).toHaveBeenCalled();
  });
});
