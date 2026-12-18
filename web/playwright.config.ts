import { defineConfig, devices } from "@playwright/test";

/**
 * Playwright configuration for NodeTool documentation screenshots.
 *
 * How it works:
 * 1. globalSetup spawns the real NodeTool backend (packages/websocket/src/
 *    screenshot-server.ts) via tsx with an in-memory SQLite database pre-seeded
 *    with mock workflows, assets, threads, messages and secrets.
 * 2. The Vite dev server is started normally — it proxies /api/* and /ws to
 *    http://localhost:7777 (the real backend) by default.
 * 3. Tests navigate to real app routes and take screenshots of actual components
 *    backed by a fully functional API instead of a simplified stub.
 *
 * Prerequisites:
 *   The @nodetool-ai/* workspace packages should be built before running:
 *     npm run build:packages   (from the repo root)
 *   If packages are not built, tsx will fall back to the development export
 *   condition and transpile TypeScript source on the fly (slower but works).
 *
 * Run screenshots:
 *   npm run screenshots            # only missing screenshots
 *   npm run screenshots:force      # re-capture every screenshot
 *   npx playwright test tests/benchmarks/screenshots.spec.ts --project=chromium
 *
 * The webServer entry below auto-starts Vite so you don't need to run it manually.
 * If Vite is already running, set reuseExistingServer: true to reuse it.
 */
const SCREENSHOT_BACKEND_PORT = Number(
  process.env.SCREENSHOT_BACKEND_PORT ?? 7777
);
const SCREENSHOT_WEB_PORT = Number(process.env.SCREENSHOT_WEB_PORT ?? 3000);
const CUSTOM_PORTS =
  SCREENSHOT_BACKEND_PORT !== 7777 || SCREENSHOT_WEB_PORT !== 3000;

export default defineConfig({
  testDir: "./tests",

  /* The default command is the documentation screenshot suite. Every other
     browser suite has its own config and must be opted into explicitly. */
  testMatch: /benchmarks\/(?:screenshots|studio-screenshots)\.spec\.ts$/,

  /* Maximum time one test can run */
  timeout: 60_000,

  /* Global assertion timeout */
  expect: { timeout: 10_000 },

  /* Fail the build on CI if test.only is accidentally left in */
  forbidOnly: !!process.env.CI,

  /* No retries — screenshot tests should be deterministic */
  retries: 0,

  /* Sequential execution to avoid races when writing screenshot files */
  workers: 1,

  reporter: process.env.CI
    ? [
        ["github"],
        ["list"],
        ["html", { outputFolder: "playwright-report", open: "never" }]
      ]
    : [["list"], ["html", { outputFolder: "playwright-report", open: "never" }]],

  /**
   * Start the real backend server before any tests run, and tear it down after.
   * The server listens on port 7777 by default (override via SCREENSHOT_BACKEND_PORT).
   */
  globalSetup: "./tests/globalSetup.ts",

  use: {
    baseURL: `http://localhost:${SCREENSHOT_WEB_PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    ignoreHTTPSErrors: true
  },

  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1920, height: 1080 },
        // Enable WebGPU via SwiftShader software renderer so the Sketch editor
        // canvas initialises correctly in headless / CI environments that have
        // no physical GPU.  SwiftShader is bundled with Chromium so no extra
        // system packages are required.
        launchOptions: {
          // Allow pointing at a pre-installed Chromium when the environment
          // ships one that doesn't match Playwright's bundled build (e.g. CI
          // images with a system Chromium). Ignored when unset.
          ...(process.env.PLAYWRIGHT_CHROMIUM_PATH
            ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
            : {}),
          args: [
            "--enable-features=Vulkan,UseSkiaRenderer",
            "--use-gl=angle",
            "--use-angle=swiftshader",
            "--enable-webgpu-developer-features"
          ]
        }
      }
    }
  ],

  /**
   * Auto-start Vite dev server.
   * Vite's proxy routes /api/* and /ws to http://localhost:7777 (the real
   * backend started by globalSetup) by default — override with
   * SCREENSHOT_BACKEND_PORT / SCREENSHOT_WEB_PORT to avoid colliding with a
   * running dev server.
   */
  webServer: {
    command: CUSTOM_PORTS
      ? `PROXY_API_TARGET=http://127.0.0.1:${SCREENSHOT_BACKEND_PORT} npx vite --port ${SCREENSHOT_WEB_PORT} --strictPort`
      : "npm start",
    url: `http://localhost:${SCREENSHOT_WEB_PORT}`,
    reuseExistingServer: !CUSTOM_PORTS,
    timeout: 120_000
  }
});
