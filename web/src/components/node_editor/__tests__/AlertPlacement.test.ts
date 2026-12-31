/**
 * Toasts sit at the top right at every window width, left of the inspector
 * when it is open. UX study 4 (D5) saw them cover the inspector's Model field
 * at the top right, and the run button when narrower windows moved them to
 * the bottom right. jsdom does no layout, so this pins the rules that place
 * them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAlertListStyle } from "../Alert";

const alertCss = readFileSync(join(__dirname, "../Alert.css"), "utf8");

describe("toast placement", () => {
  it("keeps one top-right placement at every desktop width", () => {
    expect(alertCss).toContain("top: 68px;");
    expect(alertCss).not.toMatch(/bottom:\s*calc\(/);
  });

  it("moves toasts left of an open inspector", () => {
    const style = getAlertListStyle(350) as Record<string, string>;
    expect(style["--nt-alert-right"]).toMatch(/^calc\(350px \+ /);
  });

  it("keeps the default right gutter with no inspector", () => {
    const style = getAlertListStyle(0) as Record<string, string>;
    expect(style["--nt-alert-right"]).toBeUndefined();
    expect(alertCss).toContain("right: var(--nt-alert-right, calc(2em + 24px));");
  });
});
