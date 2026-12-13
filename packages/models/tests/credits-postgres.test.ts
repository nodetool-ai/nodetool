import { expect, it, vi } from "vitest";
import {
  checkCredits,
  releaseCreditReservation,
  reservedSpendUsd
} from "../src/credits.js";
import { closeDb, getPostgresClient, initPostgresDb } from "../src/db.js";
import { PostgresJsMigrationAdapter } from "../src/migrations/db-adapter.js";
import { migrations } from "../src/migrations/versions.js";
import { startPostgresServer } from "./helpers/postgres-server.js";

it("serializes concurrent estimates on PostgreSQL even on the first subscription", async () => {
  const server = await startPostgresServer();
  vi.stubEnv("NODETOOL_SIGNUP_CREDITS", "0");
  try {
    await initPostgresDb(server.url);
    const sql = getPostgresClient();
    await sql`CREATE TABLE nodetool_predictions (user_id text, provider text, cost real)`;
    for (const name of [
      "create_credit_ledger_and_subscriptions",
      "create_credit_reservations"
    ]) {
      const migration = migrations.find((entry) => entry.name === name);
      if (!migration) throw new Error(`Missing migration ${name}`);
      const adapter = new PostgresJsMigrationAdapter(sql);
      try {
        await migration.up(adapter);
        await adapter.commit();
      } finally {
        await adapter.release();
      }
    }

    const keys = ["first", "second", "third"];
    const decisions = await Promise.all(
      keys.map((key) => checkCredits("user", 2, [], key))
    );
    expect(decisions.filter((decision) => decision.allowed)).toHaveLength(1);
    expect(await reservedSpendUsd("user")).toBe(2);
    const winner = keys[decisions.findIndex((decision) => decision.allowed)];
    await releaseCreditReservation("user", winner);
    expect((await checkCredits("user", 2, [], "next")).allowed).toBe(true);
  } finally {
    vi.unstubAllEnvs();
    await closeDb();
    await server.stop();
  }
}, 60_000);
