import { expect, test } from "@playwright/test";

const DISCORD = "https://discord.gg/WmQTWZRcYE";

test("the header and the mobile menu link the Discord", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Join the NodeTool Discord" })).toHaveAttribute("href", DISCORD);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Open menu" }).click();
  const menu = page.getByRole("dialog", { name: "Site menu" });
  await expect(menu.getByRole("link", { name: "Join the Discord" })).toHaveAttribute("href", DISCORD);
});

for (const route of ["/demo", "/studio"]) {
  test(`the closing call to action on ${route} links the Discord`, async ({ page }) => {
    await page.goto(route);
    await expect(page.getByRole("link", { name: "Ask in the NodeTool Discord" })).toHaveAttribute("href", DISCORD);
  });
}

test("localized pages link the Discord under the closing buttons", async ({ page }) => {
  await page.goto("/zh/demo");
  await expect(page.getByRole("link", { name: "到 NodeTool 的 Discord 提问" })).toHaveAttribute("href", DISCORD);
});

test("the download and FAQ pages point stuck readers to the Discord", async ({ page }) => {
  await page.goto("/download");
  await expect(page.getByRole("link", { name: "Ask in the NodeTool Discord" })).toHaveAttribute("href", DISCORD);
  await page.goto("/faq");
  await expect(page.getByRole("link", { name: "Ask in the Discord" })).toHaveAttribute("href", DISCORD);
});
