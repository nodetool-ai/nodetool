import test from "node:test";
import assert from "node:assert/strict";
import * as nodeCrypto from "node:crypto";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  pbkdf2Sync,
  randomBytes,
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
  // ASTRA-F-GUEST-25: createHmac respects options.encoding for string keys.
  assert.equal(
    createHmac("sha256", "ff", { encoding: "hex" }).update("hi").digest("hex"),
    nodeCrypto.createHmac("sha256", "ff", { encoding: "hex" }).update("hi").digest("hex")
  );
});

test("ASTRA-F-GUEST-1: CBC isolates caller-owned Buffers mutated after update()", () => {
  const key = nodeCrypto.randomBytes(16);
  const iv = nodeCrypto.randomBytes(16);
  const ivCopy = Buffer.from(iv);

  const gc = createCipheriv("aes-128-cbc", key, iv);
  iv.fill(0x00); // mutate IV immediately after construction

  const chunk = Buffer.from("abc");
  const u1 = gc.update(chunk);
  chunk.fill(0x5a); // mutate pending plaintext buffer immediately after update()
  const f1 = gc.final();
  const guestCt = Buffer.concat([u1, f1]);

  const nc = nodeCrypto.createCipheriv("aes-128-cbc", key, ivCopy);
  const nodeCt = Buffer.concat([nc.update(Buffer.from("abc")), nc.final()]);
  assert.deepEqual(guestCt, nodeCt);

  // Decrypt path: mutate ciphertext chunk after update()
  const gd = createDecipheriv("aes-128-cbc", key, ivCopy);
  const ctMut = Buffer.from(nodeCt);
  const d1 = gd.update(ctMut);
  ctMut.fill(0xff);
  const d2 = gd.final();
  assert.equal(Buffer.concat([d1, d2]).toString("utf8"), "abc");
});

test("ASTRA-F-GUEST-2: Cipher stateful output encoding preserves base64 and split UTF-8 across chunks", () => {
  const key = nodeCrypto.randomBytes(16);
  const iv = nodeCrypto.randomBytes(16);

  // 16 bytes of CBC plaintext -> 32 bytes ciphertext across update() + final()
  const plain16 = Buffer.from("0123456789abcdef", "utf8");
  const gc = createCipheriv("aes-128-cbc", key, iv);
  const b64Guest = gc.update(plain16, undefined, "base64") + gc.final("base64");
  const nc = nodeCrypto.createCipheriv("aes-128-cbc", key, iv);
  const b64Node = nc.update(plain16, undefined, "base64") + nc.final("base64");
  assert.equal(b64Guest, b64Node);
  assert.equal(Buffer.from(b64Guest, "base64").length, 32);

  // Split multibyte UTF-8 ("café 😀") across GCM decryption update() chunks
  const gcmIv = nodeCrypto.randomBytes(12);
  const text = "café 😀!";
  const textBytes = Buffer.from(text, "utf8");
  const gcmEnc = createCipheriv("aes-128-gcm", key, gcmIv);
  const ct = Buffer.concat([gcmEnc.update(textBytes), gcmEnc.final()]);
  const tag = gcmEnc.getAuthTag();

  const gcmDec = createDecipheriv("aes-128-gcm", key, gcmIv);
  gcmDec.setAuthTag(tag);
  let out = "";
  for (let i = 0; i < ct.length; i++) {
    out += gcmDec.update(ct.subarray(i, i + 1), undefined, "utf8");
  }
  out += gcmDec.final("utf8");
  assert.equal(out, text);
});

test("ASTRA-F-GUEST-3: GCM isolates mutable AAD, ciphertext, and authTag Buffers", () => {
  const key = nodeCrypto.randomBytes(16);
  const iv = nodeCrypto.randomBytes(12);
  const origAad = Buffer.from("hdr-7");
  const origPt = Buffer.from("short-pt");

  const nc = nodeCrypto.createCipheriv("aes-128-gcm", key, iv);
  nc.setAAD(origAad);
  const expectedCt = Buffer.concat([nc.update(origPt), nc.final()]);
  const expectedTag = nc.getAuthTag();

  // Encrypt with mutated AAD
  const aadBuf = Buffer.from(origAad);
  const gc = createCipheriv("aes-128-gcm", key, iv);
  gc.setAAD(aadBuf);
  aadBuf.fill(0x21);
  const guestCt = Buffer.concat([gc.update(origPt), gc.final()]);
  assert.deepEqual(guestCt, expectedCt);
  assert.deepEqual(gc.getAuthTag(), expectedTag);

  // Decrypt with mutated AAD, ciphertext, and authTag buffers
  const decAad = Buffer.from(origAad);
  const decCt = Buffer.from(expectedCt);
  const decTag = Buffer.from(expectedTag);
  const gd = createDecipheriv("aes-128-gcm", key, iv);
  gd.setAAD(decAad);
  decAad.fill(0x00);
  gd.setAuthTag(decTag);
  decTag.fill(0x00);
  const pt1 = gd.update(decCt);
  decCt.fill(0x00);
  const pt2 = gd.final();
  assert.deepEqual(Buffer.concat([pt1, pt2]), origPt);
});

test("ASTRA-F-GUEST-26: randomInt callback throwing on success is only invoked once", () => {
  let calls = 0;
  let caught = null;
  const scheduled = [];
  const origQueueMicrotask = globalThis.queueMicrotask;
  globalThis.queueMicrotask = (fn) => scheduled.push(fn);
  try {
    randomInt(10, (err, value) => {
      calls += 1;
      assert.equal(err, null);
      assert.ok(Number.isInteger(value));
      throw new Error("user-callback-boom");
    });
    assert.equal(scheduled.length, 1);
    try {
      scheduled[0]();
    } catch (err) {
      caught = err;
    }
  } finally {
    globalThis.queueMicrotask = origQueueMicrotask;
  }
  assert.equal(calls, 1);
  assert.match(caught?.message ?? "", /user-callback-boom/);
});

test("ASTRA-F-GUEST-34: native randomBytes chunks requests larger than 65536 bytes", () => {
  const prevHost = globalThis.__host;
  const requestedSizes = [];
  globalThis.__host = {
    context: {
      randomBytes(n) {
        if (n > 65536) throw new RangeError("entropy request exceeds 65536 bytes");
        requestedSizes.push(n);
        return new Uint8Array(n).fill(0xab);
      }
    }
  };
  try {
    const big = randomBytes(65537);
    assert.equal(big.length, 65537);
    assert.deepEqual(requestedSizes, [65536, 1]);
    assert.equal(big[0], 0xab);
    assert.equal(big[65536], 0xab);
  } finally {
    globalThis.__host = prevHost;
  }
});
