import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import MorePanel from "../MorePanel";

jest.mock("../../../serverState/useAdminUsers", () => ({
  useIsAdmin: () => false
}));

const renderPanel = (onSelectView = jest.fn()) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <MorePanel onSelectView={onSelectView} />
    </ThemeProvider>
  );

describe("MorePanel", () => {
  it("groups non-document utility views into sections", () => {
    renderPanel();

    expect(screen.getByText("Workflow tools")).toBeInTheDocument();
    expect(screen.getByText("Agent tools")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Favorite nodes/ })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Workflow Output/ })
    ).toBeNull();
    expect(screen.getByRole("button", { name: /Skills/ })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Tutorials/ })
    ).toBeInTheDocument();
    expect(screen.queryByText(/workspace/i)).toBeNull();
  });

  it("lists Help, Tutorials and Downloads, without Settings, Examples or Assets", () => {
    renderPanel();

    expect(screen.getAllByRole("button", { name: /^Help$/ })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^Tutorials$/ })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^Downloads/ })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /^Settings$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Examples$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Assets$/ })).toBeNull();
  });

  it("searches across every section", async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.type(
      screen.getByRole("textbox", { name: "Search all panels" }),
      "skills"
    );

    expect(screen.getByRole("button", { name: /Skills/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Favorite nodes/ })).toBeNull();
    expect(screen.queryByText("Workflow tools")).toBeNull();
  });

  it("opens the selected nested panel", async () => {
    const user = userEvent.setup();
    const onSelectView = jest.fn();
    renderPanel(onSelectView);

    await user.click(screen.getByRole("button", { name: /Favorite nodes/ }));

    expect(onSelectView).toHaveBeenCalledWith("favorites");
  });

  it("opens the global skills panel outside the project tree", async () => {
    const user = userEvent.setup();
    const onSelectView = jest.fn();
    renderPanel(onSelectView);

    await user.click(screen.getByRole("button", { name: /Skills/ }));

    expect(onSelectView).toHaveBeenCalledWith("skills");
  });
});
