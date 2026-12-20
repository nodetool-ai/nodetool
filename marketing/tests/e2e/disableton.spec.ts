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

test("Disableton clips move, resize, add and delete on the bar grid", async ({ page }) => {
  await page.goto("/disableton/app.html");
  const lane = page.locator(".track-lane").nth(5);
  const laneBox = await lane.boundingBox();
  if (!laneBox) throw new Error("recorder lane is not visible");
  const bar = laneBox.width / 8;
  // TRACKS is a top-level const in the page script, so it is read by name.
  const recorderClips = () =>
    page.evaluate<string[]>("TRACKS[5].clips.map((c) => c.start + '+' + c.len)");
  expect(await recorderClips()).toEqual(["5+1", "6+1"]);

  const first = await lane.locator(".clip").first().boundingBox();
  if (!first) throw new Error("clip is not visible");
  await page.mouse.move(first.x + 20, first.y + 10);
  await page.mouse.down();
  await page.mouse.move(first.x + 20 - 5 * bar, first.y + 10, { steps: 8 });
  await page.mouse.up();
  expect(await recorderClips()).toEqual(["0+1", "6+1"]);

  const moved = await lane.locator(".clip").first().boundingBox();
  if (!moved) throw new Error("clip is not visible");
  await page.mouse.move(moved.x + moved.width - 3, moved.y + 10);
  await page.mouse.down();
  await page.mouse.move(moved.x + moved.width - 3 + 2 * bar, moved.y + 10, { steps: 8 });
  await page.mouse.up();
  expect(await recorderClips()).toEqual(["0+3", "6+1"]);

  await page.mouse.dblclick(laneBox.x + 7.5 * bar, laneBox.y + laneBox.height / 2);
  expect(await recorderClips()).toEqual(["0+3", "6+1", "7+1"]);
  await page.keyboard.press("Delete");
  expect(await recorderClips()).toEqual(["0+3", "6+1"]);
});

test("Disableton piano roll edits the melody the piano plays", async ({ page }) => {
  await page.goto("/disableton/app.html");
  const noteCount = () =>
    page.evaluate<number>("TURKISH_MARCH.reduce((n, bar) => n + Object.keys(bar).length, 0)");
  const mozart = await noteCount();

  await page.locator("#btn-roll").click();
  await expect(page.locator("#roll-modal")).toHaveClass(/open/);
  const grid = await page.locator("#roll-canvas").boundingBox();
  if (!grid) throw new Error("piano roll grid is not visible");
  const cell = await page.evaluate<number>("rollCellW");
  // Step 2 of bar 1 holds A4 (MIDI 69), 17 rows below the top row (D6).
  const a4 = { x: grid.x + 34 + 1.5 * cell, y: grid.y + 17.5 * 13 };
  await page.mouse.click(a4.x, a4.y);
  expect(await page.evaluate("TURKISH_MARCH[0][1]")).toBeUndefined();
  await page.mouse.click(a4.x, a4.y);
  expect(await page.evaluate("TURKISH_MARCH[0][1]")).toBe(69);

  await page.getByRole("button", { name: "Clear" }).click();
  expect(await noteCount()).toBe(0);
  await page.getByRole("button", { name: "Restore Mozart" }).click();
  expect(await noteCount()).toBe(mozart);
  await page.keyboard.press("Escape");
  await expect(page.locator("#roll-modal")).not.toHaveClass(/open/);
});
