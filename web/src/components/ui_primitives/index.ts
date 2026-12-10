/**
 * UI Primitives
 *
 * Re-exports all UI primitives for easy importing.
 * These primitives follow semantic design principles and are theme-driven.
 */

// Export slider components
export { NodeSlider } from "./NodeSlider";
export type { NodeSliderProps } from "./NodeSlider";

export { Slider } from "./Slider";
export type { SliderProps } from "./Slider";
export { Knob } from "./Knob";
export type { KnobProps } from "./Knob";
export { Fader } from "./Fader";
export type { FaderProps, FaderMark } from "./Fader";
export { LevelMeter, linearToDb } from "./LevelMeter";
export type { LevelMeterProps } from "./LevelMeter";

// Export dialog primitives
export { Dialog } from "./Dialog";
export type { DialogProps } from "./Dialog";

export { DialogActionButtons } from "./DialogActionButtons";
export type { DialogActionButtonsProps } from "./DialogActionButtons";

export { ToolbarIconButton } from "./ToolbarIconButton";
export { AssistantToggle } from "./AssistantToggle";
export { Toolbar, ToolbarGroup, ToolbarDivider, TOOLBAR_HEIGHT } from "./Toolbar";
export type {
  ToolbarProps,
  ToolbarGroupProps,
  ToolbarDensity
} from "./Toolbar";
export { FloatingToolbar } from "./FloatingToolbar";
export type { FloatingToolbarProps } from "./FloatingToolbar";
export { StatusBar, StatusBarItem, SaveState } from "./StatusBar";
export type {
  StatusBarProps,
  StatusBarItemProps,
  SaveStateProps,
  SaveStateValue
} from "./StatusBar";
export type { ToolbarIconButtonProps } from "./ToolbarIconButton";
export { DocumentBar, DOCUMENT_BAR_HEIGHT } from "./DocumentBar";
export type {
  DocumentBarProps,
  DocumentBarRender,
  DocumentBarSlots
} from "./DocumentBar";
export { SaveStatus } from "./SaveStatus";
export type { SaveStatusProps, SaveStatusValue } from "./SaveStatus";
export { ModeSwitch } from "./ModeSwitch";
export type { ModeSwitchProps, ModeSwitchOption } from "./ModeSwitch";
export { PageLayout } from "./PageLayout";
export type { PageLayoutProps } from "./PageLayout";
export { PageHeader } from "./PageHeader";
export type { PageHeaderProps, PageHeaderVariant } from "./PageHeader";

// Export shortcut hint component
export { ShortcutHint } from "./ShortcutHint";
export type { ShortcutHintProps } from "./ShortcutHint";

export { NavButton } from "./NavButton";
export type { NavButtonProps } from "./NavButton";
export { RailButton } from "./RailButton";
export type { RailButtonProps } from "./RailButton";

export { CreateFab } from "./CreateFab";
export type { CreateFabProps } from "./CreateFab";

export { PlaybackButton } from "./PlaybackButton";
export type { PlaybackButtonProps, PlaybackState, PlaybackAction } from "./PlaybackButton";

export { RunWorkflowButton } from "./RunWorkflowButton";
export type { RunWorkflowButtonProps } from "./RunWorkflowButton";

export { ExpandCollapseButton } from "./ExpandCollapseButton";
export type { ExpandCollapseButtonProps } from "./ExpandCollapseButton";


export { RefreshButton } from "./RefreshButton";
export type { RefreshButtonProps } from "./RefreshButton";

export { SelectionControls } from "./SelectionControls";
export type { SelectionControlsProps } from "./SelectionControls";

// New action buttons
export { CopyButton } from "./CopyButton";
export type { CopyButtonProps } from "./CopyButton";
export { Code } from "./Code";
export type { CodeProps } from "./Code";
export { CodeBlock } from "./CodeBlock";
export type { CodeBlockProps } from "./CodeBlock";
export { LogView, LOG_LINE_STYLE, logLevelColor } from "./LogView";
export type { LogViewProps, LogLine, LogLevel } from "./LogView";

export { CloseButton } from "./CloseButton";
export type { CloseButtonProps } from "./CloseButton";

export { DeleteButton } from "./DeleteButton";
export type { DeleteButtonProps } from "./DeleteButton";

export { DownloadButton } from "./DownloadButton";
export type { DownloadButtonProps } from "./DownloadButton";

export { UploadButton } from "./UploadButton";
export type { UploadButtonProps } from "./UploadButton";

export { EditButton } from "./EditButton";
export type { EditButtonProps } from "./EditButton";

export { SettingsButton } from "./SettingsButton";
export type { SettingsButtonProps } from "./SettingsButton";

// Display & feedback primitives
export { ZoomControls } from "./ZoomControls";
export type { ZoomControlsProps } from "./ZoomControls";

// Re-export the memoized default (not the raw named export) so barrel
// consumers keep memoization.
export { default as FavoriteButton } from "./FavoriteButton";
export type { FavoriteButtonProps } from "./FavoriteButton";

export { EmptyState } from "./EmptyState";
export type { EmptyStateProps, EmptyStateVariant } from "./EmptyState";

export { LoadingSpinner } from "./LoadingSpinner";
export { ButtonSpinner, BUTTON_SPINNER_SIZE } from "./ButtonSpinner";
export type { ButtonSpinnerProps, ButtonSpinnerSize } from "./ButtonSpinner";
export type { LoadingSpinnerProps } from "./LoadingSpinner";

export { default as MagicGenerationFill } from "./MagicGenerationFill";
export {
  runningGradientAnimation,
  runningGradientBackground
} from "./runningGradient";

export { ShimmerText } from "./ShimmerText";
export type { ShimmerTextProps } from "./ShimmerText";

export { ThinkingIndicator } from "./ThinkingIndicator";
export type { ThinkingIndicatorProps } from "./ThinkingIndicator";

export { ProgressBar } from "./ProgressBar";
export type { ProgressBarProps } from "./ProgressBar";

export { ExternalLink } from "./ExternalLink";
export type { ExternalLinkProps } from "./ExternalLink";

export { StatusPill, statusPillColors } from "./StatusPill";
export type { StatusPillProps, StatusPillTone } from "./StatusPill";

export { StatusIndicator } from "./StatusIndicator";
export type { StatusIndicatorProps, StatusType } from "./StatusIndicator";
export { GENERATION_STATUS } from "./generationStatus";
export type { GenerationStatus, GenerationStatusVisual } from "./generationStatus";

export { HighlightText } from "./HighlightText";

export { TagInput } from "./TagInput";
export type { TagInputProps, TagValidationResult } from "./TagInput";

export { ThemeRoot } from "./ThemeRoot";
export type { ThemeRootProps } from "./ThemeRoot";

export { AutocompleteTagInput } from "./AutocompleteTagInput";
export type { AutocompleteTagInputProps } from "./AutocompleteTagInput";

// Navigation & Layout primitives
export { SearchInput } from "./SearchInput";
export type { SearchInputProps } from "./SearchInput";

export { Breadcrumbs } from "./Breadcrumbs";
export type { BreadcrumbsProps, BreadcrumbItem } from "./Breadcrumbs";

export { CountBadge } from "./CountBadge";
export type { CountBadgeProps } from "./CountBadge";

export { StatusDot } from "./StatusDot";
export type { StatusDotProps, StatusDotTone } from "./StatusDot";

export { MediaLabel } from "./MediaLabel";
export type { MediaLabelProps, MediaLabelCorner } from "./MediaLabel";

export { UndoRedoButtons } from "./UndoRedoButtons";
export type { UndoRedoButtonsProps } from "./UndoRedoButtons";

export { MenuItemPrimitive } from "./MenuItemPrimitive";
export type { MenuItemPrimitiveProps } from "./MenuItemPrimitive";

export { HelpButton } from "./HelpButton";
export type { HelpButtonProps, HelpIconVariant } from "./HelpButton";

export { DocsHelpLink } from "./DocsHelpLink";
export type { DocsHelpLinkProps } from "./DocsHelpLink";

// New composite/state buttons
export { StateIconButton } from "./StateIconButton";
export type { StateIconButtonProps } from "./StateIconButton";

export { LabeledToggle } from "./LabeledToggle";
export type { LabeledToggleProps } from "./LabeledToggle";

export { CircularActionButton } from "./CircularActionButton";
export type { CircularActionButtonProps } from "./CircularActionButton";

export { ActionButtonGroup } from "./ActionButtonGroup";
export type { ActionButtonGroupProps } from "./ActionButtonGroup";

// Re-export editor_ui primitives for convenience
export {
  NodeTextField,
  NodeSwitch,
  NodeSelect,
  NodeMenuItem,
  EditorButton,
  EditorMenu,
  EditorMenuItem
} from "../editor_ui";
export type {
  NodeTextFieldProps,
  NodeSwitchProps,
  NodeSelectProps,
  NodeMenuItemProps,
  EditorButtonProps
} from "../editor_ui";

// Re-export utilities
export {
  editorClassNames,
  reactFlowClasses,
  cn,
  stopPropagationHandlers,
  textFieldNodragSlotProps,
  editorUiClasses
} from "../editor_ui/editorUtils";

// Re-export context
export {
  EditorUiProvider,
  useEditorScope
} from "../editor_ui/EditorUiContext";
export type { EditorUiScope } from "../editor_ui/EditorUiContext";

// Layout primitives
export { Box } from "./Box";
export type { BoxProps } from "./Box";

export { InspectorFieldRow } from "./InspectorFieldRow";
export { InspectorSelect } from "./InspectorSelect";
export type { InspectorSelectProps } from "./InspectorSelect";
export { InspectorSectionTitle, InspectorSection } from "./InspectorSection";
export type { InspectorSectionTitleProps, InspectorSectionProps, InspectorSectionAction } from "./InspectorSection";
export { InspectorToggleRow } from "./InspectorToggleRow";
export type { InspectorToggleRowProps } from "./InspectorToggleRow";
export { InspectorStaticValue } from "./InspectorStaticValue";
export type { InspectorStaticValueProps } from "./InspectorStaticValue";
export { BatchedColorInput } from "./BatchedColorInput";
export type { BatchedColorInputProps } from "./BatchedColorInput";
export { InspectorValueInput } from "./InspectorValueInput";
export type { InspectorValueInputProps, InspectorValueScrub, InspectorValueGesture } from "./InspectorValueInput";
export { NumberField } from "./NumberField";
export type { NumberFieldProps } from "./NumberField";
export { numberFieldHeight, numberFieldSurfaceStyles, numberFieldTextStyles, numberFieldUnitStyles, numberFieldPaddingX } from "./NumberField";
export { NumericField } from "./NumericField";
export type { NumericFieldProps } from "./NumericField";
export { TreeRow } from "./TreeRow";
export type { TreeRowProps } from "./TreeRow";

export { FlexColumn } from "./FlexColumn";
export type { FlexColumnProps } from "./FlexColumn";

export { FlexRow } from "./FlexRow";
export type { FlexRowProps } from "./FlexRow";

export { Stack } from "./Stack";
export type { StackProps } from "./Stack";

export { Container } from "./Container";
export type { ContainerProps } from "./Container";

// Surface primitives
export { Card, CardHeader, CardBody, CardActions } from "./Card";
export type { CardProps, CardHeaderProps } from "./Card";
export { StatCard } from "./StatCard";
export type { StatCardProps } from "./StatCard";

export { Panel } from "./Panel";
export type { PanelProps } from "./Panel";
export { PanelHeader, PANEL_HEADER_HEIGHT } from "./PanelHeader";
export type { PanelHeaderProps } from "./PanelHeader";

// Typography primitives
export { Text } from "./Text";
export type { TextProps } from "./Text";

export { Label } from "./Label";
export type { LabelProps } from "./Label";

export { Caption } from "./Caption";
export type { CaptionProps } from "./Caption";

// Spacing utilities
export {
  SPACING,
  SPACING_PX,
  SPACING_STEPS,
  GAP,
  PADDING,
  MARGIN,
  getSpacingPx,
  createPadding,
  resolveSpacing,
  snapSpacing
} from "./spacing";
export type { SpacingStep, SpacingValue } from "./spacing";

// Design tokens
export { STUDIO_ASSISTANT_WIDTH } from "./tokens";
export {
  MOTION,
  Z_INDEX,
  BORDER_RADIUS,
  CONTROL,
  ICON_SIZE,
  TYPOGRAPHY,
  EYEBROW,
  FONT_WEIGHT,
  FONT_SIZE_SANS,
  FONT_SIZE_MONO,
  scrollbarStyles,
  thinScrollbarStyles,
  reducedMotion
} from "./tokens";

// Shared styles for the sidebar document list panels
export { listPanelStyles } from "./listPanelStyles";
export {
  focusRing,
  selectableRowStyles,
  selectedRowStyles,
  selectableTileStyles,
  selectedTileStyles
} from "./selectionStyles";
export {
  MENU_ICON_SIZE,
  MENU_MIN_WIDTH,
  menuPaperStyles,
  menuListStyles,
  menuGroupHeaderStyles,
  menuItemStyles,
  menuItemDestructiveStyles,
  menuShortcutStyles
} from "./menuStyles";
export { ListPanelItem } from "./ListPanelItem";
export type { ListPanelItemProps } from "./ListPanelItem";
export { DocumentListPanel } from "./DocumentListPanel";
export type {
  DocumentListPanelDocument,
  DocumentListPanelProps
} from "./DocumentListPanel";

// Keyboard activation for non-native-button click targets
export { activateOnKey } from "./keyboardActivation";

// New primitives - Phase 2

export { TruncatedText } from "./TruncatedText";
export type { TruncatedTextProps } from "./TruncatedText";

export { ScrollArea } from "./ScrollArea";
export type { ScrollAreaProps } from "./ScrollArea";

export { Divider } from "./Divider";
export type { DividerProps } from "./Divider";

export { Chip } from "./Chip";
export type { ChipProps } from "./Chip";

export { AlertBanner } from "./AlertBanner";
export type { AlertBannerProps } from "./AlertBanner";

export { ConflictBanner } from "./ConflictBanner";
export type { ConflictBannerProps, ConflictBannerConflict } from "./ConflictBanner";

export { TabGroup, TabPanel } from "./TabGroup";
export type { TabGroupProps, TabPanelProps, TabItem } from "./TabGroup";

// Form composition
export { FieldError } from "./FieldError";
export type { FieldErrorProps } from "./FieldError";
export { FormField } from "./FormField";
export type { FormFieldProps } from "./FormField";

export { FormSection } from "./FormSection";
export type { FormSectionProps } from "./FormSection";

export { FormGrid } from "./FormGrid";
export type { FormGridProps } from "./FormGrid";

export { SectionHeader } from "./SectionHeader";
export type { SectionHeaderProps } from "./SectionHeader";

export { ColorSwatch } from "./ColorSwatch";
export type { ColorSwatchProps } from "./ColorSwatch";

export { CurveEditor } from "./CurveEditor";
export type { CurveEditorProps, CurveKey } from "./CurveEditor";

export { GradientEditor } from "./GradientEditor";
export type { GradientEditorProps, GradientStop } from "./GradientEditor";

export { Overlay } from "./Overlay";
export type { OverlayProps } from "./Overlay";

export { ResponsiveImage } from "./ResponsiveImage";
export type { ResponsiveImageProps } from "./ResponsiveImage";

export { MediaThumbnail, mediaKindFromContentType } from "./MediaThumbnail";
export type {
  MediaThumbnailProps,
  MediaThumbnailAsset,
  MediaThumbnailKind
} from "./MediaThumbnail";

// Phase 3 - Additional primitives

export { PresetCard, presetFamilies } from "./PresetCard";
export type { PresetCardProps } from "./PresetCard";
export { PresetPicker } from "./PresetPicker";
export type { PresetPickerProps } from "./PresetPicker";

export { Tooltip } from "./Tooltip";
export type { TooltipProps } from "./Tooltip";

export { OverlayLayerProvider, useOverlayLayer } from "./OverlayLayer";

export { Popover } from "./Popover";
export type { PopoverProps, PopoverPlacement } from "./Popover";

export { CollapsibleSection } from "./CollapsibleSection";
export type { CollapsibleSectionProps } from "./CollapsibleSection";

export { Collapse } from "./Collapse";
export type { CollapseProps } from "./Collapse";

export { ListGroup, ListItemRow } from "./ListGroup";
export type { ListGroupProps, ListItemRowProps } from "./ListGroup";

export { TextLink } from "./TextLink";
export type { TextLinkProps } from "./TextLink";

export { Skeleton } from "./Skeleton";
export type { SkeletonProps } from "./Skeleton";

export { MobileBottomSheet } from "./MobileBottomSheet";
export type { MobileBottomSheetProps } from "./MobileBottomSheet";

// Phase 4 - Additional primitives

export { Checkbox } from "./Checkbox";
export type { CheckboxProps } from "./Checkbox";
export { Radio, RadioSet } from "./Radio";
export type { RadioProps } from "./Radio";

export { ContextMenu } from "./ContextMenu";
export type { ContextMenuProps } from "./ContextMenu";

export { TextInput } from "./TextInput";
export { TemplateTextArea } from "./TemplateTextArea";
export type { TextInputProps } from "./TextInput";
export { TextArea } from "./TextArea";
export type { TextAreaProps } from "./TextArea";

export { DataTable } from "./DataTable";
export type { DataTableProps, DataTableColumn } from "./DataTable";

export { ButtonGroup } from "./ButtonGroup";
export type { ButtonGroupProps } from "./ButtonGroup";

export { ToggleGroup, ToggleOption } from "./ToggleGroup";
export type { ToggleGroupProps, ToggleOptionProps } from "./ToggleGroup";

export { Surface } from "./Surface";
export type { SurfaceProps } from "./Surface";

export { Autocomplete } from "./Autocomplete";
export type { AutocompleteProps, AutocompleteOption } from "./Autocomplete";

export { LabeledSwitch } from "./LabeledSwitch";
export type { LabeledSwitchProps } from "./LabeledSwitch";

export { SelectField } from "./SelectField";
export { FieldDensityContext, useFieldDensity } from "./fieldDensity";
export type { FieldDensity } from "./fieldDensity";
export type { SelectFieldProps, SelectOption } from "./SelectField";

// Accessibility
export { SkipLinks } from "./SkipLinks";

// Phase 5 - Additional primitives

export { HoverActionGroup } from "./HoverActionGroup";
export type { HoverActionGroupProps } from "./HoverActionGroup";

export { SelectableListItem } from "./SelectableListItem";
export type { SelectableListItemProps } from "./SelectableListItem";

// Node-editor redesign (PR 3) — primitives for ContentCardBody,
// editing-node bodies, and the edge renderer. Consumed by later PRs.

export { CheckerDropzone } from "./CheckerDropzone";
export type { CheckerDropzoneProps } from "./CheckerDropzone";
export {
  DropZone,
  DropZoneOverlay,
  dropZoneOutline,
  dropZoneOverStyle,
  dropZoneRejectStyle,
  dropZoneSurfaceStyle
} from "./DropZone";
export type {
  DropZoneProps,
  DropZoneState,
  DropZoneOverlayProps
} from "./DropZone";

export { VideoPlayer } from "./VideoPlayer";
export type { VideoPlayerProps } from "./VideoPlayer";

export { AudioPlayback } from "./AudioPlayback";
export type { AudioPlaybackProps } from "./AudioPlayback";

export { DynamicInputButton } from "./DynamicInputButton";
export type { DynamicInputButtonProps } from "./DynamicInputButton";

export { RunModelButton } from "./RunModelButton";
export type { RunModelButtonProps } from "./RunModelButton";

// Low-level MUI re-exports — structural / control building blocks (lists, dialog
// sub-parts, form controls, plain menus/selects/switches, tabs, …) that have no
// richer primitive of their own. Theme-governed pass-throughs so app code imports
// from the barrel, never from @mui/material. Prefer a semantic primitive when one
// fits (see ./muiReexports for the policy).
export {
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  ListItemAvatar,
  ListItemSecondaryAction,
  ListSubheader,
  DialogTitle,
  DialogContent,
  DialogContentText,
  DialogActions,
  FormControl,
  FormGroup,
  FormHelperText,
  FormControlLabel,
  InputLabel,
  InputAdornment,
  OutlinedInput,
  Input,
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
  Fab,
  Accordion,
  AccordionSummary,
  AccordionDetails,
  Tabs,
  Tab,
  ToggleButton,
  ToggleButtonGroup,
  SvgIcon,
  Modal,
  Fade,
  LinearProgress,
  MuiAutocomplete,
  MuiDialog
} from "./muiReexports";
export type {
  ListProps,
  ListItemProps,
  ListItemButtonProps,
  ListItemIconProps,
  ListItemTextProps,
  ListItemAvatarProps,
  ListSubheaderProps,
  DialogTitleProps,
  DialogContentProps,
  DialogContentTextProps,
  DialogActionsProps,
  FormControlProps,
  FormGroupProps,
  FormHelperTextProps,
  FormControlLabelProps,
  InputLabelProps,
  InputAdornmentProps,
  OutlinedInputProps,
  InputProps,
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
  FabProps,
  AccordionProps,
  AccordionSummaryProps,
  AccordionDetailsProps,
  TabsProps,
  TabProps,
  ToggleButtonProps,
  ToggleButtonGroupProps,
  SvgIconProps,
  ModalProps,
  FadeProps,
  LinearProgressProps,
  MuiAutocompleteProps,
  MuiDialogProps
} from "./muiReexports";

// ConfirmDialog (relocated from components/dialogs)
export { ConfirmDialog } from "./ConfirmDialog";
export type { ConfirmDialogProps } from "./ConfirmDialog";

// AutoGrid
export { AutoGrid } from "./AutoGrid";
export type { AutoGridProps } from "./AutoGrid";

// Elevation token
export { SHADOW, shadowColor } from "./tokens";

// InlineEditableText
export { InlineEditableText } from "./InlineEditableText";
export type { InlineEditableTextProps } from "./InlineEditableText";

// Resize primitives
export { ResizeHandle } from "./ResizeHandle";
export type { ResizeHandleProps } from "./ResizeHandle";
export { DockTabStrip, DOCK_TAB_HEIGHT, DOCK_TAB_DRAG_THRESHOLD, dockTabElementId } from "./DockTabStrip";
export type { DockTab, DockTabStripProps } from "./DockTabStrip";
export { DockDropOverlay, dockZoneAt, DOCK_EDGE_FRACTION } from "./DockDropOverlay";
export type { DockDropOverlayProps, DockRect, DockZone } from "./DockDropOverlay";
export { ResizableDock } from "./ResizableDock";
export type { ResizableDockProps } from "./ResizableDock";

// VirtualList
export { VirtualList } from "./VirtualList";
export type { VirtualListProps } from "./VirtualList";
export type { VirtualListHandle } from "./VirtualList";
