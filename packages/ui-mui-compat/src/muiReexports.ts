/**
 * Low-level MUI re-exports
 *
 * The single sanctioned F5 compatibility home for the structural / control MUI
 * components that the web app still needs while it drains off MUI (lists,
 * dialog sub-parts, form controls, plain menus/selects/switches, tabs, etc.).
 *
 * This package is private to layer F5 (`web/`). No `F0`, `FS`, `F1`, `F2`,
 * `F3`, or `F4` package may depend on or import `@nodetool-ai/ui-mui-compat`.
 *
 * Prefer a semantic primitive from `@nodetool-ai/ui` when one fits
 * (`ToolbarIconButton` over `IconButton`, `SelectField` over `Select`,
 * `LabeledSwitch` over `Switch`, `TabGroup` over `Tabs`, `CollapsibleSection`
 * over `Accordion`, …). Reach for these low-level forms only when a web screen
 * still requires the raw MUI building block.
 */

// Type-only MUI re-exports still referenced by web callers (0 runtime MUI component re-exports remain)
export type { SelectChangeEvent } from "@mui/material";
