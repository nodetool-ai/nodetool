import test from "node:test";
import assert from "node:assert/strict";
import * as nodeCrypto from "node:crypto";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  pbkdf2Sync,
  randomInt,
  timingSafeEqual
} from "../host/crypto.mjs";

test("timingSafeEqual matches Node semantics and rejects mismatched lengths", () => {
  assert.equal(timingSafeEqual(Buffer.from("secret-1"), Buffer.from("secret-1")), true);
  assert.equal(timingSafeEqual(Buffer.from("secret-1"), Buffer.from("secret-2")), false);
  assert.throws(() => timingSafeEqual(Buffer.from("short"), Buffer.from("longer")), RangeError);
  assert.throws(() => timingSafeEqual("a", "a"), TypeError);
});

test("randomInt respects bounds and validates arguments", () => {
  for (let i = 0; i < 100; i++) {
    const v = randomInt(10);
    assert.ok(Number.isInteger(v) && v >= 0 && v < 10);
    const v2 = randomInt(-5, 5);
    assert.ok(Number.isInteger(v2) && v2 >= -5 && v2 < 5);
  }
  assert.throws(() => randomInt(5, 5), RangeError);
  assert.throws(() => randomInt(10, 5), RangeError);
});

test("pbkdf2Sync matches Node crypto across sha1, sha256, sha384, sha512", () => {
  for (const digest of ["sha1", "sha256", "sha384", "sha512"]) {
    const expected = nodeCrypto.pbkdf2Sync("passphrase", "salt-value", 1000, 32, digest);
    const actual = pbkdf2Sync("passphrase", "salt-value", 1000, 32, digest);
    assert.deepEqual(actual, expected, `pbkdf2Sync mismatch for ${digest}`);
  }
});

test("createCipheriv/createDecipheriv AES-128/192/256-CBC matches Node crypto (including streaming & no-padding)", () => {
  for (const [alg, keyLen] of [
    ["aes-128-cbc", 16],
    ["aes-192-cbc", 24],
    ["aes-256-cbc", 32]
  ]) {
    const key = nodeCrypto.randomBytes(keyLen);
    const iv = nodeCrypto.randomBytes(16);
    const plaintext = Buffer.from("Multi-chunk AES-CBC test payload covering multiple 16-byte blocks!", "utf8");

    // Encrypt in guest (multi-chunk) -> decrypt in Node
    const gc = createCipheriv(alg, key, iv);
    const ctGuest = Buffer.concat([
      gc.update(plaintext.subarray(0, 7)),
      gc.update(plaintext.subarray(7, 29)),
      gc.update(plaintext.subarray(29)),
      gc.final()
    ]);

    const nd = nodeCrypto.createDecipheriv(alg, key, iv);
    const ptNode = Buffer.concat([nd.update(ctGuest), nd.final()]);
    assert.deepEqual(ptNode, plaintext, `guest->node CBC mismatch for ${alg}`);

    // Encrypt in Node -> decrypt in guest (multi-chunk)
    const nc = nodeCrypto.createCipheriv(alg, key, iv);
    const ctNode = Buffer.concat([nc.update(plaintext), nc.final()]);
    assert.deepEqual(ctGuest, ctNode, `ciphertext mismatch for ${alg}`);

    const gd = createDecipheriv(alg, key, iv);
    const ptGuest = Buffer.concat([
      gd.update(ctNode.subarray(0, 5)),
      gd.update(ctNode.subarray(5, 33)),
      gd.update(ctNode.subarray(33)),
      gd.final()
    ]);
    assert.deepEqual(ptGuest, plaintext, `node->guest CBC mismatch for ${alg}`);

    // setAutoPadding(false) with exact block multiple
    const aligned = Buffer.alloc(32, 0x42);
    const gcNoPad = createCipheriv(alg, key, iv).setAutoPadding(false);
    const ctNoPad = Buffer.concat([gcNoPad.update(aligned), gcNoPad.final()]);
    const gdNoPad = createDecipheriv(alg, key, iv).setAutoPadding(false);
    const ptNoPad = Buffer.concat([gdNoPad.update(ctNoPad), gdNoPad.final()]);
    assert.deepEqual(ptNoPad, aligned);
  }
});

test("createCipheriv/createDecipheriv AES-128/192/256-GCM matches Node crypto (AAD, non-12B IV, tamper rejection)", () => {
  for (const [alg, keyLen] of [
    ["aes-128-gcm", 16],
    ["aes-192-gcm", 24],
    ["aes-256-gcm", 32]
  ]) {
    for (const ivLen of [12, 16]) {
      const key = nodeCrypto.randomBytes(keyLen);
      const iv = nodeCrypto.randomBytes(ivLen);
      const aad = Buffer.from("additional-authenticated-header");
      const plaintext = Buffer.from("Authenticated encryption payload with odd length 49!");

      // Encrypt in guest (streaming chunks)
      const gc = createCipheriv(alg, key, iv);
      gc.setAAD(aad);
      const ctGuest = Buffer.concat([
        gc.update(plaintext.subarray(0, 3)),
        gc.update(plaintext.subarray(3, 20)),
        gc.update(plaintext.subarray(20)),
        gc.final()
      ]);
      const tagGuest = gc.getAuthTag();

      // Verify against Node
      const nc = nodeCrypto.createCipheriv(alg, key, iv);
      nc.setAAD(aad);
      const ctNode = Buffer.concat([nc.update(plaintext), nc.final()]);
      const tagNode = nc.getAuthTag();

      assert.deepEqual(ctGuest, ctNode, `GCM ciphertext mismatch for ${alg} iv=${ivLen}`);
      assert.deepEqual(tagGuest, tagNode, `GCM tag mismatch for ${alg} iv=${ivLen}`);

      // Decrypt in guest
      const gd = createDecipheriv(alg, key, iv);
      gd.setAAD(aad);
      gd.setAuthTag(tagNode);
      const ptGuest = Buffer.concat([
        gd.update(ctNode.subarray(0, 11)),
        gd.update(ctNode.subarray(11)),
        gd.final()
      ]);
      assert.deepEqual(ptGuest, plaintext, `GCM decrypt mismatch for ${alg} iv=${ivLen}`);

      // Tampered ciphertext must fail authentication
      const tampered = Buffer.from(ctNode);
      tampered[0] ^= 0x01;
      const gdBad = createDecipheriv(alg, key, iv);
      gdBad.setAAD(aad);
      gdBad.setAuthTag(tagNode);
      gdBad.update(tampered);
      assert.throws(() => gdBad.final(), /authenticate/i);
    }
  }
});

test("createHash and createHmac continue to match Node crypto", () => {
  assert.equal(
    createHash("sha256").update("hello").digest("hex"),
    nodeCrypto.createHash("sha256").update("hello").digest("hex")
  );
  assert.equal(
    createHmac("sha512", "k").update("msg").digest("hex"),
    nodeCrypto.createHmac("sha512", "k").update("msg").digest("hex")
  );
});
