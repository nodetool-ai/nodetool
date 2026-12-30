/**
 * View-only zoom and paper theme for the document editor
 * (document editor PRD R30). Adjusts reading scale and white/gray paper
 * contrast without modifying the stored Markdown file.
 */
import React, { useCallback, useEffect, useState } from "react";
import type { TFunction } from "i18next";
import AddOutlinedIcon from "@mui/icons-material/AddOutlined";
import RemoveIcon from "@mui/icons-material/Remove";

import { MenuItemPrimitive } from "../../components/ui_primitives";

export type DocumentPaperTheme = "theme" | "white" | "gray";

export const DOCUMENT_ZOOM_MIN = 0.75;
export const DOCUMENT_ZOOM_MAX = 2.0;
export const DOCUMENT_ZOOM_STEP = 0.1;
export const DOCUMENT_DISPLAY_PREFS_STORAGE_KEY =
  "nodetool_document_display_prefs";

const DEFAULT_ZOOM = 1;
const DEFAULT_PAPER_THEME: DocumentPaperTheme = "theme";

export interface DocumentDisplayPreferences {
  zoom: number;
  setZoom: (zoom: number) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  resetZoom: () => void;
  paperTheme: DocumentPaperTheme;
  setPaperTheme: (paperTheme: DocumentPaperTheme) => void;
}

interface StoredDisplayPrefs {
  zoom: number;
  paperTheme: DocumentPaperTheme;
}

function clampZoom(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_ZOOM;
  }
  const clamped = Math.min(
    DOCUMENT_ZOOM_MAX,
    Math.max(DOCUMENT_ZOOM_MIN, value)
  );
  return Math.round(clamped * 100) / 100;
}

function isPaperTheme(value: unknown): value is DocumentPaperTheme {
  return value === "theme" || value === "white" || value === "gray";
}

function readStoredPrefs(): StoredDisplayPrefs {
  if (typeof window === "undefined") {
    return { zoom: DEFAULT_ZOOM, paperTheme: DEFAULT_PAPER_THEME };
  }
  try {
    const raw = window.localStorage.getItem(DOCUMENT_DISPLAY_PREFS_STORAGE_KEY);
    if (!raw) {
      return { zoom: DEFAULT_ZOOM, paperTheme: DEFAULT_PAPER_THEME };
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return { zoom: DEFAULT_ZOOM, paperTheme: DEFAULT_PAPER_THEME };
    }
    const record = parsed as Record<string, unknown>;
    return {
      zoom:
        typeof record.zoom === "number" ? clampZoom(record.zoom) : DEFAULT_ZOOM,
      paperTheme: isPaperTheme(record.paperTheme)
        ? record.paperTheme
        : DEFAULT_PAPER_THEME
    };
  } catch {
    return { zoom: DEFAULT_ZOOM, paperTheme: DEFAULT_PAPER_THEME };
  }
}

function writeStoredPrefs(prefs: StoredDisplayPrefs): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(
      DOCUMENT_DISPLAY_PREFS_STORAGE_KEY,
      JSON.stringify(prefs)
    );
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

/** CSS class for the active paper background theme. */
export function documentPaperThemeClass(
  paperTheme: DocumentPaperTheme
): string {
  if (paperTheme === "white") {
    return "doc-paper-white";
  }
  if (paperTheme === "gray") {
    return "doc-paper-gray";
  }
  return "";
}

/** Persisted zoom level and paper background preference for the document editor. */
export function useDocumentDisplayPreferences(): DocumentDisplayPreferences {
  const [prefs, setPrefs] = useState<StoredDisplayPrefs>(readStoredPrefs);

  useEffect(() => {
    writeStoredPrefs(prefs);
  }, [prefs]);

  const setZoom = useCallback((nextZoom: number) => {
    setPrefs((current) => ({ ...current, zoom: clampZoom(nextZoom) }));
  }, []);

  const zoomIn = useCallback(() => {
    setPrefs((current) => ({
      ...current,
      zoom: clampZoom(current.zoom + DOCUMENT_ZOOM_STEP)
    }));
  }, []);

  const zoomOut = useCallback(() => {
    setPrefs((current) => ({
      ...current,
      zoom: clampZoom(current.zoom - DOCUMENT_ZOOM_STEP)
    }));
  }, []);

  const resetZoom = useCallback(() => {
    setPrefs((current) => ({ ...current, zoom: DEFAULT_ZOOM }));
  }, []);

  const setPaperTheme = useCallback((paperTheme: DocumentPaperTheme) => {
    setPrefs((current) => ({ ...current, paperTheme }));
  }, []);

  return {
    zoom: prefs.zoom,
    setZoom,
    zoomIn,
    zoomOut,
    resetZoom,
    paperTheme: prefs.paperTheme,
    setPaperTheme
  };
}

export interface DocumentDisplayMenuItemsOptions {
  zoom: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  paperTheme: DocumentPaperTheme;
  onPaperThemeChange: (paperTheme: DocumentPaperTheme) => void;
  /** Closes the menu the items sit in. */
  close: () => void;
  t: TFunction;
}

/**
 * Zoom and paper theme as rows of the document bar's ⋮ menu. They change how
 * the page reads, not the document, so they stay out of the bar itself.
 * Zoom rows keep the menu open so the reader can step several times.
 */
export const documentDisplayMenuItems = ({
  zoom,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  paperTheme,
  onPaperThemeChange,
  close,
  t
}: DocumentDisplayMenuItemsOptions): React.ReactNode[] => {
  const percent = Math.round(zoom * 100);
  const pickPaperTheme = (next: DocumentPaperTheme) => {
    close();
    onPaperThemeChange(next);
  };
  return [
    <MenuItemPrimitive
      key="zoom-in"
      icon={<AddOutlinedIcon fontSize="small" />}
      label={t("documentEditor.display.zoomIn", "Zoom in")}
      disabled={zoom >= DOCUMENT_ZOOM_MAX}
      onClick={onZoomIn}
    />,
    <MenuItemPrimitive
      key="zoom-out"
      icon={<RemoveIcon fontSize="small" />}
      label={t("documentEditor.display.zoomOut", "Zoom out")}
      disabled={zoom <= DOCUMENT_ZOOM_MIN}
      onClick={onZoomOut}
    />,
    <MenuItemPrimitive
      key="zoom-reset"
      label={t("documentEditor.display.resetZoom", "Reset zoom to 100%")}
      disabled={percent === 100}
      dividerAfter
      onClick={onResetZoom}
    />,
    <MenuItemPrimitive
      key="paper-theme"
      checkable="radio"
      checked={paperTheme === "theme"}
      label={t("documentEditor.display.themeApp", "App theme")}
      onClick={() => pickPaperTheme("theme")}
    />,
    <MenuItemPrimitive
      key="paper-white"
      checkable="radio"
      checked={paperTheme === "white"}
      label={t("documentEditor.display.themeWhite", "White paper")}
      onClick={() => pickPaperTheme("white")}
    />,
    <MenuItemPrimitive
      key="paper-gray"
      checkable="radio"
      checked={paperTheme === "gray"}
      label={t("documentEditor.display.themeGray", "Gray paper")}
      onClick={() => pickPaperTheme("gray")}
    />
  ];
};
