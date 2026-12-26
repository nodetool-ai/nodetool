import { expect, test } from "@playwright/test";

/**
 * The homepage cost block is driven by scroll: the bill starts empty, the
 * stills are paid for first, then the clips, and the film plays last. With
 * reduced motion the block is a static, fully priced board.
 */
const section = "#stills-first";

async function scrollTo(page: import("@playwright/test").Page, fraction: number) {
  await page.evaluate(
    ([selector, f]) => {
      const el = document.querySelector(selector as string) as HTMLElement;
      const top = el.getBoundingClientRect().top + window.scrollY;
      window.scrollTo(0, top + (f as number) * (el.offsetHeight - window.innerHeight));
    },
    [section, fraction]
  );
}

test.describe("homepage stills-to-film scroll", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("the bill fills stills first, then clips", async ({ page }) => {
    await page.goto("/");
    const stills = page.locator(`${section} dd`).nth(0);
    const clips = page.locator(`${section} dd`).nth(1);

    // The finished board: every still and clip on the bill, the film shown.
    await scrollTo(page, 1);
    await expect
      .poll(() =>
        page.locator(`${section} ol`).evaluate((el) => getComputedStyle(el).opacity)
      )
      .toBe("0");
    await expect(clips).not.toHaveText("$0.00");
    const stillTotal = (await stills.textContent()) ?? "";
    expect(stillTotal).not.toBe("$0.00");

    await scrollTo(page, 0);
    await expect(stills).toHaveText("$0.00");
    await expect(clips).toHaveText("$0.00");

    // Every still is paid for before the first clip.
    await scrollTo(page, 0.4);
    await expect(stills).toHaveText(stillTotal);
    await expect(clips).toHaveText("$0.00");
  });

  test("reduced motion shows the priced board without scroll pinning", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    const el = page.locator(section);
    await el.scrollIntoViewIfNeeded();
    await expect(el.locator("dd").nth(1)).not.toHaveText("$0.00");
    await expect(el.locator("ol")).toHaveCSS("opacity", "1");
    await expect(el.locator("video")).toHaveCount(0);
    const height = await el.evaluate((node) => node.getBoundingClientRect().height);
    expect(height).toBeLessThan(1600);
  });
});
