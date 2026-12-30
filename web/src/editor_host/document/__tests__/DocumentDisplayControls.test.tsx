import { act, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import { MenuList } from "@mui/material";
import type { TFunction } from "i18next";
import {
  DOCUMENT_DISPLAY_PREFS_STORAGE_KEY,
  DOCUMENT_ZOOM_MAX,
  DOCUMENT_ZOOM_MIN,
  documentDisplayMenuItems,
  documentPaperThemeClass,
  useDocumentDisplayPreferences
} from "../DocumentDisplayControls";

describe("documentDisplayMenuItems and useDocumentDisplayPreferences", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("persists zoom and paper theme in localStorage and clamps zoom bounds", () => {
    const { result } = renderHook(() => useDocumentDisplayPreferences());
    expect(result.current.zoom).toBe(1);
    expect(result.current.paperTheme).toBe("theme");

    act(() => {
      result.current.zoomIn();
    });
    expect(result.current.zoom).toBe(1.1);

    act(() => {
      result.current.setZoom(5);
    });
    expect(result.current.zoom).toBe(DOCUMENT_ZOOM_MAX);

    act(() => {
      result.current.setZoom(0.1);
    });
    expect(result.current.zoom).toBe(DOCUMENT_ZOOM_MIN);

    act(() => {
      result.current.resetZoom();
      result.current.setPaperTheme("gray");
    });
    expect(result.current.zoom).toBe(1);
    expect(result.current.paperTheme).toBe("gray");

    const stored = JSON.parse(
      window.localStorage.getItem(DOCUMENT_DISPLAY_PREFS_STORAGE_KEY) ?? "{}"
    );
    expect(stored).toEqual({ zoom: 1, paperTheme: "gray" });

    // A fresh mount restores the saved preferences.
    const { result: reloaded } = renderHook(() =>
      useDocumentDisplayPreferences()
    );
    expect(reloaded.current.zoom).toBe(1);
    expect(reloaded.current.paperTheme).toBe("gray");
  });

  it("maps paper themes to their CSS classes", () => {
    expect(documentPaperThemeClass("theme")).toBe("");
    expect(documentPaperThemeClass("white")).toBe("doc-paper-white");
    expect(documentPaperThemeClass("gray")).toBe("doc-paper-gray");
  });

  it("triggers zoom and paper theme callbacks from the ⋮ menu items", async () => {
    const user = userEvent.setup();
    const onZoomIn = jest.fn();
    const onZoomOut = jest.fn();
    const onResetZoom = jest.fn();
    const onPaperThemeChange = jest.fn();
    const close = jest.fn();
    const t = ((key: string, fallback?: string) =>
      fallback ?? key) as unknown as TFunction;

    render(
      <ThemeProvider theme={mockTheme}>
        <MenuList>
          {documentDisplayMenuItems({
            zoom: 1.2,
            onZoomIn,
            onZoomOut,
            onResetZoom,
            paperTheme: "theme",
            onPaperThemeChange,
            close,
            t
          })}
        </MenuList>
      </ThemeProvider>
    );

    expect(
      screen.getByRole("menuitemradio", { name: /App theme/ })
    ).toHaveAttribute("aria-checked", "true");

    await user.click(screen.getByRole("menuitem", { name: /Zoom out/ }));
    await user.click(screen.getByRole("menuitem", { name: /Zoom in/ }));
    await user.click(screen.getByRole("menuitem", { name: /Reset zoom/ }));
    expect(onZoomOut).toHaveBeenCalledTimes(1);
    expect(onZoomIn).toHaveBeenCalledTimes(1);
    expect(onResetZoom).toHaveBeenCalledTimes(1);

    await user.click(
      screen.getByRole("menuitemradio", { name: /White paper/ })
    );
    expect(onPaperThemeChange).toHaveBeenCalledWith("white");
    expect(close).toHaveBeenCalled();
  });
});
