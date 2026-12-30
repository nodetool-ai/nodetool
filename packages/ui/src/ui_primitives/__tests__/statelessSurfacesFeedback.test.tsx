// @vitest-environment jsdom
import React, { createRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ThemeRoot } from "../ThemeRoot.js";
import ThemeNodetool from "../../themes/ThemeNodetool.js";
import { Surface } from "../Surface.js";
import { Card, CardActions, CardBody, CardHeader } from "../Card.js";
import { Chip } from "../Chip.js";
import { StatusDot } from "../StatusDot.js";
import { Toolbar, ToolbarDivider, ToolbarGroup } from "../Toolbar.js";
import { EmptyState } from "../EmptyState.js";
import { LoadingSpinner } from "../LoadingSpinner.js";
import { ProgressBar } from "../ProgressBar.js";
import { SPACING } from "../spacing.js";

const i18n = createInstance();

beforeAll(async () => {
  await i18n.init({
    lng: "en",
    resources: {
      en: {
        translation: {
          "i18n-next85.uiPrimitives.emptyState.empty.title": "Nothing here yet",
          "i18n-next85.uiPrimitives.emptyState.empty.description":
            "Get started by creating your first item.",
          "i18n-next85.uiPrimitives.emptyState.error.title": "Something went wrong",
          "i18n-next85.uiPrimitives.emptyState.error.description":
            "An error occurred. Please try again.",
          "i18n-next91.loadingSpinner.loading": "Loading",
          "i18n-next91.progressBar.progress": "Progress"
        }
      }
    }
  });
});

afterEach(cleanup);

function renderUi(ui: React.ReactElement) {
  return render(
    <I18nextProvider i18n={i18n}>
      <ThemeRoot theme={ThemeNodetool}>{ui}</ThemeRoot>
    </I18nextProvider>
  );
}

describe("Wave 2.5 stateless surface and feedback primitives", () => {
  describe("Surface", () => {
    it("renders pure semantic HTML without MUI Paper when no sx or Emotion class is passed", () => {
      const ref = createRef<HTMLDivElement>();
      const { container } = renderUi(
        <Surface
          ref={ref}
          bordered
          elevation={2}
          rounded="large"
          background="transparent"
          padding={SPACING.md}
          className="custom-surface"
          style={{ opacity: 0.9 }}
        >
          <span>Surface body</span>
        </Surface>
      );

      const el = ref.current;
      expect(el).toBeInstanceOf(HTMLDivElement);
      expect(el?.className).toContain("nt-surface");
      expect(el?.className).toContain("nt-surface--bordered");
      expect(el?.className).toContain("nt-surface--elevation-2");
      expect(el?.className).toContain("nt-surface--rounded-large");
      expect(el?.className).toContain("nt-surface--bg-transparent");
      expect(el?.className).toContain("nt-surface--padded");
      expect(el?.className).toContain("custom-surface");
      expect(el?.style.padding).toBe("");
      expect(el?.style.getPropertyValue("--nt-surface-padding")).toBe("8px");
      expect(el?.style.opacity).toBe("0.9");
      expect(container.querySelector(".MuiPaper-root")).toBeNull();
    });

    it("supports polymorphic component on the fast path", () => {
      const { container } = renderUi(
        <Surface component="section" data-testid="sec">
          Content
        </Surface>
      );
      expect(screen.getByTestId("sec").tagName).toBe("SECTION");
      expect(container.querySelector(".MuiPaper-root")).toBeNull();
    });

    it("delegates to MUI Paper when sx or Emotion className is passed", () => {
      const { container: sxContainer } = renderUi(
        <Surface sx={{ p: SPACING.md }}>SX surface</Surface>
      );
      expect(sxContainer.querySelector(".MuiPaper-root")).not.toBeNull();
      expect(sxContainer.querySelector(".nt-surface")).toBeNull();

      const { container: emotionContainer } = renderUi(
        <Surface className="css-abc123">Emotion surface</Surface>
      );
      expect(emotionContainer.querySelector(".MuiPaper-root")).not.toBeNull();
      expect(emotionContainer.querySelector(".nt-surface")).toBeNull();
    });
  });

  describe("Card, CardHeader, CardBody, CardActions", () => {
    it("renders pure semantic HTML for Card and subcomponents on the fast path", () => {
      const ref = createRef<HTMLDivElement>();
      const { container } = renderUi(
        <Card ref={ref} variant="inline" tone="info" className="proposal-card">
          <CardHeader title="Proposal" subtitle="Awaiting review" divided />
          <CardBody>Details</CardBody>
          <CardActions>
            <button type="button">Approve</button>
          </CardActions>
        </Card>
      );

      expect(ref.current).toBeInstanceOf(HTMLDivElement);
      expect(ref.current?.className).toContain("nt-card");
      expect(ref.current?.className).toContain("nt-card--inline");
      expect(ref.current?.className).toContain("nt-card--tone-info");
      expect(ref.current?.className).toContain("nt-card--padding-none");
      expect(ref.current?.className).toContain("nt-card--radius-lg");
      expect(container.querySelector(".nt-card-header--divided")).not.toBeNull();
      expect(container.querySelector(".nt-card-body")).not.toBeNull();
      expect(container.querySelector(".nt-card-actions")).not.toBeNull();
      expect(container.querySelector(".MuiBox-root")).toBeNull();
    });

    it("supports elevated shadow variables, clickable keyboard activation, and numeric padding", async () => {
      const user = userEvent.setup();
      const onClick = vi.fn();
      renderUi(
        <Card
          variant="elevated"
          elevation={6}
          padding={3}
          clickable
          onClick={onClick}
          data-testid="elev-card"
        >
          Click me
        </Card>
      );

      const card = screen.getByTestId("elev-card");
      expect(card.getAttribute("role")).toBe("button");
      expect(card.getAttribute("tabindex")).toBe("0");
      expect(card.className).toContain("nt-card--padded");
      expect(card.style.padding).toBe("");
      expect(card.style.getPropertyValue("--nt-card-padding")).toBe("12px");
      expect(card.style.getPropertyValue("--nt-card-elev-y")).toBe("6px");
      expect(card.style.getPropertyValue("--nt-card-elev-blur")).toBe("12px");

      card.focus();
      await user.keyboard("{Enter}");
      await user.keyboard(" ");
      expect(onClick).toHaveBeenCalledTimes(2);
    });

    it("delegates to MUI Box when sx, MUI system props, or Emotion className is passed", () => {
      const { container: sxContainer } = renderUi(
        <Card sx={{ maxWidth: 300 }}>SX card</Card>
      );
      expect(sxContainer.querySelector(".MuiBox-root")).not.toBeNull();
      expect(sxContainer.querySelector(".nt-card")).toBeNull();

      const { container: sysContainer } = renderUi(
        <Card mt={2}>System prop card</Card>
      );
      expect(sysContainer.querySelector(".MuiBox-root")).not.toBeNull();
      expect(sysContainer.querySelector(".nt-card")).toBeNull();

      const { container: emoContainer } = renderUi(
        <Card className="css-9x1a">Emotion card</Card>
      );
      expect(emoContainer.querySelector(".MuiBox-root")).not.toBeNull();
      expect(emoContainer.querySelector(".nt-card")).toBeNull();
    });
  });

  describe("Chip", () => {
    it("renders semantic HTML without MuiChip on the fast path", () => {
      const ref = createRef<HTMLDivElement>();
      const { container } = renderUi(
        <Chip ref={ref} label="v1.2" compact color="info" />
      );

      expect(ref.current).toBeInstanceOf(HTMLDivElement);
      expect(ref.current?.className).toContain("nt-chip");
      expect(ref.current?.className).toContain("nt-chip--outlined");
      expect(ref.current?.className).toContain("nt-chip--tone-info");
      expect(ref.current?.className).toContain("nt-chip--size-small");
      expect(ref.current?.getAttribute("data-nt-tone")).toBe("info");
      expect(ref.current?.getAttribute("data-nt-size")).toBe("small");
      expect(container.querySelector(".MuiChip-root")).toBeNull();
      expect(screen.getByText("v1.2").className).toContain("nt-chip-label");
    });

    it("handles active toggle semantics, keyboard activation, and delete without propagation", async () => {
      const user = userEvent.setup();
      const onClick = vi.fn();
      const onDelete = vi.fn();

      const { container } = renderUi(
        <Chip
          label="Images"
          active
          onClick={onClick}
          onDelete={onDelete}
          icon={<span data-testid="chip-ico" aria-hidden="true">*</span>}
        />
      );

      const chip = screen.getByRole("button", { name: "Images" });
      expect(chip.getAttribute("aria-pressed")).toBe("true");
      expect(chip.className).toContain("nt-chip--tone-primary");
      expect(chip.className).toContain("nt-chip--active");
      expect(screen.getByTestId("chip-ico").className).toContain("nt-chip-icon");

      // Keyboard click activation
      chip.focus();
      await user.keyboard("{Enter}");
      await user.keyboard(" ");
      expect(onClick).toHaveBeenCalledTimes(2);

      // Delete via icon click does not bubble to onClick
      const delIcon = container.querySelector(".nt-chip-delete-icon");
      expect(delIcon).not.toBeNull();
      await user.click(delIcon!);
      expect(onDelete).toHaveBeenCalledTimes(1);
      expect(onClick).toHaveBeenCalledTimes(2);

      // Delete via Backspace/Delete key
      chip.focus();
      fireEvent.keyDown(chip, { key: "Backspace" });
      fireEvent.keyUp(chip, { key: "Backspace" });
      expect(onDelete).toHaveBeenCalledTimes(2);
    });

    it("suppresses click and delete handlers when disabled", async () => {
      const onClick = vi.fn();
      const onDelete = vi.fn();
      const { container } = renderUi(
        <Chip label="Locked" disabled onClick={onClick} onDelete={onDelete} />
      );

      const chip = screen.getByRole("button", { name: "Locked" });
      expect(chip.getAttribute("aria-disabled")).toBe("true");
      expect(chip.getAttribute("tabindex")).toBe("-1");
      fireEvent.click(chip);
      const delIcon = container.querySelector(".nt-chip-delete-icon");
      expect(delIcon).not.toBeNull();
      fireEvent.click(delIcon!);
      expect(onClick).not.toHaveBeenCalled();
      expect(onDelete).not.toHaveBeenCalled();
    });

    it("keeps unselected active chip neutral and does not mark static chip as pressed", () => {
      const { rerender } = renderUi(
        <Chip label="Errors" color="error" active={false} onClick={vi.fn()} />
      );
      const toggle = screen.getByRole("button", { name: "Errors" });
      expect(toggle.getAttribute("aria-pressed")).toBe("false");
      expect(toggle.getAttribute("data-nt-tone")).toBe("default");

      rerender(
        <I18nextProvider i18n={i18n}>
          <ThemeRoot theme={ThemeNodetool}>
            <Chip label="Done" color="success" active accent="var(--nt-color-success)" />
          </ThemeRoot>
        </I18nextProvider>
      );
      const staticChip = screen.getByText("Done").closest(".nt-chip") as HTMLElement;
      expect(staticChip.getAttribute("aria-pressed")).toBeNull();
      expect(staticChip.getAttribute("role")).toBeNull();
      expect(staticChip.getAttribute("data-nt-tone")).toBe("success");
      expect(staticChip.style.getPropertyValue("--nt-chip-accent")).toBe(
        "var(--nt-color-success)"
      );
    });

    it("delegates to MUI Chip when sx or Emotion className is passed", () => {
      const { container: sxContainer } = renderUi(
        <Chip label="Styled" sx={{ maxWidth: 120 }} />
      );
      expect(sxContainer.querySelector(".MuiChip-root")).not.toBeNull();
      expect(sxContainer.querySelector(".nt-chip")).toBeNull();

      const { container: emoContainer } = renderUi(
        <Chip label="Emotion" className="css-chip1" />
      );
      expect(emoContainer.querySelector(".MuiChip-root")).not.toBeNull();
      expect(emoContainer.querySelector(".nt-chip")).toBeNull();
    });
  });

  describe("StatusDot", () => {
    it("renders semantic span with ARIA semantics and classes on the fast path", () => {
      const ref = createRef<HTMLSpanElement>();
      const { container, rerender } = renderUi(
        <StatusDot ref={ref} tone="error" />
      );

      expect(ref.current?.tagName).toBe("SPAN");
      expect(ref.current?.getAttribute("aria-hidden")).toBe("true");
      expect(ref.current?.getAttribute("role")).toBeNull();
      expect(ref.current?.className).toContain("nt-status-dot");
      expect(ref.current?.className).toContain("nt-status-dot--small");
      expect(ref.current?.className).toContain("nt-status-dot--tone-error");
      expect(container.querySelector(".MuiBox-root")).toBeNull();

      rerender(
        <I18nextProvider i18n={i18n}>
          <ThemeRoot theme={ThemeNodetool}>
            <StatusDot tone="warning" size="medium" pulse label="Unsaved changes" />
          </ThemeRoot>
        </I18nextProvider>
      );
      const img = screen.getByRole("img", { name: "Unsaved changes" });
      expect(img.getAttribute("aria-hidden")).toBeNull();
      expect(img.className).toContain("nt-status-dot--medium");
      expect(img.className).toContain("nt-status-dot--pulse");
    });

    it("delegates to MUI Box when sx or Emotion className is passed", () => {
      const { container } = renderUi(
        <StatusDot tone="info" sx={{ ml: SPACING.xs }} />
      );
      expect(container.querySelector(".MuiBox-root")).not.toBeNull();
      expect(container.querySelector(".nt-status-dot")).toBeNull();
    });
  });

  describe("Toolbar, ToolbarGroup, ToolbarDivider", () => {
    it("renders semantic HTML without MUI Box on the fast path", () => {
      const ref = createRef<HTMLDivElement>();
      const { container } = renderUi(
        <Toolbar ref={ref} component="header" position="bottom" density="compact">
          <ToolbarGroup data-testid="grp">
            <button type="button">Undo</button>
          </ToolbarGroup>
          <ToolbarDivider />
          <button type="button">Redo</button>
        </Toolbar>
      );

      expect(ref.current?.tagName).toBe("HEADER");
      expect(ref.current?.className).toContain("nt-toolbar");
      expect(ref.current?.className).toContain("nt-toolbar--density-compact");
      expect(ref.current?.className).toContain("nt-toolbar--bordered-top");
      expect(screen.getByTestId("grp").className).toContain("nt-toolbar-group");
      const sep = screen.getByRole("separator");
      expect(sep.getAttribute("aria-orientation")).toBe("vertical");
      expect(sep.className).toContain("nt-toolbar-divider");
      expect(container.querySelector(".MuiBox-root")).toBeNull();
    });

    it("delegates to MUI Box when sx or Emotion className is passed", () => {
      const { container: sxContainer } = renderUi(
        <Toolbar sx={{ px: 0 }}>Bar</Toolbar>
      );
      expect(sxContainer.querySelector(".MuiBox-root")).not.toBeNull();
      expect(sxContainer.querySelector(".nt-toolbar")).toBeNull();

      const { container: emoContainer } = renderUi(
        <Toolbar className="css-bar123">Bar</Toolbar>
      );
      expect(emoContainer.querySelector(".MuiBox-root")).not.toBeNull();
      expect(emoContainer.querySelector(".nt-toolbar")).toBeNull();
    });
  });

  describe("EmptyState", () => {
    it("renders semantic HTML with framework-free SVG icons and heading levels", async () => {
      const user = userEvent.setup();
      const onAction = vi.fn();
      const { container, rerender } = renderUi(
        <EmptyState size="medium" actionText="Create" onAction={onAction} />
      );

      const status = screen.getByRole("status");
      expect(status.getAttribute("aria-live")).toBe("polite");
      expect(status.className).toContain("nt-empty-state");
      expect(status.className).toContain("empty-state");
      expect(container.querySelector(".MuiBox-root")).toBeNull();
      expect(container.querySelector(".MuiTypography-root")).toBeNull();
      expect(container.querySelector(".MuiButton-root")).toBeNull();
      expect(container.querySelector(".MuiSvgIcon-root")).toBeNull();
      expect(container.querySelector("svg.nt-icon.empty-icon")).not.toBeNull();
      expect(screen.getByText("Nothing here yet").tagName).toBe("H6");

      await user.click(screen.getByRole("button", { name: "Create" }));
      expect(onAction).toHaveBeenCalledOnce();

      rerender(
        <I18nextProvider i18n={i18n}>
          <ThemeRoot theme={ThemeNodetool}>
            <EmptyState size="small" title="Small empty" />
          </ThemeRoot>
        </I18nextProvider>
      );
      expect(screen.getByText("Small empty").tagName).toBe("P");
      expect(
        screen.queryByText("Get started by creating your first item.")
      ).toBeNull();

      rerender(
        <I18nextProvider i18n={i18n}>
          <ThemeRoot theme={ThemeNodetool}>
            <EmptyState size="large" variant="error" />
          </ThemeRoot>
        </I18nextProvider>
      );
      expect(screen.getByText("Something went wrong").tagName).toBe("H5");
    });

    it("delegates to MUI fallback when Emotion className is passed", () => {
      const { container } = renderUi(
        <EmptyState className="css-empty1" title="Fallback" />
      );
      expect(container.querySelector(".MuiBox-root")).not.toBeNull();
      expect(container.querySelector(".nt-empty-state")).toBeNull();
    });
  });

  describe("LoadingSpinner", () => {
    it("renders semantic SVG progressbar ring and status wrapper without MUI", () => {
      const { container } = renderUi(
        <LoadingSpinner size="large" text="Loading models" color="secondary" />
      );

      const status = screen.getByRole("status");
      expect(status.getAttribute("aria-live")).toBe("polite");
      expect(status.getAttribute("aria-label")).toBe("Loading models");
      expect(status.className).toContain("nt-loading-spinner");
      expect(status.className).toContain("loading-spinner");
      expect(container.querySelector(".MuiCircularProgress-root")).toBeNull();

      const ring = screen.getByRole("progressbar");
      expect(ring.className).toContain("nt-spinner-ring--color-secondary");
      expect(ring.style.width).toBe("48px");
      expect(ring.style.height).toBe("48px");
      expect(container.querySelector("circle")?.getAttribute("stroke-width")).toBe("3.6");
      expect(screen.getByText("Loading models").className).toContain("loading-text");
    });

    it("renders inline icon-sized ring with heavier stroke and no status wrapper", () => {
      const { container } = renderUi(
        <LoadingSpinner inline size={14} color="inherit" />
      );

      expect(screen.queryByRole("status")).toBeNull();
      const ring = screen.getByRole("progressbar");
      expect(ring.style.width).toBe("14px");
      expect(ring.style.height).toBe("14px");
      expect(ring.className).toContain("nt-spinner-ring--color-inherit");
      expect(container.querySelector("circle")?.getAttribute("stroke-width")).toBe("5");
    });

    it("delegates to MUI CircularProgress when Emotion className is passed", () => {
      const { container } = renderUi(
        <LoadingSpinner inline className="css-spin1" />
      );
      expect(container.querySelector(".MuiCircularProgress-root")).not.toBeNull();
      expect(container.querySelector(".nt-spinner-ring")).toBeNull();
    });
  });

  describe("ProgressBar", () => {
    it("renders semantic determinate progressbar with ARIA attributes and accent tint", () => {
      const { container } = renderUi(
        <ProgressBar value={40} label="Uploading clip.mp4" accent="#ff0000" />
      );

      const bar = screen.getByRole("progressbar", { name: "Uploading clip.mp4" });
      expect(bar.getAttribute("aria-valuenow")).toBe("40");
      expect(bar.getAttribute("aria-valuemin")).toBe("0");
      expect(bar.getAttribute("aria-valuemax")).toBe("100");
      expect(bar.className).toContain("nt-progress-track--medium");
      expect(bar.style.backgroundColor).toBe("rgba(255, 0, 0, 0.16)");
      expect(container.querySelector(".MuiLinearProgress-root")).toBeNull();
      expect(screen.getByText("40%")).toBeDefined();

      const fill = container.querySelector(".nt-progress-bar") as HTMLElement;
      expect(fill.style.transform).toBe("translateX(-60%)");
      expect(fill.style.backgroundColor).toBe("rgb(255, 0, 0)");
    });

    it("renders indeterminate and buffer modes accurately", () => {
      const { container, rerender } = renderUi(
        <ProgressBar
          value={0}
          showValue={false}
          size="small"
          progressVariant="indeterminate"
        />
      );

      const indeterminate = screen.getByRole("progressbar");
      expect(indeterminate.getAttribute("aria-valuenow")).toBeNull();
      expect(indeterminate.className).toContain("nt-progress-track--small");
      expect(container.querySelector(".nt-progress-bar1--indeterminate")).not.toBeNull();
      expect(container.querySelector(".nt-progress-bar2--indeterminate")).not.toBeNull();

      rerender(
        <I18nextProvider i18n={i18n}>
          <ThemeRoot theme={ThemeNodetool}>
            <ProgressBar
              value={30}
              valueBuffer={70}
              progressVariant="buffer"
              color="success"
            />
          </ThemeRoot>
        </I18nextProvider>
      );
      const buffer = screen.getByRole("progressbar");
      expect(buffer.getAttribute("aria-valuenow")).toBe("30");
      expect(buffer.className).toContain("nt-progress-track--color-success");
      expect(container.querySelector(".nt-progress-dashed")).not.toBeNull();
      const bar2 = container.querySelector(".nt-progress-bar2--buffer") as HTMLElement;
      expect(bar2.style.transform).toBe("translateX(-30%)");
    });

    it("delegates to MUI LinearProgress when sx or Emotion className is passed", () => {
      const { container: sxContainer } = renderUi(
        <ProgressBar value={50} sx={{ borderRadius: 0 }} />
      );
      expect(sxContainer.querySelector(".MuiLinearProgress-root")).not.toBeNull();
      expect(sxContainer.querySelector(".nt-progress-track")).toBeNull();

      const { container: emoContainer } = renderUi(
        <ProgressBar value={50} className="css-prog1" />
      );
      expect(emoContainer.querySelector(".MuiLinearProgress-root")).not.toBeNull();
      expect(emoContainer.querySelector(".nt-progress-track")).toBeNull();
    });
  });
});
