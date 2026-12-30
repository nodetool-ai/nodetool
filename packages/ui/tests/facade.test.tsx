// @vitest-environment jsdom
import React, { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider, createTheme } from "@mui/material/styles";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as rootUi from "../src/index.js";
import {
  DEFAULT_TEXT_SIZE,
  EditorThemeScope,
  ThemeNodetool,
  ThemeRoot,
  createNodetoolTheme,
  normalizeMediaQuery,
  useBreakpointDown,
  useColorScheme,
  useDrawPalette,
  useMediaQuery,
  type DrawPalette,
  type SvgIconProps
} from "../src/index.js";
import { withAlpha } from "../src/tokens.js";
import { useTheme as useLegacyTheme, type SxProps, type Theme } from "../src/legacy.js";
import {
  AddIcon,
  CloseIcon,
  DeleteIcon,
  DeleteOutlineIcon,
  FlipIcon,
  FolderOutlinedIcon,
  PlayArrowIcon,
  createIcon,
  type IconComponent
} from "../src/icons.js";

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove("dark", "light");
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("@nodetool-ai/ui/legacy facade isolation", () => {
  it("exports useTheme, Theme, and SxProps on /legacy and not useTheme on root", () => {
    expect("useTheme" in rootUi).toBe(false);
    expect(typeof useLegacyTheme).toBe("function");

    let resolvedTheme: Theme | null = null;
    const sampleSx: SxProps = { display: "flex" };
    expect(sampleSx).toBeDefined();

    function LegacyProbe() {
      resolvedTheme = useLegacyTheme();
      return <div data-testid="legacy-probe" />;
    }

    render(
      <ThemeRoot theme={ThemeNodetool}>
        <LegacyProbe />
      </ThemeRoot>
    );
    expect(resolvedTheme).not.toBeNull();
    expect(resolvedTheme!.vars).toBeDefined();
    // UI-OPUS-20: /legacy exports NodeTool theme module augmentations (`theme.rounded`).
    expect(resolvedTheme!.rounded.md).toBe("6px");
  });
});

describe("withAlpha (@nodetool-ai/ui/tokens)", () => {
  it("applies opacity to hex, rgb/rgba, hsl/hsla, and CSS var colors without MUI", () => {
    expect(withAlpha("#0A0B0D", 0.42)).toBe("rgba(10, 11, 13, 0.42)");
    expect(withAlpha("#fff", 0.5)).toBe("rgba(255, 255, 255, 0.5)");
    expect(withAlpha("#11223380", 0.25)).toBe("rgba(17, 34, 51, 0.25)");
    expect(withAlpha("rgb(10, 20, 30)", 0.3)).toBe("rgba(10, 20, 30, 0.3)");
    expect(withAlpha("rgba(10, 20, 30, 0.9)", 0.1)).toBe("rgba(10, 20, 30, 0.1)");
    expect(withAlpha("rgb(10 20 30 / 80%)", 0.4)).toBe("rgba(10, 20, 30, 0.4)");
    expect(withAlpha("hsl(210, 50%, 40%)", 0.6)).toBe("hsla(210, 50%, 40%, 0.6)");
    expect(withAlpha("var(--nt-color-primary)", 0.25)).toBe(
      "color-mix(in srgb, var(--nt-color-primary) 25%, transparent)"
    );
  });

  it("clamps out-of-range and non-finite opacity values to [0, 1]", () => {
    expect(withAlpha("#000000", -0.5)).toBe("rgba(0, 0, 0, 0)");
    expect(withAlpha("#000000", 2.5)).toBe("rgba(0, 0, 0, 1)");
    expect(withAlpha("#000000", Number.NaN)).toBe("rgba(0, 0, 0, 0)");
  });
});

describe("useMediaQuery and useBreakpointDown", () => {
  it("strips leading @media prefix per OPUS-10", () => {
    expect(normalizeMediaQuery("@media (max-width: 599.95px)")).toBe("(max-width: 599.95px)");
    expect(normalizeMediaQuery("  @MEDIA   (min-width: 900px) ")).toBe("(min-width: 900px)");
    expect(normalizeMediaQuery("(max-width: 899.95px)")).toBe("(max-width: 899.95px)");
  });

  it("subscribes to matchMedia changes and matches TOKEN_BREAKPOINTS thresholds", () => {
    const queriesReceived: string[] = [];
    const listenersByQuery = new Map<string, Set<(e: MediaQueryListEvent) => void>>();
    const stateByQuery = new Map<string, boolean>([
      ["(max-width: 599.95px)", false],
      ["(max-width: 899.95px)", true]
    ]);

    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn((q: string) => {
        queriesReceived.push(q);
        let set = listenersByQuery.get(q);
        if (!set) {
          set = new Set();
          listenersByQuery.set(q, set);
        }
        return {
          media: q,
          get matches() {
            return stateByQuery.get(q) ?? false;
          },
          addEventListener: (_type: string, cb: (e: MediaQueryListEvent) => void) => {
            set.add(cb);
          },
          removeEventListener: (_type: string, cb: (e: MediaQueryListEvent) => void) => {
            set.delete(cb);
          },
          addListener: (cb: (e: MediaQueryListEvent) => void) => {
            set.add(cb);
          },
          removeListener: (cb: (e: MediaQueryListEvent) => void) => {
            set.delete(cb);
          }
        };
      })
    });

    function Probe() {
      const isSm = useBreakpointDown("sm");
      const isMd = useBreakpointDown("md");
      const prefixed = useMediaQuery("@media (max-width: 599.95px)");
      return (
        <div
          data-testid="bp-probe"
          data-sm={String(isSm)}
          data-md={String(isMd)}
          data-prefixed={String(prefixed)}
        />
      );
    }

    render(<Probe />);
    const el = screen.getByTestId("bp-probe");
    expect(el.getAttribute("data-sm")).toBe("false");
    expect(el.getAttribute("data-md")).toBe("true");
    expect(el.getAttribute("data-prefixed")).toBe("false");
    expect(queriesReceived.every((q) => !q.startsWith("@media"))).toBe(true);

    act(() => {
      stateByQuery.set("(max-width: 599.95px)", true);
      for (const cb of listenersByQuery.get("(max-width: 599.95px)") ?? []) {
        cb({ matches: true, media: "(max-width: 599.95px)" } as MediaQueryListEvent);
      }
    });

    expect(el.getAttribute("data-sm")).toBe("true");
    expect(el.getAttribute("data-prefixed")).toBe("true");
  });
});

describe("useColorScheme and useDrawPalette", () => {
  it("returns memoized literal colors, stable useColorScheme reference, updates on mode switch, and avoids getComputedStyle (UI-OPUS-19)", () => {
    const computedStyleSpy = vi.spyOn(window, "getComputedStyle");
    const observedPalettes: DrawPalette[] = [];
    const observedSchemes: ReturnType<typeof useColorScheme>[] = [];

    function PaletteProbe() {
      const [tick, setTick] = useState(0);
      const scheme = useColorScheme();
      const { mode, setMode } = scheme;
      const palette = useDrawPalette();
      observedPalettes.push(palette);
      observedSchemes.push(scheme);
      return (
        <div>
          <span data-testid="mode">{mode ?? "none"}</span>
          <span data-testid="draw-bg">{palette.bg}</span>
          <span data-testid="draw-success">{palette.success}</span>
          <span data-testid="tick">{tick}</span>
          <button type="button" onClick={() => setTick((t) => t + 1)}>
            rerender
          </button>
          <button type="button" onClick={() => setMode("light")}>
            switch-light
          </button>
        </div>
      );
    }

    render(
      <ThemeRoot theme={ThemeNodetool}>
        <PaletteProbe />
      </ThemeRoot>
    );

    const first = observedPalettes[observedPalettes.length - 1];
    const firstScheme = observedSchemes[observedSchemes.length - 1];
    expect(first.mode).toBe("dark");
    expect(first.bg).toBe("#08090A");
    expect(first.success).toBe("#50FA7B");
    expect(first.bg.startsWith("var(")).toBe(false);
    expect(first.trackColors).toHaveLength(6);

    // Unrelated re-render keeps the exact memoized DrawPalette and useColorScheme object references.
    fireEvent.click(screen.getByText("rerender"));
    const afterTick = observedPalettes[observedPalettes.length - 1];
    const afterTickScheme = observedSchemes[observedSchemes.length - 1];
    expect(afterTick).toBe(first);
    expect(afterTickScheme).toBe(firstScheme);

    // Switching scheme updates the literal draw palette cleanly.
    fireEvent.click(screen.getByText("switch-light"));
    const afterLight = observedPalettes[observedPalettes.length - 1];
    expect(afterLight.mode).toBe("light");
    expect(afterLight.bg).toBe("#F5F5F6");
    expect(afterLight.success).toBe("#16A34A");
    expect(afterLight).not.toBe(first);

    expect(computedStyleSpy).not.toHaveBeenCalled();
  });

  it("reflects soft-contrast themes and standalone DOM class switches", async () => {
    const softTheme = createNodetoolTheme(DEFAULT_TEXT_SIZE, "soft");
    let softBg = "";
    function SoftProbe() {
      softBg = useDrawPalette().bg;
      return null;
    }

    const { unmount } = render(
      <ThemeRoot theme={softTheme}>
        <SoftProbe />
      </ThemeRoot>
    );
    expect(softBg).toBe("#1C1E22");
    unmount();

    // Standalone (no ThemeProvider): tracks document.documentElement class mutations.
    document.documentElement.classList.add("dark");
    function StandaloneProbe() {
      const palette = useDrawPalette();
      return <span data-testid="standalone-mode">{palette.mode}</span>;
    }
    render(<StandaloneProbe />);
    expect(screen.getByTestId("standalone-mode").textContent).toBe("dark");

    await act(async () => {
      document.documentElement.classList.remove("dark");
      document.documentElement.classList.add("light");
      await Promise.resolve();
    });
    expect(screen.getByTestId("standalone-mode").textContent).toBe("light");
  });
});

describe("EditorThemeScope (OPUS-6)", () => {
  it("provides a standalone ThemeRoot fallback without CssBaseline resets when unmounted", () => {
    let resolvedTheme: Theme | null = null;
    function ThemeProbe() {
      resolvedTheme = useLegacyTheme();
      return <div data-testid="scoped-child">Scoped</div>;
    }

    render(
      <EditorThemeScope>
        <ThemeProbe />
      </EditorThemeScope>
    );

    expect(screen.getByTestId("scoped-child")).toBeDefined();
    expect(resolvedTheme).not.toBeNull();
    expect(resolvedTheme!.vars).toBeDefined();
  });

  it("reuses an enclosing ThemeRoot theme instead of mounting a duplicate provider", () => {
    const softTheme = createNodetoolTheme(DEFAULT_TEXT_SIZE, "soft");
    let innerBg = "";
    function InnerProbe() {
      innerBg = useDrawPalette().bg;
      return null;
    }

    render(
      <ThemeRoot theme={softTheme}>
        <EditorThemeScope>
          <InnerProbe />
        </EditorThemeScope>
      </ThemeRoot>
    );

    // Must inherit the enclosing soft theme rather than resetting to default ThemeNodetool.
    expect(innerBg).toBe("#1C1E22");
  });

  it("mounts ThemeRoot when wrapped in a foreign MUI ThemeProvider lacking NodeTool theme contract (UI-OPUS-13)", () => {
    const foreignTheme = createTheme({ cssVariables: true });
    let resolvedRoundedMd: string | undefined;
    function ForeignProbe() {
      const t = useLegacyTheme();
      resolvedRoundedMd = t.rounded?.md;
      return null;
    }

    render(
      <ThemeProvider theme={foreignTheme}>
        <EditorThemeScope>
          <ForeignProbe />
        </EditorThemeScope>
      </ThemeProvider>
    );

    expect(resolvedRoundedMd).toBe("6px");
  });
});

describe("@nodetool-ai/ui/icons registry", () => {
  it("renders framework-free SVG icons with size, tone, color, accessibility, and restricted sx compatibility", () => {
    const asIconComponent: IconComponent = PlayArrowIcon;
    expect(asIconComponent).toBe(PlayArrowIcon);
    // Compile-time guard (UI-OPUS-16): unsupported function / nested selector sx is a type error.
    // @ts-expect-error function sx callbacks are rejected at compile time
    const _badFnSx: React.ComponentProps<typeof AddIcon>["sx"] = () => ({ color: "red" });
    // @ts-expect-error nested selectors are rejected at compile time
    const _badNestedSx: React.ComponentProps<typeof AddIcon>["sx"] = { "&:hover": { color: "red" } };
    expect(_badFnSx).toBeDefined();
    expect(_badNestedSx).toBeDefined();
    // SvgIconProps remains exported on root for transitional consumers.
    const _svgPropsCheck: SvgIconProps = { fontSize: "small" };
    expect(_svgPropsCheck.fontSize).toBe("small");

    const CustomStar = createIcon(<path d="M12 2L15 9L22 9L16 14L18 21L12 17L6 21L8 14L2 9L9 9Z" />, "CustomStarIcon");

    const { container } = render(
      <div>
        <AddIcon data-testid="icon-add" size="sm" tone="primary" />
        <PlayArrowIcon data-testid="icon-play" fontSize="large" color="warning" />
        <DeleteOutlineIcon data-testid="icon-delete" titleAccess="Delete clip" />
        <CloseIcon data-testid="icon-close" aria-label="Close panel" htmlColor="#ff0000" />
        <FlipIcon data-testid="icon-flip" sx={{ transform: "rotate(90deg)", mr: 1, color: "text.secondary" }} />
        <FolderOutlinedIcon data-testid="icon-folder" sx={{ fontSize: 16, flexShrink: 0 }} />
        <DeleteIcon data-testid="icon-role-delete" />
        <CustomStar data-testid="icon-custom" size="xs" />
        <AddIcon size="sm" />
      </div>
    );

    const addSvg = screen.getByTestId("icon-add");
    expect(addSvg.tagName.toLowerCase()).toBe("svg");
    expect(addSvg.getAttribute("class")).toContain("nt-icon");
    expect(addSvg.getAttribute("class")).toContain("nt-icon--sm");
    expect(addSvg.getAttribute("class")).toContain("nt-icon--tone-primary");
    expect(addSvg.getAttribute("aria-hidden")).toBe("true");
    expect(addSvg.querySelector("path")).not.toBeNull();

    const playSvg = screen.getByTestId("icon-play");
    expect(playSvg.getAttribute("class")).toContain("nt-icon--lg");
    expect(playSvg.getAttribute("class")).toContain("nt-icon--tone-warning");

    const deleteSvg = screen.getByTestId("icon-delete");
    expect(deleteSvg.getAttribute("role")).toBe("img");
    expect(deleteSvg.getAttribute("aria-hidden")).toBeNull();
    expect(deleteSvg.querySelector("title")?.textContent).toBe("Delete clip");

    const closeSvg = screen.getByTestId("icon-close");
    expect(closeSvg.getAttribute("role")).toBe("img");
    expect(closeSvg.getAttribute("aria-label")).toBe("Close panel");
    expect((closeSvg as unknown as SVGSVGElement).style.color).toBe("rgb(255, 0, 0)");

    const flipSvg = screen.getByTestId("icon-flip") as unknown as SVGSVGElement;
    expect(flipSvg.style.transform).toBe("rotate(90deg)");
    expect(flipSvg.style.marginRight).toBe("4px");
    expect(flipSvg.style.color).toBe("var(--nt-color-text-secondary)");

    const folderSvg = screen.getByTestId("icon-folder") as unknown as SVGSVGElement;
    expect(folderSvg.style.fontSize).toBe("16px");
    expect(folderSvg.style.flexShrink).toBe("0");

    const customSvg = screen.getByTestId("icon-custom");
    expect(customSvg.getAttribute("class")).toContain("nt-icon--xs");
    const defaultTestIdSvg = screen.getByTestId("AddIcon");
    expect(defaultTestIdSvg.getAttribute("class")).toContain("nt-icon--sm");
    expect(container.querySelectorAll("svg")).toHaveLength(9);
  });
});
