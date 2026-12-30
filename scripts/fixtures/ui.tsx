import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Dialog, FlexColumn, SearchInput, Text, TextInput, ThemeRoot } from "@nodetool-ai/ui";
import { EditorButton } from "@nodetool-ai/ui/editor";
import { asResolvedMediaUrl, ResponsiveImage } from "@nodetool-ai/ui/media";
import { ThemeNodetool } from "@nodetool-ai/ui/themes";

// @ts-expect-error Raw locators cannot be used as a resolved image URL.
const unsafe: React.ComponentProps<typeof ResponsiveImage>["src"] = "asset://0123456789abcdef0123456789abcdef";

const src = asResolvedMediaUrl("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>");
if (!src || asResolvedMediaUrl(unsafe)) {
  throw new Error("Unresolved asset URL in the UI package");
}

// Pre-existing @layer app and @layer nt.overrides rules (UI-OPUS-1 / UI-OPUS2-1):
// ThemeRoot must register the canonical layer order ahead of Emotion so @layer mui
// beats @layer app at runtime, while the narrowed :focus-visible baseline keeps a
// visible ring on buttons with outline: 0 without drawing rings on text inputs or
// dialog papers.
const probeStyle = document.createElement("style");
probeStyle.textContent = [
  "@layer app { .nt-cascade-probe { min-width: 77px; } }",
  '@layer nt.overrides { :where(a, button, summary, [role="button"]):focus-visible { outline: 2px solid rgb(59, 130, 246); outline-offset: 2px; } }'
].join("\n");
document.head.appendChild(probeStyle);

const root = createRoot(document.body.appendChild(document.createElement("main")));
let activated = false;
flushSync(() => root.render(
  <ThemeRoot theme={ThemeNodetool}>
    <FlexColumn>
      <Text>Standalone controls</Text>
      <EditorButton
        className="nt-cascade-probe"
        sx={{ minWidth: "36px", outline: 0 }}
        onClick={() => { activated = true; }}
      >
        Open
      </EditorButton>
      <SearchInput value="" onChange={() => {}} />
      <TextInput placeholder="Cascade probe input" value="" onChange={() => {}} />
      <ResponsiveImage src={src} alt="Sample" />
    </FlexColumn>
  </ThemeRoot>
));

const button = document.querySelector<HTMLButtonElement>("button.nt-cascade-probe");
if (!button) { throw new Error("Cascade probe button missing"); }
// Verify @layer mui beats @layer app (36px Emotion sx vs 77px @layer app).
if (getComputedStyle(button).minWidth !== "36px") {
  throw new Error(`Expected @layer mui min-width 36px, got ${getComputedStyle(button).minWidth}`);
}
// Verify narrowed :focus-visible baseline overrides Emotion outline: 0 on buttons.
button.focus();
if (!button.matches(":focus-visible")) {
  throw new Error("Expected programmatic focus on button to match :focus-visible");
}
if (getComputedStyle(button).outlineStyle !== "solid" || getComputedStyle(button).outlineWidth !== "2px") {
  throw new Error(
    `Expected 2px solid focus ring on button, got ${getComputedStyle(button).outlineWidth} ${getComputedStyle(button).outlineStyle}`
  );
}
// Verify text inputs do NOT receive the baseline inner ring on focus.
const probeInput = document.querySelector<HTMLInputElement>('input[placeholder="Cascade probe input"]');
if (!probeInput) { throw new Error("Cascade probe input missing"); }
probeInput.focus();
if (getComputedStyle(probeInput).outlineStyle !== "none") {
  throw new Error(`Expected no inner outline on focused TextInput, got ${getComputedStyle(probeInput).outlineStyle}`);
}

button.click();
if (!activated) { throw new Error("Editor controls are inactive"); }
if (!document.querySelector('input[aria-label="Search"]')) {
  throw new Error("Shared English UI labels are unavailable");
}
const image = document.querySelector("img");
if (!image) { throw new Error("Failed to mount the UI"); }
await image.decode();

// Verify focused Dialog paper does NOT receive the baseline outline (UI-OPUS2-1).
flushSync(() => root.render(
  <ThemeRoot theme={ThemeNodetool}>
    <Dialog open title="Probe dialog" onClose={() => {}}>
      <Text>Dialog body</Text>
    </Dialog>
  </ThemeRoot>
));
const dialogPaper = document.querySelector<HTMLElement>('[role="dialog"]');
if (!dialogPaper) { throw new Error("Probe dialog failed to mount"); }
dialogPaper.focus();
if (getComputedStyle(dialogPaper).outlineStyle !== "none") {
  throw new Error(`Expected no baseline outline on Dialog paper, got ${getComputedStyle(dialogPaper).outlineStyle}`);
}

if (Array.from(document.fonts).some((font) => /Inter|JetBrains Mono/.test(font.family))) {
  throw new Error("Default UI import loaded the optional font files");
}
root.unmount();
probeStyle.remove();
document.body.dataset.ready = "true";
