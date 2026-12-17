import { describe, expect, it } from "vitest";
import {
  InvalidTreeCursorError,
  pageAssetTree,
  type PagedTreeItem
} from "../src/lib/asset-tree-pages.js";

const file = (id: string, created_at: string): PagedTreeItem => ({
  id,
  created_at,
  content_type: "image/png"
});
const folder = (id: string): PagedTreeItem => ({
  id,
  created_at: "2020-01-01T00:00:00Z",
  content_type: "folder"
});

/** Every page from the first, following `next`. */
const allPages = (items: PagedTreeItem[], size: number): string[][] => {
  const pages: string[][] = [];
  let cursor: string | undefined;
  do {
    const page = pageAssetTree(items, size, cursor);
    pages.push(page.items.map((item) => item.id));
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
  return pages;
};

describe("pageAssetTree", () => {
  it("puts every folder on the first page and orders files newest first", () => {
    const items = [
      file("a", "2026-01-01"),
      folder("f"),
      file("c", "2026-01-03"),
      file("b", "2026-01-02")
    ];
    expect(allPages(items, 2)).toEqual([["f", "c", "b"], ["a"]]);
  });

  it("breaks created_at ties by id descending", () => {
    const items = [
      file("a", "2026-01-01"),
      file("c", "2026-01-01"),
      file("b", "2026-01-01")
    ];
    expect(allPages(items, 1)).toEqual([["c"], ["b"], ["a"]]);
  });

  it("ends without a cursor when the last page is exactly full", () => {
    const items = [file("a", "2026-01-01"), file("b", "2026-01-02")];
    const page = pageAssetTree(items, 2);
    expect(page.items.map((item) => item.id)).toEqual(["b", "a"]);
    expect(page.next).toBeNull();
  });

  it("continues after the cursor when its file was deleted between pages", () => {
    const items = [
      file("a", "2026-01-01"),
      file("b", "2026-01-02"),
      file("c", "2026-01-03")
    ];
    const first = pageAssetTree(items, 2);
    expect(first.items.map((item) => item.id)).toEqual(["c", "b"]);
    const withoutB = items.filter((item) => item.id !== "b");
    const second = pageAssetTree(withoutB, 2, first.next!);
    expect(second.items.map((item) => item.id)).toEqual(["a"]);
  });

  it("does not repeat files added before the cursor between pages", () => {
    const items = [file("a", "2026-01-01"), file("b", "2026-01-02")];
    const first = pageAssetTree(items, 1);
    const grown = [...items, file("z", "2026-02-01")];
    const second = pageAssetTree(grown, 1, first.next!);
    expect(second.items.map((item) => item.id)).toEqual(["a"]);
  });

  it("handles thousands of files in linear page walks", () => {
    const items = Array.from({ length: 5000 }, (_, i) =>
      file(`id${String(i).padStart(5, "0")}`, `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}Z`)
    );
    const pages = allPages(items, 200);
    expect(pages).toHaveLength(25);
    expect(new Set(pages.flat()).size).toBe(5000);
  });

  it.each(["", "not base64 json", Buffer.from("[1,2]").toString("base64url")])(
    "rejects a foreign cursor %j",
    (cursor) => {
      expect(() => pageAssetTree([file("a", "2026")], 1, cursor)).toThrow(
        InvalidTreeCursorError
      );
    }
  );
});
