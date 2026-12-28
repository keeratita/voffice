import { defineConfig } from "@playwright/test";

const executablePath = process.env["CHROME_PATH"];
const channel = process.env["PLAYWRIGHT_CHANNEL"];

export default defineConfig({
  testDir: ".",
  testMatch: /.*\.spec\.ts/,
  timeout: 30_000,
  workers: 1,
  fullyParallel: false,
  reporter: [["list"]],
  use: {
    headless: true,
    launchOptions: {
      // Explicit CHROME_PATH wins; otherwise default to Playwright's managed
      // Chromium (`npx playwright install chromium`), with opt-in channel
      // override (e.g. PLAYWRIGHT_CHANNEL=chrome) for branded Chrome runs.
      ...(executablePath ? { executablePath } : channel ? { channel } : {}),
      args: [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        "--autoplay-policy=no-user-gesture-required",
        "--auto-select-desktop-capture-source=Entire screen",
        "--disable-features=WebRtcHideLocalIpsWithMdns",
        "--force-webrtc-ip-handling-policy=all",
      ],
    },
  },
});
