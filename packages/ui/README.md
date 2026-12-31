# NodeTool UI

Import shared React controls from `@nodetool-ai/ui`. Use the host's React
and i18next providers. The app supplies settings, clipboard operations,
notifications and document history through props.

```tsx
import { FlexColumn, Text, ThemeRoot } from "@nodetool-ai/ui";
import { EditorButton } from "@nodetool-ai/ui/editor";
import { ThemeNodetool } from "@nodetool-ai/ui/themes";

export function Preview() {
  return (
    <ThemeRoot theme={ThemeNodetool}>
      <FlexColumn>
        <Text>Ready</Text>
        <EditorButton>Open</EditorButton>
      </FlexColumn>
    </ThemeRoot>
  );
}
```

[The export map](package.json) also exposes design tokens, media components
and pure helpers. Pass a `ResolvedMediaUrl` to an image, video or audio
control. Use the host media port to resolve a stored asset first.
The [web adapters](../../web/src/components/ui_primitives/index.ts) keep
locator handling and app settings for callers using the original imports.

Without an i18next provider, `ThemeRoot` supplies English labels. Hosts can
import `uiLocale` from `@nodetool-ai/ui/locales` to register the English
messages or load another language with `uiLocale.loadLocale(language)`.
The editor kit handles this when it mounts an editor.

The theme uses the fonts available in the host. To serve the bundled Latin
fonts, install `@fontsource/inter` and `@fontsource/jetbrains-mono` and add
`import "@nodetool-ai/ui/fonts"` to the browser entry point. The UI
browser check exercises both configurations.

See the [design system](../../docs/DESIGN.md) and
[primitive strategy](../../web/src/components/ui_primitives/STRATEGY.md).
Run the package tests and the isolated browser fixture from the repository root.

```sh
npm run test --workspace=packages/ui
npm run lint:design --workspace=packages/ui
npm run build --workspace=packages/ui
npm run test:editor:packed -- ui
```
