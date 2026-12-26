import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { FileUserManager } from "../src/file-user-manager.js";
import { mkdtemp, rm, readFile, rename, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

const originalPlatform = process.platform;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
let tmpDir: string;
let usersFilePath: string;
let manager: FileUserManager;

beforeEach(async () => {
  vi.mocked(rename).mockReset();
  tmpDir = await mkdtemp(join(tmpdir(), "nodetool-auth-test-"));
  usersFilePath = join(tmpDir, "users.json");
  manager = new FileUserManager(usersFilePath);
});

afterEach(async () => {
  Object.defineProperty(process, "platform", { value: originalPlatform, configurable: true });
  await rm(tmpDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// addUser
// ---------------------------------------------------------------------------
describe("FileUserManager.addUser", () => {
  it("creates a new user and returns result with a token", async () => {
    const result = await manager.addUser("alice");
    expect(result.username).toBe("alice");
    expect(result.userId).toMatch(/^user_alice_/);
    expect(result.role).toBe("user");
    expect(result.token).toBeTruthy();
    expect(result.createdAt).toBeTruthy();
  });

  it("assigns custom role when provided", async () => {
    const result = await manager.addUser("bob", "admin");
    expect(result.role).toBe("admin");
  });

  it("throws when username already exists", async () => {
    await manager.addUser("charlie");
    await expect(manager.addUser("charlie")).rejects.toThrow(/already exists/i);
  });

  it("returns different tokens for different users", async () => {
    const r1 = await manager.addUser("user-1");
    const r2 = await manager.addUser("user-2");
    expect(r1.token).not.toBe(r2.token);
    expect(r1.userId).not.toBe(r2.userId);
  });

  it("persists user to file so a new manager instance sees it", async () => {
    await manager.addUser("dave");
    const manager2 = new FileUserManager(usersFilePath);
    const user = await manager2.getUser("dave");
    expect(user).not.toBeNull();
    expect(user!.username).toBe("dave");
  });

  it("writes the users file with version '1.0'", async () => {
    await manager.addUser("ver");
    const raw = JSON.parse(await readFile(usersFilePath, "utf8")) as {
      version: string;
    };
    expect(raw.version).toBe("1.0");
  });

  it("persists, rotates, verifies, and removes a '__proto__' user without mutating prototypes", async () => {
    const created = await manager.addUser("__proto__", "admin");

    const listed = await manager.listUsers();
    expect(Object.getPrototypeOf(listed)).toBe(Object.prototype);
    expect(Object.hasOwn(listed, "__proto__")).toBe(true);

    const fetched = await manager.getUser("__proto__");
    expect(fetched).not.toBeNull();
    expect(fetched!.id).toBe(created.userId);
    expect(fetched!.username).toBe("__proto__");
    expect(fetched!.role).toBe("admin");

    expect((await manager.verifyToken(created.token))?.id).toBe(created.userId);
    await expect(manager.addUser("__proto__")).rejects.toThrow(
      /already exists/i
    );

    const rotated = await manager.resetToken("__proto__");
    expect(rotated.userId).toBe(created.userId);
    expect(rotated.token).not.toBe(created.token);
    expect(await manager.verifyToken(created.token)).toBeNull();
    expect((await manager.verifyToken(rotated.token))?.id).toBe(created.userId);

    const afterReset = await manager.listUsers();
    expect(Object.getPrototypeOf(afterReset)).toBe(Object.prototype);
    expect(Object.hasOwn(afterReset, "__proto__")).toBe(true);

    await manager.removeUser("__proto__");
    expect(await manager.getUser("__proto__")).toBeNull();
    expect(await manager.verifyToken(rotated.token)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// removeUser
// ---------------------------------------------------------------------------
describe("FileUserManager.removeUser", () => {
  it("removes an existing user", async () => {
    await manager.addUser("eve");
    await manager.removeUser("eve");
    const user = await manager.getUser("eve");
    expect(user).toBeNull();
  });

  it("throws when the user does not exist", async () => {
    await expect(manager.removeUser("ghost")).rejects.toThrow(/not found/i);
  });
});

// ---------------------------------------------------------------------------
// resetToken
// ---------------------------------------------------------------------------
describe("FileUserManager.resetToken", () => {
  it("returns a new token for the user", async () => {
    const { token: oldToken } = await manager.addUser("frank");
    const result = await manager.resetToken("frank");
    expect(result.token).toBeTruthy();
    expect(result.token).not.toBe(oldToken);
  });

  it("preserves username, userId, and role", async () => {
    const created = await manager.addUser("grace", "admin");
    const reset = await manager.resetToken("grace");
    expect(reset.username).toBe("grace");
    expect(reset.userId).toBe(created.userId);
    expect(reset.role).toBe("admin");
  });

  it("throws when the user does not exist", async () => {
    await expect(manager.resetToken("nobody")).rejects.toThrow(/not found/i);
  });

  it("the new token is persisted", async () => {
    await manager.addUser("henry");
    const before = await manager.getUser("henry");
    const { token: newToken } = await manager.resetToken("henry");

    const manager2 = new FileUserManager(usersFilePath);
    const stored = await manager2.getUser("henry");
    expect(stored!.tokenHash).toBe(
      createHash("sha256").update(newToken).digest("hex")
    );
    expect(stored!.tokenHash).not.toBe(before!.tokenHash);
  });

  it("preserves the stored record's identity fields after reset", async () => {
    // resetToken rebuilds the record via { ...existing, ... }; assert the spread
    // is preserved so the stored user keeps its id/username/role (kills the
    // ObjectLiteral-emptying mutant that would wipe everything but the token).
    const created = await manager.addUser("iris", "admin");
    await manager.resetToken("iris");
    const stored = await manager.getUser("iris");
    expect(stored).not.toBeNull();
    expect(stored!.id).toBe(created.userId);
    expect(stored!.username).toBe("iris");
    expect(stored!.role).toBe("admin");
  });
});

// ---------------------------------------------------------------------------
// listUsers
// ---------------------------------------------------------------------------
describe("FileUserManager.listUsers", () => {
  it("returns an empty object when no users exist", async () => {
    const users = await manager.listUsers();
    expect(Object.keys(users)).toHaveLength(0);
  });

  it("returns all added users", async () => {
    const alice = await manager.addUser("alice");
    await manager.addUser("bob", "admin");
    const users = await manager.listUsers();
    expect(Object.keys(users).sort()).toEqual(["alice", "bob"]);
    expect(users["alice"]).toMatchObject({
      id: alice.userId,
      username: "alice",
      role: "user"
    });
    expect(users["bob"]).toMatchObject({ username: "bob", role: "admin" });
  });

  it("does not include removed users", async () => {
    await manager.addUser("ivan");
    await manager.removeUser("ivan");
    const users = await manager.listUsers();
    expect(users["ivan"]).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// getUser
// ---------------------------------------------------------------------------
describe("FileUserManager.getUser", () => {
  it("returns null for a non-existent user", async () => {
    expect(await manager.getUser("unknown")).toBeNull();
  });

  it("returns null (not a prototype value) for reserved usernames (#5)", async () => {
    // Regression: a bare index of `__proto__`/`constructor`/`toString` returned
    // an inherited Object.prototype value, bypassing the not-found guard and
    // later crashing on the non-UserRecord shape (HTTP 500).
    for (const name of [
      "__proto__",
      "constructor",
      "toString",
      "hasOwnProperty"
    ]) {
      expect(await manager.getUser(name)).toBeNull();
    }
  });

  it("returns the user record for an existing user", async () => {
    const { userId } = await manager.addUser("judy");
    const record = await manager.getUser("judy");
    expect(record).not.toBeNull();
    expect(record!.id).toBe(userId);
    expect(record!.username).toBe("judy");
    expect(record!.role).toBe("user");
  });

  it("user record stores tokenHash, not the raw token", async () => {
    const { token } = await manager.addUser("kim");
    const record = await manager.getUser("kim");
    expect(record!.tokenHash).not.toBe(token);
    expect(record!.tokenHash).toHaveLength(64); // SHA-256 hex
  });
});

// ---------------------------------------------------------------------------
// USERS_FILE environment variable
// ---------------------------------------------------------------------------
describe("USERS_FILE env var", () => {
  it("uses the path from USERS_FILE when no explicit path given", async () => {
    const envPath = join(tmpDir, "env-users.json");
    process.env["USERS_FILE"] = envPath;
    try {
      const m = new FileUserManager();
      await m.addUser("envuser");
      const raw = JSON.parse(await readFile(envPath, "utf8")) as {
        users: Record<string, unknown>;
      };
      expect(Object.keys(raw.users)).toEqual(["envuser"]);
    } finally {
      delete process.env["USERS_FILE"];
    }
  });
});

// ---------------------------------------------------------------------------
// verifyToken / getUserById
// ---------------------------------------------------------------------------
describe("FileUserManager.verifyToken", () => {
  it("returns the user a token was issued to", async () => {
    await manager.addUser("alice");
    const bob = await manager.addUser("bob", "admin");
    const user = await manager.verifyToken(bob.token);
    expect(user?.id).toBe(bob.userId);
    expect(user?.role).toBe("admin");
  });

  it("rejects an unknown, empty, or rotated token", async () => {
    const alice = await manager.addUser("alice");
    expect(await manager.verifyToken("not-a-token")).toBeNull();
    expect(await manager.verifyToken("")).toBeNull();
    const rotated = await manager.resetToken("alice");
    expect(await manager.verifyToken(alice.token)).toBeNull();
    expect((await manager.verifyToken(rotated.token))?.id).toBe(alice.userId);
  });

  it("rejects the token of a removed user", async () => {
    const alice = await manager.addUser("alice");
    await manager.removeUser("alice");
    expect(await manager.verifyToken(alice.token)).toBeNull();
  });

  it("rejects everything when the users file does not exist", async () => {
    expect(await manager.verifyToken("anything")).toBeNull();
  });
});

describe("FileUserManager.getUserById", () => {
  it("finds a user by id and returns null for an unknown id", async () => {
    const alice = await manager.addUser("alice");
    expect((await manager.getUserById(alice.userId))?.username).toBe("alice");
    expect(await manager.getUserById("user_nobody_00000000")).toBeNull();
  });
});

it("keeps Alice credentials and role readable while another manager rotates Bob", async () => {
  const alice = await manager.addUser("alice", "admin");
  await manager.addUser("bob");
  const reader = new FileUserManager(usersFilePath);
  let done = false;
  const writer = (async () => {
    try {
      for (let i = 0; i < 100; i++) {
        await manager.resetToken("bob");
      }
    } finally {
      done = true;
    }
  })();
  // Observe a write failure immediately while the reader loop finishes.
  const outcome = writer.then(() => null, (error: unknown) => error);
  try {
    do {
      expect((await reader.verifyToken(alice.token))?.id).toBe(alice.userId);
      expect((await reader.getUserById(alice.userId))?.role).toBe("admin");
    } while (!done);
  } finally {
    const error = await outcome;
    if (error) {
      throw error;
    }
  }
});

it.each(["EPERM", "EACCES"])("retries a transient Windows %s without losing users", async (code) => {
  const alice = await manager.addUser("alice", "admin");
  Object.defineProperty(process, "platform", { value: "win32", configurable: true });
  vi.mocked(rename).mockRejectedValueOnce(Object.assign(new Error("busy"), { code }));
  await manager.addUser("bob");
  expect((await manager.verifyToken(alice.token))?.role).toBe("admin");
  expect(await readdir(tmpDir)).toEqual(["users.json"]);
});

it.each([
  ["win32", "EPERM", 11],
  ["win32", "EIO", 1],
  ["linux", "EPERM", 1]
] as const)("preserves users after %s %s and bounds replacement attempts", async (platform, code, attempts) => {
  await manager.addUser("alice", "admin");
  const previous = await readFile(usersFilePath, "utf8");
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
  const failure = Object.assign(new Error("replacement failed"), { code });
  vi.mocked(rename).mockClear().mockRejectedValue(failure);
  await expect(manager.addUser("bob")).rejects.toBe(failure);
  expect(rename).toHaveBeenCalledTimes(attempts);
  expect(await readFile(usersFilePath, "utf8")).toBe(previous);
  expect(await readdir(tmpDir)).toEqual(["users.json"]);
});
