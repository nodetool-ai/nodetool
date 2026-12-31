import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  // Layout & Surface
  AutoGrid,
  Box,
  Card,
  CardActions,
  CardBody,
  CardHeader,
  Container,
  Divider,
  DockDropOverlay,
  DockTabStrip,
  FlexColumn,
  FlexRow,
  PageHeader,
  PageLayout,
  Panel,
  PanelHeader,
  ResizableDock,
  ResizeHandle,
  ScrollArea,
  SectionHeader,
  SkipLinks,
  Stack,
  StatCard,
  Surface,
  // Bars & Navigation
  Breadcrumbs,
  DocumentBar,
  FloatingToolbar,
  SaveState,
  SaveStatus,
  StatusBar,
  StatusBarItem,
  TabGroup,
  TabPanel,
  Toolbar,
  ToolbarDivider,
  ToolbarGroup,
  // Buttons & Links
  ActionButtonGroup,
  AssistantToggle,
  ButtonGroup,
  CircularActionButton,
  CloseButton,
  CopyButton,
  CreateFab,
  DeleteButton,
  DocsHelpLink,
  DownloadButton,
  DynamicInputButton,
  EditButton,
  EditorButton,
  ExpandCollapseButton,
  ExternalLink,
  FavoriteButton,
  HelpButton,
  HoverActionGroup,
  LabeledToggle,
  ModeSwitch,
  NavButton,
  RailButton,
  RefreshButton,
  RunModelButton,
  RunWorkflowButton,
  StateIconButton,
  TextLink,
  ToolbarIconButton,
  UndoRedoButtons,
  UploadButton,
  ZoomControls,
  // Inputs & Forms & Inspector
  Autocomplete,
  AutocompleteTagInput,
  BatchedColorInput,
  ColorSwatch,
  CurveEditor,
  FieldError,
  FormField,
  FormGrid,
  FormSection,
  GradientEditor,
  InlineEditableText,
  InspectorFieldRow,
  InspectorSection,
  InspectorSectionTitle,
  InspectorSelect,
  InspectorStaticValue,
  InspectorToggleRow,
  InspectorValueInput,
  NodeMenuItem,
  NodeSelect,
  NodeTextField,
  NumberField,
  NumericField,
  SearchInput,
  SelectField,
  TagInput,
  TemplateTextArea,
  TextArea,
  TextInput,
  // Controls
  Checkbox,
  Fader,
  Knob,
  LabeledSwitch,
  LevelMeter,
  NodeSlider,
  NodeSwitch,
  Radio,
  RadioSet,
  Slider,
  ToggleGroup,
  ToggleOption,
  // Typography & Feedback
  AlertBanner,
  ButtonSpinner,
  Caption,
  Chip,
  Code,
  CodeBlock,
  ConflictBanner,
  CountBadge,
  EmptyState,
  HighlightText,
  Label,
  LoadingSpinner,
  LogView,
  MagicGenerationFill,
  MediaLabel,
  ProgressBar,
  ShimmerText,
  ShortcutHint,
  Skeleton,
  StatusDot,
  StatusIndicator,
  StatusPill,
  Text,
  ThinkingIndicator,
  TruncatedText,
  // Disclosure, Data & Media
  AudioPlayback,
  CheckerDropzone,
  Collapse,
  CollapsibleSection,
  DataTable,
  DocumentListPanel,
  DropZone,
  DropZoneOverlay,
  HoverVideoPreview,
  ListGroup,
  ListItemRow,
  ListPanelItem,
  MediaAspectRatioMenu,
  MediaControlChip,
  MediaOptionMenu,
  MediaThumbnail,
  PresetCard,
  PresetPicker,
  ResponsiveImage,
  SelectableListItem,
  TreeRow,
  VideoPlayer,
  VirtualList,
  // Overlays & Menus
  ConfirmDialog,
  ContextMenu,
  Dialog,
  DialogActionButtons,
  EditorMenu,
  EditorMenuItem,
  MenuItemPrimitive,
  MobileBottomSheet,
  Overlay,
  Popover,
  Tooltip,
  // Providers, Helpers & Tokens
  EditorUiProvider,
  SPACING,
  asResolvedMediaUrl,
  useColorScheme,
  type CurveKey,
  type GradientStop
} from "../components/ui_primitives";
import type { Preset } from "@nodetool-ai/presets";
import {
  EditorActivationCover,
  NodeTextPreview
} from "../components/editor_ui";
import {
  AddIcon,
  AspectRatioIcon,
  AutoAwesomeIcon,
  BrushIcon,
  CheckIcon,
  ContentCopyIcon,
  DeleteIcon,
  EditIcon,
  FolderOutlinedIcon,
  ImageIcon,
  LayersIcon,
  LightModeIcon,
  MoreVertIcon,
  MovieOutlinedIcon,
  PlayArrowIcon,
  SearchIcon,
  SettingsIcon,
  StarIcon,
  TuneIcon
} from "@nodetool-ai/ui/icons";
import "./Showcase.css";

const MOCK_SVG_POSTER =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#2F62C4"/><stop offset="100%" stop-color="#B13BCF"/></linearGradient></defs><rect width="320" height="180" fill="url(#g)"/><circle cx="160" cy="90" r="36" fill="rgba(255,255,255,0.22)"/><text x="160" y="96" text-anchor="middle" fill="#ffffff" font-family="sans-serif" font-size="14">Preview</text></svg>'
  );

const MOCK_SVG_SQUARE =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><defs><linearGradient id="s" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0E7490"/><stop offset="100%" stop-color="#3d68a8"/></linearGradient></defs><rect width="160" height="160" fill="url(#s)"/><text x="80" y="85" text-anchor="middle" fill="#ffffff" font-family="sans-serif" font-size="14">Asset</text></svg>'
  );

const MOCK_SILENT_WAV =
  "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";

const RESOLVED_POSTER = asResolvedMediaUrl(MOCK_SVG_POSTER) ?? undefined;
const RESOLVED_SQUARE = asResolvedMediaUrl(MOCK_SVG_SQUARE) ?? undefined;
const RESOLVED_AUDIO = asResolvedMediaUrl(MOCK_SILENT_WAV) ?? undefined;

const SECTIONS = [
  { id: "buttons", label: "Buttons & Actions" },
  { id: "inputs", label: "Inputs & Inspector" },
  { id: "controls", label: "Controls & Audio" },
  { id: "bars-layout", label: "Bars & Layout" },
  { id: "typography-feedback", label: "Typography & Feedback" },
  { id: "disclosure-data-media", label: "Disclosure, Data & Media" },
  { id: "overlays", label: "Overlays & Menus" }
] as const;

const SELECT_OPTIONS = [
  { value: "flux", label: "FLUX.1 Pro" },
  { value: "sdxl", label: "Stable Diffusion XL" },
  { value: "veo", label: "Veo 3" }
] as const;

const AUTOCOMPLETE_OPTIONS = [
  { value: "cinematic", label: "Cinematic" },
  { value: "studio", label: "Studio Lighting" },
  { value: "macro", label: "Macro Lens" },
  { value: "analog", label: "35mm Film" }
];

const ASPECT_OPTIONS = [
  { id: "16:9", label: "16:9", width: 16, height: 9 },
  { id: "1:1", label: "1:1", width: 1, height: 1 },
  { id: "9:16", label: "9:16", width: 9, height: 16 },
  { id: "4:3", label: "4:3", width: 4, height: 3 }
];

const MEDIA_OPTIONS = [
  { id: "1080p", label: "1080p HD", description: "1920x1080 standard" },
  { id: "2k", label: "2K QHD", description: "2560x1440 crisp" },
  { id: "4k", label: "4K UHD", description: "3840x2160 master" }
];

const MOCK_PRESETS: Preset[] = [
  {
    id: "camera.slow-dolly",
    version: 1,
    name: "Slow Dolly In",
    description: "Steady forward camera push toward the subject.",
    kind: "camera",
    aliases: ["dolly"],
    tags: ["camera", "slow"],
    modes: ["video"],
    inputs: ["text"],
    stackable: true,
    conflicts: [],
    prompt: { default: "slow forward dolly push" },
    params: {},
    families: ["veo"]
  },
  {
    id: "look.noir-contrast",
    version: 1,
    name: "Noir Contrast",
    description: "High-contrast monochrome grade with crisp rim light.",
    kind: "look",
    aliases: ["noir"],
    tags: ["grade", "bw"],
    modes: ["image", "video"],
    inputs: ["text"],
    stackable: true,
    conflicts: [],
    prompt: { default: "high-contrast monochrome noir grade" },
    params: {},
    families: ["flux"]
  }
];

const MOCK_DOCS = [
  { id: "doc-1", name: "Launch Trailer Cut", updatedAt: "2026-12-30T10:00:00Z" },
  { id: "doc-2", name: "Hero Keyframe Pack", updatedAt: "2026-12-29T14:30:00Z" },
  { id: "doc-3", name: "Product Demo Audio", updatedAt: "2026-12-28T09:15:00Z" }
];

const VIRTUAL_ITEMS = Array.from({ length: 12 }, (_, idx) => ({
  id: `row-${idx + 1}`,
  title: `Virtualized Row ${idx + 1}`,
  meta: `${(idx + 1) * 12} ms`
}));

function Section({
  id,
  title,
  subtitle,
  children
}: {
  id: string;
  title: string;
  subtitle: string;
  children: ReactNode;
}) {
  return (
    <section id={id} data-showcase-section={id} className="nt-showcase-section">
      <div className="nt-showcase-section-head">
        <h2 className="nt-showcase-section-title">{title}</h2>
        <Caption>{subtitle}</Caption>
      </div>
      {children}
    </section>
  );
}

function ShowcaseCard({
  title,
  full,
  children
}: {
  title: string;
  full?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={full ? "nt-showcase-card nt-showcase-card-full" : "nt-showcase-card"}>
      <h3 className="nt-showcase-card-title">{title}</h3>
      {children}
    </div>
  );
}

export function Showcase() {
  const { mode, setMode } = useColorScheme();
  const initialTheme = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    const param = params.get("theme") ?? params.get("scheme");
    return param === "light" ? "light" : "dark";
  }, []);

  useEffect(() => {
    setMode(initialTheme);
  }, [initialTheme, setMode]);

  const toggleTheme = useCallback(() => {
    setMode(mode === "dark" ? "light" : "dark");
  }, [mode, setMode]);

  // Interactive states for showcase controls
  const [assistantOpen, setAssistantOpen] = useState(true);
  const [modeValue, setModeValue] = useState<"edit" | "preview" | "code">("edit");
  const [running, setRunning] = useState(false);
  const [expandedBtn, setExpandedBtn] = useState(true);
  const [favorited, setFavorited] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [stateIconActive, setStateIconActive] = useState(true);
  const [labeledToggleActive, setLabeledToggleActive] = useState(true);

  const [textVal, setTextVal] = useState("Cinematic sunset over mountains");
  const [textAreaVal, setTextAreaVal] = useState("Multi-line prompt text for generation.");
  const [searchVal, setSearchVal] = useState("flux");
  const [colorVal, setColorVal] = useState("#3d68a8");
  const [selectVal, setSelectVal] = useState("flux");
  const [nodeSelectVal, setNodeSelectVal] = useState("flux");
  const [inspectorSelectVal, setInspectorSelectVal] = useState("veo");
  const [autoSingle, setAutoSingle] = useState<{ value: string; label: string } | null>(AUTOCOMPLETE_OPTIONS[0]);
  const [autoMulti, setAutoMulti] = useState<Array<string | { value: string; label: string }>>([
    AUTOCOMPLETE_OPTIONS[0],
    AUTOCOMPLETE_OPTIONS[1]
  ]);
  const [tags, setTags] = useState<string[]>(["portrait", "8k"]);
  const [autoTags, setAutoTags] = useState<string[]>(["lighting", "studio"]);
  const [numFieldVal, setNumFieldVal] = useState("75");
  const [numericVal, setNumericVal] = useState(24);
  const [inspectorVal, setInspectorVal] = useState("1.5");
  const [inlineText, setInlineText] = useState("Double-click to rename");
  const [inlineEditing, setInlineEditing] = useState(false);
  const [curveKeys, setCurveKeys] = useState<CurveKey[]>([
    { t: 0, value: 15 },
    { t: 0.5, value: 80 },
    { t: 1, value: 40 }
  ]);
  const [gradientStops, setGradientStops] = useState<GradientStop[]>(() =>
    ([
      [0, "2F62C4"],
      [0.5, "E879F9"],
      [1, "50FA7B"]
    ] as const).map(([t, hex]) => ({ t, color: `#${hex}` }))
  );
  const [inspectorToggle, setInspectorToggle] = useState(true);
  const [inspectorSectionChecked, setInspectorSectionChecked] = useState(true);

  const [checked, setChecked] = useState(true);
  const [radioVal, setRadioVal] = useState("balanced");
  const [switchVal, setSwitchVal] = useState(true);
  const [nodeSwitchVal, setNodeSwitchVal] = useState(true);
  const [toggleVal, setToggleVal] = useState("grid");
  const [segToggleVal, setSegToggleVal] = useState("fit");
  const [sliderVal, setSliderVal] = useState(65);
  const [nodeSliderVal, setNodeSliderVal] = useState(0.72);
  const [knobVal, setKnobVal] = useState(42);
  const [faderVal, setFaderVal] = useState(0.75);
  const readMeter = useCallback(() => [0.72, 0.58], []);

  const [activeTab, setActiveTab] = useState("overview");
  const [dockTab, setDockTab] = useState("inspector");
  const [resizeSize, setResizeSize] = useState(260);
  const [showAlert, setShowAlert] = useState(true);
  const [chipDeleted, setChipDeleted] = useState(false);

  const [collapseOpen, setCollapseOpen] = useState(true);
  const [selectedPresets, setSelectedPresets] = useState<string[]>(["camera.slow-dolly"]);
  const [aspectRatio, setAspectRatio] = useState("16:9");
  const [mediaQuality, setMediaQuality] = useState("2k");
  const [activeDocId, setActiveDocId] = useState("doc-1");

  // Overlay states
  const [popoverAnchor, setPopoverAnchor] = useState<HTMLElement | null>(null);
  const [editorMenuAnchor, setEditorMenuAnchor] = useState<HTMLElement | null>(null);
  const [contextMenuAnchor, setContextMenuAnchor] = useState<HTMLElement | null>(null);
  const [aspectMenuAnchor, setAspectMenuAnchor] = useState<HTMLElement | null>(null);
  const [optionMenuAnchor, setOptionMenuAnchor] = useState<HTMLElement | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const [overlaySelectVal, setOverlaySelectVal] = useState("flux");
  const [overlayNodeSelectVal, setOverlayNodeSelectVal] = useState("sdxl");
  const [overlayAutoVal, setOverlayAutoVal] = useState<{ value: string; label: string } | null>(AUTOCOMPLETE_OPTIONS[0]);
  const noop = useCallback(() => {}, []);
  const anchorRef = useRef<HTMLDivElement | null>(null);

  return (
    <div
      className="nt-showcase-root"
      data-showcase-ready={mode}
      data-showcase-theme={mode}
    >
      <SkipLinks />
      <header className="nt-showcase-topbar">
        <div className="nt-showcase-topbar-title">
          <Label>NodeTool UI Showcase</Label>
          <StatusPill tone="done">100% Coverage</StatusPill>
        </div>
        <nav className="nt-showcase-nav" aria-label="Showcase sections">
          {SECTIONS.map((s) => (
            <a key={s.id} href={`#${s.id}`} className="nt-showcase-nav-link">
              {s.label}
            </a>
          ))}
        </nav>
        <div className="nt-showcase-row">
          <Caption>{mode === "dark" ? "Dark Mode" : "Light Mode"}</Caption>
          <EditorButton
            variant="outlined"
            size="small"
            data-testid="showcase-theme-toggle"
            startIcon={<LightModeIcon size="sm" />}
            onClick={toggleTheme}
          >
            {mode === "dark" ? "Switch to Light" : "Switch to Dark"}
          </EditorButton>
        </div>
      </header>

      <main id="main-content" className="nt-showcase-main">
        {/* 1. BUTTONS & ACTIONS */}
        <Section id="buttons" title="Buttons & Actions" subtitle="EditorButton, toolbar, navigation, workflow and icon actions">
          <div className="nt-showcase-grid">
            <ShowcaseCard title="EditorButton (Variants × Colors × Sizes)" full>
              <div className="nt-showcase-col">
                <div className="nt-showcase-row">
                  <EditorButton variant="contained" color="primary" size="small">Contained Primary SM</EditorButton>
                  <EditorButton variant="contained" color="secondary" size="small">Contained Secondary SM</EditorButton>
                  <EditorButton variant="contained" color="error" size="small">Contained Error SM</EditorButton>
                  <EditorButton variant="contained" color="inherit" size="small">Contained Inherit SM</EditorButton>
                  <EditorButton variant="contained" color="primary" size="medium">Contained Primary MD</EditorButton>
                  <EditorButton variant="contained" color="primary" size="small" disabled>Disabled</EditorButton>
                </div>
                <div className="nt-showcase-row">
                  <EditorButton variant="outlined" color="primary" size="small">Outlined Primary SM</EditorButton>
                  <EditorButton variant="outlined" color="secondary" size="small">Outlined Secondary SM</EditorButton>
                  <EditorButton variant="outlined" color="error" size="small">Outlined Error SM</EditorButton>
                  <EditorButton variant="outlined" color="inherit" size="small">Outlined Inherit SM</EditorButton>
                  <EditorButton variant="outlined" color="primary" size="medium">Outlined Primary MD</EditorButton>
                  <EditorButton variant="outlined" color="primary" size="small" disabled>Disabled</EditorButton>
                </div>
                <div className="nt-showcase-row">
                  <EditorButton variant="text" color="primary" size="small">Text Primary SM</EditorButton>
                  <EditorButton variant="text" color="secondary" size="small">Text Secondary SM</EditorButton>
                  <EditorButton variant="text" color="error" size="small">Text Error SM</EditorButton>
                  <EditorButton variant="text" color="inherit" size="small">Text Inherit SM</EditorButton>
                  <EditorButton variant="text" color="primary" size="medium">Text Primary MD</EditorButton>
                  <EditorButton variant="text" color="primary" size="small" disabled>Disabled</EditorButton>
                </div>
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="ToolbarIconButton, AssistantToggle, ModeSwitch, ButtonGroup">
              <div className="nt-showcase-col">
                <div className="nt-showcase-row">
                  <ToolbarIconButton tooltip="Settings" aria-label="Settings" onClick={noop}>
                    <SettingsIcon size="sm" />
                  </ToolbarIconButton>
                  <ToolbarIconButton tooltip="Active tool" aria-label="Active tool" active onClick={noop}>
                    <BrushIcon size="sm" />
                  </ToolbarIconButton>
                  <ToolbarIconButton tooltip="Disabled" aria-label="Disabled" disabled>
                    <LayersIcon size="sm" />
                  </ToolbarIconButton>
                  <AssistantToggle open={assistantOpen} onToggle={() => setAssistantOpen((v) => !v)} count={3} />
                </div>
                <ModeSwitch
                  ariaLabel="Editor mode"
                  value={modeValue}
                  onChange={setModeValue}
                  options={[
                    { value: "edit", label: "Edit", icon: <EditIcon size="xs" /> },
                    { value: "preview", label: "Preview", icon: <PlayArrowIcon size="xs" /> },
                    { value: "code", label: "Code", icon: <TuneIcon size="xs" /> }
                  ]}
                />
                <ButtonGroup variant="outlined" size="small">
                  <EditorButton variant="outlined" size="small">Cut</EditorButton>
                  <EditorButton variant="outlined" size="small">Copy</EditorButton>
                  <EditorButton variant="outlined" size="small">Paste</EditorButton>
                </ButtonGroup>
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="NavButton, RailButton, CreateFab, CircularActionButton">
              <div className="nt-showcase-row">
                <NavButton icon={<ImageIcon size="sm" />} label="Assets" active onClick={noop} />
                <NavButton icon={<SettingsIcon size="sm" />} label="Settings" onClick={noop} />
                <RailButton icon={<LayersIcon size="sm" />} label="Canvas" active onClick={noop} />
                <RailButton icon={<MovieOutlinedIcon size="sm" />} label="Timeline" onClick={noop} />
                <CreateFab label="New" onClick={noop} />
                <CircularActionButton icon={<AddIcon size="sm" />} tooltip="Quick add" onClick={noop} />
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="Workflow, Model & Dynamic Buttons">
              <div className="nt-showcase-row">
                <RunWorkflowButton isRunning={running} onRun={() => setRunning(true)} onStop={() => setRunning(false)} showLabel />
                <RunModelButton label="Generate" onClick={noop} />
                <DynamicInputButton itemLabel="image" onAdd={noop} />
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="Standard Action Icon Buttons">
              <div className="nt-showcase-row">
                <CopyButton value="https://nodetool.ai" tooltip="Copy link" />
                <EditButton onClick={noop} />
                <DeleteButton onClick={noop} />
                <DownloadButton onClick={noop} />
                <UploadButton onFileSelect={noop} />
                <RefreshButton onClick={noop} />
                <CloseButton onClick={noop} />
                <ExpandCollapseButton expanded={expandedBtn} onClick={() => setExpandedBtn((v) => !v)} />
                <FavoriteButton isFavorite={favorited} onToggle={setFavorited} />
                <HelpButton onClick={noop} />
                <DocsHelpLink topic="workflows" label="Workflows" />
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="Composite Buttons, Zoom, Undo/Redo, Links">
              <div className="nt-showcase-col">
                <div className="nt-showcase-row">
                  <ZoomControls zoom={zoom} onZoomChange={setZoom} showValue showReset />
                  <UndoRedoButtons canUndo canRedo onUndo={noop} onRedo={noop} showDivider />
                </div>
                <div className="nt-showcase-row">
                  <StateIconButton
                    icon={<StarIcon size="sm" />}
                    isActive={stateIconActive}
                    tooltip="Pin layer"
                    onClick={() => setStateIconActive((v) => !v)}
                  />
                  <LabeledToggle
                    label="Snap"
                    icon={<TuneIcon size="xs" />}
                    isOpen={labeledToggleActive}
                    onToggle={() => setLabeledToggleActive((v) => !v)}
                  />
                  <ActionButtonGroup>
                    <EditorButton variant="outlined" size="small">Reset</EditorButton>
                    <EditorButton variant="contained" size="small">Apply</EditorButton>
                  </ActionButtonGroup>
                </div>
                <div className="nt-showcase-row">
                  <div className="nt-showcase-hover-host">
                    <Caption>HoverActionGroup host</Caption>
                    <HoverActionGroup alwaysVisible>
                      <EditButton onClick={noop} />
                      <DeleteButton onClick={noop} />
                    </HoverActionGroup>
                  </div>
                  <ExternalLink href="https://nodetool.ai">ExternalLink</ExternalLink>
                  <TextLink href="#buttons">TextLink</TextLink>
                </div>
              </div>
            </ShowcaseCard>
          </div>
        </Section>

        {/* 2. INPUTS & INSPECTOR */}
        <Section id="inputs" title="Inputs & Inspector" subtitle="Text inputs, selects, autocomplete, numeric fields, color/curve/gradient editors and inspector rows">
          <div className="nt-showcase-grid">
            <ShowcaseCard title="TextInput States & Adornments">
              <div className="nt-showcase-col">
                <TextInput label="Default Prompt" value={textVal} onChange={(e) => setTextVal(e.target.value)} helperText="Describe the scene" fullWidth />
                <TextInput label="Error State" defaultValue="Invalid value" error helperText="Must be at least 3 characters" fullWidth />
                <TextInput label="Disabled" defaultValue="Read-only value" disabled fullWidth />
                <TextInput
                  label="With Adornments"
                  defaultValue="nodetool.ai"
                  InputProps={{
                    startAdornment: <SearchIcon size="xs" />,
                    endAdornment: <Caption>.json</Caption>
                  }}
                  fullWidth
                />
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="TextArea, TemplateTextArea & SearchInput">
              <div className="nt-showcase-col">
                <TextArea label="TextArea" value={textAreaVal} onChange={setTextAreaVal} rows={2} fullWidth />
                <TemplateTextArea label="TemplateTextArea" value="Hello {{user}}, render {{style}}" onChange={noop} rows={2} fullWidth />
                <SearchInput value={searchVal} onChange={setSearchVal} placeholder="Search components..." />
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="NodeTextField & NodeTextPreview">
              <EditorUiProvider scope="node">
                <div className="nt-showcase-col">
                  <NodeTextField placeholder="Single-line NodeTextField" defaultValue="Sample node value" inputProps={{ "aria-label": "Single-line NodeTextField" }} fullWidth />
                  <NodeTextField placeholder="Multiline NodeTextField (3 rows)" multiline rows={3} defaultValue={"Line 1: Wide shot\nLine 2: Golden hour\nLine 3: 35mm lens"} inputProps={{ "aria-label": "Multiline NodeTextField" }} fullWidth />
                  <NodeTextPreview value="Click to edit preview text inside node" onActivate={noop} ariaLabel="Node text preview" minRows={2} />
                </div>
              </EditorUiProvider>
            </ShowcaseCard>

            <ShowcaseCard title="SelectField, NodeSelect & InspectorSelect">
              <EditorUiProvider scope="inspector">
                <div className="nt-showcase-col">
                  <SelectField label="SelectField (Default)" value={selectVal} onChange={setSelectVal} options={SELECT_OPTIONS} />
                  <SelectField label="SelectField (Disabled)" value="sdxl" onChange={noop} options={SELECT_OPTIONS} disabled />
                  <SelectField label="SelectField (Error)" value="" onChange={noop} options={SELECT_OPTIONS} error helperText="Model is required" placeholder="Choose model" />
                  <NodeSelect value={nodeSelectVal} onChange={(e) => setNodeSelectVal(String(e.target.value))}>
                    <NodeMenuItem value="flux">FLUX.1 Pro</NodeMenuItem>
                    <NodeMenuItem value="sdxl">Stable Diffusion XL</NodeMenuItem>
                    <NodeMenuItem value="veo">Veo 3</NodeMenuItem>
                  </NodeSelect>
                  <InspectorSelect label="Model" value={inspectorSelectVal} onChange={setInspectorSelectVal} options={SELECT_OPTIONS} />
                </div>
              </EditorUiProvider>
            </ShowcaseCard>

            <ShowcaseCard title="Autocomplete, TagInput & AutocompleteTagInput">
              <div className="nt-showcase-col">
                <Autocomplete
                  label="Autocomplete (Single)"
                  options={AUTOCOMPLETE_OPTIONS}
                  value={autoSingle}
                  onChange={(_, val) => setAutoSingle(val)}
                />
                <Autocomplete
                  label="Autocomplete (Multiple FreeSolo)"
                  multiple
                  freeSolo
                  options={AUTOCOMPLETE_OPTIONS}
                  value={autoMulti}
                  onChange={(_, val) => setAutoMulti(val)}
                />
                <TagInput label="TagInput" tags={tags} onTagsChange={setTags} placeholder="Add tag..." />
                <AutocompleteTagInput label="AutocompleteTagInput" value={autoTags} onChange={setAutoTags} suggestions={["cinematic", "studio", "macro"]} />
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="Numeric, Color & Inline Editable">
              <div className="nt-showcase-col">
                <div className="nt-showcase-row">
                  <NumberField label="Opacity" value={numFieldVal} onValueChange={setNumFieldVal} min={0} max={100} unit="%" />
                  <NumericField label="FPS" value={numericVal} onCommit={setNumericVal} min={1} max={120} integer />
                  <InspectorValueInput value={inspectorVal} onCommit={setInspectorVal} unit="x" ariaLabel="Scale" />
                </div>
                <div className="nt-showcase-row">
                  <BatchedColorInput value={colorVal} onChange={setColorVal} ariaLabel="Accent color" />
                  <ColorSwatch color="var(--nt-color-primary)" selected onClick={noop} />
                  <ColorSwatch color="var(--nt-color-secondary)" shape="circle" onClick={noop} />
                  <ColorSwatch color="var(--nt-color-success)" onClick={noop} />
                </div>
                <InlineEditableText
                  value={inlineText}
                  editing={inlineEditing}
                  onEditingChange={setInlineEditing}
                  onCommit={setInlineText}
                  ariaLabel="Editable layer name"
                />
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="CurveEditor & GradientEditor">
              <div className="nt-showcase-col">
                <CurveEditor label="Size over lifetime" value={curveKeys} onChange={setCurveKeys} />
                <GradientEditor label="Color over lifetime" value={gradientStops} onChange={setGradientStops} />
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="FormField, FieldError, FormSection, FormGrid & Inspector Primitives">
              <div className="nt-showcase-col">
                <FormSection label="Form Section">
                  <FormGrid columns="1fr 1fr" stackBelow={0}>
                    <FormField label="Seed" helperText="Random when empty">
                      <TextInput defaultValue="42" fullWidth />
                    </FormField>
                    <FormField label="Steps" required error="Out of range">
                      <TextInput defaultValue="999" error fullWidth />
                    </FormField>
                  </FormGrid>
                  <FieldError>Standalone FieldError message</FieldError>
                </FormSection>
                <Divider />
                <InspectorSectionTitle
                  title="Transform Header"
                  checked={inspectorSectionChecked}
                  onCheckedChange={setInspectorSectionChecked}
                  meta="100%"
                />
                <InspectorSection
                  title="Transform"
                  checked={inspectorSectionChecked}
                  onCheckedChange={setInspectorSectionChecked}
                  meta="100%"
                  defaultOpen
                >
                  <InspectorFieldRow label="Scale" htmlFor="insp-scale">
                    <InspectorValueInput id="insp-scale" value={inspectorVal} onCommit={setInspectorVal} unit="x" />
                  </InspectorFieldRow>
                  <InspectorToggleRow label="Visible" checked={inspectorToggle} onChange={setInspectorToggle} />
                  <InspectorFieldRow label="Format">
                    <InspectorStaticValue value="RGBA16F" />
                  </InspectorFieldRow>
                </InspectorSection>
              </div>
            </ShowcaseCard>
          </div>
        </Section>

        {/* 3. CONTROLS & AUDIO */}
        <Section id="controls" title="Controls & Audio" subtitle="Checkbox, Radio, Switches, ToggleGroup, Sliders, Knob, Fader and LevelMeter">
          <div className="nt-showcase-grid">
            <ShowcaseCard title="Checkbox & Radio">
              <div className="nt-showcase-col">
                <div className="nt-showcase-row">
                  <Checkbox label="Unchecked" checked={false} onChange={noop} />
                  <Checkbox label="Checked" checked={checked} onChange={(_, v) => setChecked(v)} />
                  <Checkbox label="Indeterminate" indeterminate onChange={noop} />
                  <Checkbox label="Disabled" checked disabled />
                </div>
                <RadioSet row value={radioVal} onChange={(_, v) => setRadioVal(v)} name="quality-preset">
                  <Radio value="fast" label="Fast" />
                  <Radio value="balanced" label="Balanced" />
                  <Radio value="best" label="Best" />
                  <Radio value="locked" label="Locked" disabled />
                </RadioSet>
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="LabeledSwitch & NodeSwitch">
              <div className="nt-showcase-col">
                <LabeledSwitch label="Auto-save (On)" checked={switchVal} onChange={setSwitchVal} description="Save changes every 30 seconds" />
                <LabeledSwitch label="Cache (Off)" checked={false} onChange={noop} />
                <LabeledSwitch label="Locked (Disabled)" checked disabled onChange={noop} />
                <div className="nt-showcase-row">
                  <Caption>NodeSwitch:</Caption>
                  <NodeSwitch checked={nodeSwitchVal} onChange={(_, v) => setNodeSwitchVal(v)} aria-label="Node switch" />
                  <NodeSwitch checked={false} disabled aria-label="Disabled node switch" />
                </div>
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="ToggleGroup (Default & Segmented)">
              <div className="nt-showcase-col">
                <ToggleGroup exclusive value={toggleVal} onChange={(_, v) => { if (typeof v === "string") { setToggleVal(v); } }}>
                  <ToggleOption value="grid">Grid</ToggleOption>
                  <ToggleOption value="list">List</ToggleOption>
                  <ToggleOption value="board">Board</ToggleOption>
                </ToggleGroup>
                <ToggleGroup exclusive segmented value={segToggleVal} onChange={(_, v) => { if (typeof v === "string") { setSegToggleVal(v); } }}>
                  <ToggleOption value="fit">Fit</ToggleOption>
                  <ToggleOption value="fill">Fill</ToggleOption>
                  <ToggleOption value="100">100%</ToggleOption>
                </ToggleGroup>
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="Slider & NodeSlider">
              <div className="nt-showcase-col">
                <Slider label="Denoise Strength" value={sliderVal} onChange={(_, v) => setSliderVal(Array.isArray(v) ? v[0] : v)} min={0} max={100} valueLabelDisplay="auto" />
                <NodeSlider value={nodeSliderVal} onChange={(_, v) => setNodeSliderVal(Array.isArray(v) ? v[0] : v)} min={0} max={1} step={0.01} changed aria-label="Guidance scale" />
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="Knob, Fader & LevelMeter">
              <div className="nt-showcase-fader-wrap">
                <Knob value={knobVal} min={0} max={100} onChange={setKnobVal} label="Drive" caption="Drive" />
                <Knob value={0} min={-100} max={100} bipolar onChange={noop} label="Pan" caption="Pan" />
                <Fader
                  value={faderVal}
                  min={0}
                  max={1}
                  onChange={setFaderVal}
                  label="Master gain"
                  marks={[{ value: 1, label: "0" }, { value: 0.5, label: "-6" }, { value: 0, label: "-∞" }]}
                />
                <div className="nt-showcase-meter-wrap">
                  <LevelMeter read={readMeter} channels={2} label="Output level" />
                </div>
              </div>
            </ShowcaseCard>
          </div>
        </Section>

        {/* 4. BARS & LAYOUT */}
        <Section id="bars-layout" title="Bars & Layout" subtitle="Tabs, toolbars, document & status bars, headers, cards, surfaces, dock and resize primitives">
          <div className="nt-showcase-grid-wide">
            <ShowcaseCard title="TabGroup & TabPanel">
              <TabGroup
                value={activeTab}
                onChange={setActiveTab}
                tabs={[
                  { value: "overview", label: "Overview" },
                  { value: "nodes", label: "Nodes" },
                  { value: "logs", label: "Logs" }
                ]}
              />
              <TabPanel value="overview" activeValue={activeTab}>
                <Text size="small">Overview tab panel content.</Text>
              </TabPanel>
              <TabPanel value="nodes" activeValue={activeTab}>
                <Text size="small">Nodes tab panel content.</Text>
              </TabPanel>
              <TabPanel value="logs" activeValue={activeTab}>
                <Text size="small">Logs tab panel content.</Text>
              </TabPanel>
            </ShowcaseCard>

            <ShowcaseCard title="Toolbar, ToolbarGroup, ToolbarDivider & FloatingToolbar">
              <div className="nt-showcase-col">
                <Toolbar>
                  <ToolbarGroup>
                    <ToolbarIconButton tooltip="Add" aria-label="Add" onClick={noop}><AddIcon size="sm" /></ToolbarIconButton>
                    <ToolbarIconButton tooltip="Edit" aria-label="Edit" onClick={noop}><EditIcon size="sm" /></ToolbarIconButton>
                  </ToolbarGroup>
                  <ToolbarDivider />
                  <ToolbarGroup>
                    <EditorButton variant="contained" size="small">Run</EditorButton>
                  </ToolbarGroup>
                </Toolbar>
                <FloatingToolbar>
                  <ToolbarIconButton tooltip="Brush" aria-label="Brush" active onClick={noop}><BrushIcon size="sm" /></ToolbarIconButton>
                  <ToolbarIconButton tooltip="Layers" aria-label="Layers" onClick={noop}><LayersIcon size="sm" /></ToolbarIconButton>
                  <ToolbarIconButton tooltip="Settings" aria-label="Settings" onClick={noop}><SettingsIcon size="sm" /></ToolbarIconButton>
                </FloatingToolbar>
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="DocumentBar, StatusBar, SaveState & SaveStatus" full>
              <div className="nt-showcase-col">
                <DocumentBar
                  title="Editorial Campaign v2"
                  onRename={noop}
                  status={<SaveStatus state="saved" />}
                  history={<UndoRedoButtons canUndo canRedo={false} onUndo={noop} onRedo={noop} />}
                  actions={<EditorButton variant="contained" size="small">Export</EditorButton>}
                />
                <StatusBar>
                  <StatusBarItem grow>Ready · 12 nodes · 0 warnings</StatusBarItem>
                  <SaveState state="saved" />
                  <SaveStatus state="saving" />
                  <SaveStatus state="dirty" />
                  <SaveStatus state="error" onRetry={noop} />
                </StatusBar>
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="PageHeader, PageLayout, PanelHeader, SectionHeader & Breadcrumbs" full>
              <div className="nt-showcase-col">
                <PageHeader
                  title="Workflows"
                  subtitle="Visual AI pipelines"
                  icon={<AutoAwesomeIcon size="md" />}
                  actions={<EditorButton variant="contained" size="small">New Workflow</EditorButton>}
                />
                <Breadcrumbs
                  showHomeIcon
                  items={[
                    { path: "home", label: "Workspace" },
                    { path: "proj", label: "Campaign" },
                    { path: "wf", label: "Trailer Cut" }
                  ]}
                  onNavigate={noop}
                />
                <Panel>
                  <PanelHeader title="Inspector Panel" count={4} actions={<ToolbarIconButton tooltip="More" aria-label="More" onClick={noop}><MoreVertIcon size="sm" /></ToolbarIconButton>} />
                  <SectionHeader title="Section Header" subtitle="Grouped controls" count={3} action={<EditorButton variant="text" size="small">Reset</EditorButton>} />
                </Panel>
                <div className="nt-showcase-preview-box">
                  <PageLayout title="Embedded PageLayout" subtitle="Padded scrollable container" padded>
                    <Caption>PageLayout body content</Caption>
                  </PageLayout>
                </div>
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="Surface, Card, StatCard, ScrollArea & Primitives">
              <div className="nt-showcase-col">
                <Surface bordered padding={SPACING.md}>
                  <FlexRow gap={SPACING.md} align="center">
                    <Box><Label>Box</Label></Box>
                    <Divider orientation="vertical" flexItem />
                    <FlexColumn gap={SPACING.xs}>
                      <Caption>FlexRow / FlexColumn / Stack</Caption>
                      <Stack spacing={1}>
                        <Chip label="Stack 1" size="small" />
                        <Chip label="Stack 2" size="small" />
                      </Stack>
                    </FlexColumn>
                  </FlexRow>
                </Surface>
                <Container maxWidth="sm">
                  <AutoGrid minItemWidth={140} gap={SPACING.md}>
                    <StatCard label="Runs" value="1,284" delta="+12%" hint="Last 7 days" />
                    <StatCard label="Latency" value="420" decimal="ms" hint="p95 median" />
                  </AutoGrid>
                </Container>
                <Card>
                  <CardHeader title="Card Header" subtitle="Card subtitle" />
                  <CardBody><Text size="small">Card body inside Surface hierarchy.</Text></CardBody>
                  <CardActions>
                    <EditorButton variant="text" size="small">Cancel</EditorButton>
                    <EditorButton variant="contained" size="small">Save</EditorButton>
                  </CardActions>
                </Card>
                <ScrollArea maxHeight={84}>
                  <div className="nt-showcase-col">
                    <Caption>ScrollArea line 1</Caption>
                    <Caption>ScrollArea line 2</Caption>
                    <Caption>ScrollArea line 3</Caption>
                    <Caption>ScrollArea line 4</Caption>
                  </div>
                </ScrollArea>
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="DockTabStrip, DockDropOverlay, ResizableDock, ResizeHandle & EditorActivationCover">
              <div className="nt-showcase-col">
                <DockTabStrip
                  ariaLabel="Panel tabs"
                  activeId={dockTab}
                  onActivate={setDockTab}
                  onClose={noop}
                  tabs={[
                    { id: "inspector", label: "Inspector" },
                    { id: "assets", label: "Assets" },
                    { id: "history", label: "History" }
                  ]}
                />
                <div className="nt-showcase-dock-frame">
                  <ResizableDock storageKey="showcase-dock" defaultWidth={180} minWidth={140} maxWidth={260} side="left">
                    <Box><Caption>ResizableDock</Caption></Box>
                  </ResizableDock>
                  <ResizeHandle orientation="vertical" value={resizeSize} min={120} max={360} onResize={(d) => setResizeSize((v) => Math.max(120, Math.min(360, v + d)))} ariaLabel="Resize divider" />
                  <div style={{ position: "relative", flex: 1, padding: 12 }}>
                    <Caption>Drop overlay + activation cover preview</Caption>
                    <DockDropOverlay zone="right" />
                    <EditorActivationCover onActivate={noop} />
                  </div>
                </div>
              </div>
            </ShowcaseCard>
          </div>
        </Section>

        {/* 5. TYPOGRAPHY & FEEDBACK */}
        <Section id="typography-feedback" title="Typography & Feedback" subtitle="Text hierarchy, code/logs, badges, status pills, alerts, progress and loading states">
          <div className="nt-showcase-grid">
            <ShowcaseCard title="Text, Label, Caption, Truncated, Highlight, Shimmer & ShortcutHint">
              <div className="nt-showcase-col">
                <Text size="big">Heading Text (big)</Text>
                <Text size="normal">Body text rendered with canonical design tokens.</Text>
                <Label>Label text (13px / 500)</Label>
                <Caption>Caption text (11px secondary)</Caption>
                <TruncatedText style={{ maxWidth: 220 }}>This is a very long filename that truncates cleanly with an ellipsis</TruncatedText>
                <HighlightText text="Search highlights matching tokens cleanly" query="matching" />
                <div className="nt-showcase-row">
                  <ShimmerText>Generating frames...</ShimmerText>
                  <ShortcutHint shortcut={["⌘", "K"]} />
                  <Code>npm run lint</Code>
                </div>
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="CodeBlock & LogView">
              <div className="nt-showcase-col">
                <CodeBlock language="ts" copyable>{`const result = await runWorkflow("demo");`}</CodeBlock>
                <LogView
                  maxHeight="110px"
                  copyable
                  lines={[
                    { text: "Connected to local runner", level: "info" },
                    { text: "Cached model weights loaded", level: "info" },
                    { text: "Fallback precision enabled", level: "warning" },
                    { text: "Completed in 1.2s", level: "info" }
                  ]}
                />
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="Chip, CountBadge, StatusDot, StatusPill, StatusIndicator & MediaLabel">
              <div className="nt-showcase-col">
                <div className="nt-showcase-row">
                  <Chip label="Default" size="small" />
                  <Chip label="Primary" color="primary" size="small" />
                  <Chip label="Outlined" variant="outlined" color="secondary" size="small" />
                  {!chipDeleted && <Chip label="Deletable" color="info" size="small" onDelete={() => setChipDeleted(true)} />}
                  <CountBadge count={7} color="primary" />
                  <CountBadge count={120} max={99} color="error" />
                </div>
                <div className="nt-showcase-row">
                  <StatusDot tone="success" label="Online" />
                  <StatusDot tone="warning" pulse label="Running" />
                  <StatusDot tone="error" label="Error" />
                  <StatusDot tone="neutral" label="Idle" />
                  <StatusPill tone="done">Ready</StatusPill>
                  <StatusPill tone="rendering">Rendering</StatusPill>
                  <StatusPill tone="warning">Queued</StatusPill>
                  <StatusPill tone="failed">Failed</StatusPill>
                  <StatusPill tone="neutral">Idle</StatusPill>
                </div>
                <div className="nt-showcase-row">
                  <StatusIndicator status="success" label="Completed" />
                  <StatusIndicator status="running" label="Running" pulse />
                  <StatusIndicator status="error" label="Failed" />
                  <MediaLabel>4K · 24fps</MediaLabel>
                </div>
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="AlertBanner & ConflictBanner">
              <div className="nt-showcase-col">
                <AlertBanner severity="info" title="Info">Workflow graph validated.</AlertBanner>
                <AlertBanner severity="success">Export finished successfully.</AlertBanner>
                <AlertBanner severity="warning">Low disk space on scratch volume.</AlertBanner>
                {showAlert && (
                  <AlertBanner severity="error" onClose={() => setShowAlert(false)}>
                    Provider key missing for remote model.
                  </AlertBanner>
                )}
                <ConflictBanner
                  conflicts={[{ unitId: "node-1", label: "Prompt Node edited remotely" }]}
                  onAccept={noop}
                  onDiscard={noop}
                />
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="ProgressBar, Spinners, ThinkingIndicator, MagicGenerationFill & Skeleton">
              <div className="nt-showcase-col">
                <ProgressBar value={68} label="Rendering" showValue />
                <ProgressBar value={0} progressVariant="indeterminate" label="Queued" />
                <div className="nt-showcase-row">
                  <LoadingSpinner size="small" />
                  <ButtonSpinner size="small" />
                  <ThinkingIndicator label="Thinking" />
                </div>
                <div className="nt-showcase-preview-box" style={{ minHeight: 56 }}>
                  <MagicGenerationFill framed />
                </div>
                <div className="nt-showcase-row">
                  <Skeleton preset="avatar" />
                  <Skeleton preset="text" width={140} />
                  <Skeleton preset="button" />
                </div>
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="EmptyState">
              <EmptyState
                title="No workflows yet"
                description="Create your first workflow to start generating media."
                actionText="Create Workflow"
                onAction={noop}
                size="small"
              />
            </ShowcaseCard>
          </div>
        </Section>

        {/* 6. DISCLOSURE, DATA & MEDIA */}
        <Section id="disclosure-data-media" title="Disclosure, Data & Media" subtitle="Collapsible sections, lists, tree rows, tables, presets, dropzones and media players">
          <div className="nt-showcase-grid-wide">
            <ShowcaseCard title="CollapsibleSection & Collapse">
              <div className="nt-showcase-col">
                <CollapsibleSection title="Expanded Section" defaultOpen>
                  <Caption>Expanded collapsible body content.</Caption>
                </CollapsibleSection>
                <CollapsibleSection title="Collapsed Section" defaultOpen={false}>
                  <Caption>Hidden until expanded.</Caption>
                </CollapsibleSection>
                <EditorButton variant="outlined" size="small" onClick={() => setCollapseOpen((v) => !v)}>
                  Toggle Collapse ({collapseOpen ? "Open" : "Closed"})
                </EditorButton>
                <Collapse open={collapseOpen}>
                  <Surface bordered padding={SPACING.sm}><Caption>Raw Collapse body content.</Caption></Surface>
                </Collapse>
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="ListGroup, ListItemRow, SelectableListItem, ListPanelItem & TreeRow">
              <div className="nt-showcase-col">
                <ListGroup compact>
                  <ListItemRow selected onClick={noop}>ListItemRow (Selected)</ListItemRow>
                  <ListItemRow onClick={noop}>ListItemRow (Default)</ListItemRow>
                </ListGroup>
                <SelectableListItem selected onClick={noop}><Caption>SelectableListItem (Selected)</Caption></SelectableListItem>
                <SelectableListItem secondary onClick={noop}><Caption>SelectableListItem (Secondary)</Caption></SelectableListItem>
                <ListPanelItem id="lp-1" name="Main Sketch" fallbackName="Untitled" icon={FolderOutlinedIcon} active secondary="3 layers" onOpen={noop} />
                <div>
                  <TreeRow depth={0} selected interactive><Caption>Scene Root</Caption></TreeRow>
                  <TreeRow depth={1} interactive><Caption>Camera Rig</Caption></TreeRow>
                  <TreeRow depth={2} interactive><Caption>Key Light</Caption></TreeRow>
                </div>
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="DataTable & VirtualList">
              <div className="nt-showcase-col">
                <DataTable
                  compact
                  columns={[
                    { key: "name", label: "Node" },
                    { key: "status", label: "Status" },
                    { key: "duration", label: "Duration", align: "right" }
                  ]}
                  rows={[
                    { name: "FluxImage", status: "Done", duration: "1.4s" },
                    { name: "Upscale2x", status: "Done", duration: "0.6s" },
                    { name: "SaveAsset", status: "Ready", duration: "0.1s" }
                  ]}
                />
                <div className="nt-showcase-list-frame">
                  <VirtualList
                    items={VIRTUAL_ITEMS}
                    estimateSize={32}
                    ariaLabel="Virtualized items"
                    renderItem={(item) => (
                      <FlexRow justify="space-between" padding={SPACING.sm}>
                        <Caption>{item.title}</Caption>
                        <Caption>{item.meta}</Caption>
                      </FlexRow>
                    )}
                  />
                </div>
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="DocumentListPanel">
              <div className="nt-showcase-list-frame">
                <DocumentListPanel
                  singular="project"
                  plural="projects"
                  documents={MOCK_DOCS}
                  isLoading={false}
                  isError={false}
                  emptyDescription="No projects created yet."
                  deleteTarget={null}
                  onCancelDelete={noop}
                  onConfirmDelete={noop}
                  renderItem={(doc) => (
                    <ListPanelItem
                      key={doc.id}
                      id={doc.id}
                      name={doc.name}
                      fallbackName="Untitled"
                      icon={FolderOutlinedIcon}
                      active={doc.id === activeDocId}
                      onOpen={(id) => setActiveDocId(id)}
                    />
                  )}
                />
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="PresetCard & PresetPicker" full>
              <div className="nt-showcase-col">
                <div className="nt-showcase-row">
                  <div className="nt-showcase-media-tile">
                    <PresetCard preset={MOCK_PRESETS[0]} selected activeFamily="veo" onClick={noop} />
                  </div>
                  <div className="nt-showcase-media-tile">
                    <PresetCard preset={MOCK_PRESETS[1]} disabled disabledReason="Requires image mode" onClick={noop} />
                  </div>
                </div>
                <PresetPicker presets={MOCK_PRESETS} value={selectedPresets} onChange={setSelectedPresets} activeFamily="veo" />
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="MediaControlChip, MediaThumbnail, ResponsiveImage, HoverVideoPreview, AudioPlayback & VideoPlayer" full>
              <div className="nt-showcase-col">
                <div className="nt-showcase-row">
                  <MediaControlChip
                    icon={<AspectRatioIcon size="xs" />}
                    label={aspectRatio}
                    onClick={(e) => setAspectMenuAnchor(e.currentTarget)}
                    data-testid="open-aspect-menu"
                  />
                  <MediaControlChip
                    icon={<TuneIcon size="xs" />}
                    label={mediaQuality}
                    onClick={(e) => setOptionMenuAnchor(e.currentTarget)}
                    data-testid="open-option-menu"
                  />
                  <MediaAspectRatioMenu
                    anchorEl={aspectMenuAnchor}
                    open={Boolean(aspectMenuAnchor)}
                    onClose={() => setAspectMenuAnchor(null)}
                    value={aspectRatio}
                    options={ASPECT_OPTIONS}
                    onChange={(v) => { setAspectRatio(v); setAspectMenuAnchor(null); }}
                  />
                  <MediaOptionMenu
                    anchorEl={optionMenuAnchor}
                    open={Boolean(optionMenuAnchor)}
                    onClose={() => setOptionMenuAnchor(null)}
                    header="Output Resolution"
                    value={mediaQuality}
                    options={MEDIA_OPTIONS}
                    onChange={(v) => { setMediaQuality(v); setOptionMenuAnchor(null); }}
                  />
                </div>
                <div className="nt-showcase-row">
                  <div className="nt-showcase-media-tile">
                    <MediaThumbnail
                      asset={{ id: "mock-img", content_type: "image/svg+xml", get_url: MOCK_SVG_SQUARE }}
                      alt="Sample thumbnail"
                      aspectRatio="1/1"
                    />
                  </div>
                  <div className="nt-showcase-media-tile">
                    <ResponsiveImage src={RESOLVED_POSTER} alt="Responsive preview" />
                  </div>
                  <div className="nt-showcase-video-frame">
                    <ResponsiveImage src={RESOLVED_POSTER} alt="Hover video preview poster" />
                    <HoverVideoPreview src={RESOLVED_POSTER ?? ("" as never)} poster={RESOLVED_POSTER} label="Hover video preview" />
                  </div>
                  <div className="nt-showcase-video-frame">
                    <VideoPlayer src="" poster={RESOLVED_POSTER} />
                  </div>
                  <AudioPlayback src={RESOLVED_AUDIO} label="Sample silent audio" />
                </div>
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="CheckerDropzone, DropZone & DropZoneOverlay" full>
              <div className="nt-showcase-grid">
                <div className="nt-showcase-preview-box">
                  <CheckerDropzone message="Drop an image here" icon={<ImageIcon size="md" />} onDrop={noop} />
                </div>
                <DropZone over overlay overlayLabel="Drop files to import">
                  <Box style={{ padding: 24 }}>
                    <Caption>DropZone content surface</Caption>
                  </Box>
                </DropZone>
                <div className="nt-showcase-preview-box">
                  <DropZoneOverlay state="over" label="Drop to upload" />
                </div>
              </div>
            </ShowcaseCard>
          </div>
        </Section>

        {/* 7. OVERLAYS & MENUS */}
        <Section id="overlays" title="Overlays & Menus" subtitle="Interactive triggers for Tooltip, Popover, Menus, Dialogs, ConfirmDialog, MobileBottomSheet and Select popups">
          <div className="nt-showcase-grid">
            <ShowcaseCard title="Overlay Triggers (Click to Inspect)" full>
              <div ref={anchorRef} className="nt-showcase-row">
                <Tooltip title="Tooltip preview text" open={tooltipOpen} onClose={() => setTooltipOpen(false)}>
                  <EditorButton
                    variant="outlined"
                    size="small"
                    data-testid="open-tooltip"
                    onClick={() => setTooltipOpen((v) => !v)}
                  >
                    Toggle Tooltip
                  </EditorButton>
                </Tooltip>

                <EditorButton
                  variant="outlined"
                  size="small"
                  data-testid="open-popover"
                  onClick={(e) => setPopoverAnchor(popoverAnchor ? null : e.currentTarget)}
                >
                  Open Popover
                </EditorButton>

                <EditorButton
                  variant="outlined"
                  size="small"
                  data-testid="open-editor-menu"
                  onClick={(e) => setEditorMenuAnchor(editorMenuAnchor ? null : e.currentTarget)}
                >
                  Open EditorMenu
                </EditorButton>

                <EditorButton
                  variant="outlined"
                  size="small"
                  data-testid="open-context-menu"
                  onClick={(e) => setContextMenuAnchor(contextMenuAnchor ? null : e.currentTarget)}
                >
                  Open ContextMenu
                </EditorButton>

                <EditorButton
                  variant="contained"
                  size="small"
                  data-testid="open-dialog"
                  onClick={() => setDialogOpen(true)}
                >
                  Open Dialog
                </EditorButton>

                <EditorButton
                  variant="outlined"
                  color="error"
                  size="small"
                  data-testid="open-confirm-dialog"
                  onClick={() => setConfirmOpen(true)}
                >
                  Open ConfirmDialog
                </EditorButton>

                <EditorButton
                  variant="outlined"
                  size="small"
                  data-testid="open-bottom-sheet"
                  onClick={() => setSheetOpen(true)}
                >
                  Open MobileBottomSheet
                </EditorButton>

                <EditorButton
                  variant="outlined"
                  size="small"
                  data-testid="open-overlay"
                  onClick={() => setOverlayOpen(true)}
                >
                  Open Overlay
                </EditorButton>
              </div>
            </ShowcaseCard>

            <ShowcaseCard title="Openable SelectField, NodeSelect & Autocomplete" full>
              <EditorUiProvider scope="inspector">
                <div className="nt-showcase-grid">
                  <div data-testid="open-select-field">
                    <SelectField
                      label="Overlay SelectField"
                      value={overlaySelectVal}
                      onChange={setOverlaySelectVal}
                      options={SELECT_OPTIONS}
                    />
                  </div>
                  <div data-testid="open-node-select">
                    <NodeSelect
                      value={overlayNodeSelectVal}
                      onChange={(e) => setOverlayNodeSelectVal(String(e.target.value))}
                    >
                      <NodeMenuItem value="flux">FLUX.1 Pro</NodeMenuItem>
                      <NodeMenuItem value="sdxl">Stable Diffusion XL</NodeMenuItem>
                      <NodeMenuItem value="veo">Veo 3</NodeMenuItem>
                    </NodeSelect>
                  </div>
                  <div data-testid="open-autocomplete">
                    <Autocomplete
                      label="Overlay Autocomplete"
                      options={AUTOCOMPLETE_OPTIONS}
                      value={overlayAutoVal}
                      onChange={(_, val) => setOverlayAutoVal(val)}
                    />
                  </div>
                </div>
              </EditorUiProvider>
            </ShowcaseCard>
          </div>

          {/* Mounted Overlays */}
          <Popover
            open={Boolean(popoverAnchor)}
            anchorEl={popoverAnchor}
            onClose={() => setPopoverAnchor(null)}
            placement="bottom-left"
          >
            <div className="nt-showcase-popover-body">
              <Label>Popover Content</Label>
              <Caption>Anchored popover surface using canonical elevation and tokens.</Caption>
              <EditorButton variant="outlined" size="small" onClick={() => setPopoverAnchor(null)}>Close</EditorButton>
            </div>
          </Popover>

          <EditorMenu
            open={Boolean(editorMenuAnchor)}
            anchorEl={editorMenuAnchor}
            onClose={() => setEditorMenuAnchor(null)}
          >
            <EditorMenuItem onClick={() => setEditorMenuAnchor(null)}>Duplicate node</EditorMenuItem>
            <EditorMenuItem onClick={() => setEditorMenuAnchor(null)}>Reset properties</EditorMenuItem>
            <MenuItemPrimitive
              label="Copy JSON"
              icon={<ContentCopyIcon size="xs" />}
              shortcut="⌘C"
              onClick={() => setEditorMenuAnchor(null)}
            />
            <MenuItemPrimitive
              label="Delete"
              icon={<DeleteIcon size="xs" />}
              destructive
              onClick={() => setEditorMenuAnchor(null)}
            />
          </EditorMenu>

          <ContextMenu
            open={Boolean(contextMenuAnchor)}
            anchorEl={contextMenuAnchor}
            onClose={() => setContextMenuAnchor(null)}
          >
            <MenuItemPrimitive label="Inspect" icon={<CheckIcon size="xs" />} checkable="checkbox" checked onClick={() => setContextMenuAnchor(null)} />
            <MenuItemPrimitive label="Rename" icon={<EditIcon size="xs" />} shortcut="F2" onClick={() => setContextMenuAnchor(null)} />
            <MenuItemPrimitive label="Delete" icon={<DeleteIcon size="xs" />} destructive onClick={() => setContextMenuAnchor(null)} />
          </ContextMenu>

          <Dialog
            open={dialogOpen}
            onClose={() => setDialogOpen(false)}
            title="Export Workflow"
            content={
              <div className="nt-showcase-col">
                <Text size="small">Confirm export settings for this workflow package.</Text>
                <DialogActionButtons
                  confirmText="Export"
                  cancelText="Cancel"
                  onConfirm={() => setDialogOpen(false)}
                  onCancel={() => setDialogOpen(false)}
                />
              </div>
            }
          />

          <ConfirmDialog
            open={confirmOpen}
            onClose={() => setConfirmOpen(false)}
            onConfirm={() => setConfirmOpen(false)}
            title="Delete Asset?"
            content="This removes the selected asset from the project folder."
            confirmText="Delete"
            cancelText="Cancel"
            destructive
          />

          <MobileBottomSheet
            open={sheetOpen}
            onClose={() => setSheetOpen(false)}
            title="Inspector Sheet"
          >
            <div className="nt-showcase-sheet-body">
              <Text size="small">MobileBottomSheet content rendered cleanly in dark and light modes.</Text>
              <EditorButton variant="contained" size="small" onClick={() => setSheetOpen(false)}>Done</EditorButton>
            </div>
          </MobileBottomSheet>

          <Overlay open={overlayOpen} onClose={() => setOverlayOpen(false)} centered>
            <div className="nt-showcase-overlay-box">
              <div className="nt-showcase-col">
                <Label>Overlay Backdrop</Label>
                <Caption>Click outside or press Close to dismiss.</Caption>
                <EditorButton variant="contained" size="small" onClick={() => setOverlayOpen(false)}>Close Overlay</EditorButton>
              </div>
            </div>
          </Overlay>
        </Section>
      </main>
    </div>
  );
}
