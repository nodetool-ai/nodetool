import React, { useEffect } from "react";
import type { Decorator, Preview } from "@storybook/react-vite";
import "../src/styles/bootstrap.css";
import {
  DEFAULT_TEXT_SIZE,
  DEFAULT_THEME_CONTRAST,
  isTextSize,
  isThemeContrast,
  type TextSize,
  type ThemeContrast
} from "@nodetool-ai/ui/themes";
import { ThemeRoot, useColorScheme } from "../src/components/ui_primitives";

/**
 * Keeps the active MUI color scheme in sync with the Storybook `theme` global.
 * The app is dark-first, so `dark` is the default and the visual-test baseline.
 */
const ModeSync = ({ mode }: { mode: "light" | "dark" }) => {
  const { setMode } = useColorScheme();
  useEffect(() => {
    setMode(mode);
  }, [mode, setMode]);
  return null;
};

/**
 * Determinism styles: stories render at a settled frame instead of
 * mid-transition, with the self-hosted fonts only. Enabled by default; toggle
 * off with the `motion` toolbar to preview real animations.
 */
const FREEZE_MOTION_CSS = `
*, *::before, *::after {
  transition-duration: 0ms !important;
  transition-delay: 0ms !important;
  animation-duration: 0ms !important;
  animation-delay: 0ms !important;
  animation-iteration-count: 1 !important;
  scroll-behavior: auto !important;
  caret-color: transparent !important;
}
`;

const StorybookThemeDecorator = ({
  mode,
  contrast,
  textSize,
  freezeMotion,
  children
}: {
  mode: "light" | "dark";
  contrast: ThemeContrast;
  textSize: TextSize;
  freezeMotion: boolean;
  children: React.ReactNode;
}) => {
  return (
    <ThemeRoot contrast={contrast} textSize={textSize}>
      {freezeMotion && <style>{FREEZE_MOTION_CSS}</style>}
      <ModeSync mode={mode} />
      <div style={{ padding: 16 }}>{children}</div>
    </ThemeRoot>
  );
};

const withTheme: Decorator = (Story, context) => {
  const mode = context.globals.theme === "light" ? "light" : "dark";
  const contrast = isThemeContrast(context.globals.contrast)
    ? context.globals.contrast
    : DEFAULT_THEME_CONTRAST;
  const textSize = isTextSize(context.globals.textSize)
    ? context.globals.textSize
    : DEFAULT_TEXT_SIZE;
  const freezeMotion = context.globals.motion !== "on";
  return (
    <StorybookThemeDecorator
      mode={mode}
      contrast={contrast}
      textSize={textSize}
      freezeMotion={freezeMotion}
    >
      <Story />
    </StorybookThemeDecorator>
  );
};

const preview: Preview = {
  decorators: [withTheme],
  parameters: {
    layout: "centered",
    controls: {
      matchers: {
        color: /(background|color)$/i,
        date: /Date$/i
      }
    },
    a11y: {
      // Report findings in the a11y panel without failing the run.
      test: "todo"
    },
    options: {
      storySort: {
        order: [
          "Design Tokens",
          ["Colors", "Typography", "Spacing", "Border Radius", "Motion", "Z-Index"],
          "Primitives",
          "Surfaces",
          "Layout",
          "Feedback"
        ]
      }
    }
  },
  globalTypes: {
    theme: {
      description: "App color scheme",
      defaultValue: "dark",
      toolbar: {
        title: "Theme",
        icon: "paintbrush",
        items: [
          { value: "dark", title: "Dark" },
          { value: "light", title: "Light" }
        ],
        dynamicTitle: true
      }
    },
    contrast: {
      description: "Surface contrast level",
      defaultValue: DEFAULT_THEME_CONTRAST,
      toolbar: {
        title: "Contrast",
        icon: "contrast",
        items: [
          { value: "standard", title: "Standard contrast" },
          { value: "soft", title: "Soft contrast" }
        ],
        dynamicTitle: true
      }
    },
    textSize: {
      description: "App text size scale",
      defaultValue: DEFAULT_TEXT_SIZE,
      toolbar: {
        title: "Text size",
        icon: "paragraph",
        items: [
          { value: "small", title: "Small text" },
          { value: "default", title: "Default text" },
          { value: "large", title: "Large text" },
          { value: "larger", title: "Larger text" }
        ],
        dynamicTitle: true
      }
    },
    motion: {
      description: "Enable animations/transitions (off = deterministic snapshots)",
      defaultValue: "off",
      toolbar: {
        title: "Motion",
        icon: "lightning",
        items: [
          { value: "off", title: "Frozen (visual-test)" },
          { value: "on", title: "Animated" }
        ],
        dynamicTitle: true
      }
    }
  },
  initialGlobals: {
    theme: "dark",
    contrast: DEFAULT_THEME_CONTRAST,
    textSize: DEFAULT_TEXT_SIZE,
    motion: "off"
  }
};

export default preview;
