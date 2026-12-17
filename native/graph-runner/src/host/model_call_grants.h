#pragma once
#include "nodetool/graph_runner.h"

#include <nlohmann/json.hpp>

#include <memory>
#include <stdexcept>
#include <stop_token>
#include <string>
#include <utility>

namespace gr::host {

// Adds the host functions of HostOptions::modelCall and assetLocalPath to
// `context` as asynchronous operations, and marks the model options so the
// guest makes the daemon model service and no repository
// (docs/plans/native-apps/daemon.md, section 10). Adds nothing without
// modelCall. Throws when the embedder granted one of the names itself.
//
// Each operation copies its std::function, so a call that outlives the
// runner still owns what it runs. The completion is move-only and the
// callback of the embedder must be copyable, so one shared_ptr holds it.
inline void grantModelCall(const gr::HostOptions& options, ContextOptions& context) {
  if (!options.modelCall) return;
  using Json = nlohmann::json;
  for (const char* name : {"models.call", "assets.localPath"}) {
    if (context.operations.contains(name) || context.asyncOperations.contains(name)) {
      throw std::invalid_argument(std::string("The context operation '") + name + "' belongs to HostOptions::modelCall");
    }
  }
  context.asyncOperations["models.call"] = [call = options.modelCall](std::string request, std::stop_token,
                                                                      ContextCompletion done) {
    const Json parsed = Json::parse(request, nullptr, false);
    if (!parsed.is_object() || !parsed.contains("method") || !parsed["method"].is_string()) {
      done(ContextResult::error(R"({"code":"validation","message":"models.call needs a method"})"));
      return;
    }
    const auto params = parsed.find("params");
    const auto payload = parsed.find("payload");
    // Shared by the copies of the std::function the embedder may make.
    auto completion = std::make_shared<ContextCompletion>(std::move(done));
    call(parsed["method"].get<std::string>(),
         params != parsed.end() && params->is_object() ? params->dump() : std::string("{}"),
         payload != parsed.end() && payload->is_string() ? payload->get<std::string>() : std::string(),
         [completion](bool ok, std::string body) {
           if (!*completion) return;
           (*completion)(ok ? ContextResult::value(std::move(body)) : ContextResult::error(std::move(body)));
         });
  };
  if (options.assetLocalPath) {
    context.asyncOperations["assets.localPath"] = [lookup = options.assetLocalPath](std::string request, std::stop_token,
                                                                                   ContextCompletion done) {
      const Json parsed = Json::parse(request, nullptr, false);
      if (!parsed.is_object() || !parsed.contains("uri") || !parsed["uri"].is_string()) {
        done(ContextResult::error("assets.localPath needs a uri"));
        return;
      }
      auto completion = std::make_shared<ContextCompletion>(std::move(done));
      lookup(parsed["uri"].get<std::string>(), [completion](std::string path) {
        if (!*completion) return;
        (*completion)(ContextResult::value(path.empty() ? std::string("null") : Json(path).dump()));
      });
    };
  }
  context.modelOptionsJson = Json{{"daemon", true}}.dump();
}

}  // namespace gr::host
