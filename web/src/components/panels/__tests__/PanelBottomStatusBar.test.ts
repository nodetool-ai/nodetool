/**
 * The status bar's cpu/mem readout gives way before it can cover the last tab
 * (UX study 3, D7): with a side panel docked at 1280 wide it cut "Trace" to
 * "Tr". jsdom does no layout, so this pins the rule that does the hiding.
 */
import fs from "node:fs";
import path from "node:path";
import {
  STATUS_BAR_READOUT_MIN_WIDTH,
  activityLabelKey,
  connectionNotice
} from "../PanelBottom";

describe("status bar readout", () => {
  const css = fs.readFileSync(
    path.resolve(__dirname, "../PanelBottom.css"),
    "utf8"
  );

  it("sizes itself by the bar's own width", () => {
    expect(css).toMatch(/container-type:\s*inline-size/);
    expect(css).toMatch(/container-name:\s*statusbar/);
  });

  it("hides the readout once the bar is narrow", () => {
    const query = `@container statusbar (max-width: ${STATUS_BAR_READOUT_MIN_WIDTH}px)`;
    const at = css.indexOf(query);
    expect(at).toBeGreaterThan(-1);
    expect(css.slice(at)).toMatch(/\.meta-cluster\s*\{\s*display:\s*none;/);
    // After the readout's own display rule, so it wins at equal specificity.
    expect(at).toBeGreaterThan(css.indexOf(".meta-cluster {"));
  });
});

// UX study 18: six people read the app's own "Connected" as their ComfyUI.
// The bar names the connection only when something is wrong.
describe("connection notice", () => {
  it("says nothing while connected or before the first connection", () => {
    expect(connectionNotice("connected", true)).toBeNull();
    expect(connectionNotice("idle", false)).toBeNull();
    expect(connectionNotice("connecting", false)).toBeNull();
  });

  it("reports a dropped connection while it reconnects", () => {
    expect(connectionNotice("connecting", true)).toBe("reconnecting");
  });

  it("reports offline", () => {
    expect(connectionNotice("offline", false)).toBe("offline");
  });
});

// UX study 26: one Activity control replaced six tabs nobody could explain.
describe("activity control label", () => {
  const status = (state: "running" | "failed" | "done" | "idle") => ({
    visible: true,
    state,
    running: 0,
    failed: 0
  });

  it("names what is happening", () => {
    expect(activityLabelKey(status("running"))).toBe("i18n-next31.panels.activity.running");
    expect(activityLabelKey(status("failed"))).toBe("i18n-next31.panels.activity.failed");
    expect(activityLabelKey(status("done"))).toBe("i18n-next31.panels.activity.done");
    expect(activityLabelKey(status("idle"))).toBe("i18n-next31.panels.activity.title");
  });
});
