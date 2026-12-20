import {
  Editor,
  EditorParams,
  CellComponent,
  EmptyCallback,
  ValueBooleanCallback,
  ValueVoidCallback
} from "tabulator-tables";
import { createRoot } from "react-dom/client";
import CustomDatePicker from "../../inputs/DatePicker";
import { isValid, parseISO } from "../../../utils/dateFormat";

export const integerEditor: Editor = (
  cell: CellComponent,
  onRendered: EmptyCallback,
  success: ValueBooleanCallback,
  cancel: ValueVoidCallback,
  _editorParams: EditorParams
) => {
  const editor = document.createElement("input");
  editor.setAttribute("type", "text");
  editor.style.width = "100%";
  editor.style.boxSizing = "border-box";
  editor.value = cell.getValue();

  function onChange() {
    const value = parseInt(editor.value, 10);
    if (!isNaN(value)) {
      success(value);
    } else {
      cancel(null);
    }
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Enter") {
      onChange();
    } else if (e.key === "Escape") {
      cancel(null);
    }
  }

  editor.addEventListener("change", onChange);
  editor.addEventListener("blur", onChange);
  // Element-scoped: bound to this Tabulator cell editor, never window.
  editor.addEventListener("keydown", onKeyDown);

  onRendered(() => {
    return () => {
      editor.removeEventListener("change", onChange);
      editor.removeEventListener("blur", onChange);
      editor.removeEventListener("keydown", onKeyDown);
    };
  });

  return editor;
};

export const floatEditor: Editor = (
  cell: CellComponent,
  onRendered: EmptyCallback,
  success: ValueBooleanCallback,
  cancel: ValueVoidCallback,
  _editorParams: EditorParams
) => {
  const editor = document.createElement("input");
  editor.setAttribute("type", "text");
  editor.style.width = "100%";
  editor.style.boxSizing = "border-box";
  editor.value = cell.getValue();

  function onChange() {
    const value = parseFloat(editor.value);
    if (!isNaN(value)) {
      success(value);
    } else {
      cancel(null);
    }
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Enter") {
      onChange();
    } else if (e.key === "Escape") {
      cancel(null);
    }
  }

  editor.addEventListener("change", onChange);
  editor.addEventListener("blur", onChange);
  // Element-scoped: bound to this Tabulator cell editor, never window.
  editor.addEventListener("keydown", onKeyDown);

  onRendered(() => {
    return () => {
      editor.removeEventListener("change", onChange);
      editor.removeEventListener("blur", onChange);
      editor.removeEventListener("keydown", onKeyDown);
    };
  });

  return editor;
};

const datePickerRoots = new Map<HTMLElement, { root: import("react-dom/client").Root }>();

export const datetimeEditor: Editor = (
  cell: CellComponent,
  onRendered: EmptyCallback,
  success: ValueBooleanCallback,
  cancel: ValueVoidCallback,
  _editorParams: EditorParams
) => {
  const editor = document.createElement("div");
  editor.style.width = "100%";
  editor.style.boxSizing = "border-box";

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) {
      return;
    }
    cleanedUp = true;
    editor.removeEventListener("focusout", onFocusOut);
    const entry = datePickerRoots.get(editor);
    if (entry) {
      datePickerRoots.delete(editor);
      queueMicrotask(() => {
        entry.root.unmount();
      });
    }
  };

  const handleDateChange = (date: string) => {
    const parsedDate = parseISO(date);
    cleanup();
    if (isValid(parsedDate)) {
      success(parsedDate.toISOString());
    } else {
      cancel(null);
    }
  };

  const onFocusOut = (event: FocusEvent) => {
    const nextTarget = event.relatedTarget as Node | null;
    if (nextTarget && editor.contains(nextTarget)) {
      return;
    }
    cleanup();
    cancel(null);
  };
  editor.addEventListener("focusout", onFocusOut);

  onRendered(() => {
    if (cleanedUp) {
      return;
    }
    const root = createRoot(editor);
    datePickerRoots.set(editor, { root });
    root.render(
      <CustomDatePicker
        value={cell.getValue() as string}
        onChange={handleDateChange}
      />
    );
  });

  return editor;
};
