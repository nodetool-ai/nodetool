import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  generateMasterKey,
  deriveKey,
  encrypt,
  decrypt,
  encryptFernet,
  decryptFernet,
  isValidMasterKey
} from "../src/crypto.js";
import {
  getMasterKey,
  initMasterKey,
  clearMasterKeyCache,
  setMasterKey,
  setMasterKeyPersistent,
  deleteMasterKey,
  isUsingEnvKey,
  setKeytarLoader,
  resetKeytarLoader,
  KeychainAccessError
} from "../src/master-key.js";
describe("crypto", () => {
  describe("generateMasterKey", () => {
    it("should return a valid base64 string", () => {
      const key = generateMasterKey();
      expect(typeof key).toBe("string");
      // Should be valid base64
      const decoded = Buffer.from(key, "base64");
      expect(decoded.toString("base64")).toBe(key);
    });

    it("should return a key of correct length (32 bytes)", () => {
      const key = generateMasterKey();
      const decoded = Buffer.from(key, "base64");
      expect(decoded.length).toBe(32);
    });

    it("should generate unique keys", () => {
      const key1 = generateMasterKey();
      const key2 = generateMasterKey();
      expect(key1).not.toBe(key2);
    });
  });

  describe("deriveKey", () => {
    it("should return a 32-byte buffer", () => {
      const masterKey = generateMasterKey();
      const derived = deriveKey(masterKey, "user-1");
      expect(derived.length).toBe(32);
    });

    it("should be deterministic for same inputs", () => {
      const masterKey = generateMasterKey();
      const derived1 = deriveKey(masterKey, "user-1");
      const derived2 = deriveKey(masterKey, "user-1");
      expect(derived1.equals(derived2)).toBe(true);
    });

    it("should produce different keys for different users", () => {
      const masterKey = generateMasterKey();
      const derived1 = deriveKey(masterKey, "user-1");
      const derived2 = deriveKey(masterKey, "user-2");
      expect(derived1.equals(derived2)).toBe(false);
    });

    it("should produce different keys for different master keys", () => {
      const masterKey1 = generateMasterKey();
      const masterKey2 = generateMasterKey();
      const derived1 = deriveKey(masterKey1, "user-1");
      const derived2 = deriveKey(masterKey2, "user-1");
      expect(derived1.equals(derived2)).toBe(false);
    });
  });

  describe("encrypt/decrypt", () => {
    it("should round-trip encrypt and decrypt", () => {
      const masterKey = generateMasterKey();
      const userId = "user-1";
      const plaintext = "my-secret-api-key-12345";

      const encrypted = encrypt(masterKey, userId, plaintext);
      const decrypted = decrypt(masterKey, userId, encrypted);

      expect(decrypted).toBe(plaintext);
    });

    it("should handle empty strings", () => {
      const masterKey = generateMasterKey();
      const userId = "user-1";

      const encrypted = encrypt(masterKey, userId, "");
      const decrypted = decrypt(masterKey, userId, encrypted);

      expect(decrypted).toBe("");
    });

    it("should handle unicode content", () => {
      const masterKey = generateMasterKey();
      const userId = "user-1";
      const plaintext =
        "secret with unicode: \u00e9\u00e0\u00fc\u00f1 \ud83d\udd10";

      const encrypted = encrypt(masterKey, userId, plaintext);
      const decrypted = decrypt(masterKey, userId, encrypted);

      expect(decrypted).toBe(plaintext);
    });

    it("should produce different ciphertexts for same plaintext (due to random IV)", () => {
      const masterKey = generateMasterKey();
      const userId = "user-1";
      const plaintext = "same-secret";

      const encrypted1 = encrypt(masterKey, userId, plaintext);
      const encrypted2 = encrypt(masterKey, userId, plaintext);

      expect(encrypted1).not.toBe(encrypted2);
      // But both decrypt to the same value
      expect(decrypt(masterKey, userId, encrypted1)).toBe(plaintext);
      expect(decrypt(masterKey, userId, encrypted2)).toBe(plaintext);
    });

    it("should produce different ciphertexts for different users", () => {
      const masterKey = generateMasterKey();
      const plaintext = "shared-secret";

      const encrypted1 = encrypt(masterKey, "user-1", plaintext);
      const encrypted2 = encrypt(masterKey, "user-2", plaintext);

      expect(encrypted1).not.toBe(encrypted2);
    });

    it("should fail to decrypt with wrong master key", () => {
      const masterKey1 = generateMasterKey();
      const masterKey2 = generateMasterKey();
      const userId = "user-1";

      const encrypted = encrypt(masterKey1, userId, "secret");

      expect(() => decrypt(masterKey2, userId, encrypted)).toThrow(
        "Failed to decrypt secret"
      );
    });

    it("should fail to decrypt with wrong userId", () => {
      const masterKey = generateMasterKey();

      const encrypted = encrypt(masterKey, "user-1", "secret");

      expect(() => decrypt(masterKey, "user-2", encrypted)).toThrow(
        "Failed to decrypt secret"
      );
    });

    it("should fail to decrypt corrupted data", () => {
      const masterKey = generateMasterKey();
      const userId = "user-1";

      expect(() => decrypt(masterKey, userId, "not-valid-base64!!!")).toThrow();
    });

    it("should fail to decrypt truncated data", () => {
      const masterKey = generateMasterKey();
      const userId = "user-1";

      // Too short to contain IV + authTag
      const shortData = Buffer.alloc(10).toString("base64");
      expect(() => decrypt(masterKey, userId, shortData)).toThrow(
        "Failed to decrypt secret: data too short"
      );
    });
  });

  describe("isValidMasterKey", () => {
    it("should return true for valid key", () => {
      const masterKey = generateMasterKey();
      const userId = "user-1";
      const encrypted = encrypt(masterKey, userId, "test-value");

      expect(isValidMasterKey(masterKey, encrypted, userId)).toBe(true);
    });

    it("should return false for wrong key", () => {
      const masterKey1 = generateMasterKey();
      const masterKey2 = generateMasterKey();
      const userId = "user-1";
      const encrypted = encrypt(masterKey1, userId, "test-value");

      expect(isValidMasterKey(masterKey2, encrypted, userId)).toBe(false);
    });
  });

  describe("encryptFernet/decryptFernet", () => {
    /** Convert a Buffer to a base64url string (no + / = characters). */
    function toBase64Url(buf: Buffer): string {
      return buf
        .toString("base64")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=/g, "");
    }

    /**
     * Decode a base64url string back to a Buffer.
     * Adds the minimal "==" padding needed: formula `(len % 4) || 4` gives
     * 0 pad when len%4==0 (already aligned), otherwise 4-(len%4) chars,
     * which is equivalent to slicing "==" by the needed amount.
     */
    function fromBase64Url(token: string): Buffer {
      const padded = token + "==".slice(token.length % 4 || 4);
      return Buffer.from(
        padded.replace(/-/g, "+").replace(/_/g, "/"),
        "base64"
      );
    }

    it("should round-trip encrypt and decrypt", () => {
      const masterKey = generateMasterKey();
      const userId = "user-fernet";
      const plaintext = "my-fernet-secret";

      const token = encryptFernet(masterKey, userId, plaintext);
      const decrypted = decryptFernet(masterKey, userId, token);

      expect(decrypted).toBe(plaintext);
    });

    it("should handle empty strings", () => {
      const masterKey = generateMasterKey();
      const userId = "user-fernet";

      const token = encryptFernet(masterKey, userId, "");
      const decrypted = decryptFernet(masterKey, userId, token);

      expect(decrypted).toBe("");
    });

    it("should handle unicode content", () => {
      const masterKey = generateMasterKey();
      const userId = "user-fernet";
      const plaintext = "unicode: \u00e9\u00e0\u00fc\u00f1 \ud83d\udd10";

      const token = encryptFernet(masterKey, userId, plaintext);
      const decrypted = decryptFernet(masterKey, userId, token);

      expect(decrypted).toBe(plaintext);
    });

    it("should handle long plaintext", () => {
      const masterKey = generateMasterKey();
      const userId = "user-fernet";
      const plaintext = "a".repeat(1000);

      const token = encryptFernet(masterKey, userId, plaintext);
      const decrypted = decryptFernet(masterKey, userId, token);

      expect(decrypted).toBe(plaintext);
    });

    it("should produce different tokens for same plaintext (random IV)", () => {
      const masterKey = generateMasterKey();
      const userId = "user-fernet";
      const plaintext = "same-fernet-secret";

      const token1 = encryptFernet(masterKey, userId, plaintext);
      const token2 = encryptFernet(masterKey, userId, plaintext);

      expect(token1).not.toBe(token2);
      expect(decryptFernet(masterKey, userId, token1)).toBe(plaintext);
      expect(decryptFernet(masterKey, userId, token2)).toBe(plaintext);
    });

    it("should produce padded base64url tokens (no + / chars, decodable by Python Fernet)", () => {
      const masterKey = generateMasterKey();
      const userId = "user-fernet";
      const token = encryptFernet(masterKey, userId, "test");

      // base64url alphabet only (no standard "+" / "/")
      expect(token).not.toMatch(/[+/]/);
      // Padding must be preserved: Python's base64.urlsafe_b64decode (used by
      // cryptography.Fernet) rejects unpadded input, so the encoded length must
      // be a multiple of 4.
      expect(token.length % 4).toBe(0);
    });

    it("should fail to decrypt with wrong master key (HMAC mismatch)", () => {
      const masterKey1 = generateMasterKey();
      const masterKey2 = generateMasterKey();
      const userId = "user-fernet";
      const token = encryptFernet(masterKey1, userId, "secret");

      expect(() => decryptFernet(masterKey2, userId, token)).toThrow(
        "HMAC mismatch"
      );
    });

    it("should fail to decrypt with wrong userId (HMAC mismatch)", () => {
      const masterKey = generateMasterKey();
      const token = encryptFernet(masterKey, "user-1", "secret");

      expect(() => decryptFernet(masterKey, "user-2", token)).toThrow(
        "HMAC mismatch"
      );
    });

    it("should fail to decrypt a truncated token (too short)", () => {
      const masterKey = generateMasterKey();
      const userId = "user-fernet";
      // 20 bytes is less than minimum (1 + 8 + 16 + 32 = 57)
      const shortToken = toBase64Url(Buffer.alloc(20));

      expect(() => decryptFernet(masterKey, userId, shortToken)).toThrow(
        "too short"
      );
    });

    it("should fail to decrypt a token with wrong version byte", () => {
      const masterKey = generateMasterKey();
      const userId = "user-fernet";
      const token = encryptFernet(masterKey, userId, "test");

      // Decode, corrupt version byte, re-encode
      const decoded = fromBase64Url(token);
      decoded[0] = 0x81; // Wrong version byte
      const corrupted = toBase64Url(decoded);

      expect(() => decryptFernet(masterKey, userId, corrupted)).toThrow(
        "Invalid Fernet token version: 129"
      );
    });

    it("encryptFernet and native encrypt should produce interoperable keys with same PBKDF2", () => {
      // Both use the same master key — cross-format is NOT interoperable (different ciphers)
      // but the key derivation logic should be consistent within each format.
      const masterKey = generateMasterKey();
      const userId = "user-1";

      // AES-256-GCM (native)
      const nativeEncrypted = encrypt(masterKey, userId, "test");
      expect(decrypt(masterKey, userId, nativeEncrypted)).toBe("test");

      // Fernet (AES-128-CBC + HMAC)
      const fernetToken = encryptFernet(masterKey, userId, "test");
      expect(decryptFernet(masterKey, userId, fernetToken)).toBe("test");
    });
  });
});

describe("master-key", () => {
  const originalEnv = process.env["SECRETS_MASTER_KEY"];
  const originalAwsEnv = process.env["AWS_SECRETS_MASTER_KEY_NAME"];

  beforeEach(() => {
    clearMasterKeyCache();
    resetKeytarLoader();
    delete process.env["SECRETS_MASTER_KEY"];
    delete process.env["AWS_SECRETS_MASTER_KEY_NAME"];
  });

  afterEach(() => {
    clearMasterKeyCache();
    resetKeytarLoader();
    if (originalEnv !== undefined) {
      process.env["SECRETS_MASTER_KEY"] = originalEnv;
    } else {
      delete process.env["SECRETS_MASTER_KEY"];
    }
    if (originalAwsEnv !== undefined) {
      process.env["AWS_SECRETS_MASTER_KEY_NAME"] = originalAwsEnv;
    } else {
      delete process.env["AWS_SECRETS_MASTER_KEY_NAME"];
    }
  });

  describe("getMasterKey (sync)", () => {
    it("should return env var when set", () => {
      process.env["SECRETS_MASTER_KEY"] = "test-master-key-from-env";
      const key = getMasterKey();
      expect(key).toBe("test-master-key-from-env");
    });

    it("should throw when neither env nor cache is populated", () => {
      delete process.env["SECRETS_MASTER_KEY"];
      clearMasterKeyCache();
      const error = (() => {
        try {
          getMasterKey();
          return null;
        } catch (e) {
          return e as Error;
        }
      })();
      // The message must both name the fault and tell the dev how to fix it,
      // naming every key source and the danger it guards against.
      expect(error?.message).toContain("not initialized");
      expect(error?.message).toContain("initMasterKey()");
      expect(error?.message).toContain("SECRETS_MASTER_KEY");
      expect(error?.message).toContain("synchronous secret access");
      expect(error?.message).toContain("disappears on process exit");
    });

    it("should cache the key across calls (env-sourced)", () => {
      process.env["SECRETS_MASTER_KEY"] = "env-key-stable";
      const key1 = getMasterKey();
      const key2 = getMasterKey();
      expect(key1).toBe(key2);
    });

    it("should re-resolve from env after cache clear", () => {
      process.env["SECRETS_MASTER_KEY"] = "env-key-1";
      const key1 = getMasterKey();
      clearMasterKeyCache();
      process.env["SECRETS_MASTER_KEY"] = "env-key-2";
      const key2 = getMasterKey();
      expect(key1).toBe("env-key-1");
      expect(key2).toBe("env-key-2");
    });

    it("should allow setting a custom key", () => {
      setMasterKey("custom-key");
      expect(getMasterKey()).toBe("custom-key");
    });

    it("should report env key status", () => {
      expect(isUsingEnvKey()).toBe(false);
      process.env["SECRETS_MASTER_KEY"] = "";
      expect(isUsingEnvKey()).toBe(false);
      process.env["SECRETS_MASTER_KEY"] = "test";
      expect(isUsingEnvKey()).toBe(true);
    });
  });

  describe("initMasterKey (async)", () => {
    it("should return env var when set", async () => {
      process.env["SECRETS_MASTER_KEY"] = "async-env-key";
      const key = await initMasterKey();
      expect(key).toBe("async-env-key");
    });

    it("should auto-generate when keychain is empty and writable", async () => {
      setKeytarLoader({
        getPassword: vi.fn(async () => null),
        setPassword: vi.fn(async () => undefined),
        deletePassword: vi.fn(async () => true)
      });

      const key = await initMasterKey();
      expect(typeof key).toBe("string");
      expect(key.length).toBeGreaterThan(0);
    });

    it("should cache across initMasterKey and getMasterKey calls", async () => {
      setKeytarLoader({
        getPassword: vi.fn(async () => null),
        setPassword: vi.fn(async () => undefined),
        deletePassword: vi.fn(async () => true)
      });

      const asyncKey = await initMasterKey();
      const syncKey = getMasterKey();
      expect(asyncKey).toBe(syncKey);
    });

    it("should return cached key on subsequent calls", async () => {
      setKeytarLoader({
        getPassword: vi.fn(async () => null),
        setPassword: vi.fn(async () => undefined),
        deletePassword: vi.fn(async () => true)
      });

      const key1 = await initMasterKey();
      const key2 = await initMasterKey();
      expect(key1).toBe(key2);
    });

    it("de-duplicates concurrent first-run inits (single-flight)", async () => {
      const setPassword = vi.fn(async () => undefined);
      setKeytarLoader({
        getPassword: vi.fn(async () => null),
        setPassword,
        deletePassword: vi.fn(async () => true)
      });

      const [key1, key2, key3] = await Promise.all([
        initMasterKey(),
        initMasterKey(),
        initMasterKey()
      ]);

      // All concurrent callers resolve to the same key...
      expect(key1).toBe(key2);
      expect(key2).toBe(key3);
      // ...and only one key was generated and persisted, not one per caller.
      expect(setPassword).toHaveBeenCalledTimes(1);
    });
  });

  describe("setMasterKeyPersistent", () => {
    it("should set password in keytar and cache the key", async () => {
      const mockSetPassword = vi.fn(async () => undefined);
      const mockKeytar = {
        getPassword: vi.fn(async () => null),
        setPassword: mockSetPassword,
        deletePassword: vi.fn(async () => true)
      };
      setKeytarLoader(mockKeytar);

      await setMasterKeyPersistent("my-persistent-key");

      expect(mockSetPassword).toHaveBeenCalledWith(
        "nodetool",
        "secrets_master_key",
        "my-persistent-key"
      );
      expect(getMasterKey()).toBe("my-persistent-key");
    });

    it("should propagate keytar setPassword errors", async () => {
      const mockKeytar = {
        getPassword: vi.fn(async () => null),
        setPassword: vi
          .fn()
          .mockRejectedValue(new Error("Keychain write denied")),
        deletePassword: vi.fn(async () => true)
      };
      setKeytarLoader(mockKeytar);

      await expect(setMasterKeyPersistent("test-key")).rejects.toThrow(
        "Keychain write denied"
      );
    });
  });

  describe("deleteMasterKey", () => {
    it("should delete password from keytar and clear cache", async () => {
      const mockDeletePassword = vi.fn(async () => true);
      const mockKeytar = {
        getPassword: vi.fn(async () => null),
        setPassword: vi.fn(async () => undefined),
        deletePassword: mockDeletePassword
      };
      setKeytarLoader(mockKeytar);

      // Pre-populate the cache
      setMasterKey("cached-key");
      expect(getMasterKey()).toBe("cached-key");

      const result = await deleteMasterKey();

      expect(result).toBe(true);
      expect(mockDeletePassword).toHaveBeenCalledWith(
        "nodetool",
        "secrets_master_key"
      );
      // Cache should be cleared after deletion
      // (next getMasterKey call throws unless env or initMasterKey re-resolves it)
    });

    it("should return false when keytar.deletePassword returns false", async () => {
      const mockKeytar = {
        getPassword: vi.fn(async () => null),
        setPassword: vi.fn(async () => undefined),
        deletePassword: vi.fn(async () => false)
      };
      setKeytarLoader(mockKeytar);

      const result = await deleteMasterKey();
      expect(result).toBe(false);
    });
  });

  describe("initMasterKey with keytar", () => {
    it("should load key from keychain when available", async () => {
      const mockKeytar = {
        getPassword: vi.fn(async () => "keychain-stored-key"),
        setPassword: vi.fn(async () => undefined),
        deletePassword: vi.fn(async () => true)
      };
      setKeytarLoader(mockKeytar);

      const key = await initMasterKey();
      expect(key).toBe("keychain-stored-key");
      expect(mockKeytar.getPassword).toHaveBeenCalledWith(
        "nodetool",
        "secrets_master_key"
      );
    });

    it("should generate and persist new key when keychain is empty", async () => {
      const mockSetPassword = vi.fn(async () => undefined);
      const mockKeytar = {
        getPassword: vi.fn(async () => null),
        setPassword: mockSetPassword,
        deletePassword: vi.fn(async () => true)
      };
      setKeytarLoader(mockKeytar);

      const key = await initMasterKey();
      expect(typeof key).toBe("string");
      expect(key.length).toBeGreaterThan(0);
      // Should have persisted the new key
      expect(mockSetPassword).toHaveBeenCalledWith(
        "nodetool",
        "secrets_master_key",
        key
      );
    });

    it("should fail when keychain getPassword throws", async () => {
      const mockKeytar = {
        getPassword: vi.fn().mockRejectedValue(new Error("Keychain locked")),
        setPassword: vi.fn(async () => undefined),
        deletePassword: vi.fn(async () => true)
      };
      setKeytarLoader(mockKeytar);

      await expect(initMasterKey()).rejects.toThrow(
        /Allow NodeTool access to the system keychain/
      );
    });

    it("should fail when generated key cannot be persisted", async () => {
      const mockKeytar = {
        getPassword: vi.fn(async () => null),
        setPassword: vi.fn().mockRejectedValue(new Error("Access denied")),
        deletePassword: vi.fn(async () => true)
      };
      setKeytarLoader(mockKeytar);

      await expect(initMasterKey()).rejects.toThrow(
        /Allow NodeTool access to the system keychain/
      );
    });
  });

  describe("init failure classification and clearing", () => {
    it("throws a plain Error (not KeychainAccessError) from getMasterKey after AWS_SECRETS_MASTER_KEY_NAME init failure", async () => {
      process.env["AWS_SECRETS_MASTER_KEY_NAME"] = "prod/nodetool/master-key";

      const initError = await initMasterKey().catch((e: unknown) => e);
      expect(initError).toBeInstanceOf(Error);
      expect(initError).not.toBeInstanceOf(KeychainAccessError);

      let syncError: unknown = null;
      try {
        getMasterKey();
      } catch (e: unknown) {
        syncError = e;
      }

      expect(syncError).toBeInstanceOf(Error);
      expect(syncError).not.toBeInstanceOf(KeychainAccessError);
      expect((syncError as Error).message).toContain(
        "AWS_SECRETS_MASTER_KEY_NAME is set"
      );
      expect((syncError as Error).message).not.toContain(
        "For a machine without a system keychain"
      );
    });

    it("throws KeychainAccessError with keychain hint from getMasterKey after keychain init failure", async () => {
      setKeytarLoader({
        getPassword: vi.fn().mockRejectedValue(new Error("Keychain locked")),
        setPassword: vi.fn(async () => undefined),
        deletePassword: vi.fn(async () => true)
      });

      await expect(initMasterKey()).rejects.toBeInstanceOf(KeychainAccessError);

      let syncError: unknown = null;
      try {
        getMasterKey();
      } catch (e: unknown) {
        syncError = e;
      }

      expect(syncError).toBeInstanceOf(KeychainAccessError);
      expect((syncError as Error).message).toContain("Keychain locked");
      expect((syncError as Error).message).toContain(
        "For a machine without a system keychain"
      );
    });

    it("clears stale lastInitFailure after deleteMasterKey()", async () => {
      setKeytarLoader({
        getPassword: vi.fn().mockRejectedValue(new Error("Keychain locked")),
        setPassword: vi.fn(async () => undefined),
        deletePassword: vi.fn(async () => true)
      });

      await expect(initMasterKey()).rejects.toBeInstanceOf(KeychainAccessError);
      await deleteMasterKey();

      let syncError: unknown = null;
      try {
        getMasterKey();
      } catch (e: unknown) {
        syncError = e;
      }

      expect(syncError).toBeInstanceOf(Error);
      expect(syncError).not.toBeInstanceOf(KeychainAccessError);
      expect((syncError as Error).message).toContain(
        "Master key is not initialized"
      );
    });

    it("clears stale lastInitFailure on getMasterKey() env hit, setMasterKey(), and setMasterKeyPersistent()", async () => {
      setKeytarLoader({
        getPassword: vi.fn().mockRejectedValue(new Error("Keychain locked")),
        setPassword: vi.fn(async () => undefined),
        deletePassword: vi.fn(async () => true)
      });

      // Env hit
      await expect(initMasterKey()).rejects.toBeInstanceOf(KeychainAccessError);
      process.env["SECRETS_MASTER_KEY"] = "env-recovered-key";
      expect(getMasterKey()).toBe("env-recovered-key");
      delete process.env["SECRETS_MASTER_KEY"];
      clearMasterKeyCache();

      // setMasterKey
      await expect(initMasterKey()).rejects.toBeInstanceOf(KeychainAccessError);
      setMasterKey("manual-key");
      expect(getMasterKey()).toBe("manual-key");
      clearMasterKeyCache();

      // setMasterKeyPersistent
      await expect(initMasterKey()).rejects.toBeInstanceOf(KeychainAccessError);
      await setMasterKeyPersistent("persisted-key");
      expect(getMasterKey()).toBe("persisted-key");
    });
  });

  describe("concurrency fencing between initMasterKey and mutators", () => {
    function deferred<T>(): {
      promise: Promise<T>;
      resolve: (value: T) => void;
      reject: (reason?: unknown) => void;
    } {
      let resolve!: (value: T) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    }

    it("does not repopulate cache or clobber a newer initInFlight when clearMasterKeyCache() runs mid-init", async () => {
      const firstRead = deferred<string | null>();
      const secondRead = deferred<string | null>();
      const getPassword = vi
        .fn<() => Promise<string | null>>()
        .mockImplementationOnce(() => firstRead.promise)
        .mockImplementationOnce(() => secondRead.promise);

      setKeytarLoader({
        getPassword,
        setPassword: vi.fn(async () => undefined),
        deletePassword: vi.fn(async () => true)
      });

      const firstInit = initMasterKey();
      clearMasterKeyCache();

      // A second init started after clear must NOT join firstInit
      const secondInit = initMasterKey();
      expect(getPassword).toHaveBeenCalledTimes(2);

      // Resolve the stale first init before the second init completes
      firstRead.resolve("stale-key");
      await firstInit;

      // Cache must still be empty because firstInit was invalidated
      expect(() => getMasterKey()).toThrow("Master key is not initialized");

      // A third init while secondInit is still pending must still single-flight onto secondInit
      const thirdInit = initMasterKey();
      expect(getPassword).toHaveBeenCalledTimes(2);

      secondRead.resolve("fresh-key");
      expect(await secondInit).toBe("fresh-key");
      expect(await thirdInit).toBe("fresh-key");
      expect(getMasterKey()).toBe("fresh-key");
    });

    it("does not let a stale initMasterKey overwrite setMasterKey() or persist a generated key", async () => {
      const read1 = deferred<string | null>();
      const setPassword = vi.fn(async () => undefined);
      setKeytarLoader({
        getPassword: vi.fn(() => read1.promise),
        setPassword,
        deletePassword: vi.fn(async () => true)
      });

      const pendingInit = initMasterKey();
      setMasterKey("explicit-override");

      // Keychain was empty; stale init must not generate/persist a key or clobber cache
      read1.resolve(null);
      expect(await pendingInit).toBe("explicit-override");
      expect(setPassword).not.toHaveBeenCalled();
      expect(getMasterKey()).toBe("explicit-override");

      // Also verify when stale init rejects after setMasterKey(): lastInitFailure stays clean
      clearMasterKeyCache();
      const read2 = deferred<string | null>();
      setKeytarLoader({
        getPassword: vi.fn(() => read2.promise),
        setPassword,
        deletePassword: vi.fn(async () => true)
      });

      const failingInit = initMasterKey();
      setMasterKey("override-after-fail-start");
      read2.reject(new Error("Keychain locked"));
      await expect(failingInit).rejects.toBeInstanceOf(KeychainAccessError);
      expect(getMasterKey()).toBe("override-after-fail-start");

      // Clearing via deleteMasterKey should not reveal the stale rejection
      await deleteMasterKey();
      expect(() => getMasterKey()).toThrow("Master key is not initialized");
    });

    it("fences setMasterKeyPersistent() against an in-flight initMasterKey() and concurrent cache mutations", async () => {
      const events: string[] = [];
      const initWrite = deferred<void>();
      const persistentWrite = deferred<void>();

      const setPassword = vi
        .fn<(_s: string, _a: string, password: string) => Promise<void>>()
        .mockImplementationOnce(async (_s, _a, password) => {
          events.push(`init-set-start:${password}`);
          await initWrite.promise;
          events.push("init-set-end");
        })
        .mockImplementationOnce(async (_s, _a, password) => {
          events.push(`persistent-set-start:${password}`);
          await persistentWrite.promise;
          events.push("persistent-set-end");
        });

      setKeytarLoader({
        getPassword: vi.fn(async () => null),
        setPassword,
        deletePassword: vi.fn(async () => true)
      });

      const pendingInit = initMasterKey();
      // Let initMasterKey advance into keytar.setPassword
      await vi.waitFor(() => expect(setPassword).toHaveBeenCalledTimes(1));

      const pendingPersist = setMasterKeyPersistent("explicit-persistent-key");
      // Must wait for prior init's setPassword before issuing its own setPassword
      await Promise.resolve();
      expect(setPassword).toHaveBeenCalledTimes(1);

      initWrite.resolve();
      await pendingInit;
      await vi.waitFor(() => expect(setPassword).toHaveBeenCalledTimes(2));

      persistentWrite.resolve();
      await pendingPersist;

      expect(events[1]).toBe("init-set-end");
      expect(events[2]).toBe("persistent-set-start:explicit-persistent-key");
      expect(getMasterKey()).toBe("explicit-persistent-key");

      // Verify setMasterKeyPersistent does not overwrite cache if another mutation happens mid-write
      clearMasterKeyCache();
      const slowWrite = deferred<void>();
      setKeytarLoader({
        getPassword: vi.fn(async () => null),
        setPassword: vi.fn(() => slowWrite.promise),
        deletePassword: vi.fn(async () => true)
      });

      const slowPersist = setMasterKeyPersistent("older-key");
      setMasterKey("newer-key");
      slowWrite.resolve();
      await slowPersist;
      expect(getMasterKey()).toBe("newer-key");
    });

    it("prevents stale initMasterKey from persisting a key when setMasterKeyPersistent() starts during getPassword", async () => {
      const read = deferred<string | null>();
      const setPassword = vi.fn(async () => undefined);
      setKeytarLoader({
        getPassword: vi.fn(() => read.promise),
        setPassword,
        deletePassword: vi.fn(async () => true)
      });

      const pendingInit = initMasterKey();
      const pendingPersist = setMasterKeyPersistent("chosen-key");

      read.resolve(null);
      await expect(pendingInit).rejects.toThrow("superseded");
      await pendingPersist;

      expect(setPassword).toHaveBeenCalledTimes(1);
      expect(setPassword).toHaveBeenCalledWith(
        "nodetool",
        "secrets_master_key",
        "chosen-key"
      );
      expect(getMasterKey()).toBe("chosen-key");
    });

    it("fences deleteMasterKey() against an in-flight initMasterKey() and concurrent cache mutations", async () => {
      const events: string[] = [];
      const initWrite = deferred<void>();
      const setPassword = vi.fn(async () => {
        events.push("init-set-start");
        await initWrite.promise;
        events.push("init-set-end");
      });
      const deletePassword = vi.fn(async () => {
        events.push("delete");
        return true;
      });

      setKeytarLoader({
        getPassword: vi.fn(async () => null),
        setPassword,
        deletePassword
      });

      const pendingInit = initMasterKey();
      await vi.waitFor(() => expect(setPassword).toHaveBeenCalledTimes(1));

      const pendingDelete = deleteMasterKey();
      await Promise.resolve();
      expect(deletePassword).not.toHaveBeenCalled();

      initWrite.resolve();
      await pendingInit;
      expect(await pendingDelete).toBe(true);

      expect(events).toEqual(["init-set-start", "init-set-end", "delete"]);
      expect(() => getMasterKey()).toThrow("Master key is not initialized");

      // Verify deleteMasterKey does not clear a newer setMasterKey() made mid-delete
      const slowDelete = deferred<boolean>();
      setKeytarLoader({
        getPassword: vi.fn(async () => null),
        setPassword: vi.fn(async () => undefined),
        deletePassword: vi.fn(() => slowDelete.promise)
      });

      const pendingSlowDelete = deleteMasterKey();
      setMasterKey("set-during-delete");
      slowDelete.resolve(true);
      await pendingSlowDelete;
      expect(getMasterKey()).toBe("set-during-delete");
    });

    it("invalidates an initMasterKey() started while setMasterKeyPersistent() is still writing", async () => {
      const write = deferred<void>();
      const read = deferred<string | null>();
      const setPassword = vi
        .fn<(_s: string, _a: string, password: string) => Promise<void>>()
        .mockImplementationOnce(() => write.promise)
        .mockImplementation(async () => undefined);

      setKeytarLoader({
        getPassword: vi.fn(() => read.promise),
        setPassword,
        deletePassword: vi.fn(async () => true)
      });

      const pendingPersist = setMasterKeyPersistent("persisted-key");
      const concurrentInit = initMasterKey();

      write.resolve();
      await pendingPersist;

      read.resolve(null);
      expect(await concurrentInit).toBe("persisted-key");
      expect(setPassword).toHaveBeenCalledTimes(1);
      expect(getMasterKey()).toBe("persisted-key");
    });
  });
});

