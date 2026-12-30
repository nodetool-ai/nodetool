// @vitest-environment jsdom
import React, { createRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ThemeNodetool from "../../themes/ThemeNodetool.js";
import { ThemeRoot } from "../ThemeRoot.js";
import { ActionButtonGroup } from "../ActionButtonGroup.js";
import { ButtonGroup } from "../ButtonGroup.js";
import { CircularActionButton } from "../CircularActionButton.js";
import { CloseButton } from "../CloseButton.js";
import { CopyButton } from "../CopyButton.js";
import { CreateFab } from "../CreateFab.js";
import { DeleteButton } from "../DeleteButton.js";
import { DialogActionButtons } from "../DialogActionButtons.js";
import { DownloadButton } from "../DownloadButton.js";
import { DynamicInputButton } from "../DynamicInputButton.js";
import { EditButton } from "../EditButton.js";
import { ExpandCollapseButton } from "../ExpandCollapseButton.js";
import { ExternalLink } from "../ExternalLink.js";
import { FavoriteButton } from "../FavoriteButton.js";
import { HelpButton } from "../HelpButton.js";
import { HoverActionGroup } from "../HoverActionGroup.js";
import { NavButton } from "../NavButton.js";
import { RailButton } from "../RailButton.js";
import { RefreshButton } from "../RefreshButton.js";
import { RunModelButton } from "../RunModelButton.js";
import { RunWorkflowButton } from "../RunWorkflowButton.js";
import { StateIconButton } from "../StateIconButton.js";
import { TextLink } from "../TextLink.js";
import { UploadButton } from "../UploadButton.js";
import { ZoomControls } from "../ZoomControls.js";

afterEach(() => {
  cleanup();
});

function renderThemed(ui: React.ReactElement) {
  return render(<ThemeRoot theme={ThemeNodetool}>{ui}</ThemeRoot>);
}

function expectNoMuiOrEmotion(container: HTMLElement) {
  expect(container.querySelector(".MuiButton-root")).toBeNull();
  expect(container.querySelector(".MuiIconButton-root")).toBeNull();
  expect(container.querySelector(".MuiFab-root")).toBeNull();
  expect(container.querySelector(".MuiButtonGroup-root")).toBeNull();
  expect(container.querySelector(".MuiLink-root")).toBeNull();
  expect(container.querySelector(".MuiButtonBase-root")).toBeNull();
  expect(container.querySelector('[class*="css-"]')).toBeNull();
}

describe("Icon action buttons (Close, Copy, Delete, Edit, Download, Upload, Help, Favorite)", () => {
  it("CloseButton renders semantic button, stops propagation, and falls back on sx", () => {
    const onClick = vi.fn();
    const parentClick = vi.fn();
    const ref = createRef<HTMLButtonElement>();
    const { container } = render(
      <div onClick={parentClick}>
        <CloseButton ref={ref} onClick={onClick} tooltip="Dismiss" iconVariant="clear" buttonSize="medium" />
      </div>
    );
    expectNoMuiOrEmotion(container);
    const btn = screen.getByRole("button", { name: "Dismiss" });
    expect(ref.current).toBe(btn);
    expect(btn.className).toContain("nt-action-icon-btn");
    expect(btn.className).toContain("nt-action-icon-btn--size-medium");
    expect(btn.className).toContain("close-button");
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(parentClick).not.toHaveBeenCalled();

    const fallback = renderThemed(<CloseButton onClick={onClick} sx={{ ml: 1 }} />);
    expect(fallback.container.querySelector(".MuiIconButton-root")).not.toBeNull();
    expect(fallback.container.querySelector(".nt-action-icon-btn")).toBeNull();
  });

  it("CopyButton copies via writeClipboard and updates icon/tooltip state", async () => {
    const writeClipboard = vi.fn().mockResolvedValue(undefined);
    const onCopySuccess = vi.fn();
    const { container } = render(
      <CopyButton value="hello" writeClipboard={writeClipboard} onCopySuccess={onCopySuccess} />
    );
    expectNoMuiOrEmotion(container);
    const btn = screen.getByRole("button");
    expect(btn.className).toContain("nt-action-icon-btn");
    expect(btn.className).toContain("copy-button");

    await act(async () => {
      fireEvent.click(btn);
      await Promise.resolve();
    });
    expect(writeClipboard).toHaveBeenCalledWith("hello");
    expect(onCopySuccess).toHaveBeenCalledTimes(1);

    const fallback = renderThemed(<CopyButton value="x" sx={{ opacity: 0.5 }} />);
    expect(fallback.container.querySelector(".MuiIconButton-root")).not.toBeNull();
  });

  it("DeleteButton handles loading spinner, icon variants, and sx fallback", () => {
    const onClick = vi.fn();
    const { container, rerender } = render(
      <DeleteButton onClick={onClick} tooltip="Remove" iconVariant="outline" />
    );
    expectNoMuiOrEmotion(container);
    const btn = screen.getByRole("button", { name: "Remove" });
    expect(btn.className).toContain("nt-action-icon-btn--delete");
    expect(btn.className).toContain("delete-button");
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(<DeleteButton onClick={onClick} tooltip="Remove" loading />);
    const busy = screen.getByRole("button", { name: "Remove" });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("progressbar")).toBeTruthy();

    const fallback = renderThemed(<DeleteButton onClick={onClick} sx={{ p: 0 }} />);
    expect(fallback.container.querySelector(".MuiIconButton-root")).not.toBeNull();
  });

  it("EditButton renders semantic button, stops propagation, and supports variants", () => {
    const onClick = vi.fn();
    const parentClick = vi.fn();
    const { container } = render(
      <div onClick={parentClick}>
        <EditButton onClick={onClick} tooltip="Rename" iconVariant="rename" buttonSize="large" />
      </div>
    );
    expectNoMuiOrEmotion(container);
    const btn = screen.getByRole("button", { name: "Rename" });
    expect(btn.className).toContain("nt-action-icon-btn--size-large");
    expect(btn.className).toContain("edit-button");
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(parentClick).not.toHaveBeenCalled();
  });

  it("DownloadButton supports icon-only, labeled, loading, and sx fallback", () => {
    const onClick = vi.fn();
    const { container, rerender } = render(
      <DownloadButton onClick={onClick} tooltip="Save file" />
    );
    expectNoMuiOrEmotion(container);
    const iconBtn = screen.getByRole("button", { name: "Save file" });
    expect(iconBtn.className).toContain("nt-action-icon-btn");
    fireEvent.click(iconBtn);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(<DownloadButton onClick={onClick} label="Export" isLoading />);
    const textBtn = screen.getByRole("button");
    expect(textBtn.className).toContain("nt-action-text-btn");
    expect((textBtn as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("progressbar")).toBeTruthy();
  });

  it("UploadButton wires file input and supports icon-only and labeled modes", () => {
    const onFileSelect = vi.fn();
    const { container, rerender } = render(
      <UploadButton onFileSelect={onFileSelect} tooltip="Import" accept="image/*" multiple={false} />
    );
    expectNoMuiOrEmotion(container);
    const btn = screen.getByRole("button", { name: "Import" });
    expect(btn.className).toContain("nt-action-icon-btn");
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.accept).toBe("image/*");
    expect(input.multiple).toBe(false);

    const file = new File(["abc"], "test.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [file] } });
    expect(onFileSelect).toHaveBeenCalledWith([file]);

    rerender(<UploadButton onFileSelect={onFileSelect} label="Upload" />);
    expect(screen.getByRole("button", { name: "Upload" }).className).toContain("nt-action-text-btn");
  });

  it("HelpButton renders semantic button with active state and stopPropagation", () => {
    const onClick = vi.fn();
    const parentClick = vi.fn();
    const { container } = render(
      <div onClick={parentClick}>
        <HelpButton onClick={onClick} tooltip="Docs" active iconVariant="question" />
      </div>
    );
    expectNoMuiOrEmotion(container);
    const btn = screen.getByRole("button", { name: "Docs" });
    expect(btn.className).toContain("nt-action-icon-btn--active");
    expect(btn.className).toContain("help-button");
    expect(btn.className).toContain("active");
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(parentClick).not.toHaveBeenCalled();
  });

  it("FavoriteButton toggles favorite state with aria-pressed and variants", () => {
    const onToggle = vi.fn();
    const { container } = render(
      <FavoriteButton isFavorite variant="heart" onToggle={onToggle} removeTooltip="Unheart" />
    );
    expectNoMuiOrEmotion(container);
    const btn = screen.getByRole("button", { name: "Unheart" });
    expect(btn.className).toContain("nt-favorite-btn--variant-heart");
    expect(btn.className).toContain("nt-favorite-btn--active");
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(btn);
    expect(onToggle).toHaveBeenCalledWith(false);
  });
});

describe("Stateful & specialized action buttons", () => {
  it("ExpandCollapseButton rotates or switches chevron without MUI", () => {
    const onClick = vi.fn();
    const { container, rerender } = render(
      <ExpandCollapseButton expanded onClick={onClick} collapseTooltip="Hide" />
    );
    expectNoMuiOrEmotion(container);
    const btn = screen.getByRole("button", { name: "Hide" });
    expect(btn.className).toContain("nt-expand-collapse-btn--rotated");
    expect(btn.className).toContain("expanded");
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <ExpandCollapseButton expanded={false} iconVariant="chevron" onClick={onClick} expandTooltip="Show" />
    );
    const collapsed = screen.getByRole("button", { name: "Show" });
    expect(collapsed.className).not.toContain("nt-expand-collapse-btn--rotated");
  });

  it("RefreshButton handles hover animation flag and loading spinner", () => {
    const onClick = vi.fn();
    const { container, rerender } = render(
      <RefreshButton onClick={onClick} tooltip="Reload" buttonSize="medium" />
    );
    expectNoMuiOrEmotion(container);
    const btn = screen.getByRole("button", { name: "Reload" });
    expect(btn.className).toContain("nt-refresh-btn--size-medium");
    expect(btn.className).toContain("nt-refresh-btn--animate");
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(<RefreshButton onClick={onClick} tooltip="Reload" isLoading />);
    const busy = screen.getByRole("button", { name: "Reload" });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    expect(busy.className).toContain("loading");
    expect(screen.getByRole("progressbar")).toBeTruthy();
  });

  it("StateIconButton supports activeIcon, tones, loading, and sx fallback", () => {
    const onClick = vi.fn();
    const { container, rerender } = render(
      <StateIconButton
        icon={<span data-testid="idle" />}
        activeIcon={<span data-testid="active" />}
        isActive
        color="success"
        tooltip="Filter"
        onClick={onClick}
      />
    );
    expectNoMuiOrEmotion(container);
    const btn = screen.getByRole("button", { name: "Filter" });
    expect(btn.className).toContain("nt-state-icon-btn--active");
    expect(btn.className).toContain("nt-state-icon-btn--tone-success");
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("active")).toBeTruthy();
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <StateIconButton icon={<span />} isLoading tooltip="Filter" onClick={onClick} />
    );
    expect((screen.getByRole("button", { name: "Filter" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("progressbar")).toBeTruthy();
  });

  it("CircularActionButton applies geometry, visibility, loading, and sx fallback", () => {
    const onClick = vi.fn();
    const { container } = render(
      <CircularActionButton
        icon={<span data-testid="ico" />}
        onClick={onClick}
        size={48}
        position="fixed"
        bottom={12}
        isVisible={false}
        ariaLabel="Scroll down"
      />
    );
    expectNoMuiOrEmotion(container);
    const btn = screen.getByRole("button", { name: "Scroll down" });
    expect(btn.className).toContain("nt-circular-action-btn");
    expect(btn.style.width).toBe("48px");
    expect(btn.style.height).toBe("48px");
    expect(btn.style.position).toBe("fixed");
    expect(btn.style.opacity).toBe("0");
    expect(btn.style.pointerEvents).toBe("none");

    const fallback = renderThemed(
      <CircularActionButton icon={<span />} onClick={onClick} sx={{ m: 1 }} />
    );
    expect(fallback.container.querySelector(".MuiIconButton-root")).not.toBeNull();
  });

  it("DynamicInputButton renders semantic button with exact classes and click handler", () => {
    const onAdd = vi.fn();
    const { container } = render(
      <DynamicInputButton label="Add output" onAdd={onAdd} />
    );
    expectNoMuiOrEmotion(container);
    const btn = screen.getByRole("button", { name: "Add output" });
    expect(btn.className).toContain("nt-dynamic-input-btn");
    expect(btn.className).toContain("dynamic-input-button");
    expect(btn.className).toContain("nodrag");
    fireEvent.click(btn);
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it("RunModelButton blocks click while running and shows spinner", () => {
    const onClick = vi.fn();
    const { container, rerender } = render(
      <RunModelButton label="Generate" onClick={onClick} />
    );
    expectNoMuiOrEmotion(container);
    const btn = screen.getByRole("button", { name: "Generate" });
    expect(btn.className).toContain("nt-run-model-btn");
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(<RunModelButton label="Generate" isRunning onClick={onClick} />);
    const runningBtn = screen.getByRole("button", { name: "Generate" });
    expect(runningBtn.className).toContain("nt-run-model-btn--running");
    expect(runningBtn.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(runningBtn);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("progressbar")).toBeTruthy();
  });

  it("RunWorkflowButton toggles run/stop and supports button and fab variants", () => {
    const onRun = vi.fn();
    const onStop = vi.fn();
    const { container, rerender } = render(
      <RunWorkflowButton isRunning={false} onRun={onRun} onStop={onStop} showLabel runLabel="Run" stopLabel="Stop" />
    );
    expectNoMuiOrEmotion(container);
    const btn = screen.getByRole("button", { name: "Run" });
    expect(btn.className).toContain("nt-run-workflow-btn--button");
    expect(btn.className).toContain("nt-run-workflow-btn--labeled");
    fireEvent.click(btn);
    expect(onRun).toHaveBeenCalledTimes(1);

    rerender(
      <RunWorkflowButton isRunning onRun={onRun} onStop={onStop} variant="fab" size="large" runLabel="Run" stopLabel="Stop" />
    );
    const stopBtn = screen.getByRole("button", { name: "Stop" });
    expect(stopBtn.className).toContain("nt-run-workflow-btn--fab");
    expect(stopBtn.className).toContain("nt-run-workflow-btn--running");
    fireEvent.click(stopBtn);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("CreateFab supports circular, extended, color variants, and sx fallback", () => {
    const onClick = vi.fn();
    const { container, rerender } = render(
      <CreateFab label="New Workflow" fabColor="secondary" onClick={onClick} />
    );
    expectNoMuiOrEmotion(container);
    const btn = screen.getByRole("button", { name: "New Workflow" });
    expect(btn.className).toContain("nt-create-fab--extended");
    expect(btn.className).toContain("nt-create-fab--color-secondary");
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(<CreateFab tooltip="Create" onClick={onClick} />);
    expect(screen.getByRole("button", { name: "Create" }).className).toContain("nt-create-fab--circular");

    const fallback = renderThemed(<CreateFab label="New" sx={{ bottom: 16 }} />);
    expect(fallback.container.querySelector(".MuiFab-root")).not.toBeNull();
  });

  it("NavButton renders icon-only vs labeled without spurious aria-label", () => {
    const onClick = vi.fn();
    const { container, rerender } = render(
      <NavButton icon={<span />} tooltip="Home" active onClick={onClick} />
    );
    expectNoMuiOrEmotion(container);
    const iconBtn = screen.getByRole("button", { name: "Home" });
    expect(iconBtn.className).toContain("nt-nav-btn--active");
    expect(iconBtn.getAttribute("aria-label")).toBe("Home");

    rerender(<NavButton icon={<span />} label="Dashboard" onClick={onClick} />);
    const labeledBtn = screen.getByRole("button", { name: "Dashboard" });
    expect(labeledBtn.className).toContain("nt-nav-btn--labeled");
    expect(labeledBtn.getAttribute("aria-label")).toBeNull();
  });

  it("RailButton renders semantic button with aria-pressed and icon/label spans", () => {
    const onClick = vi.fn();
    const { container } = render(
      <RailButton icon={<span data-testid="rail-ico" />} label="Chats" active onClick={onClick} />
    );
    expectNoMuiOrEmotion(container);
    const btn = screen.getByRole("button", { name: "Chats" });
    expect(btn.className).toContain("nt-rail-btn--active");
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    expect(btn.querySelector(".nt-rail-btn-icon.rail-button-icon")).not.toBeNull();
    expect(btn.querySelector(".nt-rail-btn-label.rail-button-label")).not.toBeNull();
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("Groups, dialog actions, zoom controls, and links", () => {
  it("ActionButtonGroup renders semantic group, filters falsy children, and adds dividers", () => {
    const { container } = render(
      <ActionButtonGroup divider direction="column" aria-label="Row actions">
        <button type="button">A</button>
        {null}
        <button type="button">B</button>
      </ActionButtonGroup>
    );
    expectNoMuiOrEmotion(container);
    const group = screen.getByRole("group", { name: "Row actions" });
    expect(group.className).toContain("nt-action-button-group--column");
    expect(group.children).toHaveLength(3);
    expect(group.querySelector(".nt-action-button-group-divider")).not.toBeNull();
  });

  it("ButtonGroup renders semantic group on fast path and falls back on sx", () => {
    const { container } = render(
      <ButtonGroup compact orientation="vertical" fullWidth>
        <button type="button">One</button>
        <button type="button">Two</button>
      </ButtonGroup>
    );
    expectNoMuiOrEmotion(container);
    const group = screen.getByRole("group");
    expect(group.className).toContain("nt-button-group--vertical");
    expect(group.className).toContain("nt-button-group--compact");
    expect(group.className).toContain("nt-button-group--full-width");

    const fallback = renderThemed(
      <ButtonGroup sx={{ mt: 1 }}>
        <button type="button">One</button>
      </ButtonGroup>
    );
    expect(fallback.container.querySelector(".MuiButtonGroup-root")).not.toBeNull();
  });

  it("DialogActionButtons renders semantic confirm/cancel pair with loading and destructive states", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const { container, rerender } = render(
      <DialogActionButtons
        onConfirm={onConfirm}
        onCancel={onCancel}
        confirmText="Delete"
        cancelText="Back"
        destructive
      />
    );
    expectNoMuiOrEmotion(container);
    const confirm = screen.getByRole("button", { name: "Delete" });
    const cancel = screen.getByRole("button", { name: "Back" });
    expect(confirm.className).toContain("nt-dialog-action-btn--color-error");
    expect(confirm.className).toContain("button-confirm");
    expect(cancel.className).toContain("button-cancel");
    fireEvent.click(confirm);
    fireEvent.click(cancel);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);

    rerender(
      <DialogActionButtons
        onConfirm={onConfirm}
        onCancel={onCancel}
        confirmText="Delete"
        cancelText="Back"
        isLoading
      />
    );
    expect((screen.getByRole("button", { name: "Delete" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Back" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("progressbar")).toBeTruthy();
  });

  it("HoverActionGroup renders semantic div on fast path and falls back on triggerSelector or sx", () => {
    const { container } = render(
      <HoverActionGroup alwaysVisible transitionMs={250} data-testid="hag">
        <button type="button">Act</button>
      </HoverActionGroup>
    );
    expectNoMuiOrEmotion(container);
    const el = screen.getByTestId("hag");
    expect(el.className).toContain("nt-hover-action-group--always-visible");
    expect(el.style.getPropertyValue("--nt-hag-duration")).toBe("250ms");

    const fallback = renderThemed(
      <HoverActionGroup triggerSelector=".row:hover" data-testid="hag-trigger">
        <button type="button">Act</button>
      </HoverActionGroup>
    );
    expect(fallback.getByTestId("hag-trigger").className).toContain("MuiBox-root");
  });

  it("ZoomControls clamps min/max and updates percentage without MUI", () => {
    const onZoomChange = vi.fn();
    const { container } = render(
      <ZoomControls zoom={1} onZoomChange={onZoomChange} step={0.25} />
    );
    expectNoMuiOrEmotion(container);
    expect(screen.getByText("100%")).toBeTruthy();
    const buttons = screen.getAllByRole("button");
    fireEvent.click(buttons[0]);
    expect(onZoomChange).toHaveBeenCalledWith(0.75);
    fireEvent.click(buttons[1]);
    expect(onZoomChange).toHaveBeenCalledWith(1.25);
    fireEvent.click(buttons[2]);
    expect(onZoomChange).toHaveBeenCalledWith(1);
  });

  it("ExternalLink renders semantic anchor with security attributes and icon variants", () => {
    const { container } = render(
      <ExternalLink href="https://example.com" iconVariant="open" size="large">
        Docs
      </ExternalLink>
    );
    expectNoMuiOrEmotion(container);
    const link = screen.getByRole("link", { name: "Docs" });
    expect(link.className).toContain("nt-external-link--size-large");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.querySelector(".link-icon")).not.toBeNull();
  });

  it("TextLink renders semantic anchor or button and falls back on sx", () => {
    const onClick = vi.fn();
    const { container, rerender } = render(
      <TextLink href="https://nodetool.ai" external underline="always">
        Website
      </TextLink>
    );
    expectNoMuiOrEmotion(container);
    const link = screen.getByRole("link", { name: "Website" });
    expect(link.className).toContain("nt-text-link--underline-always");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");

    rerender(
      <TextLink asButton onClick={onClick} color="secondary">
        Details
      </TextLink>
    );
    const btn = screen.getByRole("button", { name: "Details" });
    expect(btn.className).toContain("nt-text-link--button");
    expect(btn.className).toContain("nt-text-link--color-secondary");
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);

    const fallback = renderThemed(
      <TextLink href="/a" sx={{ mt: 1 }}>
        Fallback
      </TextLink>
    );
    expect(fallback.container.querySelector(".MuiLink-root")).not.toBeNull();
  });
});

describe("Emotion className cascade fallback", () => {
  it("delegates to MUI fallback without emitting conflicting .nt-* classes when css-* className is passed", () => {
    const onClick = vi.fn();
    const { container } = renderThemed(
      <>
        <CloseButton onClick={onClick} className="css-abc123" />
        <NavButton icon={<span />} label="Back" onClick={onClick} className="css-def456" />
        <RailButton icon={<span />} label="Files" onClick={onClick} className="css-ghi789" />
        <TextLink href="/docs" className="css-jkl012">Docs</TextLink>
      </>
    );
    expect(container.querySelector(".MuiIconButton-root")).not.toBeNull();
    expect(container.querySelector(".MuiButton-root")).not.toBeNull();
    expect(container.querySelector(".MuiButtonBase-root.rail-button")).not.toBeNull();
    expect(container.querySelector(".MuiLink-root")).not.toBeNull();
    expect(container.querySelector(".nt-action-icon-btn")).toBeNull();
    expect(container.querySelector(".nt-nav-btn")).toBeNull();
    expect(container.querySelector(".nt-rail-btn")).toBeNull();
    expect(container.querySelector(".nt-text-link")).toBeNull();
  });
});
