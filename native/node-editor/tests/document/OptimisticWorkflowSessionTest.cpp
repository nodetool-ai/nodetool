#include "document/OptimisticWorkflowSession.h"
#include "document/WorkflowDocument.h"
#include "properties/CodeInference.h"

#include <nodetool/documents/documents.h>

#include <QCoreApplication>
#include <QJsonDocument>
#include <QJsonObject>
#include <QtTest>

#include <deque>
#include <functional>
#include <memory>
#include <string>
#include <vector>

using namespace nodetool;
using namespace nodetool::documents;
using namespace nodetool::node_editor;

namespace {

class InlineReceiver final : public Receiver {
public:
    void post(std::function<void()> fn) override {
        if (fn) fn();
    }
};

struct RecordedCall {
    std::string kind;
    std::string mutationId;
    std::string idSeed;
    std::int64_t expectedRevision = 0;
    std::string payloadJson;
    std::string groupId;
    std::optional<std::int64_t> targetSeq;
    std::string targetMutationId;
};

class ScriptedLiveDocuments final : public Documents {
public:
    bool supportsLiveOps() const noexcept override { return true; }

    Op<DocumentEnvelope> load(DocumentKind, std::string, Priority) override {
        return fail<DocumentEnvelope>(Errc::Unsupported, "unused");
    }
    Op<DocumentEnvelope> create(DocumentKind, Bytes) override {
        return fail<DocumentEnvelope>(Errc::Unsupported, "unused");
    }
    Op<SaveResult> save(SaveRequest) override {
        return fail<SaveResult>(Errc::Unsupported, "unused");
    }
    Op<void> remove(DocumentKind, std::string) override {
        return fail<void>(Errc::Unsupported, "unused");
    }
    Subscription watch(DocumentKind, std::string, std::shared_ptr<Receiver>,
                       std::function<void(const DocumentEvent&)>) override {
        return {};
    }
    std::string_view backend() const noexcept override { return "scripted-live"; }
    std::string_view instanceId() const noexcept override { return "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"; }
    DocumentGrants grants() const override { return {}; }
    void setProject(std::string) override {}
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point) override { return ShutdownStatus::Complete; }

    Op<LiveSnapshotResult> getSnapshot(std::string, std::string id, std::string) override {
        Completion<LiveSnapshotResult> c;
        auto op = c.operation();
        pendingSnapshots.push_back(std::move(c));
        (void)id;
        return op;
    }
    Op<LiveDeltasSinceResult> getDeltasSince(std::string, std::string, std::int64_t, std::string) override {
        Completion<LiveDeltasSinceResult> c;
        auto op = c.operation();
        pendingDeltas.push_back(std::move(c));
        return op;
    }
    Op<LiveMutationOutcome> applyOp(LiveApplyOpRequest req) override {
        calls.push_back({"op", req.mutationId, req.idSeed, req.expectedRevision, req.opJson, req.groupId, std::nullopt, {}});
        Completion<LiveMutationOutcome> c;
        auto op = c.operation();
        pendingMutations.push_back(std::move(c));
        return op;
    }
    Op<LiveMutationOutcome> applyBatch(LiveApplyBatchRequest req) override {
        calls.push_back({"batch", req.mutationId, req.idSeed, req.expectedRevision, req.opsJson, req.groupId, std::nullopt, {}});
        Completion<LiveMutationOutcome> c;
        auto op = c.operation();
        pendingMutations.push_back(std::move(c));
        return op;
    }
    Op<LiveMutationOutcome> undo(LiveUndoRequest req) override {
        calls.push_back({"undo", req.mutationId, {}, req.expectedRevision, {}, {}, req.targetSeq, req.targetMutationId});
        Completion<LiveMutationOutcome> c;
        auto op = c.operation();
        pendingMutations.push_back(std::move(c));
        return op;
    }
    Op<LiveMutationOutcome> redo(LiveUndoRequest req) override {
        calls.push_back({"redo", req.mutationId, {}, req.expectedRevision, {}, {}, req.targetSeq, req.targetMutationId});
        Completion<LiveMutationOutcome> c;
        auto op = c.operation();
        pendingMutations.push_back(std::move(c));
        return op;
    }
    Op<LiveCheckpointOutcome> checkpoint(LiveCheckpointRequest) override {
        Completion<LiveCheckpointOutcome> c;
        auto op = c.operation();
        pendingCheckpoints.push_back(std::move(c));
        return op;
    }

    std::vector<RecordedCall> calls;
    std::deque<Completion<LiveMutationOutcome>> pendingMutations;
    std::deque<Completion<LiveDeltasSinceResult>> pendingDeltas;
    std::deque<Completion<LiveSnapshotResult>> pendingSnapshots;
    std::deque<Completion<LiveCheckpointOutcome>> pendingCheckpoints;

protected:
    std::shared_ptr<Lane> codecLane() const override { return nullptr; }
    std::function<Op<SaveResult>(SaveRequest)> saver() const override { return {}; }

private:
    template<class T> static Op<T> fail(Errc code, std::string msg) {
        Completion<T> c;
        auto op = c.operation();
        c.complete(Error{code, std::move(msg), {}});
        return op;
    }
};

LiveSnapshotResult makeSnapshot(std::string docJson = R"({"id":"wf1","name":"Initial","graph":{"nodes":[],"edges":[]}})",
                                std::int64_t rev = 1) {
    LiveSnapshotResult snap;
    snap.kind = "workflow";
    snap.id = "wf1";
    snap.projectId = "personal:1";
    snap.documentJson = std::move(docJson);
    snap.revision = rev;
    snap.updatedAt = "2026-12-26T00:00:01Z";
    return snap;
}

std::string textContractJson() {
    return R"({"nodetool.constant.Text":{"properties":[{"name":"value","type":{"type":"str"},"default":""}],"outputs":[{"name":"output","type":{"type":"str"}}],"inline_fields":["value"],"input_fields":[],"supports_dynamic_inputs":false,"supports_dynamic_outputs":false,"allowed_dynamic_slot_types":[]}})";
}

std::string addNodeOp(const std::string& id, double x = 10, double y = 20) {
    return R"({"op":"addNode","node":{"id":")" + id +
           R"(","type":"nodetool.constant.Text","ui_properties":{"position":{"x":)" + std::to_string(x) +
           R"(,"y":)" + std::to_string(y) + R"(}},"data":{"value":"hi"}}})";
}

} // namespace

class OptimisticWorkflowSessionTest final : public QObject {
    Q_OBJECT

private slots:
    void singleInFlightAndGroupCoalescing() {
        auto receiver = std::make_shared<InlineReceiver>();
        auto docs = std::make_shared<ScriptedLiveDocuments>();
        std::int64_t clockMs = 1000;
        OptimisticWorkflowCallbacks cb;
        cb.nowMs = [&clockMs] { return clockMs; };

        OptimisticWorkflowSession session(receiver, std::move(cb));
        session.setDocuments(docs);
        session.open(makeSnapshot());

        // First op dispatches immediately as inFlight.
        const auto r1 = session.submitOp(addNodeOp("n1"), textContractJson(), "Add n1");
        QVERIFY2(r1.ok && r1.changed && r1.dispatched, r1.errorMessage.c_str());
        QCOMPARE(docs->calls.size(), std::size_t{1});
        QVERIFY(session.hasInFlight());
        QCOMPARE(session.pendingCount(), std::size_t{0});

        // Two distinct ungrouped edits remain separate pending entries (never collapsed!).
        clockMs += 50;
        QVERIFY(session.submitOp(addNodeOp("n2"), textContractJson(), "Add n2").ok);
        clockMs += 50;
        QVERIFY(session.submitOp(addNodeOp("n3"), textContractJson(), "Add n3").ok);
        QCOMPARE(docs->calls.size(), std::size_t{1});
        QCOMPARE(session.pendingCount(), std::size_t{2});

        // Two edits sharing non-empty groupId within 500 ms coalesce into one pending batch.
        const std::string move1 = R"({"op":"moveNodes","positions":{"n3":{"x":30,"y":40}}})";
        const std::string move2 = R"({"op":"moveNodes","positions":{"n3":{"x":50,"y":60}}})";
        clockMs += 20;
        QVERIFY(session.submitOp(move1, {}, "Move", "drag:n3").ok);
        clockMs += 100;
        QVERIFY(session.submitOp(move2, {}, "Move", "drag:n3").ok);
        QCOMPARE(session.pendingCount(), std::size_t{3}); // n2, n3, coalesced batch
    }

    void preserveIdSeedAcrossConflictRetry() {
        auto receiver = std::make_shared<InlineReceiver>();
        auto docs = std::make_shared<ScriptedLiveDocuments>();
        OptimisticWorkflowSession session(receiver);
        session.setDocuments(docs);
        session.open(makeSnapshot());

        const std::string seed = "11111111111111111111111111111111";
        const auto r1 = session.submitOp(addNodeOp("n1"), textContractJson(), "Add n1", {}, seed);
        QVERIFY2(r1.ok && r1.idSeed == seed, r1.errorMessage.c_str());
        QCOMPARE(docs->calls.size(), std::size_t{1});
        const std::string firstMutId = docs->calls[0].mutationId;
        QCOMPARE(docs->calls[0].idSeed, seed);

        // Server rejects with 409 revision_conflict.
        auto first = std::move(docs->pendingMutations.front());
        docs->pendingMutations.pop_front();
        first.complete(Error{Errc::Conflict, "stale", R"({"conflictCode":"revision_conflict","currentRevision":2})"});

        // Session enters single-flight catch-up; supply one contiguous remote delta (rev 1 -> 2).
        QCOMPARE(docs->pendingDeltas.size(), std::size_t{1});
        LiveDeltasSinceResult catchUp;
        catchUp.kind = "workflow";
        catchUp.id = "wf1";
        catchUp.currentRevision = 2;
        catchUp.updatedAt = "2026-12-26T00:00:02Z";
        LiveDeltaEntry entry;
        entry.baseRevision = 1;
        entry.revision = 2;
        entry.transitionType = "apply";
        entry.deltaJson = R"({"kind":"workflow","nodes":{"removed":[],"upserted":[{"id":"remote1","type":"nodetool.constant.Text","data":{}}]},"edges":{"removed":[],"upserted":[]},"links":{"removed":[],"upserted":[]},"meta":{"set":{},"unset":[]}})";
        catchUp.deltas.push_back(std::move(entry));
        auto d = std::move(docs->pendingDeltas.front());
        docs->pendingDeltas.pop_front();
        d.complete(std::move(catchUp));

        // Retried RPC must use expectedRevision=2, a FRESH mutationId, and the SAME idSeed!
        QCOMPARE(docs->calls.size(), std::size_t{2});
        QCOMPARE(docs->calls[1].expectedRevision, std::int64_t{2});
        QVERIFY(docs->calls[1].mutationId != firstMutId);
        QCOMPARE(docs->calls[1].idSeed, seed);
    }

    void earlyWsEchoAndRemoteUndoPreview() {
        auto receiver = std::make_shared<InlineReceiver>();
        auto docs = std::make_shared<ScriptedLiveDocuments>();
        OptimisticWorkflowSession session(receiver);
        session.setDocuments(docs);
        session.open(makeSnapshot());

        const auto r1 = session.submitOp(addNodeOp("n1"), textContractJson(), "Add n1");
        QVERIFY2(r1.ok, r1.errorMessage.c_str());
        QCOMPARE(docs->calls.size(), std::size_t{1});

        // Early WS self-echo settles inFlight before HTTP reply arrives.
        DocumentEvent echo;
        echo.kind = DocumentKind::Workflow;
        echo.id = "wf1";
        echo.event = ChangeEvent::Updated;
        echo.revision.rev = 2;
        echo.baseRevision = 1;
        echo.mutationId = docs->calls[0].mutationId;
        echo.deltaJson = r1.deltaJson;
        session.onRemoteEvent(echo);
        QCOMPARE(session.confirmedRevision(), std::int64_t{2});

        // Duplicate echo is ignored idempotently.
        session.onRemoteEvent(echo);
        QCOMPARE(session.confirmedRevision(), std::int64_t{2});

        // HTTP reply finishes cleanly without double-applying.
        LiveMutationOutcome outcome;
        outcome.kind = "workflow";
        outcome.id = "wf1";
        outcome.baseRevision = 1;
        outcome.revision = 2;
        outcome.deltaJson = r1.deltaJson;
        outcome.history.canUndo = true;
        outcome.history.undoDepth = 1;
        outcome.history.topUndoSeq = 1;
        auto m = std::move(docs->pendingMutations.front());
        docs->pendingMutations.pop_front();
        m.complete(std::move(outcome));
        QCOMPARE(session.confirmedRevision(), std::int64_t{2});
        QVERIFY(!session.hasInFlight());

        // Remote agent edit arrives contiguously (rev 2 -> 3).
        DocumentEvent remote;
        remote.kind = DocumentKind::Workflow;
        remote.id = "wf1";
        remote.event = ChangeEvent::Updated;
        remote.revision.rev = 3;
        remote.baseRevision = 2;
        remote.mutationId = "22222222222222222222222222222222";
        remote.deltaJson = R"({"kind":"workflow","nodes":{"removed":[],"upserted":[{"id":"agent1","type":"nodetool.constant.Text","data":{}}]},"edges":{"removed":[],"upserted":[]},"links":{"removed":[],"upserted":[]},"meta":{"set":{},"unset":[]}})";
        session.onRemoteEvent(remote);
        QCOMPARE(session.confirmedRevision(), std::int64_t{3});
        QVERIFY(session.optimisticSnapshotJson().find("agent1") != std::string::npos);

        // 0 ms optimistic Cmd+Z previews undoing the remote agent edit!
        const auto undone = session.undo();
        QVERIFY(undone.ok && undone.changed && undone.dispatched);
        QVERIFY(session.optimisticSnapshotJson().find("agent1") == std::string::npos);
        QCOMPARE(docs->calls.back().kind, std::string("undo"));

        // Unsent pending undo cancelled by redo (0 extra RPCs!).
        QVERIFY(session.submitOp(addNodeOp("local1"), textContractJson(), "Add local1").ok);
        const std::size_t callsBefore = docs->calls.size();
        const auto cancelPending = session.undo();
        QVERIFY(cancelPending.ok && cancelPending.changed && !cancelPending.dispatched);
        QCOMPARE(docs->calls.size(), callsBefore);
        const auto restorePending = session.redo();
        QVERIFY(restorePending.ok && restorePending.changed);
        QCOMPARE(docs->calls.size(), callsBefore);
    }

    void workflowDocumentLivePatchAndUndoDelegation() {
        auto receiver = std::make_shared<InlineReceiver>();
        auto docs = std::make_shared<ScriptedLiveDocuments>();
        WorkflowDocument doc;
        doc.setNodeMetadata(QJsonArray{QJsonObject{
            {"node_type", "nodetool.constant.Text"},
            {"title", "Text"},
            {"properties", QJsonArray{QJsonObject{{"name", "value"}, {"type", QJsonObject{{"type", "str"}}}, {"default", ""}}}},
            {"outputs", QJsonArray{QJsonObject{{"name", "output"}, {"type", QJsonObject{{"type", "str"}}}}}},
            {"inline_fields", QJsonArray{"value"}},
            {"supports_dynamic_inputs", false},
            {"supports_dynamic_outputs", false},
        }});
        std::string lastDelta;
        OptimisticWorkflowSession session(receiver, {
            .onDocumentChanged = [&](std::string_view, std::string_view delta, bool full) {
                lastDelta = std::string(delta);
                if (!full && !delta.empty()) {
                    const auto res = doc.applyDeltaJson(delta);
                    QVERIFY2(res.ok, res.error.toUtf8().constData());
                }
            },
        });
        session.setDocuments(docs);
        session.open(makeSnapshot());
        doc.setLiveSession(&session);

        QVERIFY(doc.isLiveMode());
        const auto addRes = doc.applyCommand(QJsonDocument::fromJson(QByteArray::fromStdString(addNodeOp("liveN1"))).object());
        QVERIFY2(addRes.ok, addRes.error.toUtf8().constData());
        QVERIFY2(doc.typedNode(QStringLiteral("liveN1")) != nullptr,
                 qPrintable(QString("lastDelta=%1 opt=%2").arg(QString::fromStdString(lastDelta), QString::fromStdString(session.optimisticSnapshotJson()))));
        QCOMPARE(doc.undoStack()->count(), 0); // QUndoStack untouched in live mode!

        // In-place remote delta patches WorkflowDocument directly by node ID.
        const auto err = doc.applyDeltaJson(
            R"({"kind":"workflow","nodes":{"removed":[],"upserted":[{"id":"remoteN2","type":"nodetool.constant.Text","data":{"value":"ok"}}]},"edges":{"removed":[],"upserted":[]},"links":{"removed":[],"upserted":[]},"meta":{"set":{"name":"Renamed"},"unset":[]}})");
        QVERIFY(err.ok);
        QVERIFY(doc.typedNode(QStringLiteral("remoteN2")) != nullptr);
        QCOMPARE(doc.workflowName(), QStringLiteral("Renamed"));
    }

    void codeInferenceRunsWithoutQJsEngine() {
        QJsonObject node{
            {"id", "code"},
            {"type", "nodetool.code.Code"},
            {"data", QJsonObject{{"code", "return {out: inputs.alpha, other: inputs['beta-1']};"}}},
        };
        const auto inferred = withInferredCodePorts(node);
        const auto inputs = inferred.value(QStringLiteral("dynamic_properties")).toObject();
        const auto outputs = inferred.value(QStringLiteral("dynamic_outputs")).toObject();
        QVERIFY(inputs.contains(QStringLiteral("alpha")));
        QVERIFY(inputs.contains(QStringLiteral("beta-1")));
        QVERIFY(outputs.contains(QStringLiteral("out")));
        QVERIFY(outputs.contains(QStringLiteral("other")));
    }

    void offlineRetriesRetainEditAndIdSeed() {
        // CPP-80: exhausted network retries keep inFlight_ and optimistic edit intact.
        auto receiver = std::make_shared<InlineReceiver>();
        auto docs = std::make_shared<ScriptedLiveDocuments>();
        std::string lastConflict;
        OptimisticWorkflowSession session(receiver, {
            .onConflict = [&](std::string_view code, std::string_view) { lastConflict = std::string(code); },
        });
        session.setDocuments(docs);
        session.open(makeSnapshot());
        const std::string seed = "33333333333333333333333333333333";
        const auto r1 = session.submitOp(addNodeOp("keepMe"), textContractJson(), "Add", {}, seed);
        QVERIFY(r1.ok);
        for (int i = 0; i <= OptimisticWorkflowSession::kMaxNetworkRetries; ++i) {
            auto m = std::move(docs->pendingMutations.front());
            docs->pendingMutations.pop_front();
            m.complete(Error{Errc::Offline, "offline", {}, /*retryable=*/true});
        }
        QCOMPARE(lastConflict, std::string("network_error"));
        QVERIFY(session.hasInFlight());
        QVERIFY(session.hasSyncError());
        QVERIFY(session.optimisticSnapshotJson().find("keepMe") != std::string::npos);
        // Same mutationId and idSeed across retries.
        for (const auto& c : docs->calls) {
            QCOMPARE(c.mutationId, r1.mutationId);
            QCOMPARE(c.idSeed, seed);
        }
    }

    void failedCatchUpPreservesRetryAndRejectsStaleSnapshot() {
        // CPP-81 & CPP-82: failed snapshot recovery preserves retryInFlightAfterCatchUp_,
        // and delayed snapshots older than confirmedRevision are rejected.
        auto receiver = std::make_shared<InlineReceiver>();
        auto docs = std::make_shared<ScriptedLiveDocuments>();
        OptimisticWorkflowSession session(receiver);
        session.setDocuments(docs);
        session.open(makeSnapshot(R"({"id":"wf1","name":"Initial","graph":{"nodes":[],"edges":[]}})", 10));

        const auto r1 = session.submitOp(addNodeOp("n1"), textContractJson(), "Add n1");
        QVERIFY(r1.ok);
        auto m = std::move(docs->pendingMutations.front());
        docs->pendingMutations.pop_front();
        m.complete(Error{Errc::Conflict, "stale", R"({"conflictCode":"revision_conflict","currentRevision":11})"});
        QCOMPARE(docs->pendingDeltas.size(), std::size_t{1});
        auto d1 = std::move(docs->pendingDeltas.front());
        docs->pendingDeltas.pop_front();
        d1.complete(Error{Errc::Offline, "down", {}, true});
        QCOMPARE(docs->pendingSnapshots.size(), std::size_t{1});
        auto s1 = std::move(docs->pendingSnapshots.front());
        docs->pendingSnapshots.pop_front();
        s1.complete(Error{Errc::Offline, "down", {}, true});
        QVERIFY(session.hasInFlight());
        QVERIFY(session.hasSyncError());

        // Subsequent retry recovers and rotates mutationId.
        session.retryNow();
        QCOMPARE(docs->pendingDeltas.size(), std::size_t{1});
        LiveDeltasSinceResult empty;
        empty.currentRevision = 10;
        auto d2 = std::move(docs->pendingDeltas.front());
        docs->pendingDeltas.pop_front();
        d2.complete(std::move(empty));
        QCOMPARE(docs->calls.size(), std::size_t{2});
        QVERIFY(docs->calls[1].mutationId != r1.mutationId);
        QCOMPARE(docs->calls[1].idSeed, r1.idSeed);
    }

    void remoteDeleteStopsFurtherEdits() {
        // CPP-147: ChangeEvent::Deleted marks session deleted and refuses new mutations.
        auto receiver = std::make_shared<InlineReceiver>();
        auto docs = std::make_shared<ScriptedLiveDocuments>();
        std::string conflictCode;
        OptimisticWorkflowSession session(receiver, {
            .onConflict = [&](std::string_view code, std::string_view) { conflictCode = std::string(code); },
        });
        session.setDocuments(docs);
        session.open(makeSnapshot());
        DocumentEvent del;
        del.kind = DocumentKind::Workflow;
        del.id = "wf1";
        del.event = ChangeEvent::Deleted;
        session.onRemoteEvent(del);
        QVERIFY(session.isDeleted());
        QCOMPARE(conflictCode, std::string("deleted"));
        const auto after = session.submitOp(addNodeOp("nope"), textContractJson(), "Add");
        QVERIFY(!after.ok);
        QCOMPARE(after.errorCode, std::string("deleted"));
    }

    void workflowDocumentWeakSessionAndMetaDelta() {
        // CPP-155 & CPP-156: metadata deltas update typed fields, and destroyed session
        // never leaves a dangling pointer on WorkflowDocument.
        WorkflowDocument doc;
        QVERIFY(doc.load(QJsonObject{
            {"id", "wf1"}, {"name", "Old"}, {"tags", QJsonArray{"a"}},
            {"graph", QJsonObject{{"nodes", QJsonArray{}}, {"edges", QJsonArray{}}}}
        }).ok);
        const auto res = doc.applyDeltaJson(
            R"({"kind":"workflow","meta":{"set":{"tags":["b","c"]},"unset":["description"]}})");
        QVERIFY(res.ok);
        QCOMPARE(doc.snapshot().value("tags").toArray(), (QJsonArray{"b", "c"}));

        {
            auto receiver = std::make_shared<InlineReceiver>();
            auto docs = std::make_shared<ScriptedLiveDocuments>();
            OptimisticWorkflowSession ephemeral(receiver);
            ephemeral.setDocuments(docs);
            ephemeral.open(makeSnapshot());
            doc.setLiveSession(&ephemeral);
            QVERIFY(doc.isLiveMode());
        }
        QVERIFY(!doc.isLiveMode());
        QVERIFY(doc.liveSession() == nullptr);
    }

    void earlyWsEchoThenHttpFailureUnblocksQueueAndCheckpoints() {
        // ASTRA-NAT-APP-1: Early WS self-echo settles inFlight before HTTP fails.
        // The HTTP failure must release inFlight_, run catch-up, and allow subsequent
        // edits and checkpoints to complete instead of wedging the session.
        auto receiver = std::make_shared<InlineReceiver>();
        auto docs = std::make_shared<ScriptedLiveDocuments>();
        OptimisticWorkflowSession session(receiver);
        session.setDocuments(docs);
        session.open(makeSnapshot());

        const auto r1 = session.submitOp(addNodeOp("n1"), textContractJson(), "Add n1");
        QVERIFY2(r1.ok, r1.errorMessage.c_str());
        QCOMPARE(docs->calls.size(), std::size_t{1});

        DocumentEvent echo;
        echo.kind = DocumentKind::Workflow;
        echo.id = "wf1";
        echo.event = ChangeEvent::Updated;
        echo.revision.rev = 2;
        echo.baseRevision = 1;
        echo.mutationId = docs->calls[0].mutationId;
        echo.deltaJson = r1.deltaJson;
        session.onRemoteEvent(echo);
        QCOMPARE(session.confirmedRevision(), std::int64_t{2});

        // HTTP reply fails with a retryable timeout after feed confirmation.
        auto m1 = std::move(docs->pendingMutations.front());
        docs->pendingMutations.pop_front();
        m1.complete(nodetool::Error{nodetool::Errc::Timeout, "request timed out", {}, true});

        // Already-settled mutation must be released immediately without redundant retries.
        QVERIFY(!session.hasInFlight());
        QVERIFY(!session.hasSyncError());
        QCOMPARE(docs->calls.size(), std::size_t{1});
        QCOMPARE(docs->pendingDeltas.size(), std::size_t{1});

        // Enqueue a second edit and a checkpoint while catch-up is in flight.
        const auto r2 = session.submitOp(addNodeOp("n2"), textContractJson(), "Add n2");
        QVERIFY2(r2.ok, r2.errorMessage.c_str());

        bool checkpointDone = false;
        bool checkpointOk = false;
        auto cpTask = session.checkpoint("After recovery", "manual").then(
            receiver, [&](nodetool::Result<LiveCheckpointOutcome> res) {
                checkpointDone = true;
                checkpointOk = res.has_value();
            });

        // Catch-up finishes cleanly and pumps the second mutation.
        LiveDeltasSinceResult caughtUp;
        caughtUp.currentRevision = 2;
        caughtUp.history.canUndo = true;
        caughtUp.history.undoDepth = 1;
        auto d = std::move(docs->pendingDeltas.front());
        docs->pendingDeltas.pop_front();
        d.complete(std::move(caughtUp));

        QCOMPARE(docs->calls.size(), std::size_t{2});
        QCOMPARE(docs->pendingMutations.size(), std::size_t{1});

        // Confirm second mutation -> queued checkpoint must now dispatch and settle.
        LiveMutationOutcome out2;
        out2.kind = "workflow";
        out2.id = "wf1";
        out2.baseRevision = 2;
        out2.revision = 3;
        out2.deltaJson = r2.deltaJson;
        out2.history.canUndo = true;
        out2.history.undoDepth = 2;
        auto m2 = std::move(docs->pendingMutations.front());
        docs->pendingMutations.pop_front();
        m2.complete(std::move(out2));

        QCOMPARE(docs->pendingCheckpoints.size(), std::size_t{1});
        LiveCheckpointOutcome cpOut;
        cpOut.kind = "workflow";
        cpOut.id = "wf1";
        cpOut.revision = 3;
        cpOut.updatedAt = "2026-12-28T00:00:00Z";
        auto cp = std::move(docs->pendingCheckpoints.front());
        docs->pendingCheckpoints.pop_front();
        cp.complete(std::move(cpOut));

        QVERIFY(checkpointDone);
        QVERIFY(checkpointOk);
        QVERIFY(!session.isDirty());
        QVERIFY(!session.hasInFlight());
    }

    void redoPreservesRemainingLocalRedoBuffer() {
        // CPP-154: redoing B after undoing C and B keeps C redoable.
        auto receiver = std::make_shared<InlineReceiver>();
        auto docs = std::make_shared<ScriptedLiveDocuments>();
        OptimisticWorkflowSession session(receiver);
        session.setDocuments(docs);
        session.open(makeSnapshot());
        QVERIFY(session.submitOp(addNodeOp("a"), textContractJson(), "A").ok);
        QVERIFY(session.submitOp(addNodeOp("b"), textContractJson(), "B").ok);
        QVERIFY(session.submitOp(addNodeOp("c"), textContractJson(), "C").ok);
        QVERIFY(session.undo().ok); // undo C
        QVERIFY(session.undo().ok); // undo B
        QVERIFY(session.redo().ok); // redo B
        QVERIFY(session.canRedo()); // C must remain redoable!
        QVERIFY(session.redo().ok); // redo C
        QVERIFY(session.optimisticSnapshotJson().find("\"c\"") != std::string::npos);
    }

    void preservesExactInt64AcrossDeltasAndUndo() {
        auto receiver = std::make_shared<InlineReceiver>();
        auto docs = std::make_shared<ScriptedLiveDocuments>();
        OptimisticWorkflowSession session(receiver);
        session.setDocuments(docs);
        LiveDocumentSnapshot snap = makeSnapshot();
        snap.documentJson =
            R"({"id":"wf1","name":"Test","graph":{"nodes":[{"id":"n1","type":"nodetool.text.Text","data":{"seed":9007199254740992},"ui_properties":{"position":{"x":0,"y":0}}}],"edges":[]}})";
        session.open(snap);

        const std::string op = R"({"op":"setProperty","id":"n1","name":"seed","value":9007199254740993})";
        const auto r = session.submitOp(op, textContractJson(), "Set seed");
        QVERIFY(r.ok);
        QVERIFY(r.deltaJson.find("9007199254740993") != std::string::npos);
        QVERIFY(session.optimisticSnapshotJson().find("9007199254740993") != std::string::npos);

        QVERIFY(session.undo().ok);
        QVERIFY(session.optimisticSnapshotJson().find("9007199254740992") != std::string::npos);

        QVERIFY(session.redo().ok);
        QVERIFY(session.optimisticSnapshotJson().find("9007199254740993") != std::string::npos);
    }
};

QTEST_MAIN(OptimisticWorkflowSessionTest)
#include "OptimisticWorkflowSessionTest.moc"
