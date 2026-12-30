import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import ForumOutlinedIcon from "@mui/icons-material/ForumOutlined";

import mockTheme from "../../../__mocks__/themeMock";
import { RailButton } from "../RailButton";

const actionButtonsCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/styles/actionButtons.css"),
  "utf8"
);

const cssRuleBody = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return match?.[1] ?? "";
};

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
    expect(button).toHaveClass("nt-rail-btn");
    expect(iconIndicator).toHaveClass("nt-rail-btn-icon");
    expect(cssRuleBody(actionButtonsCss, ".nt-rail-btn")).toContain(
      "border-radius: var(--nt-radius-sm)"
    );
    expect(cssRuleBody(actionButtonsCss, ".nt-rail-btn-icon")).toContain(
      "border-radius: var(--nt-radius-md)"
    );
  });
});
