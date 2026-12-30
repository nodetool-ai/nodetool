import type { PropsWithChildren, ReactElement } from "react";
import { EditorLocaleProvider } from "@nodetool-ai/editor-kit/locale";
import { EditorThemeScope } from "@nodetool-ai/ui";
import { audioLocale } from "../src/i18n.js";

export function TestProviders({ children }: PropsWithChildren): ReactElement {
  return (
    <EditorLocaleProvider {...audioLocale}>
      <EditorThemeScope>{children}</EditorThemeScope>
    </EditorLocaleProvider>
  );
}
