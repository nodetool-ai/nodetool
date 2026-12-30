/**
 * DOM event opt-out, portaled event guard, and target classification helpers.
 */

export type InteractiveToken = "drag" | "select" | "wheel" | "keys";

export function asElement(target: EventTarget | null): Element | null {
  if (target instanceof Element) {
    return target;
  }
  if (target instanceof Node) {
    return target.parentElement;
  }
  return null;
}

/**
 * Portaled event guard: synthetic React events from portaled dialogs bubble
 * through the React tree even though their DOM target lies outside the viewport.
 */
export function isInsideViewport(
  viewportEl: HTMLElement | null,
  target: EventTarget | null
): target is Node {
  return viewportEl !== null && target instanceof Node && viewportEl.contains(target);
}

function isContentEditableElement(el: Element): boolean {
  const attr = el.getAttribute("contenteditable");
  return attr === "true" || attr === "";
}

/**
 * Check whether an event target opts out of a stage interaction category via
 * `data-stage-interactive` or implicit native interactive semantics.
 */
export function hasInteractiveOptOut(
  target: EventTarget | null,
  token: InteractiveToken,
  boundaryEl: HTMLElement | null
): boolean {
  let el = asElement(target);
  while (el && el !== boundaryEl) {
    const attr = el.getAttribute("data-stage-interactive");
    if (attr !== null) {
      const trimmed = attr.trim();
      if (trimmed === "") {
        return true;
      }
      const tokens = trimmed.split(/\s+/);
      if (tokens.includes("all") || tokens.includes(token)) {
        return true;
      }
    }

    const tag = el.tagName.toLowerCase();
    const editable = isContentEditableElement(el);
    const isLink = tag === "a" && el.hasAttribute("href");

    if (token === "drag" || token === "select") {
      if (
        tag === "button" ||
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        isLink ||
        editable
      ) {
        return true;
      }
    } else if (token === "keys") {
      if (tag === "input" || tag === "textarea" || tag === "select" || editable) {
        return true;
      }
    }

    el = el.parentElement;
  }
  return false;
}

export function isTextEditableTarget(
  target: EventTarget | null,
  boundaryEl: HTMLElement | null
): boolean {
  let el = asElement(target);
  while (el && el !== boundaryEl) {
    const tag = el.tagName.toLowerCase();
    if (tag === "input" || tag === "textarea" || isContentEditableElement(el)) {
      return true;
    }
    el = el.parentElement;
  }
  return false;
}

export function isActivatableNativeControl(
  target: EventTarget | null,
  boundaryEl: HTMLElement | null
): boolean {
  let el = asElement(target);
  while (el && el !== boundaryEl) {
    const tag = el.tagName.toLowerCase();
    if (tag === "button" || (tag === "a" && el.hasAttribute("href"))) {
      return true;
    }
    el = el.parentElement;
  }
  return false;
}

export function findScreenOverlay(
  target: EventTarget | null,
  viewportEl: HTMLElement | null
): HTMLElement | null {
  const el = asElement(target);
  if (!el || !viewportEl) {
    return null;
  }
  const overlay = el.closest<HTMLElement>("[data-stage-layer='screen-overlay']");
  return overlay && viewportEl.contains(overlay) ? overlay : null;
}

/**
 * True when `target` is a non-SVG HTML child inside `tileEl` (e.g. inline ink
 * words mounted beside an ink SVG). Used to bypass `spec.hitTest` on that tile.
 */
export function isNonSvgHtmlChild(target: EventTarget | null, tileEl: HTMLElement): boolean {
  const el = asElement(target);
  if (!el || el === tileEl || !tileEl.contains(el)) {
    return false;
  }
  if (el.closest("[data-stage-resize-handle]")) {
    return false;
  }
  const closestSvg = el.closest("svg");
  if (closestSvg && tileEl.contains(closestSvg)) {
    return false;
  }
  return el.namespaceURI !== "http://www.w3.org/2000/svg";
}
