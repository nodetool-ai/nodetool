import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

/**
 * The homepage films show their shot list as a strip under the poster. On a
 * touch screen the film plays while its card crosses the middle of the
 * screen, and the strip marks the shot that is playing.
 */
const sample = readFileSync(path.join(__dirname, "../../public/agent-redo.mp4"));

test.describe("homepage film shot strips on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test.beforeEach(async ({ page }) => {
    // The films live on media.nodetool.ai. Any short MP4 proves playback.
    await page.route("https://media.nodetool.ai/**", (route) =>
      route.fulfill({ status: 200, contentType: "video/mp4", body: sample })
    );
  });

  test("each film shows one small still per shot", async ({ page }) => {
    await page.goto("/");
    const cards = page.locator("a.shot-strip-card");
    await expect(cards).toHaveCount(3);
    for (const index of [0, 1, 2]) {
      const card = cards.nth(index);
      const shots = await card.locator(".shot-strip-shot").count();
      await expect(card.locator("span.rounded-full").first()).toContainText(`${shots} shots`);
      const sources = await card
        .locator(".shot-strip-shot img")
        .evaluateAll((imgs) => imgs.map((img) => img.getAttribute("src")));
      for (const src of sources) {
        expect(src).toMatch(/^\/storyboards\/.+-320\.webp$/);
      }
    }
  });

  test("the card in the middle of the screen plays and marks its shot", async ({ page }) => {
    await page.goto("/");
    const card = page.locator("a.shot-strip-card").first();
    await card.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expect
      .poll(() => card.evaluate((el) => !(el.querySelector("video") as HTMLVideoElement).paused))
      .toBe(true);
    await expect
      .poll(() => card.evaluate((el) => Number(getComputedStyle(el).getPropertyValue("--t"))))
      .toBeGreaterThanOrEqual(0);
    await expect(card.locator(".shot-strip-playhead")).toHaveCSS("opacity", "1");

    await page.evaluate(() => window.scrollTo(0, 0));
    await expect
      .poll(() => card.evaluate((el) => (el.querySelector("video") as HTMLVideoElement).paused))
      .toBe(true);
    await expect(card.locator(".shot-strip-playhead")).toHaveCSS("opacity", "0");
  });
});
