// @vitest-environment jsdom
import React, { createRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ThemeRoot } from "../ThemeRoot.js";
import ThemeNodetool from "../../themes/ThemeNodetool.js";
import { FolderOutlinedIcon } from "../../icons.js";
import { AlertBanner } from "../AlertBanner.js";
import { AutoGrid } from "../AutoGrid.js";
import { Breadcrumbs } from "../Breadcrumbs.js";
import { Code } from "../Code.js";
import { CodeBlock } from "../CodeBlock.js";
import { ConflictBanner } from "../ConflictBanner.js";
import { Container } from "../Container.js";
import { CountBadge } from "../CountBadge.js";
import { DataTable } from "../DataTable.js";
import { DocsHelpLink } from "../DocsHelpLink.js";
import { FieldError } from "../FieldError.js";
import { FormField } from "../FormField.js";
import { FormGrid } from "../FormGrid.js";
import { FormSection } from "../FormSection.js";
import { HighlightText } from "../HighlightText.js";
import { ListGroup, ListItemRow } from "../ListGroup.js";
import { LogView } from "../LogView.js";
import { Overlay } from "../Overlay.js";
import { PageHeader } from "../PageHeader.js";
import { PageLayout } from "../PageLayout.js";
import { Panel } from "../Panel.js";
import { PanelHeader } from "../PanelHeader.js";
import { SectionHeader } from "../SectionHeader.js";
import { SelectableListItem } from "../SelectableListItem.js";
import { ShimmerText } from "../ShimmerText.js";
import { ShortcutHint } from "../ShortcutHint.js";
import { Skeleton } from "../Skeleton.js";
import { SkipLinks } from "../SkipLinks.js";
import { StatCard } from "../StatCard.js";
import { StatusIndicator } from "../StatusIndicator.js";
import { StatusPill } from "../StatusPill.js";
import { ThinkingIndicator } from "../ThinkingIndicator.js";
import { TreeRow } from "../TreeRow.js";
import { TruncatedText } from "../TruncatedText.js";
import { VirtualList, type VirtualListHandle } from "../VirtualList.js";

const i18n = createInstance();

beforeAll(async () => {
  await i18n.init({
    lng: "en",
    resources: {
      en: {
        translation: {
          "i18n-next86.skipLinks.navigationLabel": "Skip links",
          "i18n-next86.skipLinks.mainContent": "Skip to main content",
          "i18n-next88.breadcrumbs.label": "Breadcrumb",
          "i18n-next88.conflictBanner.summary_one": "1 external conflict",
          "i18n-next88.conflictBanner.summary_other": "{{count}} external conflicts",
          "i18n-next88.conflictBanner.accept": "Accept",
          "i18n-next88.conflictBanner.discard": "Discard",
          "i18n-next88.conflictBanner.viewDiff": "View diff",
          "i18n-next88.conflictBanner.hideDiff": "Hide diff",
          "i18n-next88.conflictBanner.viewExternalValue": "View external value",
          "i18n-next88.conflictBanner.hideExternalValue": "Hide external value",
          "i18n-next88.conflictBanner.yourEdit": "Your edit",
          "i18n-next88.conflictBanner.external": "External",
          "i18n-next92.countBadge.notificationNew": "{{count}} notifications",
          "i18n-next92.countBadge.notificationMax": "More than {{max}} notifications",
          "i18n-next96.uiPrimitives.logView.noOutputYet": "No output yet.",
          "i18n-next96.uiPrimitives.pageHeader.documentation": "Documentation",
          "i18n-next96.uiPrimitives.panelHeader.close": "Close",
          "i18n-next96.uiPrimitives.panelHeader.help": "Help"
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

describe("Wave 6B Part 3 composite layout, data, banner, badge, and feedback primitives", () => {
  describe("AlertBanner & ConflictBanner", () => {
    it("renders semantic alert without MUI Alert on fast path and handles dismiss", async () => {
      const user = userEvent.setup();
      const onClose = vi.fn();
      const ref = createRef<HTMLDivElement>();

      const { container } = renderUi(
        <AlertBanner
          ref={ref}
          severity="warning"
          variant="outlined"
          title="Disk low"
          compact
          onClose={onClose}
        >
          Free up space soon.
        </AlertBanner>
      );

      expect(ref.current).toBeInstanceOf(HTMLDivElement);
      expect(ref.current?.getAttribute("role")).toBe("alert");
      expect(ref.current?.className).toContain("nt-alert");
      expect(ref.current?.className).toContain("nt-alert--warning");
      expect(ref.current?.className).toContain("nt-alert--outlined");
      expect(ref.current?.className).toContain("nt-alert--compact");
      expect(container.querySelector(".MuiAlert-root")).toBeNull();
      expect(screen.getByText("Disk low")).toBeTruthy();

      await user.click(screen.getByRole("button", { name: "Close" }));
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("falls back to MUI Alert without .nt-alert when sx is passed", () => {
      const { container } = renderUi(
        <AlertBanner severity="error" sx={{ mt: 2 }}>
          Failed
        </AlertBanner>
      );
      expect(container.querySelector(".MuiAlert-root")).not.toBeNull();
      expect(container.querySelector(".nt-alert")).toBeNull();
    });

    it("renders ConflictBanner without MUI and toggles two-pane diff", async () => {
      const user = userEvent.setup();
      const onAccept = vi.fn();
      const onDiscard = vi.fn();
      const ref = createRef<HTMLDivElement>();

      const { container } = renderUi(
        <ConflictBanner
          ref={ref}
          conflicts={[
            {
              unitId: "u1",
              label: "script.js",
              draftDetail: "const a = 1;",
              detail: "const a = 2;"
            }
          ]}
          onAccept={onAccept}
          onDiscard={onDiscard}
        />
      );

      expect(ref.current?.getAttribute("role")).toBe("alert");
      expect(container.querySelector(".MuiAlert-root")).toBeNull();
      await user.click(screen.getByRole("button", { name: "View diff" }));
      expect(screen.getByText("const a = 1;")).toBeTruthy();
      expect(screen.getByText("const a = 2;")).toBeTruthy();
      await user.click(screen.getByRole("button", { name: "Accept" }));
      await user.click(screen.getByRole("button", { name: "Discard" }));
      expect(onAccept).toHaveBeenCalledWith("u1");
      expect(onDiscard).toHaveBeenCalledWith("u1");
    });
  });

  describe("AutoGrid, Container, FormGrid, FormSection, FormField, FieldError, Overlay", () => {
    it("renders AutoGrid without MUI on fast path and falls back on sx", () => {
      const ref = createRef<HTMLDivElement>();
      const { container } = renderUi(
        <AutoGrid ref={ref} minItemWidth={180} fill="fit" role="list" aria-label="Items">
          <div>A</div>
        </AutoGrid>
      );
      expect(ref.current?.className).toContain("nt-auto-grid--fit");
      expect(ref.current?.style.getPropertyValue("--nt-auto-grid-min")).toBe("180px");
      expect(container.querySelector(".MuiBox-root")).toBeNull();

      const { container: sxC } = renderUi(
        <AutoGrid sx={{ p: 2 }}>
          <div>B</div>
        </AutoGrid>
      );
      expect(sxC.querySelector(".MuiBox-root")).not.toBeNull();
      expect(sxC.querySelector(".nt-auto-grid")).toBeNull();
    });

    it("renders Container without MUI on fast path with preset and breakpoint maxWidth", () => {
      const ref = createRef<HTMLDivElement>();
      const { container } = renderUi(
        <Container ref={ref} padding="comfortable" scrollable centered maxWidth="lg">
          Body
        </Container>
      );
      expect(ref.current?.className).toContain("nt-container--pad-comfortable");
      expect(ref.current?.className).toContain("nt-container--scrollable");
      expect(ref.current?.className).toContain("nt-container--centered");
      expect(ref.current?.style.maxWidth).toBe("1200px");
      expect(container.querySelector(".MuiBox-root")).toBeNull();
    });

    it("renders FormGrid, FormSection, FormField, and FieldError without MUI on fast path", () => {
      const { container } = renderUi(
        <FormGrid>
          <FormSection label="General">
            <FormField label="Name" htmlFor="name-input" required error="Required field">
              <input id="name-input" />
            </FormField>
            <FormField label="Bio" helperText="Optional bio" direction="row" labelWidth={100}>
              <input />
            </FormField>
            <FieldError alert id="standalone-err">
              Bad value
            </FieldError>
          </FormSection>
        </FormGrid>
      );

      expect(container.querySelector(".MuiBox-root")).toBeNull();
      expect(container.querySelector(".MuiTypography-root")).toBeNull();
      expect(container.querySelector(".nt-form-grid--stack-860")).not.toBeNull();
      expect(container.querySelector(".nt-form-section__label")?.textContent).toBe("General");
      expect(screen.getByText("Required field").className).toContain("nt-field-error");
      expect(screen.getByText("Optional bio").className).toContain("nt-form-field__helper");
      expect(screen.getByRole("alert").textContent).toBe("Bad value");
    });

    it("renders Overlay on fast path, respects open=false, and stops propagation on child clicks", () => {
      const onClose = vi.fn();
      const { container, rerender } = renderUi(
        <Overlay open opacity={0.7} blur={4} centered onClose={onClose} data-testid="ov">
          <button type="button">Inside</button>
        </Overlay>
      );
      expect(container.querySelector(".MuiBox-root")).toBeNull();
      const ov = screen.getByTestId("ov");
      expect(ov.className).toContain("nt-overlay--centered");
      expect(ov.style.getPropertyValue("--nt-overlay-opacity")).toBe("0.7");
      expect(ov.style.getPropertyValue("--nt-overlay-blur")).toBe("blur(4px)");

      fireEvent.click(screen.getByRole("button", { name: "Inside" }));
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.click(ov);
      expect(onClose).toHaveBeenCalledTimes(1);

      rerender(
        <I18nextProvider i18n={i18n}>
          <ThemeRoot theme={ThemeNodetool}>
            <Overlay open={false}>Hidden</Overlay>
          </ThemeRoot>
        </I18nextProvider>
      );
      expect(screen.queryByText("Hidden")).toBeNull();
    });
  });

  describe("Breadcrumbs, DocsHelpLink, SkipLinks", () => {
    it("renders semantic nav/ol Breadcrumbs, supports navigation and maxItems collapse", async () => {
      const user = userEvent.setup();
      const onNavigate = vi.fn();
      const { container } = renderUi(
        <Breadcrumbs
          items={[
            { label: "Home", path: "/" },
            { label: "Projects", path: "/projects" },
            { label: "Alpha", path: "/projects/alpha" },
            { label: "Current", path: "/projects/alpha/current" }
          ]}
          showHomeIcon
          showFolderIcons
          maxItems={2}
          onNavigate={onNavigate}
        />
      );

      expect(container.querySelector(".MuiBreadcrumbs-root")).toBeNull();
      expect(container.querySelector("nav ol")).not.toBeNull();
      expect(screen.queryByText("Projects")).toBeNull();

      await user.click(screen.getByRole("button", { name: "Show path" }));
      expect(screen.getByText("Projects")).toBeTruthy();

      await user.click(screen.getByRole("link", { name: "Projects" }));
      expect(onNavigate).toHaveBeenCalledWith({ label: "Projects", path: "/projects" }, 1);
      expect(screen.getByText("Current").getAttribute("aria-current")).toBe("page");
    });

    it("renders DocsHelpLink without MUI IconButton and stops click propagation", () => {
      const parentClick = vi.fn();
      const { container } = renderUi(
        <div onClick={parentClick}>
          <DocsHelpLink topic="workflows" label="Workflows" variant="icon" />
          <DocsHelpLink topic="workflows" label="Workflows" variant="label" />
        </div>
      );
      expect(container.querySelector(".MuiIconButton-root")).toBeNull();
      const links = screen.getAllByRole("link", { name: "Workflows documentation" });
      expect(links).toHaveLength(2);
      fireEvent.click(links[0]);
      expect(parentClick).not.toHaveBeenCalled();
    });

    it("renders SkipLinks with semantic nav and #main-content anchor", () => {
      const { container } = renderUi(<SkipLinks />);
      expect(container.querySelector("nav.nt-skip-links")).not.toBeNull();
      const link = screen.getByRole("link", { name: "Skip to main content" });
      expect(link.getAttribute("href")).toBe("#main-content");
    });
  });

  describe("Code, CodeBlock, LogView, DataTable, ListGroup, SelectableListItem, TreeRow, VirtualList", () => {
    it("renders Code, CodeBlock, and LogView without MUI on fast path", () => {
      const { container } = renderUi(
        <div>
          <Code>npm test</Code>
          <CodeBlock language="ts" copyable tone="error" wrap={false}>
            {"const x = 1;"}
          </CodeBlock>
          <LogView
            lines={["plain", { text: "boom", level: "error" }]}
            copyable
          />
        </div>
      );

      expect(container.querySelector(".MuiBox-root")).toBeNull();
      expect(container.querySelector("code.nt-code")?.textContent).toBe("npm test");
      expect(container.querySelector("pre.nt-code-block__pre--error")).not.toBeNull();
      expect(screen.getByRole("log")).toBeTruthy();
      expect(screen.getByText("boom").getAttribute("data-level")).toBe("error");
    });

    it("renders DataTable with semantic table and keyboard row navigation", async () => {
      const user = userEvent.setup();
      const onRowClick = vi.fn();
      const rows = [
        { id: "1", name: "Alpha" },
        { id: "2", name: "Beta" }
      ];

      const { container } = renderUi(
        <DataTable
          columns={[{ key: "name", label: "Name", align: "left" }]}
          rows={rows}
          rowKey="id"
          compact
          bordered
          striped
          stickyHeader
          onRowClick={onRowClick}
        />
      );

      expect(container.querySelector(".MuiTable-root")).toBeNull();
      const bodyRows = container.querySelectorAll("tbody tr");
      expect(bodyRows).toHaveLength(2);

      (bodyRows[0] as HTMLElement).focus();
      await user.keyboard("{Enter}");
      expect(onRowClick).toHaveBeenCalledWith(rows[0], 0);

      await user.keyboard("{ArrowDown}");
      expect(document.activeElement).toBe(bodyRows[1]);
      await user.keyboard(" ");
      expect(onRowClick).toHaveBeenCalledWith(rows[1], 1);
    });

    it("renders ListGroup & ListItemRow without MUI and handles disabled semantics", async () => {
      const user = userEvent.setup();
      const onClick = vi.fn();
      const { container } = renderUi(
        <ListGroup compact flush>
          <ListItemRow primary="Enabled" secondary="Desc" onClick={onClick} selected />
          <ListItemRow primary="Disabled" onClick={onClick} disabled />
        </ListGroup>
      );

      expect(container.querySelector(".MuiList-root")).toBeNull();
      const enabledBtn = screen.getByRole("button", { name: /Enabled/ });
      const disabledBtn = screen.getByRole("button", { name: "Disabled" });
      expect(disabledBtn.getAttribute("aria-disabled")).toBe("true");
      expect(disabledBtn.getAttribute("tabindex")).toBe("-1");

      await user.click(enabledBtn);
      expect(onClick).toHaveBeenCalledTimes(1);
    });

    it("renders SelectableListItem and TreeRow without MUI with keyboard activation and indent", async () => {
      const user = userEvent.setup();
      const onSelect = vi.fn();
      const { container } = renderUi(
        <div>
          <SelectableListItem selected onClick={onSelect} data-testid="sli">
            Item A
          </SelectableListItem>
          <TreeRow depth={2} selected interactive component="button" type="button" data-testid="tree">
            Node
          </TreeRow>
        </div>
      );

      expect(container.querySelector(".MuiBox-root")).toBeNull();
      const sli = screen.getByTestId("sli");
      expect(sli.getAttribute("aria-pressed")).toBe("true");
      sli.focus();
      await user.keyboard("{Enter}");
      expect(onSelect).toHaveBeenCalledTimes(1);

      const tree = screen.getByTestId("tree");
      expect(tree.tagName).toBe("BUTTON");
      expect(tree.className).toContain("nt-tree-row--selected");
      expect(tree.style.getPropertyValue("--nt-tree-row-pl")).toBe("24px");
    });

    it("renders VirtualList on Base UI ScrollArea and exposes handle", () => {
      const ref = createRef<VirtualListHandle>();
      const { container } = renderUi(
        <VirtualList
          ref={ref}
          items={["a", "b", "c"]}
          estimateSize={32}
          ariaLabel="Sample list"
          renderItem={(item) => <div>{item}</div>}
        />
      );
      expect(container.querySelector(".MuiBox-root")).toBeNull();
      expect(screen.getByRole("list", { name: "Sample list" })).toBeTruthy();
      expect(ref.current?.getScrollElement()).toBeInstanceOf(HTMLDivElement);
    });
  });

  describe("PageHeader, PageLayout, Panel, PanelHeader, SectionHeader", () => {
    it("renders PageLayout, PageHeader, Panel, PanelHeader, and SectionHeader without MUI on fast path", async () => {
      const user = userEvent.setup();
      const onToggle = vi.fn();
      const { container } = renderUi(
        <PageLayout title="Models" subtitle="Manage local models" icon={<FolderOutlinedIcon />}>
          <SectionHeader title="Installed" count={2} subtitle="Ready to run" size="small" />
          <Panel
            title="Settings"
            subtitle="Panel desc"
            collapsible
            collapsed={false}
            onToggleCollapse={onToggle}
            footer={<span>Footer</span>}
          >
            Body
          </Panel>
          <PanelHeader title="Inspector" count={4} divider />
        </PageLayout>
      );

      expect(container.querySelector(".MuiBox-root")).toBeNull();
      expect(container.querySelector(".MuiTypography-root")).toBeNull();
      expect(screen.getByRole("heading", { level: 1, name: "Models" })).toBeTruthy();
      expect(screen.getByText("Installed")).toBeTruthy();
      expect(screen.getByText("Footer")).toBeTruthy();
      expect(screen.getByText("Inspector")).toBeTruthy();

      const collapseBtn = screen.getByRole("button", { name: /Collapse/i });
      expect(collapseBtn.getAttribute("aria-controls")).toMatch(/^panel-content-/);
      await user.click(collapseBtn);
      expect(onToggle).toHaveBeenCalledTimes(1);
    });

    it("renders standalone PageHeader bar variant and falls back cleanly on sx", () => {
      const { container } = renderUi(
        <PageHeader title="Costs" subtitle="Spend" variant="bar" truncateTitle />
      );
      expect(container.querySelector("header.nt-page-header--bar")).not.toBeNull();
      expect(container.querySelector(".MuiBox-root")).toBeNull();

      const { container: sxC } = renderUi(
        <PageHeader title="Plain" variant="plain" sx={{ p: 2 }} />
      );
      expect(sxC.querySelector(".MuiBox-root")).not.toBeNull();
      expect(sxC.querySelector(".nt-page-header")).toBeNull();
    });
  });

  describe("CountBadge, HighlightText, ShimmerText, ShortcutHint, Skeleton, StatCard, StatusIndicator, StatusPill, ThinkingIndicator, TruncatedText", () => {
    it("renders CountBadge standalone and anchored without MUI Badge", () => {
      const { container } = renderUi(
        <div>
          <CountBadge count={5} />
          <CountBadge count={120} max={99} color="primary">
            <button type="button">Inbox</button>
          </CountBadge>
        </div>
      );
      expect(container.querySelector(".MuiBadge-root")).toBeNull();
      expect(screen.getByText("5").className).toContain("nt-count-badge-pill");
      expect(screen.getByText("99+").className).toContain("nt-count-badge__badge");
    });

    it("renders HighlightText inline and as bullet list without Emotion", () => {
      const { container } = renderUi(
        <div>
          <HighlightText text="Hello World" query="World" matchStyle="underline" />
          <HighlightText text={"Line one\nLine two"} query="two" isBulletList />
        </div>
      );
      expect(container.querySelectorAll(".nt-highlight-text__match")).toHaveLength(2);
      expect(container.querySelector("ul.nt-highlight-text--list")).not.toBeNull();
    });

    it("renders ShimmerText, ThinkingIndicator, and Skeleton with pure CSS classes", () => {
      const { container } = renderUi(
        <div>
          <ShimmerText>Loading…</ShimmerText>
          <ThinkingIndicator label="Thinking" size={16} announce />
          <Skeleton preset="avatar" animation="wave" />
          <Skeleton preset="text" />
        </div>
      );

      expect(container.querySelector(".MuiSkeleton-root")).toBeNull();
      expect(container.querySelector(".nt-shimmer-text")).not.toBeNull();
      expect(screen.getByRole("status")).toBeTruthy();
      expect(container.querySelectorAll(".nt-thinking-indicator__cell")).toHaveLength(7);
      expect(container.querySelector(".nt-skeleton--circular.nt-skeleton--wave")).not.toBeNull();
      expect(container.querySelector(".nt-skeleton--text.nt-skeleton--pulse")).not.toBeNull();
    });

    it("renders ShortcutHint with semantic <kbd> elements", () => {
      const { container } = renderUi(<ShortcutHint shortcut={["meta", "enter"]} size="medium" />);
      expect(container.querySelector(".MuiBox-root")).toBeNull();
      const kbds = container.querySelectorAll("kbd.nt-shortcut-hint__key");
      expect(kbds).toHaveLength(2);
      expect(kbds[0].textContent).toBe("⌘");
      expect(kbds[1].textContent).toBe("↵");
    });

    it("renders StatCard, StatusIndicator, StatusPill, and TruncatedText without MUI", () => {
      const { container } = renderUi(
        <div>
          <StatCard
            label="Total spend"
            value="$12"
            decimal=".40"
            icon={FolderOutlinedIcon}
            hint="This month"
          />
          <StatCard label="Count" value={4} layout="plain" />
          <StatusIndicator status="running" label="Running" pulse filledIcon />
          <StatusPill tone="rendering" accent="#7c3aed" data-testid="pill">
            Rendering
          </StatusPill>
          <TruncatedText maxLines={2} variant="body2" showTooltip>
            A very long description
          </TruncatedText>
        </div>
      );

      expect(container.querySelector(".MuiBox-root")).toBeNull();
      expect(container.querySelector(".MuiTypography-root")).toBeNull();
      expect(screen.getByText("Total spend")).toBeTruthy();
      expect(screen.getByText(".40")).toBeTruthy();
      expect(container.querySelector(".nt-status-indicator--pulse")).not.toBeNull();
      const pill = screen.getByTestId("pill");
      expect(pill.className).toContain("nt-status-pill--custom-accent");
      expect(pill.style.getPropertyValue("--nt-status-pill-border")).toBe("#7c3aed");
      expect(container.querySelector(".nt-truncated-text--clamp")).not.toBeNull();
    });
  });
});
