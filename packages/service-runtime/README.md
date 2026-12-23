# NodeTool service runtime preview

Run Node 22 or later. This workspace is private. No registry release is required to exercise it.
Run `node --test runtime.test.mjs`, then `node pack-test.mjs /absolute/path/to/timeline-document-service /temporary/output` on a build host with the native runtime libraries. This produces local tarballs and installs them offline for the current host.

Use `openDocument({file,kind,state})` with an immutable seed and a unique checkpoint path per project document. Omitting state selects an in-memory session. The handle exposes an authenticated endpoint. Keep its token private. Use `subscribe(endpoint,kind)` for a dedicated client. Call close on the client and await release on each handle. A second process can attach with an explicit trusted endpoint. Persistent sessions are shared across Qt and Node processes by default. In-memory sessions are local to one Node process. For daemon access, connectDaemon delegates to the existing daemon-client peer.

A save receipt covers the checkpoint only. Call saveToProject with endpoint, kind, authenticated userId from the server session, the matching full project row id, its original baseUpdatedAt, the acknowledged revision, and the project's daemon-store models. The host must bind the trusted endpoint to its own project row. The adapter sends the saved snapshot through the existing optimistic writer and rejects stale checkpoint revisions and missing row responses. A checkpoint and a project update are separate commits. Retain the dirty indicator on failure. Verify the writer integration against a live daemon before deployment.

Register the full intended draft through draftRegistration(daemon,draftId,kind).register(document) before accepting new asset references. Keep the same authenticated daemon connection open until the project save succeeds or the draft is discarded, then await release(). On disconnect suspend changes and create a fresh registration handle and register again on the new connection. The managed API below automates re-registration.

Never accept a project id, user id or service endpoint directly from untrusted tool input. A different checkpoint for the same seed is refused while the shared owner is running, including its idle grace period. For a persistent shared session use the following API in every process.

## Multiple processes

Use `openDocument({file,kind,state})` for local sessions. Handles for the same persistent document share a subscription per Node process. Use `openSharedDocument` for an independent subscription. Release the handle after closing editor subscriptions.
Monitor `disconnected` and reopen on unexpected disconnect. The first caller
may exit while a second continues editing. All clients must use protocol 2
and apply the mediaTracks delta. The checkpoint must be writable and unique.
This service does not start Node when called from Qt.

Use `openAssetDraft({daemon,draftId,kind,document,onError})` with a unique
draft identifier on the patched daemon client. Await `update(candidate)`
before publishing an edit. On reconnect the last accepted snapshot is
registered again. Stop editing while protection is unavailable and on any
recovery error. After an acknowledged save or explicit discard call
`release()`. Changes to a disconnected document have no deletion protection.
