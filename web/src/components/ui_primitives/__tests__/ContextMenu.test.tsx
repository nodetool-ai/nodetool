import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { ContextMenu } from "../ContextMenu";
import { MENU_MIN_WIDTH } from "../menuStyles";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import { MenuItemPrimitive } from "../index";
import { asElement } from "../../../test-utils/doubles";

describe("ContextMenu", () => {
  afterEach(async () => {
    cleanup();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  });
  const renderWithTheme = (component: React.ReactElement) => {
    return render(
      <ThemeProvider theme={mockTheme}>{component}</ThemeProvider>
    );
  };

  it("renders menu items when open", () => {
    renderWithTheme(
      <ContextMenu open={true} anchorEl={document.body}>
        <MenuItemPrimitive label="Edit" />
        <MenuItemPrimitive label="Delete" />
      </ContextMenu>
    );
    expect(screen.getByText("Edit")).toBeInTheDocument();
    expect(screen.getByText("Delete")).toBeInTheDocument();
  });

  it("does not render when closed", () => {
    renderWithTheme(
      <ContextMenu open={false} anchorEl={null}>
        <MenuItemPrimitive label="Hidden" />
      </ContextMenu>
    );
    expect(screen.queryByText("Hidden")).not.toBeInTheDocument();
  });

  it("renders at position for right-click menus", () => {
    renderWithTheme(
      <ContextMenu open={true} position={{ x: 100, y: 200 }}>
        <MenuItemPrimitive label="Context item" />
      </ContextMenu>
    );
    expect(screen.getByText("Context item")).toBeInTheDocument();
  });

  it("calls onClose when backdrop is clicked", async () => {
    const handleClose = jest.fn();
    renderWithTheme(
      <ContextMenu open={true} anchorEl={document.body} onClose={handleClose}>
        <MenuItemPrimitive label="Item" />
      </ContextMenu>
    );
    const backdrop = document.querySelector(".nt-menu-backdrop");
    expect(backdrop).not.toBeNull();
    asElement(backdrop).click();
    expect(handleClose).toHaveBeenCalled();
  });

  it("gives the menu the default minimum width", () => {
    renderWithTheme(
      <ContextMenu open={true} anchorEl={document.body}>
        <MenuItemPrimitive label="Item" />
      </ContextMenu>
    );
    const paper = document.querySelector(".nt-menu-popup");
    expect(paper).not.toBeNull();
    expect(getComputedStyle(asElement(paper)).minWidth).toBe(`${MENU_MIN_WIDTH}px`);
  });
});
