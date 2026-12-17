import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import ForumOutlinedIcon from "@mui/icons-material/ForumOutlined";

import mockTheme from "../../../__mocks__/themeMock";
import { RailButton } from "../RailButton";

const renderButton = (props: Partial<React.ComponentProps<typeof RailButton>> = {}) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <RailButton icon={<ForumOutlinedIcon />} label="Chats" {...props} />
    </ThemeProvider>
  );

describe("RailButton", () => {
  it("shows its label as visible text and uses it as the name", () => {
    renderButton();

    const button = screen.getByRole("button", { name: "Chats" });
    expect(button).toHaveAttribute("aria-label", "Chats");
    expect(screen.getByText("Chats")).toBeVisible();
  });

  it("reports the selected state", () => {
    const { rerender } = renderButton({ active: true });
    const button = screen.getByRole("button", { name: "Chats" });
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(button).toHaveClass("active");

    rerender(
      <ThemeProvider theme={mockTheme}>
        <RailButton icon={<ForumOutlinedIcon />} label="Chats" />
      </ThemeProvider>
    );
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(button).not.toHaveClass("active");
  });

  it("calls onClick", async () => {
    const user = userEvent.setup();
    const onClick = jest.fn();
    renderButton({ onClick });

    await user.click(screen.getByRole("button", { name: "Chats" }));

    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("uses restrained rounded corners instead of a full pill on the icon indicator", () => {
    renderButton({ active: true });
    const button = screen.getByRole("button", { name: "Chats" });
    const iconIndicator = button.querySelector(".rail-button-icon");

    expect(iconIndicator).not.toBeNull();
    expect(getComputedStyle(button).borderRadius).toBe("var(--rounded-sm)");
    expect(getComputedStyle(iconIndicator!).borderRadius).toBe("var(--rounded-md)");
  });
});
