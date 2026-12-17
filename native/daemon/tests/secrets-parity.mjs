// The Node side of the secret parity cases of tst_daemon_secrets: the real
// packages encrypt, decrypt, write a row and read a row.
//   node secrets-parity.mjs encrypt-fernet <masterKey> <userId> <plaintext>
//   node secrets-parity.mjs encrypt-gcm <masterKey> <userId> <plaintext>
//   node secrets-parity.mjs decrypt-fernet <masterKey> <userId> <token>
//   SECRETS_MASTER_KEY=<key> node secrets-parity.mjs upsert <database> <userId> <name> <value>
//   SECRETS_MASTER_KEY=<key> node secrets-parity.mjs read <database> <userId> <name>
// Prints the result with no newline. `read` uses Secret.getDecryptedValue.
import { decryptFernet, encrypt, encryptFernet } from "@nodetool-ai/security-core";

const [mode, a, b, c, d] = process.argv.slice(2);
let out;
if (mode === "encrypt-fernet") {
  out = encryptFernet(a, b, c);
} else if (mode === "encrypt-gcm") {
  out = encrypt(a, b, c);
} else if (mode === "decrypt-fernet") {
  out = decryptFernet(a, b, c);
} else if (mode === "upsert" || mode === "read") {
  if (!process.env.SECRETS_MASTER_KEY) {
    throw new Error("SECRETS_MASTER_KEY must be set: this script never reads the keychain");
  }
  const { Secret, closeDb, initDb } = await import("@nodetool-ai/models");
  initDb(a);
  if (mode === "upsert") {
    await Secret.upsert({ userId: b, key: c, value: d });
    out = "ok";
  } else {
    const secret = await Secret.find(b, c);
    if (!secret) {
      throw new Error(`no secret ${c}`);
    }
    out = await secret.getDecryptedValue();
  }
  await closeDb();
} else {
  throw new Error(`unknown mode ${mode}`);
}
process.stdout.write(out);
