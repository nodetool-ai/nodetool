import { setTimeout as sleep } from "node:timers/promises";

import { afterEach, describe, expect, it } from "vitest";

import {
  ClientErrorCode,
  DaemonCapability,
  DaemonClient,
  DaemonError,
  FrameType,
  boundsAfterWelcome,
  encodeFrame,
  type ChangeEvent,
  type ConnectOptions
} from "../src/index.js";
import { startFakeDaemon, type FakeConnection, type FakeDaemon, type FakeOptions } from "./fake-daemon.js";

const fakes: FakeDaemon[] = [];
const clients: DaemonClient[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  await Promise.all(fakes.splice(0).map((fake) => fake.close()));
});

async function fake(options: FakeOptions = {}): Promise<FakeDaemon> {
  const daemon = await startFakeDaemon({
    capabilities: [DaemonCapability.rowsRead, DaemonCapability.changes],
    ...options
  });
  fakes.push(daemon);
  return daemon;
}

async function connect(daemon: FakeDaemon, options: Partial<ConnectOptions> = {}): Promise<DaemonClient> {
  const client = await DaemonClient.connect({
    dataDir: daemon.dataDir,
    identity: { kind: "trusted", name: "sub-test" },
    start: false,
    ...options
  });
  clients.push(client);
  return client;
}

async function until(check: () => boolean, ms = 2000): Promise<void> {
  const end = performance.now() + ms;
  while (!check()) {
    if (performance.now() > end) {
      throw new Error("condition not reached");
    }
    await sleep(5);
  }
}

function sendEventFrame(connection: FakeConnection, header: Record<string, unknown>): void {
  connection.reply(header, new Uint8Array(), FrameType.event);
}

describe("DaemonClient change-feed subscriptions", () => {
  it("delivers EventFrame events, advances cursor on marks, and unsubscribes cleanly", async () => {
    const seenSub: Record<string, unknown>[] = [];
    const seenUnsub: Record<string, unknown>[] = [];
    const daemon = await fake({
      onRequest: (request, connection) => {
        if (request.method === "changes.subscribe") {
          seenSub.push(request.params);
          connection.respond(request.id, { sub: 7, epoch: "ep-1", head: 10, resync: false });
          return;
        }
        if (request.method === "changes.unsubscribe") {
          seenUnsub.push(request.params);
          connection.respond(request.id, {});
        }
      }
    });
    const client = await connect(daemon, { want: [DaemonCapability.changes] });
    const received: ChangeEvent[] = [];
    const sub = await client.subscribe({
      kinds: ["timeline", "asset"],
      projectId: "p1",
      onEvent: (event) => received.push(event)
    });
    expect(seenSub[0]).toEqual({ kinds: ["timeline", "asset"], projectId: "p1" });
    expect(sub.cursor).toEqual({ epoch: "ep-1", seq: 10 });
    // Initial subscription without `since` delivers synthetic resync per kind (TSA12)
    expect(received.map((e) => ({ kind: e.kind, change: e.change }))).toEqual([
      { kind: "timeline", change: "resync" },
      { kind: "asset", change: "resync" }
    ]);
    received.length = 0;

    // Deliver a real event
    sendEventFrame(daemon.connections[0], {
      sub: 7,
      seq: 11,
      prev: 10,
      event: {
        kind: "timeline",
        id: "t1",
        projectId: "p1",
        change: "updated",
        revision: { updatedAt: "2026-12-10T12:00:00.000Z", schemaVersion: 7 },
        writerInstance: "a".repeat(32),
        ownerId: "1",
        ops: [{ tool: "trim", input: { id: "c1" } }]
      }
    });
    await until(() => received.length === 1);
    expect(received[0]).toEqual({
      kind: "timeline",
      id: "t1",
      projectId: "p1",
      change: "updated",
      revision: { updatedAt: "2026-12-10T12:00:00.000Z", schemaVersion: 7 },
      writerInstance: "a".repeat(32),
      ownerId: "1",
      ops: [{ tool: "trim", input: { id: "c1" } }]
    });
    expect(sub.cursor).toEqual({ epoch: "ep-1", seq: 11 });

    // Deliver a mark (event: null): moves cursor without calling onEvent
    sendEventFrame(daemon.connections[0], { sub: 7, seq: 15, prev: 11, event: null });
    await until(() => sub.cursor?.seq === 15);
    expect(received).toHaveLength(1);

    // Next event chains from the mark seq 15
    sendEventFrame(daemon.connections[0], {
      sub: 7,
      seq: 16,
      prev: 15,
      event: {
        kind: "asset",
        id: "a1",
        projectId: "p1",
        change: "created",
        revision: null,
        writerInstance: "b".repeat(32),
        ownerId: "1"
      }
    });
    await until(() => received.length === 2);
    expect(sub.cursor).toEqual({ epoch: "ep-1", seq: 16 });

    // Unsubscribe is idempotent and stops further delivery
    await sub.unsubscribe();
    await sub.unsubscribe();
    expect(seenUnsub).toEqual([{ sub: 7 }]);
    sendEventFrame(daemon.connections[0], {
      sub: 7,
      seq: 17,
      prev: 16,
      event: {
        kind: "asset",
        id: "a2",
        projectId: "p1",
        change: "deleted",
        revision: null,
        writerInstance: "b".repeat(32),
        ownerId: "1"
      }
    });
    await sleep(30);
    expect(received).toHaveLength(2);
  });

  it("handles replay from since and same-chunk Response + EventFrame without prev mismatch", async () => {
    const daemon = await fake({
      onRequest: (request, connection) => {
        if (request.method === "changes.subscribe") {
          // Send subscribe response and the first replayed event in ONE write!
          const resp = encodeFrame(
            {
              type: FrameType.response,
              header: { id: request.id, ok: true, result: { sub: 3, epoch: "ep-1", head: 6, resync: false } },
              payload: new Uint8Array()
            },
            boundsAfterWelcome()
          );
          const ev = encodeFrame(
            {
              type: FrameType.event,
              header: {
                sub: 3,
                seq: 6,
                prev: 5,
                event: {
                  kind: "script",
                  id: "s1",
                  projectId: null,
                  change: "updated",
                  revision: null,
                  writerInstance: "w",
                  ownerId: "1"
                }
              },
              payload: new Uint8Array()
            },
            boundsAfterWelcome()
          );
          connection.socket.write(Buffer.concat([resp, ev]));
        }
      }
    });
    const client = await connect(daemon);
    const received: ChangeEvent[] = [];
    const sub = await client.subscribe({
      kinds: ["script"],
      since: { epoch: "ep-1", seq: 5 },
      onEvent: (event) => received.push(event)
    });
    await until(() => received.length === 1);
    expect(received[0].id).toBe("s1");
    expect(sub.cursor).toEqual({ epoch: "ep-1", seq: 6 });
    expect(daemon.frames().filter((f) => f.type === FrameType.request && f.header.method === "changes.subscribe")).toHaveLength(1);
  });

  it("resubscribes from applied cursor when an EventFrame has a prev mismatch", async () => {
    const subscribeCalls: Record<string, unknown>[] = [];
    const unsubscribeCalls: Record<string, unknown>[] = [];
    let nextSub = 1;
    const daemon = await fake({
      onRequest: (request, connection) => {
        if (request.method === "changes.subscribe") {
          subscribeCalls.push(request.params);
          const assigned = nextSub++;
          connection.respond(request.id, { sub: assigned, epoch: "ep-1", head: 20, resync: false });
          return;
        }
        if (request.method === "changes.unsubscribe") {
          unsubscribeCalls.push(request.params);
          connection.respond(request.id, {});
        }
      }
    });
    const client = await connect(daemon);
    const received: ChangeEvent[] = [];
    const sub = await client.subscribe({
      kinds: ["workflow"],
      onEvent: (event) => received.push(event)
    });
    expect(sub.cursor).toEqual({ epoch: "ep-1", seq: 20 });
    // Initial subscription without `since` delivers synthetic resync (TSA12)
    expect(received).toHaveLength(1);
    expect(received[0].change).toBe("resync");
    received.length = 0;

    // Send out-of-sequence frame (prev: 21 !== applied 20)
    sendEventFrame(daemon.connections[0], {
      sub: 1,
      seq: 22,
      prev: 21,
      event: {
        kind: "workflow",
        id: "w-skipped",
        projectId: null,
        change: "updated",
        revision: null,
        writerInstance: "w",
        ownerId: "1"
      }
    });
    await until(() => subscribeCalls.length === 2);
    expect(unsubscribeCalls).toEqual([{ sub: 1 }]);
    expect(subscribeCalls[1]).toEqual({ kinds: ["workflow"], since: { epoch: "ep-1", seq: 20 } });
    // Broken event was not delivered
    expect(received).toHaveLength(0);

    // Replayed event on new sub 2 starting from prev: 20 succeeds
    sendEventFrame(daemon.connections[0], {
      sub: 2,
      seq: 21,
      prev: 20,
      event: {
        kind: "workflow",
        id: "w-recovered",
        projectId: null,
        change: "updated",
        revision: null,
        writerInstance: "w",
        ownerId: "1"
      }
    });
    await until(() => received.length === 1);
    expect(received[0].id).toBe("w-recovered");
    expect(sub.cursor).toEqual({ epoch: "ep-1", seq: 21 });
  });

  it("automatically resubscribes on reconnect and emits synthetic resync when daemon answers resync: true", async () => {
    let epoch = "ep-1";
    let resyncNext = false;
    let head = 10;
    const subscribeCalls: Record<string, unknown>[] = [];
    const daemon = await fake({
      onRequest: (request, connection) => {
        if (request.method === "changes.subscribe") {
          subscribeCalls.push(request.params);
          connection.respond(request.id, { sub: subscribeCalls.length, epoch, head, resync: resyncNext });
        }
      }
    });
    const client = await connect(daemon);
    const received: ChangeEvent[] = [];
    const sub = await client.subscribe({
      kinds: ["timeline"],
      onEvent: (event) => received.push(event)
    });
    expect(sub.cursor).toEqual({ epoch: "ep-1", seq: 10 });
    // Initial subscription without `since` delivers synthetic resync (TSA12)
    expect(received).toHaveLength(1);
    expect(received[0].change).toBe("resync");
    received.length = 0;

    // Simulate daemon restart with new epoch -> resync: true (with ZERO pending RPC calls!)
    epoch = "ep-2";
    head = 3;
    resyncNext = true;
    daemon.connections[0].socket.destroy();

    await until(() => received.length === 1);
    expect(subscribeCalls[1]).toEqual({ kinds: ["timeline"], since: { epoch: "ep-1", seq: 10 } });
    expect(received[0]).toEqual({
      kind: "timeline",
      id: "",
      projectId: null,
      change: "resync",
      revision: null,
      writerInstance: "",
      ownerId: ""
    });
    expect(sub.cursor).toEqual({ epoch: "ep-2", seq: 3 });

    // New events on the new connection work from seq 3
    sendEventFrame(daemon.connections[1], {
      sub: 2,
      seq: 4,
      prev: 3,
      event: {
        kind: "timeline",
        id: "t-after-restart",
        projectId: null,
        change: "created",
        revision: null,
        writerInstance: "w",
        ownerId: "1"
      }
    });
    await until(() => received.length === 2);
    expect(received[1].id).toBe("t-after-restart");
    expect(sub.cursor).toEqual({ epoch: "ep-2", seq: 4 });
  });

  it("validates subscribe arguments locally", async () => {
    const daemon = await fake();
    const client = await connect(daemon);
    await expect(
      client.subscribe({ kinds: [""], onEvent: () => undefined })
    ).rejects.toMatchObject({ code: ClientErrorCode.validation });
    await expect(
      client.subscribe({ kinds: ["timeline"], since: { epoch: "ep", seq: -1 }, onEvent: () => undefined })
    ).rejects.toMatchObject({ code: ClientErrorCode.validation });
    expect(daemon.frames()).toHaveLength(0);
    await client.close();
    await expect(
      client.subscribe({ kinds: ["timeline"], onEvent: () => undefined })
    ).rejects.toBeInstanceOf(DaemonError);
  });

  it("TSA12: delivers initial synthetic resync when subscribing without since, but not when replaying from since", async () => {
    const daemon = await fake({
      onRequest: (request, connection) => {
        if (request.method === "changes.subscribe") {
          connection.respond(request.id, { sub: 11, epoch: "ep-1", head: 42, resync: false });
        }
      }
    });
    const client = await connect(daemon);

    // Without since -> initial resync delivered for each kind
    const noSinceEvents: ChangeEvent[] = [];
    const sub1 = await client.subscribe({
      kinds: ["script", "workflow"],
      projectId: "p1",
      onEvent: (event) => noSinceEvents.push(event)
    });
    expect(sub1.cursor).toEqual({ epoch: "ep-1", seq: 42 });
    expect(noSinceEvents).toEqual([
      { kind: "script", id: "", projectId: "p1", change: "resync", revision: null, writerInstance: "", ownerId: "" },
      { kind: "workflow", id: "", projectId: "p1", change: "resync", revision: null, writerInstance: "", ownerId: "" }
    ]);

    // With valid since -> daemon answers resync: false -> NO synthetic resync
    const withSinceEvents: ChangeEvent[] = [];
    const sub2 = await client.subscribe({
      kinds: ["script"],
      since: { epoch: "ep-1", seq: 40 },
      onEvent: (event) => withSinceEvents.push(event)
    });
    expect(sub2.cursor).toEqual({ epoch: "ep-1", seq: 40 });
    expect(withSinceEvents).toEqual([]);
  });
});
