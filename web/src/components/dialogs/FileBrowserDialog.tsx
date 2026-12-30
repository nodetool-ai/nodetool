import React, {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useRef,
  memo
} from "react";
import { useTranslation } from "react-i18next";
import {
  FolderOutlinedIcon as FolderIcon,
  InsertDriveFileIcon as FileIcon,
  ArrowUpwardIcon,
  CreateNewFolderIcon,
  EditOutlinedIcon as EditIcon,
  ChevronRightIcon,
  ExpandMoreIcon
} from "@nodetool-ai/ui/icons";
import { useVirtualizer } from "@tanstack/react-virtual";
import { trpcClient } from "../../trpc/client";
import type { FileInfo } from "../../stores/ApiTypes";

import { Breadcrumbs, CopyButton, Dialog, EmptyState, EditorButton, FlexColumn, FlexRow, ListItemRow, LoadingSpinner, RefreshButton, Text, Caption, SearchInput, TextInput, ToolbarIconButton, SPACING } from "../ui_primitives";
import "./FileBrowserDialog.css";

const FILE_LIST_OVERSCAN = 8;

export type SelectionMode = "file" | "directory";

interface FileBrowserDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: (path: string) => void;
  title?: string;
  initialPath?: string;
  selectionMode?: SelectionMode;
}

interface ExtendedTreeItem {
  id: string;
  label: string;
  children?: ExtendedTreeItem[];
  path: string;
}

interface FolderTreeProps {
  items: ExtendedTreeItem[];
  expandedSet: ReadonlySet<string>;
  selectedId: string;
  onSelect: (itemId: string) => void;
  onToggleExpand: (itemId: string, isExpanded: boolean) => void;
}

function FolderTreeNodes({
  items,
  expandedSet,
  selectedId,
  onSelect,
  onToggleExpand,
  treeRef,
  isRoot = false
}: FolderTreeProps & {
  treeRef: React.RefObject<HTMLUListElement | null>;
  isRoot?: boolean;
}) {
  const handleRowKeyDown = useCallback(
    (
      event: React.KeyboardEvent<HTMLDivElement>,
      item: ExtendedTreeItem,
      hasChildren: boolean,
      isExpanded: boolean
    ) => {
      const treeEl = treeRef.current;
      if (!treeEl) return;

      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onSelect(item.id);
        return;
      }

      if (event.key === "ArrowRight") {
        event.preventDefault();
        if (hasChildren && !isExpanded) {
          onToggleExpand(item.id, true);
        } else if (hasChildren && isExpanded) {
          const li = event.currentTarget.closest("li");
          const firstChild = li?.querySelector<HTMLElement>(
            'ul > li > .nt-file-browser-tree-row'
          );
          firstChild?.focus();
        }
        return;
      }

      if (event.key === "ArrowLeft") {
        event.preventDefault();
        if (hasChildren && isExpanded) {
          onToggleExpand(item.id, false);
        } else {
          const parentLi = event.currentTarget.closest("li")?.parentElement?.closest("li");
          const parentRow = parentLi?.querySelector<HTMLElement>(
            ":scope > .nt-file-browser-tree-row"
          );
          parentRow?.focus();
        }
        return;
      }

      if (
        event.key === "ArrowDown" ||
        event.key === "ArrowUp" ||
        event.key === "Home" ||
        event.key === "End"
      ) {
        event.preventDefault();
        const rows = Array.from(
          treeEl.querySelectorAll<HTMLElement>(".nt-file-browser-tree-row")
        );
        if (rows.length === 0) return;
        const idx = rows.indexOf(event.currentTarget);
        if (event.key === "Home") {
          rows[0]?.focus();
        } else if (event.key === "End") {
          rows[rows.length - 1]?.focus();
        } else if (event.key === "ArrowDown") {
          rows[Math.min(rows.length - 1, idx + 1)]?.focus();
        } else if (event.key === "ArrowUp") {
          rows[Math.max(0, idx - 1)]?.focus();
        }
      }
    },
    [onSelect, onToggleExpand, treeRef]
  );

  return (
    <ul
      role={isRoot ? "tree" : "group"}
      ref={isRoot ? treeRef : undefined}
      className={isRoot ? "nt-file-browser-tree" : undefined}
    >
      {items.map((item, index) => {
        const hasChildren = Boolean(item.children && item.children.length > 0);
        const isExpanded = hasChildren && expandedSet.has(item.id);
        const isSelected = selectedId === item.id;
        return (
          <li
            key={item.id}
            role="treeitem"
            aria-expanded={hasChildren ? isExpanded : undefined}
            aria-selected={isSelected}
          >
            <div
              className="nt-file-browser-tree-row"
              data-selected={isSelected ? "true" : undefined}
              tabIndex={isSelected || (isRoot && index === 0) ? 0 : -1}
              onClick={() => onSelect(item.id)}
              onKeyDown={(e) => handleRowKeyDown(e, item, hasChildren, isExpanded)}
            >
              {hasChildren ? (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={isExpanded ? "Collapse" : "Expand"}
                  className="nt-file-browser-tree-toggle"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleExpand(item.id, !isExpanded);
                  }}
                >
                  {isExpanded ? <ExpandMoreIcon /> : <ChevronRightIcon />}
                </button>
              ) : (
                <span className="nt-file-browser-tree-spacer" aria-hidden="true" />
              )}
              <span className="nt-file-browser-tree-label">{item.label}</span>
            </div>
            {hasChildren && isExpanded && item.children && (
              <FolderTreeNodes
                items={item.children}
                expandedSet={expandedSet}
                selectedId={selectedId}
                onSelect={onSelect}
                onToggleExpand={onToggleExpand}
                treeRef={treeRef}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

const fetchFileList = async (path: string): Promise<FileInfo[]> => {
  return trpcClient.files.list.query({ path });
};

const createFolder = async (path: string, name: string): Promise<string> => {
  const entry = await trpcClient.files.createFolder.mutate({ path, name });
  return entry.path;
};

const formatBytes = (bytes: number, bytesLabel: string, decimals = 2) => {
  if (!+bytes) {
    return `0 ${bytesLabel}`;
  }
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = [
    bytesLabel,
    "KiB",
    "MiB",
    "GiB",
    "TiB"
  ];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
};

function FileBrowserDialog({
  open,
  onClose,
  onConfirm,
  title,
  initialPath = "~",
  selectionMode = "file"
}: FileBrowserDialogProps) {
  const { t } = useTranslation();
  const dialogTitle =
    title ??
    t(
      selectionMode === "directory"
        ? "batch2_12.fileBrowser.selectFolderTitle"
        : "batch2_12.fileBrowser.selectFileTitle"
    );

  const [currentPath, setCurrentPath] = useState(initialPath);
  const [isEditingPath, setIsEditingPath] = useState(false);
  const [pathInputValue, setPathInputValue] = useState(initialPath);
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState("");
  const [newFolderName, setNewFolderName] = useState<string | null>(null);
  const [newFolderError, setNewFolderError] = useState("");

  // Tree State
  const [treeItems, setTreeItems] = useState<ExtendedTreeItem[]>([]);
  const [expandedItems, setExpandedItems] = useState<string[]>([]);

  const treeScrollRef = useRef<HTMLDivElement>(null);
  const treeListRef = useRef<HTMLUListElement>(null);
  const expandedSet = useMemo(() => new Set(expandedItems), [expandedItems]);
  const localizedTreeItems = useMemo(() => {
    const localize = (items: ExtendedTreeItem[]): ExtendedTreeItem[] =>
      items.map((item) => {
        const localizedItem: ExtendedTreeItem = {
          ...item,
          label: item.id.endsWith("_loading")
            ? t("batch2_12.fileBrowser.loading")
            : item.label
        };
        if (item.children) {
          localizedItem.children = localize(item.children);
        }
        return localizedItem;
      });
    return localize(treeItems);
  }, [treeItems, t]);

  // Folders first, then files.
  const sortedFiles = useMemo(() => {
    return [...files].sort((a, b) => {
      if (a.is_dir === b.is_dir) {
        return a.name.localeCompare(b.name);
      }
      return a.is_dir ? -1 : 1;
    });
  }, [files]);

  const filteredFiles = useMemo(() => {
    if (!searchQuery) {
      return sortedFiles;
    }
    const searchQueryLower = searchQuery.toLowerCase();
    return sortedFiles.filter((f) =>
      f.name.toLowerCase().includes(searchQueryLower)
    );
  }, [sortedFiles, searchQuery]);

  const breadcrumbs = useMemo(() => {
    const separator = currentPath.includes("\\") ? "\\" : "/";
    const pathSplitRegex = /[/\\]/;
    const parts = currentPath.split(pathSplitRegex).filter(Boolean);
    const items = [];
    let pathAcc = "";

    // Special handling for root based on OS style
    if (currentPath.startsWith("/")) {
      // Unix absolute
      items.push({ label: t("batch2_12.fileBrowser.root"), path: "/" });
      pathAcc = "";
    } else if (currentPath.includes(":")) {
      // Windows absolute probably
      pathAcc = "";
    } else if (currentPath.startsWith("~")) {
      // Home relative
      items.push({ label: t("batch2_12.fileBrowser.home"), path: "~" });
      pathAcc = "~";
      parts.shift();
    }

    parts.forEach((part) => {
      if (pathAcc === "" && currentPath.startsWith("/")) {
        pathAcc = `/${part}`;
      } else if (pathAcc === "" && part.includes(":")) {
        // Windows drive root
        pathAcc = part + "\\";
      } else if (pathAcc.endsWith("/") || pathAcc.endsWith("\\")) {
        pathAcc = `${pathAcc}${part}`;
      } else {
        // Default separator
        pathAcc = `${pathAcc}${separator}${part}`;
      }
      items.push({ label: part, path: pathAcc });
    });
    return items;
  }, [currentPath, t]);

  // Sync input value when path changes externally
  useEffect(() => {
    setPathInputValue(currentPath);
  }, [currentPath]);

  // Auto-scroll to selected item in tree
  useEffect(() => {
    if (!treeScrollRef.current) {
      return;
    }

    // Allow some time for expansion/rendering
    const timeoutId = setTimeout(() => {
      const selected = treeScrollRef.current?.querySelector('[data-selected="true"]');
      if (selected) {
        selected.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    }, 100);

    return () => clearTimeout(timeoutId);
  }, [currentPath, expandedItems, treeItems]);

  // Initial Tree Load
  useEffect(() => {
    const loadRoots = async () => {
      try {
        const rootFiles = await fetchFileList("~");
        const roots = rootFiles
          .filter((f) => f.is_dir)
          .map((f) => ({
            id: f.path,
            label: f.name,
            path: f.path,
            children: [
              { id: `${f.path}_loading`, label: "", path: "" }
            ] as ExtendedTreeItem[]
          }));
        setTreeItems(roots);
      } catch (e) {
        console.error("Failed to load roots", e);
      }
    };
    if (open && treeItems.length === 0) {
      loadRoots();
    }
  }, [open, treeItems.length]);

  // Helper to update tree items recursively
  const updateTreeItemsBulk = useCallback(
    (updates: { id: string; children: ExtendedTreeItem[] }[]) => {
      if (updates.length === 0) {
        return;
      }
      setTreeItems((prevItems) => {
        let currentItems = prevItems;

        const updateRecursive = (
          items: ExtendedTreeItem[],
          targetId: string,
          newChildren: ExtendedTreeItem[]
        ): ExtendedTreeItem[] => {
          return items.map((item) => {
            if (item.id === targetId) {
              return { ...item, children: newChildren };
            }
            if (item.children) {
              const updatedChildren = updateRecursive(
                item.children,
                targetId,
                newChildren
              );
              if (updatedChildren !== item.children) {
                return { ...item, children: updatedChildren };
              }
            }
            return item;
          });
        };

        for (const update of updates) {
          currentItems = updateRecursive(
            currentItems,
            update.id,
            update.children
          );
        }
        return currentItems;
      });
    },
    []
  );

  const updateTreeItem = useCallback(
    (itemId: string, newChildren: ExtendedTreeItem[]) => {
      updateTreeItemsBulk([{ id: itemId, children: newChildren }]);
    },
    [updateTreeItemsBulk]
  );

  // Load ancestors of currentPath to ensure it is visible in tree
  useEffect(() => {
    if (!open || treeItems.length === 0) {
      return;
    }

    const loadMissingAncestors = async () => {
      // Find ancestors that are in the tree but have "Loading…" children
      // We skip the current path itself since we only need its parent loaded to show it
      // (or if we want to show children of current path in tree, we could include it)

      // Breadcrumbs contains the full path hierarchy
      // We iterate and check if each segment is loaded

      const findNode = (
        items: ExtendedTreeItem[],
        id: string
      ): ExtendedTreeItem | undefined => {
        for (const item of items) {
          if (item.id === id) {
            return item;
          }
          if (item.children) {
            const found = findNode(item.children, id);
            if (found) {
              return found;
            }
          }
        }
        return undefined;
      };

      // Parallel loading optimization:
      // identify all paths that need loading (either missing from tree or placeholder)
      // and fetch them in parallel.

      const pathsToFetch: string[] = [];

      for (const breadcrumb of breadcrumbs) {
        // Skip Root/Home placeholders if they aren't in tree (tree roots are their children)
        if (breadcrumb.path === "~" || breadcrumb.path === "/") {
          continue;
        }

        const node = findNode(treeItems, breadcrumb.path);
        // If node is found, check if it's a placeholder
        if (node) {
          const isPlaceholder =
            node.children &&
            node.children.length === 1 &&
            node.children[0].id.endsWith("_loading");
          if (isPlaceholder) {
            pathsToFetch.push(breadcrumb.path);
          }
        } else {
          // If node is not found, we assume it needs to be loaded as part of the chain
          // (it will become available once its parent is loaded)
          pathsToFetch.push(breadcrumb.path);
        }
      }

      if (pathsToFetch.length === 0) {
        return;
      }

      try {
        const results = await Promise.all(
          pathsToFetch.map(async (path) => {
            try {
              const fileList = await fetchFileList(path);
              const folders = fileList
                .filter((f) => f.is_dir)
                .map((f) => ({
                  id: f.path,
                  label: f.name,
                  path: f.path,
                  children: [
                    { id: `${f.path}_loading`, label: "", path: "" }
                  ] as ExtendedTreeItem[]
                }));
              return { id: path, children: folders.length > 0 ? folders : [] };
            } catch (e) {
              console.error(`Failed to load tree node ${path}`, e);
              // Return empty children on failure to stop loading spinner (if any)
              // But if the node doesn't exist, this update will just be ignored
              return { id: path, children: [] as ExtendedTreeItem[] };
            }
          })
        );

        // Filter out results where fetch failed completely (though we catch above)
        // and apply updates.
        // Important: updates should be applied in order?
        // updateTreeItemsBulk handles sequential application on state.
        // Since we are building the tree top-down, and pathsToFetch preserves breadcrumb order (depth),
        // the updates will be applied parent-first, which is correct.

        updateTreeItemsBulk(results);
      } catch (e) {
        console.error("Failed to load ancestors in parallel", e);
      }
    };

    loadMissingAncestors();
  }, [currentPath, breadcrumbs, open, treeItems, updateTreeItemsBulk]);

  // Sync expansion when navigating
  useEffect(() => {
    if (currentPath === "~" || currentPath === "/" || currentPath === "") {
      return;
    }

    // Expand all ancestor paths derived from breadcrumbs
    const ancestorPaths = breadcrumbs.map((b) => b.path);

    setExpandedItems((prev) => {
      const next = new Set(prev);
      ancestorPaths.forEach((p) => next.add(p));
      return Array.from(next);
    });
  }, [currentPath, breadcrumbs]);

  // Load files for right panel
  useEffect(() => {
    const loadFiles = async () => {
      setIsLoadingFiles(true);
      try {
        const fileList = await fetchFileList(currentPath);
        setFiles(fileList);
      } catch (err) {
        console.error("Failed to load files", err);
      } finally {
        setIsLoadingFiles(false);
      }
    };
    if (open) {
      loadFiles();
    }
  }, [currentPath, open]);

  const handlePathSubmit = async () => {
    const path = pathInputValue.trim();

    if (selectionMode === "file" && path) {
      try {
        // Try to list as directory first
        await fetchFileList(path);
        handleNavigate(path);
      } catch {
        // If listing fails, assume it's a file path
        // Try to navigate to parent and select the file
        const parts = path.split(/[/\\]/);
        if (parts.length > 1) {
          const separator = path.includes("\\") ? "\\" : "/";
          parts.pop();
          let parent = parts.join(separator);

          // Handle root/drive cases
          if (path.startsWith("/") && parent === "") {
            parent = "/";
          }
          if (parent.endsWith(":")) {
            parent += separator;
          }

          setCurrentPath(parent);
          setSelectedPath(path);
          setSearchQuery("");
        } else {
          handleNavigate(path);
        }
      }
    } else {
      handleNavigate(path);
    }
    setIsEditingPath(false);
  };

  const handleNavigate = useCallback(
    (path: string) => {
      setCurrentPath(path);
      setSearchQuery("");
      if (selectionMode === "directory") {
        setSelectedPath(path);
      } else {
        setSelectedPath("");
      }
    },
    [selectionMode]
  );

  const handleStartEditPath = useCallback(() => {
    setIsEditingPath(true);
  }, []);

  const handleUp = useCallback(() => {
    if (currentPath === "~" || currentPath === "/") {
      return;
    }
    // Naive parent path
    const separator = currentPath.includes("\\") ? "\\" : "/";
    const parts = currentPath.split(/[/\\]/);
    parts.pop();

    let parent = parts.join(separator);
    if (currentPath.startsWith("/") && parent === "") {
      parent = "/";
    }
    if (parent.endsWith(":")) {
      parent += "\\";
    } // Windows drive root often needs backslash

    handleNavigate(parent || "~");
  }, [currentPath, handleNavigate]);

  const handleRefresh = useCallback(() => {
    handleNavigate(currentPath);
  }, [currentPath, handleNavigate]);

  const handleStartNewFolder = useCallback(() => {
    setNewFolderError("");
    setNewFolderName("");
  }, []);

  const handleCancelNewFolder = useCallback(() => {
    setNewFolderName(null);
    setNewFolderError("");
  }, []);

  const handleNewFolderChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setNewFolderName(e.target.value);
      setNewFolderError("");
    },
    []
  );

  // Navigating into the new folder is what saves the round trip: in directory
  // mode that also selects it, so Create then Select picks the folder that did
  // not exist a moment ago.
  const handleCreateFolder = useCallback(async () => {
    const name = (newFolderName ?? "").trim();
    if (!name) {
      return;
    }
    try {
      const created = await createFolder(currentPath, name);
      setNewFolderName(null);
      setNewFolderError("");
      handleNavigate(created);
    } catch (err) {
      setNewFolderError(
        err instanceof Error
          ? err.message
          : t("batch2_12.fileBrowser.createFolderFailed")
      );
    }
  }, [newFolderName, currentPath, handleNavigate, t]);

  const handleNewFolderKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter") {
        handleCreateFolder();
      }
      if (e.key === "Escape") {
        handleCancelNewFolder();
      }
    },
    [handleCreateFolder, handleCancelNewFolder]
  );

  const handleFileClick = useCallback(
    (file: FileInfo) => {
      if (file.is_dir) {
        if (selectionMode === "directory") {
          setSelectedPath(file.path);
        }
      } else {
        if (selectionMode === "file") {
          setSelectedPath(file.path);
        }
      }
    },
    [selectionMode]
  );

  const handleFileDoubleClick = useCallback(
    (file: FileInfo) => {
      if (file.is_dir) {
        handleNavigate(file.path);
      } else {
        if (selectionMode === "file") {
          setSelectedPath(file.path);
          onConfirm(file.path);
        }
      }
    },
    [selectionMode, handleNavigate, onConfirm]
  );

  const handleConfirmClick = useCallback(() => {
    if (selectedPath) {
      onConfirm(selectedPath);
    }
  }, [selectedPath, onConfirm]);

  const handlePathInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setPathInputValue(e.target.value);
    },
    []
  );

  const handleSearchQueryChange = useCallback((value: string) => {
    setSearchQuery(value);
  }, []);

  const handleItemExpansionToggle = useCallback(
    async (itemId: string, isExpanded: boolean) => {
      if (isExpanded) {
        const findNode = (
          items: ExtendedTreeItem[]
        ): ExtendedTreeItem | undefined => {
          for (const item of items) {
            if (item.id === itemId) {
              return item;
            }
            if (item.children) {
              const found = findNode(item.children);
              if (found) {
                return found;
              }
            }
          }
          return undefined;
        };

        const node = findNode(treeItems);

        if (
          node &&
          node.children &&
          node.children.length === 1 &&
          node.children[0].id.endsWith("_loading")
        ) {
          try {
            const fileList = await fetchFileList(node.path);
            const folders = fileList
              .filter((f) => f.is_dir)
              .map((f) => ({
                id: f.path,
                label: f.name,
                path: f.path,
                children: [
                  { id: `${f.path}_loading`, label: "", path: "" }
                ] as ExtendedTreeItem[]
              }));

            if (folders.length === 0) {
              updateTreeItem(itemId, []);
            } else {
              updateTreeItem(itemId, folders);
            }
          } catch (e) {
            console.error("Failed to load tree children", e);
            updateTreeItem(itemId, []);
          }
        }
      }
      setExpandedItems((prev) =>
        isExpanded
          ? prev.includes(itemId)
            ? prev
            : [...prev, itemId]
          : prev.filter((id) => id !== itemId)
      );
    },
    [treeItems, updateTreeItem]
  );

  const handleTreeItemClick = useCallback(
    (itemId: string) => {
      if (itemId.endsWith("_loading")) {
        return;
      }
      handleNavigate(itemId);
    },
    [handleNavigate]
  );

  const handleBreadcrumbNavigate = useCallback(
    (item: { path?: string }, index: number) => {
      const path = item.path || breadcrumbs[index]?.path;
      if (path) {
        handleNavigate(path);
      }
    },
    [breadcrumbs, handleNavigate]
  );

  const fileListScrollRef = useRef<HTMLDivElement>(null);
  const fileVirtualizer = useVirtualizer({
    count: filteredFiles.length,
    getScrollElement: () => fileListScrollRef.current,
    estimateSize: () => 32,
    overscan: FILE_LIST_OVERSCAN,
    getItemKey: (index) => filteredFiles[index]?.path ?? index
  });

  return (
    <Dialog
      className="file-browser-dialog"
      open={open}
      onClose={onClose}
      title={dialogTitle}
      maxWidth="md"
      fullWidth
      actions={
        <>
          <FlexRow
            className="file-browser-footer nt-web-file-browser-dialog-9659bb-sx-1"
            align="center"
            gap={SPACING.xs}
           
          >
            <Text size="small" color="secondary" truncate>
              {selectedPath
                ? t("batch2_12.fileBrowser.selectedPath", { path: selectedPath })
                : t("batch2_12.fileBrowser.noSelection")}
            </Text>
            {selectedPath && (
              <CopyButton
                value={selectedPath}
                tooltip={t("batch2_12.fileBrowser.copyPath")}
                buttonSize="small"
              />
            )}
          </FlexRow>
          <EditorButton variant="text" color="inherit" onClick={onClose}>
            {t("batch2_12.common.cancel")}
          </EditorButton>
          <EditorButton
            variant="contained"
            onClick={handleConfirmClick}
            disabled={!selectedPath}
          >
            {t("batch2_12.fileBrowser.select")}
          </EditorButton>
        </>
      }
    >
      <FlexColumn
        className="nt-file-browser nt-web-file-browser-dialog-9659bb-sx-2"
        gap={SPACING.none}
      >
        <FlexRow
          align="center"
          gap={SPACING.md}
          className="nt-web-file-browser-dialog-9659bb-sx-3"
        >
          <ToolbarIconButton
            icon={<ArrowUpwardIcon fontSize="small" />}
            tooltip={t("batch2_12.fileBrowser.upOneLevel")}
            onClick={handleUp}
            disabled={currentPath === "~" || currentPath === "/"}
            size="small"
          />

          {isEditingPath ? (
            <TextInput
              label={t("batch2_12.fileBrowser.folderPath")}
              hideLabel
              size="small"
              fullWidth
              value={pathInputValue}
              onChange={handlePathInputChange}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  handlePathSubmit();
                }
                if (e.key === "Escape") {
                  setPathInputValue(currentPath);
                  setIsEditingPath(false);
                }
              }}
              onBlur={() => setIsEditingPath(false)}
              autoFocus
              className="nt-web-file-browser-dialog-9659bb-sx-4"
            />
          ) : (
            <FlexRow
              className="breadcrumbs-container nt-web-file-browser-dialog-9659bb-sx-5"
              align="center"
             
              onClick={handleStartEditPath}
            >
              <Breadcrumbs
                className="breadcrumbs"
                items={breadcrumbs}
                separator="slash"
                onNavigate={handleBreadcrumbNavigate}
              />
              {/* Clicking the bar edits the path; this is the keyboard way. */}
              <ToolbarIconButton
                tooltip={t("batch2_12.fileBrowser.typePath")}
                onClick={(event) => {
                  event.stopPropagation();
                  handleStartEditPath();
                }}
                icon={<EditIcon fontSize="small" />}
                size="small"
                className="nt-web-file-browser-dialog-9659bb-sx-6"
              />
            </FlexRow>
          )}

          <div className="search-wrap">
            <SearchInput
              value={searchQuery}
              onChange={handleSearchQueryChange}
              placeholder={t("batch2_12.fileBrowser.searchPlaceholder")}
              fullWidth
            />
          </div>

          <ToolbarIconButton
            icon={<CreateNewFolderIcon fontSize="small" />}
            tooltip={t("batch2_12.fileBrowser.newFolderHere")}
            onClick={handleStartNewFolder}
            size="small"
          />

          <RefreshButton
            onClick={handleRefresh}
            buttonSize="small"
            tooltip={t("batch2_12.fileBrowser.refresh")}
          />
        </FlexRow>

        {newFolderName !== null && (
          <FlexColumn
            className="new-folder-row nt-web-file-browser-dialog-9659bb-sx-7"
            gap={SPACING.micro}
          >
            <FlexRow align="flex-start" gap={SPACING.xs}>
              <TextInput
                label={t("batch2_12.fileBrowser.newFolderName")}
                hideLabel
                size="small"
                autoFocus
                value={newFolderName}
                placeholder={t("batch2_12.fileBrowser.newFolderName")}
                onChange={handleNewFolderChange}
                onKeyDown={handleNewFolderKeyDown}
                helperText={t("batch2_12.fileBrowser.createFolderIn", { path: currentPath })}
                errorMessage={newFolderError || undefined}
                className="nt-web-file-browser-dialog-9659bb-sx-4"
              />
              <EditorButton
                onClick={handleCreateFolder}
                variant="contained"
                density="compact"
                disabled={!newFolderName.trim()}
              >
                {t("batch2_12.fileBrowser.create")}
              </EditorButton>
              <EditorButton
                onClick={handleCancelNewFolder}
                variant="text"
                density="compact"
              >
                {t("batch2_12.common.cancel")}
              </EditorButton>
            </FlexRow>
          </FlexColumn>
        )}

        <FlexRow
          className="file-browser-content nt-web-file-browser-dialog-9659bb-sx-8"
         
        >
          <FlexColumn
            className="left-panel nt-web-file-browser-dialog-9659bb-sx-9"
          >
            <div className="folder-tree" ref={treeScrollRef}>
              <FolderTreeNodes
                items={localizedTreeItems}
                expandedSet={expandedSet}
                selectedId={currentPath}
                onSelect={handleTreeItemClick}
                onToggleExpand={(id, next) => void handleItemExpansionToggle(id, next)}
                treeRef={treeListRef}
                isRoot
              />
            </div>
          </FlexColumn>

          <FlexColumn className="right-panel nt-web-file-browser-dialog-9659bb-sx-10">
            {isLoadingFiles ? (
              <FlexColumn fullWidth fullHeight align="center" justify="center">
                <LoadingSpinner size="medium" />
              </FlexColumn>
            ) : (
              <div
                ref={fileListScrollRef}
                className="file-list"
                style={{
                  width: "100%",
                  height: "100%",
                  overflow: "auto",
                  outline: "none"
                }}
              >
                <div
                  style={{
                    height: fileVirtualizer.getTotalSize(),
                    width: "100%",
                    position: "relative"
                  }}
                >
                  {fileVirtualizer.getVirtualItems().map((vi) => {
                    const file = filteredFiles[vi.index];
                    if (!file) {
                      return null;
                    }
                    const isSelected = selectedPath === file.path;
                    return (
                      <ListItemRow
                        key={vi.key}
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          width: "100%",
                          height: vi.size,
                          transform: `translateY(${vi.start}px)`
                        }}
                        selected={isSelected}
                        onClick={() => handleFileClick(file)}
                        onDoubleClick={() => handleFileDoubleClick(file)}
                        // Space selects (the row's own button); Enter also
                        // opens, like a double-click.
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            handleFileDoubleClick(file);
                          }
                        }}
                        icon={
                          file.is_dir ? (
                            <FolderIcon color="primary" fontSize="small" />
                          ) : (
                            <FileIcon color="action" fontSize="small" />
                          )
                        }
                        className="nt-web-file-browser-dialog-9659bb-sx-11"
                      >
                        <FlexRow
                          fullWidth
                          align="center"
                          justify="space-between"
                          className="nt-web-file-browser-dialog-9659bb-sx-12"
                        >
                          <Text
                            size="small"
                            truncate
                            className="nt-web-file-browser-dialog-9659bb-sx-13"
                          >
                            {file.name}
                          </Text>
                          {file.size !== undefined && !file.is_dir && (
                            <Caption color="secondary" className="nt-web-file-browser-dialog-9659bb-sx-14">
                {formatBytes(
                  file.size,
                  t("batch2_12.fileBrowser.byteUnits.bytes")
                )}
                            </Caption>
                          )}
                        </FlexRow>
                      </ListItemRow>
                    );
                  })}
                  {filteredFiles.length === 0 && (
                    <EmptyState
                      variant={searchQuery ? "no-results" : "empty"}
                      title={t(
                        searchQuery
                          ? "batch2_12.fileBrowser.noSearchResults"
                          : "batch2_12.fileBrowser.folderEmpty"
                      )}
                      description={t(
                        searchQuery
                          ? "batch2_12.fileBrowser.noSearchResultsDescription"
                          : "batch2_12.fileBrowser.folderEmptyDescription"
                      )}
                      size="small"
                    />
                  )}
                </div>
              </div>
            )}
          </FlexColumn>
        </FlexRow>
      </FlexColumn>
    </Dialog>
  );
}

export default memo(FileBrowserDialog);
