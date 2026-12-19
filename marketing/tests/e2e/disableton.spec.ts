import { expect, test } from "@playwright/test";

test("Disableton fills the screen, plays, and exports a real 8-bit WAV", async ({ page }) => {
  await page.goto("/disableton");
  const frame = page.frameLocator('iframe[title^="Disableton Live 98"]');
  const box = await page.locator("iframe").boundingBox();
  const viewport = page.viewportSize();
  expect(box?.width).toBe(viewport?.width);
  expect(box?.height).toBe(viewport?.height);

  await frame.locator("#btn-play").click();
  await expect(frame.locator("#btn-play")).toHaveClass(/playing/);
  await frame.locator("#btn-stop").click();

  await frame.locator("#btn-start").click();
  await expect(frame.getByRole("menuitem", { name: /Download NodeTool/ })).toHaveAttribute("href", "/download");
  await page.keyboard.press("Escape");
  await expect(frame.locator("#start-menu")).not.toHaveClass(/open/);

  const download = page.waitForEvent("download");
  await frame.locator("#btn-export").click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("Rondo_alla_Torture_FINAL_Final2.wav");
  const stream = await file.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  const wav = Buffer.concat(chunks);
  expect(wav.subarray(0, 4).toString("latin1")).toBe("RIFF");
  expect(wav.readUInt16LE(22)).toBe(1); // mono
  expect(wav.readUInt16LE(34)).toBe(8); // 8-bit
  expect(wav.byteLength).toBeGreaterThan(100_000);
  await expect(frame.locator("#info-modal-body")).toContainText("Export complete");
});
