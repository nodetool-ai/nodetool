/**
 * @vitest-environment jsdom
 */
import React, { forwardRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import {
  Box,
  FlexColumn,
  MuiThemeRoot,
  NT_SX_CACHE_KEY,
  Popover,
  Text,
  resetNtSxCacheForTests,
  withMuiSx
} from "../src/index.js";
import { ThemeNodetool, createNodetoolTheme } from "../src/themes/index.js";

function collectNtSxStyleText(): string {
  return Array.from(
    document.head.querySelectorAll<HTMLStyleElement>(
      `style[data-emotion^="${NT_SX_CACHE_KEY}"]`
    )
  )
    .map((el) => el.textContent ?? "")
    .join("\n");
}

function collectMuiEmotionStyleText(): string {
  return Array.from(
    document.head.querySelectorAll<HTMLStyleElement>('style[data-emotion^="css"]')
  )
    .map((el) => el.textContent ?? "")
    .join("\n");
}

const PlainDiv = forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  function PlainDiv(props, ref) {
    return <div ref={ref} {...props} />;
  }
);

const WrappedDiv = withMuiSx(PlainDiv, "PlainDiv");

afterEach(() => {
  cleanup();
  resetNtSxCacheForTests();
});

describe("withMuiSx & @layer nt.overrides emission", () => {
  it("emits zero style tags and zero nt-sx classes when sx is omitted", () => {
    render(
      <WrappedDiv data-testid="bare" className="nt-custom">
        hello
      </WrappedDiv>
    );
    const el = screen.getByTestId("bare");
    expect(el.className).toBe("nt-custom");
    expect(collectNtSxStyleText()).toBe("");
  });

  it("emits genuine top-level @layer nt.overrides rules (never nested inside @layer mui)", () => {
    render(
      <MuiThemeRoot theme={ThemeNodetool} injectGlobalBaseline={false}>
        <WrappedDiv
          data-testid="styled"
          className="nt-base"
          sx={(theme) => ({
            p: 2,
            color: theme.palette.text.secondary,
            "&:hover": { opacity: 0.8 }
          })}
        >
          styled
        </WrappedDiv>
      </MuiThemeRoot>
    );

    const el = screen.getByTestId("styled");
    expect(el.className).toContain("nt-base");
    const sxClass = el.className
      .split(/\s+/)
      .find((name) => name.startsWith(`${NT_SX_CACHE_KEY}-`));
    expect(sxClass).toBeDefined();

    const ntSxCss = collectNtSxStyleText();
    expect(ntSxCss).toContain(`@layer nt.overrides{.${sxClass}{`);
    expect(ntSxCss).toContain(`.${sxClass}:hover{opacity:0.8;}`);
    expect(ntSxCss).not.toContain("@layer mui");

    // Ensure the rule did NOT leak into MUI's @layer mui Emotion cache
    expect(collectMuiEmotionStyleText()).not.toContain(sxClass!);

    // Canonical @layer order style sits first in <head> with nt.overrides last
    const firstHeadChild = document.head.firstElementChild;
    expect(firstHeadChild?.getAttribute("data-nodetool-layers")).toBe("true");
    expect(firstHeadChild?.textContent).toContain(
      "mui, nt.tokens, nt.stage, nt.components, nt.editors, nt.overrides;"
    );
  });

  it("handles array sx with callbacks and falsy entries", () => {
    const active = false;
    render(
      <MuiThemeRoot theme={ThemeNodetool} injectGlobalBaseline={false}>
        <WrappedDiv
          data-testid="arr"
          sx={[
            false,
            undefined,
            active && { display: "none" },
            { width: "100%" },
            (theme) => ({ gap: theme.spacing(1) })
          ]}
        />
      </MuiThemeRoot>
    );

    const el = screen.getByTestId("arr");
    const sxClass = el.className
      .split(/\s+/)
      .find((name) => name.startsWith(`${NT_SX_CACHE_KEY}-`));
    expect(sxClass).toBeDefined();
    expect(collectNtSxStyleText()).toContain(`@layer nt.overrides{.${sxClass}{`);
    expect(collectNtSxStyleText()).toContain("width:100%");
  });
});

describe("wrappedPrimitives system props, typography colors, and overlay slots", () => {
  it("compiles Box and FlexColumn MUI system shorthand props without leaking DOM attributes", () => {
    render(
      <MuiThemeRoot theme={ThemeNodetool} injectGlobalBaseline={false}>
        <Box
          data-testid="box"
          p={2}
          mt={1}
          bgcolor="background.paper"
          display="flex"
          width="100%"
        />
        <FlexColumn
          data-testid="col"
          gap={2}
          mt={3}
          minWidth={0}
          sx={{ position: "relative" }}
        />
      </MuiThemeRoot>
    );

    const box = screen.getByTestId("box");
    expect(box.getAttribute("p")).toBeNull();
    expect(box.getAttribute("mt")).toBeNull();
    expect(box.getAttribute("bgcolor")).toBeNull();
    expect(box.getAttribute("display")).toBeNull();
    expect(box.className).toContain("nt-box");
    expect(box.className).toContain(`${NT_SX_CACHE_KEY}-`);

    const col = screen.getByTestId("col");
    expect(col.getAttribute("mt")).toBeNull();
    expect(col.getAttribute("minWidth")).toBeNull();
    expect(col.className).toContain("nt-flex-column");
    expect(col.className).toContain(`${NT_SX_CACHE_KEY}-`);
    expect(collectNtSxStyleText()).toContain("position:relative");
  });

  it("resolves dotted MUI palette colors on Text into @layer nt.overrides", () => {
    render(
      <MuiThemeRoot theme={ThemeNodetool} injectGlobalBaseline={false}>
        <Text data-testid="txt" color="text.secondary">
          note
        </Text>
      </MuiThemeRoot>
    );
    const el = screen.getByTestId("txt");
    expect(el.className).toContain(`${NT_SX_CACHE_KEY}-`);
    expect(el.style.getPropertyValue("--nt-text-color")).toBe("");
    expect(collectNtSxStyleText()).not.toContain("color:text.secondary");
  });

  it("applies Popover paperSx as a top-level @layer nt.overrides class on the popup", () => {
    render(
      <MuiThemeRoot theme={ThemeNodetool} injectGlobalBaseline={false}>
        <Popover open anchorEl={document.body} paperSx={{ borderRadius: 0 }}>
          popover body
        </Popover>
      </MuiThemeRoot>
    );
    const popup = document.querySelector<HTMLElement>(".nt-popover-popup");
    expect(popup).not.toBeNull();
    const sxClass = popup!.className
      .split(/\s+/)
      .find((name) => name.startsWith(`${NT_SX_CACHE_KEY}-`));
    expect(sxClass).toBeDefined();
    expect(collectNtSxStyleText()).toContain(`@layer nt.overrides{.${sxClass}{border-radius:0;}}`);
  });

  it("syncs data-nt-text-size and data-nt-contrast from createNodetoolTheme in MuiThemeRoot", () => {
    const softLarge = createNodetoolTheme("large", "soft");
    render(
      <MuiThemeRoot theme={softLarge} injectGlobalBaseline={false}>
        <span>content</span>
      </MuiThemeRoot>
    );
    expect(document.documentElement.getAttribute("data-nt-text-size")).toBe("large");
    expect(document.documentElement.getAttribute("data-nt-contrast")).toBe("soft");
  });
});
