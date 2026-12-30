import { render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { Chip } from "../Chip";
import mockTheme from "../../../__mocks__/themeMock";

const renderWithTheme = (ui: React.ReactElement) =>
  render(<ThemeProvider theme={mockTheme}>{ui}</ThemeProvider>);

describe("Chip", () => {
  it("draws an outlined chip by default", () => {
    renderWithTheme(<Chip label="Tag" />);
    const chip = screen.getByText("Tag").closest(".nt-chip");
    expect(chip).toHaveAttribute("data-nt-variant", "outlined");
    expect(chip).toHaveAttribute("data-nt-tone", "default");
    expect(chip).toHaveClass("nt-chip--outlined", "nt-chip--tone-default");
  });

  it("uses the small size when compact", () => {
    renderWithTheme(<Chip label="v1.2" compact />);
    const chip = screen.getByText("v1.2").closest(".nt-chip");
    expect(chip).toHaveAttribute("data-nt-size", "small");
    expect(chip).toHaveClass("nt-chip--size-small");
  });

  it("draws a selected filter in primary and announces it as pressed", () => {
    renderWithTheme(<Chip label="Images" active onClick={() => undefined} />);
    const chip = screen.getByRole("button", { name: "Images" });
    expect(chip).toHaveAttribute("data-nt-tone", "primary");
    expect(chip).toHaveClass("nt-chip--tone-primary");
    expect(chip).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps an unselected filter neutral even when it has a tone", () => {
    renderWithTheme(
      <Chip
        label="Errors"
        color="error"
        active={false}
        onClick={() => undefined}
      />
    );
    const chip = screen.getByRole("button", { name: "Errors" });
    expect(chip).toHaveAttribute("data-nt-tone", "default");
    expect(chip).toHaveClass("nt-chip--tone-default");
    expect(chip).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps a selected filter's own tone", () => {
    renderWithTheme(
      <Chip label="Errors" color="error" active onClick={() => undefined} />
    );
    const chip = screen.getByRole("button", { name: "Errors" });
    expect(chip).toHaveAttribute("data-nt-tone", "error");
    expect(chip).toHaveClass("nt-chip--tone-error");
  });

  it("does not mark a static chip as pressed", () => {
    renderWithTheme(<Chip label="Done" color="success" active />);
    const chip = screen.getByText("Done").closest(".nt-chip");
    expect(chip).not.toHaveAttribute("aria-pressed");
    expect(chip).toHaveAttribute("data-nt-tone", "success");
    expect(chip).toHaveClass("nt-chip--tone-success");
  });
});
