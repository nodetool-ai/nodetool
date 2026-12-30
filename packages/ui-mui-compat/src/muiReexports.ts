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

// List family
export {
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  ListItemAvatar,
  ListItemSecondaryAction,
  ListSubheader
} from "@mui/material";
export type {
  ListProps,
  ListItemProps,
  ListItemButtonProps,
  ListItemIconProps,
  ListItemTextProps,
  ListItemAvatarProps,
  ListSubheaderProps
} from "@mui/material";

// Dialog sub-parts (the `Dialog` shell itself is the richer @nodetool-ai/ui Dialog primitive)
export {
  DialogTitle,
  DialogContent,
  DialogContentText,
  DialogActions
} from "@mui/material";
export type {
  DialogTitleProps,
  DialogContentProps,
  DialogContentTextProps,
  DialogActionsProps
} from "@mui/material";

// Form controls
export {
  FormControl,
  FormGroup,
  FormHelperText,
  FormControlLabel,
  InputLabel,
  InputAdornment,
  OutlinedInput,
  Input
} from "@mui/material";
export type {
  FormControlProps,
  FormGroupProps,
  FormHelperTextProps,
  FormControlLabelProps,
  InputLabelProps,
  InputAdornmentProps,
  OutlinedInputProps,
  InputProps
} from "@mui/material";

// Plain menus, selects, switches, inputs, buttons
export {
  Menu,
  MenuItem,
  MenuList,
  Select,
  Switch,
  TextField,
  IconButton,
  Button,
  ButtonBase,
  Drawer,
  Fab
} from "@mui/material";
export type {
  MenuProps,
  MenuItemProps,
  MenuListProps,
  SelectProps,
  SelectChangeEvent,
  SwitchProps,
  TextFieldProps,
  IconButtonProps,
  ButtonProps,
  ButtonBaseProps,
  DrawerProps,
  FabProps
} from "@mui/material";

// Disclosure
export { Accordion, AccordionSummary, AccordionDetails } from "@mui/material";
export type {
  AccordionProps,
  AccordionSummaryProps,
  AccordionDetailsProps
} from "@mui/material";

// Tabs
export { Tabs, Tab } from "@mui/material";
export type { TabsProps, TabProps } from "@mui/material";

// Toggle buttons
export { ToggleButton, ToggleButtonGroup } from "@mui/material";
export type { ToggleButtonProps, ToggleButtonGroupProps } from "@mui/material";

// SvgIcon, for call sites that draw a glyph no icon set ships
export { default as SvgIcon } from "@mui/material/SvgIcon";
export type { SvgIconProps } from "@mui/material/SvgIcon";

// Overlay / transition / chrome
export { Modal, Fade, LinearProgress } from "@mui/material";
export type {
  ModalProps,
  FadeProps,
  LinearProgressProps
} from "@mui/material";

// Raw escape hatches for the two components whose richer primitives
// (`Dialog`, `Autocomplete`) intentionally reshape the API.
export { Autocomplete as MuiAutocomplete, Dialog as MuiDialog } from "@mui/material";
export type {
  AutocompleteProps as MuiAutocompleteProps,
  DialogProps as MuiDialogProps
} from "@mui/material";
