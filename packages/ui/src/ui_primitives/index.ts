/**
 * UI Primitives
 *
 * Re-exports all UI primitives for easy importing.
 * These primitives follow semantic design principles and are theme-driven.
 */

// Export slider components
export { NodeSlider } from "./NodeSlider.js";
export type { NodeSliderProps } from "./NodeSlider.js";

export { Slider } from "./Slider.js";
export type { SliderProps } from "./Slider.js";
export { Knob } from "./Knob.js";
export type { KnobProps } from "./Knob.js";
export { Fader } from "./Fader.js";
export type { FaderProps, FaderMark } from "./Fader.js";
export { LevelMeter, linearToDb } from "./LevelMeter.js";
export type { LevelMeterProps } from "./LevelMeter.js";

// Export dialog primitives
export { Dialog } from "./Dialog.js";
export type { DialogProps } from "./Dialog.js";

export { DialogActionButtons } from "./DialogActionButtons.js";
export type { DialogActionButtonsProps } from "./DialogActionButtons.js";

export { ToolbarIconButton } from "./ToolbarIconButton.js";
export { AssistantToggle } from "./AssistantToggle.js";
export { Toolbar, ToolbarGroup, ToolbarDivider, TOOLBAR_HEIGHT } from "./Toolbar.js";
export type {
  ToolbarProps,
  ToolbarGroupProps,
  ToolbarDensity
} from "./Toolbar.js";
export { FloatingToolbar } from "./FloatingToolbar.js";
export type { FloatingToolbarProps } from "./FloatingToolbar.js";
export { StatusBar, StatusBarItem, SaveState } from "./StatusBar.js";
export type {
  StatusBarProps,
  StatusBarItemProps,
  SaveStateProps,
  SaveStateValue
} from "./StatusBar.js";
export type { ToolbarIconButtonProps } from "./ToolbarIconButton.js";
export { DocumentBar, DOCUMENT_BAR_HEIGHT } from "./DocumentBar.js";
export type {
  DocumentBarProps,
  DocumentBarRender,
  DocumentBarSlots
} from "./DocumentBar.js";
export { SaveStatus } from "./SaveStatus.js";
export type { SaveStatusProps, SaveStatusValue } from "./SaveStatus.js";
export { ModeSwitch } from "./ModeSwitch.js";
export type { ModeSwitchProps, ModeSwitchOption } from "./ModeSwitch.js";
export { PageLayout } from "./PageLayout.js";
export type { PageLayoutProps } from "./PageLayout.js";
export { PageHeader } from "./PageHeader.js";
export type { PageHeaderProps, PageHeaderVariant } from "./PageHeader.js";

// Export shortcut hint component
export { ShortcutHint } from "./ShortcutHint.js";
export type { ShortcutHintProps } from "./ShortcutHint.js";

export { NavButton } from "./NavButton.js";
export type { NavButtonProps } from "./NavButton.js";
export { RailButton } from "./RailButton.js";
export type { RailButtonProps } from "./RailButton.js";

export { CreateFab } from "./CreateFab.js";
export type { CreateFabProps } from "./CreateFab.js";


export { RunWorkflowButton } from "./RunWorkflowButton.js";
export type { RunWorkflowButtonProps } from "./RunWorkflowButton.js";

export { ExpandCollapseButton } from "./ExpandCollapseButton.js";
export type { ExpandCollapseButtonProps } from "./ExpandCollapseButton.js";


export { RefreshButton } from "./RefreshButton.js";
export type { RefreshButtonProps } from "./RefreshButton.js";


// New action buttons
export { CopyButton } from "./CopyButton.js";
export type { CopyButtonProps } from "./CopyButton.js";
export { Code } from "./Code.js";
export type { CodeProps } from "./Code.js";
export { CodeBlock } from "./CodeBlock.js";
export type { CodeBlockProps } from "./CodeBlock.js";
export { LogView, LOG_LINE_STYLE, logLevelColor } from "./LogView.js";
export type { LogViewProps, LogLine, LogLevel } from "./LogView.js";

export { CloseButton } from "./CloseButton.js";
export type { CloseButtonProps } from "./CloseButton.js";

export { DeleteButton } from "./DeleteButton.js";
export type { DeleteButtonProps } from "./DeleteButton.js";

export { DownloadButton } from "./DownloadButton.js";
export type { DownloadButtonProps } from "./DownloadButton.js";

export { UploadButton } from "./UploadButton.js";
export type { UploadButtonProps } from "./UploadButton.js";

export { EditButton } from "./EditButton.js";
export type { EditButtonProps } from "./EditButton.js";


// Display & feedback primitives
export { ZoomControls } from "./ZoomControls.js";
export type { ZoomControlsProps } from "./ZoomControls.js";

// Re-export the memoized default (not the raw named export) so barrel
// consumers keep memoization.
export { default as FavoriteButton } from "./FavoriteButton.js";
export type { FavoriteButtonProps } from "./FavoriteButton.js";

export { EmptyState } from "./EmptyState.js";
export type { EmptyStateProps, EmptyStateVariant } from "./EmptyState.js";

export { LoadingSpinner } from "./LoadingSpinner.js";
export { ButtonSpinner, BUTTON_SPINNER_SIZE } from "./ButtonSpinner.js";
export type { ButtonSpinnerProps, ButtonSpinnerSize } from "./ButtonSpinner.js";
export type { LoadingSpinnerProps } from "./LoadingSpinner.js";

export { default as MagicGenerationFill } from "./MagicGenerationFill.js";
export {
  runningGradientAnimation,
  runningGradientBackground
} from "./runningGradient.js";

export { ShimmerText } from "./ShimmerText.js";
export type { ShimmerTextProps } from "./ShimmerText.js";

export { ThinkingIndicator } from "./ThinkingIndicator.js";
export type { ThinkingIndicatorProps } from "./ThinkingIndicator.js";

export { ProgressBar } from "./ProgressBar.js";
export type { ProgressBarProps } from "./ProgressBar.js";

export { ExternalLink } from "./ExternalLink.js";
export type { ExternalLinkProps } from "./ExternalLink.js";

export { StatusPill, statusPillColors } from "./StatusPill.js";
export type { StatusPillProps, StatusPillTone } from "./StatusPill.js";

export { StatusIndicator } from "./StatusIndicator.js";
export type { StatusIndicatorProps, StatusType } from "./StatusIndicator.js";
export { GENERATION_STATUS } from "./generationStatus.js";
export type { GenerationStatus, GenerationStatusVisual } from "./generationStatus.js";

export { HighlightText } from "./HighlightText.js";

export { TagInput } from "./TagInput.js";
export type { TagInputProps, TagValidationResult } from "./TagInput.js";

export { ThemeRoot } from "./ThemeRoot.js";
export type { ThemeRootProps } from "./ThemeRoot.js";

export { AutocompleteTagInput } from "./AutocompleteTagInput.js";
export type { AutocompleteTagInputProps } from "./AutocompleteTagInput.js";

// Navigation & Layout primitives
export { SearchInput } from "./SearchInput.js";
export type { SearchInputProps } from "./SearchInput.js";

export { Breadcrumbs } from "./Breadcrumbs.js";
export type { BreadcrumbsProps, BreadcrumbItem } from "./Breadcrumbs.js";

export { CountBadge } from "./CountBadge.js";
export type { CountBadgeProps } from "./CountBadge.js";

export { StatusDot } from "./StatusDot.js";
export type { StatusDotProps, StatusDotTone } from "./StatusDot.js";

export { MediaLabel } from "./MediaLabel.js";
export type { MediaLabelProps, MediaLabelCorner } from "./MediaLabel.js";

export { UndoRedoButtons } from "./UndoRedoButtons.js";
export type { UndoRedoButtonsProps } from "./UndoRedoButtons.js";

export { MenuItemPrimitive } from "./MenuItemPrimitive.js";
export type { MenuItemPrimitiveProps } from "./MenuItemPrimitive.js";

export { HelpButton } from "./HelpButton.js";
export type { HelpButtonProps, HelpIconVariant } from "./HelpButton.js";

export { DocsHelpLink } from "./DocsHelpLink.js";
export type { DocsHelpLinkProps } from "./DocsHelpLink.js";

// New composite/state buttons
export { StateIconButton } from "./StateIconButton.js";
export type { StateIconButtonProps } from "./StateIconButton.js";

export { LabeledToggle } from "./LabeledToggle.js";
export type { LabeledToggleProps } from "./LabeledToggle.js";

export { CircularActionButton } from "./CircularActionButton.js";
export type { CircularActionButtonProps } from "./CircularActionButton.js";

export { ActionButtonGroup } from "./ActionButtonGroup.js";
export type { ActionButtonGroupProps } from "./ActionButtonGroup.js";

// Re-export editor_ui primitives for convenience
export {
  NodeTextField,
  NodeSwitch,
  NodeSelect,
  NodeMenuItem,
  EditorButton,
  EditorMenu,
  EditorMenuItem
} from "../editor_ui/index.js";
export type {
  NodeTextFieldProps,
  NodeSwitchProps,
  NodeSelectProps,
  NodeMenuItemProps,
  EditorButtonProps
} from "../editor_ui/index.js";

// Re-export utilities
export {
  editorClassNames,
  reactFlowClasses,
  cn,
  stopPropagationHandlers,
  textFieldNodragSlotProps,
  editorUiClasses
} from "../editor_ui/editorUtils.js";

// Re-export context
export {
  EditorUiProvider,
  useEditorScope
} from "../editor_ui/EditorUiContext.js";
export type { EditorUiScope } from "../editor_ui/EditorUiContext.js";

// Layout primitives
export { Box } from "./Box.js";
export type { BoxProps } from "./Box.js";

export { InspectorFieldRow } from "./InspectorFieldRow.js";
export { InspectorSelect } from "./InspectorSelect.js";
export type { InspectorSelectProps } from "./InspectorSelect.js";
export { InspectorSectionTitle, InspectorSection } from "./InspectorSection.js";
export type { InspectorSectionTitleProps, InspectorSectionProps, InspectorSectionAction } from "./InspectorSection.js";
export { InspectorToggleRow } from "./InspectorToggleRow.js";
export type { InspectorToggleRowProps } from "./InspectorToggleRow.js";
export { InspectorStaticValue } from "./InspectorStaticValue.js";
export type { InspectorStaticValueProps } from "./InspectorStaticValue.js";
export { BatchedColorInput } from "./BatchedColorInput.js";
export type { BatchedColorInputProps } from "./BatchedColorInput.js";
export { InspectorValueInput } from "./InspectorValueInput.js";
export type { InspectorValueInputProps, InspectorValueScrub, InspectorValueGesture } from "./InspectorValueInput.js";
export { NumberField } from "./NumberField.js";
export type { NumberFieldProps } from "./NumberField.js";
export { numberFieldHeight, numberFieldSurfaceStyles, numberFieldTextStyles, numberFieldUnitStyles, numberFieldPaddingX } from "./NumberField.js";
export { NumericField } from "./NumericField.js";
export type { NumericFieldProps } from "./NumericField.js";
export { TreeRow } from "./TreeRow.js";
export type { TreeRowProps } from "./TreeRow.js";

export { FlexColumn } from "./FlexColumn.js";
export type { FlexColumnProps } from "./FlexColumn.js";

export { FlexRow } from "./FlexRow.js";
export type { FlexRowProps } from "./FlexRow.js";

export { Stack } from "./Stack.js";
export type { StackProps } from "./Stack.js";

export { Container } from "./Container.js";
export type { ContainerProps } from "./Container.js";

// Surface primitives
export { Card, CardHeader, CardBody, CardActions } from "./Card.js";
export type { CardProps, CardHeaderProps } from "./Card.js";
export { StatCard } from "./StatCard.js";
export type { StatCardProps } from "./StatCard.js";

export { Panel } from "./Panel.js";
export type { PanelProps } from "./Panel.js";
export { PanelHeader, PANEL_HEADER_HEIGHT } from "./PanelHeader.js";
export type { PanelHeaderProps } from "./PanelHeader.js";

// Typography primitives
export { Text } from "./Text.js";
export type { TextProps } from "./Text.js";

export { Label } from "./Label.js";
export type { LabelProps } from "./Label.js";

export { Caption } from "./Caption.js";
export type { CaptionProps } from "./Caption.js";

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
} from "./spacing.js";
export type { SpacingStep, SpacingValue } from "./spacing.js";

// Design tokens
export { STUDIO_ASSISTANT_WIDTH } from "./tokens.js";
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
} from "./tokens.js";

// Shared styles for the sidebar document list panels
export { listPanelStyles } from "./listPanelStyles.js";
export {
  focusRing,
  selectableRowStyles,
  selectedRowStyles,
  selectableTileStyles,
  selectedTileStyles
} from "./selectionStyles.js";
export {
  MENU_ICON_SIZE,
  MENU_MIN_WIDTH,
  menuPaperStyles,
  menuListStyles,
  menuGroupHeaderStyles,
  menuItemStyles,
  menuItemDestructiveStyles,
  menuShortcutStyles
} from "./menuStyles.js";
export { ListPanelItem } from "./ListPanelItem.js";
export type { ListPanelItemProps } from "./ListPanelItem.js";
export { DocumentListPanel } from "./DocumentListPanel.js";
export type {
  DocumentListPanelDocument,
  DocumentListPanelProps
} from "./DocumentListPanel.js";

// Keyboard activation for non-native-button click targets
export { activateOnKey } from "./keyboardActivation.js";

// New primitives - Phase 2

export { TruncatedText } from "./TruncatedText.js";
export type { TruncatedTextProps } from "./TruncatedText.js";

export { ScrollArea } from "./ScrollArea.js";
export type { ScrollAreaProps } from "./ScrollArea.js";

export { Divider } from "./Divider.js";
export type { DividerProps } from "./Divider.js";

export { Chip } from "./Chip.js";
export type { ChipProps } from "./Chip.js";

export { AlertBanner } from "./AlertBanner.js";
export type { AlertBannerProps } from "./AlertBanner.js";

export { ConflictBanner } from "./ConflictBanner.js";
export type { ConflictBannerProps, ConflictBannerConflict } from "./ConflictBanner.js";

export { TabGroup, TabPanel } from "./TabGroup.js";
export type { TabGroupProps, TabPanelProps, TabItem } from "./TabGroup.js";

// Form composition
export { FieldError } from "./FieldError.js";
export type { FieldErrorProps } from "./FieldError.js";
export { FormField } from "./FormField.js";
export type { FormFieldProps } from "./FormField.js";

export { FormSection } from "./FormSection.js";
export type { FormSectionProps } from "./FormSection.js";

export { FormGrid } from "./FormGrid.js";
export type { FormGridProps } from "./FormGrid.js";

export { SectionHeader } from "./SectionHeader.js";
export type { SectionHeaderProps } from "./SectionHeader.js";

export { ColorSwatch } from "./ColorSwatch.js";
export type { ColorSwatchProps } from "./ColorSwatch.js";

export { CurveEditor } from "./CurveEditor.js";
export type { CurveEditorProps, CurveKey } from "./CurveEditor.js";

export { GradientEditor } from "./GradientEditor.js";
export type { GradientEditorProps, GradientStop } from "./GradientEditor.js";

export { Overlay } from "./Overlay.js";
export type { OverlayProps } from "./Overlay.js";

export { ResponsiveImage } from "./ResponsiveImage.js";
export type { ResponsiveImageProps } from "./ResponsiveImage.js";

export { HoverVideoPreview } from "./HoverVideoPreview.js";
export type { HoverVideoPreviewProps } from "./HoverVideoPreview.js";

// Phase 3 - Additional primitives


export { Tooltip } from "./Tooltip.js";
export type { TooltipProps } from "./Tooltip.js";

export { OverlayLayerProvider, useOverlayLayer } from "./OverlayLayer.js";

export { Popover } from "./Popover.js";
export type { PopoverProps, PopoverPlacement } from "./Popover.js";

export { CollapsibleSection } from "./CollapsibleSection.js";
export type { CollapsibleSectionProps } from "./CollapsibleSection.js";

export { Collapse } from "./Collapse.js";
export type { CollapseProps } from "./Collapse.js";

export { ListGroup, ListItemRow } from "./ListGroup.js";
export type { ListGroupProps, ListItemRowProps } from "./ListGroup.js";

export { TextLink } from "./TextLink.js";
export type { TextLinkProps } from "./TextLink.js";

export { Skeleton } from "./Skeleton.js";
export type { SkeletonProps } from "./Skeleton.js";

export { MobileBottomSheet } from "./MobileBottomSheet.js";
export type { MobileBottomSheetProps } from "./MobileBottomSheet.js";

// Phase 4 - Additional primitives

export { Checkbox } from "./Checkbox.js";
export type { CheckboxProps } from "./Checkbox.js";
export { Radio, RadioSet } from "./Radio.js";
export type { RadioProps } from "./Radio.js";

export { ContextMenu } from "./ContextMenu.js";
export type { ContextMenuProps } from "./ContextMenu.js";

export { TextInput } from "./TextInput.js";
export { TemplateTextArea } from "./TemplateTextArea.js";
export type { TextInputProps } from "./TextInput.js";
export { TextArea } from "./TextArea.js";
export type { TextAreaProps } from "./TextArea.js";

export { DataTable } from "./DataTable.js";
export type { DataTableProps, DataTableColumn } from "./DataTable.js";

export { ButtonGroup } from "./ButtonGroup.js";
export type { ButtonGroupProps } from "./ButtonGroup.js";

export { ToggleGroup, ToggleOption } from "./ToggleGroup.js";
export type { ToggleGroupProps, ToggleOptionProps } from "./ToggleGroup.js";

export { Surface } from "./Surface.js";
export type { SurfaceProps } from "./Surface.js";

export { Autocomplete } from "./Autocomplete.js";
export type { AutocompleteProps, AutocompleteOption } from "./Autocomplete.js";

export { LabeledSwitch } from "./LabeledSwitch.js";
export type { LabeledSwitchProps } from "./LabeledSwitch.js";

export { SelectField } from "./SelectField.js";
export { FieldDensityContext, useFieldDensity } from "./fieldDensity.js";
export type { FieldDensity } from "./fieldDensity.js";
export type { SelectFieldProps, SelectOption } from "./SelectField.js";

// Accessibility
export { SkipLinks } from "./SkipLinks.js";

// Phase 5 - Additional primitives

export { HoverActionGroup } from "./HoverActionGroup.js";
export type { HoverActionGroupProps } from "./HoverActionGroup.js";

export { SelectableListItem } from "./SelectableListItem.js";
export type { SelectableListItemProps } from "./SelectableListItem.js";

// Node-editor redesign (PR 3) — primitives for ContentCardBody,
// editing-node bodies, and the edge renderer. Consumed by later PRs.

export { CheckerDropzone } from "./CheckerDropzone.js";
export type { CheckerDropzoneProps } from "./CheckerDropzone.js";
export {
  DropZone,
  DropZoneOverlay,
  dropZoneOutline,
  dropZoneOverStyle,
  dropZoneRejectStyle,
  dropZoneSurfaceStyle
} from "./DropZone.js";
export type {
  DropZoneProps,
  DropZoneState,
  DropZoneOverlayProps
} from "./DropZone.js";

export { VideoPlayer } from "./VideoPlayer.js";
export type { VideoPlayerProps } from "./VideoPlayer.js";

export { AudioPlayback } from "./AudioPlayback.js";
export type { AudioPlaybackProps } from "./AudioPlayback.js";

export { DynamicInputButton } from "./DynamicInputButton.js";
export type { DynamicInputButtonProps } from "./DynamicInputButton.js";

export { RunModelButton } from "./RunModelButton.js";
export type { RunModelButtonProps } from "./RunModelButton.js";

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
} from "./muiReexports.js";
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
} from "./muiReexports.js";

// ConfirmDialog (relocated from components/dialogs)
export { ConfirmDialog } from "./ConfirmDialog.js";
export type { ConfirmDialogProps } from "./ConfirmDialog.js";

// AutoGrid
export { AutoGrid } from "./AutoGrid.js";
export type { AutoGridProps } from "./AutoGrid.js";

// Elevation token
export { SHADOW, shadowColor } from "./tokens.js";

// InlineEditableText
export { InlineEditableText } from "./InlineEditableText.js";
export type { InlineEditableTextProps } from "./InlineEditableText.js";

// Resize primitives
export { ResizeHandle } from "./ResizeHandle.js";
export type { ResizeHandleProps } from "./ResizeHandle.js";
export { DockTabStrip, DOCK_TAB_HEIGHT, DOCK_TAB_DRAG_THRESHOLD, dockTabElementId } from "./DockTabStrip.js";
export type { DockTab, DockTabStripProps } from "./DockTabStrip.js";
export { DockDropOverlay, dockZoneAt, DOCK_EDGE_FRACTION } from "./DockDropOverlay.js";
export type { DockDropOverlayProps, DockRect, DockZone } from "./DockDropOverlay.js";
export { ResizableDock } from "./ResizableDock.js";
export type { ResizableDockProps } from "./ResizableDock.js";

// VirtualList
export { VirtualList } from "./VirtualList.js";
export type { VirtualListProps } from "./VirtualList.js";
export type { VirtualListHandle } from "./VirtualList.js";

export * from "./keyframeEditing.js";
export * from "./formFieldContext.js";
export * from "./tooltipPointerGate.js";
export type { AssistantToggleProps } from "./AssistantToggle.js";
export type { MagicGenerationFillProps } from "./MagicGenerationFill.js";
export type { VirtualListAlign } from "./VirtualList.js";
export { CURVE_TIME_STEP } from "./CurveEditor.js";
export { GRADIENT_POSITION_STEP } from "./GradientEditor.js";
export { clampToRange, stepDecimals, stepMultiplier } from "./NumberField.js";
export { TOOLBAR_ICON_BUTTON_SIZE, iconButtonBoxSx } from "./ToolbarIconButton.js";
export { tooltipWithShortcut } from "./Tooltip.js";
export * from "./PresetCard.js";
export * from "./PresetPicker.js";
