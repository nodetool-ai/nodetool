// tst_daemon_documents_live: Phase 1 Wave 2A verification for `documents.live.v1`
// (D1, D2 §4-5, D4 §1, D7 Phase 1, Testing Decisions §1/§5/§6).
#include "daemon_test.h"

#include "feed.h"
#include "grants.h"
#include "nodetool/daemon/wire/messages.h"
#include "save_sql.h"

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
    sqlite3* raw = nullptr;
    const int openRc = sqlite3_open(database.string().c_str(), &raw);
    server::savesql::Db db(raw);
    require(openRc == SQLITE_OK && db, "sqlite3_open failed");
    char* rawErr = nullptr;
    const int rc = sqlite3_exec(db.get(), stmt.c_str(), nullptr, nullptr, &rawErr);
    std::unique_ptr<char, decltype(&sqlite3_free)> err(rawErr, &sqlite3_free);
    const std::string msg = err ? err.get() : "";
    require(rc == SQLITE_OK, "sqlite3_exec failed: " + msg + " SQL=" + stmt);
}

std::string querySqlText(const fs::path& database, const std::string& query) {
    sqlite3* raw = nullptr;
    const int openRc = sqlite3_open(database.string().c_str(), &raw);
    server::savesql::Db db(raw);
    require(openRc == SQLITE_OK && db, "sqlite3_open failed");
    server::savesql::Statement stmt(db.get(), query);
    require(!stmt.failed(), std::string("sqlite3_prepare_v2 failed: ") + sqlite3_errmsg(db.get()));
    std::string out;
    if (stmt.row()) {
        const auto row = stmt.all();
        if (!row.empty()) {
            const auto& val = row.begin()->second;
            if (const auto* s = std::get_if<std::string>(&val)) out = *s;
            else if (const auto* i = std::get_if<std::int64_t>(&val)) out = std::to_string(*i);
            else if (const auto* d = std::get_if<double>(&val)) out = std::to_string(*d);
        }
    }
    require(!stmt.failed(), std::string("sqlite3_step failed: ") + sqlite3_errmsg(db.get()));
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
    const std::string flushedRel = querySqlText(f.database, "SELECT file_path FROM nodetool_workflows WHERE id = '" + wfId + "'");
    const fs::path flushedPath = f.folder("1") / wire::pathFromUtf8(flushedRel);
    require(flushedRel == "Workflows/ScheduledFlow.workflow.json" && !fs::exists(wfDiskPath),
            "CPP-141: workflow rename moved project file on checkpoint");
    const std::string flushedText = readFile(flushedPath);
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
    const std::string scriptRel = querySqlText(f.database, "SELECT file_path FROM scripts WHERE id = '" + scriptId + "'");
    const fs::path scriptFlushedPath = f.folder("1") / wire::pathFromUtf8(scriptRel);
    require(fs::exists(scriptFlushedPath) && (scriptRel == "Scripts/Demo.script.json" || !fs::exists(diskPath)),
            "CPP-141: script rename moved project file on checkpoint");
    const std::string diskText = readFile(scriptFlushedPath);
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
    const std::string sbRel = querySqlText(f.database, "SELECT file_path FROM storyboards WHERE id = '" + sbId + "'");
    const fs::path sbFlushedPath = f.folder("1") / wire::pathFromUtf8(sbRel);
    require(sbRel == "Storyboards/Director Cut.storyboard.json" && !fs::exists(diskPath),
            "CPP-141: storyboard rename moved project file on checkpoint");
    const std::string diskText = readFile(sbFlushedPath);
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
    const std::string tlRel = querySqlText(f.database, "SELECT file_path FROM timeline_sequences WHERE id = '" + tlId + "'");
    const fs::path tlFlushedPath = f.folder("1") / wire::pathFromUtf8(tlRel);
    require(fs::exists(tlFlushedPath) && (tlRel == "Timelines/Demo.timeline.json" || !fs::exists(diskPath)),
            "CPP-141: timeline rename moved project file on checkpoint");
    const std::string diskText = readFile(tlFlushedPath);
    require(diskText.find("Shot 1 Final") != std::string::npos && diskText.find(clipAssetId) != std::string::npos,
            "timeline checkpoint wrote latest document to disk");
    require(querySqlText(f.database, "SELECT file_hash FROM timeline_sequences WHERE id = '" + tlId + "'") ==
                cp.at("fileHash").get<std::string>(),
            "timeline checkpoint updated file_hash");

    close(client);
    finish(f);
}

// 10. Phase 5 Wave 2A: native "text-document" live RPCs (sync PreparedBatch read-your-writes,
//     ExtraDocumentCore applyOp/applyBatch + failedIndex rollback, unified-diff commitPatch +
//     native C++ unified-diff undo/redo, getDeltasSince contiguity, text_document_versions checkpoint).
void textDocumentLiveEndToEnd() {
    const Fixture f = makeFixture("doclive-textdoc", 1);
    const std::string projId = f.users.at("1").at("projectId").get<std::string>();
    const std::string assetId = hex32();
    const std::string now = "2026-12-26T12:00:00.000Z";
    const fs::path docPath = f.folder("1") / "Notes" / "live.md";
    fs::create_directories(docPath.parent_path());
    const std::string initialText = "alpha\nbeta\ngamma\n";
    { std::ofstream(docPath, std::ios::binary) << initialText; }
    execSql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, name, content_type, size, workspace_path, content_hash, revision, created_at, updated_at) VALUES ('" +
                assetId + "', '1', '" + projId + "', 'live.md', 'text/markdown', " +
                std::to_string(initialText.size()) + ", 'Notes/live.md', '" + wire::sha256Hex(initialText) +
                "', 0, '" + now + "', '" + now + "');");

    auto client = connect(f.database);
    const std::string tabA = hex32();

    // 1. applyOp (replaceLines) -> synchronous PreparedBatch read-your-writes on disk!
    const Json op1 = decodeReply(okValue(client->call("documents.applyOp",
                                                      {{"kind", "text-document"},
                                                       {"id", assetId},
                                                       {"op", {{"op", "replaceLines"}, {"startLine", 1}, {"endLine", 2}, {"lines", {"BETA"}}}},
                                                       {"expectedRevision", 0},
                                                       {"mutationId", hex32()},
                                                       {"label", "Uppercase beta"},
                                                       {"editingInstance", tabA}}).wait(),
                                         "text-document replaceLines"));
    require(op1.at("revision") == 1, "text-document rev 1");
    require(readFile(docPath) == "alpha\nBETA\ngamma\n", "text-document sync PreparedBatch read-your-writes");

    // 2. applyBatch failure rolls back atomically with failedIndex=1 and leaves disk unchanged!
    {
        Raw rawCheck = Raw::open(f.database);
        const auto badId = rawCheck.request("documents.applyBatch",
                                            {{"kind", "text-document"},
                                             {"id", assetId},
                                             {"ops",
                                              {{{"op", "insertText"}, {"offset", 0}, {"text", "# "}},
                                               {{"op", "replaceRange"}, {"startOffset", 9999}, {"endOffset", 10000}, {"insertText", "bad"}}}},
                                             {"expectedRevision", 1},
                                             {"mutationId", hex32()}});
        const wire::Response badResp = rawCheck.response(badId);
        require(!badResp.ok() && badResp.error.has_value() && badResp.error->data.contains("failedIndex") &&
                    badResp.error->data.at("failedIndex") == 1,
                "text-document failed batch reports failedIndex=1");
    }
    require(readFile(docPath) == "alpha\nBETA\ngamma\n", "text-document failed batch left disk unchanged");

    // 3. commitPatch with raw POSIX unified diff (no fileBytes, computed via patch_engine.h) + native C++ undo/redo!
    const std::string fwdDiff = "@@ -1,3 +1,3 @@\n alpha\n BETA\n-gamma\n+GAMMA\n";
    const std::string invDiff = "@@ -1,3 +1,3 @@\n alpha\n BETA\n-GAMMA\n+gamma\n";
    const Json cpPatch = decodeReply(okValue(client->call("documents.commitPatch",
                                                          {{"kind", "text-document"},
                                                           {"id", assetId},
                                                           {"expectedRevision", 1},
                                                           {"mutationId", hex32()},
                                                           {"payloadFormat", "patch"},
                                                           {"forwardPayload", fwdDiff},
                                                           {"inversePayload", invDiff},
                                                           {"label", "Uppercase gamma"}}).wait(),
                                             "text-document unified diff commitPatch"));
    require(cpPatch.at("revision") == 2, "text-document patch rev 2");
    require(readFile(docPath) == "alpha\nBETA\nGAMMA\n", "text-document unified diff applied synchronously to disk");

    // Undo unified diff -> restores gamma!
    const Json undo1 = decodeReply(okValue(client->call("documents.undo",
                                                        {{"kind", "text-document"}, {"id", assetId}, {"expectedRevision", 2}, {"mutationId", hex32()}}).wait(),
                                           "text-document undo unified diff"));
    require(undo1.at("revision") == 3 && readFile(docPath) == "alpha\nBETA\ngamma\n",
            "text-document native C++ unified-diff undo restored gamma");

    // Undo delta -> restores beta!
    const Json undo2 = decodeReply(okValue(client->call("documents.undo",
                                                        {{"kind", "text-document"}, {"id", assetId}, {"expectedRevision", 3}, {"mutationId", hex32()}}).wait(),
                                           "text-document undo delta"));
    require(undo2.at("revision") == 4 && readFile(docPath) == initialText,
            "text-document native C++ delta undo restored initial text");

    // Redo x2 -> restores BETA and GAMMA!
    (void)okValue(client->call("documents.redo",
                               {{"kind", "text-document"}, {"id", assetId}, {"expectedRevision", 4}, {"mutationId", hex32()}}).wait(),
                  "text-document redo delta");
    require(readFile(docPath) == "alpha\nBETA\ngamma\n", "text-document redo delta restored BETA");
    (void)okValue(client->call("documents.redo",
                               {{"kind", "text-document"}, {"id", assetId}, {"expectedRevision", 5}, {"mutationId", hex32()}}).wait(),
                  "text-document redo unified diff");
    require(readFile(docPath) == "alpha\nBETA\nGAMMA\n", "text-document redo unified diff restored GAMMA");

    // 4. Checkpoint writes text_document_versions row with latest content!
    const Json cp = decodeReply(okValue(client->call("documents.checkpoint",
                                                     {{"kind", "text-document"},
                                                      {"id", assetId},
                                                      {"expectedRevision", 6},
                                                      {"name", "Draft 1"},
                                                      {"saveType", "checkpoint"}}).wait(),
                                        "text-document checkpoint"));
    require(cp.at("revision") == 6 && cp.contains("versionId"), "text-document checkpoint returned versionId");
    require(querySqlText(f.database, "SELECT content FROM text_document_versions WHERE id = '" +
                                         cp.at("versionId").get<std::string>() + "'") == "alpha\nBETA\nGAMMA\n",
            "text_document_versions captured latest disk content");

    close(client);
    finish(f);
}

// 11. Phase 5 Wave 2A: native "model3d" live RPCs (sync .glb write, pre-overwrite .nodetool/undo-blobs/<sha256>
//     preservation, undo/redo byte swap, blob GC on redo-branch prune and on asset delete, ExtraDocumentCore applyOp).
void model3dLiveEndToEnd() {
    const Fixture f = makeFixture("doclive-model3d", 1);
    const std::string projId = f.users.at("1").at("projectId").get<std::string>();
    const std::string glbId = hex32();
    const std::string now = "2026-12-26T12:10:00.000Z";
    const fs::path glbPath = f.folder("1") / "Models" / "hero.glb";
    const fs::path blobDir = f.folder("1") / ".nodetool" / "undo-blobs";
    fs::create_directories(glbPath.parent_path());

    const std::string v0 = "glTF_BINARY_V0";
    const std::string v1 = "glTF_BINARY_V1_SCALED";
    const std::string v2 = "glTF_BINARY_V2_BRANCH_A";
    const std::string v3 = "glTF_BINARY_V3_BRANCH_B";
    const std::string h0 = wire::sha256Hex(v0);
    const std::string h1 = wire::sha256Hex(v1);
    const std::string h2 = wire::sha256Hex(v2);
    const std::string h3 = wire::sha256Hex(v3);
    { std::ofstream(glbPath, std::ios::binary) << v0; }
    execSql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, name, content_type, size, workspace_path, content_hash, revision, created_at, updated_at) VALUES ('" +
                glbId + "', '1', '" + projId + "', 'hero.glb', 'model/gltf-binary', " + std::to_string(v0.size()) +
                ", 'Models/hero.glb', '" + h0 + "', 0, '" + now + "', '" + now + "');");

    auto client = connect(f.database);

    // Commit v0 -> v1 -> v2 via snapshot_ref: preserves prior .glb bytes into .nodetool/undo-blobs/<sha256>!
    (void)okValue(client->call("documents.commitPatch",
                               {{"kind", "model3d"},
                                {"id", glbId},
                                {"expectedRevision", 0},
                                {"mutationId", hex32()},
                                {"payloadFormat", "snapshot_ref"},
                                {"forwardPayload", h1},
                                {"inversePayload", h0}},
                               bytes(v1)).wait(),
                  "model3d v0->v1");
    require(readFile(glbPath) == v1, "model3d v1 written synchronously");
    require(fs::exists(blobDir / h0) && readFile(blobDir / h0) == v0, "prior v0 .glb preserved in undo-blobs");
    require(fs::exists(blobDir / h1) && readFile(blobDir / h1) == v1, "v1 .glb stored in undo-blobs");

    (void)okValue(client->call("documents.commitPatch",
                               {{"kind", "model3d"},
                                {"id", glbId},
                                {"expectedRevision", 1},
                                {"mutationId", hex32()},
                                {"payloadFormat", "snapshot_ref"},
                                {"forwardPayload", h2},
                                {"inversePayload", h1}},
                               bytes(v2)).wait(),
                  "model3d v1->v2");
    require(readFile(glbPath) == v2 && fs::exists(blobDir / h2), "model3d v2 written and blob stored");

    // Undo v2 -> v1, redo v1 -> v2, then undo back to v1!
    (void)okValue(client->call("documents.undo",
                               {{"kind", "model3d"}, {"id", glbId}, {"expectedRevision", 2}, {"mutationId", hex32()}}).wait(),
                  "model3d undo v2->v1");
    require(readFile(glbPath) == v1, "model3d undo swapped back to v1");
    (void)okValue(client->call("documents.redo",
                               {{"kind", "model3d"}, {"id", glbId}, {"expectedRevision", 3}, {"mutationId", hex32()}}).wait(),
                  "model3d redo v1->v2");
    require(readFile(glbPath) == v2, "model3d redo swapped back to v2");
    (void)okValue(client->call("documents.undo",
                               {{"kind", "model3d"}, {"id", glbId}, {"expectedRevision", 4}, {"mutationId", hex32()}}).wait(),
                  "model3d undo v2->v1 again");
    require(readFile(glbPath) == v1, "model3d back at v1 before branch divergence");

    // Commit v1 -> v3: clears the 'undone' v2 branch -> GC sweeps h2 while preserving h0, h1, h3!
    (void)okValue(client->call("documents.commitPatch",
                               {{"kind", "model3d"},
                                {"id", glbId},
                                {"expectedRevision", 5},
                                {"mutationId", hex32()},
                                {"payloadFormat", "snapshot_ref"},
                                {"forwardPayload", h3},
                                {"inversePayload", h1}},
                               bytes(v3)).wait(),
                  "model3d v1->v3");
    require(readFile(glbPath) == v3, "model3d v3 written synchronously");
    require(!fs::exists(blobDir / h2), "unreferenced pruned v2 blob swept by GC under FolderLock");
    require(fs::exists(blobDir / h0) && fs::exists(blobDir / h1) && fs::exists(blobDir / h3),
            "still-referenced h0, h1, h3 blobs preserved by GC");

    // ExtraDocumentCore applyOp + undo/redo on model3d scene metadata leaves binary .glb intact!
    const std::string mutObj = hex32();
    const Json addObjRes = decodeReply(okValue(client->call("documents.applyOp",
                                                            {{"kind", "model3d"},
                                                             {"id", glbId},
                                                             {"op", {{"op", "add_object"}, {"kind", "box"}, {"name", "Crate"}, {"position", {1, 2, 3}}}},
                                                             {"expectedRevision", 6},
                                                             {"mutationId", mutObj},
                                                             {"idSeed", mutObj}}).wait(),
                                               "model3d applyOp add_object"));
    require(addObjRes.at("revision") == 7 && addObjRes.at("idMap").contains("object"), "model3d add_object minted id");
    require(readFile(glbPath) == v3, "model3d metadata applyOp preserved binary .glb bytes");
    const Json m3dSnap = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "model3d"}, {"id", glbId}}).wait(), "model3d snap"));
    require(!m3dSnap.at("document").contains("objects") &&
                m3dSnap.at("document").at("scene").at("objects").size() == 1 &&
                m3dSnap.at("document").at("scene").at("objects")[0].at("name") == "Crate",
            "model3d snapshot hydrated scene envelope");
    // CARBON-CRIT-4: writes persist canonical metadata["scene"] (not legacy metadata["model3d_scene"]).
    const Json savedMeta = Json::parse(querySqlText(f.database, "SELECT metadata FROM nodetool_assets WHERE id = '" + glbId + "'"));
    require(savedMeta.contains("scene") && savedMeta.at("scene").at("objects").size() == 1 && !savedMeta.contains("model3d_scene"),
            "model3d persisted under metadata.scene without legacy model3d_scene");
    const Json m3dCp = decodeReply(okValue(client->call("documents.checkpoint", {{"kind", "model3d"}, {"id", glbId}}).wait(), "model3d checkpoint"));
    require(!m3dCp.contains("versionId"), "model3d has no draft version table");

    // Deleting the model3d asset removes self-owned undo entries AND sweeps all now-unreferenced undo blobs!
    (void)okValue(client->call("assets.delete", {{"id", glbId}}).wait(), "delete model3d asset");
    require(!fs::exists(blobDir / h0) && !fs::exists(blobDir / h1) && !fs::exists(blobDir / h3),
            "deleting model3d asset swept all unreferenced undo blobs under FolderLock");

    close(client);
    finish(f);
}

// 12. Phase 5 Wave 2A: native "game" live RPCs (sync <source_root>/draft.json write,
//     games.revision increment, pre-overwrite undo-blob preservation, applyOp/applyBatch/undo/redo).
void gameLiveEndToEnd() {
    const Fixture f = makeFixture("doclive-game", 1);
    const std::string projId = f.users.at("1").at("projectId").get<std::string>();
    const std::string gameId = hex32();
    const std::string now = "2026-12-26T12:20:00.000Z";
    const fs::path draftPath = f.folder("1") / "Games" / "Quest" / "draft.json";
    const fs::path blobDir = f.folder("1") / ".nodetool" / "undo-blobs";
    fs::create_directories(draftPath.parent_path());
    const std::string initialDraft = R"({"schemaVersion":1,"entrySceneId":"main","scenes":[{"id":"main","name":"main","entities":[]}],"assets":{}})";
    { std::ofstream(draftPath, std::ios::binary) << initialDraft; }
    execSql(f.database,
            "INSERT INTO games (id, user_id, project_id, workspace_id, name, source_root, current_revision, "
            "draft_updated_at, draft_base_revision, draft_version_id, revision, created_at, updated_at) VALUES ('" +
                gameId + "', '1', '" + projId + "', '', 'Quest', 'Games/Quest', 'rev0', '" + now +
                "', 'rev0', 'v0', 0, '" + now + "', '" + now + "');");

    auto client = connect(f.database);
    const std::string mut1 = hex32();

    // 1. applyOp add_entity -> writes <source_root>/draft.json synchronously + increments games.revision!
    const Json op1 = decodeReply(okValue(client->call("documents.applyOp",
                                                      {{"kind", "game"},
                                                       {"id", gameId},
                                                       {"op",
                                                        {{"op", "add_entity"},
                                                         {"scene_id", "main"},
                                                         {"entity", {{"name", "Hero"}, {"x", 10}, {"y", 20}}}}},
                                                       {"expectedRevision", 0},
                                                       {"mutationId", mut1},
                                                       {"idSeed", mut1},
                                                       {"label", "Spawn Hero"}}).wait(),
                                         "game add_entity"));
    require(op1.at("revision") == 1 && op1.at("idMap").contains("entity"), "game add_entity rev 1 + minted entity id");
    const std::string heroId = op1.at("idMap").at("entity").get<std::string>();
    require(querySqlText(f.database, "SELECT revision FROM games WHERE id = '" + gameId + "'") == "1",
            "games.revision incremented to 1");
    const Json diskAfterOp1 = Json::parse(readFile(draftPath));
    require(diskAfterOp1.at("scenes")[0].at("entities").size() == 1 &&
                diskAfterOp1.at("scenes")[0].at("entities")[0].at("id") == heroId,
            "game draft.json written synchronously with Hero entity");
    require(fs::exists(blobDir / wire::sha256Hex(initialDraft)),
            "prior game draft.json bytes preserved in .nodetool/undo-blobs/<sha256>");

    // 2. applyBatch failure rolls back atomically with failedIndex=1!
    {
        Raw rawCheck = Raw::open(f.database);
        const auto badId = rawCheck.request("documents.applyBatch",
                                            {{"kind", "game"},
                                             {"id", gameId},
                                             {"ops",
                                              {{{"op", "add_scene"}, {"scene_id", "boss"}},
                                               {{"op", "remove_entity"}, {"entity_id", "nonexistent"}}}},
                                             {"expectedRevision", 1},
                                             {"mutationId", hex32()}});
        const wire::Response badResp = rawCheck.response(badId);
        require(!badResp.ok() && badResp.error.has_value() && badResp.error->data.contains("failedIndex") &&
                    badResp.error->data.at("failedIndex") == 1,
                "game failed batch reports failedIndex=1");
    }
    require(Json::parse(readFile(draftPath)).at("scenes").size() == 1, "game failed batch left draft.json unchanged");

    // 3. Undo & Redo update <source_root>/draft.json synchronously and increment games.revision!
    const Json undoRes = decodeReply(okValue(client->call("documents.undo",
                                                          {{"kind", "game"}, {"id", gameId}, {"expectedRevision", 1}, {"mutationId", hex32()}}).wait(),
                                             "game undo"));
    require(undoRes.at("revision") == 2, "game undo rev 2");
    require(querySqlText(f.database, "SELECT revision FROM games WHERE id = '" + gameId + "'") == "2",
            "games.revision incremented to 2 on undo");
    require(Json::parse(readFile(draftPath)).at("scenes")[0].at("entities").empty(),
            "game undo removed Hero from draft.json synchronously");

    const Json redoRes = decodeReply(okValue(client->call("documents.redo",
                                                          {{"kind", "game"}, {"id", gameId}, {"expectedRevision", 2}, {"mutationId", hex32()}}).wait(),
                                             "game redo"));
    require(redoRes.at("revision") == 3, "game redo rev 3");
    require(querySqlText(f.database, "SELECT revision FROM games WHERE id = '" + gameId + "'") == "3",
            "games.revision incremented to 3 on redo");
    require(Json::parse(readFile(draftPath)).at("scenes")[0].at("entities").size() == 1,
            "game redo restored Hero to draft.json synchronously");

    // 4. Checkpoint omits versionId (no draft version table).
    const Json cp = decodeReply(okValue(client->call("documents.checkpoint", {{"kind", "game"}, {"id", gameId}}).wait(), "game checkpoint"));
    require(cp.at("revision") == 3 && !cp.contains("versionId"), "game checkpoint omits versionId");

    close(client);
    finish(f);
}

// 13. Phase 5 Wave 2A: native "image_document" ("sketch" alias) live RPCs (ntlayer:<sha256> layer ops,
//     inline base64 rejection, checkpoint expectedRevision race guard + atomic .sketch.ora publish +
//     image_document_versions, undo-blob GC preserving active ntlayer:<sha256> & clearUndoReferences GC).
void sketchLiveEndToEnd() {
    const Fixture f = makeFixture("doclive-sketch", 1);
    const std::string projId = f.users.at("1").at("projectId").get<std::string>();
    const std::string sketchId = hex32();
    const std::string refAssetId = hex32();
    const std::string now = "2026-12-26T12:30:00.000Z";
    const fs::path oraPath = f.folder("1") / "Sketches" / "Art.sketch.ora";
    const fs::path blobDir = f.folder("1") / ".nodetool" / "undo-blobs";
    fs::create_directories(oraPath.parent_path());
    fs::create_directories(blobDir);
    const std::string initialOra = "ORA_ZIP_V0";
    { std::ofstream(oraPath, std::ios::binary) << initialOra; }

    // Seed two content-addressed layer blobs in .nodetool/undo-blobs/<sha256>.
    const std::string activeLayerBytes = "PNG_LAYER_ACTIVE";
    const std::string orphanLayerBytes = "PNG_LAYER_ORPHAN";
    const std::string activeHash = wire::sha256Hex(activeLayerBytes);
    const std::string orphanHash = wire::sha256Hex(orphanLayerBytes);
    { std::ofstream(blobDir / activeHash, std::ios::binary) << activeLayerBytes; }
    { std::ofstream(blobDir / orphanHash, std::ios::binary) << orphanLayerBytes; }

    execSql(f.database,
            "INSERT INTO image_documents (id, user_id, project_id, name, width, height, background_color, document, "
            "revision, file_path, file_hash, created_at, updated_at) VALUES ('" +
                sketchId + "', '1', '" + projId + "', 'Art', 1024, 1024, '#ffffff', "
                "'{\"sketch\":{\"version\":3,\"canvas\":{\"width\":1024,\"height\":1024,\"backgroundColor\":\"#ffffff\"},\"layers\":[],\"activeLayerId\":\"\",\"maskLayerId\":null},\"layerBindings\":[]}', "
                "0, 'Sketches/Art.sketch.ora', '" + wire::sha256Hex(initialOra) + "', '" + now + "', '" + now + "');");
    execSql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, name, content_type, size, revision, created_at, updated_at) VALUES ('" +
                refAssetId + "', '1', '" + projId + "', 'ref.png', 'image/png', 16, 0, '" + now + "', '" + now + "');");

    auto client = connect(f.database);

    // 1. Inline base64 data URL rejected on applyOp AND commitPatch!
    const auto base64Op = client->call("documents.applyOp",
                                       {{"kind", "sketch"},
                                        {"id", sketchId},
                                        {"op",
                                         {{"op", "addLayer"},
                                          {"layer",
                                           {{"name", "Bad"},
                                            {"type", "raster"},
                                            {"blobRef", "data:image/png;base64,iVBORw0KGgo="}}}}},
                                        {"expectedRevision", 0},
                                        {"mutationId", hex32()}}).wait();
    require(!base64Op, "inline base64 rejected on sketch applyOp");

    const auto base64Patch = client->call("documents.commitPatch",
                                          {{"kind", "image_document"},
                                           {"id", sketchId},
                                           {"expectedRevision", 0},
                                           {"mutationId", hex32()},
                                           {"payloadFormat", "patch"},
                                           {"nextDocumentJson", R"({"sketch":{"version":3,"canvas":{"width":1024,"height":1024,"backgroundColor":"#ffffff"},"layers":[{"id":"l1","name":"Bad","type":"raster","dataUrl":"data:image/png;base64,AAAA"}],"activeLayerId":"l1","maskLayerId":null},"layerBindings":[]})"},
                                           {"forwardPayload", "[]"},
                                           {"inversePayload", "[]"}}).wait();
    require(!base64Patch, "inline base64 rejected on sketch commitPatch");

    // 2. Valid ntlayer:<sha256> layer ops via "sketch" alias -> rev 1, file_hash = NULL!
    const std::string mutLayer1 = hex32();
    const Json op1 = decodeReply(okValue(client->call("documents.applyOp",
                                                      {{"kind", "sketch"},
                                                       {"id", sketchId},
                                                       {"op",
                                                        {{"op", "addLayer"},
                                                         {"layer",
                                                          {{"name", "Background"},
                                                           {"type", "raster"},
                                                           {"blobRef", "ntlayer:" + activeHash}}}}},
                                                       {"expectedRevision", 0},
                                                       {"mutationId", mutLayer1},
                                                       {"idSeed", mutLayer1},
                                                       {"label", "Add active layer"}}).wait(),
                                         "sketch addLayer active"));
    require(op1.at("kind") == "image_document" && op1.at("revision") == 1 && op1.at("idMap").contains("layer"),
            "sketch alias normalized to image_document and minted layer id");
    require(querySqlText(f.database, "SELECT file_hash FROM image_documents WHERE id = '" + sketchId + "'").empty(),
            "sketch live commit sets file_hash = NULL (never packs .sketch.ora inside daemon)");
    require(readFile(oraPath) == initialOra, "daemon never mutates .sketch.ora on live op");

    // 3. Add a temporary layer referencing orphanHash AND refAssetId, then undo it and branch so GC sweeps orphanHash!
    const std::string mutLayer2 = hex32();
    (void)okValue(client->call("documents.applyBatch",
                               {{"kind", "image_document"},
                                {"id", sketchId},
                                {"ops",
                                 {{{"op", "addLayer"},
                                   {"layer",
                                    {{"id", "temp-layer"},
                                     {"name", "Orphan"},
                                     {"type", "raster"},
                                     {"blobRef", "ntlayer:" + orphanHash},
                                     {"sourceAssetId", refAssetId}}}}}},
                                {"expectedRevision", 1},
                                {"mutationId", mutLayer2},
                                {"label", "Add temp layer"}}).wait(),
                  "sketch add temp layer");
    // Undo temp layer -> moves ref to 'undone' stack (still blocks default assets.delete with undo_history_only!).
    (void)okValue(client->call("documents.undo",
                               {{"kind", "image_document"}, {"id", sketchId}, {"expectedRevision", 2}, {"mutationId", hex32()}}).wait(),
                  "sketch undo temp layer");
    require(fs::exists(blobDir / orphanHash), "orphanHash still preserved while referenced by undone entry");

    // assets.delete with clearUndoReferences: true prunes the undone entry AND sweeps orphanHash while preserving activeHash!
    (void)okValue(client->call("assets.delete", {{"id", refAssetId}, {"clearUndoReferences", true}}).wait(),
                  "assets.delete clearUndoReferences sweeps unreferenced sketch blob");
    require(!fs::exists(blobDir / orphanHash), "clearUndoReferences pruned undo entry and swept orphanHash");
    require(fs::exists(blobDir / activeHash), "active image_documents ntlayer:<sha256> blob preserved by GC");

    // 4. setCanvas updates SQL width/height/background_color columns (rev 3 -> 4)!
    (void)okValue(client->call("documents.applyOp",
                               {{"kind", "sketch"},
                                {"id", sketchId},
                                {"op", {{"op", "setCanvas"}, {"width", 2048}, {"height", 1536}, {"backgroundColor", "#101010"}}},
                                {"expectedRevision", 3},
                                {"mutationId", hex32()}}).wait(),
                  "sketch setCanvas");
    require(querySqlText(f.database, "SELECT width FROM image_documents WHERE id = '" + sketchId + "'") == "2048" &&
                querySqlText(f.database, "SELECT height FROM image_documents WHERE id = '" + sketchId + "'") == "1536" &&
                querySqlText(f.database, "SELECT background_color FROM image_documents WHERE id = '" + sketchId + "'") == "#101010",
            "sketch setCanvas synced SQL width/height/background_color");

    // 5. checkpoint({ expectedRevision, materializedFileBytes }) race guard:
    //    (a) Stale expectedRevision=3 -> Conflict (409 revision_conflict), .sketch.ora untouched!
    const std::string packedOra = "ORA_ZIP_V4_HOST_PACKED";
    const auto staleCp = client->call("documents.checkpoint",
                                      {{"kind", "sketch"},
                                       {"id", sketchId},
                                       {"expectedRevision", 3},
                                       {"materializedFileHash", wire::sha256Hex(packedOra)},
                                       {"name", "Stale"}},
                                      bytes(packedOra)).wait();
    require(!staleCp && staleCp.error().code == Errc::Conflict,
            "sketch checkpoint refused stale expectedRevision with Conflict");
    require(readFile(oraPath) == initialOra, "stale sketch checkpoint left .sketch.ora untouched");

    //    (b) Matching expectedRevision=4 -> atomic .sketch.ora publish + file_hash update + image_document_versions row!
    const Json goodCp = decodeReply(okValue(client->call("documents.checkpoint",
                                                         {{"kind", "sketch"},
                                                          {"id", sketchId},
                                                          {"expectedRevision", 4},
                                                          {"materializedFileHash", wire::sha256Hex(packedOra)},
                                                          {"name", "Milestone 4"},
                                                          {"saveType", "checkpoint"}},
                                                         bytes(packedOra)).wait(),
                                            "sketch matching checkpoint"));
    require(goodCp.at("revision") == 4 && goodCp.at("fileHash") == wire::sha256Hex(packedOra) && goodCp.contains("versionId"),
            "sketch checkpoint published .sketch.ora and inserted image_document_versions");
    require(readFile(oraPath) == packedOra, "sketch checkpoint atomically published materializedFileBytes");
    require(querySqlText(f.database, "SELECT file_hash FROM image_documents WHERE id = '" + sketchId + "'") ==
                wire::sha256Hex(packedOra),
            "sketch checkpoint updated image_documents.file_hash");
    require(querySqlText(f.database, "SELECT COUNT(*) FROM image_document_versions WHERE id = '" +
                                         goodCp.at("versionId").get<std::string>() + "' AND width = 2048 AND height = 1536") == "1",
            "image_document_versions row captured synced width/height");

    close(client);
    finish(f);
}

// 14. Phase 5 Wave 2A: native "application" live RPCs (ExtraDocumentCore applyOp/applyBatch/undo/redo,
//     500 ms debounced JSON sync, checkpoint strictly writing ZERO rows to application_versions!).
void applicationLiveEndToEnd() {
    const Fixture f = makeFixture("doclive-application", 1);
    const std::string projId = f.users.at("1").at("projectId").get<std::string>();
    const std::string appId = hex32();
    const std::string wfId = hex32();
    const std::string now = "2026-12-26T12:40:00.000Z";
    const fs::path appDiskPath = f.folder("1") / "Apps" / "Studio.app.json";
    fs::create_directories(appDiskPath.parent_path());
    { std::ofstream(appDiskPath, std::ios::binary) << R"({"format":"nodetool.app","version":1,"id":")" << appId << R"(","document":{}})" << "\n"; }
    execSql(f.database,
            "INSERT INTO applications (id, user_id, project_id, name, description, document, revision, file_path, file_hash, created_at, updated_at) VALUES ('" +
                appId + "', '1', '" + projId + "', 'Studio', '', "
                "'{\"schemaVersion\":4,\"ui\":{\"root\":{\"props\":{}},\"content\":[],\"zones\":{}},\"operations\":[],\"resources\":[],\"variables\":[]}', "
                "0, 'Apps/Studio.app.json', '" + wire::sha256Hex(readFile(appDiskPath)) + "', '" + now + "', '" + now + "');");

    auto client = connect(f.database);
    const std::string mut1 = hex32();

    // 1. applyOp addOperation -> rev 1, file_hash = NULL, minted operation id!
    const Json op1 = decodeReply(okValue(client->call("documents.applyOp",
                                                      {{"kind", "application"},
                                                       {"id", appId},
                                                       {"op",
                                                        {{"op", "addOperation"},
                                                         {"operation", {{"name", "Generate"}, {"workflowId", wfId}}}}},
                                                       {"expectedRevision", 0},
                                                       {"mutationId", mut1},
                                                       {"idSeed", mut1},
                                                       {"label", "Add Generate op"}}).wait(),
                                         "application addOperation"));
    require(op1.at("revision") == 1 && op1.at("idMap").contains("operation"), "application addOperation minted id");
    require(querySqlText(f.database, "SELECT file_hash FROM applications WHERE id = '" + appId + "'").empty(),
            "application live commit sets file_hash = NULL");

    // 2. Undo & Redo!
    const Json undoRes = decodeReply(okValue(client->call("documents.undo",
                                                          {{"kind", "application"}, {"id", appId}, {"expectedRevision", 1}, {"mutationId", hex32()}}).wait(),
                                             "application undo"));
    require(undoRes.at("revision") == 2, "application undo rev 2");
    const Json snapUndo = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "application"}, {"id", appId}}).wait(), "app snap undo"));
    require(snapUndo.at("document").at("operations").empty(), "application undo removed operation");

    const Json redoRes = decodeReply(okValue(client->call("documents.redo",
                                                          {{"kind", "application"}, {"id", appId}, {"expectedRevision", 2}, {"mutationId", hex32()}}).wait(),
                                             "application redo"));
    require(redoRes.at("revision") == 3, "application redo rev 3");
    const Json snapRedo = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "application"}, {"id", appId}}).wait(), "app snap redo"));
    require(snapRedo.at("document").at("operations").size() == 1 &&
                snapRedo.at("document").at("operations")[0].at("name") == "Generate",
            "application redo restored operation");

    // 3. Checkpoint flushes JSON file synchronously and writes ZERO rows to application_versions!
    const Json cp = decodeReply(okValue(client->call("documents.checkpoint",
                                                     {{"kind", "application"}, {"id", appId}, {"expectedRevision", 3}, {"name", "Draft"}}).wait(),
                                        "application checkpoint"));
    require(cp.at("revision") == 3 && cp.contains("fileHash") && !cp.contains("versionId"),
            "application checkpoint flushed file and omitted versionId");
    require(readFile(appDiskPath).find("Generate") != std::string::npos,
            "application checkpoint wrote latest JSON to Apps/Studio.app.json");
    require(querySqlText(f.database, "SELECT COUNT(*) FROM application_versions WHERE application_id = '" + appId + "'") == "0",
            "application checkpoint strictly wrote ZERO rows to application_versions");

    close(client);
    finish(f);
}

// 15. Phase 5 Wave 2A: native "jsscript" live RPCs (ExtraDocumentCore applyOp/undo/redo,
//     500 ms groupId coalescing, js_script_versions checkpoint + JSON file flush).
void jsscriptLiveEndToEnd() {
    const Fixture f = makeFixture("doclive-jsscript", 1);
    const std::string projId = f.users.at("1").at("projectId").get<std::string>();
    const std::string jsId = hex32();
    const std::string now = "2026-12-26T12:50:00.000Z";
    const fs::path jsDiskPath = f.folder("1") / "JsScripts" / "Helper.jsscript.json";
    fs::create_directories(jsDiskPath.parent_path());
    { std::ofstream(jsDiskPath, std::ios::binary) << R"({"format":"nodetool.jsscript","version":1,"id":")" << jsId << R"(","document":{"code":""}})" << "\n"; }
    execSql(f.database,
            "INSERT INTO js_scripts (id, user_id, project_id, name, document, revision, file_path, file_hash, created_at, updated_at) VALUES ('" +
                jsId + "', '1', '" + projId + "', 'Helper', "
                "'{\"schemaVersion\":1,\"description\":\"\",\"code\":\"const x = 1;\",\"inputs\":[],\"outputs\":[],\"secrets\":[],\"timeoutSeconds\":30,\"tests\":[]}', "
                "0, 'JsScripts/Helper.jsscript.json', '" + wire::sha256Hex(readFile(jsDiskPath)) + "', '" + now + "', '" + now + "');");

    auto client = connect(f.database);
    const std::string tabA = hex32();

    // 1. Two rapid code edits with same groupId within 500 ms coalesce into 1 undo entry!
    (void)okValue(client->call("documents.applyOp",
                               {{"kind", "jsscript"},
                                {"id", jsId},
                                {"op", {{"op", "patchCodeRange"}, {"startOffset", 10}, {"endOffset", 11}, {"insertText", "4"}}},
                                {"expectedRevision", 0},
                                {"mutationId", hex32()},
                                {"groupId", "code:" + jsId},
                                {"label", "Type code"},
                                {"editingInstance", tabA}}).wait(),
                  "jsscript coalesce 1");
    const Json op2 = decodeReply(okValue(client->call("documents.applyOp",
                                                      {{"kind", "jsscript"},
                                                       {"id", jsId},
                                                       {"op", {{"op", "patchCodeRange"}, {"startOffset", 11}, {"endOffset", 11}, {"insertText", "2"}}},
                                                       {"expectedRevision", 1},
                                                       {"mutationId", hex32()},
                                                       {"groupId", "code:" + jsId},
                                                       {"label", "Type code"},
                                                       {"editingInstance", tabA}}).wait(),
                                         "jsscript coalesce 2"));
    require(op2.at("revision") == 2 && op2.at("history").at("undoDepth") == 1,
            "jsscript 500 ms groupId coalesced 2 code edits into 1 undo entry");
    require(querySqlText(f.database, "SELECT file_hash FROM js_scripts WHERE id = '" + jsId + "'").empty(),
            "jsscript live commit sets file_hash = NULL");

    // 2. Single undo reverts the ENTIRE coalesced typing burst back to "const x = 1;"; redo restores "const x = 42;"!
    (void)okValue(client->call("documents.undo",
                               {{"kind", "jsscript"}, {"id", jsId}, {"expectedRevision", 2}, {"mutationId", hex32()}}).wait(),
                  "jsscript undo coalesced");
    const Json snapUndo = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "jsscript"}, {"id", jsId}}).wait(), "js snap undo"));
    require(snapUndo.at("document").at("code") == "const x = 1;",
            "jsscript coalesced undo reverted both keystrokes in one step");

    (void)okValue(client->call("documents.redo",
                               {{"kind", "jsscript"}, {"id", jsId}, {"expectedRevision", 3}, {"mutationId", hex32()}}).wait(),
                  "jsscript redo coalesced");
    const Json snapRedo = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "jsscript"}, {"id", jsId}}).wait(), "js snap redo"));
    require(snapRedo.at("document").at("code") == "const x = 42;",
            "jsscript coalesced redo restored final code");

    // 3. Checkpoint flushes JSON file AND inserts into js_script_versions!
    const Json cp = decodeReply(okValue(client->call("documents.checkpoint",
                                                     {{"kind", "jsscript"},
                                                      {"id", jsId},
                                                      {"expectedRevision", 4},
                                                      {"name", "v42"},
                                                      {"saveType", "checkpoint"}}).wait(),
                                        "jsscript checkpoint"));
    require(cp.at("revision") == 4 && cp.contains("fileHash") && cp.contains("versionId"),
            "jsscript checkpoint flushed file and returned versionId");
    require(readFile(jsDiskPath).find("const x = 42;") != std::string::npos,
            "jsscript checkpoint wrote latest JSON to JsScripts/Helper.jsscript.json");
    require(querySqlText(f.database, "SELECT COUNT(*) FROM js_script_versions WHERE id = '" +
                                         cp.at("versionId").get<std::string>() + "' AND js_script_id = '" + jsId + "'") == "1",
            "js_script_versions captured checkpoint row");

    close(client);
    finish(f);
}

// 14. Astra R1 regression suite covering CPP-54..72, 124..143, 169..170, BE-42, BE-46.
void astraR1Regressions() {
    const Fixture f = makeFixture("doclive-astra-r1", 1);
    const std::string now = "2026-12-26T12:00:00.000Z";
    const std::string projA = f.users.at("1").at("projectId").get<std::string>();
    const std::string projB = hex32();
    const std::string wsB = hex32();
    const fs::path folderB = f.folder("1").parent_path() / ("proj-b-" + projB.substr(0, 8));
    fs::create_directories(folderB);
    execSql(f.database, "INSERT INTO nodetool_workspaces (id, user_id, name, path, created_at, updated_at) VALUES ('" +
                            wsB + "', '1', 'ProjB', '" + folderB.string() + "', '" + now + "', '" + now + "');");
    execSql(f.database, "INSERT INTO projects (id, user_id, name, kind, workspace_id, created_at, updated_at) VALUES ('" +
                            projB + "', '1', 'ProjB', 'standard', '" + wsB + "', '" + now + "', '" + now + "');");

    // Workflow with metadata for CPP-71, CPP-127, CPP-132, CPP-143/BE-46, CPP-169, BE-42.
    const std::string wfId = hex32();
    execSql(f.database,
            "INSERT INTO nodetool_workflows (id, user_id, project_id, name, description, tags, settings, access, graph, "
            "schema_version, revision, created_at, updated_at) VALUES ('" +
                wfId + "', '1', '" + projA + "', 'Alpha', 'Initial desc', '[\"t1\"]', '{\"k\":1}', 'private', "
                "'{\"nodes\":[],\"edges\":[]}', 1, 0, '" + now + "', '" + now + "');");

    auto client = connect(f.database);
    Raw sub = Raw::open(f.database);
    (void)sub.call("changes.subscribe", {{"kinds", {"workflow"}}, {"id", wfId}});

    // CPP-143 / BE-46: binary payload applyOp preserves key order ("z" before "a").
    const std::string mutOrder = hex32();
    const std::string opOrdered = R"({"op":"setWorkflowMeta","settings":{"z":1,"a":2}})";
    const Json orderRes = decodeReply(okValue(client->call("documents.applyOp",
                                                           {{"kind", "workflow"},
                                                            {"id", wfId},
                                                            {"expectedRevision", 0},
                                                            {"mutationId", mutOrder}},
                                                           bytes(opOrdered))
                                                  .wait(),
                                              "applyOp payload ordered settings"));
    require(orderRes.at("revision") == 1, "CPP-143/BE-46 ordered settings committed");
    const std::string storedSettings = querySqlText(f.database, "SELECT settings FROM nodetool_workflows WHERE id = '" + wfId + "'");
    require(storedSettings.find("\"z\"") < storedSettings.find("\"a\""),
            "CPP-143: key order preserved across wire payload");

    // BE-42: live ChangeEvent carries transitionType = "apply".
    const wire::Frame ev1Frame = need(sub.read(milliseconds(5000)), "BE-42 apply event");
    const auto ev1 = okValue(wire::parseEventFrame(ev1Frame.header), "parse apply event");
    require(ev1.event && ev1.event->transitionType == "apply", "BE-42: apply event carries transitionType");

    // CPP-127: no-op mutation does not advance revision or emit unreachable ChangeEvent.
    const Json noopRes = decodeReply(okValue(client->call("documents.applyOp",
                                                          {{"kind", "workflow"},
                                                           {"id", wfId},
                                                           {"op", {{"op", "setWorkflowMeta"}, {"name", "Alpha"}}},
                                                           {"expectedRevision", 1},
                                                           {"mutationId", hex32()}})
                                                 .wait(),
                                             "no-op setWorkflowMeta"));
    require(noopRes.at("revision") == 1 && noopRes.value("changed", true) == false,
            "CPP-127: no-op preserved revision");
    require(!sub.read(milliseconds(120)).has_value(), "CPP-127: no-op emitted no event");

    // CPP-71: explicit null clears nullable workflow description/tags/settings.
    const Json clearRes = decodeReply(okValue(client->call("documents.applyOp",
                                                           {{"kind", "workflow"},
                                                            {"id", wfId},
                                                            {"op", {{"op", "setWorkflowMeta"}, {"description", nullptr}}},
                                                            {"expectedRevision", 1},
                                                            {"mutationId", hex32()}})
                                                  .wait(),
                                              "clear description null"));
    require(clearRes.at("revision") == 2, "CPP-71 clear committed");
    require(querySqlText(f.database, "SELECT CASE WHEN description IS NULL THEN 'NULL' ELSE description END FROM nodetool_workflows WHERE id = '" + wfId + "'") == "NULL",
            "CPP-71: explicit null persisted as SQL NULL");

    // CPP-169: 127 ASCII bytes + 2-byte UTF-8 'é' undo label truncates cleanly on codepoint boundary.
    const std::string utf8Label = std::string(127, 'a') + "\xc3\xa9";
    const Json lblRes = decodeReply(okValue(client->call("documents.applyOp",
                                                         {{"kind", "workflow"},
                                                          {"id", wfId},
                                                          {"op", {{"op", "setWorkflowMeta"}, {"name", "Beta"}}},
                                                          {"label", utf8Label},
                                                          {"expectedRevision", 2},
                                                          {"mutationId", hex32()}})
                                                .wait(),
                                            "utf8 label truncation"));
    require(lblRes.at("revision") == 3 && lblRes.at("history").at("undoLabel").get<std::string>().size() == 127,
            "CPP-169: UTF-8 undo label truncated cleanly without splitting multibyte char");

    // CPP-132: workflow mutation replay rejects same mutationId with different nodeTypeContracts.
    const std::string mutContract = hex32();
    const Json contractA = {{"nodetool.constant.String", {{"properties", Json::array({{{"name", "value"}, {"type", {{"type", "str"}}}, {"default", "A"}}})}, {"outputs", Json::array()}, {"inline_fields", Json::array({"value"})}, {"input_fields", Json::array()}, {"supports_dynamic_inputs", false}, {"supports_dynamic_outputs", false}}}};
    const Json contractB = {{"nodetool.constant.String", {{"properties", Json::array({{{"name", "value"}, {"type", {{"type", "str"}}}, {"default", "B"}}})}, {"outputs", Json::array()}, {"inline_fields", Json::array({"value"})}, {"input_fields", Json::array()}, {"supports_dynamic_inputs", false}, {"supports_dynamic_outputs", false}}}};
    const Json addNodeOp = {{"op", "addNode"}, {"node", {{"type", "nodetool.constant.String"}, {"position", {{"x", 0}, {"y", 0}}}}}};
    (void)okValue(client->call("documents.applyOp",
                               {{"kind", "workflow"}, {"id", wfId}, {"op", addNodeOp}, {"nodeTypeContracts", contractA},
                                {"expectedRevision", 3}, {"mutationId", mutContract}, {"idSeed", mutContract}}).wait(),
                  "CPP-132 addNode contract A");
    const auto reuseContract = client->call("documents.applyOp",
                                            {{"kind", "workflow"}, {"id", wfId}, {"op", addNodeOp}, {"nodeTypeContracts", contractB},
                                             {"expectedRevision", 4}, {"mutationId", mutContract}, {"idSeed", mutContract}}).wait();
    require(!reuseContract && reuseContract.error().code == Errc::Conflict,
            "CPP-132: differing nodeTypeContracts rejected as mutation_id_reused");

    // CPP-69: coalescing JSON patch envelopes composes both edits cleanly.
    const std::string appId = hex32();
    execSql(f.database, "INSERT INTO applications (id, user_id, project_id, name, description, document, revision, created_at, updated_at) VALUES ('" +
                            appId + "', '1', '" + projA + "', 'PatchApp', 'd0', '{\"name\":\"PatchApp\",\"description\":\"d0\",\"schemaVersion\":5}', 0, '" + now + "', '" + now + "');");
    const std::string grp = "app-env:" + appId;
    (void)okValue(client->call("documents.commitPatch",
                               {{"kind", "application"}, {"id", appId}, {"expectedRevision", 0}, {"mutationId", hex32()},
                                {"groupId", grp}, {"payloadFormat", "patch"},
                                {"forwardPayload", R"({"format":"json_patch","ops":[{"op":"replace","path":"/name","value":"PatchApp2"}]})"},
                                {"inversePayload", R"({"format":"json_patch","ops":[{"op":"replace","path":"/name","value":"PatchApp"}]})"}}).wait(),
                  "CPP-69 patch 1");
    (void)okValue(client->call("documents.commitPatch",
                               {{"kind", "application"}, {"id", appId}, {"expectedRevision", 1}, {"mutationId", hex32()},
                                {"groupId", grp}, {"payloadFormat", "patch"},
                                {"forwardPayload", R"({"format":"json_patch","ops":[{"op":"replace","path":"/description","value":"d1"}]})"},
                                {"inversePayload", R"({"format":"json_patch","ops":[{"op":"replace","path":"/description","value":"d0"}]})"}}).wait(),
                  "CPP-69 patch 2");
    // CPP-68: undo of patch returns deltaOmitted=true (never unapplicable patch object).
    const Json patchUndo = decodeReply(okValue(client->call("documents.undo",
                                                            {{"kind", "application"}, {"id", appId}, {"expectedRevision", 2}, {"mutationId", hex32()}}).wait(),
                                               "CPP-68/69 undo"));
    require(patchUndo.value("deltaOmitted", false) == true && !patchUndo.contains("delta"),
            "CPP-68: patch undo sets deltaOmitted=true and omits delta");
    const Json appAfterUndo = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "application"}, {"id", appId}}).wait(), "app snap"));
    require(appAfterUndo.at("document").at("name") == "PatchApp" && appAfterUndo.at("document").at("description") == "d0",
            "CPP-69: coalesced envelope undo reverted both name and description");

    // CPP-134: scoped short-id lookup resolves uniquely inside project scope even when prefix collides across projects.
    const std::string sharedPrefix = "deadbeefcafe";
    const std::string docA = sharedPrefix + hex32().substr(12);
    const std::string docB = sharedPrefix + hex32().substr(12);
    execSql(f.database, "INSERT INTO nodetool_workflows (id, user_id, project_id, name, graph, schema_version, revision, created_at, updated_at) VALUES ('" +
                            docA + "', '1', '" + projA + "', 'DocA', '{\"nodes\":[],\"edges\":[]}', 1, 0, '" + now + "', '" + now + "');");
    execSql(f.database, "INSERT INTO nodetool_workflows (id, user_id, project_id, name, graph, schema_version, revision, created_at, updated_at) VALUES ('" +
                            docB + "', '1', '" + projB + "', 'DocB', '{\"nodes\":[],\"edges\":[]}', 1, 0, '" + now + "', '" + now + "');");
    const Json scopedSnap = decodeReply(okValue(client->call("documents.getSnapshot",
                                                             {{"kind", "workflow"}, {"id", sharedPrefix},
                                                              {"scope", {{"projects", Json::array({projA})}}}}).wait(),
                                                "CPP-134 scoped prefix"));
    require(scopedSnap.at("id") == docA, "CPP-134: scoped short prefix resolved docA without ambiguity");

    // CPP-131: non-unit revision delta gap forces fullReloadRequired=true.
    const std::string gapWf = hex32();
    execSql(f.database, "INSERT INTO nodetool_workflows (id, user_id, project_id, name, graph, schema_version, revision, created_at, updated_at) VALUES ('" +
                            gapWf + "', '1', '" + projA + "', 'GapWf', '{\"nodes\":[],\"edges\":[]}', 1, 7, '" + now + "', '" + now + "');");
    execSql(f.database, "INSERT INTO document_revision_deltas (kind, document_id, user_id, revision, base_revision, transition_type, actor_instance, delta_json, delta_omitted, delta_bytes, created_at) VALUES ("
                        "'workflow', '" + gapWf + "', '1', 7, 2, 'apply', 'inst', '{\"kind\":\"workflow\"}', 0, 19, '" + now + "');");
    const Json gapRes = decodeReply(okValue(client->call("documents.getDeltasSince",
                                                         {{"kind", "workflow"}, {"id", gapWf}, {"fromRevision", 2}}).wait(),
                                            "CPP-131 gap check"));
    require(gapRes.at("fullReloadRequired") == true, "CPP-131: non-unit revision delta forced fullReloadRequired");

    // CPP-128: generic delete cleans up document_mutations for workflow.
    const std::string delMut = hex32();
    (void)okValue(client->call("documents.applyOp",
                               {{"kind", "workflow"}, {"id", docA},
                                {"op", {{"op", "setWorkflowMeta"}, {"name", "DocA2"}}},
                                {"expectedRevision", 0}, {"mutationId", delMut}}).wait(),
                  "CPP-128 commit before delete");
    require(querySqlText(f.database, "SELECT COUNT(*) FROM document_mutations WHERE kind = 'workflow' AND document_id = '" + docA + "'") == "1",
            "CPP-128 mutation recorded");
    const std::string docAUpdated = querySqlText(f.database, "SELECT updated_at FROM nodetool_workflows WHERE id = '" + docA + "'");
    (void)okValue(client->call("rows.write",
                               {{"ops", Json::array({{{"delete", "workflow"}, {"id", docA}, {"expect", {{"updated_at", docAUpdated}}}}})}}).wait(),
                  "CPP-128 generic delete");
    require(querySqlText(f.database, "SELECT COUNT(*) FROM document_mutations WHERE kind = 'workflow' AND document_id = '" + docA + "'") == "0",
            "CPP-128: generic delete cleared document_mutations");

    // CPP-142: text-document autosaves prune to 20 while preserving manual/checkpoint versions.
    const std::string txtId = hex32();
    const fs::path txtPath = f.folder("1") / "Docs" / "notes.md";
    fs::create_directories(txtPath.parent_path());
    { std::ofstream o(txtPath, std::ios::binary); o << "hello"; }
    execSql(f.database, "INSERT INTO nodetool_assets (id, user_id, project_id, name, content_type, size, workspace_path, content_hash, revision, created_at, updated_at) VALUES ('" +
                            txtId + "', '1', '" + projA + "', 'notes.md', 'text/markdown', 5, 'Docs/notes.md', '" +
                            wire::sha256Hex("hello") + "', 0, '" + now + "', '" + now + "');");
    (void)okValue(client->call("documents.checkpoint", {{"kind", "text-document"}, {"id", txtId}, {"saveType", "manual"}}).wait(), "txt manual");
    for (int i = 0; i < 25; ++i) {
        (void)okValue(client->call("documents.checkpoint", {{"kind", "text-document"}, {"id", txtId}, {"saveType", "autosave"}}).wait(), "txt autosave");
    }
    require(querySqlText(f.database, "SELECT COUNT(*) FROM text_document_versions WHERE asset_id = '" + txtId + "' AND save_type = 'autosave'") == "20",
            "CPP-142: text autosaves pruned to 20");
    require(querySqlText(f.database, "SELECT COUNT(*) FROM text_document_versions WHERE asset_id = '" + txtId + "' AND save_type = 'manual'") == "1",
            "CPP-142: manual text version preserved");

    close(client);
    finish(f);
}

void carbonCriticalRegressions() {
    const Fixture f = makeFixture("doclive-carbon-crit", 1);
    const std::string projId = f.users.at("1").at("projectId").get<std::string>();
    const std::string now = "2026-12-27T10:00:00.000Z";
    auto client = connect(f.database);

    // 1. CARBON-CRIT-3: script section + line coalesced undo/redo succeeds cleanly.
    const std::string scriptId = hex32();
    execSql(f.database,
            "INSERT INTO scripts (id, user_id, project_id, name, document, revision, created_at, updated_at) VALUES ('" +
                scriptId + "', '1', '" + projId + "', 'CoalesceScript', '{\"cast\":[],\"sections\":[]}', 0, '" + now + "', '" + now + "');");
    const Json sAddSecJson = decodeReply(okValue(client->call("documents.applyOp",
                                                              {{"kind", "script"},
                                                               {"id", scriptId},
                                                               {"op", {{"op", "addScriptSection"}, {"title", "Scene 1"}}},
                                                               {"expectedRevision", 0},
                                                               {"mutationId", hex32()},
                                                               {"groupId", "scr-grp"}}).wait(),
                                                 "script add section"));
    const std::string secId = sAddSecJson.at("idMap").at("section").get<std::string>();
    (void)okValue(client->call("documents.applyOp",
                               {{"kind", "script"},
                                {"id", scriptId},
                                {"op", {{"op", "addScriptLine"}, {"sectionId", secId}, {"text", "Hello"}}},
                                {"expectedRevision", 1},
                                {"mutationId", hex32()},
                                {"groupId", "scr-grp"}}).wait(),
                  "script add line coalesced");
    require(querySqlText(f.database, "SELECT COUNT(*) FROM document_undo_entries WHERE kind = 'script' AND document_id = '" + scriptId + "'") == "1",
            "script section+line coalesced into 1 undo entry");
    (void)okValue(client->call("documents.undo",
                               {{"kind", "script"}, {"id", scriptId}, {"expectedRevision", 2}, {"mutationId", hex32()}}).wait(),
                  "script coalesced undo");
    const Json sUndone = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "script"}, {"id", scriptId}}).wait(), "script undone snap"));
    require(sUndone.at("document").at("sections").empty(), "script undo removed coalesced section cleanly");
    (void)okValue(client->call("documents.redo",
                               {{"kind", "script"}, {"id", scriptId}, {"expectedRevision", 3}, {"mutationId", hex32()}}).wait(),
                  "script coalesced redo");
    const Json sRedone = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "script"}, {"id", scriptId}}).wait(), "script redone snap"));
    require(sRedone.at("document").at("sections").size() == 1 &&
                sRedone.at("document").at("sections")[0].at("lines").size() == 1,
            "script redo restored section and line cleanly");

    // 2. CARBON-CRIT-3: workflow ID-less edge coalescing preserves edges on undo/redo.
    const std::string wfId = hex32();
    const std::string initWfGraph =
        R"({"nodes":[{"id":"n1","type":"a","position":{"x":0,"y":0},"data":{}},{"id":"n2","type":"b","position":{"x":10,"y":0},"data":{}}],"edges":[{"source":"n1","sourceHandle":"out","target":"n2","targetHandle":"in"}]})";
    execSql(f.database,
            "INSERT INTO nodetool_workflows (id, user_id, project_id, name, graph, schema_version, revision, created_at, updated_at) VALUES ('" +
                wfId + "', '1', '" + projId + "', 'IdlessWf', '" + initWfGraph + "', 1, 0, '" + now + "', '" + now + "');");
    const Json g1 = {{"nodes", Json::parse(initWfGraph).at("nodes")},
                     {"edges", Json::array({{{"source", "n1"}, {"sourceHandle", "out"}, {"target", "n2"}, {"targetHandle", "in"}},
                                            {{"source", "n2"}, {"sourceHandle", "out"}, {"target", "n1"}, {"targetHandle", "in"}}})}};
    const Json g2 = {{"nodes", Json::parse(initWfGraph).at("nodes")},
                     {"edges", Json::array({{{"source", "n1"}, {"sourceHandle", "out"}, {"target", "n2"}, {"targetHandle", "in"}},
                                            {{"source", "n2"}, {"sourceHandle", "out"}, {"target", "n1"}, {"targetHandle", "in"}},
                                            {{"source", "n1"}, {"sourceHandle", "out"}, {"target", "n1"}, {"targetHandle", "in"}}})}};
    (void)okValue(client->call("documents.applyOp",
                               {{"kind", "workflow"},
                                {"id", wfId},
                                {"op", {{"op", "replaceGraph"}, {"graph", g1}}},
                                {"expectedRevision", 0},
                                {"mutationId", hex32()},
                                {"groupId", "wf-edge-grp"}}).wait(),
                  "wf edge coalesce 1");
    (void)okValue(client->call("documents.applyOp",
                               {{"kind", "workflow"},
                                {"id", wfId},
                                {"op", {{"op", "replaceGraph"}, {"graph", g2}}},
                                {"expectedRevision", 1},
                                {"mutationId", hex32()},
                                {"groupId", "wf-edge-grp"}}).wait(),
                  "wf edge coalesce 2");
    (void)okValue(client->call("documents.undo",
                               {{"kind", "workflow"}, {"id", wfId}, {"expectedRevision", 2}, {"mutationId", hex32()}}).wait(),
                  "wf edge coalesced undo");
    const Json wfUndone = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "workflow"}, {"id", wfId}}).wait(), "wf edge undone snap"));
    require(wfUndone.at("document").at("graph").at("edges").size() == 1,
            "wf ID-less edge coalesced undo restored original single edge");
    (void)okValue(client->call("documents.redo",
                               {{"kind", "workflow"}, {"id", wfId}, {"expectedRevision", 3}, {"mutationId", hex32()}}).wait(),
                  "wf edge coalesced redo");
    const Json wfRedone = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "workflow"}, {"id", wfId}}).wait(), "wf edge redone snap"));
    require(wfRedone.at("document").at("graph").at("edges").size() == 3,
            "wf ID-less edge coalesced redo restored all 3 ID-less edges");

    // 3. CARBON-CRIT-3: storyboard shot add + remove coalescing produces valid order on undo/redo.
    const std::string sbId = hex32();
    execSql(f.database,
            "INSERT INTO storyboards (id, user_id, project_id, name, document, revision, created_at, updated_at) VALUES ('" +
                sbId + "', '1', '" + projId + "', 'CoalesceSb', '{\"shots\":[{\"id\":\"sh-keep\",\"scene_id\":\"sc1\",\"description\":\"keep\"}]}', 0, '" + now + "', '" + now + "');");
    const Json sbAdd = decodeReply(okValue(client->call("documents.applyOp",
                                                        {{"kind", "storyboard"},
                                                         {"id", sbId},
                                                         {"op", {{"op", "addShot"}, {"sceneId", "sc1"}}},
                                                         {"expectedRevision", 0},
                                                         {"mutationId", hex32()},
                                                         {"groupId", "sb-grp"}}).wait(),
                                           "sb add shot"));
    const std::string newShotId = sbAdd.at("idMap").at("shot").get<std::string>();
    (void)okValue(client->call("documents.applyOp",
                               {{"kind", "storyboard"},
                                {"id", sbId},
                                {"op", {{"op", "removeShots"}, {"shotIds", Json::array({newShotId})}}},
                                {"expectedRevision", 1},
                                {"mutationId", hex32()},
                                {"groupId", "sb-grp"}}).wait(),
                  "sb remove shot coalesced");
    (void)okValue(client->call("documents.undo",
                               {{"kind", "storyboard"}, {"id", sbId}, {"expectedRevision", 2}, {"mutationId", hex32()}}).wait(),
                  "sb coalesced undo");
    const Json sbUndone = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "storyboard"}, {"id", sbId}}).wait(), "sb undone snap"));
    require(sbUndone.at("document").at("shots").size() == 1 && sbUndone.at("document").at("shots")[0].at("id") == "sh-keep",
            "sb coalesced undo preserved valid shot list without stale deleted id");

    // 4. CARBON-CRIT-4: legacy metadata["model3d_scene"] read fallback + non-flattened envelope + migrate on write.
    const std::string legId = hex32();
    const fs::path legGlb = f.folder("1") / "Models" / "legacy.glb";
    fs::create_directories(legGlb.parent_path());
    { std::ofstream(legGlb, std::ios::binary) << "GLB_LEGACY"; }
    const std::string legacyMeta = R"({"model3d_scene":{"version":1,"objects":[{"id":"obj1","kind":"box","name":"LegacyBox"}],"selectedTarget":"obj1"}})";
    execSql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, name, content_type, size, workspace_path, content_hash, metadata, revision, created_at, updated_at) VALUES ('" +
                legId + "', '1', '" + projId + "', 'legacy.glb', 'model/gltf-binary', 10, 'Models/legacy.glb', '" +
                wire::sha256Hex("GLB_LEGACY") + "', '" + legacyMeta + "', 0, '" + now + "', '" + now + "');");
    const Json legSnap = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "model3d"}, {"id", legId}}).wait(), "legacy model3d snap"));
    require(!legSnap.at("document").contains("objects") && !legSnap.at("document").contains("selectedTarget"),
            "legacy model3d snapshot did not flatten objects or selectedTarget");
    require(legSnap.at("document").at("scene").at("objects").size() == 1 &&
                legSnap.at("document").at("scene").at("objects")[0].at("name") == "LegacyBox",
            "legacy model3d_scene hydrated under document.scene");
    (void)okValue(client->call("documents.applyOp",
                               {{"kind", "model3d"},
                                {"id", legId},
                                {"op", {{"op", "add_object"}, {"kind", "sphere"}, {"name", "NewSphere"}}},
                                {"expectedRevision", 0},
                                {"mutationId", hex32()}}).wait(),
                  "legacy model3d write migrates to metadata.scene");
    const Json migratedMeta = Json::parse(querySqlText(f.database, "SELECT metadata FROM nodetool_assets WHERE id = '" + legId + "'"));
    require(migratedMeta.contains("scene") && !migratedMeta.contains("model3d_scene") &&
                migratedMeta.at("scene").at("objects").size() == 2,
            "model3d write migrated legacy model3d_scene to canonical metadata.scene");

    // 5. CARBON-CRIT-5: soft-deleted sketch ntlayer:<sha256> and blobSha256 snapshot_ref survive GC.
    const fs::path blobDir = f.folder("1") / ".nodetool" / "undo-blobs";
    fs::create_directories(blobDir);
    const std::string softLayerBytes = "SOFT_DELETED_LAYER_BYTES";
    const std::string softLayerHash = wire::sha256Hex(softLayerBytes);
    const std::string garbageHash = wire::sha256Hex("UNREFERENCED_GARBAGE");
    const std::string freshStagedHash = wire::sha256Hex("FRESH_STAGED_LAYER_BYTES");
    { std::ofstream(blobDir / softLayerHash, std::ios::binary) << softLayerBytes; }
    { std::ofstream(blobDir / garbageHash, std::ios::binary) << "UNREFERENCED_GARBAGE"; }
    { std::ofstream(blobDir / freshStagedHash, std::ios::binary) << "FRESH_STAGED_LAYER_BYTES"; }
    // Backdate garbageHash past the 60s mtime grace window so it represents a stale orphan.
    fs::last_write_time(blobDir / garbageHash, fs::file_time_type::clock::now() - std::chrono::seconds(120));
    const std::string deletedPayload = R"({"id":"sk-del","document":{"layers":[{"blobRef":"ntlayer:)" + softLayerHash + R"("}]}})";
    execSql(f.database,
            "INSERT INTO nodetool_deleted_documents (id, kind, document_id, user_id, project_id, name, payload, deleted_at, purge_at) VALUES ('" +
                hex32() + "', 'image_document', '" + hex32() + "', '1', '" + projId + "', 'DeletedSketch', '" +
                deletedPayload + "', '" + now + "', '2099-01-01T00:00:00.000Z');");

    const std::string shaKeyGlbId = hex32();
    const fs::path shaKeyGlb = f.folder("1") / "Models" / "shakey.glb";
    const std::string sv0 = "GLB_SHAKEY_V0";
    const std::string sv1 = "GLB_SHAKEY_V1";
    const std::string sh0 = wire::sha256Hex(sv0);
    const std::string sh1 = wire::sha256Hex(sv1);
    { std::ofstream(shaKeyGlb, std::ios::binary) << sv0; }
    execSql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, name, content_type, size, workspace_path, content_hash, revision, created_at, updated_at) VALUES ('" +
                shaKeyGlbId + "', '1', '" + projId + "', 'shakey.glb', 'model/gltf-binary', " + std::to_string(sv0.size()) +
                ", 'Models/shakey.glb', '" + sh0 + "', 0, '" + now + "', '" + now + "');");
    // Write a snapshot_ref commit using the `blobSha256` JSON key format.
    const std::string fwdRef = Json{{"blobSha256", sh1}}.dump();
    const std::string invRef = Json{{"blobSha256", sh0}}.dump();
    (void)okValue(client->call("documents.commitPatch",
                               {{"kind", "model3d"},
                                {"id", shaKeyGlbId},
                                {"expectedRevision", 0},
                                {"mutationId", hex32()},
                                {"payloadFormat", "snapshot_ref"},
                                {"forwardPayload", fwdRef},
                                {"inversePayload", invRef}},
                               bytes(sv1)).wait(),
                  "model3d commitPatch with blobSha256 key");
    // Trigger GC sweep on the same project folder via deleting an asset that has undo history.
    const std::string tempId = hex32();
    const fs::path tempPath = f.folder("1") / "Models" / "temp.glb";
    { std::ofstream(tempPath, std::ios::binary) << "TEMP"; }
    execSql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, name, content_type, size, workspace_path, content_hash, revision, created_at, updated_at) VALUES ('" +
                tempId + "', '1', '" + projId + "', 'temp.glb', 'model/gltf-binary', 4, 'Models/temp.glb', '" +
                wire::sha256Hex("TEMP") + "', 0, '" + now + "', '" + now + "');");
    (void)okValue(client->call("documents.commitPatch",
                               {{"kind", "model3d"},
                                {"id", tempId},
                                {"expectedRevision", 0},
                                {"mutationId", hex32()},
                                {"payloadFormat", "snapshot_ref"},
                                {"forwardPayload", wire::sha256Hex("TEMP_V1")},
                                {"inversePayload", wire::sha256Hex("TEMP")}},
                               bytes("TEMP_V1")).wait(),
                  "temp model3d commitPatch before delete");
    (void)okValue(client->call("assets.delete", {{"id", tempId}}).wait(), "trigger GC via asset delete");
    require(!fs::exists(blobDir / garbageHash), "GC removed expired (>60s) unreferenced garbage blob");
    require(fs::exists(blobDir / freshStagedHash), "GC preserved freshly staged (0ms) unreferenced blob");
    require(fs::exists(blobDir / softLayerHash), "GC retained soft-deleted sketch ntlayer blob");
    require(fs::exists(blobDir / sh0) && fs::exists(blobDir / sh1), "GC retained blobSha256 snapshot_ref blobs");
    (void)okValue(client->call("documents.undo",
                               {{"kind", "model3d"}, {"id", shaKeyGlbId}, {"expectedRevision", 1}, {"mutationId", hex32()}}).wait(),
                  "model3d undo with blobSha256 snapshot_ref");
    require(readFile(shaKeyGlb) == sv0, "model3d undo restored v0 from blobSha256 snapshot_ref");

    // 6. SOL-FINAL-2: JSON-backed model3d file (with UTF-8 BOM + whitespace) is authoritative over stale metadata.scene.
    const std::string jsonM3dId = hex32();
    const fs::path jsonM3dPath = f.folder("1") / "Models" / "scene_bom.json";
    const std::string jsonFileBody =
        std::string("\xEF\xBB\xBF \n") +
        R"({"version":1,"objects":[{"id":"diskObj","kind":"box","name":"DiskBox"}],"selectedTarget":"diskObj"})";
    { std::ofstream(jsonM3dPath, std::ios::binary) << jsonFileBody; }
    const std::string staleMeta =
        R"({"scene":{"version":1,"objects":[{"id":"staleObj","kind":"sphere","name":"StaleMetaSphere"}]},"keep":true})";
    execSql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, name, content_type, size, workspace_path, content_hash, metadata, revision, created_at, updated_at) VALUES ('" +
                jsonM3dId + "', '1', '" + projId + "', 'scene_bom.json', 'model/gltf+json', " +
                std::to_string(jsonFileBody.size()) + ", 'Models/scene_bom.json', '" +
                wire::sha256Hex(jsonFileBody) + "', '" + staleMeta + "', 0, '" + now + "', '" + now + "');");
    const Json jsonSnap = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "model3d"}, {"id", jsonM3dId}}).wait(),
                                              "json model3d snap"));
    require(jsonSnap.at("document").at("scene").at("objects").size() == 1 &&
                jsonSnap.at("document").at("scene").at("objects")[0].at("name") == "DiskBox",
            "SOL-FINAL-2 getSnapshot prefers BOM+whitespace JSON file over stale metadata.scene");
    (void)okValue(client->call("documents.applyOp",
                               {{"kind", "model3d"},
                                {"id", jsonM3dId},
                                {"op", {{"op", "add_object"}, {"kind", "cylinder"}, {"name", "AddedCyl"}}},
                                {"expectedRevision", 0},
                                {"mutationId", hex32()}}).wait(),
                  "json model3d applyOp");
    const std::string diskAfterAdd = readFile(jsonM3dPath);
    const Json diskAfterJson = Json::parse(diskAfterAdd);
    require(diskAfterJson.at("objects").size() == 2 && diskAfterJson.at("objects")[1].at("name") == "AddedCyl",
            "SOL-FINAL-2 applyOp wrote updated scene back to JSON file");
    require(querySqlText(f.database, "SELECT content_hash FROM nodetool_assets WHERE id = '" + jsonM3dId + "'") ==
                wire::sha256Hex(diskAfterAdd),
            "SOL-FINAL-2 applyOp updated content_hash for JSON file");
    const Json clearedMeta = Json::parse(querySqlText(f.database, "SELECT metadata FROM nodetool_assets WHERE id = '" + jsonM3dId + "'"));
    require(!clearedMeta.contains("scene") && !clearedMeta.contains("model3d_scene") && clearedMeta.value("keep", false),
            "SOL-FINAL-2 applyOp cleared stale metadata.scene while keeping unrelated metadata");

    close(client);
    finish(f);
}

// 18. F1 & F6 regressions:
//     - Freshly staged (0ms-old) `.nodetool/undo-blobs/<sha256>` survives concurrent GC triggered by
//       another asset's delete or a non-blob workflow undo-cap prune, while blobs owned by deleted
//       entries and expired (>60s) unknown orphans are swept cleanly.
//     - Dangling `ntlayer:<missing-64-hex>` refs are rejected with Validation (`missing_undo_blob`)
//       on `applyOp`, `applyBatch`, and `commitPatch` instead of committing a broken reference.
void undoBlobToctouAndDanglingRef() {
    const Fixture f = makeFixture("doclive-f1-f6", 1);
    const std::string projId = f.users.at("1").at("projectId").get<std::string>();
    const std::string sketchId = hex32();
    const std::string modelId = hex32();
    const std::string wfId = hex32();
    const std::string now = "2026-12-27T12:00:00.000Z";
    const fs::path blobDir = f.folder("1") / ".nodetool" / "undo-blobs";
    const fs::path oraPath = f.folder("1") / "Sketches" / "Toctou.sketch.ora";
    const fs::path glbPath = f.folder("1") / "Models" / "Toctou.glb";
    fs::create_directories(blobDir);
    fs::create_directories(oraPath.parent_path());
    fs::create_directories(glbPath.parent_path());
    const std::string initOra = "ORA_TOCTOU_V0";
    const std::string glbV0 = "GLB_TOCTOU_V0";
    const std::string glbV1 = "GLB_TOCTOU_V1";
    const std::string hV0 = wire::sha256Hex(glbV0);
    const std::string hV1 = wire::sha256Hex(glbV1);
    { std::ofstream(oraPath, std::ios::binary) << initOra; }
    { std::ofstream(glbPath, std::ios::binary) << glbV0; }

    execSql(f.database,
            "INSERT INTO image_documents (id, user_id, project_id, name, width, height, background_color, document, "
            "revision, file_path, file_hash, created_at, updated_at) VALUES ('" +
                sketchId + "', '1', '" + projId + "', 'Toctou', 512, 512, '#ffffff', "
                "'{\"sketch\":{\"version\":3,\"canvas\":{\"width\":512,\"height\":512,\"backgroundColor\":\"#ffffff\"},\"layers\":[],\"activeLayerId\":\"\",\"maskLayerId\":null},\"layerBindings\":[]}', "
                "0, 'Sketches/Toctou.sketch.ora', '" + wire::sha256Hex(initOra) + "', '" + now + "', '" + now + "');");
    execSql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, name, content_type, size, workspace_path, content_hash, revision, created_at, updated_at) VALUES ('" +
                modelId + "', '1', '" + projId + "', 'Toctou.glb', 'model/gltf-binary', " +
                std::to_string(glbV0.size()) + ", 'Models/Toctou.glb', '" + hV0 + "', 0, '" + now + "', '" + now + "');");
    execSql(f.database,
            "INSERT INTO nodetool_workflows (id, user_id, name, description, tags, graph, settings, access, project_id, schema_version, revision, created_at, updated_at) VALUES ('" +
                wfId + "', '1', 'PruneFlow', '', '[]', '{\"nodes\":[],\"edges\":[]}', '{}', 'private', '" +
                projId + "', 1, 0, '" + now + "', '" + now + "');");

    auto client = connect(f.database);

    // 1. Reject dangling ntlayer:<missing-64-hex> on applyOp, applyBatch, and commitPatch.
    const std::string missingHash = wire::sha256Hex("NEVER_STAGED_LAYER");
    const auto missingOp = client->call("documents.applyOp",
                                        {{"kind", "image_document"},
                                         {"id", sketchId},
                                         {"op",
                                          {{"op", "addLayer"},
                                           {"layer",
                                            {{"name", "Ghost"},
                                             {"type", "raster"},
                                             {"blobRef", "ntlayer:" + missingHash}}}}},
                                         {"expectedRevision", 0},
                                         {"mutationId", hex32()}}).wait();
    require(!missingOp && missingOp.error().code == Errc::Invalid,
            "applyOp rejects dangling ntlayer ref with Invalid (Validation)");
    require(missingOp.error().message.find("missing undo blob") != std::string::npos,
            "applyOp missing blob error reports missing undo blob");

    const auto missingBatch = client->call("documents.applyBatch",
                                           {{"kind", "image_document"},
                                            {"id", sketchId},
                                            {"ops",
                                             {{{"op", "addLayer"},
                                               {"layer",
                                                {{"name", "GhostBatch"},
                                                 {"type", "raster"},
                                                 {"blobRef", "ntlayer:" + missingHash}}}}}},
                                            {"expectedRevision", 0},
                                            {"mutationId", hex32()}}).wait();
    require(!missingBatch && missingBatch.error().code == Errc::Invalid,
            "applyBatch rejects dangling ntlayer ref with Invalid (Validation)");

    const std::string danglingPatchDoc =
        R"({"sketch":{"version":3,"canvas":{"width":512,"height":512,"backgroundColor":"#ffffff"},"layers":[{"id":"l1","name":"GhostPatch","type":"raster","blobRef":"ntlayer:)" +
        missingHash + R"("}],"activeLayerId":"l1","maskLayerId":null},"layerBindings":[]})";
    const auto missingPatch = client->call("documents.commitPatch",
                                           {{"kind", "image_document"},
                                            {"id", sketchId},
                                            {"expectedRevision", 0},
                                            {"mutationId", hex32()},
                                            {"payloadFormat", "patch"},
                                            {"nextDocumentJson", danglingPatchDoc},
                                            {"forwardPayload", "[]"},
                                            {"inversePayload", "[]"}}).wait();
    require(!missingPatch && missingPatch.error().code == Errc::Invalid,
            "commitPatch rejects dangling ntlayer ref with Invalid (Validation)");

    const Json snapAfterRefusals = decodeReply(okValue(
        client->call("documents.getSnapshot", {{"kind", "image_document"}, {"id", sketchId}}).wait(),
        "sketch snap after dangling refusals"));
    require(snapAfterRefusals.at("revision") == 0, "dangling ref refusals left sketch revision unchanged");

    // 2. Stage a 0ms-old ntlayer blob AND a >60s-old unknown orphan, then delete a model3d with snapshot_ref blobs.
    const std::string freshBytes = "FRESH_STAGED_TOCTOU_BYTES";
    const std::string freshHash = wire::sha256Hex(freshBytes);
    const std::string staleOrphanBytes = "STALE_ORPHAN_BYTES";
    const std::string staleOrphanHash = wire::sha256Hex(staleOrphanBytes);
    { std::ofstream(blobDir / freshHash, std::ios::binary) << freshBytes; }
    { std::ofstream(blobDir / staleOrphanHash, std::ios::binary) << staleOrphanBytes; }
    fs::last_write_time(blobDir / staleOrphanHash, fs::file_time_type::clock::now() - std::chrono::seconds(120));

    (void)okValue(client->call("documents.commitPatch",
                               {{"kind", "model3d"},
                                {"id", modelId},
                                {"expectedRevision", 0},
                                {"mutationId", hex32()},
                                {"payloadFormat", "snapshot_ref"},
                                {"forwardPayload", hV1},
                                {"inversePayload", hV0}},
                               bytes(glbV1)).wait(),
                  "model3d commitPatch before delete");
    require(fs::exists(blobDir / hV0) && fs::exists(blobDir / hV1), "model3d snapshot blobs stored");

    // Also push an expired-cap workflow edit (F6): non-blob workflow undo prune must NOT sweep staleOrphanHash or freshHash.
    std::string seedUndoSql = "BEGIN; UPDATE nodetool_workflows SET revision = 100 WHERE id = '" + wfId + "';";
    for (int i = 1; i <= 100; ++i) {
        seedUndoSql +=
            "INSERT INTO document_undo_entries (id, kind, document_id, user_id, actor_user_id, seq, state, "
            "mutation_id, base_revision, result_revision, label, actor_instance, payload_format, "
            "forward_payload, inverse_payload, payload_bytes, created_at) VALUES ('" +
            hex32() + "', 'workflow', '" + wfId + "', '1', '1', " + std::to_string(i) +
            ", 'applied', '" + hex32() + "', " + std::to_string(i - 1) + ", " + std::to_string(i) +
            ", 'seed', 'inst', 'delta', '{}', '{}', 4, '" + now + "');";
    }
    seedUndoSql += "COMMIT;";
    execSql(f.database, seedUndoSql);
    const Json contracts = {
        {"nodetool.constant.String",
         {{"properties", {{{"name", "value"}, {"type", {{"type", "str"}}}, {"default", ""}}}},
          {"outputs", {{{"name", "output"}, {"type", {{"type", "str"}}}}}},
          {"inline_fields", {"value"}},
          {"input_fields", Json::array()},
          {"supports_dynamic_inputs", false},
          {"supports_dynamic_outputs", false}}},
    };
    const std::string wfMut = hex32();
    (void)okValue(client->call("documents.applyOp",
                               {{"kind", "workflow"},
                                {"id", wfId},
                                {"op",
                                 {{"op", "addNode"},
                                  {"node", {{"type", "nodetool.constant.String"}, {"data", {{"value", "x"}}}}}}},
                                {"expectedRevision", 100},
                                {"mutationId", wfMut},
                                {"idSeed", wfMut},
                                {"nodeTypeContracts", contracts}}).wait(),
                  "workflow undo-cap prune without blobs");
    require(fs::exists(blobDir / staleOrphanHash) && fs::exists(blobDir / freshHash),
            "F6 non-blob workflow undo-cap prune skipped undo-blob directory GC");

    // Delete model3d -> immediately sweeps its own dead blobs (hV0, hV1) + stale orphan (>60s), keeps freshHash (0ms)!
    (void)okValue(client->call("assets.delete", {{"id", modelId}}).wait(), "delete model3d triggers scoped GC");
    require(!fs::exists(blobDir / hV0) && !fs::exists(blobDir / hV1),
            "deleted model3d snapshot blobs swept immediately");
    require(!fs::exists(blobDir / staleOrphanHash), "expired (>60s) unknown orphan blob swept");
    require(fs::exists(blobDir / freshHash), "freshly staged (0ms) blob survived concurrent asset delete GC");

    // 3. Committing addLayer referencing the survived freshHash now succeeds.
    const Json okLayer = decodeReply(okValue(client->call("documents.applyOp",
                                                          {{"kind", "image_document"},
                                                           {"id", sketchId},
                                                           {"op",
                                                            {{"op", "addLayer"},
                                                             {"layer",
                                                              {{"name", "Survived"},
                                                               {"type", "raster"},
                                                               {"blobRef", "ntlayer:" + freshHash}}}}},
                                                           {"expectedRevision", 0},
                                                           {"mutationId", hex32()}}).wait(),
                                             "sketch addLayer succeeds with survived staged blob"));
    require(okLayer.at("revision") == 1, "sketch revision advanced after staged blob commit");

    close(client);
    finish(f);
}

// F1 + F2 + F3 (daemon): fresh game initial revision fallback, 64-char sha256 draft_version_id format
// compatible with packages/models/src/game.ts `parseGameDraftVersionInfo`, and model3d binary commitPatch
// atomic metadata.scene persistence + undo clear.
void gameRevisionFallbackAndModel3dCommitSceneSync() {
    const Fixture f = makeFixture("doclive-f1-f2-f3", 1);
    const std::string projId = f.users.at("1").at("projectId").get<std::string>();
    const std::string now = "2026-12-27T16:30:00.000Z";

    // --- F1 + F2: Fresh game with ONLY <source_root>/revisions/<current_revision>/game.json ---
    const std::string gameId = hex32();
    const std::string revId = hex32();
    const fs::path revPath = f.folder("1") / "Games" / "Fresh" / "revisions" / revId / "game.json";
    fs::create_directories(revPath.parent_path());
    const std::string initialGame =
        R"({"id":")" + gameId + R"(","revision":")" + revId +
        R"(","schemaVersion":1,"entrySceneId":"room","scenes":[{"id":"room","name":"Room","entities":[]}],"assets":{}})";
    { std::ofstream(revPath, std::ios::binary) << initialGame; }
    execSql(f.database,
            "INSERT INTO games (id, user_id, project_id, workspace_id, name, source_root, current_revision, "
            "draft_updated_at, draft_base_revision, draft_version_id, revision, created_at, updated_at) VALUES ('" +
                gameId + "', '1', '" + projId + "', '', 'Fresh', 'Games/Fresh', '" + revId + "', '" + now +
                "', '" + revId + "', '', 0, '" + now + "', '" + now + "');");

    // Traversal guard fixture: malicious current_revision must NEVER escape <source_root>/revisions/.
    const std::string badGameId = hex32();
    const fs::path outsideSecret = f.folder("1") / "Games" / "secret" / "game.json";
    fs::create_directories(outsideSecret.parent_path());
    { std::ofstream(outsideSecret, std::ios::binary) << R"({"scenes":[{"id":"stolen","entities":[]}]})"; }
    execSql(f.database,
            "INSERT INTO games (id, user_id, project_id, workspace_id, name, source_root, current_revision, "
            "draft_updated_at, draft_base_revision, draft_version_id, revision, created_at, updated_at) VALUES ('" +
                badGameId + "', '1', '" + projId + "', '', 'BadRev', 'Games/BadRev', '../../secret', '" + now +
                "', 'r0', '', 0, '" + now + "', '" + now + "');");

    auto client = connect(f.database);

    // 1. F1: getSnapshot reads initial revision file (not empty scenes []).
    const Json snap = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "game"}, {"id", gameId}}).wait(),
                                          "fresh game snapshot"));
    require(snap.at("revision") == 0 && snap.at("document").at("scenes").size() == 1 &&
                snap.at("document").at("scenes")[0].at("id") == "room",
            "F1: fresh game getSnapshot fell back to revisions/<current_revision>/game.json");

    // Traversal current_revision must NOT load outsideSecret.
    const Json badSnap = decodeReply(okValue(client->call("documents.getSnapshot", {{"kind", "game"}, {"id", badGameId}}).wait(),
                                             "traversal game snapshot"));
    require(!badSnap.at("document").contains("scenes"),
            "F1: traversal current_revision blocked from escaping source_root/revisions");

    // 2. F1 + F2: applyOp add_entity succeeds on the initial revision scene and writes a valid draft_version_id.
    const std::string mut1 = hex32();
    const Json op1 = decodeReply(okValue(client->call("documents.applyOp",
                                                      {{"kind", "game"},
                                                       {"id", gameId},
                                                       {"op",
                                                        {{"op", "add_entity"},
                                                         {"scene_id", "room"},
                                                         {"entity", {{"name", "Table"}, {"x", 1}, {"y", 2}}}}},
                                                       {"expectedRevision", 0},
                                                       {"mutationId", mut1},
                                                       {"idSeed", mut1}}).wait(),
                                         "fresh game add_entity"));
    require(op1.at("revision") == 1 && op1.at("idMap").contains("entity"),
            "F1: fresh game applyOp add_entity succeeded on room scene");

    const std::string draftVersionId =
        querySqlText(f.database, "SELECT draft_version_id FROM games WHERE id = '" + gameId + "'");
    const fs::path versionFile = f.folder("1") / "Games" / "Fresh" / "drafts" / (draftVersionId + ".json");
    const fs::path mirrorFile = f.folder("1") / "Games" / "Fresh" / "draft.json";
    require(fs::exists(versionFile) && fs::exists(mirrorFile),
            "F2: versioned draft file and draft.json mirror both written");
    const std::string writtenBytes = readFile(versionFile);
    require(writtenBytes == readFile(mirrorFile), "F2: versioned draft file matches draft.json mirror");

    // Validate exact `parseGameDraftVersionInfo` grammar: /^([a-f0-9]{64})\.([A-Za-z0-9_-]+)\.([a-f0-9]{32})$/
    const std::size_t dot1 = draftVersionId.find('.');
    const std::size_t dot2 = (dot1 != std::string::npos) ? draftVersionId.find('.', dot1 + 1) : std::string::npos;
    require(dot1 == 64 && dot2 != std::string::npos && draftVersionId.find('.', dot2 + 1) == std::string::npos,
            "F2: draft_version_id has 3 dot-separated segments starting with 64-char sha256");
    const std::string digestPart = draftVersionId.substr(0, dot1);
    const std::string b64Part = draftVersionId.substr(dot1 + 1, dot2 - dot1 - 1);
    const std::string randPart = draftVersionId.substr(dot2 + 1);
    const auto isLowerHex = [](std::string_view s, std::size_t len) {
        return s.size() == len && std::all_of(s.begin(), s.end(), [](char c) {
            return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
        });
    };
    const auto isBase64Url = [](std::string_view s) {
        return !s.empty() && std::all_of(s.begin(), s.end(), [](char c) {
            return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_';
        });
    };
    require(isLowerHex(digestPart, 64) && digestPart == wire::sha256Hex(writtenBytes),
            "F2: draft_version_id digest is exact 64-char lowercase sha256 of draft bytes");
    require(isBase64Url(b64Part), "F2: draft_version_id baseUpdatedAt segment is valid non-empty base64url");
    require(isLowerHex(randPart, 32), "F2: draft_version_id random suffix is 32 lowercase hex chars");

    // --- F3 (daemon): model3d binary snapshot_ref commitPatch atomically persists metadata.scene ---
    const std::string glbId = hex32();
    const fs::path glbPath = f.folder("1") / "Models" / "sync.glb";
    fs::create_directories(glbPath.parent_path());
    const std::string glbV0 = "glTF_BINARY_SEED_V0";
    const std::string glbV1 = "glTF_BINARY_UPDATED_V1";
    { std::ofstream(glbPath, std::ios::binary) << glbV0; }
    execSql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, name, content_type, size, workspace_path, content_hash, revision, created_at, updated_at) VALUES ('" +
                glbId + "', '1', '" + projId + "', 'sync.glb', 'model/gltf-binary', " + std::to_string(glbV0.size()) +
                ", 'Models/sync.glb', '" + wire::sha256Hex(glbV0) + "', 0, '" + now + "', '" + now + "');");

    const std::string sceneJson =
        R"({"scene":{"version":1,"objects":[{"id":"obj1","uuid":"obj1","kind":"box","name":"McpBox"}],"selectedTarget":null}})";
    const Json patchRes = decodeReply(okValue(client->call("documents.commitPatch",
                                                           {{"kind", "model3d"},
                                                            {"id", glbId},
                                                            {"expectedRevision", 0},
                                                            {"mutationId", hex32()},
                                                            {"payloadFormat", "snapshot_ref"},
                                                            {"forwardPayload", wire::sha256Hex(glbV1)},
                                                            {"inversePayload", wire::sha256Hex(glbV0)},
                                                            {"nextDocumentJson", sceneJson}},
                                                           bytes(glbV1)).wait(),
                                              "model3d binary commitPatch with scene metadata"));
    require(patchRes.at("revision") == 1 && readFile(glbPath) == glbV1,
            "F3: model3d binary commitPatch wrote .glb bytes");
    const Json metaAfterPatch =
        Json::parse(querySqlText(f.database, "SELECT metadata FROM nodetool_assets WHERE id = '" + glbId + "'"));
    require(metaAfterPatch.contains("scene") && metaAfterPatch.at("scene").at("objects").size() == 1 &&
                metaAfterPatch.at("scene").at("objects")[0].at("name") == "McpBox",
            "F3: model3d binary commitPatch atomically persisted metadata.scene");

    // Undo restores prior .glb bytes and clears stale metadata.scene so readers hydrate fresh scene from .glb.
    const Json undoGlb = decodeReply(okValue(client->call("documents.undo",
                                                          {{"kind", "model3d"},
                                                           {"id", glbId},
                                                           {"expectedRevision", 1},
                                                           {"mutationId", hex32()}}).wait(),
                                             "model3d binary snapshot_ref undo"));
    require(undoGlb.at("revision") == 2 && readFile(glbPath) == glbV0,
            "F3: model3d undo restored v0 .glb bytes");
    const Json metaAfterUndo =
        Json::parse(querySqlText(f.database, "SELECT metadata FROM nodetool_assets WHERE id = '" + glbId + "'"));
    require(!metaAfterUndo.contains("scene") && !metaAfterUndo.contains("model3d_scene"),
            "F3: model3d binary undo cleared stale metadata.scene");

    close(client);
    finish(f);
}

// ASTRA-PY-12: published games with empty draft_version_id prefer revisions/<current_revision>/game.json
// over an obsolete draft.json mirror; missing versioned drafts only recover draft.json when its sha256
// digest, game id, and revision match the authoritative row.
void astraPy12PublishedGameDraftPriority() {
    const Fixture f = makeFixture("doclive-astra-py-12", 1);
    const std::string projId = f.users.at("1").at("projectId").get<std::string>();
    const std::string now = "2026-12-27T18:00:00.000Z";

    // 1. Published game (draft_version_id = '') with BOTH an obsolete draft.json AND a newer revisions/<rev2>/game.json.
    const std::string pubGameId = hex32();
    const std::string rev1 = hex32();
    const std::string rev2 = hex32();
    const fs::path pubRoot = f.folder("1") / "Games" / "Published";
    fs::create_directories(pubRoot / "revisions" / rev2);
    const std::string obsoleteMirror =
        R"({"id":")" + pubGameId + R"(","revision":")" + rev1 +
        R"(","schemaVersion":1,"entrySceneId":"old_scene","scenes":[{"id":"old_scene","name":"Old","entities":[]}],"assets":{}})";
    const std::string publishedRev2 =
        R"({"id":")" + pubGameId + R"(","revision":")" + rev2 +
        R"(","schemaVersion":1,"entrySceneId":"new_scene","scenes":[{"id":"new_scene","name":"New","entities":[]}],"assets":{}})";
    { std::ofstream(pubRoot / "draft.json", std::ios::binary) << obsoleteMirror; }
    { std::ofstream(pubRoot / "revisions" / rev2 / "game.json", std::ios::binary) << publishedRev2; }
    execSql(f.database,
            "INSERT INTO games (id, user_id, project_id, workspace_id, name, source_root, current_revision, "
            "draft_updated_at, draft_base_revision, draft_version_id, revision, created_at, updated_at) VALUES ('" +
                pubGameId + "', '1', '" + projId + "', '', 'Published', 'Games/Published', '" + rev2 + "', '" + now +
                "', '" + rev2 + "', '', 0, '" + now + "', '" + now + "');");

    // 2. Missing versioned draft with INVALID mirror (wrong digest / wrong revision / wrong game id) must be rejected.
    const std::string badMirrorGameId = hex32();
    const std::string badRev = hex32();
    const fs::path badRoot = f.folder("1") / "Games" / "BadMirror";
    fs::create_directories(badRoot);
    const std::string staleMirrorBody =
        R"({"id":")" + badMirrorGameId + R"(","revision":"stale_rev","schemaVersion":1,"entrySceneId":"stale","scenes":[{"id":"stale","name":"Stale","entities":[]}],"assets":{}})";
    const std::string wrongDigestVer = wire::sha256Hex("DIFFERENT_DRAFT_CONTENT") + ".MjAyNi0xMi0yNw." + hex32();
    { std::ofstream(badRoot / "draft.json", std::ios::binary) << staleMirrorBody; }
    execSql(f.database,
            "INSERT INTO games (id, user_id, project_id, workspace_id, name, source_root, current_revision, "
            "draft_updated_at, draft_base_revision, draft_version_id, revision, created_at, updated_at) VALUES ('" +
                badMirrorGameId + "', '1', '" + projId + "', '', 'BadMirror', 'Games/BadMirror', '" + badRev + "', '" + now +
                "', '" + badRev + "', '" + wrongDigestVer + "', 0, '" + now + "', '" + now + "');");

    // 3. Missing versioned draft with VALID mirror (matching digest, game id, and current_revision) recovers cleanly.
    const std::string okMirrorGameId = hex32();
    const std::string okRev = hex32();
    const fs::path okRoot = f.folder("1") / "Games" / "OkMirror";
    fs::create_directories(okRoot);
    const std::string okMirrorBody =
        R"({"id":")" + okMirrorGameId + R"(","revision":")" + okRev +
        R"(","schemaVersion":1,"entrySceneId":"recovered","scenes":[{"id":"recovered","name":"Recovered","entities":[]}],"assets":{}})";
    const std::string okDigestVer = wire::sha256Hex(okMirrorBody) + ".MjAyNi0xMi0yNw." + hex32();
    { std::ofstream(okRoot / "draft.json", std::ios::binary) << okMirrorBody; }
    execSql(f.database,
            "INSERT INTO games (id, user_id, project_id, workspace_id, name, source_root, current_revision, "
            "draft_updated_at, draft_base_revision, draft_version_id, revision, created_at, updated_at) VALUES ('" +
                okMirrorGameId + "', '1', '" + projId + "', '', 'OkMirror', 'Games/OkMirror', '" + okRev + "', '" + now +
                "', '" + okRev + "', '" + okDigestVer + "', 0, '" + now + "', '" + now + "');");

    auto client = connect(f.database);

    const Json pubSnap = decodeReply(
        okValue(client->call("documents.getSnapshot", {{"kind", "game"}, {"id", pubGameId}}).wait(), "published snap"));
    require(pubSnap.at("document").at("entrySceneId") == "new_scene" &&
                pubSnap.at("document").at("scenes").size() == 1 &&
                pubSnap.at("document").at("scenes")[0].at("id") == "new_scene",
            "ASTRA-PY-12: published game with empty draft_version_id loaded revisions/<rev2>/game.json instead of obsolete draft.json");

    // Subsequent mutation operates on new_scene (not old_scene) and refreshes draft.json.
    const std::string mut = hex32();
    const Json pubOp = decodeReply(okValue(client->call("documents.applyOp",
                                                        {{"kind", "game"},
                                                         {"id", pubGameId},
                                                         {"op",
                                                          {{"op", "add_entity"},
                                                           {"scene_id", "new_scene"},
                                                           {"entity", {{"name", "Hero"}, {"x", 2}, {"y", 3}}}}},
                                                         {"expectedRevision", 0},
                                                         {"mutationId", mut},
                                                         {"idSeed", mut}}).wait(),
                                           "published game add_entity on new_scene"));
    require(pubOp.at("revision") == 1, "ASTRA-PY-12: published game mutation succeeded on new_scene");

    const Json badSnap = decodeReply(
        okValue(client->call("documents.getSnapshot", {{"kind", "game"}, {"id", badMirrorGameId}}).wait(), "bad mirror snap"));
    require(!badSnap.at("document").contains("scenes"),
            "ASTRA-PY-12: unverified mirror with wrong digest/revision rejected when versioned draft is missing");

    const Json okSnap = decodeReply(
        okValue(client->call("documents.getSnapshot", {{"kind", "game"}, {"id", okMirrorGameId}}).wait(), "ok mirror snap"));
    require(okSnap.at("document").at("entrySceneId") == "recovered" &&
                okSnap.at("document").at("scenes")[0].at("id") == "recovered",
            "ASTRA-PY-12: verified mirror matching digest, game id, and revision recovered when versioned draft is missing");

    close(client);
    finish(f);
}

// ASTRA-NAT-RT-1 & ASTRA-NAT-RT-3:
// - Background flush, drain flush, startup recovery, and JSON checkpoint must validate the
//   last published file_hash baseline and never overwrite externally modified project files.
// - Sketch checkpoint must validate the last published .sketch.ora baseline hash (clean,
//   dirty, and missing-baseline cases) instead of accepting the newly read disk hash.
void astraNatRt1And3ExternalFileBaselineGuards() {
    const Fixture f = makeFixture("astra-nat-rt1-rt3", 1);
    const std::string projId = f.users.at("1").at("projectId").get<std::string>();
    const std::string now = "2026-12-27T12:00:00.000Z";

    // ---- RT-1: Workflow live edit + external disk edit before background/checkpoint/drain/startup flush ----
    const std::string wfId = hex32();
    const fs::path wfDiskPath = f.folder("1") / "Workflows" / "GuardFlow.workflow.json";
    fs::create_directories(wfDiskPath.parent_path());
    const std::string wfA =
        R"({"format":"nodetool.workflow","version":1,"id":")" + wfId +
        R"(","description":"A","tags":[],"run_mode":"workflow","settings":{},"graph":{"nodes":[],"edges":[]}})" + "\n";
    { std::ofstream(wfDiskPath, std::ios::binary | std::ios::trunc) << wfA; }
    const std::string wfAHash = wire::sha256Hex(wfA);
    execSql(f.database,
            "INSERT INTO nodetool_workflows (id, user_id, name, description, tags, graph, settings, access, project_id, "
            "file_path, file_hash, schema_version, revision, created_at, updated_at) VALUES ('" +
                wfId + "', '1', 'GuardFlow', 'A', '[]', '{\"nodes\":[],\"edges\":[]}', '{}', 'private', '" + projId +
                "', 'Workflows/GuardFlow.workflow.json', '" + wfAHash + "', 1, 0, '" + now + "', '" + now + "');");

    const std::string wfExternalC =
        R"({"format":"nodetool.workflow","version":1,"id":")" + wfId +
        R"(","description":"C-external","tags":[],"run_mode":"workflow","settings":{},"graph":{"nodes":[],"edges":[]}})" +
        "\n";

    // ---- RT-3: Sketch checkpoint external modification guards (clean, dirty, and missing baseline) ----
    const std::string sketchId = hex32();
    const fs::path sketchPath = f.folder("1") / "Sketches" / "GuardArt.sketch.ora";
    fs::create_directories(sketchPath.parent_path());
    const std::string initialOra = "PK-initial-ora-bytes-v1";
    const std::string externalOra1 = "PK-external-ora-edit-clean";
    const std::string externalOra2 = "PK-external-ora-edit-dirty";
    const std::string packedOra = "PK-checkpoint-packed-ora-v2";
    { std::ofstream(sketchPath, std::ios::binary | std::ios::trunc) << initialOra; }
    execSql(f.database,
            "INSERT INTO image_documents (id, user_id, project_id, name, width, height, background_color, document, "
            "revision, file_path, file_hash, created_at, updated_at) VALUES ('" +
                sketchId + "', '1', '" + projId + "', 'GuardArt', 1024, 1024, '#ffffff', "
                "'{\"sketch\":{\"version\":3,\"canvas\":{\"width\":1024,\"height\":1024,\"backgroundColor\":\"#ffffff\"},"
                "\"layers\":[],\"activeLayerId\":\"\",\"maskLayerId\":null},\"layerBindings\":[]}', "
                "0, 'Sketches/GuardArt.sketch.ora', '" + wire::sha256Hex(initialOra) + "', '" + now + "', '" + now + "');");

    const std::string noBaseSketchId = hex32();
    const fs::path noBaseSketchPath = f.folder("1") / "Sketches" / "NoBase.sketch.ora";
    const std::string externalOra3 = "PK-untracked-external-ora";
    { std::ofstream(noBaseSketchPath, std::ios::binary | std::ios::trunc) << externalOra3; }
    execSql(f.database,
            "INSERT INTO image_documents (id, user_id, project_id, name, width, height, background_color, document, "
            "revision, file_path, file_hash, created_at, updated_at) VALUES ('" +
                noBaseSketchId + "', '1', '" + projId + "', 'NoBase', 1024, 1024, '#ffffff', "
                "'{\"sketch\":{\"version\":3,\"canvas\":{\"width\":1024,\"height\":1024,\"backgroundColor\":\"#ffffff\"},"
                "\"layers\":[],\"activeLayerId\":\"\",\"maskLayerId\":null},\"layerBindings\":[]}', "
                "0, 'Sketches/NoBase.sketch.ora', NULL, '" + now + "', '" + now + "');");

    {
        auto client = connect(f.database);

        // RT-1: Live edit -> description "B" (dirty, file_hash=NULL, baseline preserved as wfAHash).
        (void)okValue(client->call("documents.applyOp",
                                   {{"kind", "workflow"},
                                    {"id", wfId},
                                    {"op", {{"op", "setWorkflowMeta"}, {"description", "B-live"}}},
                                    {"expectedRevision", 0},
                                    {"mutationId", hex32()}})
                          .wait(),
                      "RT-1 workflow live edit");

        // External editor overwrites file with C before 500 ms background flush fires.
        { std::ofstream(wfDiskPath, std::ios::binary | std::ios::trunc) << wfExternalC; }

        // Wait past the 500 ms background flush timer and verify external edit was NOT overwritten.
        std::this_thread::sleep_for(milliseconds(800));
        require(readFile(wfDiskPath) == wfExternalC,
                "ASTRA-NAT-RT-1: background flush did not overwrite external edit C");
        require(querySqlText(f.database, "SELECT file_hash FROM nodetool_workflows WHERE id = '" + wfId + "'").empty(),
                "ASTRA-NAT-RT-1: workflow remains dirty after conflicting background flush");

        // Synchronous JSON checkpoint must also refuse when disk differs from preserved baseline.
        const auto cpConflict = client->call("documents.checkpoint",
                                             {{"kind", "workflow"}, {"id", wfId}, {"expectedRevision", 1}})
                                    .wait();
        require(!cpConflict && cpConflict.error().code == Errc::Conflict,
                "ASTRA-NAT-RT-1: dirty JSON checkpoint refused with Conflict on external disk edit");
        require(readFile(wfDiskPath) == wfExternalC,
                "ASTRA-NAT-RT-1: failed JSON checkpoint left external edit C intact");

        // RT-3(a): Clean sketch row whose .sketch.ora was edited externally -> checkpoint MUST refuse!
        { std::ofstream(sketchPath, std::ios::binary | std::ios::trunc) << externalOra1; }
        const auto cleanSketchCp = client->call("documents.checkpoint",
                                                {{"kind", "image_document"},
                                                 {"id", sketchId},
                                                 {"expectedRevision", 0},
                                                 {"materializedFileHash", wire::sha256Hex(packedOra)}},
                                                bytes(packedOra))
                                       .wait();
        require(!cleanSketchCp && cleanSketchCp.error().code == Errc::Conflict,
                "ASTRA-NAT-RT-3: clean sketch checkpoint refused externally modified .sketch.ora");
        require(readFile(sketchPath) == externalOra1,
                "ASTRA-NAT-RT-3: clean sketch checkpoint preserved external .sketch.ora");

        // RT-3(b): Dirty sketch row after live edit + external .sketch.ora edit -> checkpoint MUST refuse!
        { std::ofstream(sketchPath, std::ios::binary | std::ios::trunc) << initialOra; }
        (void)okValue(client->call("documents.applyOp",
                                   {{"kind", "sketch"},
                                    {"id", sketchId},
                                    {"op", {{"op", "setCanvas"}, {"width", 2048}, {"height", 1536}}},
                                    {"expectedRevision", 0},
                                    {"mutationId", hex32()}})
                          .wait(),
                      "RT-3 sketch live op");
        { std::ofstream(sketchPath, std::ios::binary | std::ios::trunc) << externalOra2; }
        const auto dirtySketchCp = client->call("documents.checkpoint",
                                                {{"kind", "sketch"},
                                                 {"id", sketchId},
                                                 {"expectedRevision", 1},
                                                 {"materializedFileHash", wire::sha256Hex(packedOra)}},
                                                bytes(packedOra))
                                       .wait();
        require(!dirtySketchCp && dirtySketchCp.error().code == Errc::Conflict,
                "ASTRA-NAT-RT-3: dirty sketch checkpoint refused externally modified .sketch.ora");
        require(readFile(sketchPath) == externalOra2,
                "ASTRA-NAT-RT-3: dirty sketch checkpoint preserved external .sketch.ora");

        // Once disk matches baseline again, checkpoint succeeds and updates file_hash.
        { std::ofstream(sketchPath, std::ios::binary | std::ios::trunc) << initialOra; }
        const Json okSketchCp = decodeReply(
            okValue(client->call("documents.checkpoint",
                                 {{"kind", "sketch"},
                                  {"id", sketchId},
                                  {"expectedRevision", 1},
                                  {"materializedFileHash", wire::sha256Hex(packedOra)}},
                                 bytes(packedOra))
                        .wait(),
                    "RT-3 sketch checkpoint after matching baseline"));
        require(okSketchCp.at("fileHash") == wire::sha256Hex(packedOra) && readFile(sketchPath) == packedOra,
                "ASTRA-NAT-RT-3: sketch checkpoint published when baseline matched");

        // RT-3(c): Existing .sketch.ora with NULL file_hash and no baseline must be refused.
        const auto noBaseCp = client->call("documents.checkpoint",
                                           {{"kind", "image_document"},
                                            {"id", noBaseSketchId},
                                            {"expectedRevision", 0},
                                            {"materializedFileHash", wire::sha256Hex(packedOra)}},
                                           bytes(packedOra))
                                  .wait();
        require(!noBaseCp && noBaseCp.error().code == Errc::Conflict,
                "ASTRA-NAT-RT-3: sketch checkpoint refused existing .sketch.ora without baseline");
        require(readFile(noBaseSketchPath) == externalOra3,
                "ASTRA-NAT-RT-3: unbaselined .sketch.ora left untouched");

        // RT-1 drain check: stopping daemon triggers flushAllDirtyJsonRows -> must still preserve C!
        (void)client->call("daemon.stop").wait();
        close(client);
        require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(30000)), "daemon exited cleanly");
        require(readFile(wfDiskPath) == wfExternalC,
                "ASTRA-NAT-RT-1: drain flush did not overwrite external edit C");
    }

    // RT-1 startup recovery check: restarting daemon triggers recoverDirtyJsonRowsOnStartup -> still preserves C!
    {
        auto restarted = connect(f.database);
        require(readFile(wfDiskPath) == wfExternalC,
                "ASTRA-NAT-RT-1: startup recovery did not overwrite external edit C");
        require(querySqlText(f.database, "SELECT description FROM nodetool_workflows WHERE id = '" + wfId + "'") ==
                    "B-live",
                "ASTRA-NAT-RT-1: dirty live DB revision preserved across conflict");
        close(restarted);
    }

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
                                 {"timeline-live-e2e", timelineLiveEndToEnd},
                                 {"text-document-live-e2e", textDocumentLiveEndToEnd},
                                 {"model3d-live-e2e", model3dLiveEndToEnd},
                                 {"game-live-e2e", gameLiveEndToEnd},
                                 {"sketch-live-e2e", sketchLiveEndToEnd},
                                 {"application-live-e2e", applicationLiveEndToEnd},
                                 {"jsscript-live-e2e", jsscriptLiveEndToEnd},
                                 {"astra-r1-regressions", astraR1Regressions},
                                 {"carbon-critical-regressions", carbonCriticalRegressions},
                                 {"undo-blob-toctou-and-dangling-ref", undoBlobToctouAndDanglingRef},
                                 {"game-revision-fallback-and-model3d-commit-scene-sync", gameRevisionFallbackAndModel3dCommitSceneSync},
                                 {"astra-py-12-published-game-draft-priority", astraPy12PublishedGameDraftPriority},
                                 {"astra-nat-rt1-and-rt3-external-file-baseline-guards", astraNatRt1And3ExternalFileBaselineGuards}});
} catch (...) {
    return EXIT_FAILURE;
}
