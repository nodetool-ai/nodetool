/** The four places a dock group can sit. Editors decide which panels start where. */
export const DOCK_REGIONS = ["left", "right", "bottom", "viewport"] as const;
export type DockRegion = typeof DOCK_REGIONS[number];

/** What an editor registers for each panel it can dock. */
export interface DockPanelRegistration {
  readonly id: string;
  readonly title: string;
  readonly icon: unknown;
  readonly defaultRegion: DockRegion;
}

export interface DockLayoutGroup {
  id: string;
  panels: string[];
  activePanelId: string;
  /** Share of its region's length, relative to the other groups there. Absent means 1. */
  weight?: number;
}

export interface DockLayout {
  version: 1;
  regions: {
    left: DockLayoutGroup[];
    right: DockLayoutGroup[];
    bottom: DockLayoutGroup[];
    viewport: DockLayoutGroup[];
  };
  hidden: string[];
  sizes: {
    left: number;
    right: number;
    bottom: number;
  };
}

export type DockLayoutParseResult<T> =
  | { readonly success: true; readonly data: T }
  | { readonly success: false; readonly error: { readonly issues: readonly { readonly message: string }[] } };

export interface DockLayoutSchema<T = DockLayout> {
  readonly parse: (value: unknown) => T;
  readonly safeParse: (value: unknown) => DockLayoutParseResult<T>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) { return false; }
  }
  return true;
}

function isPanelId(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= 256;
}

function isFiniteInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

const GROUP_KEYS = new Set(["id", "panels", "activePanelId", "weight"]);
const REGION_KEYS = new Set<string>(DOCK_REGIONS);
const SIZE_KEYS = new Set(["left", "right", "bottom"]);
const LAYOUT_KEYS = new Set(["version", "regions", "hidden", "sizes"]);

function parseGroup(value: unknown): DockLayoutGroup | null {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, GROUP_KEYS)) { return null; }
  if (!isPanelId(value["id"]) || !isPanelId(value["activePanelId"])) { return null; }
  const panels = value["panels"];
  if (!Array.isArray(panels) || panels.length < 1 || panels.length > 512 || !panels.every(isPanelId)) { return null; }
  const weight = value["weight"];
  if (weight !== undefined && !isFiniteInRange(weight, 0.05, 20)) { return null; }
  return weight === undefined
    ? { id: value["id"], panels: [...panels], activePanelId: value["activePanelId"] }
    : { id: value["id"], panels: [...panels], activePanelId: value["activePanelId"], weight };
}

function parseGroups(value: unknown): DockLayoutGroup[] | null {
  if (!Array.isArray(value) || value.length > 128) { return null; }
  const parsed: DockLayoutGroup[] = [];
  for (const entry of value) {
    const g = parseGroup(entry);
    if (!g) { return null; }
    parsed.push(g);
  }
  return parsed;
}

function parseBaseDockLayout(value: unknown): DockLayout | null {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, LAYOUT_KEYS)) { return null; }
  if (value["version"] !== 1) { return null; }
  const regions = value["regions"];
  if (!isPlainRecord(regions) || !hasOnlyKeys(regions, REGION_KEYS)) { return null; }
  const left = parseGroups(regions["left"]);
  const right = parseGroups(regions["right"]);
  const bottom = parseGroups(regions["bottom"]);
  const viewport = parseGroups(regions["viewport"]);
  if (!left || !right || !bottom || !viewport) { return null; }
  const hidden = value["hidden"];
  if (!Array.isArray(hidden) || hidden.length > 512 || !hidden.every(isPanelId)) { return null; }
  const sizes = value["sizes"];
  if (!isPlainRecord(sizes) || !hasOnlyKeys(sizes, SIZE_KEYS)) { return null; }
  if (!isFiniteInRange(sizes["left"], 100, 1600)
    || !isFiniteInRange(sizes["right"], 100, 1600)
    || !isFiniteInRange(sizes["bottom"], 80, 1000)) { return null; }
  return {
    version: 1,
    regions: { left, right, bottom, viewport },
    hidden: [...hidden],
    sizes: { left: sizes["left"], right: sizes["right"], bottom: sizes["bottom"] }
  };
}
export type DockLayoutAction =
  | {
    readonly type: "move"; readonly panelId: string; readonly region: DockRegion; readonly groupId: string; readonly index: number;
    /** Where a new group goes in its region: beside this group, else at the end. */
    readonly anchor?: { readonly groupId: string; readonly side: "before" | "after" };
  }
  | { readonly type: "resizeGroups"; readonly region: DockRegion; readonly weights: Readonly<Record<string, number>> }
  | { readonly type: "activate"; readonly panelId: string }
  | { readonly type: "hide"; readonly panelId: string }
  | { readonly type: "reveal"; readonly panelId: string }
  | { readonly type: "resize"; readonly region: "left" | "right" | "bottom"; readonly size: number }
  | { readonly type: "preset"; readonly name: string };

/** Everything an editor decides about its dock. The rest of the layout model is shared. */
export interface DockLayoutConfig {
  /** Lowercase noun for the editor, used in accessible names such as "Resize game left panels". */
  readonly editorLabel: string;
  /** Storage key prefix. The store appends `:<namespace>`, e.g. `nodetool.game-layout.v1`. */
  readonly persistKeyPrefix: string;
  /** Panels that cannot be hidden or closed, and must be placed in every layout. */
  readonly requiredPanels: readonly string[];
  /** Built-in layout names in menu order. The first is the default. Saved layouts cannot reuse them. */
  readonly presets: readonly string[];
  /** Largest share of the dock's height the bottom region may take. Absent means one half. */
  readonly maxBottomFraction?: number;
  /** Builds the built-in layout with this name. */
  readonly createPreset: (name: string) => DockLayout;
}

export interface DockLayoutModel extends DockLayoutConfig {
  readonly schema: DockLayoutSchema<DockLayout>;
  readonly createLayout: (name?: string) => DockLayout;
  readonly hydrate: (value: unknown) => DockLayout;
  readonly registerMissingPanels: (layout: DockLayout, panels: readonly DockPanelRegistration[]) => DockLayout;
  /** Returns `layout` itself when the action changes nothing, so stores skip renders and persistence writes. */
  readonly transition: (layout: DockLayout, action: DockLayoutAction) => DockLayout;
}

export function capitalizeLabel(label: string): string {
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function allDockGroups(layout: DockLayout): DockLayoutGroup[] {
  return DOCK_REGIONS.flatMap((region) => layout.regions[region]);
}

export function dockRegionOfGroup(layout: DockLayout, groupId: string): DockRegion | undefined {
  return DOCK_REGIONS.find((region) => layout.regions[region].some((entry) => entry.id === groupId));
}

export function dockGroupOfPanel(layout: DockLayout, panelId: string): DockLayoutGroup | undefined {
  return allDockGroups(layout).find((entry) => entry.panels.includes(panelId));
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/** Compares every persisted field, so callers can keep the current object when an action changes nothing. */
export function sameDockLayout(a: DockLayout, b: DockLayout): boolean {
  return a === b || (a.version === b.version && sameIds(a.hidden, b.hidden)
    && a.sizes.left === b.sizes.left && a.sizes.right === b.sizes.right && a.sizes.bottom === b.sizes.bottom
    && DOCK_REGIONS.every((region) => a.regions[region].length === b.regions[region].length
      && a.regions[region].every((entry, index) => {
        const other = b.regions[region][index];
        return entry.id === other.id && entry.activePanelId === other.activePanelId && entry.weight === other.weight
          && sameIds(entry.panels, other.panels);
      })));
}

export function createDockLayoutModel(config: DockLayoutConfig): DockLayoutModel {
  if (config.presets.length === 0) { throw new Error("A dock needs at least one preset"); }
  const required = new Set(config.requiredPanels);
  const schema: DockLayoutSchema<DockLayout> = {
    safeParse(value): DockLayoutParseResult<DockLayout> {
      const layout = parseBaseDockLayout(value);
      if (!layout) {
        return { success: false, error: { issues: [{ message: "Invalid dock layout" }] } };
      }
      const issues: { readonly message: string }[] = [];
      const panelIds = new Set<string>();
      const groupIds = new Set<string>();
      for (const region of DOCK_REGIONS) {
        for (const entry of layout.regions[region]) {
          if (groupIds.has(entry.id)) { issues.push({ message: "Duplicate group placement" }); }
          groupIds.add(entry.id);
          if (!entry.panels.includes(entry.activePanelId)) {
            issues.push({ message: "Active panel is outside its group" });
          }
          for (const id of entry.panels) {
            if (panelIds.has(id)) { issues.push({ message: "Duplicate panel placement" }); }
            panelIds.add(id);
          }
        }
      }
      for (const id of required) {
        if (!panelIds.has(id) || layout.hidden.includes(id)) {
          issues.push({ message: `The ${id} must remain available` });
        }
      }
      if (new Set(layout.hidden).size !== layout.hidden.length) {
        issues.push({ message: "Duplicate hidden panel" });
      }
      if (issues.length > 0) {
        return { success: false, error: { issues } };
      }
      return { success: true, data: layout };
    },
    parse(value): DockLayout {
      const result = schema.safeParse(value);
      if (!result.success) {
        throw new Error(result.error.issues[0]?.message ?? "Invalid dock layout");
      }
      return result.data;
    }
  };

  const createLayout = (name: string = config.presets[0] ?? ""): DockLayout => schema.parse(config.createPreset(name));

  function presetWithExtensions(layout: DockLayout, name: string): DockLayout {
    const preset = createLayout(name);
    const builtInIds = new Set(allDockGroups(preset).flatMap((entry) => entry.panels));
    const groupIds = new Set(allDockGroups(preset).map((entry) => entry.id));
    let nextGroup = 0;
    for (const region of DOCK_REGIONS) {
      for (const prior of layout.regions[region]) {
        const panels = prior.panels.filter((id) => !builtInIds.has(id));
        if (panels.length === 0) { continue; }
        const sameGroup = preset.regions[region].find((entry) => entry.id === prior.id);
        if (sameGroup) {
          sameGroup.panels = [...sameGroup.panels, ...panels];
          continue;
        }
        let id = prior.id;
        while (groupIds.has(id)) { id = `preset-extension-${nextGroup}`; nextGroup += 1; }
        groupIds.add(id);
        preset.regions[region].push({ id, panels, activePanelId: panels.includes(prior.activePanelId) ? prior.activePanelId : panels[0] });
      }
    }
    preset.hidden = [...preset.hidden, ...layout.hidden.filter((id) => !builtInIds.has(id))];
    return schema.parse(preset);
  }

  function registerMissingPanels(layout: DockLayout, panels: readonly DockPanelRegistration[]): DockLayout {
    const placed = new Set(allDockGroups(layout).flatMap((entry) => entry.panels));
    const groupIds = new Set(allDockGroups(layout).map((entry) => entry.id));
    let result = layout;
    let nextGroup = 0;
    for (const panel of panels) {
      if (placed.has(panel.id)) { continue; }
      const entries = result.regions[panel.defaultRegion];
      const target = entries[0];
      let groupId = `${panel.defaultRegion}-extension-${nextGroup}`;
      while (groupIds.has(groupId)) { nextGroup += 1; groupId = `${panel.defaultRegion}-extension-${nextGroup}`; }
      groupIds.add(groupId);
      const updated = target
        ? [{ ...target, panels: [...target.panels, panel.id] }, ...entries.slice(1)]
        : [{ id: groupId, panels: [panel.id], activePanelId: panel.id }];
      result = { ...result, regions: { ...result.regions, [panel.defaultRegion]: updated } };
      placed.add(panel.id);
    }
    return result === layout ? layout : schema.parse(result);
  }

  function apply(layout: DockLayout, action: DockLayoutAction): DockLayout {
    if (action.type === "preset") { return presetWithExtensions(layout, action.name); }
    if (action.type === "resize") {
      return schema.parse({ ...layout, sizes: { ...layout.sizes, [action.region]: action.size } });
    }
    if (action.type === "resizeGroups") {
      const entries = layout.regions[action.region].map((entry) => {
        const weight = action.weights[entry.id];
        return weight === undefined ? entry : { ...entry, weight };
      });
      return schema.parse({ ...layout, regions: { ...layout.regions, [action.region]: entries } });
    }
    const sourceRegion = DOCK_REGIONS.find((region) => layout.regions[region].some((entry) => entry.panels.includes(action.panelId)));
    if (!sourceRegion) { throw new Error(`${capitalizeLabel(config.editorLabel)} panel ${action.panelId} has no layout placement`); }
    if (action.type === "hide") {
      if (required.has(action.panelId)) { return layout; }
      return layout.hidden.includes(action.panelId) ? layout : schema.parse({ ...layout, hidden: [...layout.hidden, action.panelId] });
    }
    if (action.type === "activate" || action.type === "reveal") {
      const entries = layout.regions[sourceRegion].map((entry) => entry.panels.includes(action.panelId)
        ? { ...entry, activePanelId: action.panelId } : entry);
      return { ...layout, hidden: action.type === "reveal" ? layout.hidden.filter((id) => id !== action.panelId) : layout.hidden,
        regions: { ...layout.regions, [sourceRegion]: entries } };
    }
    if (!Number.isInteger(action.index) || action.index < 0) { throw new Error("Invalid panel insertion index"); }
    const targetRegion = dockRegionOfGroup(layout, action.groupId);
    if (targetRegion && targetRegion !== action.region) { throw new Error("Dock group belongs to another region"); }
    const originalTarget = layout.regions[action.region].find((entry) => entry.id === action.groupId);
    if (originalTarget?.panels.length === 1 && originalTarget.panels[0] === action.panelId && action.index === 0) { return layout; }
    const regions = { ...layout.regions };
    regions[sourceRegion] = regions[sourceRegion].flatMap((entry) => {
      const panels = entry.panels.filter((id) => id !== action.panelId);
      return panels.length ? [{ ...entry, panels, activePanelId: entry.activePanelId === action.panelId ? panels[0] : entry.activePanelId }] : [];
    });
    const target = regions[action.region].find((entry) => entry.id === action.groupId);
    if (action.index > (target?.panels.length ?? 0)) { throw new Error("Panel insertion index exceeds group length"); }
    const panels = [...(target?.panels ?? [])];
    panels.splice(action.index, 0, action.panelId);
    const moved = target ? { ...target, panels, activePanelId: action.panelId } : { id: action.groupId, panels, activePanelId: action.panelId };
    if (target) {
      regions[action.region] = regions[action.region].map((entry) => entry.id === target.id ? moved : entry);
    } else {
      const entries = [...regions[action.region]];
      const anchorIndex = action.anchor ? entries.findIndex((entry) => entry.id === action.anchor?.groupId) : -1;
      entries.splice(anchorIndex < 0 ? entries.length : anchorIndex + (action.anchor?.side === "after" ? 1 : 0), 0, moved);
      regions[action.region] = entries;
    }
    return schema.parse({ ...layout, regions });
  }

  return {
    ...config,
    schema,
    createLayout,
    hydrate(value) {
      const parsed = schema.safeParse(value);
      return parsed.success ? parsed.data : createLayout();
    },
    registerMissingPanels,
    transition(layout, action) {
      const next = apply(layout, action);
      return sameDockLayout(layout, next) ? layout : next;
    }
  };
}
