import { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { VisibilityIcon, VisibilityOffIcon, ViewInArIcon, LightModeIcon, LightbulbIcon, FlashlightOnIcon, CameraAltIcon, AccessibilityNewIcon, FolderOutlinedIcon, AccountTreeOutlinedIcon, ChevronRightIcon, DriveFileRenameOutlineIcon, ContentCopyIcon, CenterFocusStrongIcon, DeleteOutlineIcon, VerticalAlignTopIcon } from "@nodetool-ai/ui/icons";

import {
  Box,
  ContextMenu,
  FlexColumn,
  FlexRow,
  ToolbarIconButton,
  InlineEditableText,
  MenuItemPrimitive,
  ScrollArea,
  SearchInput,
  TreeRow,
  EmptyState,
  cn
} from "@nodetool-ai/ui";
import type { SceneTreeNode } from "./sceneTree.js";
import { shortcutKeys } from "./editorShortcuts.js";

export type OutlinerAction =
  | "rename"
  | "duplicate"
  | "focus"
  | "toggleVisible"
  | "unparent"
  | "delete";

const TypeIcon = ({
  type,
  hasChildren
}: {
  type: string;
  hasChildren: boolean;
}) => {
  if (type === "DirectionalLight") {
    return (
      <LightModeIcon className="nt-model3d-outliner-icon nt-model3d-outliner-icon--warning" />
    );
  }
  if (type === "SpotLight") {
    return (
      <FlashlightOnIcon className="nt-model3d-outliner-icon nt-model3d-outliner-icon--warning" />
    );
  }
  if (type.includes("Light")) {
    return (
      <LightbulbIcon className="nt-model3d-outliner-icon nt-model3d-outliner-icon--warning" />
    );
  }
  if (type.includes("Camera")) {
    return (
      <CameraAltIcon className="nt-model3d-outliner-icon nt-model3d-outliner-icon--secondary" />
    );
  }
  if (type === "Figure") {
    return (
      <AccessibilityNewIcon className="nt-model3d-outliner-icon nt-model3d-outliner-icon--info" />
    );
  }
  if (type === "Mesh" || type === "SkinnedMesh") {
    return (
      <ViewInArIcon className="nt-model3d-outliner-icon nt-model3d-outliner-icon--info" />
    );
  }
  if (type === "Bone") {
    return (
      <AccountTreeOutlinedIcon className="nt-model3d-outliner-icon nt-model3d-outliner-icon--muted" />
    );
  }
  return (
    <FolderOutlinedIcon
      className={cn(
        "nt-model3d-outliner-icon",
        hasChildren
          ? "nt-model3d-outliner-icon--primary"
          : "nt-model3d-outliner-icon--muted"
      )}
    />
  );
};

interface FlatRow {
  node: SceneTreeNode;
  /** Hidden by an ancestor, so the row is dimmed even if its own flag is on. */
  inheritedHidden: boolean;
}

/**
 * Flatten the tree into the rows on screen. A search shows matches with their
 * ancestors and ignores collapsed state, so a match is never hidden.
 */
const flattenRows = (
  nodes: SceneTreeNode[],
  collapsed: ReadonlySet<string>,
  query: string
): FlatRow[] => {
  const needle = query.trim().toLowerCase();
  const rows: FlatRow[] = [];
  const matches = (node: SceneTreeNode): boolean =>
    node.name.toLowerCase().includes(needle) || node.children.some(matches);
  const walk = (list: SceneTreeNode[], hiddenAbove: boolean) => {
    for (const node of list) {
      if (needle && !matches(node)) {
        continue;
      }
      rows.push({ node, inheritedHidden: hiddenAbove });
      if (needle || !collapsed.has(node.uuid)) {
        walk(node.children, hiddenAbove || !node.visible);
      }
    }
  };
  walk(nodes, false);
  return rows;
};

const DRAG_TYPE = "application/x-nodetool-scene-node";

interface OutlinerRowProps {
  row: FlatRow;
  selected: boolean;
  /** The one row Tab lands on (roving tabindex). */
  focusable: boolean;
  expanded: boolean;
  editing: boolean;
  dropTarget: boolean;
  onSelect: (uuid: string) => void;
  onToggleVisible: (uuid: string) => void;
  onToggleExpanded: (uuid: string) => void;
  onEditingChange: (uuid: string | null) => void;
  onRename: (uuid: string, name: string) => void;
  onContextMenu: (uuid: string, x: number, y: number) => void;
  onDragTarget: (uuid: string | null) => void;
  onDropOn: (draggedUuid: string, targetUuid: string | null) => void;
  onKeyNavigate: (uuid: string, key: string) => void;
}

const OutlinerRow = memo(
  ({
    row,
    selected,
    focusable,
    expanded,
    editing,
    dropTarget,
    onSelect,
    onToggleVisible,
    onToggleExpanded,
    onEditingChange,
    onRename,
    onContextMenu,
    onDragTarget,
    onDropOn,
    onKeyNavigate
  }: OutlinerRowProps) => {
    const { t } = useTranslation();
    const { node, inheritedHidden } = row;
    const hasChildren = node.children.length > 0;
    const dimmed = !node.visible || inheritedHidden;

    return (
      <TreeRow
        role="treeitem"
        tabIndex={focusable ? 0 : -1}
        aria-selected={selected}
        aria-expanded={hasChildren ? expanded : undefined}
        aria-level={node.depth + 1}
        aria-label={t("i18n-cont-model-editor-11.outliner.objectLabel", {
          name: node.name,
          type: node.type
        })}
        data-uuid={node.uuid}
        selected={selected}
        interactive
        depth={node.depth}
        draggable={!editing}
        onClick={() => onSelect(node.uuid)}
        onDoubleClick={() => onEditingChange(node.uuid)}
        onContextMenu={(e: React.MouseEvent) => {
          e.preventDefault();
          onSelect(node.uuid);
          onContextMenu(node.uuid, e.clientX, e.clientY);
        }}
        onKeyDown={(e: React.KeyboardEvent) => {
          if (e.target !== e.currentTarget || editing) {
            return;
          }
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect(node.uuid);
          } else if (e.key === "F2") {
            e.preventDefault();
            onEditingChange(node.uuid);
          } else if (
            e.key === "ArrowUp" ||
            e.key === "ArrowDown" ||
            e.key === "ArrowLeft" ||
            e.key === "ArrowRight"
          ) {
            e.preventDefault();
            onKeyNavigate(node.uuid, e.key);
          }
        }}
        onDragStart={(e: React.DragEvent) => {
          e.dataTransfer.setData(DRAG_TYPE, node.uuid);
          e.dataTransfer.effectAllowed = "move";
        }}
        onDragOver={(e: React.DragEvent) => {
          if (e.dataTransfer.types.includes(DRAG_TYPE)) {
            e.preventDefault();
            e.stopPropagation();
            onDragTarget(node.uuid);
          }
        }}
        onDragLeave={() => onDragTarget(null)}
        onDrop={(e: React.DragEvent) => {
          e.preventDefault();
          e.stopPropagation();
          const dragged = e.dataTransfer.getData(DRAG_TYPE);
          onDragTarget(null);
          if (dragged && dragged !== node.uuid) {
            onDropOn(dragged, node.uuid);
          }
        }}
        className={cn(
          "nt-model3d-outliner-row",
          dimmed && "nt-model3d-outliner-row--dimmed",
          dropTarget && "nt-model3d-outliner-row--drop-target",
          !node.visible && "nt-model3d-outliner-row--hidden"
        )}
      >
        <Box
          component="span"
          aria-hidden
          onClick={(e: React.MouseEvent) => {
            if (hasChildren) {
              e.stopPropagation();
              onToggleExpanded(node.uuid);
            }
          }}
          className={cn(
            "nt-model3d-outliner-toggle",
            !hasChildren && "nt-model3d-outliner-toggle--empty"
          )}
        >
          <ChevronRightIcon
            className={cn(
              "nt-model3d-outliner-icon nt-model3d-outliner-chevron",
              expanded && "nt-model3d-outliner-chevron--expanded"
            )}
          />
        </Box>
        <TypeIcon type={node.type} hasChildren={hasChildren} />
        <FlexRow className="nt-model3d-outliner-name-wrap">
          <InlineEditableText
            value={node.name}
            editing={editing}
            onEditingChange={(next) => onEditingChange(next ? node.uuid : null)}
            onCommit={(name) => onRename(node.uuid, name)}
            ariaLabel={t("i18n-cont-model-editor-11.outliner.renameObject", {
              name: node.name
            })}
            selectOnFocus
            stopPropagation
            title={t("i18n-cont-model-editor-11.outliner.objectLabel", {
              name: node.name,
              type: node.type
            })}
            displayClassName={cn(
              "nt-model3d-outliner-name",
              selected && "nt-model3d-outliner-name--selected"
            )}
          />
        </FlexRow>
        <ToolbarIconButton
          className="nt-model3d-outliner-eye outliner-eye"
          icon={node.visible ? <VisibilityIcon /> : <VisibilityOffIcon />}
          // One tab stop per tree, not one per row: H toggles the selection.
          tabIndex={-1}
          tooltip={t(
            node.visible
              ? "i18n-cont-model-editor-11.outliner.hideObject"
              : "i18n-cont-model-editor-11.outliner.showObject"
          )}
          onClick={(e: React.MouseEvent) => {
            e.stopPropagation();
            onToggleVisible(node.uuid);
          }}
          nodrag={false}
        />
      </TreeRow>
    );
  }
);
OutlinerRow.displayName = "OutlinerRow";

interface SceneOutlinerProps {
  nodes: SceneTreeNode[];
  selectedUuid: string | null;
  onSelect: (uuid: string | null) => void;
  onToggleVisible: (uuid: string) => void;
  onRename?: (uuid: string, name: string) => void;
  /** Move `uuid` under `parentUuid`, or to the scene root when null. */
  onReparent?: (uuid: string, parentUuid: string | null) => void;
  onAction?: (action: OutlinerAction, uuid: string) => void;
}

const findNode = (
  nodes: SceneTreeNode[],
  uuid: string
): SceneTreeNode | null => {
  for (const node of nodes) {
    if (node.uuid === uuid) {
      return node;
    }
    const inner = findNode(node.children, uuid);
    if (inner) {
      return inner;
    }
  }
  return null;
};

const SceneOutliner = ({
  nodes,
  selectedUuid,
  onSelect,
  onToggleVisible,
  onRename,
  onReparent,
  onAction
}: SceneOutlinerProps) => {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [editingUuid, setEditingUuid] = useState<string | null>(null);
  const [dragTarget, setDragTarget] = useState<string | null>(null);
  const [rootDropActive, setRootDropActive] = useState(false);
  const [menu, setMenu] = useState<{
    uuid: string;
    x: number;
    y: number;
  } | null>(null);

  const rows = useMemo(
    () => flattenRows(nodes, collapsed, query),
    [nodes, collapsed, query]
  );

  const toggleExpanded = useCallback((uuid: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(uuid)) {
        next.delete(uuid);
      } else {
        next.add(uuid);
      }
      return next;
    });
  }, []);

  const handleRename = useCallback(
    (uuid: string, name: string) => onRename?.(uuid, name),
    [onRename]
  );

  const handleDropOn = useCallback(
    (dragged: string, target: string | null) => onReparent?.(dragged, target),
    [onReparent]
  );

  const handleContextMenu = useCallback(
    (uuid: string, x: number, y: number) => {
      setMenu({ uuid, x, y });
    },
    []
  );

  const focusRow = useCallback((uuid: string) => {
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(
        `.scene-outliner [data-uuid="${uuid}"]`
      );
      el?.focus();
    });
  }, []);

  // Tab reaches the tree on the selected row, or on the first row when the
  // selection is empty, collapsed away or filtered out.
  const focusUuid = rows.some((r) => r.node.uuid === selectedUuid)
    ? selectedUuid
    : rows[0]?.node.uuid;

  const handleKeyNavigate = useCallback(
    (uuid: string, key: string) => {
      const index = rows.findIndex((r) => r.node.uuid === uuid);
      if (index < 0) {
        return;
      }
      const row = rows[index];
      let next: string | null = null;
      if (key === "ArrowUp" && index > 0) {
        next = rows[index - 1].node.uuid;
      } else if (key === "ArrowDown" && index < rows.length - 1) {
        next = rows[index + 1].node.uuid;
      } else if (key === "ArrowRight" && row.node.children.length > 0) {
        if (collapsed.has(uuid)) {
          toggleExpanded(uuid);
        } else {
          next = row.node.children[0].uuid;
        }
      } else if (key === "ArrowLeft") {
        if (row.node.children.length > 0 && !collapsed.has(uuid)) {
          toggleExpanded(uuid);
        } else {
          const parent = rows
            .slice(0, index)
            .reverse()
            .find((r) => r.node.depth < row.node.depth);
          next = parent?.node.uuid ?? null;
        }
      }
      if (next) {
        onSelect(next);
        focusRow(next);
      }
    },
    [rows, collapsed, toggleExpanded, onSelect, focusRow]
  );

  const menuNode = menu ? findNode(nodes, menu.uuid) : null;
  const runAction = (action: OutlinerAction) => {
    if (!menu) {
      return;
    }
    const uuid = menu.uuid;
    setMenu(null);
    if (action === "rename") {
      setEditingUuid(uuid);
    } else {
      onAction?.(action, uuid);
    }
  };

  const hasNodes = nodes.length > 0;

  return (
    <FlexColumn
      className="nt-model3d-outliner scene-outliner"
      fullHeight
    >
      {hasNodes && (
        <Box className="nt-model3d-outliner-search">
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder={t(
              "i18n-cont-model-editor-11.outliner.filterPlaceholder"
            )}
            ariaLabel={t("i18n-cont-model-editor-11.outliner.filterLabel")}
            size="small"
            fullWidth
          />
        </Box>
      )}
      <ScrollArea>
        <Box
          role="tree"
          aria-label={t("i18n-cont-model-editor-11.outliner.treeLabel")}
          onDragOver={(e: React.DragEvent) => {
            if (e.dataTransfer.types.includes(DRAG_TYPE)) {
              e.preventDefault();
              setRootDropActive(true);
            }
          }}
          onDragLeave={() => setRootDropActive(false)}
          onDrop={(e: React.DragEvent) => {
            e.preventDefault();
            setRootDropActive(false);
            const dragged = e.dataTransfer.getData(DRAG_TYPE);
            if (dragged) {
              handleDropOn(dragged, null);
            }
          }}
          onClick={(e: React.MouseEvent) => {
            if (e.target === e.currentTarget) {
              onSelect(null);
            }
          }}
          className={cn(
            "nt-model3d-outliner-tree",
            rootDropActive && !dragTarget && "nt-model3d-outliner-tree--drop-active"
          )}
        >
          {!hasNodes ? (
            <EmptyState
              size="small"
              title={t("i18n-cont-model-editor-11.outliner.emptyTitle")}
              description={t(
                "i18n-cont-model-editor-11.outliner.emptyDescription"
              )}
            />
          ) : rows.length === 0 ? (
            <EmptyState
              variant="no-results"
              size="small"
              title={t("i18n-cont-model-editor-11.outliner.noMatches", {
                query
              })}
            />
          ) : (
            rows.map((row) => (
              <OutlinerRow
                key={row.node.uuid}
                row={row}
                selected={row.node.uuid === selectedUuid}
                focusable={row.node.uuid === focusUuid}
                expanded={!collapsed.has(row.node.uuid) || query.trim() !== ""}
                editing={editingUuid === row.node.uuid}
                dropTarget={dragTarget === row.node.uuid}
                onSelect={onSelect}
                onToggleVisible={onToggleVisible}
                onToggleExpanded={toggleExpanded}
                onEditingChange={setEditingUuid}
                onRename={handleRename}
                onContextMenu={handleContextMenu}
                onDragTarget={setDragTarget}
                onDropOn={handleDropOn}
                onKeyNavigate={handleKeyNavigate}
              />
            ))
          )}
        </Box>
      </ScrollArea>
      <ContextMenu
        open={menu !== null}
        position={menu}
        onClose={() => setMenu(null)}
        minWidth={200}
      >
        <MenuItemPrimitive
          label={t("i18n-cont-model-editor-11.outliner.actions.rename")}
          icon={<DriveFileRenameOutlineIcon fontSize="small" />}
          shortcut="F2"
          onClick={() => runAction("rename")}
        />
        <MenuItemPrimitive
          label={t("i18n-cont-model-editor-11.outliner.actions.duplicate")}
          icon={<ContentCopyIcon fontSize="small" />}
          shortcut={shortcutKeys("duplicate").join("+")}
          onClick={() => runAction("duplicate")}
        />
        <MenuItemPrimitive
          label={t("i18n-cont-model-editor-11.outliner.actions.focus")}
          icon={<CenterFocusStrongIcon fontSize="small" />}
          shortcut={shortcutKeys("focusSelection").join("+")}
          onClick={() => runAction("focus")}
        />
        <MenuItemPrimitive
          label={t(
            menuNode?.visible === false
              ? "i18n-cont-model-editor-11.outliner.actions.show"
              : "i18n-cont-model-editor-11.outliner.actions.hide"
          )}
          icon={
            menuNode?.visible === false ? (
              <VisibilityIcon fontSize="small" />
            ) : (
              <VisibilityOffIcon fontSize="small" />
            )
          }
          shortcut={shortcutKeys("hide").join("+")}
          onClick={() => runAction("toggleVisible")}
        />
        {menuNode && menuNode.depth > 0 && (
          <MenuItemPrimitive
            label={t("i18n-cont-model-editor-11.outliner.actions.moveToRoot")}
            icon={<VerticalAlignTopIcon fontSize="small" />}
            onClick={() => runAction("unparent")}
          />
        )}
        <MenuItemPrimitive
          label={t("i18n-cont-model-editor-11.outliner.actions.delete")}
          color="error"
          dividerBefore
          icon={<DeleteOutlineIcon fontSize="small" />}
          shortcut="Del"
          onClick={() => runAction("delete")}
        />
      </ContextMenu>
    </FlexColumn>
  );
};

export default memo(SceneOutliner);
