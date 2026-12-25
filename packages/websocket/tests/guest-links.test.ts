/**
 * The keys behind guest links and sessions. In daemon mode the master key is
 * the daemon's own, so the keys derive from the signing secret it stores.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const secrets = vi.hoisted(() => ({
  daemon: undefined as string | undefined,
  master: vi.fn(() => "master-key")
}));
vi.mock("../src/lib/game-play-token.js", () => ({
  ensureGamePlaySigningKey: async () => secrets.daemon
}));
vi.mock("@nodetool-ai/security", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@nodetool-ai/security")>()),
  getMasterKey: secrets.master
}));

import {
  guestLinkToken,
  guestSessionSigningKey,
  shareTokenOfGuestLink
} from "../src/lib/guest-links.js";

describe("guest signing keys", () => {
  afterEach(() => {
    secrets.daemon = undefined;
    secrets.master.mockClear();
  });

  it("derive from the daemon's secret without reading the master key", async () => {
    secrets.daemon = "daemon-secret";
    const link = await guestLinkToken("share");
    expect(await shareTokenOfGuestLink(link)).toBe("share");
    expect(secrets.master).not.toHaveBeenCalled();

    // Another secret signs other links.
    secrets.daemon = undefined;
    expect(await shareTokenOfGuestLink(link)).toBeNull();
    expect(secrets.master).toHaveBeenCalled();
  });

  it("differ between links and sessions", async () => {
    const { createHmac } = await import("node:crypto");
    const forged = createHmac("sha256", await guestSessionSigningKey())
      .update("share")
      .digest("base64url");
    expect(await shareTokenOfGuestLink(`share~${forged}`)).toBeNull();
  });
});
