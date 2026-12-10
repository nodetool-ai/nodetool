# UI Primitives Strategy

**Navigation**: [Root AGENTS.md](../../../../AGENTS.md) | [Web](../../AGENTS.md) | [Components](../AGENTS.md) | [Primitives README](./README.md)

## Core Principle

**Primitives first, raw MUI never.** Every UI element in the application should be built from UI primitives. Raw MUI component imports (`<Typography>`, `<Button>`, `<Tooltip>`, etc.) are forbidden outside of `ui_primitives/` and `editor_ui/`. If a primitive doesn't exist for your use case, create one — don't reach for raw MUI.

## Why This Matters

Raw MUI usage creates:
- **Inconsistent styling** — each developer styles `<Typography>` differently
- **Duplicated patterns** — the same flex/gap/padding combo written 300+ times
- **Maintenance burden** — design changes require touching hundreds of files
- **Onboarding friction** — new contributors must learn implicit conventions instead of explicit components

## Current State (Audit Results)

### High-Priority Migration Targets

| Raw MUI Component | Files Using It | Primitive Replacement |
|---|---|---|
| `display: flex` inline | **314 files** | `FlexRow`, `FlexColumn`, `Stack` |
| `<Typography>` | **201 files** | `Text`, `Label`, `Caption` |
| `<Tooltip>` | **146 files** | `Tooltip` primitive |
| `<Button>` | **103 files** | `EditorButton`, action buttons (`CopyButton`, `DeleteButton`, etc.) |
| `<IconButton>` | **72 files** | `ToolbarIconButton`, `StateIconButton`, action buttons |
| `<CircularProgress>` | **55 files** | `LoadingSpinner` |
| Hardcoded hex colors | **45 files** | Theme values (`theme.vars.palette.*`) |
| `<Dialog>` | **44 files** | `Dialog` primitive |
| `<TextField>` | **40 files** | `NodeTextField`, `TextInput`, `SearchInput` |
| `<Select>` | **37 files** | `NodeSelect`, `SelectField` |
| `<Chip>` | **37 files** | `Chip` primitive |
| `<Divider>` | **30 files** | `Divider` primitive |
| Hardcoded px values | **27 files** | `theme.spacing()`, `SPACING` constants |
| `<Alert>` | **14 files** | `AlertBanner` |
| `<Paper>` | **12 files** | `Card`, `Surface`, `Panel` |
| `<Tabs>`/`<Tab>` | **10 files** | `TabGroup` / `TabPanel` |

### Underutilized Primitives

These primitives exist but are barely adopted:

| Primitive | Current Uses | Potential Uses | Gap |
|---|---|---|---|
| `SectionHeader` | 1 | 9+ | Header + action patterns done manually |
| `FormField` | 1 | 14+ | Label + input + helper text done manually |
| `CollapsibleSection` | 4 | 59+ | Expand/collapse patterns done manually |
| `EmptyState` | 8 | 74+ | "No items" messages done manually |
| `TruncatedText` | low | 157+ files with ellipsis | Text overflow done manually |
| `ScrollArea` | low | many | `overflow: auto` done manually |

## Primitive Categories

### Layout (replace raw flex/grid patterns)
`FlexColumn` | `FlexRow` | `Stack` | `Container` | `ScrollArea`

### Surfaces (replace raw Box/Paper/div)
`Card` | `Panel` | `Surface` | `Overlay`

### Typography (replace raw Typography)
`Text` | `Label` | `Caption` | `TruncatedText` | `TextLink` | `ExternalLink`

### Inputs (replace raw TextField/Select/Switch)
`NodeTextField` | `TextInput` | `TextArea` | `TemplateTextArea` (editable text with highlighted `{{placeholders}}`) | `NumericField` | `InspectorValueInput` | `NodeSelect` | `SelectField` | `InspectorSelect` | `NodeSwitch` | `LabeledSwitch` | `NodeSlider` | `Checkbox` | `Autocomplete` | `AutocompleteTagInput` | `TagInput` | `SearchInput`

### Buttons (replace raw Button/IconButton)
`EditorButton` | `ToolbarIconButton` | `StateIconButton` | `CircularActionButton` | `NavButton` | `RailButton` | `CreateFab` | `PlaybackButton` | `RunWorkflowButton` | `ExpandCollapseButton` | `RefreshButton` | `LabeledToggle`

### Semantic Action Buttons (replace custom icon+tooltip combos)
`CopyButton` | `CloseButton` | `DeleteButton` | `DownloadButton` | `UploadButton` | `EditButton` | `SettingsButton` | `FavoriteButton` | `HelpButton` | `DocsHelpLink` | `UndoRedoButtons`

### Feedback & Status (replace raw CircularProgress/Alert)
`LoadingSpinner` | `ProgressBar` | `Skeleton` | `StatusIndicator` | `StatusPill` | `EmptyState` | `AlertBanner` | `CountBadge` | `ConflictBanner`

Media that is being generated shows `MagicGenerationFill` over its host: the sketch canvas and layer thumbnails, timeline clips and preview, storyboard shots, chat's pending media tiles and the contact sheet. Do not build a separate generating animation.

### Document merge (external-change offers)
`ConflictBanner` — the one document-level notice listing the external values a dirty draft refused, with per-value Accept/Discard and an optional viewer. A string `detail` shows the external value; with `draftDetail` too, the viewer is a two-pane Your-edit / External view (JS script `code`). Mounted by every document editor shell; fed by `useDocumentConflicts`.

### Composite (replace manual layout combos)
`FormField` | `InspectorSection` | `InspectorFieldRow` | `InspectorToggleRow` | `InspectorStaticValue` | `SectionHeader` | `PanelHeader` | `CollapsibleSection` | `TabGroup` / `TabPanel` | `ActionButtonGroup` | `ButtonGroup` | `ToggleGroup` | `SelectionControls` | `ListGroup` / `ListItemRow` | `TreeRow` | `DataTable`

### Menus & Navigation
`EditorMenu` | `EditorMenuItem` | `MenuItemPrimitive` | `ContextMenu` | `Breadcrumbs` | `Tooltip` | `Popover`

### Media (the media-locator rendering boundary)
`ResponsiveImage` | `VideoPlayer` | `AudioPlayback`

### Presets
`PresetCard` (poster, muted preview loop through a `bare` `VideoPlayer` on hover or focus, paused under `prefers-reduced-motion`, name, family badges, caller-supplied `costHint`; presets without a preview show their description) | `PresetPicker` (searchable grid with kind and tag filters, up to three presets, disabled cards explain themselves in a tooltip, one tab stop with arrow-key navigation, removable chips). Stack rules come from `canAddPreset` in `@nodetool-ai/presets`, the same pair rules `compilePresets` applies. Preset names and descriptions are localized from the generated `preset_catalog` locale block: `npm run i18n:presets --workspace=web` writes it and `i18n:presets:check` fails on drift. Preview URLs are public https URLs and reach elements through `resolveStaticMediaUri`.

### Docking
`DockTabStrip` (the tab strip on a docked panel group: tabs name the panels, report drag past a 4 px threshold, close by button, middle click or Delete, and open a menu on right click or Shift+F10) | `DockDropOverlay` with `dockZoneAt` (the drop preview over a group: center adds a tab, an edge splits). The host owns the layout; these primitives only report gestures and draw previews. The shared dock in `components/dock/` is the reference host, used by the game, timeline and app builder editors.

### Keyframe editors
`CurveEditor` (piecewise-linear `{ t, value }` keys) | `GradientEditor` (`{ t, color }` stops). Both edit the particle `*OverLifetime` shapes, keep keys sorted, and are keyboard operable.

### Audio controls
`Knob` (rotary `role="slider"`, drag or arrow keys, `bipolar` for pan) | `Fader` (vertical `role="slider"` with a `toPosition`/`fromPosition` taper and a mark scale) | `LevelMeter` (multi-channel peak meter with peak hold and a latching clip light; reads its levels on its own animation frame and writes the DOM directly, so it never re-renders React per frame). `Knob` and `Fader` bracket a gesture with `onChangeStart`/`onChangeEnd` for one undo entry. The timeline mixer (`components/timeline/daw/mixer/`) is the reference host.

### Misc
`Dialog` | `DialogActionButtons` | `ColorSwatch` | `ShortcutHint` | `Chip` | `Divider` | `SkipLinks` | `ZoomControls` | `HoverActionGroup` | `SelectableListItem`

## Media: resolution is the rendering boundary

`asset://<id>` is an identifier, not a path. The bytes live under
`<user_id>/<asset_id>.<ext>` and, on the cloud backends, behind a signed URL
only the server can mint, so handing the locator to an element renders nothing.
Six separate surfaces shipped that defect (#4873, #4929, #5028, #5078, #5122,
#5123) before the boundary was made a type.

Two shapes, and the compiler picks between them:

- **`locator`** — whatever the graph stored: `asset://…`, an `ImageRef`/
  `VideoRef`/`AudioRef`, a `data:`/`blob:`/`package://` URL. The primitive
  resolves it before setting `src`.
- **`src`** — a `ResolvedMediaUrl`, which only the resolvers in
  `utils/resolveMediaUri.ts` and the hooks in `hooks/useResolvedMediaUri.ts`
  mint. A plain `string` does not typecheck.

```tsx
<ResponsiveImage locator={shot.keyframe} alt="Still" />
<VideoPlayer locator={shot.clip} label="Shot clip" />
<AudioPlayback locator={content.audio} label="Generated audio" />
```

Media shown at card size — a grid, a strip, a list row — takes
`preferThumbnail` (and, in a long list, `loading="lazy"`). The server derives a
512px JPEG for every raster asset it stores, and the full URL behind a
generated still is 300 KB–1.2 MB; a storyboard of twelve pulled all of it to
fill cards a few hundred pixels wide. `useResolvedThumbnailUri` is the hook
form. Both fall back to the original when an asset has no thumbnail or while
the server is still writing it. A node-body preview built on `ImageView` takes
the thumbnail as `previewSource` (`ImageRefPreview preferThumbnail`), so copy,
download and the viewer keep the original.

Rendering a raw `asset://` literal into a JSX `src`/`poster`/`href` is rejected
by `design-tokens/no-unresolved-media-src` (fixture:
`scripts/test-media-src-rule.mjs`). The surfaces that render stored media are
inventoried in `src/__tests__/mediaResolutionBoundary.test.ts`.

## Decision Tree: Which Primitive to Use

```
Need to render media (image / video / audio)?
├── From a stored locator → ResponsiveImage / VideoPlayer / AudioPlayback with `locator`
└── From an already-resolved URL → the same three with `src` (ResolvedMediaUrl)

Need a flex container?
├── Vertical → FlexColumn
├── Horizontal → FlexRow
└── Vertical with dividers → Stack

Need to show text?
├── Heading/body text → Text (with size prop)
├── Form label → Label
├── Secondary/helper text → Caption
├── Long text that may overflow → TruncatedText
└── Clickable link → TextLink / ExternalLink

Need a button?
├── Standard button → EditorButton
├── Icon-only in toolbar → ToolbarIconButton
├── Destination in a vertical navigation rail (icon over a visible label) → RailButton
├── Specific action (copy/delete/close/etc.) → Semantic action button
├── Toggle on/off → LabeledToggle
├── Pick one mode of several (grid/list, scope) → ToggleGroup `segmented exclusive`
└── Floating action → CreateFab / CircularActionButton

Need an input?
├── Text → NodeTextField (in nodes) / TextInput (elsewhere)
│   └── Multiline prose → TextArea (writing assistant built in, `assist={false}` turns it off)
├── Number → NumericField (commit on edit, clamp on blur) / NumberInput (components/inputs/NumberInput.tsx)
├── Boolean → NodeSwitch / LabeledSwitch / Checkbox
├── Select from options → NodeSelect / SelectField
├── Slider → NodeSlider
├── Rotary control in a dense audio surface → Knob
├── Vertical level with a taper (a channel fader) → Fader
├── Search → SearchInput
├── Tags → TagInput / AutocompleteTagInput
└── Label + input + help → FormField (wraps any input)

A properties panel (an inspector beside a canvas or timeline) builds from one set:

- `InspectorSection` for each collapsible group, or `InspectorSectionTitle` as a `CollapsibleSection` title when the body needs its own layout.
- `InspectorFieldRow` for a label and its controls. Give each control its own accessible name when a row holds several.
- `InspectorValueInput` for numbers, `InspectorSelect` for choices and `InspectorToggleRow` for booleans.
- `InspectorStaticValue` for a value the row shows but does not edit (a type, an id): mono, muted, truncated with the full text as its tooltip.
- Group labels are the `EYEBROW` token. `InspectorSectionTitle` and `SectionHeader size="small"` both draw it, so never hand-set an uppercase caption; pass `meta` to `InspectorSectionTitle` for a passive readout beside the label.

The timeline's `timeline/Inspector/InspectorPrimitives.tsx` only adds undo batching (`InspectorPillInput`, `InspectorSliderRow`) and timeline layout constants on top of these; it re-exports or wraps the primitives and defines no look of its own.

See [Properties panels](../../../../docs/DESIGN.md#11-properties-panels).

A list row or grid tile takes its hover, selected and focus states from
`selectableRowStyles` / `selectableTileStyles` and `focusRing`, and a grid lays
out with `AutoGrid`. See [Lists and grids](../../../../docs/DESIGN.md#12-lists-and-grids).

Need a container/surface?
├── Content card → Card
├── Panel with header/footer → Panel (its title row is a PanelHeader)
├── Title strip of a docked or floating panel → PanelHeader
├── Views over one surface → TabGroup (`count` per tab, `orientation="vertical"` for a rail)
├── Tabs that close (docked panels, subgraph canvases) → DockTabStrip (+ DockDropOverlay while dragging)
├── Generic surface → Surface
├── Modal → Dialog
├── Backdrop → Overlay
└── Scrollable content → ScrollArea / Container

Need feedback?
├── Loading → LoadingSpinner
├── Progress → ProgressBar
├── Waiting on a model → ThinkingIndicator
├── Placeholder → Skeleton
├── Media being generated → MagicGenerationFill
├── Nothing to show → EmptyState
├── Warning/error → AlertBanner
├── Temporary message → useNotificationStore().addNotification (or useAlertNotifier)
├── Status dot/badge → StatusIndicator / CountBadge
├── Tag, count or filter pill → Chip (`active` for a selected filter)
└── Render state on a thumbnail or card → StatusPill

Need a menu/nav?
├── Context menu → ContextMenu / EditorMenu
├── Menu item → MenuItemPrimitive / EditorMenuItem
├── Breadcrumbs → Breadcrumbs
├── Tooltip → Tooltip
└── Popover → Popover
```

## Migration Rules

### What to Do When Editing a File

When you touch a file for any reason:

1. **Check for raw MUI imports** — if you see `import { Typography, Button, ... } from "@mui/material"`, replace the usage with primitives
2. **Check for inline flex patterns** — replace `display: "flex"` / `flexDirection: "column"` with `FlexColumn`/`FlexRow`
3. **Check for hardcoded colors** — replace hex codes / rgb values with `theme.vars.palette.*`
4. **Check for manual loading states** — replace raw `<CircularProgress>` with `<LoadingSpinner>`
5. **Check for manual empty states** — replace "no items" text with `<EmptyState>`

### What NOT to Do

- **Don't create new `styled()` components** — use primitives with `sx` prop instead
- **Don't import raw MUI components** outside `ui_primitives/` or `editor_ui/`
- **Don't add `display: "flex"` to sx props** — use FlexRow/FlexColumn
- **Don't manually style Typography** — use Text/Label/Caption
- **Don't wrap IconButton in Tooltip manually** — use ToolbarIconButton
- **Don't create one-off loading spinners** — use LoadingSpinner
- **Don't write `textOverflow: "ellipsis"` CSS** — use TruncatedText
- **Don't write font sizes/weights outside the 4-combo table** — use `Text`/`Label`/`Caption` or `TYPOGRAPHY.*` (see Typography System)
- **Don't write off-grid spacing** (`0.25`, `0.75`, `2.5`, `5px`, `10px`, `13px`…) — snap to a `SPACING` step (see Spacing System)

### How to Create a New Primitive

If no existing primitive fits, follow this checklist in order:

**1. Scaffold**
```
web/src/components/ui_primitives/MyPrimitive.tsx
web/src/components/ui_primitives/__tests__/MyPrimitive.test.tsx
```

**2. Props interface** — typed, no `any`, extend the closest MUI base (`BoxProps`, `TypographyProps`, etc.) with `Omit` for overridden props:
```tsx
export interface MyPrimitiveProps extends Omit<BoxProps, "color"> {
  /** Semantic description of what this does */
  variant?: "default" | "outlined";
}
```

**3. `forwardRef` — mandatory for every primitive**
Parent components need to measure, position, and focus primitives. Without `forwardRef`, Tooltips, drag handles, focus traps, and virtual scroll libraries break silently.
```tsx
export const MyPrimitive = forwardRef<HTMLDivElement, MyPrimitiveProps>(
  ({ variant = "default", sx, children, ...props }, ref) => {
    const theme = useTheme();
    return (
      <Box ref={ref} sx={{ ...sx }} {...props}>
        {children}
      </Box>
    );
  }
);
MyPrimitive.displayName = "MyPrimitive";
```
For `memo`-wrapped primitives, compose `forwardRef` first, then `memo`:
```tsx
const MyPrimitiveBase = forwardRef<HTMLDivElement, MyPrimitiveProps>((...) => { ... });
export const MyPrimitive = memo(MyPrimitiveBase);
MyPrimitive.displayName = "MyPrimitive";
```

**4. Styling rules**
- All styles via `useTheme()` — no hardcoded values
- `sx` prop for overrides (forward it to the root element)
- Spacing from `SPACING.*`, radii from `BORDER_RADIUS.*`, motion from `MOTION.*`, elevation from `SHADOW(theme).*`
- Pair every `transition` with `reducedMotion({ transition: MOTION.none })` (WCAG 2.3.3)
- Dark/light parity: verify in both color schemes before merging

**5. Accessibility (WCAG 2.2 AA)**
- Interactive elements: `role`, `aria-label` or visible label, keyboard handler, visible focus ring
- Icon-only buttons: `aria-label` is mandatory — no tooltip replaces it
- State communication: `aria-pressed`, `aria-expanded`, `aria-selected`, `aria-disabled` as appropriate
- `htmlFor`/`id` pairing on form label+input combos

**6. Export** from `index.ts`:
```ts
export { MyPrimitive } from "./MyPrimitive";
export type { MyPrimitiveProps } from "./MyPrimitive";
```

**7. Tests** — render inside a `ThemeProvider` with the shared `themeMock`:
```tsx
import { render } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";

const renderWithTheme = (component: React.ReactElement) =>
  render(<ThemeProvider theme={mockTheme}>{component}</ThemeProvider>);

describe("MyPrimitive", () => {
  it("renders children", () => {
    const { getByText } = renderWithTheme(<MyPrimitive>Hello</MyPrimitive>);
    expect(getByText("Hello")).toBeInTheDocument();
  });

  it("forwards ref to DOM element", () => {
    const ref = React.createRef<HTMLDivElement>();
    renderWithTheme(<MyPrimitive ref={ref}>Content</MyPrimitive>);
    expect(ref.current).toBeInstanceOf(HTMLDivElement);
  });
});
```
Every new primitive needs at minimum: a render test and a ref-forwarding test.

**8. Update docs** — add the new primitive to the category listing in this file.

## Typography System (STRICT)

**RULE: Each font class exposes EXACTLY FOUR size+weight combinations. No fifth
combination may appear anywhere in the app.** This is enforced through the
design tokens and the typography primitives — never write a raw `fontSize` /
`fontWeight` that lands outside the table below.

**Every font size is driven by a theme CSS variable.** The four sizes are
defined ONCE, in `ThemeNodetool` (`fontSizeBig/Normal/Small/Smaller`), and
referenced everywhere as `var(--fontSize*)`. Never hardcode a px/rem font size
in a component, sx block, or CSS file — change the size in the theme and it
propagates.

- **Allowed sizes** — `var(--fontSizeBig)` 18 · `var(--fontSizeNormal)` 15 ·
  `var(--fontSizeSmall)` 13 · `var(--fontSizeSmaller)` 11
- **Allowed weights** — `400` (normal) · `500` (medium) · `600` (semibold).
  `200`, `300`, `700`, `800`, `bold`, `lighter` are forbidden.

| Class | Role | Var (px) | Weight | Use |
|---|---|---|---|---|
| **Sans** (`Inter`) | `title` | `--fontSizeBig` (18) | 600 | headings (h1–h3), dialog/section titles |
| | `body` | `--fontSizeNormal` (15) | 400 | default body text, paragraphs |
| | `label` | `--fontSizeSmall` (13) | 500 | form labels, buttons, controls, h4–h6, secondary text |
| | `caption` | `--fontSizeSmaller` (11) | 400 | hints, metadata, badges |
| **Mono** (`JetBrains Mono`) | `code` | `--fontSizeSmall` (13) | 400 | code, values, editor text |
| | `strong` | `--fontSizeSmall` (13) | 600 | emphasized mono |
| | `label` | `--fontSizeSmall` (13) | 500 | mono keys / labels |
| | `caption` | `--fontSizeSmaller` (11) | 400 | small mono, mono tooltips |

```tsx
import { Text, Caption, Label } from "../ui_primitives";
import { TYPOGRAPHY } from "../ui_primitives";

// Prefer the typography primitives — they default to the correct combo:
<Text>Body copy</Text>                 // 15px / 400
<Text size="big">Title</Text>          // 18px / 600
<Label>Channel name</Label>            // 13px / 500
<Caption>Updated 2h ago</Caption>      // 11px / 400

// In an sx/css block, spread a sanctioned style instead of raw values:
<Box sx={{ ...TYPOGRAPHY.sans.label }}>Filters</Box>
<Box sx={{ ...TYPOGRAPHY.mono.code }}>{value}</Box>
```

**Forbidden:**
- Any hardcoded px/rem font size (`"0.85rem"`, `"14px"`, `"20px"`, even `"13px"`)
  — reference `var(--fontSize*)` instead.
- `fontWeight: 700`, `fontWeight: "bold"`, `fontWeight: 300` — only `400/500/600`.
- Mixing a size with a weight that isn't its sanctioned pair (e.g. `15px / 600`).

**Exempt:** icon glyph sizing via relative `em` units (e.g.
`<DeleteIcon sx={{ fontSize: "1.2em" }} />`) is icon scaling, not text
typography, and is outside this rule. Use `em` only for icons.

Heading hierarchy is conveyed by **margin, letter-spacing, color, and case** —
never by introducing extra font sizes. `h1`–`h3` collapse onto `title`; `h4`–`h6`
collapse onto `label`.

## Spacing System (STRICT)

**RULE: All spacing — padding, margin, and gap, on BOTH axes — must use one of
the canonical steps below. Vertical spacing uses the same scale and gets the
same care as horizontal spacing. There are no other allowed values; snap every
outlier to the nearest step.** Off-grid values like `0.25`, `0.75`, `1.25`,
`2.5`, `5` (theme units) or `5px`, `10px`, `13px`, `20px` are forbidden — group
them into a canonical category.

Always use the spacing constants instead of raw numbers:

```tsx
import { SPACING, GAP, PADDING } from "../ui_primitives";

// Use named constants for clarity
<FlexColumn gap={GAP.normal} padding={PADDING.comfortable}>

// Or use the SPACING scale directly
<FlexRow gap={SPACING.md}>  // 8px
```

| Token | Value | Pixels | Use |
|---|---|---|---|
| `SPACING.none` | 0 | 0px | flush |
| `SPACING.micro` | 0.5 | 2px | icon/label gaps in dense controls |
| `SPACING.xs` | 1 | 4px | tight stacking |
| `SPACING.sm` | 1.5 | 6px | compact control padding |
| `SPACING.md` | 2 | 8px | default gap / padding |
| `SPACING.lg` | 3 | 12px | grouped sections |
| `SPACING.xl` | 4 | 16px | panel padding |
| `SPACING.xxl` | 6 | 24px | large section separation |
| `SPACING.xxxl` | 8 | 32px | page-level rhythm |

Legacy alias keys (`xxs`, `ml`, `huge`) still resolve, but they now snap onto a
canonical step. Use `snapSpacing(units)` to migrate a literal you can't
hand-classify. The canonical px grid for raw CSS is `0 / 2 / 4 / 6 / 8 / 12 /
16 / 24 / 32`.

> **Not spacing:** ReactFlow `fitView({ padding })`, viewport ratios, opacity,
> scale, and flex values are not spacing — leave them alone.

## Design Tokens

Beyond spacing, use these constants from `tokens.ts` for consistent values across all style files. This section is a summary — the complete token reference (all values, color palettes, editor tokens, migration checklist) lives in **[docs/DESIGN.md](../../../../docs/DESIGN.md)**.

### MOTION — transition timing

```ts
import { MOTION, reducedMotion } from "../ui_primitives";

// Single property
transition: MOTION.all          // "all 200ms ease"
transition: MOTION.border       // "border-color 200ms ease"
transition: MOTION.background   // "background-color 150ms ease"
transition: MOTION.transform    // "transform 120ms ease"
transition: MOTION.opacity      // "opacity 150ms ease"
transition: MOTION.shadow       // "box-shadow 200ms ease"

// Compose multiple
transition: `${MOTION.border}, ${MOTION.shadow}`

// WCAG 2.3.3 — always pair with a reduced-motion override
css({
  transition: MOTION.all,
  ...reducedMotion({ transition: MOTION.none }),
})
```

| Token | Value | Use |
|---|---|---|
| `MOTION.fast` | `120ms ease` | Hover micro-interactions |
| `MOTION.normal` | `200ms ease` | Standard UI transitions |
| `MOTION.slow` | `350ms ease` | Panel/drawer animations |
| `MOTION.none` | `"none"` | Disable in reduced-motion overrides |

### Z_INDEX — stacking layers

```ts
import { Z_INDEX } from "../ui_primitives";

zIndex: Z_INDEX.raised    // 1 — slightly elevated in flow
zIndex: Z_INDEX.dropdown  // 10 — menus, popovers
zIndex: Z_INDEX.sticky    // 20 — sticky headers
zIndex: Z_INDEX.overlay   // 100 — backdrops
zIndex: Z_INDEX.modal     // 200 — dialogs
zIndex: Z_INDEX.tooltip   // 300 — tooltips
zIndex: Z_INDEX.toast     // 400 — toasts/notifications
```

### BORDER_RADIUS — consistent radii

```ts
import { BORDER_RADIUS } from "../ui_primitives";

borderRadius: BORDER_RADIUS.sm     // "var(--rounded-sm)"
borderRadius: BORDER_RADIUS.lg     // "var(--rounded-lg)"
borderRadius: BORDER_RADIUS.pill   // "var(--rounded-pill)" — tags, chips, compact buttons
borderRadius: BORDER_RADIUS.circle // "var(--rounded-circle)"
```

Use `BORDER_RADIUS` instead of raw `"var(--rounded-*)"` strings or magic numbers like `999`, `10`, `4`.

### SHADOW — elevation

A helper, not a const map: the shadow color comes from the palette
(`common.blackChannel`), never an `rgba(0, 0, 0, …)` literal.

```ts
import { SHADOW } from "../ui_primitives";

boxShadow: SHADOW(theme).ambient    // no offset — slider thumbs, small round controls
boxShadow: SHADOW(theme).sm         // resting lift — chips, badges, small buttons
boxShadow: SHADOW(theme).md         // hover lift, small popovers
boxShadow: SHADOW(theme).lg         // dropdowns, menus, floating panels, dialogs
boxShadow: SHADOW(theme).xl         // modals and full-screen overlays
boxShadow: SHADOW(theme).panelLeft  // left panel's right edge
boxShadow: SHADOW(theme).panelRight // right panel's left edge
```

Use `SHADOW` instead of a literal such as `boxShadow: "0 8px 32px rgba(0, 0, 0, 0.3)"`.
For a geometry no tier fits, take the color from `shadowColor(theme, alpha)`,
which scales with the light scheme like the tiers. Never use a `c_scrim*` color
as a shadow.
Focus and selection rings and `inset` shadows are borders, not elevation, and stay
outside this scale.

### scrollbarStyles — standard themed scrollbar

In Emotion `css()` blocks, spread `scrollbarStyles(theme)` wherever you need the app's standard scrollbar appearance (uses the `c_scroll_thumb`/`c_scroll_bg`/`c_scroll_hover` palette tokens):

```ts
import { scrollbarStyles } from "../ui_primitives";

css({
  overflowY: "auto",
  ...scrollbarStyles(theme),
})
```

Only use `scrollbarStyles` for the standard scroll appearance. Components with intentionally different scrollbar colors (e.g. chat thread) keep their own styles.

## Related Documents

- **[Design System](../../../../docs/DESIGN.md)** — Complete token reference: typography, spacing, color, border radius, motion, z-index, editor tokens
- **[Primitives README](./README.md)** — Full API reference with usage examples
- **[Implementation Guide](./IMPLEMENTATION.md)** — Real-world refactoring examples
- **[Examples](./EXAMPLES.md)** — Practical code examples for each primitive
- **[Summary](./SUMMARY.md)** — Overview and adoption statistics
- **[Components AGENTS.md](../AGENTS.md)** — Component architecture rules
- **[Root AGENTS.md](../../../../AGENTS.md)** — Project-wide coding standards
