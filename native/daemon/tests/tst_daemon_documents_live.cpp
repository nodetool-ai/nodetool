// tst_daemon_documents_live: Phase 1 Wave 2A verification for `documents.live.v1`
// (D1, D2 §4-5, D4 §1, D7 Phase 1, Testing Decisions §1/§5/§6).
#include "daemon_test.h"

#include "feed.h"
#include "grants.h"
#include "nodetool/daemon/wire/messages.h"

#include <algorithm>
#include <chrono>
#include <fstream>
#include <set>
#include <string>
#include <vector>

using namespace dt;
using server::Feed;
using server::GrantSet;
using server::MethodRule;
using wire::ErrorCode;

namespace {

Json decodeReply(const Reply& reply) {
    if (!reply.payload.empty()) {
        return Json::parse(text(reply.payload));
    }
    return reply.result;
}

void execSql(const fs::path& database, const std::string& stmt) {
    sqlite3* db = nullptr;
    require(sqlite3_open(database.string().c_str(), &db) == SQLITE_OK, "sqlite3_open failed");
    char* err = nullptr;
    const int rc = sqlite3_exec(db, stmt.c_str(), nullptr, nullptr, &err);
    std::string msg = err != nullptr ? err : "";
    if (err != nullptr) sqlite3_free(err);
    sqlite3_close(db);
    require(rc == SQLITE_OK, "sqlite3_exec failed: " + msg + " SQL=" + stmt);
}

std::string querySqlText(const fs::path& database, const std::string& query) {
    sqlite3* db = nullptr;
    require(sqlite3_open(database.string().c_str(), &db) == SQLITE_OK, "sqlite3_open failed");
    sqlite3_stmt* stmt = nullptr;
    require(sqlite3_prepare_v2(db, query.c_str(), -1, &stmt, nullptr) == SQLITE_OK,
            std::string("sqlite3_prepare_v2 failed: ") + sqlite3_errmsg(db));
    std::string out;
    if (sqlite3_step(stmt) == SQLITE_ROW) {
        const unsigned char* col = sqlite3_column_text(stmt, 0);
        if (col != nullptr) out = reinterpret_cast<const char*>(col); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): sqlite3 UTF-8 text
    }
    sqlite3_finalize(stmt);
    sqlite3_close(db);
    return out;
}

Json makeCodeNodeContract() {
    return {
        {"nodetool.constant.String",
         {{"properties", Json::array({{{"name", "value"}, {"type", {{"type", "str"}}}, {"default", ""}}})},
          {"outputs", Json::array({{{"name", "output"}, {"type", {{"type", "str"}}}}})},
          {"inline_fields", Json::array({"value"})},
          {"input_fields", Json::array()},
          {"supports_dynamic_inputs", false},
          {"supports_dynamic_outputs", false}}},
        {"nodetool.triggers.ScheduleTrigger",
         {{"properties", Json::array({{{"name", "cron_expr"}, {"type", {{"type", "str"}}}, {"default", "*/15 * * * *"}},
                                      {{"name", "cron_tz"}, {"type", {{"type", "str"}}}, {"default", "UTC"}}})},
          {"outputs", Json::array({{{"name", "output"}, {"type", {{"type", "any"}}}}})},
          {"inline_fields", Json::array({"cron_expr", "cron_tz"})},
          {"input_fields", Json::array()},
          {"supports_dynamic_inputs", false},
          {"supports_dynamic_outputs", false}}},
    };
}

// 1. Wire ChangeEvent extensions + Feed::m_ring 256 KiB / 16 MiB caps + write-free UiHint.
void wireAndFeedCaps() {
    require(wire::capability::kDocumentsLive == "documents.live.v1", "kDocumentsLive constant");

    // Round-trip live ChangeEvent fields matching packages/daemon-client/src/messages.ts.
    wire::ChangeEvent ev;
    ev.kind = "workflow";
    ev.id = hex32();
    ev.projectId = "personal:1";
    ev.change = wire::Change::Updated;
    ev.revision = wire::Revision{"2026-12-26T12:00:00.000Z", 2, 7};
    ev.writerInstance = hex32();
    ev.ownerId = "1";
    ev.baseRev = 6;
    ev.mutationId = hex32();
    ev.deltaJson = R"({"kind":"workflow","nodes":{"removed":[],"upserted":[]}})";
    ev.history = {{"canUndo", true}, {"canRedo", false}, {"undoLabel", "Add"}, {"redoLabel", ""}, {"undoDepth", 1}, {"redoDepth", 0}};
    ev.deltaOmitted = false;

    const Json encoded = wire::toJson(ev);
    require(encoded.at("revision").at("rev") == 7, "revision.rev serialized");
    require(encoded.at("baseRev") == 6, "baseRev serialized");
    require(encoded.at("mutationId") == ev.mutationId, "mutationId serialized");
    require(encoded.at("deltaJson") == *ev.deltaJson, "deltaJson serialized");
    require(encoded.at("history").at("canUndo") == true, "history serialized");
    require(!encoded.contains("deltaOmitted"), "deltaOmitted omitted when false");
    const auto parsed = okValue(wire::parseChangeEvent(encoded), "parseChangeEvent live");
    require(parsed.revision && parsed.revision->rev == 7 && parsed.baseRev == 6 && parsed.mutationId == ev.mutationId &&
                parsed.deltaJson == ev.deltaJson && parsed.history == ev.history && !parsed.deltaOmitted,
            "live ChangeEvent round-trip");

    // UiHint round-trip.
    wire::ChangeEvent hint;
    hint.kind = "workflow";
    hint.id = ev.id;
    hint.projectId = "personal:1";
    hint.change = wire::Change::UiHint;
    hint.writerInstance = hex32();
    hint.ownerId = "1";
    hint.uiHint = {{"hintType", "focus_nodes"}, {"payload", {{"nodeIds", {"n1"}}}}};
    const Json hintJson = wire::toJson(hint);
    require(hintJson.at("change") == "ui_hint", "ui_hint change string");
    const auto parsedHint = okValue(wire::parseChangeEvent(hintJson), "parseChangeEvent ui_hint");
    require(parsedHint.change == wire::Change::UiHint && parsedHint.uiHint.at("hintType") == "focus_nodes", "ui_hint round-trip");

    // Feed::m_ring 256 KiB single-event cap, 16 MiB total ring delta budget, and write-free UiHint bypass.
    Feed feed("epoch000000000000000000000000000");
    wire::SubscribeParams subParams;
    subParams.kinds = {"workflow"};
    const auto sub1 = feed.subscribe(1, "1", subParams);
    require(sub1.result.head == 0, "initial head 0");

    // Single event > 256 KiB sets deltaOmitted = true and clears deltaJson.
    wire::ChangeEvent big = ev;
    big.deltaJson = std::string(server::kFeedMaxSingleDeltaBytes + 128U, 'a');
    const auto bigFrames = feed.publish(big);
    require(bigFrames.size() == 1 && bigFrames[0].frame.event.has_value(), "live sub got oversized delta event");
    require(!bigFrames[0].frame.event->deltaJson.has_value() && bigFrames[0].frame.event->deltaOmitted,
            "256 KiB single-event cap clears deltaJson and sets deltaOmitted");
    require(feed.ringDeltaBytes() == 0, "omitted event consumes 0 ring delta bytes");

    // Write-free UiHint fans out live with prev == seq == lastSent, without advancing head or ring.
    const std::uint64_t headBeforeHint = feed.head();
    const std::size_t ringBeforeHint = feed.ringSize();
    const auto hintFrames = feed.publish(hint);
    require(hintFrames.size() == 1 && hintFrames[0].frame.event.has_value(), "live sub received UiHint");
    require(hintFrames[0].frame.event->change == wire::Change::UiHint, "UiHint change preserved");
    require(hintFrames[0].frame.seq == headBeforeHint && hintFrames[0].frame.prev == headBeforeHint,
            "UiHint preserves subscriber prev/seq chain");
    require(feed.head() == headBeforeHint && feed.ringSize() == ringBeforeHint,
            "UiHint does not advance head or buffer in Feed::m_ring");

    // 70 events x 250 KiB = 17.5 MiB > 16 MiB: oldest ring deltas evicted while headers survive.
    const std::string chunk250k(250U * 1024U, 'd');
    for (int i = 0; i < 70; ++i) {
        wire::ChangeEvent e = ev;
        e.revision = wire::Revision{"2026-12-26T12:00:00.000Z", 2, i + 10};
        e.baseRev = i + 9;
        e.mutationId = hex32();
        e.deltaJson = chunk250k;
        (void)feed.publish(std::move(e));
    }
    require(feed.ringDeltaBytes() <= server::kFeedMaxRingDeltaBytes,
            "16 MiB ring delta cap enforced: " + std::to_string(feed.ringDeltaBytes()));
    require(feed.ringDeltaBytes() > 15U * 1024U * 1024U, "ring retains newest deltas up to 16 MiB budget");

    // Replay from seq 1 sees all 70 headers: oldest have deltaOmitted = true, newest retain deltaJson, zero UiHints!
    wire::SubscribeParams replayParams;
    replayParams.kinds = {"workflow"};
    replayParams.since = wire::Cursor{feed.epoch(), 1};
    const auto replayed = feed.subscribe(2, "1", replayParams);
    require(!replayed.result.resync, "replay stays inside ring");
    require(replayed.frames.size() == 70, "all 70 headers preserved in ring, got " + std::to_string(replayed.frames.size()));
    std::size_t evictedCount = 0;
    std::size_t keptCount = 0;
    for (const auto& f : replayed.frames) {
        require(f.event.has_value() && f.event->change != wire::Change::UiHint, "no UiHint in replay");
        if (f.event->deltaOmitted) {
            require(!f.event->deltaJson.has_value(), "evicted entry cleared deltaJson");
            require(f.event->revision && f.event->revision->rev.has_value() && !f.event->mutationId.empty(),
                    "evicted entry preserved ring header metadata");
            ++evictedCount;
        } else {
            require(f.event->deltaJson.has_value() && f.event->deltaJson->size() == chunk250k.size(),
                    "newest entry retained pre-serialized deltaJson");
            ++keptCount;
        }
    }
    require(evictedCount >= 4 && keptCount >= 60,
            "expected oldest evicted and newest kept (evicted=" + std::to_string(evictedCount) +
                ", kept=" + std::to_string(keptCount) + ")");
}

// 2. grants.cpp kind alignment ("sketch" -> "image_document", 10 kinds, asset-backed rules, 9 RPCs).
void grantsKindAlignment() {
    const auto grantsOf = [](const Json& data) {
        return okValue(GrantSet::fromManifest(Json{{"id", "tst"}, {"capabilities", {{"data", data}}}}.dump()), "manifest");
    };
    const auto allowed = [](const GrantSet& g, const std::string& method, const Json& params) {
        const MethodRule* rule = server::findMethodRule(method);
        require(rule != nullptr, method + " must have a rule");
        const auto refusal = server::authorize(g, g.scope("1", {}), *rule, params, {});
        require(!refusal || refusal->code == ErrorCode::GrantDenied, method + " refusal must be grant_denied");
        return !refusal.has_value();
    };

    // Manifest with "sketch" alias normalizes to canonical "image_document" and authorizes both.
    const GrantSet sketchGrant = grantsOf({{"projects", "*"}, {"documents", {{"read", {"sketch"}}, {"write", {"sketch"}}}}});
    require(sketchGrant.readsDocument("image_document") && sketchGrant.readsDocument("sketch"), "sketch alias read");
    require(sketchGrant.writesDocument("image_document") && sketchGrant.writesDocument("sketch"), "sketch alias write");
    require(allowed(sketchGrant, "documents.getSnapshot", {{"kind", "image_document"}}), "snapshot image_document");
    require(allowed(sketchGrant, "documents.commitPatch", {{"kind", "sketch"}}), "commitPatch sketch alias");
    require(!allowed(sketchGrant, "documents.applyOp", {{"kind", "workflow"}}), "ungranted workflow denied");

    // Extended kinds: game, model3d, text-document.
    const GrantSet gameOnly = grantsOf({{"projects", "*"}, {"documents", {{"read", {"game"}}, {"write", {"game"}}}}});
    require(allowed(gameOnly, "documents.commitPatch", {{"kind", "game"}}), "game write allowed");
    require(!allowed(gameOnly, "documents.commitPatch", {{"kind", "model3d"}}), "model3d denied without grant");

    // Asset-backed model3d / text-document require assets.write "bytes" in addition to documents.write on mini sessions.
    const GrantSet docOnlyModel3d =
        grantsOf({{"projects", "*"}, {"documents", {{"read", {"model3d", "text-document"}}, {"write", {"model3d", "text-document"}}}}});
    require(allowed(docOnlyModel3d, "documents.getSnapshot", {{"kind", "model3d"}}), "model3d read allowed");
    require(!allowed(docOnlyModel3d, "documents.commitPatch", {{"kind", "model3d"}}),
            "model3d write denied without assets.write bytes");
    require(!allowed(docOnlyModel3d, "documents.commitPatch", {{"kind", "text-document"}}),
            "text-document write denied without assets.write bytes");

    const GrantSet docAndBytes = grantsOf({{"projects", "*"},
                                           {"documents", {{"read", {"model3d", "text-document"}}, {"write", {"model3d", "text-document"}}}},
                                           {"assets", {{"write", {"bytes"}}}}});
    require(allowed(docAndBytes, "documents.commitPatch", {{"kind", "model3d"}}), "model3d write allowed with bytes");
    require(allowed(docAndBytes, "documents.commitPatch", {{"kind", "text-document"}}), "text-document write allowed with bytes");
    require(allowed(GrantSet::trusted(), "documents.commitPatch", {{"kind", "model3d"}}), "trusted always allowed");
}

// 3. Full workflow live ops, batch, undo/redo, deltas, triggers, editingInstance, uiHint, and Scope checks.
void workflowLiveEndToEnd() {
    const Fixture f = makeFixture("doclive-workflow", 1);
    const std::string projId = f.users.at("1").at("projectId").get<std::string>();
    const std::string wfId = hex32();
    const std::string looseWfId = hex32();
    const std::string now = "2026-12-26T10:00:00.000Z";
    const fs::path wfDiskPath = f.folder("1") / "Workflows" / "LiveFlow.workflow.json";
    fs::create_directories(wfDiskPath.parent_path());
    {
        std::ofstream out(wfDiskPath, std::ios::binary);
        out << R"({"format":"nodetool.workflow","version":1,"id":")" << wfId << R"(","graph":{"nodes":[],"edges":[]}})" << "\n";
    }
    const std::string initialHash = wire::sha256Hex(readFile(wfDiskPath));
    execSql(f.database,
            "INSERT INTO nodetool_workflows (id, user_id, name, description, tags, graph, settings, access, project_id, "
            "file_path, file_hash, schema_version, revision, created_at, updated_at) VALUES ('" +
                wfId + "', '1', 'LiveFlow', '', '[]', '{\"nodes\":[],\"edges\":[]}', '{}', 'private', '" + projId + "', "
                "'Workflows/LiveFlow.workflow.json', '" + initialHash + "', 1, 0, '" + now + "', '" + now + "');");
    // Separate loose workflow with project_id = "default" to verify worker-side normalization ("default" -> "personal:1").
    execSql(f.database,
            "INSERT INTO nodetool_workflows (id, user_id, name, description, tags, graph, settings, access, project_id, "
            "schema_version, revision, created_at, updated_at) VALUES ('" +
                looseWfId + "', '1', 'LooseFlow', '', '[]', '{\"nodes\":[],\"edges\":[]}', '{}', 'private', 'default', "
                "1, 0, '" + now + "', '" + now + "');");

    auto client = connect(f.database);
    require(client->supports(std::string(wire::capability::kDocumentsLive)), "daemon advertises documents.live.v1");

    // Watch workflow events.
    Watch watch;
    watch.attach(*client, "workflow", wfId);
    require(watch.waitCount(1), "initial resync");
    const std::size_t baseEvents = watch.events->size();

    // Verify "default" -> "personal:1" normalization and worker-side Scope checks.
    const Json looseSnap =
        decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "workflow"}, {"id", looseWfId}}).wait(), "loose snap"));
    require(looseSnap.at("projectId") == "personal:1", "default project_id normalized to personal:1");
    const auto scopedDenied = client->call("documents.getSnapshot",
                                           {{"kind", "workflow"}, {"id", looseWfId}, {"scope", {{"projects", {"other-proj"}}}}}).wait();
    require(!scopedDenied, "out-of-scope getSnapshot denied");
    const auto scopedAllowed = client->call("documents.getSnapshot",
                                            {{"kind", "workflow"}, {"id", looseWfId}, {"scope", {{"projects", {"personal:1"}}}}}).wait();
    require(scopedAllowed.has_value(), "in-scope normalized personal:1 allowed");

    // getSnapshot on project-backed workflow.
    const Json snap0 = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "workflow"}, {"id", wfId}}).wait(), "getSnapshot"));
    require(snap0.at("kind") == "workflow" && snap0.at("id") == wfId, "snapshot kind/id");
    require(snap0.at("projectId") == projId, "snapshot projectId matches project");
    require(snap0.at("revision") == 0, "initial revision 0");
    require(snap0.at("history").at("canUndo") == false && snap0.at("history").at("canRedo") == false, "empty history");
    require(snap0.contains("cursor") && snap0.at("cursor").contains("epoch"), "snapshot includes feed cursor");

    // Missing NodeTypeContract -> refused deterministically with missing_node_type_contract.
    const Json addNodeOp = {{"op", "addNode"},
                            {"node",
                             {{"type", "nodetool.constant.String"},
                              {"ui_properties", {{"position", {{"x", 10}, {"y", 20}}}}},
                              {"data", {{"value", "hello"}}}}}};
    const auto missingContract = client->call("documents.applyOp",
                                              {{"kind", "workflow"},
                                               {"id", wfId},
                                               {"op", addNodeOp},
                                               {"expectedRevision", 0},
                                               {"mutationId", hex32()}}).wait();
    require(!missingContract, "missing NodeTypeContract refused");

    // applyOp with contract + editingInstance + idSeed.
    const std::string tabA = hex32();
    const std::string mut1 = hex32();
    const Json contracts = makeCodeNodeContract();
    const Json op1Res = decodeReply(okValue(client->call("documents.applyOp",
                                                         {{"kind", "workflow"},
                                                          {"id", wfId},
                                                          {"op", addNodeOp},
                                                          {"expectedRevision", 0},
                                                          {"mutationId", mut1},
                                                          {"idSeed", mut1},
                                                          {"label", "Add String"},
                                                          {"editingInstance", tabA},
                                                          {"nodeTypeContracts", contracts}}).wait(),
                                            "applyOp 1"));
    require(op1Res.at("baseRevision") == 0 && op1Res.at("revision") == 1 && op1Res.at("replayed") == false, "op1 rev 0->1");
    require(op1Res.at("history").at("canUndo") == true && op1Res.at("history").at("undoLabel") == "Add String", "op1 undo history");
    require(op1Res.contains("idMap") && op1Res.at("idMap").contains("node"), "op1 returned minted node idMap");
    const std::string node1Id = op1Res.at("idMap").at("node").get<std::string>();
    require(querySqlText(f.database, "SELECT file_hash FROM nodetool_workflows WHERE id = '" + wfId + "'").empty(),
            "JSON live commit sets file_hash = NULL");

    // Event preserves caller-supplied editingInstance!
    require(watch.waitCount(baseEvents + 1), "op1 event received");
    const auto& ev1 = watch.events->at(baseEvents);
    require(ev1.writerInstance == tabA, "ChangeEvent preserved editingInstance");
    require(ev1.revision && ev1.revision->rev == 1 && ev1.baseRev == 0 && ev1.mutationId == mut1, "event rev/baseRev/mutationId");
    require(ev1.deltaJson.has_value() && !ev1.deltaOmitted, "event carries inline deltaJson");

    // Idempotent replay with same mutationId + same args -> replayed=true, identical idMap, no duplicate event!
    const Json op1Replay = decodeReply(okValue(client->call("documents.applyOp",
                                                            {{"kind", "workflow"},
                                                             {"id", wfId},
                                                             {"op", addNodeOp},
                                                             {"expectedRevision", 0},
                                                             {"mutationId", mut1},
                                                             {"idSeed", mut1},
                                                             {"label", "Add String"},
                                                             {"editingInstance", tabA},
                                                             {"nodeTypeContracts", contracts}}).wait(),
                                               "applyOp 1 replay"));
    require(op1Replay.at("replayed") == true && op1Replay.at("revision") == 1 && op1Replay.at("idMap").at("node") == node1Id,
            "idempotent replay restored outcome_json and idMap");
    require(watch.settle(milliseconds(150)) == baseEvents + 1, "replay emitted no duplicate event");

    // Reusing mutationId with different args -> mutation_id_reused Conflict!
    const auto reused = client->call("documents.applyOp",
                                     {{"kind", "workflow"},
                                      {"id", wfId},
                                      {"op", {{"op", "setWorkflowMeta"}, {"name", "Different"}}},
                                      {"expectedRevision", 1},
                                      {"mutationId", mut1}}).wait();
    require(!reused && reused.error().code == Errc::Conflict, "mutation_id_reused rejected with Conflict");

    // Stale expectedRevision -> revision_conflict!
    const auto staleRev = client->call("documents.applyOp",
                                       {{"kind", "workflow"},
                                        {"id", wfId},
                                        {"op", {{"op", "setWorkflowMeta"}, {"name", "Stale"}}},
                                        {"expectedRevision", 0},
                                        {"mutationId", hex32()}}).wait();
    require(!staleRev && staleRev.error().code == Errc::Conflict, "stale expectedRevision rejected");

    // requiresMutationId missing -> dependency_failed Conflict; present -> succeeds!
    const auto depMissing = client->call("documents.applyOp",
                                         {{"kind", "workflow"},
                                          {"id", wfId},
                                          {"op", {{"op", "setWorkflowMeta"}, {"name", "Dep"}}},
                                          {"expectedRevision", 1},
                                          {"mutationId", hex32()},
                                          {"requiresMutationId", hex32()}}).wait();
    require(!depMissing && depMissing.error().code == Errc::Conflict, "missing requiresMutationId rejected");

    // Group coalescing within 500 ms: 2 ops with same (actor, editingInstance, groupId) -> 1 undo entry, 2 revision deltas!
    const std::string tabB = hex32();
    const std::string mut2 = hex32();
    const std::string mut3 = hex32();
    const Json op2Res = decodeReply(okValue(client->call("documents.applyOp",
                                                         {{"kind", "workflow"},
                                                          {"id", wfId},
                                                          {"op", {{"op", "setProperty"}, {"id", node1Id}, {"name", "value"}, {"value", "hel"}}},
                                                          {"expectedRevision", 1},
                                                          {"mutationId", mut2},
                                                          {"requiresMutationId", mut1},
                                                          {"groupId", "prop:" + node1Id + ":value"},
                                                          {"label", "Edit text"},
                                                          {"editingInstance", tabB}}).wait(),
                                            "applyOp 2"));
    const Json op3Res = decodeReply(okValue(client->call("documents.applyOp",
                                                         {{"kind", "workflow"},
                                                          {"id", wfId},
                                                          {"op", {{"op", "setProperty"}, {"id", node1Id}, {"name", "value"}, {"value", "hello world"}}},
                                                          {"expectedRevision", 2},
                                                          {"mutationId", mut3},
                                                          {"groupId", "prop:" + node1Id + ":value"},
                                                          {"label", "Edit text"},
                                                          {"editingInstance", tabB}}).wait(),
                                            "applyOp 3"));
    require(op2Res.at("revision") == 2 && op3Res.at("revision") == 3, "coalesced ops advanced rev 1->2->3");
    require(op3Res.at("history").at("undoDepth") == 2, "500 ms groupId coalesced into 1 undo entry (total depth 2)");

    // applyBatch: failing member rolls back atomically; valid batch adds ScheduleTrigger + syncs trigger_registrations!
    const auto badBatch = client->call("documents.applyBatch",
                                       {{"kind", "workflow"},
                                        {"id", wfId},
                                        {"ops",
                                         {{{"op", "setWorkflowMeta"}, {"name", "ShouldRollback"}},
                                          {{"op", "setProperty"}, {"id", "nonexistent"}, {"name", "x"}, {"value", 1}}}},
                                        {"expectedRevision", 3},
                                        {"mutationId", hex32()}}).wait();
    require(!badBatch, "failing batch member rejected atomically");
    const Json snapAfterBad = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "workflow"}, {"id", wfId}}).wait(), "snap"));
    require(snapAfterBad.at("revision") == 3 && snapAfterBad.at("document").at("name") == "LiveFlow", "failed batch rolled back");

    const std::string mut4 = hex32();
    const Json batchRes = decodeReply(okValue(client->call("documents.applyBatch",
                                                           {{"kind", "workflow"},
                                                            {"id", wfId},
                                                            {"ops",
                                                             {{{"op", "addNode"},
                                                               {"node",
                                                                {{"type", "nodetool.triggers.ScheduleTrigger"},
                                                                 {"ui_properties", {{"position", {{"x", 0}, {"y", 0}}}}},
                                                                 {"data", {{"cron_expr", "0 * * * *"}, {"cron_tz", "UTC"}}}}}},
                                                              {{"op", "setWorkflowMeta"}, {"name", "ScheduledFlow"}}}},
                                                            {"expectedRevision", 3},
                                                            {"mutationId", mut4},
                                                            {"label", "Add schedule"},
                                                            {"nodeTypeContracts", contracts}}).wait(),
                                              "applyBatch trigger"));
    require(batchRes.at("revision") == 4 && batchRes.at("history").at("undoDepth") == 3, "batch committed rev 4");
    require(querySqlText(f.database, "SELECT COUNT(*) FROM trigger_registrations WHERE workflow_id = '" + wfId + "'") == "1",
            "syncWorkflowTriggers populated trigger_registrations");

    // Undo targetSeq CAS mismatch -> Conflict (undo_target_changed).
    const auto wrongTarget = client->call("documents.undo",
                                          {{"kind", "workflow"},
                                           {"id", wfId},
                                           {"expectedRevision", 4},
                                           {"mutationId", hex32()},
                                           {"targetSeq", 999}}).wait();
    require(!wrongTarget && wrongTarget.error().code == Errc::Conflict, "mismatched targetSeq rejected");

    // Undo with matching targetSeq + targetMutationId -> removes trigger_registrations and restores name!
    const std::int64_t topSeq = batchRes.at("history").at("topUndoSeq").get<std::int64_t>();
    const Json undoRes = decodeReply(okValue(client->call("documents.undo",
                                                          {{"kind", "workflow"},
                                                           {"id", wfId},
                                                           {"expectedRevision", 4},
                                                           {"mutationId", hex32()},
                                                           {"targetSeq", topSeq},
                                                           {"targetMutationId", mut4}}).wait(),
                                             "undo batch"));
    require(undoRes.at("revision") == 5 && undoRes.at("history").at("canRedo") == true && undoRes.at("history").at("undoDepth") == 2,
            "undo advanced rev to 5 and flipped entry to undone");
    require(querySqlText(f.database, "SELECT COUNT(*) FROM trigger_registrations WHERE workflow_id = '" + wfId + "'") == "0",
            "undo synced workflow triggers back to 0");

    // Redo restores trigger_registrations and advances rev to 6!
    const Json redoRes = decodeReply(okValue(client->call("documents.redo",
                                                          {{"kind", "workflow"},
                                                           {"id", wfId},
                                                           {"expectedRevision", 5},
                                                           {"mutationId", hex32()},
                                                           {"targetSeq", topSeq}}).wait(),
                                             "redo batch"));
    require(redoRes.at("revision") == 6 && redoRes.at("history").at("canRedo") == false && redoRes.at("history").at("undoDepth") == 3,
            "redo advanced rev to 6 and flipped entry to applied");
    require(querySqlText(f.database, "SELECT COUNT(*) FROM trigger_registrations WHERE workflow_id = '" + wfId + "'") == "1",
            "redo restored trigger_registrations");

    // getDeltasSince(0) replays all 6 transitions contiguously across apply + undo + redo!
    const Json deltasRes = decodeReply(okValue(client->call("documents.getDeltasSince",
                                                            {{"kind", "workflow"}, {"id", wfId}, {"fromRevision", 0}}).wait(),
                                               "getDeltasSince"));
    require(deltasRes.at("fullReloadRequired") == false && deltasRes.at("currentRevision") == 6, "contiguous deltas 0..6");
    require(deltasRes.at("deltas").size() == 6, "6 contiguous delta entries");
    require(deltasRes.at("deltas")[4].at("transitionType") == "undo" &&
                deltasRes.at("deltas")[5].at("transitionType") == "redo",
            "transition types preserved across undo/redo");

    // Write-free documents.uiHint fans out live over socket without advancing head or buffering in Feed::m_ring!
    const std::uint64_t headBeforeUiHint = status(*client).at("head").get<std::uint64_t>();
    const std::size_t eventsBeforeHint = watch.settle(milliseconds(150));
    Raw rawSub = Raw::open(f.database);
    const Json subAck = rawSub.call("changes.subscribe", {{"kinds", {"workflow"}}, {"id", wfId}});
    (void)subAck;
    (void)okValue(client->call("documents.uiHint",
                               {{"kind", "workflow"},
                                {"id", wfId},
                                {"hintType", "focus_nodes"},
                                {"payload", {{"nodeIds", {node1Id}}}},
                                {"editingInstance", tabA}}).wait(),
                  "documents.uiHint");
    const wire::Frame hintFrame = need(rawSub.read(milliseconds(5000)), "live subscriber got ui_hint frame");
    require(hintFrame.type == wire::FrameType::Event, "ui_hint frame type");
    const auto parsedEvFrame = okValue(wire::parseEventFrame(hintFrame.header), "parse ui_hint frame");
    require(parsedEvFrame.event.has_value() && parsedEvFrame.event->change == wire::Change::UiHint, "live ui_hint received");
    require(parsedEvFrame.event->writerInstance == tabA, "ui_hint preserved editingInstance");
    require(parsedEvFrame.event->uiHint.at("hintType") == "focus_nodes", "ui_hint payload preserved");
    require(status(*client).at("head").get<std::uint64_t>() == headBeforeUiHint, "uiHint did not advance feed head");

    // Reconnecting subscriber from earlier cursor must NOT replay ui_hint!
    Raw lateSub = Raw::open(f.database);
    const Json lateAck = lateSub.call("changes.subscribe",
                                      {{"kinds", {"workflow"}},
                                       {"id", wfId},
                                       {"since", {{"epoch", snap0.at("cursor").at("epoch")}, {"seq", headBeforeUiHint}}}});
    require(lateAck.at("resync") == false, "late sub inside ring");
    require(!lateSub.read(milliseconds(150)).has_value(), "no ui_hint replayed to reconnecting subscriber");
    (void)eventsBeforeHint;

    // documents.checkpoint flushes file synchronously and creates a nodetool_workflow_versions row!
    const Json cpRes = decodeReply(okValue(client->call("documents.checkpoint",
                                                        {{"kind", "workflow"},
                                                         {"id", wfId},
                                                         {"expectedRevision", 6},
                                                         {"name", "Milestone 1"},
                                                         {"saveType", "checkpoint"}}).wait(),
                                           "workflow checkpoint"));
    require(cpRes.at("revision") == 6 && cpRes.contains("fileHash") && cpRes.contains("versionId"),
            "workflow checkpoint flushed file and wrote draft version");
    const std::string flushedText = readFile(wfDiskPath);
    require(flushedText.find("nodetool.triggers.ScheduleTrigger") != std::string::npos,
            "checkpoint wrote latest workflow graph to project folder");
    require(querySqlText(f.database, "SELECT file_hash FROM nodetool_workflows WHERE id = '" + wfId + "'") ==
                cpRes.at("fileHash").get<std::string>(),
            "checkpoint updated file_hash");

    close(client);
    finish(f);
}

// 4. commitPatch + native C++ undo/redo + checkpoint (application never writes application_versions; file-auth text-document & model3d).
void commitPatchAndStorageAuthority() {
    const Fixture f = makeFixture("doclive-patch", 1);
    const std::string now = "2026-12-26T10:10:00.000Z";
    const std::string projId = f.users.at("1").at("projectId").get<std::string>();

    // (a) Application: RFC 6902 commitPatch + native C++ undo/redo + checkpoint (NEVER writes application_versions!).
    const std::string appId = hex32();
    execSql(f.database,
            "INSERT INTO applications (id, user_id, project_id, name, description, document, revision, created_at, updated_at) VALUES ('" +
                appId + "', '1', '" + projId + "', 'MyApp', '', '{\"title\":\"v0\"}', 0, '" + now + "', '" + now + "');");

    // (b) File-authoritative text-document on nodetool_assets.
    const std::string txtAssetId = hex32();
    const fs::path txtPath = f.folder("1") / "Notes" / "readme.md";
    fs::create_directories(txtPath.parent_path());
    { std::ofstream(txtPath, std::ios::binary) << "line 0\n"; }
    execSql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, name, content_type, size, workspace_path, content_hash, revision, created_at, updated_at) VALUES ('" +
                txtAssetId + "', '1', '" + projId + "', 'readme.md', 'text/markdown', 7, 'Notes/readme.md', '" +
                wire::sha256Hex("line 0\n") + "', 0, '" + now + "', '" + now + "');");

    // (c) File-authoritative model3d with snapshot_ref undo blob preservation.
    const std::string glbAssetId = hex32();
    const fs::path glbPath = f.folder("1") / "Models" / "cube.glb";
    fs::create_directories(glbPath.parent_path());
    const std::string glbV0 = "GLB_BYTES_V0";
    const std::string glbV1 = "GLB_BYTES_V1_UPDATED";
    { std::ofstream(glbPath, std::ios::binary) << glbV0; }
    execSql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, name, content_type, size, workspace_path, content_hash, revision, created_at, updated_at) VALUES ('" +
                glbAssetId + "', '1', '" + projId + "', 'cube.glb', 'model/gltf-binary', 12, 'Models/cube.glb', '" +
                wire::sha256Hex(glbV0) + "', 0, '" + now + "', '" + now + "');");

    auto client = connect(f.database);

    // Application RFC 6902 commitPatch + native C++ undo/redo + checkpoint.
    const Json appPatch = decodeReply(okValue(client->call("documents.commitPatch",
                                                           {{"kind", "application"},
                                                            {"id", appId},
                                                            {"expectedRevision", 0},
                                                            {"mutationId", hex32()},
                                                            {"payloadFormat", "patch"},
                                                            {"nextDocumentJson", R"({"title":"v1"})"},
                                                            {"forwardPayload", R"([{"op":"replace","path":"/title","value":"v1"}])"},
                                                            {"inversePayload", R"([{"op":"replace","path":"/title","value":"v0"}])"},
                                                            {"label", "Rename title"}}).wait(),
                                              "app commitPatch"));
    require(appPatch.at("revision") == 1, "app rev 1");
    const Json appUndo = decodeReply(okValue(client->call("documents.undo",
                                                          {{"kind", "application"},
                                                           {"id", appId},
                                                           {"expectedRevision", 1},
                                                           {"mutationId", hex32()}}).wait(),
                                             "app undo"));
    require(appUndo.at("revision") == 2, "app undo rev 2");
    const Json appSnapUndo = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "application"}, {"id", appId}}).wait(), "app snap"));
    require(appSnapUndo.at("document").at("title") == "v0", "native C++ RFC 6902 undo restored v0");
    const Json appRedo = decodeReply(okValue(client->call("documents.redo",
                                                          {{"kind", "application"},
                                                           {"id", appId},
                                                           {"expectedRevision", 2},
                                                           {"mutationId", hex32()}}).wait(),
                                             "app redo"));
    require(appRedo.at("revision") == 3, "app redo rev 3");
    const Json appCp = decodeReply(okValue(client->call("documents.checkpoint", {{"kind", "application"}, {"id", appId}}).wait(), "app checkpoint"));
    require(!appCp.contains("versionId"), "application checkpoint omits versionId (never writes application_versions)");
    require(querySqlText(f.database, "SELECT COUNT(*) FROM application_versions WHERE application_id = '" + appId + "'") == "0",
            "application_versions untouched by draft checkpoint");

    // Text-document synchronous PreparedBatch write + checkpoint into text_document_versions!
    const Json txtPatch = decodeReply(okValue(client->call("documents.commitPatch",
                                                           {{"kind", "text-document"},
                                                            {"id", txtAssetId},
                                                            {"expectedRevision", 0},
                                                            {"mutationId", hex32()},
                                                            {"payloadFormat", "patch"},
                                                            {"forwardPayload", R"({"content":"line 1\n"})"},
                                                            {"inversePayload", R"({"content":"line 0\n"})"}},
                                                           bytes("line 1\n")).wait(),
                                              "text-document commitPatch"));
    require(txtPatch.at("revision") == 1, "text-document rev 1");
    require(readFile(txtPath) == "line 1\n", "text-document synchronous read-your-writes");
    const Json txtCp = decodeReply(okValue(client->call("documents.checkpoint",
                                                        {{"kind", "text-document"}, {"id", txtAssetId}, {"name", "v1"}}).wait(),
                                           "text-document checkpoint"));
    require(txtCp.contains("versionId"), "text-document checkpoint wrote text_document_versions");
    require(querySqlText(f.database, "SELECT COUNT(*) FROM text_document_versions WHERE asset_id = '" + txtAssetId + "'") == "1",
            "text_document_versions has 1 row");

    // model3d snapshot_ref commitPatch + undo/redo byte swap via .nodetool/undo-blobs/<sha256>!
    const Json glbPatch = decodeReply(okValue(client->call("documents.commitPatch",
                                                           {{"kind", "model3d"},
                                                            {"id", glbAssetId},
                                                            {"expectedRevision", 0},
                                                            {"mutationId", hex32()},
                                                            {"payloadFormat", "snapshot_ref"},
                                                            {"forwardPayload", wire::sha256Hex(glbV1)},
                                                            {"inversePayload", wire::sha256Hex(glbV0)}},
                                                           bytes(glbV1)).wait(),
                                              "model3d commitPatch"));
    require(glbPatch.at("revision") == 1 && readFile(glbPath) == glbV1, "model3d synchronous byte write");
    const Json glbUndo = decodeReply(okValue(client->call("documents.undo",
                                                          {{"kind", "model3d"},
                                                           {"id", glbAssetId},
                                                           {"expectedRevision", 1},
                                                           {"mutationId", hex32()}}).wait(),
                                             "model3d undo"));
    require(glbUndo.at("revision") == 2 && readFile(glbPath) == glbV0, "model3d undo restored v0 bytes from undo-blobs");
    const Json glbRedo = decodeReply(okValue(client->call("documents.redo",
                                                          {{"kind", "model3d"},
                                                           {"id", glbAssetId},
                                                           {"expectedRevision", 2},
                                                           {"mutationId", hex32()}}).wait(),
                                             "model3d redo"));
    require(glbRedo.at("revision") == 3 && readFile(glbPath) == glbV1, "model3d redo restored v1 bytes from undo-blobs");

    close(client);
    finish(f);
}

// 5. Legacy rows.write compatibility: document content bumps revision + delta_omitted=1; asset metadata never bumps revision.
void legacyRowsWriteCompatibility() {
    const Fixture f = makeFixture("doclive-legacy", 1);
    const std::string now = "2026-12-26T10:20:00.000Z";
    const std::string scriptId = hex32();
    const std::string assetId = hex32();
    execSql(f.database,
            "INSERT INTO scripts (id, user_id, project_id, name, document, revision, created_at, updated_at) VALUES ('" +
                scriptId + "', '1', 'personal:1', 'OldScript', '{\"sections\":[]}', 0, '" + now + "', '" + now + "');");
    execSql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, name, content_type, favorite, revision, created_at, updated_at) VALUES ('" +
                assetId + "', '1', 'personal:1', 'note.md', 'text/markdown', 0, 5, '" + now + "', '" + now + "');");

    auto client = connect(f.database);
    Watch watch;
    watch.attach(*client, "script", scriptId);
    require(watch.waitCount(1), "initial resync");
    const std::size_t before = watch.events->size();

    // Legacy rows.write updating script content bumps revision 0 -> 1, appends delta_omitted=1, emits deltaOmitted=true.
    const std::string mut = hex32();
    const Json writeBody = {
        {"mutationId", mut},
        {"ops", {{{"patch", "script"}, {"id", scriptId}, {"expect", {{"updated_at", now}}}, {"set", {{"name", "NewScript"}}}}}},
    };
    (void)okValue(client->call("rows.write", {{"mutationId", mut}}, bytes(writeBody.dump())).wait(), "legacy rows.write script");
    require(querySqlText(f.database, "SELECT revision FROM scripts WHERE id = '" + scriptId + "'") == "1",
            "legacy rows.write bumped script revision");
    require(querySqlText(f.database, "SELECT delta_omitted FROM document_revision_deltas WHERE kind = 'script' AND document_id = '" +
                                         scriptId + "' AND revision = 1") == "1",
            "legacy rows.write appended delta_omitted = 1 row");
    require(watch.waitCount(before + 1), "legacy rows.write emitted ChangeEvent");
    const auto& ev = watch.events->at(before);
    require(ev.deltaOmitted && ev.revision && ev.revision->rev == 1 && ev.baseRev == 0,
            "legacy rows.write ChangeEvent carries deltaOmitted=true and rev=1");

    // getDeltasSince(0) reports fullReloadRequired = true because delta_omitted = 1.
    const Json deltas = decodeReply(okValue(client->call("documents.getDeltasSince",
                                                         {{"kind", "script"}, {"id", scriptId}, {"fromRevision", 0}}).wait(),
                                            "getDeltasSince after legacy write"));
    require(deltas.at("fullReloadRequired") == true, "delta_omitted forces fullReloadRequired");

    // Non-content nodetool_assets metadata write (favorite=true) MUST NOT bump nodetool_assets.revision!
    const Json assetMetaBody = {
        {"ops", {{{"patch", "asset"}, {"id", assetId}, {"set", {{"favorite", true}}}}}},
    };
    (void)okValue(client->call("rows.write", Json::object(), bytes(assetMetaBody.dump())).wait(), "rows.write asset metadata");
    require(querySqlText(f.database, "SELECT revision FROM nodetool_assets WHERE id = '" + assetId + "'") == "5",
            "non-content nodetool_assets metadata write did not bump revision");

    close(client);
    finish(f);
}

// 6. Daemon::beginDrain dirty-row flush AND crashAfterCommit + startup dirty-row recovery under FolderLock.
void drainFlushAndStartupCrashRecovery() {
    const Fixture f = makeFixture("doclive-recovery", 1);
    const std::string projId = f.users.at("1").at("projectId").get<std::string>();
    const std::string wfId = hex32();
    const std::string now = "2026-12-26T10:30:00.000Z";
    const fs::path wfDiskPath = f.folder("1") / "Workflows" / "RecoverFlow.workflow.json";
    fs::create_directories(wfDiskPath.parent_path());
    {
        std::ofstream out(wfDiskPath, std::ios::binary);
        out << R"({"format":"nodetool.workflow","version":1,"id":")" << wfId << R"(","description":"v0","tags":[],"run_mode":"workflow","settings":{},"graph":{"nodes":[],"edges":[]}})" << "\n";
    }
    const std::string initialHash = wire::sha256Hex(readFile(wfDiskPath));
    execSql(f.database,
            "INSERT INTO nodetool_workflows (id, user_id, name, description, tags, graph, settings, access, project_id, "
            "file_path, file_hash, schema_version, revision, created_at, updated_at) VALUES ('" +
                wfId + "', '1', 'RecoverFlow', 'v0', '[]', '{\"nodes\":[],\"edges\":[]}', '{}', 'private', '" + projId + "', "
                "'Workflows/RecoverFlow.workflow.json', '" + initialHash + "', 1, 0, '" + now + "', '" + now + "');");

    // Part A: Daemon::beginDrain flushes dirty JSON row synchronously BEFORE stopping GenericWriteStore!
    {
        auto client = connect(f.database);
        (void)okValue(client->call("documents.applyOp",
                                   {{"kind", "workflow"},
                                    {"id", wfId},
                                    {"op", {{"op", "setWorkflowMeta"}, {"description", "flushed-on-drain"}}},
                                    {"expectedRevision", 0},
                                    {"mutationId", hex32()}}).wait(),
                      "applyOp before drain");
        // Immediately stop daemon well before 500 ms debounce timer!
        (void)client->call("daemon.stop").wait();
        close(client);
        require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(30000)), "daemon exited cleanly");

        const std::string diskAfterDrain = readFile(wfDiskPath);
        require(diskAfterDrain.find("flushed-on-drain") != std::string::npos,
                "Daemon::beginDrain flushed dirty JSON row to disk before exit");
        const std::string hashAfterDrain = querySqlText(f.database, "SELECT file_hash FROM nodetool_workflows WHERE id = '" + wfId + "'");
        require(!hashAfterDrain.empty() && hashAfterDrain == wire::sha256Hex(diskAfterDrain),
                "Daemon::beginDrain updated file_hash to match flushed file");
    }

    // Part B: Crash right after SQLite commit (with file_hash = NULL, stale disk file) -> startup recovery repairs it!
    {
        auto client = connect(f.database);
        const std::string crashMut = hex32();
        (void)okValue(client->call("test.crashAfterCommit", {{"mutationId", crashMut}}).wait(), "arm crashAfterCommit");
        // Send applyOp with crashMut: daemon commits SQLite (rev 2, file_hash=NULL) then _exit(70) before 500 ms flush.
        Raw raw = Raw::open(f.database);
        (void)raw.request("documents.applyOp",
                          {{"kind", "workflow"},
                           {"id", wfId},
                           {"op", {{"op", "setWorkflowMeta"}, {"description", "repaired-on-startup"}}},
                           {"expectedRevision", 1},
                           {"mutationId", crashMut}});
        require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(30000)), "crashed daemon released writer.lock");
        close(client);

        // Verify SQLite has revision=2 & file_hash=NULL while disk is still stale ("flushed-on-drain").
        require(querySqlText(f.database, "SELECT revision FROM nodetool_workflows WHERE id = '" + wfId + "'") == "2",
                "crashed commit survived in SQLite WAL");
        require(querySqlText(f.database, "SELECT file_hash FROM nodetool_workflows WHERE id = '" + wfId + "'").empty(),
                "file_hash is NULL after crash");
        require(readFile(wfDiskPath).find("repaired-on-startup") == std::string::npos,
                "disk file was not yet updated before crash");

        // Restart daemon -> startup recovery repairs dirty JSON row under FolderLock!
        auto restarted = connect(f.database);
        const Json snap = decodeReply(okValue(restarted->call("documents.getSnapshot", {{"kind", "workflow"}, {"id", wfId}}).wait(),
                                              "snapshot after restart"));
        require(snap.at("revision") == 2 && snap.at("document").at("description") == "repaired-on-startup",
                "revision and document survived crash");
        require(snap.at("history").at("undoDepth") == 2, "undo stack survived crash");
        const std::string diskAfterStartup = readFile(wfDiskPath);
        require(diskAfterStartup.find("repaired-on-startup") != std::string::npos,
                "startup recovery repaired dirty JSON file on disk");
        const std::string hashAfterStartup = querySqlText(f.database, "SELECT file_hash FROM nodetool_workflows WHERE id = '" + wfId + "'");
        require(!hashAfterStartup.empty() && hashAfterStartup == wire::sha256Hex(diskAfterStartup),
                "startup recovery updated file_hash");
        close(restarted);
    }

    finish(f);
}

// 7. Phase 3 Wave 2A: native "script" live RPCs (applyOp, applyBatch + failedIndex rollback,
//    idSeed minting, envelope SQL column sync, undo/redo + getDeltasSince contiguity,
//    groupId 500 ms coalescing, checkpoint folder flush with zero version row, uiHint, asset-ref sync).
void scriptLiveEndToEnd() {
    const Fixture f = makeFixture("doclive-script", 1);
    const std::string projId = f.users.at("1").at("projectId").get<std::string>();
    const std::string scriptId = hex32();
    const std::string tlId = hex32();
    const std::string sbId = hex32();
    const std::string audioAssetId = hex32();
    const std::string now = "2026-12-26T11:00:00.000Z";
    const fs::path diskPath = f.folder("1") / "Scripts" / "Demo.script.json";
    fs::create_directories(diskPath.parent_path());
    {
        std::ofstream out(diskPath, std::ios::binary);
        out << R"({"format":"nodetool.script","version":1,"id":")" << scriptId << R"(","document":{"cast":[],"sections":[]}})" << "\n";
    }
    const std::string initialHash = wire::sha256Hex(readFile(diskPath));
    execSql(f.database,
            "INSERT INTO scripts (id, user_id, project_id, name, document, timeline_id, storyboard_id, "
            "file_path, file_hash, revision, created_at, updated_at) VALUES ('" +
                scriptId + "', '1', '" + projId + "', 'Original Script', '{\"cast\":[],\"sections\":[]}', NULL, NULL, "
                "'Scripts/Demo.script.json', '" + initialHash + "', 0, '" + now + "', '" + now + "');");

    auto client = connect(f.database);
    Watch watch;
    watch.attach(*client, "script", scriptId);
    require(watch.waitCount(1), "script initial resync");
    const std::size_t baseEvents = watch.events->size();

    // getSnapshot returns clean bare inner document.
    const Json snap0 = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "script"}, {"id", scriptId}}).wait(), "script snap0"));
    require(snap0.at("kind") == "script" && snap0.at("revision") == 0, "script snap0 rev 0");
    require(snap0.at("document").contains("sections") && !snap0.at("document").contains("document"), "script snapshot returns clean inner doc");

    // 1. applyOp with idSeed minting (creates section + line deterministically).
    const std::string tabA = hex32();
    const std::string mut1 = hex32();
    const Json op1 = decodeReply(okValue(client->call("documents.applyOp",
                                                      {{"kind", "script"},
                                                       {"id", scriptId},
                                                       {"op", {{"op", "addScriptLine"}}},
                                                       {"expectedRevision", 0},
                                                       {"mutationId", mut1},
                                                       {"idSeed", mut1},
                                                       {"label", "Add line"},
                                                       {"editingInstance", tabA}}).wait(),
                                         "script addScriptLine"));
    require(op1.at("revision") == 1 && op1.at("baseRevision") == 0 && op1.at("replayed") == false, "script rev 0->1");
    require(op1.contains("idMap") && op1.at("idMap").contains("line") && op1.at("idMap").contains("section"),
            "script addScriptLine minted line & section IDs");
    const std::string lineId = op1.at("idMap").at("line").get<std::string>();
    const std::string sectionId = op1.at("idMap").at("section").get<std::string>();
    require(lineId.size() == 32 && sectionId.size() == 32, "script minted 32-hex IDs");
    require(querySqlText(f.database, "SELECT file_hash FROM scripts WHERE id = '" + scriptId + "'").empty(),
            "script live commit set file_hash = NULL");

    // Replay same mutationId -> replayed=true with identical idMap.
    const Json op1Replay = decodeReply(okValue(client->call("documents.applyOp",
                                                            {{"kind", "script"},
                                                             {"id", scriptId},
                                                             {"op", {{"op", "addScriptLine"}}},
                                                             {"expectedRevision", 0},
                                                             {"mutationId", mut1},
                                                             {"idSeed", mut1},
                                                             {"label", "Add line"},
                                                             {"editingInstance", tabA}}).wait(),
                                               "script replay"));
    require(op1Replay.at("replayed") == true && op1Replay.at("idMap").at("line") == lineId, "script idempotent replay");

    // 2. groupId 500 ms coalescing: two text edits fold into 1 undo entry, 2 revision deltas!
    const std::string mut2 = hex32();
    const std::string mut3 = hex32();
    (void)okValue(client->call("documents.applyOp",
                               {{"kind", "script"},
                                {"id", scriptId},
                                {"op", {{"op", "patchScriptLineText"}, {"lineId", lineId}, {"text", "Hel"}}},
                                {"expectedRevision", 1},
                                {"mutationId", mut2},
                                {"groupId", "line:" + lineId},
                                {"label", "Type line"},
                                {"editingInstance", tabA}}).wait(),
                  "script coalesce 1");
    const Json op3 = decodeReply(okValue(client->call("documents.applyOp",
                                                      {{"kind", "script"},
                                                       {"id", scriptId},
                                                       {"op", {{"op", "patchScriptLineText"}, {"lineId", lineId}, {"text", "Hello world"}}},
                                                       {"expectedRevision", 2},
                                                       {"mutationId", mut3},
                                                       {"groupId", "line:" + lineId},
                                                       {"label", "Type line"},
                                                       {"editingInstance", tabA}}).wait(),
                                         "script coalesce 2"));
    require(op3.at("revision") == 3 && op3.at("history").at("undoDepth") == 2,
            "script 500 ms groupId coalesced into 1 undo entry (depth 2)");

    // 3. applyBatch failure rolls back atomically and reports failedIndex!
    {
        Raw rawCheck = Raw::open(f.database);
        const auto badId = rawCheck.request("documents.applyBatch",
                                            {{"kind", "script"},
                                             {"id", scriptId},
                                             {"ops",
                                              {{{"op", "setScriptMeta"}, {"name", "RolledBack"}},
                                               {{"op", "patchScriptLineText"}, {"lineId", "nonexistent"}, {"text", "nope"}}}},
                                             {"expectedRevision", 3},
                                             {"mutationId", hex32()}});
        const wire::Response badResp = rawCheck.response(badId);
        require(!badResp.ok() && badResp.error.has_value(), "script invalid batch rejected");
        require(badResp.error->data.contains("failedIndex") && badResp.error->data.at("failedIndex") == 1,
                "script failed batch reports failedIndex=1");
    }
    require(querySqlText(f.database, "SELECT name FROM scripts WHERE id = '" + scriptId + "'") == "Original Script",
            "script failed batch rolled back SQL name");

    // 4. applyBatch valid: syncs SQL name/timeline_id/storyboard_id AND appends take with assetId (syncDocumentAssetRefs)!
    const std::string mut4 = hex32();
    const Json batchRes = decodeReply(okValue(client->call("documents.applyBatch",
                                                           {{"kind", "script"},
                                                            {"id", scriptId},
                                                            {"ops",
                                                             {{{"op", "setScriptMeta"},
                                                               {"name", "Renamed Script"},
                                                               {"timelineId", tlId},
                                                               {"storyboardId", sbId}},
                                                              {{"op", "appendScriptTake"},
                                                               {"lineId", lineId},
                                                               {"take",
                                                                {{"id", "take-1"},
                                                                 {"assetId", audioAssetId},
                                                                 {"durationMs", 1500},
                                                                 {"textSnapshot", "Hello world"}}}}}},
                                                            {"expectedRevision", 3},
                                                            {"mutationId", mut4},
                                                            {"label", "Link & voice"}}).wait(),
                                              "script applyBatch"));
    require(batchRes.at("revision") == 4 && batchRes.at("history").at("undoDepth") == 3, "script batch rev 4");
    require(querySqlText(f.database, "SELECT name FROM scripts WHERE id = '" + scriptId + "'") == "Renamed Script",
            "script SQL name synced");
    require(querySqlText(f.database, "SELECT timeline_id FROM scripts WHERE id = '" + scriptId + "'") == tlId,
            "script SQL timeline_id synced");
    require(querySqlText(f.database, "SELECT storyboard_id FROM scripts WHERE id = '" + scriptId + "'") == sbId,
            "script SQL storyboard_id synced");
    const Json storedDocJson = Json::parse(querySqlText(f.database, "SELECT document FROM scripts WHERE id = '" + scriptId + "'"));
    require(!storedDocJson.contains("name") && !storedDocJson.contains("timelineId") && !storedDocJson.contains("storyboardId") &&
                !storedDocJson.contains("document") && storedDocJson.contains("sections"),
            "scripts.document column stores clean inner document JSON");
    require(querySqlText(f.database,
                         "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type = 'script' AND document_id = '" +
                             scriptId + "' AND file = '" + audioAssetId + "'") == "2",
            "script syncDocumentAssetRefs recorded viewer+editor refs for take assetId");

    // 5. Undo reverts SQL metadata + take + asset refs; undo again reverts entire coalesced text burst!
    const Json undo1 = decodeReply(okValue(client->call("documents.undo",
                                                        {{"kind", "script"},
                                                         {"id", scriptId},
                                                         {"expectedRevision", 4},
                                                         {"mutationId", hex32()}}).wait(),
                                           "script undo batch"));
    require(undo1.at("revision") == 5 && undo1.at("history").at("canRedo") == true, "script undo rev 5");
    require(querySqlText(f.database, "SELECT name FROM scripts WHERE id = '" + scriptId + "'") == "Original Script",
            "script undo restored SQL name");
    require(querySqlText(f.database, "SELECT COALESCE(timeline_id, '') FROM scripts WHERE id = '" + scriptId + "'").empty(),
            "script undo restored SQL timeline_id=NULL");
    require(querySqlText(f.database, "SELECT COALESCE(storyboard_id, '') FROM scripts WHERE id = '" + scriptId + "'").empty(),
            "script undo restored SQL storyboard_id=NULL");
    require(querySqlText(f.database,
                         "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type = 'script' AND document_id = '" +
                             scriptId + "' AND file = '" + audioAssetId + "'") == "0",
            "script undo removed audioAssetId from nodetool_document_refs");

    const Json undo2 = decodeReply(okValue(client->call("documents.undo",
                                                        {{"kind", "script"},
                                                         {"id", scriptId},
                                                         {"expectedRevision", 5},
                                                         {"mutationId", hex32()}}).wait(),
                                           "script undo coalesced"));
    require(undo2.at("revision") == 6, "script undo coalesced rev 6");
    const Json snapAfterUndo2 = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "script"}, {"id", scriptId}}).wait(), "snap undo2"));
    require(snapAfterUndo2.at("document").at("sections")[0].at("lines")[0].at("text") == "",
            "undoing coalesced groupId reverted all typed text to empty");

    // 6. Redo x2 restores coalesced text AND batch metadata + asset refs!
    const Json redo1 = decodeReply(okValue(client->call("documents.redo",
                                                        {{"kind", "script"},
                                                         {"id", scriptId},
                                                         {"expectedRevision", 6},
                                                         {"mutationId", hex32()}}).wait(),
                                           "script redo 1"));
    require(redo1.at("revision") == 7, "script redo 1 rev 7");
    const Json snapAfterRedo1 = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "script"}, {"id", scriptId}}).wait(), "snap redo1"));
    require(snapAfterRedo1.at("document").at("sections")[0].at("lines")[0].at("text") == "Hello world",
            "redoing coalesced groupId restored final typed text");

    const Json redo2 = decodeReply(okValue(client->call("documents.redo",
                                                        {{"kind", "script"},
                                                         {"id", scriptId},
                                                         {"expectedRevision", 7},
                                                         {"mutationId", hex32()}}).wait(),
                                           "script redo 2"));
    require(redo2.at("revision") == 8, "script redo 2 rev 8");
    require(querySqlText(f.database, "SELECT name FROM scripts WHERE id = '" + scriptId + "'") == "Renamed Script",
            "script redo restored SQL name");
    require(querySqlText(f.database, "SELECT timeline_id FROM scripts WHERE id = '" + scriptId + "'") == tlId,
            "script redo restored SQL timeline_id");
    require(querySqlText(f.database,
                         "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type = 'script' AND document_id = '" +
                             scriptId + "' AND file = '" + audioAssetId + "'") == "2",
            "script redo restored asset refs");

    // 7. getDeltasSince(0) is strictly contiguous across 1..8 (apply + undo + redo)!
    const Json deltas = decodeReply(okValue(client->call("documents.getDeltasSince",
                                                         {{"kind", "script"}, {"id", scriptId}, {"fromRevision", 0}}).wait(),
                                            "script getDeltasSince"));
    require(deltas.at("fullReloadRequired") == false && deltas.at("currentRevision") == 8, "script contiguous deltas 0..8");
    require(deltas.at("deltas").size() == 8, "script 8 contiguous deltas");
    require(deltas.at("deltas")[4].at("transitionType") == "undo" &&
                deltas.at("deltas")[7].at("transitionType") == "redo",
            "script delta transitionTypes preserved");

    // 8. uiHint live fanout without advancing head.
    const std::uint64_t headBeforeHint = status(*client).at("head").get<std::uint64_t>();
    Raw rawSub = Raw::open(f.database);
    (void)rawSub.call("changes.subscribe", {{"kinds", {"script"}}, {"id", scriptId}});
    (void)okValue(client->call("documents.uiHint",
                               {{"kind", "script"},
                                {"id", scriptId},
                                {"hintType", "switch_tab"},
                                {"payload", {{"tab", "script"}}},
                                {"editingInstance", tabA}}).wait(),
                  "script uiHint");
    const wire::Frame hintFrame = need(rawSub.read(milliseconds(5000)), "script live uiHint frame");
    const auto parsedHint = okValue(wire::parseEventFrame(hintFrame.header), "parse script uiHint");
    require(parsedHint.event && parsedHint.event->change == wire::Change::UiHint && parsedHint.event->kind == "script",
            "script uiHint event received");
    require(status(*client).at("head").get<std::uint64_t>() == headBeforeHint, "script uiHint did not advance feed head");

    // 9. checkpoint flushes folder file synchronously with NO versionId (no draft version table).
    const Json cp = decodeReply(okValue(client->call("documents.checkpoint",
                                                     {{"kind", "script"}, {"id", scriptId}, {"expectedRevision", 8}}).wait(),
                                        "script checkpoint"));
    require(cp.at("revision") == 8 && cp.contains("fileHash") && !cp.contains("versionId"),
            "script checkpoint flushed file and omitted versionId");
    const std::string diskText = readFile(diskPath);
    require(diskText.find("Hello world") != std::string::npos && diskText.find(audioAssetId) != std::string::npos,
            "script checkpoint wrote latest document to disk");
    require(querySqlText(f.database, "SELECT file_hash FROM scripts WHERE id = '" + scriptId + "'") ==
                cp.at("fileHash").get<std::string>(),
            "script checkpoint updated file_hash");
    (void)baseEvents;

    close(client);
    finish(f);
}

// 8. Phase 3 Wave 2A: native "storyboard" live RPCs (applyOp, applyBatch + failedIndex rollback,
//    idSeed minting, envelope SQL column sync, undo/redo + getDeltasSince contiguity,
//    groupId 500 ms coalescing, checkpoint folder flush with zero version row, uiHint, asset-ref sync).
void storyboardLiveEndToEnd() {
    const Fixture f = makeFixture("doclive-storyboard", 1);
    const std::string projId = f.users.at("1").at("projectId").get<std::string>();
    const std::string sbId = hex32();
    const std::string tlId = hex32();
    const std::string keyframeAssetId = hex32();
    const std::string now = "2026-12-26T11:10:00.000Z";
    const fs::path diskPath = f.folder("1") / "Storyboards" / "Demo.storyboard.json";
    fs::create_directories(diskPath.parent_path());
    {
        std::ofstream out(diskPath, std::ios::binary);
        out << R"({"format":"nodetool.storyboard","version":1,"id":")" << sbId << R"(","document":{"shots":[]}})" << "\n";
    }
    const std::string initialHash = wire::sha256Hex(readFile(diskPath));
    execSql(f.database,
            "INSERT INTO storyboards (id, user_id, project_id, name, document, timeline_id, "
            "file_path, file_hash, revision, created_at, updated_at) VALUES ('" +
                sbId + "', '1', '" + projId + "', 'Original Board', '{\"shots\":[]}', NULL, "
                "'Storyboards/Demo.storyboard.json', '" + initialHash + "', 0, '" + now + "', '" + now + "');");

    auto client = connect(f.database);
    const std::string tabA = hex32();

    // 1. applyOp createScene with idSeed minting (mints scene + shot IDs deterministically).
    const std::string mut1 = hex32();
    const Json op1 = decodeReply(okValue(client->call("documents.applyOp",
                                                      {{"kind", "storyboard"},
                                                       {"id", sbId},
                                                       {"op", {{"op", "createScene"}, {"slugline", "INT. STUDIO - DAY"}}},
                                                       {"expectedRevision", 0},
                                                       {"mutationId", mut1},
                                                       {"idSeed", mut1},
                                                       {"label", "Create scene"},
                                                       {"editingInstance", tabA}}).wait(),
                                         "storyboard createScene"));
    require(op1.at("revision") == 1 && op1.at("replayed") == false, "storyboard rev 0->1");
    require(op1.contains("idMap") && op1.at("idMap").contains("scene") && op1.at("idMap").contains("shot"),
            "storyboard createScene minted scene & shot IDs");
    const std::string sceneId = op1.at("idMap").at("scene").get<std::string>();
    const std::string shot1Id = op1.at("idMap").at("shot").get<std::string>();
    require(sceneId.size() == 32 && shot1Id.size() == 32, "storyboard minted 32-hex IDs");
    require(querySqlText(f.database, "SELECT file_hash FROM storyboards WHERE id = '" + sbId + "'").empty(),
            "storyboard live commit set file_hash = NULL");

    // 2. groupId 500 ms coalescing across two different fields (action + slug) on the same shot!
    const std::string mut2 = hex32();
    const std::string mut3 = hex32();
    (void)okValue(client->call("documents.applyOp",
                               {{"kind", "storyboard"},
                                {"id", sbId},
                                {"op", {{"op", "patchShotField"}, {"shotId", shot1Id}, {"field", "action"}, {"value", "Camera glides in"}}},
                                {"expectedRevision", 1},
                                {"mutationId", mut2},
                                {"groupId", "shot:" + shot1Id},
                                {"label", "Edit shot"},
                                {"editingInstance", tabA}}).wait(),
                  "storyboard coalesce 1");
    const Json op3 = decodeReply(okValue(client->call("documents.applyOp",
                                                      {{"kind", "storyboard"},
                                                       {"id", sbId},
                                                       {"op", {{"op", "patchShotField"}, {"shotId", shot1Id}, {"field", "slug"}, {"value", "Opening"}}},
                                                       {"expectedRevision", 2},
                                                       {"mutationId", mut3},
                                                       {"groupId", "shot:" + shot1Id},
                                                       {"label", "Edit shot"},
                                                       {"editingInstance", tabA}}).wait(),
                                         "storyboard coalesce 2"));
    require(op3.at("revision") == 3 && op3.at("history").at("undoDepth") == 2,
            "storyboard 500 ms groupId coalesced into 1 undo entry (depth 2)");

    // 3. applyBatch failure rolls back atomically with failedIndex!
    {
        Raw rawCheck = Raw::open(f.database);
        const auto badId = rawCheck.request("documents.applyBatch",
                                            {{"kind", "storyboard"},
                                             {"id", sbId},
                                             {"ops",
                                              {{{"op", "setBoardMeta"}, {"name", "ShouldRollback"}},
                                               {{"op", "removeShot"}, {"shotId", "missing-shot"}}}},
                                             {"expectedRevision", 3},
                                             {"mutationId", hex32()}});
        const wire::Response badResp = rawCheck.response(badId);
        require(!badResp.ok() && badResp.error.has_value() && badResp.error->data.contains("failedIndex") &&
                    badResp.error->data.at("failedIndex") == 1,
                "storyboard failed batch rolled back with failedIndex=1");
    }
    require(querySqlText(f.database, "SELECT name FROM storyboards WHERE id = '" + sbId + "'") == "Original Board",
            "storyboard failed batch left SQL name untouched");

    // 4. applyBatch valid: updates SQL name + timeline_id, adds shot2, assigns keyframe asset (syncDocumentAssetRefs)!
    const std::string mut4 = hex32();
    const Json batchRes = decodeReply(okValue(client->call("documents.applyBatch",
                                                           {{"kind", "storyboard"},
                                                            {"id", sbId},
                                                            {"ops",
                                                             {{{"op", "setBoardMeta"}, {"name", "Director Cut"}, {"timelineId", tlId}},
                                                              {{"op", "insertShot"}, {"afterShotId", shot1Id}},
                                                              {{"op", "assignShotMedia"},
                                                               {"shotId", shot1Id},
                                                               {"mediaKind", "image"},
                                                               {"assetId", keyframeAssetId},
                                                               {"uri", "asset://" + keyframeAssetId}}}},
                                                            {"expectedRevision", 3},
                                                            {"mutationId", mut4},
                                                            {"idSeed", mut4},
                                                            {"label", "Board update"}}).wait(),
                                              "storyboard applyBatch"));
    require(batchRes.at("revision") == 4 && batchRes.at("history").at("undoDepth") == 3, "storyboard batch rev 4");
    require(batchRes.contains("idMap") && batchRes.at("idMap").contains("shot"), "storyboard batch minted shot2 id");
    require(querySqlText(f.database, "SELECT name FROM storyboards WHERE id = '" + sbId + "'") == "Director Cut",
            "storyboard SQL name synced");
    require(querySqlText(f.database, "SELECT timeline_id FROM storyboards WHERE id = '" + sbId + "'") == tlId,
            "storyboard SQL timeline_id synced");
    const Json storedDoc = Json::parse(querySqlText(f.database, "SELECT document FROM storyboards WHERE id = '" + sbId + "'"));
    require(!storedDoc.contains("name") && !storedDoc.contains("timelineId") && !storedDoc.contains("document") &&
                storedDoc.at("shots").size() == 2,
            "storyboards.document column stores clean inner document JSON");
    require(querySqlText(f.database,
                         "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type = 'storyboard' AND document_id = '" +
                             sbId + "' AND file = '" + keyframeAssetId + "'") == "2",
            "storyboard syncDocumentAssetRefs recorded viewer+editor refs for keyframe asset");

    // 5. Undo reverts batch (name, timeline_id, shot2, asset ref); undo again reverts BOTH coalesced fields (action + slug)!
    const Json undo1 = decodeReply(okValue(client->call("documents.undo",
                                                        {{"kind", "storyboard"},
                                                         {"id", sbId},
                                                         {"expectedRevision", 4},
                                                         {"mutationId", hex32()}}).wait(),
                                           "storyboard undo batch"));
    require(undo1.at("revision") == 5, "storyboard undo 1 rev 5");
    require(querySqlText(f.database, "SELECT name FROM storyboards WHERE id = '" + sbId + "'") == "Original Board",
            "storyboard undo restored SQL name");
    require(querySqlText(f.database, "SELECT COALESCE(timeline_id, '') FROM storyboards WHERE id = '" + sbId + "'").empty(),
            "storyboard undo restored SQL timeline_id=NULL");
    require(querySqlText(f.database,
                         "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type = 'storyboard' AND document_id = '" +
                             sbId + "' AND file = '" + keyframeAssetId + "'") == "0",
            "storyboard undo cleared keyframe asset ref");

    const Json undo2 = decodeReply(okValue(client->call("documents.undo",
                                                        {{"kind", "storyboard"},
                                                         {"id", sbId},
                                                         {"expectedRevision", 5},
                                                         {"mutationId", hex32()}}).wait(),
                                           "storyboard undo coalesced"));
    require(undo2.at("revision") == 6, "storyboard undo 2 rev 6");
    const Json snapUndo2 = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "storyboard"}, {"id", sbId}}).wait(), "sb snap undo2"));
    require(snapUndo2.at("document").at("shots")[0].at("action") == "" &&
                !snapUndo2.at("document").at("shots")[0].contains("slug"),
            "storyboard coalesced undo reverted both action and slug");

    // 6. Redo x2 restores BOTH coalesced fields AND batch!
    (void)okValue(client->call("documents.redo",
                               {{"kind", "storyboard"}, {"id", sbId}, {"expectedRevision", 6}, {"mutationId", hex32()}}).wait(),
                  "storyboard redo 1");
    const Json snapRedo1 = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "storyboard"}, {"id", sbId}}).wait(), "sb snap redo1"));
    require(snapRedo1.at("document").at("shots")[0].at("action") == "Camera glides in" &&
                snapRedo1.at("document").at("shots")[0].at("slug") == "Opening",
            "storyboard coalesced redo restored both action and slug");

    (void)okValue(client->call("documents.redo",
                               {{"kind", "storyboard"}, {"id", sbId}, {"expectedRevision", 7}, {"mutationId", hex32()}}).wait(),
                  "storyboard redo 2");
    require(querySqlText(f.database, "SELECT name FROM storyboards WHERE id = '" + sbId + "'") == "Director Cut",
            "storyboard redo restored SQL name");
    require(querySqlText(f.database,
                         "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type = 'storyboard' AND document_id = '" +
                             sbId + "' AND file = '" + keyframeAssetId + "'") == "2",
            "storyboard redo restored keyframe asset ref");

    // 7. getDeltasSince(0) contiguity across 1..8!
    const Json deltas = decodeReply(okValue(client->call("documents.getDeltasSince",
                                                         {{"kind", "storyboard"}, {"id", sbId}, {"fromRevision", 0}}).wait(),
                                            "storyboard getDeltasSince"));
    require(deltas.at("fullReloadRequired") == false && deltas.at("currentRevision") == 8 && deltas.at("deltas").size() == 8,
            "storyboard 8 contiguous deltas across apply/undo/redo");

    // 8. uiHint live fanout without advancing head.
    const std::uint64_t headBeforeHint = status(*client).at("head").get<std::uint64_t>();
    Raw rawSub = Raw::open(f.database);
    (void)rawSub.call("changes.subscribe", {{"kinds", {"storyboard"}}, {"id", sbId}});
    (void)okValue(client->call("documents.uiHint",
                               {{"kind", "storyboard"},
                                {"id", sbId},
                                {"hintType", "switch_tab"},
                                {"payload", {{"tab", "storyboard"}}},
                                {"editingInstance", tabA}}).wait(),
                  "storyboard uiHint");
    const wire::Frame hintFrame = need(rawSub.read(milliseconds(5000)), "storyboard live uiHint frame");
    const auto parsedHint = okValue(wire::parseEventFrame(hintFrame.header), "parse storyboard uiHint");
    require(parsedHint.event && parsedHint.event->change == wire::Change::UiHint && parsedHint.event->kind == "storyboard",
            "storyboard uiHint event received");
    require(status(*client).at("head").get<std::uint64_t>() == headBeforeHint, "storyboard uiHint did not advance feed head");

    // 9. checkpoint flushes folder file synchronously with NO versionId (no draft version table).
    const Json cp = decodeReply(okValue(client->call("documents.checkpoint",
                                                     {{"kind", "storyboard"}, {"id", sbId}, {"expectedRevision", 8}}).wait(),
                                        "storyboard checkpoint"));
    require(cp.at("revision") == 8 && cp.contains("fileHash") && !cp.contains("versionId"),
            "storyboard checkpoint flushed file and omitted versionId");
    const std::string diskText = readFile(diskPath);
    require(diskText.find("Camera glides in") != std::string::npos && diskText.find(keyframeAssetId) != std::string::npos,
            "storyboard checkpoint wrote latest document to disk");
    require(querySqlText(f.database, "SELECT file_hash FROM storyboards WHERE id = '" + sbId + "'") ==
                cp.at("fileHash").get<std::string>(),
            "storyboard checkpoint updated file_hash");

    close(client);
    finish(f);
}

// 9. Phase 4 Wave 2A: native "timeline" live RPCs (applyOp, applyBatch + failedIndex rollback,
//    idSeed minting, timeline_sequences SQL column sync, allowIndependent disjoint markers <-> clips
//    rebase + overlapping conflict rejection, requiresMutationId, groupId 500 ms coalescing,
//    undo/redo + getDeltasSince contiguity, checkpoint creating timeline_sequence_versions row, uiHint).
void timelineLiveEndToEnd() {
    const Fixture f = makeFixture("doclive-timeline", 1);
    const std::string projId = f.users.at("1").at("projectId").get<std::string>();
    const std::string tlId = hex32();
    const std::string clipAssetId = hex32();
    const std::string now = "2026-12-26T11:20:00.000Z";
    const fs::path diskPath = f.folder("1") / "Timelines" / "Demo.timeline.json";
    fs::create_directories(diskPath.parent_path());
    {
        std::ofstream out(diskPath, std::ios::binary);
        out << R"({"format":"nodetool.timeline","version":1,"id":")" << tlId
            << R"(","fps":30,"width":1920,"height":1080,"duration_ms":0,"document":{"tracks":[],"clips":[],"markers":[]}})" << "\n";
    }
    const std::string initialHash = wire::sha256Hex(readFile(diskPath));
    execSql(f.database,
            "INSERT INTO timeline_sequences (id, user_id, project_id, name, fps, width, height, duration_ms, document, "
            "file_path, file_hash, schema_version, revision, created_at, updated_at) VALUES ('" +
                tlId + "', '1', '" + projId + "', 'Initial Cut', 30, 1920, 1080, 0, "
                "'{\"tracks\":[],\"clips\":[],\"markers\":[]}', 'Timelines/Demo.timeline.json', '" + initialHash +
                "', 1, 0, '" + now + "', '" + now + "');");

    auto client = connect(f.database);
    const std::string tabA = hex32();

    // 1. getSnapshot hydrates SQL columns (name, fps, width, height, durationMs) onto document.
    const Json snap0 = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "timeline"}, {"id", tlId}}).wait(), "timeline snap0"));
    require(snap0.at("kind") == "timeline" && snap0.at("revision") == 0, "timeline snap0 rev 0");
    require(snap0.at("document").at("name") == "Initial Cut" && snap0.at("document").at("fps") == 30 &&
                snap0.at("document").at("width") == 1920 && snap0.at("document").at("height") == 1080 &&
                snap0.at("document").at("durationMs") == 0,
            "timeline snapshot hydrated SQL metadata columns");

    // 2. applyOp createTrack with deterministic idSeed minting -> rev 1.
    const std::string mutTrack = hex32();
    const Json trackRes = decodeReply(okValue(client->call("documents.applyOp",
                                                           {{"kind", "timeline"},
                                                            {"id", tlId},
                                                            {"op", {{"op", "createTrack"}, {"type", "video"}, {"name", "V1"}}},
                                                            {"expectedRevision", 0},
                                                            {"mutationId", mutTrack},
                                                            {"idSeed", mutTrack},
                                                            {"label", "Create V1"},
                                                            {"editingInstance", tabA}}).wait(),
                                              "timeline createTrack"));
    require(trackRes.at("revision") == 1 && trackRes.at("replayed") == false, "timeline track rev 0->1");
    require(trackRes.contains("idMap") && trackRes.at("idMap").contains("track"), "createTrack minted track id");
    const std::string trackId = trackRes.at("idMap").at("track").get<std::string>();
    require(trackId.size() == 32, "minted trackId is 32-hex");
    require(querySqlText(f.database, "SELECT file_hash FROM timeline_sequences WHERE id = '" + tlId + "'").empty(),
            "timeline live commit set file_hash = NULL");

    // 3. requiresMutationId: missing -> dependency_failed Conflict; present -> addClip succeeds (rev 2)!
    const auto depMissing = client->call("documents.applyOp",
                                         {{"kind", "timeline"},
                                          {"id", tlId},
                                          {"op", {{"op", "markers.add"}, {"timeMs", 100}, {"label", "Intro"}}},
                                          {"expectedRevision", 1},
                                          {"mutationId", hex32()},
                                          {"requiresMutationId", hex32()}}).wait();
    require(!depMissing && depMissing.error().code == Errc::Conflict, "timeline missing requiresMutationId rejected");

    const std::string mutClip1 = hex32();
    const Json clip1Res = decodeReply(okValue(client->call("documents.applyOp",
                                                           {{"kind", "timeline"},
                                                            {"id", tlId},
                                                            {"op",
                                                             {{"op", "addClip"},
                                                              {"clip",
                                                               {{"trackId", trackId},
                                                                {"mediaType", "video"},
                                                                {"name", "Shot 1"},
                                                                {"startMs", 0},
                                                                {"durationMs", 2500},
                                                                {"assetId", clipAssetId}}}}},
                                                            {"expectedRevision", 1},
                                                            {"mutationId", mutClip1},
                                                            {"idSeed", mutClip1},
                                                            {"requiresMutationId", mutTrack},
                                                            {"label", "Add Shot 1"},
                                                            {"editingInstance", tabA}}).wait(),
                                              "timeline addClip"));
    require(clip1Res.at("revision") == 2 && clip1Res.contains("idMap") && clip1Res.at("idMap").contains("clip"),
            "addClip rev 2 + minted clip id");
    const std::string clip1Id = clip1Res.at("idMap").at("clip").get<std::string>();
    require(querySqlText(f.database, "SELECT duration_ms FROM timeline_sequences WHERE id = '" + tlId + "'") == "2500",
            "addClip synced timeline_sequences.duration_ms=2500");
    require(querySqlText(f.database,
                         "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type = 'timeline' AND document_id = '" +
                             tlId + "' AND file = '" + clipAssetId + "'") == "2",
            "timeline syncDocumentAssetRefs recorded viewer+editor refs");

    // 4. allowIndependent disjoint-domain rebase (`markers` over intervening `clips` at stale expectedRevision=1 -> rev 3)!
    const std::string mutMarkerRebase = hex32();
    const Json rebaseRes = decodeReply(okValue(client->call("documents.applyOp",
                                                            {{"kind", "timeline"},
                                                             {"id", tlId},
                                                             {"op", {{"op", "markers.add"}, {"timeMs", 1000}, {"label", "Beat 1"}}},
                                                             {"expectedRevision", 1},
                                                             {"mutationId", mutMarkerRebase},
                                                             {"idSeed", mutMarkerRebase},
                                                             {"allowIndependent", true},
                                                             {"label", "Add marker"}}).wait(),
                                               "timeline allowIndependent marker rebase"));
    require(rebaseRes.at("baseRevision") == 2 && rebaseRes.at("revision") == 3 && rebaseRes.at("rebasedFrom") == 1,
            "disjoint markers.add rebased cleanly from expectedRevision=1 onto rev 2 -> rev 3");
    require(rebaseRes.contains("idMap") && rebaseRes.at("idMap").contains("marker"), "rebased marker minted id");
    const std::string marker1Id = rebaseRes.at("idMap").at("marker").get<std::string>();

    // Idempotent replay of rebased mutation restores rebasedFrom and idMap!
    const Json rebaseReplay = decodeReply(okValue(client->call("documents.applyOp",
                                                               {{"kind", "timeline"},
                                                                {"id", tlId},
                                                                {"op", {{"op", "markers.add"}, {"timeMs", 1000}, {"label", "Beat 1"}}},
                                                                {"expectedRevision", 1},
                                                                {"mutationId", mutMarkerRebase},
                                                                {"idSeed", mutMarkerRebase},
                                                                {"allowIndependent", true},
                                                                {"label", "Add marker"}}).wait(),
                                                  "timeline rebased replay"));
    require(rebaseReplay.at("replayed") == true && rebaseReplay.at("rebasedFrom") == 1 &&
                rebaseReplay.at("idMap").at("marker") == marker1Id,
            "rebased replay preserved rebasedFrom and marker idMap");

    // Reverse direction: clips op at stale expectedRevision=2 rebases cleanly over intervening markers edit (rev 3 -> rev 4)!
    const std::string mutClipRebase = hex32();
    const Json clipRebaseRes = decodeReply(okValue(client->call("documents.applyOp",
                                                                {{"kind", "timeline"},
                                                                 {"id", tlId},
                                                                 {"op", {{"op", "patchClip"}, {"clipId", clip1Id}, {"patch", {{"name", "Shot 1A"}}}}},
                                                                 {"expectedRevision", 2},
                                                                 {"mutationId", mutClipRebase},
                                                                 {"allowIndependent", true},
                                                                 {"groupId", "clip-rename:" + clip1Id},
                                                                 {"label", "Rename clip"},
                                                                 {"editingInstance", tabA}}).wait(),
                                                   "timeline allowIndependent clip rebase"));
    require(clipRebaseRes.at("baseRevision") == 3 && clipRebaseRes.at("revision") == 4 && clipRebaseRes.at("rebasedFrom") == 2,
            "disjoint patchClip rebased cleanly from expectedRevision=2 onto rev 3 -> rev 4");

    // Overlapping domain conflict rejection even with allowIndependent: true!
    // (a) markers op at stale expectedRevision=1 spans rev 2 (clips) AND rev 3 (markers) -> overlapping!
    const auto overlapMarker = client->call("documents.applyOp",
                                            {{"kind", "timeline"},
                                             {"id", tlId},
                                             {"op", {{"op", "markers.add"}, {"timeMs", 2000}, {"label", "Overlap"}}},
                                             {"expectedRevision", 1},
                                             {"mutationId", hex32()},
                                             {"allowIndependent", true}}).wait();
    require(!overlapMarker && overlapMarker.error().code == Errc::Conflict,
            "overlapping markers rebase refused with Conflict");
    // (b) clips op at stale expectedRevision=3 spans rev 4 (clips) -> overlapping!
    const auto overlapClip = client->call("documents.applyOp",
                                          {{"kind", "timeline"},
                                           {"id", tlId},
                                           {"op", {{"op", "patchClip"}, {"clipId", clip1Id}, {"patch", {{"name", "Overlap"}}}}},
                                           {"expectedRevision", 3},
                                           {"mutationId", hex32()},
                                           {"allowIndependent", true}}).wait();
    require(!overlapClip && overlapClip.error().code == Errc::Conflict,
            "overlapping clips rebase refused with Conflict");
    // (c) tracks op is never independent even when intervening rev 4 is clips!
    const auto nonIndepTrack = client->call("documents.applyOp",
                                            {{"kind", "timeline"},
                                             {"id", tlId},
                                             {"op", {{"op", "createTrack"}, {"type", "audio"}, {"name", "A1"}}},
                                             {"expectedRevision", 3},
                                             {"mutationId", hex32()},
                                             {"allowIndependent", true}}).wait();
    require(!nonIndepTrack && nonIndepTrack.error().code == Errc::Conflict,
            "tracks op refused for allowIndependent rebase");

    // 5. groupId 500 ms coalescing: second rename on same groupId folds into rev 4's undo entry -> rev 5, undoDepth stays 4!
    const Json coalescedRename = decodeReply(okValue(client->call("documents.applyOp",
                                                                  {{"kind", "timeline"},
                                                                   {"id", tlId},
                                                                   {"op", {{"op", "patchClip"}, {"clipId", clip1Id}, {"patch", {{"name", "Shot 1 Final"}}}}},
                                                                   {"expectedRevision", 4},
                                                                   {"mutationId", hex32()},
                                                                   {"groupId", "clip-rename:" + clip1Id},
                                                                   {"label", "Rename clip"},
                                                                   {"editingInstance", tabA}}).wait(),
                                                     "timeline coalesced rename"));
    require(coalescedRename.at("revision") == 5 && coalescedRename.at("history").at("undoDepth") == 4,
            "timeline 500 ms groupId coalesced into 1 undo entry (depth 4)");

    // 6. applyBatch failure rolls back atomically with failedIndex=1!
    {
        Raw rawCheck = Raw::open(f.database);
        const auto badId = rawCheck.request("documents.applyBatch",
                                            {{"kind", "timeline"},
                                             {"id", tlId},
                                             {"ops",
                                              {{{"op", "setTimelineMeta"}, {"name", "RolledBackCut"}, {"fps", 60}},
                                               {{"op", "patchClip"}, {"clipId", "missing-clip"}, {"patch", {{"name", "Nope"}}}}}},
                                             {"expectedRevision", 5},
                                             {"mutationId", hex32()}});
        const wire::Response badResp = rawCheck.response(badId);
        require(!badResp.ok() && badResp.error.has_value() && badResp.error->data.contains("failedIndex") &&
                    badResp.error->data.at("failedIndex") == 1,
                "timeline failed batch rolled back with failedIndex=1");
    }
    require(querySqlText(f.database, "SELECT name FROM timeline_sequences WHERE id = '" + tlId + "'") == "Initial Cut" &&
                querySqlText(f.database, "SELECT fps FROM timeline_sequences WHERE id = '" + tlId + "'") == "30",
            "timeline failed batch left SQL name/fps untouched");

    // 7. Valid applyBatch updates SQL columns (name, fps, width, height, duration_ms) & stores clean inner JSON!
    const std::string mutBatch = hex32();
    const Json batchRes = decodeReply(okValue(client->call("documents.applyBatch",
                                                           {{"kind", "timeline"},
                                                            {"id", tlId},
                                                            {"ops",
                                                             {{{"op", "setTimelineMeta"},
                                                               {"name", "Director Cut"},
                                                               {"fps", 24},
                                                               {"width", 3840},
                                                               {"height", 2160}},
                                                              {{"op", "addClip"},
                                                               {"clip",
                                                                {{"trackId", trackId},
                                                                 {"mediaType", "video"},
                                                                 {"name", "Shot 2"},
                                                                 {"startMs", 2500},
                                                                 {"durationMs", 1500}}}}}},
                                                            {"expectedRevision", 5},
                                                            {"mutationId", mutBatch},
                                                            {"idSeed", mutBatch},
                                                            {"label", "4K & Shot 2"}}).wait(),
                                              "timeline applyBatch"));
    require(batchRes.at("revision") == 6 && batchRes.at("history").at("undoDepth") == 5, "timeline batch rev 6");
    require(querySqlText(f.database, "SELECT name FROM timeline_sequences WHERE id = '" + tlId + "'") == "Director Cut" &&
                querySqlText(f.database, "SELECT fps FROM timeline_sequences WHERE id = '" + tlId + "'") == "24" &&
                querySqlText(f.database, "SELECT width FROM timeline_sequences WHERE id = '" + tlId + "'") == "3840" &&
                querySqlText(f.database, "SELECT height FROM timeline_sequences WHERE id = '" + tlId + "'") == "2160" &&
                querySqlText(f.database, "SELECT duration_ms FROM timeline_sequences WHERE id = '" + tlId + "'") == "4000",
            "timeline batch synced all SQL metadata columns");
    const Json storedDoc = Json::parse(querySqlText(f.database, "SELECT document FROM timeline_sequences WHERE id = '" + tlId + "'"));
    require(!storedDoc.contains("name") && !storedDoc.contains("fps") && !storedDoc.contains("width") &&
                !storedDoc.contains("height") && !storedDoc.contains("durationMs") && storedDoc.at("clips").size() == 2,
            "timeline_sequences.document stores clean inner JSON");

    // 8. Undo x2 reverts batch (SQL metadata + Shot 2) and entire coalesced clip rename!
    const Json undo1 = decodeReply(okValue(client->call("documents.undo",
                                                        {{"kind", "timeline"}, {"id", tlId}, {"expectedRevision", 6}, {"mutationId", hex32()}}).wait(),
                                           "timeline undo batch"));
    require(undo1.at("revision") == 7, "timeline undo 1 rev 7");
    require(querySqlText(f.database, "SELECT name FROM timeline_sequences WHERE id = '" + tlId + "'") == "Initial Cut" &&
                querySqlText(f.database, "SELECT fps FROM timeline_sequences WHERE id = '" + tlId + "'") == "30" &&
                querySqlText(f.database, "SELECT duration_ms FROM timeline_sequences WHERE id = '" + tlId + "'") == "2500",
            "timeline undo restored SQL columns");

    const Json undo2 = decodeReply(okValue(client->call("documents.undo",
                                                        {{"kind", "timeline"}, {"id", tlId}, {"expectedRevision", 7}, {"mutationId", hex32()}}).wait(),
                                           "timeline undo coalesced"));
    require(undo2.at("revision") == 8, "timeline undo 2 rev 8");
    const Json snapUndo2 = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "timeline"}, {"id", tlId}}).wait(), "tl snap undo2"));
    require(snapUndo2.at("document").at("clips")[0].at("name") == "Shot 1",
            "undoing coalesced groupId reverted both clip renames back to Shot 1");

    // Redo x2 restores coalesced rename AND batch!
    (void)okValue(client->call("documents.redo",
                               {{"kind", "timeline"}, {"id", tlId}, {"expectedRevision", 8}, {"mutationId", hex32()}}).wait(),
                  "timeline redo 1");
    const Json snapRedo1 = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "timeline"}, {"id", tlId}}).wait(), "tl snap redo1"));
    require(snapRedo1.at("document").at("clips")[0].at("name") == "Shot 1 Final",
            "redoing coalesced groupId restored Shot 1 Final");

    (void)okValue(client->call("documents.redo",
                               {{"kind", "timeline"}, {"id", tlId}, {"expectedRevision", 9}, {"mutationId", hex32()}}).wait(),
                  "timeline redo 2");
    require(querySqlText(f.database, "SELECT name FROM timeline_sequences WHERE id = '" + tlId + "'") == "Director Cut" &&
                querySqlText(f.database, "SELECT duration_ms FROM timeline_sequences WHERE id = '" + tlId + "'") == "4000",
            "timeline redo 2 restored SQL metadata and duration_ms=4000");

    // 9. getDeltasSince(0) contiguity across 1..10 (apply + rebase + undo + redo)!
    const Json deltas = decodeReply(okValue(client->call("documents.getDeltasSince",
                                                         {{"kind", "timeline"}, {"id", tlId}, {"fromRevision", 0}}).wait(),
                                            "timeline getDeltasSince"));
    require(deltas.at("fullReloadRequired") == false && deltas.at("currentRevision") == 10 && deltas.at("deltas").size() == 10,
            "timeline 10 contiguous deltas across apply/rebase/undo/redo");

    // 10. uiHint (timeline_seek) live fanout without advancing feed head!
    const std::uint64_t headBeforeHint = status(*client).at("head").get<std::uint64_t>();
    Raw rawSub = Raw::open(f.database);
    (void)rawSub.call("changes.subscribe", {{"kinds", {"timeline"}}, {"id", tlId}});
    (void)okValue(client->call("documents.uiHint",
                               {{"kind", "timeline"},
                                {"id", tlId},
                                {"hintType", "timeline_seek"},
                                {"payload", {{"timeMs", 1500}}},
                                {"editingInstance", tabA}}).wait(),
                  "timeline uiHint");
    const wire::Frame hintFrame = need(rawSub.read(milliseconds(5000)), "timeline live uiHint frame");
    const auto parsedHint = okValue(wire::parseEventFrame(hintFrame.header), "parse timeline uiHint");
    require(parsedHint.event && parsedHint.event->change == wire::Change::UiHint && parsedHint.event->kind == "timeline" &&
                parsedHint.event->uiHint.at("hintType") == "timeline_seek",
            "timeline uiHint received live");
    require(status(*client).at("head").get<std::uint64_t>() == headBeforeHint, "timeline uiHint did not advance feed head");

    // 11. checkpoint flushes folder file synchronously AND creates a timeline_sequence_versions row returning versionId!
    const Json cp = decodeReply(okValue(client->call("documents.checkpoint",
                                                     {{"kind", "timeline"},
                                                      {"id", tlId},
                                                      {"expectedRevision", 10},
                                                      {"name", "Cut v1"},
                                                      {"saveType", "checkpoint"}}).wait(),
                                        "timeline checkpoint"));
    require(cp.at("revision") == 10 && cp.contains("fileHash") && cp.contains("versionId"),
            "timeline checkpoint flushed file and returned versionId");
    const std::string verId = cp.at("versionId").get<std::string>();
    require(querySqlText(f.database, "SELECT COUNT(*) FROM timeline_sequence_versions WHERE id = '" + verId +
                                         "' AND timeline_id = '" + tlId + "' AND name = 'Cut v1' AND fps = 24 AND duration_ms = 4000") == "1",
            "timeline checkpoint inserted timeline_sequence_versions draft row");
    const std::string diskText = readFile(diskPath);
    require(diskText.find("Shot 1 Final") != std::string::npos && diskText.find(clipAssetId) != std::string::npos,
            "timeline checkpoint wrote latest document to disk");
    require(querySqlText(f.database, "SELECT file_hash FROM timeline_sequences WHERE id = '" + tlId + "'") ==
                cp.at("fileHash").get<std::string>(),
            "timeline checkpoint updated file_hash");

    close(client);
    finish(f);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {{"wire-and-feed-caps", wireAndFeedCaps},
                                 {"grants-kind-alignment", grantsKindAlignment},
                                 {"workflow-live-e2e", workflowLiveEndToEnd},
                                 {"commit-patch-and-storage-authority", commitPatchAndStorageAuthority},
                                 {"legacy-rows-write-compat", legacyRowsWriteCompatibility},
                                 {"drain-flush-and-startup-recovery", drainFlushAndStartupCrashRecovery},
                                 {"script-live-e2e", scriptLiveEndToEnd},
                                 {"storyboard-live-e2e", storyboardLiveEndToEnd},
                                 {"timeline-live-e2e", timelineLiveEndToEnd}});
} catch (...) {
    return EXIT_FAILURE;
}
