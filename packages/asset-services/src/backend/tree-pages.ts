/**
 * Cursor pagination over project-directory and recursive asset listings.
 *
 * Uses the exact same base64url `[created_at, id]` cursor encoding and
 * newest-first ordering as `packages/websocket/src/lib/asset-tree-pages.ts`.
 */
import { isString } from "@nodetool-ai/protocol";
import { AssetValidationError } from "./types.js";

export interface PagedTreeItem {
  readonly id: string;
  readonly created_at: string;
  readonly content_type: string;
}

export interface TreePage<T> {
  readonly items: T[];
  readonly next: string | null;
}

interface CursorKey {
  readonly created_at: string;
  readonly id: string;
}

function encodeCursor(item: PagedTreeItem): string {
  return Buffer.from(
    JSON.stringify([item.created_at, item.id]),
    "utf8"
  ).toString("base64url");
}

function decodeCursor(cursor: string): CursorKey {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw new AssetValidationError("Invalid cursor");
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 2 ||
    !isString(parsed[0]) ||
    !isString(parsed[1])
  ) {
    throw new AssetValidationError("Invalid cursor");
  }
  return { created_at: parsed[0], id: parsed[1] };
}

/** Newest first, ties broken by id descending, matching `Asset.paginate`. */
function compareNewestFirst(a: CursorKey, b: CursorKey): number {
  if (a.created_at !== b.created_at) {
    return a.created_at < b.created_at ? 1 : -1;
  }
  if (a.id === b.id) {
    return 0;
  }
  return a.id < b.id ? 1 : -1;
}

/**
 * Page a directory or recursive listing by `[created_at, id]` key cursor.
 * The first page (`cursor === undefined`) includes all folder items followed by
 * the newest `pageSize` non-folder items; later pages carry only older files.
 */
export function pageAssetTree<T extends PagedTreeItem>(
  items: readonly T[],
  pageSize: number,
  cursor?: string
): TreePage<T> {
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new AssetValidationError("pageSize must be a positive integer");
  }
  const folders: T[] = [];
  const files: T[] = [];
  for (const item of items) {
    if (item.content_type === "folder") {
      folders.push(item);
    } else {
      files.push(item);
    }
  }
  files.sort(compareNewestFirst);

  let start = 0;
  if (cursor !== undefined) {
    const key = decodeCursor(cursor);
    start = files.findIndex((file) => compareNewestFirst(file, key) > 0);
    if (start === -1) {
      start = files.length;
    }
  }
  const page = files.slice(start, start + pageSize);
  const last = page[page.length - 1];
  const next =
    last !== undefined && start + pageSize < files.length
      ? encodeCursor(last)
      : null;
  return {
    items: cursor === undefined ? [...folders, ...page] : page,
    next
  };
}
