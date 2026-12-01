#include "core/Error.h"
#include "service/Dispatcher.h"
#include <iostream>
#include <set>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

using namespace nodetool::game;

namespace {

void require(bool condition, const std::string &message) {
  if (!condition) {
    throw std::runtime_error(message);
  }
}

std::string joinList(const std::vector<std::string> &items) {
  std::ostringstream out;
  for (std::size_t i = 0; i < items.size(); ++i) {
    if (i > 0) {
      out << ", ";
    }
    out << items[i];
  }
  return out.str();
}

Json make3dDoc(const std::string &title = "RPC 3D") {
  return Json{
      {"engine", "native-cpp-1"},
      {"schemaVersion", 4},
      {"dimension", "3d"},
      {"id", "rpc-3d"},
      {"title", title},
      {"initialSceneId", "main"},
      {"scenes",
       Json::array({{
           {"id", "main"},
           {"entities", Json::array({{
                            {"id", "actor"},
                            {"transform", {{"position", {0.0, 1.0, 0.0}}}},
                            {"body", {{"type", "dynamic"}, {"velocity", {1.0, 0.0, 0.0}}}},
                            {"collider", {{"shape", "sphere"}, {"radius", 0.5}}},
                        }})},
       }})},
  };
}

Json make2dDoc(const std::string &title = "RPC 2D") {
  return Json{
      {"engine", "native-cpp-1"},
      {"schemaVersion", 5},
      {"dimension", "2d"},
      {"id", "rpc-2d"},
      {"title", title},
      {"initialSceneId", "main"},
      {"gravity", {{"x", 0.0}, {"y", 0.0}}},
      {"scenes",
       Json::array({{
           {"id", "main"},
           {"entities",
            Json::array({{
                {"id", "runner"},
                {"transform", {{"x", 0.0}, {"y", 0.0}}},
                {"body2d", {{"type", "kinematic"}, {"velocity", {{"x", 2.0}, {"y", 0.0}}}}},
            }})},
       }})},
  };
}

Json makeRequest(const std::string &requestId, const std::string &operation,
                 Json extra = Json::object()) {
  Json req = std::move(extra);
  req["protocolVersion"] = 1;
  req["requestId"] = requestId;
  req["operation"] = operation;
  return req;
}

void requireOk(const Json &response, const std::string &opLabel) {
  require(response.is_object(), opLabel + ": response must be an object");
  require(response.value("status", std::string{}) == "ok",
          opLabel + ": expected status 'ok', got: " + response.dump());
  require(response.contains("result"), opLabel + ": missing result field");
}

} // namespace

int main() {
  try {
    Dispatcher dispatcher;
    std::set<std::string> exercisedOperations;
    std::set<std::string> advertisedCapabilities;

    // 1. hello
    {
      const auto req = makeRequest("req-hello", "hello");
      const auto res = dispatcher.dispatch(req);
      requireOk(res, "hello");
      const auto &result = res.at("result");
      require(result.at("engine") == "native-cpp-1", "hello: engine mismatch");
      require(result.at("protocolVersion") == 1, "hello: protocolVersion mismatch");
      require(result.contains("capabilities") && result.at("capabilities").is_array() &&
                  !result.at("capabilities").empty(),
              "hello: capabilities must be a non-empty array");
      for (const auto &cap : result.at("capabilities")) {
        require(cap.is_string(), "hello: capability must be a string");
        advertisedCapabilities.insert(cap.get<std::string>());
      }
      // Verify requestId idempotency cache returns identical response
      const auto replay = dispatcher.dispatch(req);
      require(replay == res, "hello: idempotent request replay mismatch");
      exercisedOperations.insert("hello");
    }

    // 2. validate (3D & 2D)
    {
      const auto res3d = dispatcher.dispatch(
          makeRequest("req-validate-3d", "validate", {{"document", make3dDoc()}}));
      requireOk(res3d, "validate(3d)");
      require(res3d.at("result").at("document").at("id") == "rpc-3d",
              "validate(3d): document id mismatch");

      const auto res2d = dispatcher.dispatch(
          makeRequest("req-validate-2d", "validate", {{"document", make2dDoc()}}));
      requireOk(res2d, "validate(2d)");
      require(res2d.at("result").at("document").at("id") == "rpc-2d",
              "validate(2d): document id mismatch");

      exercisedOperations.insert("validate");
    }

    // 3. open (3D & 2D)
    {
      const auto open3d = dispatcher.dispatch(
          makeRequest("req-open-3d", "open", {{"sessionId", "s3d"}, {"document", make3dDoc()}}));
      requireOk(open3d, "open(3d)");
      require(open3d.at("result").at("revision") == 0, "open(3d): expected revision 0");

      const auto open2d = dispatcher.dispatch(
          makeRequest("req-open-2d", "open", {{"sessionId", "s2d"}, {"document", make2dDoc()}}));
      requireOk(open2d, "open(2d)");
      require(open2d.at("result").at("revision") == 0, "open(2d): expected revision 0");

      exercisedOperations.insert("open");
    }

    // 4. inspect
    {
      const auto ins3d =
          dispatcher.dispatch(makeRequest("req-inspect-3d", "inspect", {{"sessionId", "s3d"}}));
      requireOk(ins3d, "inspect(3d)");
      require(ins3d.at("result").at("document").at("title") == "RPC 3D",
              "inspect(3d): title mismatch");
      require(ins3d.at("result").at("revision") == 0, "inspect(3d): revision mismatch");

      const auto ins2d =
          dispatcher.dispatch(makeRequest("req-inspect-2d", "inspect", {{"sessionId", "s2d"}}));
      requireOk(ins2d, "inspect(2d)");
      require(ins2d.at("result").at("document").at("title") == "RPC 2D",
              "inspect(2d): title mismatch");

      exercisedOperations.insert("inspect");
    }

    // 5. transaction
    {
      const auto tx3d = dispatcher.dispatch(makeRequest(
          "req-tx-3d", "transaction",
          {{"sessionId", "s3d"},
           {"expectedRevision", 0},
           {"operations", Json::array({{{"kind", "setTitle"}, {"title", "RPC 3D Updated"}}})}}));
      requireOk(tx3d, "transaction(3d)");
      require(tx3d.at("result").at("revision") == 1, "transaction(3d): expected revision 1");
      require(tx3d.at("result").at("document").at("title") == "RPC 3D Updated",
              "transaction(3d): updated title mismatch");

      exercisedOperations.insert("transaction");
    }

    // 6. undo
    {
      const auto undo3d = dispatcher.dispatch(
          makeRequest("req-undo-3d", "undo", {{"sessionId", "s3d"}, {"expectedRevision", 1}}));
      requireOk(undo3d, "undo(3d)");
      require(undo3d.at("result").at("revision") == 2, "undo(3d): expected revision 2");
      require(undo3d.at("result").at("document").at("title") == "RPC 3D",
              "undo(3d): restored title mismatch");

      exercisedOperations.insert("undo");
    }

    // 7. redo
    {
      const auto redo3d = dispatcher.dispatch(
          makeRequest("req-redo-3d", "redo", {{"sessionId", "s3d"}, {"expectedRevision", 2}}));
      requireOk(redo3d, "redo(3d)");
      require(redo3d.at("result").at("revision") == 3, "redo(3d): expected revision 3");
      require(redo3d.at("result").at("document").at("title") == "RPC 3D Updated",
              "redo(3d): reapplied title mismatch");

      exercisedOperations.insert("redo");
    }

    // 8. start (3D & 2D)
    {
      const auto start3d = dispatcher.dispatch(
          makeRequest("req-start-3d", "start", {{"sessionId", "s3d"}, {"seed", 7}}));
      requireOk(start3d, "start(3d)");
      require(start3d.at("result").at("tick") == 0, "start(3d): expected initial tick 0");
      require(start3d.at("result").at("dimension") == "3d", "start(3d): expected 3d frame");

      const auto start2d = dispatcher.dispatch(
          makeRequest("req-start-2d", "start", {{"sessionId", "s2d"}, {"seed", 9}}));
      requireOk(start2d, "start(2d)");
      require(start2d.at("result").at("tick") == 0, "start(2d): expected initial tick 0");
      require(start2d.at("result").at("dimension") == "2d", "start(2d): expected 2d frame");

      exercisedOperations.insert("start");
    }

    // 9. frame
    {
      const auto frame3d =
          dispatcher.dispatch(makeRequest("req-frame-3d", "frame", {{"sessionId", "s3d"}}));
      requireOk(frame3d, "frame(3d)");
      require(frame3d.at("result").at("tick") == 0, "frame(3d): tick mismatch");

      const auto frame2d =
          dispatcher.dispatch(makeRequest("req-frame-2d", "frame", {{"sessionId", "s2d"}}));
      requireOk(frame2d, "frame(2d)");
      require(frame2d.at("result").at("tick") == 0, "frame(2d): tick mismatch");

      exercisedOperations.insert("frame");
    }

    // 10. step
    {
      const auto step3d = dispatcher.dispatch(makeRequest(
          "req-step-3d", "step", {{"sessionId", "s3d"}, {"input", {{"move", {0.0, 0.0, 0.0}}}}}));
      requireOk(step3d, "step(3d)");
      require(step3d.at("result").at("tick") == 1, "step(3d): expected tick 1");

      const auto step2d = dispatcher.dispatch(
          makeRequest("req-step-2d", "step",
                      {{"sessionId", "s2d"}, {"input", {{"move", {{"x", 0.0}, {"y", 0.0}}}}}}));
      requireOk(step2d, "step(2d)");
      require(step2d.at("result").at("tick") == 1, "step(2d): expected tick 1");

      exercisedOperations.insert("step");
    }

    // 11. snapshot & 12. restore
    {
      const auto snap3d =
          dispatcher.dispatch(makeRequest("req-snap-3d", "snapshot", {{"sessionId", "s3d"}}));
      requireOk(snap3d, "snapshot(3d)");
      require(snap3d.at("result").at("tick") == 1, "snapshot(3d): expected tick 1");

      const auto snap2d =
          dispatcher.dispatch(makeRequest("req-snap-2d", "snapshot", {{"sessionId", "s2d"}}));
      requireOk(snap2d, "snapshot(2d)");
      require(snap2d.at("result").at("tick") == 1, "snapshot(2d): expected tick 1");

      exercisedOperations.insert("snapshot");

      // Advance both sessions to tick 2, then restore back to tick 1
      const auto step3d2 =
          dispatcher.dispatch(makeRequest("req-step-3d-2", "step", {{"sessionId", "s3d"}}));
      requireOk(step3d2, "step(3d, tick 2)");
      require(step3d2.at("result").at("tick") == 2, "step(3d, tick 2): expected tick 2");

      const auto restore3d = dispatcher.dispatch(makeRequest(
          "req-restore-3d", "restore", {{"sessionId", "s3d"}, {"snapshot", snap3d.at("result")}}));
      requireOk(restore3d, "restore(3d)");
      require(restore3d.at("result").at("tick") == 1, "restore(3d): expected restored tick 1");

      const auto step2d2 =
          dispatcher.dispatch(makeRequest("req-step-2d-2", "step", {{"sessionId", "s2d"}}));
      requireOk(step2d2, "step(2d, tick 2)");
      const auto restore2d = dispatcher.dispatch(makeRequest(
          "req-restore-2d", "restore", {{"sessionId", "s2d"}, {"snapshot", snap2d.at("result")}}));
      requireOk(restore2d, "restore(2d)");
      require(restore2d.at("result").at("tick") == 1, "restore(2d): expected restored tick 1");

      exercisedOperations.insert("restore");
    }

    // 13. reload (in-place & with replacement document)
    {
      const auto reloadInPlace =
          dispatcher.dispatch(makeRequest("req-reload-inplace", "reload", {{"sessionId", "s3d"}}));
      requireOk(reloadInPlace, "reload(in-place)");
      require(reloadInPlace.at("result").at("tick") == 0, "reload(in-place): expected tick 0");

      const auto reloadWithDoc = dispatcher.dispatch(
          makeRequest("req-reload-doc", "reload",
                      {{"sessionId", "s3d"}, {"document", make3dDoc("RPC 3D Reloaded")}}));
      requireOk(reloadWithDoc, "reload(with document)");
      require(reloadWithDoc.at("result").at("tick") == 0, "reload(with document): expected tick 0");

      const auto afterReload = dispatcher.dispatch(
          makeRequest("req-inspect-after-reload", "inspect", {{"sessionId", "s3d"}}));
      requireOk(afterReload, "inspect(after reload)");
      require(afterReload.at("result").at("document").at("title") == "RPC 3D Reloaded",
              "reload(with document): document title was not updated");

      exercisedOperations.insert("reload");
    }

    // 14. cancel (cooperative cancellation path in Dispatcher)
    {
      const auto beforeRev =
          dispatcher
              .dispatch(makeRequest("req-inspect-pre-cancel", "inspect", {{"sessionId", "s3d"}}))
              .at("result")
              .at("revision")
              .get<std::uint64_t>();
      setCancellationCheck([] { throw Error("cancelled", "Operation cancelled"); });
      const auto cancelled = dispatcher.dispatch(makeRequest(
          "req-cancelled-tx", "transaction",
          {{"sessionId", "s3d"},
           {"expectedRevision", beforeRev},
           {"operations", Json::array({{{"kind", "setTitle"}, {"title", "Should Cancel"}}})}}));
      setCancellationCheck({});
      require(cancelled.value("status", std::string{}) == "error",
              "cancel: expected structured error status");
      require(cancelled.at("error").at("code") == "cancelled",
              "cancel: expected error.code == 'cancelled', got: " + cancelled.dump());

      const auto afterCancel = dispatcher.dispatch(
          makeRequest("req-inspect-post-cancel", "inspect", {{"sessionId", "s3d"}}));
      requireOk(afterCancel, "inspect(post-cancel)");
      require(afterCancel.at("result").at("revision").get<std::uint64_t>() == beforeRev,
              "cancel: cancelled transaction must not advance revision");

      exercisedOperations.insert("cancel");
    }

    // 15. Unknown operation returns structured error
    {
      const auto unknown = dispatcher.dispatch(
          makeRequest("req-unknown-op", "nonExistentOperation", {{"sessionId", "s3d"}}));
      require(unknown.value("status", std::string{}) == "error",
              "unknown operation: expected status 'error'");
      require(unknown.at("error").at("code") == "unavailable_capability",
              "unknown operation: expected 'unavailable_capability', got: " + unknown.dump());
    }

    // 15b. Boolean / non-integer protocolVersion coercion is rejected with protocol_error
    {
      for (const Json &badPv : {Json(true), Json(false), Json(1.0), Json("1"),
                                Json(static_cast<std::int64_t>(4294967297LL))}) {
        bool rejected = false;
        try {
          (void)dispatcher.dispatch(Json{
              {"protocolVersion", badPv}, {"requestId", "req-bad-pv"}, {"operation", "hello"}});
        } catch (const Error &error) {
          rejected = (error.code == "protocol_error");
        }
        require(rejected,
                "protocolVersion must reject non-integer/boolean coercion: " + badPv.dump());
      }
    }

    // 16. close (3D & 2D)
    {
      const auto close3d =
          dispatcher.dispatch(makeRequest("req-close-3d", "close", {{"sessionId", "s3d"}}));
      requireOk(close3d, "close(3d)");
      require(close3d.at("result").at("closed") == true, "close(3d): expected closed=true");

      const auto close2d =
          dispatcher.dispatch(makeRequest("req-close-2d", "close", {{"sessionId", "s2d"}}));
      requireOk(close2d, "close(2d)");
      require(close2d.at("result").at("closed") == true, "close(2d): expected closed=true");

      bool closedSessionMissing = false;
      try {
        dispatcher.dispatch(makeRequest("req-inspect-closed", "inspect", {{"sessionId", "s3d"}}));
      } catch (const Error &error) {
        closedSessionMissing = (error.code == "not_found");
      }
      require(closedSessionMissing,
              "close: closed session must reject subsequent requests with not_found");

      exercisedOperations.insert("close");
    }

    // 16b. M6 script language routing & legacy-JS rejection across validate, open,
    // transaction(setScript), and reload
    {
      const auto isLegacyJsRejection = [](const std::string &code, const std::string &message,
                                          const std::string &path, const std::string &scriptId) {
        return code == "SCRIPT_ERROR" && path == scriptId &&
               message.find("Legacy JavaScript script '" + scriptId +
                            "' is no longer executed by native-cpp-1") != std::string::npos &&
               message.find("language: \"luau\"") != std::string::npos;
      };

      // Legacy v4 3D document with omitted language: Document preserves source bytes and decodes
      // as "js", while Dispatcher validate/open explicitly reject execution with migration message.
      auto jsOmittedDoc = make3dDoc("Legacy JS Omitted");
      jsOmittedDoc["scripts"] = Json::array({{{"id", "main_js"}, {"source", "i => ({})"}}});
      {
        const auto normalized = validateDocument(jsOmittedDoc);
        require(normalized.at("scripts")[0].at("language") == "js" &&
                    normalized.at("scripts")[0].at("source") == "i => ({})",
                "M6: validateDocument preserves omitted-language legacy JS source bytes");
      }
      bool jsValidateRejected = false;
      try {
        (void)dispatcher.dispatch(
            makeRequest("req-lang-val-js-omitted", "validate", {{"document", jsOmittedDoc}}));
      } catch (const Error &err) {
        jsValidateRejected = isLegacyJsRejection(err.code, err.what(), err.path, "main_js");
      }
      require(jsValidateRejected,
              "M6: validate must explicitly reject legacy omitted-language JS script");

      auto jsExplicitDoc = jsOmittedDoc;
      jsExplicitDoc["scripts"][0]["language"] = "js";
      bool jsOpenRejected = false;
      try {
        (void)dispatcher.dispatch(
            makeRequest("req-lang-open-js-explicit", "open",
                        {{"sessionId", "s-js-fail"}, {"document", jsExplicitDoc}}));
      } catch (const Error &err) {
        jsOpenRejected = isLegacyJsRejection(err.code, err.what(), err.path, "main_js");
      }
      require(jsOpenRejected, "M6: open must explicitly reject explicit language=js script");

      // Valid Luau document opens and starts cleanly
      auto luauDoc = make3dDoc("Luau Routing");
      luauDoc["scripts"] =
          Json::array({{{"id", "main_luau"}, {"language", "luau"}, {"source", "return {}"}}});
      const auto valLuauOk =
          dispatcher.dispatch(makeRequest("req-lang-val-ok", "validate", {{"document", luauDoc}}));
      requireOk(valLuauOk, "validate(explicit language=luau)");
      require(valLuauOk.at("result").at("document").at("scripts")[0].at("language") == "luau",
              "validate must preserve explicit language=luau");

      auto badLuauDoc = luauDoc;
      badLuauDoc["scripts"].push_back(
          {{"id", "hero_luau"}, {"language", "luau"}, {"source", "i => ({})"}});
      bool badLuauValidateRejected = false;
      try {
        (void)dispatcher.dispatch(
            makeRequest("req-lang-val-bad-luau", "validate", {{"document", badLuauDoc}}));
      } catch (const Error &err) {
        badLuauValidateRejected = (err.code == "SCRIPT_ERROR" &&
                                   std::string(err.what()).find("Luau") != std::string::npos);
      }
      require(badLuauValidateRejected,
              "validate must route invalid luau script to Luau backend and reject");

      bool badLuauOpenRejected = false;
      try {
        (void)dispatcher.dispatch(
            makeRequest("req-lang-open-bad-luau", "open",
                        {{"sessionId", "s-luau-fail"}, {"document", badLuauDoc}}));
      } catch (const Error &err) {
        badLuauOpenRejected = (err.code == "SCRIPT_ERROR" &&
                               std::string(err.what()).find("Luau") != std::string::npos);
      }
      require(badLuauOpenRejected, "open must route invalid luau script to Luau backend");

      const auto openLuau = dispatcher.dispatch(makeRequest(
          "req-lang-open-luau", "open", {{"sessionId", "s-lang"}, {"document", luauDoc}}));
      requireOk(openLuau, "open(luau)");
      const auto startLuau = dispatcher.dispatch(
          makeRequest("req-lang-start-luau", "start", {{"sessionId", "s-lang"}}));
      requireOk(startLuau, "start(luau)");

      // setScript with omitted/explicit js must fail cleanly without mutating revision
      const auto txLegacyJs = dispatcher.dispatch(makeRequest(
          "req-lang-tx-js", "transaction",
          {{"sessionId", "s-lang"},
           {"expectedRevision", 0},
           {"operations",
            Json::array({{{"kind", "setScript"},
                          {"script", {{"id", "legacy_tx"}, {"source", "i => ({})"}}}}})}}));
      require(txLegacyJs.at("status") == "error" &&
                  isLegacyJsRejection(txLegacyJs.at("error").at("code").get<std::string>(),
                                      txLegacyJs.at("error").at("message").get<std::string>(),
                                      txLegacyJs.at("error").at("path").get<std::string>(),
                                      "legacy_tx"),
              "M6: transaction(setScript omitted language -> js) must reject with migration error");

      // setScript with invalid luau must fail cleanly without mutating revision
      const auto txBadLuau = dispatcher.dispatch(makeRequest(
          "req-lang-tx-luau", "transaction",
          {{"sessionId", "s-lang"},
           {"expectedRevision", 0},
           {"operations",
            Json::array(
                {{{"kind", "setScript"},
                  {"script",
                   {{"id", "hero_luau"}, {"language", "luau"}, {"source", "i => ({})"}}}}})}}));
      require(txBadLuau.at("status") == "error" &&
                  txBadLuau.at("error").at("code") == "SCRIPT_ERROR" &&
                  txBadLuau.at("error").at("message").get<std::string>().find("Luau") !=
                      std::string::npos,
              "transaction(setScript invalid luau) must return SCRIPT_ERROR mentioning Luau");

      // reload with legacy JS document must fail cleanly without mutating session
      const auto reloadLegacyJs = dispatcher.dispatch(makeRequest(
          "req-lang-reload-js", "reload", {{"sessionId", "s-lang"}, {"document", jsExplicitDoc}}));
      require(reloadLegacyJs.at("status") == "error" &&
                  isLegacyJsRejection(reloadLegacyJs.at("error").at("code").get<std::string>(),
                                      reloadLegacyJs.at("error").at("message").get<std::string>(),
                                      reloadLegacyJs.at("error").at("path").get<std::string>(),
                                      "main_js"),
              "M6: reload(legacy JS doc) must return SCRIPT_ERROR with migration message");

      // reload with invalid luau document must fail cleanly without mutating session
      const auto reloadBadLuau = dispatcher.dispatch(makeRequest(
          "req-lang-reload-luau", "reload", {{"sessionId", "s-lang"}, {"document", badLuauDoc}}));
      require(reloadBadLuau.at("status") == "error" &&
                  reloadBadLuau.at("error").at("code") == "SCRIPT_ERROR" &&
                  reloadBadLuau.at("error").at("message").get<std::string>().find("Luau") !=
                      std::string::npos,
              "reload(invalid luau doc) must return SCRIPT_ERROR mentioning Luau");

      // Valid Luau script succeeds through setScript, validate, open, start, step, and reload
      const auto txValidLuau = dispatcher.dispatch(makeRequest(
          "req-lang-tx-luau-ok", "transaction",
          {{"sessionId", "s-lang"},
           {"expectedRevision", 0},
           {"operations",
            Json::array(
                {{{"kind", "setScript"},
                  {"script",
                   {{"id", "hero_luau"},
                    {"language", "luau"},
                    {"source", "return { onUpdate = function(ctx) "
                               "ctx.command({ kind = 'score', amount = 4 }) end }"}}}}})}}));
      requireOk(txValidLuau, "transaction(setScript valid luau)");
      require(txValidLuau.at("result").at("document").at("scripts")[1].at("language") == "luau",
              "setScript valid luau must persist language=luau");

      const auto closeLang =
          dispatcher.dispatch(makeRequest("req-lang-close", "close", {{"sessionId", "s-lang"}}));
      requireOk(closeLang, "close(s-lang)");
    }

    // 17. Coverage Meta-Guard: EVERY capability advertised by hello MUST be exercised
    std::vector<std::string> missingAdvertised;
    for (const auto &cap : advertisedCapabilities) {
      if (!exercisedOperations.contains(cap)) {
        missingAdvertised.push_back(cap);
      }
    }
    require(missingAdvertised.empty(),
            "hello advertised RPC operation(s) not covered by RpcCoverageTest: " +
                joinList(missingAdvertised));

    // Also verify all expected core Dispatcher operations are exercised
    const std::vector<std::string> expectedCoreOps = {
        "hello",  "validate", "open", "inspect", "transaction", "undo",    "redo",  "close",
        "cancel", "start",    "step", "frame",   "snapshot",    "restore", "reload"};
    std::vector<std::string> missingCore;
    for (const auto &op : expectedCoreOps) {
      if (!exercisedOperations.contains(op)) {
        missingCore.push_back(op);
      }
    }
    require(missingCore.empty(), "Core Dispatcher operation(s) not covered by RpcCoverageTest: " +
                                     joinList(missingCore));

    std::cout << "RpcCoverageTest passed: " << advertisedCapabilities.size()
              << " advertised capabilities + " << exercisedOperations.size()
              << " total operations verified.\n";
    return 0;
  } catch (const std::exception &error) {
    std::cerr << "RpcCoverageTest FAILED: " << error.what() << '\n';
    return 1;
  }
}
