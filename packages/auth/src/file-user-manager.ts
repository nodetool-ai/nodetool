/**
 * FileUserManager — file-based persistent user management.
 *
 * Stores users in a JSON file at `~/.config/nodetool/users.json` by default.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, writeFile, mkdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

export interface UserRecord {
  id: string;
  username: string;
  role: string;
  tokenHash: string;
  createdAt: string;
}

export interface UsersFile {
  version: string;
  users: Record<string, UserRecord>;
}

export interface CreateUserResult {
  username: string;
  userId: string;
  role: string;
  token: string;
  createdAt: string;
}

function defaultUsersFilePath(): string {
  const envPath = process.env.USERS_FILE;
  if (envPath) return envPath;
  const platform = process.platform;
  if (platform === "win32") {
    const appdata =
      process.env.APPDATA ?? join(homedir(), "AppData", "Roaming");
    return join(appdata, "nodetool", "users.json");
  }
  return join(homedir(), ".config", "nodetool", "users.json");
}

export class FileUserManager {
  private usersFile: string;
  /** Mutex to serialize concurrent read-modify-write operations. */
  private writeLock: Promise<void> = Promise.resolve();

  constructor(usersFile?: string) {
    this.usersFile = usersFile ?? defaultUsersFilePath();
  }

  /** Serialize write operations to prevent lost updates from concurrent access. */
  private async withLock<T>(fn: () => Promise<T>): Promise<T> {
    let release: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = this.writeLock;
    this.writeLock = next;
    await prev;
    try {
      return await fn();
    } finally {
      release!();
    }
  }

  private async load(): Promise<UsersFile> {
    try {
      // Stryker disable next-line StringLiteral: an empty/invalid encoding yields a
      // Buffer, which JSON.parse coerces via the default utf8 decoding, so "utf8"
      // and "" are byte-identical here (equivalent mutant).
      const data = await readFile(this.usersFile, "utf8");
      // SAFETY: this file has one writer — `save()` below, which serializes a
      // `UsersFile`. Rethrow parse and non-ENOENT I/O errors so a transient
      // failure or corrupted file never silently wipes existing users on save.
      return JSON.parse(data) as UsersFile;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return { version: "1.0", users: {} };
      }
      throw error;
    }
  }

  private async save(data: UsersFile): Promise<void> {
    // The file holds usernames, roles, and token hashes — keep it and its
    // directory owner-only. POSIX modes are ignored on Windows, which is fine.
    await mkdir(dirname(this.usersFile), { recursive: true, mode: 0o700 });
    const temporary = `${this.usersFile}.${randomBytes(16).toString("hex")}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(data, null, 2), {
        encoding: "utf8", mode: 0o600, flag: "wx"
      });
      for (let attempt = 0; ; attempt++) {
        try {
          await rename(temporary, this.usersFile);
          break;
        } catch (error) {
          // Windows can reject replacement while a reader holds the destination.
          // Keep the old file intact and bound retries for permanent failures.
          if (process.platform !== "win32" || attempt === 10 ||
              !(error instanceof Error) || !("code" in error) ||
              (error.code !== "EPERM" && error.code !== "EACCES")) {
            throw error;
          }
          await delay(10 * (attempt + 1));
        }
      }
    } finally {
      await rm(temporary, { force: true });
    }
  }

  private generateToken(): string {
    return randomBytes(32).toString("base64url");
  }

  private hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }

  private generateUserId(username: string): string {
    return `user_${username}_${randomBytes(4).toString("hex")}`;
  }

  async addUser(username: string, role = "user"): Promise<CreateUserResult> {
    return this.withLock(async () => {
      const data = await this.load();
      if (Object.hasOwn(data.users, username)) {
        throw new Error(`User '${username}' already exists`);
      }
      const token = this.generateToken();
      const userId = this.generateUserId(username);
      const createdAt = new Date().toISOString();
      Object.defineProperty(data.users, username, {
        value: {
          id: userId,
          username,
          role,
          tokenHash: this.hashToken(token),
          createdAt
        },
        writable: true,
        enumerable: true,
        configurable: true
      });
      await this.save(data);
      return { username, userId, role, token, createdAt };
    });
  }

  async removeUser(username: string): Promise<void> {
    return this.withLock(async () => {
      const data = await this.load();
      if (!Object.hasOwn(data.users, username)) {
        throw new Error(`User '${username}' not found`);
      }
      delete data.users[username];
      await this.save(data);
    });
  }

  async resetToken(username: string): Promise<CreateUserResult> {
    return this.withLock(async () => {
      const data = await this.load();
      const existing = Object.hasOwn(data.users, username)
        ? data.users[username]
        : undefined;
      if (!existing) {
        throw new Error(`User '${username}' not found`);
      }
      const token = this.generateToken();
      const createdAt = new Date().toISOString();
      Object.defineProperty(data.users, username, {
        value: {
          ...existing,
          tokenHash: this.hashToken(token),
          createdAt
        },
        writable: true,
        enumerable: true,
        configurable: true
      });
      await this.save(data);
      return {
        username,
        userId: existing.id,
        role: existing.role,
        token,
        createdAt
      };
    });
  }

  async listUsers(): Promise<Record<string, UserRecord>> {
    const data = await this.load();
    return data.users;
  }

  async getUser(username: string): Promise<UserRecord | null> {
    const data = await this.load();
    // Own-property check: a bare index of `__proto__`/`constructor`/`toString`
    // returns an inherited Object.prototype value (truthy), which bypasses the
    // not-found guard and later crashes on the non-UserRecord shape.
    return Object.hasOwn(data.users, username) ? data.users[username] : null;
  }

  async getUserById(userId: string): Promise<UserRecord | null> {
    const data = await this.load();
    return Object.values(data.users).find((u) => u.id === userId) ?? null;
  }

  /**
   * The user a bearer token belongs to, or null. Compares SHA-256 digests in
   * constant time, and checks every record so the timing does not reveal
   * which one matched.
   */
  async verifyToken(token: string): Promise<UserRecord | null> {
    if (!token) return null;
    const presented = Buffer.from(this.hashToken(token), "hex");
    const data = await this.load();
    let match: UserRecord | null = null;
    for (const record of Object.values(data.users)) {
      const stored = Buffer.from(record.tokenHash ?? "", "hex");
      if (
        stored.length === presented.length &&
        timingSafeEqual(stored, presented)
      ) {
        match = record;
      }
    }
    return match;
  }
}
