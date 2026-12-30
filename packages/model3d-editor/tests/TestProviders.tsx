import type { PropsWithChildren, ReactElement } from "react";
import { EditorLocaleProvider } from "@nodetool-ai/editor-kit/locale";
import { ThemeRoot } from "@nodetool-ai/ui";
import { ThemeNodetool } from "@nodetool-ai/ui/themes";
import { model3dLocale } from "../src/i18n.js";

export function TestProviders({ children }: PropsWithChildren): ReactElement {
  return (
    <EditorLocaleProvider {...model3dLocale}>
      <ThemeRoot theme={ThemeNodetool}>{children}</ThemeRoot>
    </EditorLocaleProvider>
  );
}
