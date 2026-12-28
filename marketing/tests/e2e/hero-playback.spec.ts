import { expect, test } from "@playwright/test";

test("the homepage reel keeps presenting frames after a manual start", async ({
  page,
  browserName,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const hero = page.locator(".hero-demo").first();
  await hero.scrollIntoViewIfNeeded();
  const video = hero.locator("video");
  const source = video.locator("source").first();
  await expect(source).toHaveAttribute(
    "src",
    browserName === "webkit"
      ? /^https:\/\/media\.nodetool\.ai\/.+\/hero-flow\.mp4$/
      : /^https:\/\/media\.nodetool\.ai\/.+\/hero-flow\.webm$/
  );

  await hero.getByRole("button", { name: "Play the demo", exact: true }).click();
  // WebKit can advance currentTime after the decoder stops delivering frames.
  await expect.poll(
    () => video.evaluate((el: HTMLVideoElement) => {
      const quality = el.getVideoPlaybackQuality();
      return quality.totalVideoFrames - quality.droppedVideoFrames;
    }),
    { timeout: 15_000 }
  ).toBeGreaterThan(90);
  expect(await video.evaluate((el: HTMLVideoElement) => el.error)).toBeNull();
});
