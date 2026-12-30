import { describe, expect, it, vi } from "vitest";
import { createDocumentFeed } from "@nodetool-ai/editor-kit/feed";
import {
  DocumentUnavailableError,
  DocumentValidationError
} from "@nodetool-ai/document-client";
import { EMPTY_DOCUMENT_HISTORY_SUMMARY } from "@nodetool-ai/protocol";
import {
  SYNC_PROTOCOL_HEADER,
  SYNC_PROTOCOL_VERSION
} from "@nodetool-ai/protocol/api-schemas/sync.js";
import { createServerHost, mapTrpcLiveError } from "../src/index.js";

const baseUrl = "https://editor.example/prefix/";
const request = {
  userId: "local-user",
  kind: "jsscript",
  id: "0123456789abcdef0123456789abcdef",
  scope: { projects: ["project"] }
} as const;
const snapshot = {
  kind: request.kind,
  id: request.id,
  projectId: "project",
  revision: 1,
  schemaVersion: 1,
  document: { code: "return input" },
  updatedAt: "2026-02-01T10:00:00Z",
  history: EMPTY_DOCUMENT_HISTORY_SUMMARY
};

type SnapshotReply = typeof snapshot & { baseRevision?: number; replayed?: boolean };

function reply(data: SnapshotReply): Response {
  return Response.json([{ result: { data } }]);
}

describe("createServerHost", () => {
  it("exposes the embedding host's scope and edit permissions", () => {
    const scope = {
      projectId: "project",
      userId: request.userId,
      readOnly: true
    };
    const host = createServerHost({ baseUrl, ...scope });
    expect(host).toMatchObject(scope);
    host.dispose();
  });

  it("releases a source that disposes the host during its initial notification", () => {
    const release = vi.fn();
    const host = createServerHost({
      baseUrl,
      subscribe(_kind, _id, receive) {
        receive(null);
        return release;
      }
    });
    const stop = host.documents.subscribe(
      request.kind,
      request.id,
      host.dispose
    );
    expect(release).toHaveBeenCalledOnce();
    stop();
    expect(release).toHaveBeenCalledOnce();
  });

  it("reuses a source even when the first event synchronously attaches a sibling", () => {
    const release = vi.fn();
    const sibling = vi.fn();
    let count = 0;
    const host = createServerHost({
      baseUrl,
      subscribe(_kind, _id, receive) {
        if (++count === 1) {
          receive(null);
        }
        return release;
      }
    });
    const stop = host.documents.subscribe(request.kind, request.id, () => {
      host.documents.subscribe(request.kind, request.id, sibling);
    });
    expect(count).toBe(1);
    stop();
    expect(release).not.toHaveBeenCalled();
    host.dispose();
    expect(release).toHaveBeenCalledOnce();
  });

  it("reports failed cleanup after releasing the other subscriptions", () => {
    const release = vi.fn();
    const reportError = vi.fn();
    const failure = new Error("Broken connection");
    const host = createServerHost({
      baseUrl,
      notify: { notify: vi.fn(), reportError },
      subscribe(kind) {
        if (kind === "workflow") {
          return () => {
            throw failure;
          };
        }
        return release;
      }
    });
    host.documents.subscribe("workflow", request.id, vi.fn());
    host.documents.subscribe(request.kind, request.id, vi.fn());
    host.dispose();
    expect(release).toHaveBeenCalledOnce();
    expect(reportError).toHaveBeenCalledWith(failure, expect.any(String));
  });

  it("uses the current token on every request and lets the server determine identity", async () => {
    let token = "first";
    const calls: { url: string; token: string | null; body: object }[] = [];
    const host = createServerHost({
      baseUrl,
      getToken: async () => token,
      fetch: async (url, init) => {
        const headers = new Headers(init?.headers);
        expect(headers.get(SYNC_PROTOCOL_HEADER)).toBe(
          String(SYNC_PROTOCOL_VERSION)
        );
        expect(init?.method).toBe("POST");
        calls.push({
          url: String(url),
          token: headers.get("Authorization"),
          body: JSON.parse(String(init?.body))
        });
        return reply(snapshot);
      }
    });
    const getSnapshot = host.documents.getSnapshot;
    await expect(getSnapshot(request)).resolves.toEqual(snapshot);
    token = "second";
    await expect(getSnapshot(request)).resolves.toEqual(snapshot);
    const expected = {
      url: baseUrl + "trpc/documents.live.getSnapshot?batch=1",
      body: { 0: { kind: request.kind, id: request.id, scope: request.scope } }
    };
    expect(calls).toEqual([
      { ...expected, token: "Bearer first" },
      { ...expected, token: "Bearer second" }
    ]);
    host.dispose();
  });

  it("uses the supplied feed once per key and releases only the removed subscriber", () => {
    const feed = createDocumentFeed();
    const subscribe = vi.fn(feed.subscribe);
    const host = createServerHost({ baseUrl, subscribe });
    const a = vi.fn();
    const b = vi.fn();
    const other = vi.fn();
    const release = host.documents.subscribe(request.kind, request.id, a);
    host.documents.subscribe(request.kind, request.id, b);
    host.documents.subscribe("workflow", request.id, other);
    expect(subscribe).toHaveBeenCalledTimes(2);
    const event = {
      kind: request.kind,
      id: request.id,
      baseRevision: 0,
      revision: 1
    };
    feed.publish(request.kind, request.id, event);
    release();
    release();
    feed.reconnect();
    expect(a.mock.calls).toEqual([[event]]);
    expect(b.mock.calls).toEqual([[event], [null]]);
    expect(other.mock.calls).toEqual([[null]]);
    host.dispose();
    host.dispose();
    expect(feed.has(request.kind, request.id)).toBe(false);
    expect(feed.has("workflow", request.id)).toBe(false);
    expect(() =>
      host.documents.subscribe(request.kind, request.id, a)
    ).toThrow();
  });

  it("starts one timer per standalone host and stops on last unsubscribe", () => {
    vi.useFakeTimers();
    const interval = vi.spyOn(globalThis, "setInterval");
    const host = createServerHost({ baseUrl });
    try {
      const callback = vi.fn();
      const a = host.documents.subscribe(request.kind, request.id, callback);
      const b = host.documents.subscribe(request.kind, request.id, callback);
      expect(vi.getTimerCount()).toBe(1);
      expect(interval.mock.results[0].value.hasRef()).toBe(false);
      a();
      vi.advanceTimersByTime(5000);
      expect(callback).toHaveBeenCalledExactlyOnceWith(null);
      b();
      expect(vi.getTimerCount()).toBe(0);
      host.documents.subscribe(request.kind, request.id, callback);
      host.dispose();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      interval.mockRestore();
      host.dispose();
      vi.useRealTimers();
    }
  });

  it("preserves binary patches and checkpoints across JSON transport", async () => {
    const bodies: object[] = [];
    const host = createServerHost({
      baseUrl,
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body))[0]);
        return reply({ ...snapshot, baseRevision: 0, replayed: false });
      }
    });
    const bytes = Uint8Array.from({ length: 250_003 }, (_, i) => i % 256);
    const encoded = Buffer.from(bytes).toString("base64");
    const mutationId = "22222222222222222222222222222222";
    await host.documents.commitPatch({
      ...request,
      mutationId,
      expectedRevision: 0,
      payloadFormat: "patch",
      forwardPayload: "forward",
      inversePayload: "inverse",
      fileBytes: bytes
    });
    await host.documents.checkpoint({
      ...request,
      materializedFileBytes: bytes
    });
    expect(bodies[0]).toMatchObject({ fileBytesBase64: encoded, mutationId });
    expect(bodies[0]).not.toHaveProperty("fileBytes");
    expect(bodies[1]).toMatchObject({ materializedFileBytesBase64: encoded });
    expect(bodies[1]).not.toHaveProperty("materializedFileBytes");
    host.dispose();
  });

  it("distinguishes server validation failures from retryable disconnects", async () => {
    const validation = mapTrpcLiveError(
      Object.assign(new Error("Missing contract"), {
        data: {
          code: "BAD_REQUEST",
          conflictCode: "missing_node_type_contract",
          failedIndex: 2,
          details: { metadata: { type: "nodetool.text.Text" } }
        }
      })
    );
    expect(validation).toBeInstanceOf(DocumentValidationError);
    expect(validation).toMatchObject({
      conflictCode: "missing_node_type_contract",
      failedIndex: 2,
      details: { metadata: { type: "nodetool.text.Text" } }
    });
    expect(mapTrpcLiveError(validation)).toBe(validation);
    expect(
      mapTrpcLiveError(
        Object.assign(new Error("Daemon offline"), {
          data: { code: "PRECONDITION_FAILED", apiCode: "SERVICE_UNAVAILABLE" }
        })
      )
    ).toBeInstanceOf(DocumentUnavailableError);
    const host = createServerHost({
      baseUrl,
      fetch: async () => {
        throw new TypeError("Network unavailable");
      }
    });
    await expect(host.documents.getSnapshot(request)).rejects.toBeInstanceOf(
      DocumentUnavailableError
    );
    host.dispose();
  });

  it("keeps notifications, errors and actions with their own host", () => {
    const first = createServerHost({ baseUrl });
    const second = createServerHost({ baseUrl });
    const received = vi.fn();
    const wrongHost = vi.fn();
    const release = first.onNotification(received);
    second.onNotification(wrongHost);
    const action = { label: "Retry", onClick: vi.fn() };
    first.notify.notify({
      severity: "warning",
      message: "No connection",
      action
    });
    first.notify.reportError(new Error("Network unavailable"), "Save");
    release();
    first.notify.notify({ severity: "success", message: "Saved" });
    expect(received.mock.calls).toEqual([
      [{ severity: "warning", message: "No connection", action }],
      [{ severity: "error", message: "Save: Network unavailable" }]
    ]);
    expect(wrongHost).not.toHaveBeenCalled();
    first.dispose();
    second.dispose();
  });
});
