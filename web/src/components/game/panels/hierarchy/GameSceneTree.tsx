import { useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AddOutlinedIcon as AddIcon, CameraAltOutlinedIcon, ChevronRightIcon, CropSquareIcon, ErrorOutlineIcon, ExpandMoreIcon, FolderOpenOutlinedIcon, HelpOutlineIcon, ImageOutlinedIcon, LightModeOutlinedIcon, SensorsOutlinedIcon, StarOutlineIcon, ViewInArOutlinedIcon } from "@nodetool-ai/ui/icons";
import type { GameDocument, GameEntity, GameScene } from "@nodetool-ai/protocol/game.js";
import type { GameDocumentOp, GameValidationIssue } from "@nodetool-ai/game-runtime";

import type { GameEntityTarget } from "../../../../stores/game/GameDraftStore";

import {
  Box, Caption, EditorMenu, FlexColumn, FlexRow, MenuItemPrimitive,
  SearchInput, SPACING, ToolbarIconButton, Tooltip, TreeRow
} from "../../../ui_primitives";

import { reparentTransform } from "../../viewport2d/viewportGeometry";
import "./GameSceneTree.css";

interface GameSceneTreeProps {
  document: GameDocument;
  activeSceneId: string;
  selectedIds: readonly string[];
  issues?: readonly GameValidationIssue[];
  scriptErrorEntityId?: string | null;
  onSelect: (target: GameEntityTarget, additive: boolean) => void;
  onSelectScene: (id: string) => void;
  onOps: (ops: GameDocumentOp[]) => void;
}

type Preset = "sprite" | "wall" | "collectible" | "trigger" | "camera" | "empty";
type DropPosition = "before" | "inside" | "after";
const PRESETS: readonly { kind: Preset; labelKey: string; icon: ReactNode }[] = [
  { kind: "sprite", labelKey: "sprite", icon: <ImageOutlinedIcon className="nt-game-scene-tree-menu-icon" /> },
  { kind: "wall", labelKey: "staticWall", icon: <CropSquareIcon className="nt-game-scene-tree-menu-icon" /> },
  { kind: "collectible", labelKey: "collectible", icon: <StarOutlineIcon className="nt-game-scene-tree-menu-icon" /> },
  { kind: "trigger", labelKey: "trigger", icon: <SensorsOutlinedIcon className="nt-game-scene-tree-menu-icon" /> },
  { kind: "camera", labelKey: "camera", icon: <CameraAltOutlinedIcon className="nt-game-scene-tree-menu-icon" /> },
  { kind: "empty", labelKey: "empty", icon: <ViewInArOutlinedIcon className="nt-game-scene-tree-menu-icon" /> }
];

function presetEntity(kind: Preset, id: string, imageSlot: string | undefined, label: string): Extract<GameDocumentOp, { op: "add_entity" }>["entity"] {
  const entity: Extract<GameDocumentOp, { op: "add_entity" }>["entity"] = {
    id, name: label
  };
  if (imageSlot && (kind === "sprite" || kind === "wall" || kind === "collectible")) {
    entity.sprite = { assetId: imageSlot, width: 1, height: 1, layer: 0 };
  }
  if (kind === "wall") {
    entity.body2d = { type: "static", velocity: { x: 0, y: 0 } };
    entity.collider2d = { width: 1, height: 1, sensor: false, category: 1, mask: 0xffffffff };
  }
  if (kind === "collectible" || kind === "trigger") {
    entity.collider2d = { width: 1, height: 1, sensor: true, category: 1, mask: 0xffffffff };
    entity.behaviors = kind === "collectible" ? [{ kind, score: 1 }] : [{ kind, event: "trigger" }];
  }
  if (kind === "camera") entity.camera2d = { width: 16, height: 9, zoom: 1 };
  return entity;
}

interface VisibleRow {
  entity: GameEntity;
  depth: number;
  hasChildren: boolean;
}

/**
 * Rows of one group in parent-first order. Children of a collapsed entity are skipped.
 * A non-empty `needle` keeps matches and their ancestors and ignores entity collapse.
 */
function visibleRows(scene: GameScene, templateOnly: boolean, needle: string, collapsed: ReadonlySet<string>): VisibleRow[] {
  const entities = scene.entities.filter((entity) => entity.templateOnly === templateOnly);
  const byId = new Map(entities.map((entity) => [entity.id, entity]));
  const children = new Map<string | undefined, GameEntity[]>();
  for (const entity of entities) {
    const parent = entity.parentId && byId.has(entity.parentId) ? entity.parentId : undefined;
    const siblings = children.get(parent) ?? [];
    siblings.push(entity);
    children.set(parent, siblings);
  }
  const shown = new Set<string>();
  if (needle) for (const entity of entities) {
    if (!entity.name.toLowerCase().includes(needle) && !entity.id.toLowerCase().includes(needle)) continue;
    let ancestor: GameEntity | undefined = entity;
    const path = new Set<string>();
    while (ancestor && !path.has(ancestor.id)) {
      shown.add(ancestor.id);
      path.add(ancestor.id);
      ancestor = ancestor.parentId ? byId.get(ancestor.parentId) : undefined;
    }
  }
  const rows: VisibleRow[] = [];
  const visited = new Set<string>();
  const append = (entity: GameEntity, depth: number, hidden: boolean) => {
    if (visited.has(entity.id)) return;
    visited.add(entity.id);
    const kids = children.get(entity.id) ?? [];
    if (!hidden && (!needle || shown.has(entity.id))) rows.push({ entity, depth, hasChildren: kids.length > 0 });
    const hideKids = hidden || (!needle && collapsed.has(entity.id));
    for (const child of kids) append(child, depth + 1, hideKids);
  };
  for (const entity of children.get(undefined) ?? []) append(entity, 0, false);
  for (const entity of entities) if (!visited.has(entity.id)) append(entity, 0, false);
  return rows;
}

function isDescendant(scene: GameScene, sourceId: string, parentId: string): boolean {
  const byId = new Map(scene.entities.map((entity) => [entity.id, entity]));
  const seen = new Set<string>();
  let id: string | undefined = parentId;
  while (id && !seen.has(id)) {
    if (id === sourceId) return true;
    seen.add(id);
    id = byId.get(id)?.parentId;
  }
  return false;
}

function moveOps(scene: GameScene, entityId: string, targetId: string | null, position: DropPosition, prefabs = false): GameDocumentOp[] {
  const source = scene.entities.find((entity) => entity.id === entityId);
  const target = targetId ? scene.entities.find((entity) => entity.id === targetId) : undefined;
  if (!source || (targetId && !target) || source.id === target?.id) return [];
  const parentId = position === "inside" ? target?.id : target?.parentId;
  if (parentId && isDescendant(scene, source.id, parentId)) return [];
  const templateOnly = target ? target.templateOnly : prefabs;
  const remaining = scene.entities.filter((entity) => entity.id !== source.id);
  const targetIndex = target ? remaining.findIndex((entity) => entity.id === target.id) : -1;
  const toIndex = targetIndex < 0 ? remaining.length : position === "after" ? targetIndex + 1 : targetIndex;
  const ops: GameDocumentOp[] = [];
  if (source.parentId !== parentId || source.templateOnly !== templateOnly) {
    ops.push({ op: "update_entity", scene_id: scene.id, entity_id: entityId,
      set: { parentId: parentId ?? null, templateOnly, transform2d: reparentTransform(scene, entityId, parentId) } });
  }
  if (source.templateOnly !== templateOnly) for (const entity of scene.entities) {
    if (entity.id !== source.id && entity.templateOnly !== templateOnly && isDescendant(scene, source.id, entity.id)) {
      ops.push({ op: "update_entity", scene_id: scene.id, entity_id: entity.id, set: { templateOnly } });
    }
  }
  if (scene.entities.indexOf(source) !== toIndex) {
    ops.push({ op: "move_entity", scene_id: scene.id, entity_id: entityId, to_index: toIndex });
  }
  return ops;
}

function dropPosition(event: DragEvent<HTMLElement>): DropPosition {
  const bounds = event.currentTarget.getBoundingClientRect();
  const fraction = (event.clientY - bounds.top) / bounds.height;
  return fraction < 0.3 ? "before" : fraction > 0.7 ? "after" : "inside";
}

function entityIcon(entity: GameEntity) {
  if (entity.camera2d) return <CameraAltOutlinedIcon className="nt-game-scene-tree-icon" />;
  if (entity.light2d) return <LightModeOutlinedIcon className="nt-game-scene-tree-icon" />;
  if (entity.sprite || entity.tilemap) return <ImageOutlinedIcon className="nt-game-scene-tree-icon" />;
  return <ViewInArOutlinedIcon className="nt-game-scene-tree-icon" />;
}

export default function GameSceneTree({ document, activeSceneId, selectedIds, issues = [], scriptErrorEntityId, onSelect, onSelectScene, onOps }: GameSceneTreeProps) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const [addSceneId, setAddSceneId] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [dragged, setDragged] = useState<{ sceneId: string; entityId: string } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [collapsedScenes, setCollapsedScenes] = useState<Set<string>>(() => new Set());
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [searchCollapsedScenes, setSearchCollapsedScenes] = useState<Set<string>>(() => new Set());
  const [searchCollapsedGroups, setSearchCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [collapsedEntities, setCollapsedEntities] = useState<Set<string>>(() => new Set());
  const activeScene = document.scenes.find((scene) => scene.id === activeSceneId) ?? document.scenes[0];
  const needle = search.trim().toLowerCase();
  const imageSlot = Object.entries(document.assets).find(([, binding]) => binding.mediaKind === "image")?.[0];

  const toggleCollapsed = (key: string, setter: typeof setCollapsedScenes) => {
    setter((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const add = (kind: Preset) => {
    if (!addSceneId) return;
    const id = crypto.randomUUID().replaceAll("-", "");
    onOps([{ op: "add_entity", scene_id: addSceneId, entity: presetEntity(kind, id, imageSlot, t(`screen_game.hierarchy.presets.${kind === "wall" ? "staticWall" : kind}`)) }]);
    onSelect({ sceneId: addSceneId, entityId: id }, false);
    setAddSceneId(null);
  };
  const drop = (scene: GameScene, targetId: string | null, position: DropPosition, prefabs = false) => {
    if (dragged?.sceneId === scene.id) {
      const ops = moveOps(scene, dragged.entityId, targetId, position, prefabs);
      if (ops.length > 0) onOps(ops);
    }
    setDragged(null);
    setDropTarget(null);
  };
  const moveWithKeyboard = (event: KeyboardEvent<HTMLElement>, scene: GameScene, entity: GameEntity) => {
    if (!event.altKey || !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    const siblings = scene.entities.filter((item) => item.parentId === entity.parentId && item.templateOnly === entity.templateOnly);
    const index = siblings.findIndex((item) => item.id === entity.id);
    const target = event.key === "ArrowUp" ? siblings[index - 1] :
      event.key === "ArrowDown" ? siblings[index + 1] :
      event.key === "ArrowRight" ? siblings[index - 1] :
      entity.parentId ? scene.entities.find((item) => item.id === entity.parentId) : undefined;
    if (!target) return;
    const position: DropPosition = event.key === "ArrowRight" ? "inside" :
      event.key === "ArrowDown" || event.key === "ArrowLeft" ? "after" : "before";
    const ops = moveOps(scene, entity.id, target.id, position);
    if (ops.length > 0) onOps(ops);
  };

  const chevron = (expanded: boolean) => expanded
    ? <ExpandMoreIcon className="nt-game-scene-tree-icon" aria-hidden="true" />
    : <ChevronRightIcon className="nt-game-scene-tree-icon" aria-hidden="true" />;
  const toggleButton = (label: string, expanded: boolean, onToggle: () => void, disabled = false) => (
    <FlexRow component="button" align="center" justify="center" aria-label={t(expanded ? "screen_game.hierarchy.collapse" : "screen_game.hierarchy.expand", { name: label })}
      aria-expanded={expanded} aria-disabled={disabled} onClick={(event) => { event.stopPropagation(); if (!disabled) onToggle(); }}
      className="nt-game-scene-tree-row-button nt-game-scene-tree-toggle-button">
      {chevron(expanded)}
    </FlexRow>
  );

  return (
    <FlexColumn className="nt-web-game-scene-tree-4c6405-sx-1">
      <FlexRow role="toolbar" aria-label={t("screen_game.hierarchy.toolbar")} align="center" gap={SPACING.xs} className="nt-web-game-scene-tree-4c6405-sx-2">
        <ToolbarIconButton icon={<AddIcon fontSize="small" />} tooltip={t("screen_game.hierarchy.addEntityToScene", { scene: activeScene?.name ?? t("screen_game.hierarchy.scene") })}
          aria-haspopup="menu" aria-expanded={Boolean(addSceneId)} disabled={!activeScene}
          onClick={(event) => { if (!activeScene) return; setAnchor(event.currentTarget); setAddSceneId(activeScene.id); }} />
        <Box className="nt-web-game-scene-tree-4c6405-sx-3"><SearchInput value={search} onChange={(value) => {
          setSearch(value);
          setSearchCollapsedScenes(new Set());
          setSearchCollapsedGroups(new Set());
        }} placeholder={t("screen_game.hierarchy.searchPlaceholder")} ariaLabel={t("screen_game.hierarchy.searchEntities")} size="small" fullWidth
          className="nt-game-scene-tree-search" /></Box>
        <Tooltip title={t("screen_game.hierarchy.keyboardHelp")}>
          <Box
            component="span"
            tabIndex={0}
            role="img"
            aria-label={t("screen_game.hierarchy.keyboardHelpLabel")}
            className="nt-web-game-scene-tree-4c6405-sx-4"
          >
            <HelpOutlineIcon className="nt-game-scene-tree-icon" />
          </Box>
        </Tooltip>
      </FlexRow>
      <FlexColumn className="nt-web-game-scene-tree-4c6405-sx-5">
      {document.scenes.map((scene, sceneIndex) => {
        const sceneExpanded = !((needle ? searchCollapsedScenes : collapsedScenes).has(scene.id));
        const isActive = activeSceneId === scene.id;
        return (
        <FlexColumn key={scene.id}>
          <TreeRow depth={0} baseIndent={SPACING.none} className="nt-game-scene-tree-row">
            {toggleButton(scene.name, sceneExpanded, () => toggleCollapsed(scene.id, needle ? setSearchCollapsedScenes : setCollapsedScenes))}
            <FlexRow component="button" align="center" gap={SPACING.xs} aria-label={t("screen_game.hierarchy.sceneLabel", { name: scene.name })} aria-pressed={isActive}
              onClick={() => onSelectScene(scene.id)}
              className="nt-game-scene-tree-row-button nt-game-scene-tree-scene-button" data-active={isActive ? "true" : undefined}>
              <FolderOpenOutlinedIcon className="nt-game-scene-tree-icon nt-game-scene-tree-folder-icon" data-active={isActive ? "true" : undefined} />
              <Box component="span" className="nt-game-scene-tree-truncate">{scene.name}</Box>
            </FlexRow>
          </TreeRow>
          {sceneExpanded && ([false, true] as const).map((prefabs) => {
            const rows = visibleRows(scene, prefabs, needle, collapsedEntities);
            if (prefabs && rows.length === 0 && !dragged) return null;
            const groupKey = `${scene.id}:${prefabs ? "prefabs" : "entities"}`;
            const groupExpanded = !((needle ? searchCollapsedGroups : collapsedGroups).has(groupKey));
            const groupName = t(prefabs ? "screen_game.hierarchy.prefabs" : "screen_game.hierarchy.entities");
            return (
              <FlexColumn key={String(prefabs)}>
                <TreeRow depth={1} baseIndent={SPACING.none} indentStep={SPACING.xl}
                  onDragOver={(event) => { if (dragged?.sceneId === scene.id) event.preventDefault(); }}
                  onDrop={(event) => { event.preventDefault(); drop(scene, null, "inside", prefabs); }}
                  className="nt-game-scene-tree-row" data-prefabs={prefabs ? "true" : undefined}>
                  <FlexRow component="button" align="center" gap={SPACING.xs} aria-label={t("screen_game.hierarchy.groupInScene", { group: groupName, scene: scene.name })}
                    aria-expanded={groupExpanded}
                    onClick={() => toggleCollapsed(groupKey, needle ? setSearchCollapsedGroups : setCollapsedGroups)}
                    className="nt-game-scene-tree-row-button nt-game-scene-tree-group-button">
                    {chevron(groupExpanded)}
                    <Caption component="span" className="nt-web-game-scene-tree-4c6405-sx-6">{groupName}</Caption>
                  </FlexRow>
                </TreeRow>
                {groupExpanded && rows.map(({ entity, depth, hasChildren }) => {
                  const hasIssue = entity.id === scriptErrorEntityId || issues.some((issue) => issue.path[0] === "scenes" &&
                    issue.path[1] === sceneIndex && issue.path[2] === "entities" && scene.entities[issue.path[3] as number]?.id === entity.id);
                  const selected = scene.id === activeSceneId && selectedIds.includes(entity.id);
                  const name = entity.name || entity.id;
                  const expanded = needle !== "" || !collapsedEntities.has(entity.id);
                  return (
                    <TreeRow key={entity.id} interactive selected={selected} depth={depth + 2} baseIndent={SPACING.none}
                      indentStep={SPACING.xl}
                      className="nt-game-scene-tree-row nt-game-scene-tree-entity-row"
                      data-has-issue={hasIssue ? "true" : undefined}
                      data-drop-target={dropTarget === entity.id ? "true" : undefined}>
                      {hasChildren
                        ? toggleButton(name, expanded, () => toggleCollapsed(entity.id, setCollapsedEntities), needle !== "")
                        : <Box aria-hidden="true" className="nt-web-game-scene-tree-4c6405-sx-7 nt-game-scene-tree-chevron-spacer" />}
                      <FlexRow component="button" draggable align="center" gap={SPACING.xs}
                        aria-label={hasIssue ? t("screen_game.hierarchy.entityHasErrors", { name }) : name}
                        aria-pressed={selected}
                        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight"
                        onClick={(event) => onSelect({ sceneId: scene.id, entityId: entity.id }, event.shiftKey || event.metaKey || event.ctrlKey)}
                        onKeyDown={(event) => moveWithKeyboard(event, scene, entity)}
                        onDragStart={(event) => {
                          event.dataTransfer.setData("text/plain", entity.id);
                          event.dataTransfer.effectAllowed = "move";
                          setDragged({ sceneId: scene.id, entityId: entity.id });
                        }}
                        onDragEnd={() => { setDragged(null); setDropTarget(null); }}
                        onDragOver={(event) => { if (dragged?.sceneId !== scene.id) return; event.preventDefault(); setDropTarget(entity.id); }}
                        onDragLeave={() => setDropTarget((current) => current === entity.id ? null : current)}
                        onDrop={(event) => { event.preventDefault(); drop(scene, entity.id, dropPosition(event)); }}
                        className="nt-game-scene-tree-row-button nt-game-scene-tree-entity-button" data-prefabs={prefabs ? "true" : undefined}>
                        <FlexRow component="span" align="center" className="nt-web-game-scene-tree-4c6405-sx-7 nt-game-scene-tree-entity-icon-wrap" data-has-issue={hasIssue ? "true" : undefined}>{entityIcon(entity)}</FlexRow>
                        <Box component="span" className="nt-game-scene-tree-truncate">{name}</Box>
                        {hasIssue && <ErrorOutlineIcon className="nt-game-scene-tree-icon nt-game-scene-tree-error-icon" aria-hidden="true" />}
                      </FlexRow>
                    </TreeRow>
                  );
                })}
              </FlexColumn>
            );
          })}
        </FlexColumn>
      ); })}
      </FlexColumn>
      <EditorMenu anchorEl={anchor} open={Boolean(addSceneId)} onClose={() => setAddSceneId(null)}
        slotProps={{ list: { "aria-label": t("screen_game.hierarchy.addGameEntity") } }}>
        {PRESETS.map(({ kind, labelKey, icon }) => (
          <MenuItemPrimitive key={kind} label={t(`screen_game.hierarchy.presets.${labelKey}`)} icon={icon} onClick={() => add(kind)}
            disabled={kind === "sprite" && !imageSlot}
            secondary={kind === "sprite" && !imageSlot ? t("screen_game.hierarchy.installImageFirst") : undefined} />
        ))}
      </EditorMenu>
    </FlexColumn>
  );
}
