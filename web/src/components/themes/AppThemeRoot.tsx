import type { ReactNode } from "react";
import TranslationProvider from "../../contexts/TranslationProvider";
import { useSettingsStore } from "../../stores/SettingsStore";
import { ThemeRoot } from "../ui_primitives";

interface AppThemeRootProps {
  children?: ReactNode;
}

/** The app's theme root, at the text size and contrast picked in Settings. */
const AppThemeRoot = ({ children }: AppThemeRootProps) => {
  const textSize = useSettingsStore((state) => state.settings.textSize);
  const contrast = useSettingsStore((state) => state.settings.themeContrast);
  return (
    <TranslationProvider>
      <ThemeRoot textSize={textSize} contrast={contrast}>
        {children}
      </ThemeRoot>
    </TranslationProvider>
  );
};

export default AppThemeRoot;
