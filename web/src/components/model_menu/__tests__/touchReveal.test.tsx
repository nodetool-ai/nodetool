import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ThemeRoot } from "@nodetool-ai/ui";
import React from "react";
import { render } from "@testing-library/react";
import FavoriteStar from "../FavoriteStar";
import DefaultModelPin from "../DefaultModelPin";

/**
 * iOS Safari reads a tap on a row whose content changes on hover as the hover
 * and drops the click, so the model picker needed two taps. The star and pin
 * are revealed by a hover rule in ModelList, so they may only be hidden where
 * hover exists.
 */
const hiddenOutsideHoverMedia = (cssFile: string, className: string): string[] => {
  const css = readFileSync(join(__dirname, "..", cssFile), "utf8");
  // Strip @media (hover: hover) { ... } blocks (handling one level of nested rules).
  const withoutHoverMedia = css.replace(
    /@media\s*\(\s*hover\s*:\s*hover\s*\)\s*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g,
    ""
  );
  const found: string[] = [];
  const ruleRe = new RegExp(`\\.${className}[^{]*\\{([^}]*)\\}`, "g");
  for (const match of withoutHoverMedia.matchAll(ruleRe)) {
    if (/opacity\s*:\s*0(?:\s*;|\s*$)/.test(match[1])) {
      found.push(match[0]);
    }
  }
  return found;
};

const wrapperClass = (container: HTMLElement, selector: string): string => {
  const el = container.querySelector(selector) as HTMLElement;
  return Array.from(el.classList).find((c) => c.startsWith("nt-web-")) as string;
};

describe("model picker row actions on touch", () => {
  it("keeps the favorite star visible unless the device can hover", () => {
    const { container } = render(
      <ThemeRoot>
        <FavoriteStar provider="openai" id="gpt-4o" />
      </ThemeRoot>
    );
    const cls = wrapperClass(container, ".favorite-star");
    expect(cls).toBeTruthy();
    expect(hiddenOutsideHoverMedia("FavoriteStar.css", cls)).toEqual([]);
  });

  it("keeps the default pin visible unless the device can hover", () => {
    const { container } = render(
      <ThemeRoot>
        <DefaultModelPin modelType="language_model" provider="openai" id="gpt-4o" />
      </ThemeRoot>
    );
    const cls = wrapperClass(container, ".default-pin");
    expect(cls).toBeTruthy();
    expect(hiddenOutsideHoverMedia("DefaultModelPin.css", cls)).toEqual([]);
  });
});
