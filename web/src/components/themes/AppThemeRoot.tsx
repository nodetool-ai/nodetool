import { useMemo, type ReactNode } from "react";
import { CacheProvider } from "@emotion/react";
import createCache from "@emotion/cache";
import { prefixer } from "stylis";
import rtlPlugin from "@mui/stylis-plugin-rtl";
import TranslationProvider from "../../contexts/TranslationProvider";
import { useSettingsStore } from "../../stores/SettingsStore";
import { ThemeRoot } from "../ui_primitives";
import ThemeNodetool, { createNodetoolTheme } from "./ThemeNodetool";
import type { TextSize } from "./textSizes";
import { DEFAULT_THEME_CONTRAST, type ThemeContrast } from "./themeContrasts";

const themes = new Map<string, ReturnType<typeof createNodetoolTheme>>([
  [`default:${DEFAULT_THEME_CONTRAST}:ltr`, ThemeNodetool]
]);

// MUI needs both theme.direction and an RTL Stylis cache to mirror generated CSS.
const rtlCache = createCache({
  key: "muirtl",
  stylisPlugins: [prefixer, rtlPlugin]
});

/** One theme per text size and contrast, built once and reused. */
export const nodetoolThemeFor = (
  textSize: TextSize,
  contrast: ThemeContrast = DEFAULT_THEME_CONTRAST,
  direction: "ltr" | "rtl" = "ltr"
): ReturnType<typeof createNodetoolTheme> => {
  const key = `${textSize}:${contrast}:${direction}`;
  let theme = themes.get(key);
  if (!theme) {
    theme = createNodetoolTheme(textSize, contrast, direction);
    themes.set(key, theme);
  }
  return theme;
};

interface AppThemeRootProps {
  children?: ReactNode;
}

/** The app's theme root, at the text size and contrast picked in Settings. */
const AppThemeRoot = ({ children }: AppThemeRootProps) => {
  const textSize = useSettingsStore((state) => state.settings.textSize);
  const contrast = useSettingsStore((state) => state.settings.themeContrast);
  const locale = useSettingsStore((state) => state.settings.locale);
  const direction = locale === "ar" ? "rtl" : "ltr";
  const theme = useMemo(
    () => nodetoolThemeFor(textSize, contrast, direction),
    [textSize, contrast, direction]
  );
  const themedContent = <ThemeRoot theme={theme}>{children}</ThemeRoot>;
  return (
    <TranslationProvider>
      {direction === "rtl" ? (
        <CacheProvider value={rtlCache}>{themedContent}</CacheProvider>
      ) : (
        themedContent
      )}
    </TranslationProvider>
  );
};

export default AppThemeRoot;
