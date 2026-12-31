/**
 * Minimal PointerEvent polyfill for jsdom 26 (which omits PointerEvent so
 * Testing Library falls back to Event without mouse/pointer coordinates).
 */
export function installPointerEventPolyfill(): void {
  if (typeof window === "undefined" || typeof window.PointerEvent !== "undefined") {
    return;
  }
  class JsdomPointerEvent extends window.MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    readonly isPrimary: boolean;
    readonly pressure: number;

    constructor(type: string, params: PointerEventInit = {}) {
      super(type, params);
      this.pointerId = params.pointerId ?? 0;
      this.pointerType = params.pointerType ?? "mouse";
      this.isPrimary = params.isPrimary ?? true;
      this.pressure = params.pressure ?? 0;
    }
  }
  (window as unknown as Record<string, unknown>).PointerEvent = JsdomPointerEvent;
  (globalThis as unknown as Record<string, unknown>).PointerEvent = JsdomPointerEvent;

  if (typeof window.DragEvent === "undefined") {
    class JsdomDragEvent extends window.MouseEvent {
      readonly dataTransfer: DataTransfer | null;
      constructor(type: string, params: DragEventInit = {}) {
        super(type, params);
        this.dataTransfer = params.dataTransfer ?? null;
      }
    }
    (window as unknown as Record<string, unknown>).DragEvent = JsdomDragEvent;
    (globalThis as unknown as Record<string, unknown>).DragEvent = JsdomDragEvent;
  }
}
