/**
 * Cursor pages over a recursive asset listing, so the asset panel can show
 * the newest files while the rest of a large tree is still on its way.
 *
 * The walk itself still reads every row. Paging bounds the expensive part,
 * building each asset's response with its signed URLs, to one page per call.
 */

/** The fields a page is ordered by. */
export interface PagedTreeItem {
  id: string;
  created_at: string;
  content_type: string;
}

export interface TreePage<T> {
  items: T[];
  next: string | null;
}

interface CursorKey {
  created_at: string;
  id: string;
}

/** Thrown for a cursor this module did not produce. */
export class InvalidTreeCursorError extends Error {
  constructor() {
    super("Invalid cursor");
    this.name = "InvalidTreeCursorError";
  }
}

const encodeCursor = (item: PagedTreeItem): string =>
  Buffer.from(
    JSON.stringify([item.created_at, item.id]),
    "utf8"
  ).toString("base64url");

const decodeCursor = (cursor: string): CursorKey => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw new InvalidTreeCursorError();
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 2 ||
    typeof parsed[0] !== "string" ||
    typeof parsed[1] !== "string"
  ) {
    throw new InvalidTreeCursorError();
  }
  return { created_at: parsed[0], id: parsed[1] };
};

/** Newest first, ties broken by id descending, as `Asset.paginate` orders. */
const compareNewestFirst = (a: CursorKey, b: CursorKey): number => {
  if (a.created_at !== b.created_at) {
    return a.created_at < b.created_at ? 1 : -1;
  }
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
};

/**
 * One page of a recursive listing. The first page (no cursor) carries every
 * folder, so a client can build its folder tree from it, followed by the
 * newest `pageSize` files. Later pages carry only files older than the
 * cursor. The cursor is a key, not an offset, so files added or removed
 * between pages neither repeat nor skip the files after it.
 */
export function pageAssetTree<T extends PagedTreeItem>(
  items: readonly T[],
  pageSize: number,
  cursor?: string
): TreePage<T> {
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
    if (start === -1) start = files.length;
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
