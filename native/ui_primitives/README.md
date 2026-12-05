# Native UI primitives

`NodeTool.UiPrimitives` is a static Qt Quick presentation module (Qt 6.12, C++20) providing themed controls, surfaces, overlays, feedback elements, and typography for native NodeTool panels. It has no dependency on feature modules, backend services, web assets, or npm.

## Targets and integration

Add this directory in CMake and call `nodetool_use_ui_primitives(target)` once for each executable that creates a QML engine. The function is idempotent (guarded by `NODETOOL_UI_PLUGIN_IMPORTED`), generates a `Q_IMPORT_QML_PLUGIN(NodeToolUiPrimitivesPlugin)` source file, and links `nodetool_ui_primitives` and `nodetool_ui_primitivesplugin`.

| Target | Kind | Purpose |
| --- | --- | --- |
| `nodetool_ui_primitives` | Static library + QML module | Exports `NodeTool.UiPrimitives` under `/qt/qml`, bundled fonts, provider SVGs, and private helpers (`PressCancel`, `TooltipTracker`) |
| `ui_gallery` | Executable (standalone build) | Offscreen visual gallery and pixel-comparison runner (`gallery/main.cpp`, `gallery/Main.qml`) |
| `ui_primitives_tests` | QuickTest executable (standalone + `BUILD_TESTING`) | Runs QML interaction and policy suites in `tests/qml/` |
| `ui_accessibility_tests` | QTest executable (standalone + `BUILD_TESTING`) | Verifies bundled font weights, fallback resolution, and accessibility states/actions (`tests/accessibility.cpp`) |

Required Qt 6.12 components: `Core`, `Gui`, `Qml`, `Quick`, `QuickControls2`, `Svg` (plus `Test` and `QuickTest` when `BUILD_TESTING` is enabled).

### CMake and QML usage

```cmake
add_subdirectory(native/ui_primitives)
nodetool_use_ui_primitives(my_host_app)
```

```qml
import QtQuick
import NodeTool.UiPrimitives as Ui

Ui.Surface {
    variant: Ui.Surface.Panel

    Ui.EditorButton {
        text: "Apply"
        variant: Ui.EditorButton.Primary
        density: Ui.EditorButton.Compact
        onClicked: host.apply()
    }
}
```

## Theme, metrics, and typography

Five QML singletons provide tokens and host hooks: `Ui.Theme`, `Ui.Typography`, `Ui.Metrics`, `Ui.Icons`, and `Ui.TooltipHost`.

### Theme and scaling

- `Ui.Theme.preference` accepts `Ui.Theme.System`, `Ui.Theme.Dark`, or `Ui.Theme.Light`.
- `Ui.Theme.systemScheme` accepts `Ui.Theme.Unknown`, `Ui.Theme.Dark`, or `Ui.Theme.Light`. Unknown system appearance resolves to dark.
- The host shell supplies positive `uiScale`, `textScale`, and `reducedMotion`. `Ui.Theme` owns no settings persistence or OS subscriptions.
- `Ui.Metrics` values scale by `uiScale`; font sizes scale by both `uiScale` and `textScale`. Qt applies device pixel ratio separately.
- `Ui.Theme` also carries the node graph tokens (`graphCanvas`, `graphNode`, `fieldSurface`, and related names), documented in [DESIGN.md](DESIGN.md#graph-tokens).

### Text, icons, and provider logos

- `Ui.Text.role` uses `Ui.Typography.SansTitle`, `SansBody`, `SansLabel`, `SansCaption`, `MonoCode`, `MonoStrong`, `MonoLabel`, or `MonoCaption`.
- `Ui.Text.tone` and `Ui.Icon.tone` use `Ui.Text.Primary`, `Secondary`, `Disabled`, `OnAccent`, `Success`, `Warning`, `Error`, or `Info`.
- `Ui.Text.domainColor` and `Ui.Icon.domainColor` accept a feature-owned semantic color for document or media visuals. Chrome uses `tone`.
- `Ui.Text.weight` takes `Font.Normal`, `Font.Medium`, or `Font.DemiBold` and defaults to the role's weight, matching the web `Text` `weight` prop. Other values warn and fall back to the role's weight.
- `Ui.Text.tight` sets a line height of 1 for single-line chrome rows. Do not set `font.weight` or `lineHeight` on `Ui.Text`.
- `Ui.Icon` looks up `name` in `Ui.Icons` (24x24 Material SVG path data) and takes a named `Ui.Metrics.icon*` value for `size`.
- `Ui.ProviderIcon` takes `entry`, `size` (default `Ui.Metrics.iconSm`), and `tone`. It renders bundled SVG logos from `resources/icons/providers/` (and `providers-light/` for monochrome logos on light themes) and falls back to a two-letter caption when the provider key is unknown.
- Custom native text renderers can bind `Ui.Typography.font(role)` to receive the approved family, pixel size, and weight for any role. Canvas renderers use `Ui.Typography.canvasFont(role)` for the equivalent CSS font string.

### Bundled fonts and platform fallback

The bundled Inter and JetBrains Mono files (weights 400, 500, and 600) use TrueType so native and offscreen Qt font engines load the same faces. They were decompressed from the WOFF2 fonts with `woff2_decompress` and cover Latin subsets. The regular faces include U+0301 combining acute but not the tested U+0105, U+0416, U+03A9, U+4E2D, U+0645, or U+1F600 samples. Qt selects installed platform fallback fonts for missing glyphs.

Windows offscreen runs set `QT_QPA_FONTDIR` to `%WINDIR%/Fonts` so the FreeType backend can discover those fonts. A macOS offscreen sample selected SF Arabic, Apple Simplified Chinese, and Apple Color Emoji. Fallback family, shaping, emoji presentation, and coverage vary by platform. Test each translation and input method on its target system; these samples do not describe every glyph in a script. See [DESIGN.md](DESIGN.md) and [resources/licenses/](resources/licenses/).

## Controls and inputs

### Buttons and triggers

| Type | Summary |
| --- | --- |
| `Ui.EditorButton` | Primary button primitive supporting densities, variants, icons, loading state, tooltips, and menu triggers |
| `Ui.ToolbarIconButton` | Flat, compact, icon-only `Ui.EditorButton` preset |
| `Ui.CloseButton` | Icon-only close action (`ToolbarIconButton` with `iconName: "close"`) with standard button accessibility and tooltip properties |
| `Ui.MenuButton` | `Ui.EditorButton` bound to a `menu` popup (or lazy `menuComponent`); toggles the popup, reports expanded accessibility state, and returns focus on close |
| `Ui.ChipMenu` | Compact pill displaying the selected option with an optional `iconName` and menu popup |
| `Ui.SelectionCard` | Square preview above a name and subtitle badge with button pointer, keyboard, focus, and disabled behavior |

- `Ui.EditorButton`:
  - `density` uses `Ui.EditorButton.Compact`, `Standard`, or `Comfortable`. Compact and standard controls have minimum heights of 28 and 32 logical pixels; text may increase either height.
  - `variant` uses `Ui.EditorButton.Default`, `Primary`, `Flat`, `Destructive`, or `Outlined`.
  - `EditorButton.Outlined` is the web editor button: accent ink on an accent outline, a 28 logical pixel height at any density, and a caption label in medium weight. With `Outlined`, `highlighted` fills it with the accent and `flat` drops the outline and uses secondary ink. A disabled `Outlined` button has no fill.
  - `providerEntry` selects a provider logo in place of `iconName`. `trailingIconName` sets a catalog icon on the trailing edge; the control handles mirrored layout and label elision.
  - `contentAlignment` accepts `Qt.AlignLeft`, `Qt.AlignHCenter`, or `Qt.AlignRight`. `textRole` selects the label typography role (default `Ui.Typography.SansLabel`). `iconSize` takes a named `Ui.Metrics.icon*` value (default `Ui.Metrics.iconSm`).
  - `iconTone` and `textTone` accept `Ui.Text` semantic tones. `iconColor` takes a feature-owned icon color, matching `Ui.Icon.domainColor`.
  - `menuButton` marks a menu trigger and `menuExpanded` reports its open state independently of `checked`.
  - `shortcutText` is display only; the host owns accelerator registration.
  - Set `display: AbstractButton.IconOnly` on a button without a label so it shows its `accessibleName` as a tooltip.
- `Ui.ChipMenu` takes `options` (`{value, label, enabled?}`) and `value`, then emits `valueCommitted(value)`. Its `popup` supports explicit cancellation. Pointer and Enter/Space activation open the menu, arrow keys move between options, and selection or Escape returns focus to the chip.
- `Ui.SelectionCard` takes `text`, `subtitle`, `placeholderIcon`, optional `preview` component, and `checked`. The preview is disabled so a click anywhere on the card reaches the card and controls inside the preview take no focus. The host owns image resolution and selection commits.

### Selection, tabs, and toggles

- `Ui.Select` takes `value`, `options` entries `{label, value, enabled?}`, `accessibleName`, `enabled`, `readOnly`, `valid`, `errorText`, and `density`. It emits `valueCommitted(value)` only for a user choice. The caller owns the value.
- `Ui.TabBar` takes `tabs` entries `{label, value, iconName?, count?, active?, enabled?, disabledReason?, objectName?}`, `value`, `accessibleName`, and `appearance` (`Ui.TabBar.Underline` or `Filled`). A tab with `disabledReason` is disabled and shows the reason as a tooltip. `active` on an entry overrides comparison with `value` for strips whose tabs toggle independently. Left and Right move focus, Home and End jump, and Enter and Space choose. It emits `valueCommitted(value)`; the caller owns the value.
- `Ui.DocumentTabStrip` takes `tabs` entries `{title, closable?, renamable?, busy?, modified?, accent?}` and `currentIndex`, and scrolls horizontally. Tabs close from a close button or middle click. It emits `tabActivated(index)`, `closeRequested(index)`, `contextMenuRequested(index, globalPosition)`, `renameRequested(index)`, `renameCommitted(index, title)`, and, when `reorderable` is true, `tabMoved(from, to, after)`. Double clicking a `renamable` tab sets `renamingIndex`, showing an inline field. A cut-off title shows its full text after `titleTooltipDelay`. The caller owns tab order and `currentIndex`. `scrollOffset` and `scrolled(offset)` let the host keep scroll position, and `objectNameFor(role, index)` and `accessibleNameFor(tab)` let a host name the parts.
- `Ui.SegmentedControl` takes `options` entries `{label, value, iconName?, enabled?, reason?, objectName?}`, `value`, `accessibleName`, `density`, and `variant` (`Ui.SegmentedControl.Buttons` or `Tray`). Options have radio semantics, arrow keys choose the previous or next enabled option, and a disabled option shows `reason` as a tooltip. It emits `valueCommitted(value)` only for a user choice.
- `Ui.CheckBox` and `Ui.Toggle` retain native `checked`, `enabled`, and keyboard semantics and emit `checkedChangedByUser(bool)` only for user changes.

### Text, numeric, and color fields

All text, numeric, and color fields emit the edit transaction signals `editStarted()`, `valuePreviewed(value)`, `valueCommitted(value)`, and `editCanceled()`. Field borders lift on hover. `cancelEdit()` discards the draft; invalid focus loss cancels and restores the latest authoritative value, and hosts roll back previewed document changes.

- `Ui.TextField` takes string `value`, `accessibleName`, `readOnly`, `enabled`, `valid`, `errorText`, `density`, `suffix`, `leadingIcon`, `clearable`, and `swatch` with `swatchColor` for a color swatch at the leading edge.
- `Ui.TextArea` takes string `value` and common field properties. `Ui.TextArea.variant` is `Ui.TextArea.Field`, `Plain`, `Bubble`, `Code`, `Quiet`, `Node`, or `NodeEditing`. `Quiet` is transparent until hovered or focused. `role` and inherited `textFormat` choose typography and rich text behavior. A `Compact` `TextArea` tightens vertical padding.
- `Ui.NumberField` takes numeric `value`, `displayValue`, `unit`, `from`, `to`, `stepSize`, `integer`, `minDecimals`, `showSlider`, `showSteppers`, `scrubbable`, `quiet`, `quietColor`, and common field properties.
  - `previewWhileTyping` defaults to `true`. Set it to `false` to defer typed drafts until commit while retaining arrow-key, stepper, and scrub previews.
  - When `scrubbable` is `true` on an unfocused field, clicking focuses and selects the text while dragging horizontally past the drag threshold scrubs the value in a single `editStarted()` / `valueCommitted()` transaction. Shift and vertical distance outside the field reduce scrub speed and show a speed badge.
  - Finite `from` and `to` bounds show a fill bar when `showSlider` is `true`.
  - `showSteppers` (defaulting to `integer`) shows hover-revealed decrement and increment controls with press-and-hold repeat.
  - Mouse wheel steps only while the field has focus.
- Enter in `Ui.TextField` and `Ui.NumberField` commits a valid draft, then emits `accepted()` for the host's default action.
- Node variants: `Ui.TextField.variant` and `Ui.NumberField.variant` accept `Field`, `Node`, or `NodeEditing`, and `Ui.TextArea` accepts the same two node values. `Node` is the node editor field: a `Theme.fieldSurface` fill (`fieldSurfaceFocus` when focused, `fieldSurfaceDisabled` when disabled) with a transparent idle border, a focus border, and an error border when `valid` is false. `NodeEditing` is the editor overlaid on a field painted on a node card: it keeps `surfaceInput`, always shows the focus border, and on `NumberField` also shows the error border for an unparsable draft. Neither variant changes padding or height; use `Ui.Metrics.nodeFieldPadding` and `Ui.Metrics.nodeFieldHeight` for the inspector row.
- `Ui.ColorField` takes a hex string `value` (`#rrggbb` or `#rrggbbaa`), `allowAlpha`, `readOnly`, `density`, and `accessibleName`. It pairs a clickable color swatch opening a palette and RGBA slider popover with an inline hex `Ui.TextField`. Escape restores the baseline color and an external `value` change cancels any active edit.

### Sliders, faders, and meters

- `Ui.Slider` takes `value`, `from`, `to`, `stepSize`, `origin`, `resetValue`, `resetOnDoubleTap`, `accessibleName`, `enabled`, and `density`. It emits `editStarted()`, `valuePreviewed(real)`, `valueCommitted(real)`, and `editCanceled()`; the host rolls back previews after cancellation. `reset()` starts and commits a reset transaction. When `resetOnDoubleTap` is set, the slider owns that gesture: a single tap commits after the platform double-click interval, and a drag commits on release.
- `Ui.Fader` is a vertical normalized `[0, 1]` fader taking `value`, `marks` (`[{position, label}]`), `stepSize`, `resetValue`, `cancelOnFocusLoss`, `customEndKey`, `accessibleName`, `accessibleValueText`, and cap properties (`capWidth`, `capHeight`, `capRadius`, `capColor`, `capCenterLine`). Shift scales drag and keyboard steps by 0.1, double click and Delete/Backspace reset to `resetValue`, and Escape cancels an active edit. It emits `editStarted()`, `valuePreviewed(real)`, `valueCommitted(real)`, `editCanceled()`, and `endKeyRequested()` when `customEndKey` is true.
- `Ui.LevelMeter` renders vertical or `horizontal` audio meters from array properties (`levels`, `held`, `clipped`, `channelStates`) or stereo `scalar` properties (`levelLeft`/`levelRight`, `heldLeft`/`heldRight`, `clippedLeft`/`clippedRight`, `stateLeft`/`stateRight`), with `warningThreshold`, optional vertical `scaleGradient`, and `accessibleName`. Tapping emits `resetRequested()`.

## Layout, surfaces, and overlays

### Surfaces, containers, and scrolling

- `Ui.Surface.variant` is `Ui.Surface.Canvas`, `Panel`, `Input`, or `Overlay`. `selected` switches the border to `Theme.borderFocus`. `elevated` adds a transient overlay shadow on hardware renderers; software rendering uses the border alone because the unblurred shadow is clipped by overlay hosts.
- `Ui.Separator.orientation` uses `Qt.Horizontal` or `Qt.Vertical`.
- `Ui.PanelHeader.text` supplies the header label; its default content holds trailing actions.
- `Ui.InspectorCard` wraps a padded `Column` inside `Ui.Surface` (`spacing` aliases column spacing).
- `Ui.InspectorRow` lays out `leading`, `label` (with optional `labelWidth`), default `valueContent`, and `trailing` in a horizontal row.
- `Ui.InspectorSection` provides a collapsible section with `title`, `expanded`, `leading`, `headerActions`, default `body`, and `expansionRequested(bool)`.
- `Ui.ListRow.active` supplies selection appearance; its default content holds the row's label and nested actions, inheriting button activation. `flat: true` removes padding and minimum height so the row supplies only activation and hover, selected, pressed, and focus backgrounds while children position against its size.
- `Ui.ScrollBar` retains native position, size, orientation, and policy.
- `Ui.ScrollArea` is a clipped scroll view with `Ui.ScrollBar` on both axes. Its content is as wide as the view unless `contentWidth` is set.

### Popovers, menus, dialogs, and tooltips

- `Ui.Popover.openAt(item)` anchors to an item and returns focus to it on close. `Ui.Popover.contentItem` is its explicit body layout slot; popup content is supplied by the caller.
- `Ui.ContextMenu.openAt(item)` anchors to an item and returns focus to it on close. `Ui.ContextMenu.popupAt(item, x, y)` opens at a point of an item and keeps the menu inside the window.
  - Hand-built menus use `Ui.MenuItem` (inherits native menu-item and Action semantics; `reasonText` shows under the label while disabled), `Ui.MenuSeparator`, and `Ui.MenuHeader`.
  - Data-driven menus set `Ui.ContextMenu.entries` to a list of maps with `id`, `label`, `icon`, `shortcut`, `tooltip`, `reason`, `enabled`, `destructive`, `checked` (checkmark), and `submenu` (nested list). A map with only `separator: true` inserts a divider and one with only `header` inserts a section label. A chosen entry emits `entryTriggered(id)`. Setting `entries` rebuilds the menu, including while open.
- `Ui.Dialog.contentItem` is its explicit body layout slot. The module owns the header, background, and focus behavior; `returnFocusTo` supplies the focus target on close.
- `Ui.Tooltip.trigger` identifies the anchor; inherited `text`, `visible`, and `delay` control the message and timing. One tooltip is visible at a time. Movement of the trigger or its ancestors dismisses it, and pointer presses, scrolling, key presses, and focus changes dismiss stale help. Use `Ui.Tooltip` instead of attached Qt tooltips.
- Host-routed tooltips: a host whose panels are small `QQuickWidget`s where an overlay clips sets `Ui.TooltipHost.routeToHost` and connects `Ui.TooltipHost.requested(text)`. A tooltip that its overlay cannot place beside its trigger stays invisible and sends its text to the host; an empty text hides it.
- `Ui.ShortcutHint` renders its inherited text in the `MonoCaption` role.

## Feedback and status

- `Ui.Status` takes `status` (`Ui.Status.Success`, `Warning`, `Error`, `Info`), `message`, and `wrap` (wraps a long message; without it the message elides on one line).
- `Ui.Banner` takes `status`, `message` (wraps long messages), `textFormat` (defaults to `Text.PlainText` so server errors display literally), optional `actionText` emitting `actionTriggered()`, `retryable` showing Retry (`retryRequested()`), and `reportable` showing Report (`reportRequested()`). The host decides what retry and report do.
- `Ui.EmptyState` exposes `title`, `message`, optional `actionText`, `actionEnabled`, and `actionTriggered()`. A positive `maxTextWidth` wraps and centers its text and action.
- `Ui.Toast` shows a short confirmation on the overlay surface (`elevated: true`). `show(message)` replaces the message on screen and hides it after `duration` milliseconds (`2600` by default); `hide()` hides it immediately. The host positions it. It takes no pointer input, announces itself as `Accessible.AlertMessage`, and fades only when motion is allowed.
- `Ui.StatusDot.active` selects primary (`Theme.accentPrimary`) or neutral (`Theme.textSecondary`) status ink.
- `Ui.Chip` is a small read-only label with `text`, `variant` (`Ui.Chip.Scrim` over media, `Ui.Chip.Tone` on a control surface), `tone`, `ink`, `maximumWidth`, and `elide`. It hides when `text` is empty.
- `Ui.Progress` renders determinate progress; `indeterminate` runs only while visible and motion is allowed (reduced motion keeps a static segment).
- `Ui.BusyIndicator` accepts `running` and `accessibleName` and stops animation when hidden, inactive, or `Theme.reducedMotion` is set.

## Ownership and threading invariants

- **Caller-owned state**: Controls never mutate document models or application settings. Selection controls emit `valueCommitted` or `checkedChangedByUser` only on user interaction; continuous and text controls bracket edits with `editStarted`, `valuePreviewed`, `valueCommitted`, and `editCanceled` so hosts own commit and rollback.
- **GUI thread only**: All QML types and private C++ helpers (`PressCancel`, `TooltipTracker`) execute on the Qt GUI thread. `TooltipTracker` enforces single-tooltip visibility via a static `QPointer<TooltipTracker>` on the GUI thread.
- **Module isolation**: `native/ui_primitives` links only public Qt6 modules and must not reference feature modules (`NodeTool.Timeline`, `NodeTool.Chat`, `NodeTool.ModelPicker`), `FFmpeg`, `QRhi`, `GuiPrivate`, `web/`, or npm/Node tools.

## Build, test, and verification

### Standalone build and CTest

```bash
cmake -S native/ui_primitives -B native/ui_primitives/build -G Ninja -DBUILD_TESTING=ON
cmake --build native/ui_primitives/build
ctest --test-dir native/ui_primitives/build --output-on-failure
```

CTest runs `ui_gallery_smoke`, `ui_primitives_tests`, and `ui_accessibility_tests` with `QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software`.

### Visual regression gallery

Capture the full dark/light, standard/narrow RTL, display-scale (`1,1.25,1.5,2`), UI-scale (`0.75,1,1.5,2`), and text-scale (`1,1.5,2`) matrix from `native/ui_primitives`:

```bash
python3 tools/capture_gallery.py --build build
python3 tools/capture_gallery.py --build build --verify
```

- `--verify` compares the reviewed cases in `tests/visual/gallery/<platform>-<architecture>/manifest.json`. A selected case without an image fails.
- The macOS references are pinned to macOS 27.0, arm64, Qt 6.12.0, the offscreen software renderer, and the bundled Inter face.
- The gallery rejects font fallback for its title before saving any frame.
- An unmatched platform or Qt runtime has no accepted visual reference.
- Pixel comparison allows a maximum channel difference of 2 in at most 0.1% of pixels.
- The full capture matrix checks flow bounds without accepting new pixels automatically.
- Native CI runs the capture matrix on Linux, macOS, and Windows and uploads frames, capture log, and render environment. Each capture fails if a control exceeds its flow bounds or the title does not render in bundled Inter. CI compares pixels only when platform, architecture, OS version, Qt runtime, and offscreen software renderer exactly match a reviewed manifest. The current macOS 15 runner does not match the macOS 27 reference, so its uploaded frames are bounds evidence rather than a golden comparison. Linux and Windows also need reviewed references before CI can compare their pixels.

### Performance, design, and dependency audits

```bash
npm run check:native-performance
npm run check:native-performance -- --update
python3 native/ui_primitives/tools/check_design.py
python3 native/ui_primitives/tools/check_dependencies.py
python3 -m unittest discover -s native/ui_primitives/tests -p "test_*.py"
```

- `npm run check:native-performance` checks per-file Qt Quick performance debt in `native/*/qml` and `native/*/src`; `-- --update` saves lower baseline counts.
- `tools/check_design.py` audits native QML files for disallowed raw controls, raw text items, and hardcoded metrics.
- `tools/check_dependencies.py` and `tools/check_isolated_build.py` verify that native presentation modules build and test without web sources, npm packages, or Node tools.

## Related

- [DESIGN.md](DESIGN.md) — native palette, graph tokens, type scale, spacing, and motion recipes
- [PERFORMANCE.md](PERFORMANCE.md) — Qt Quick rendering, model, delegate, and measurement rules
- [AGENTS.md](AGENTS.md) — module constraints for `ui_primitives`
- [ALIGNMENT.md](ALIGNMENT.md) — web-to-native presentation alignment notes
- [../AGENTS.md](../AGENTS.md) — repository-wide native C++/Qt rules
- [resources/licenses/](resources/licenses/) — Inter, JetBrains Mono, MUI, and Material Icons licenses
