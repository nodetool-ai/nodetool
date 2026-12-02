// Runs unittests/host-contract.test.mjs: the shared Host contract suite
// (packages/runtime-core/tests/host-contract/cases.ts) against GuestContext.host,
// and exercises GraphRunner::call("host.db.*", ...) end-to-end.
#include "host/capabilities.h"
#include "js/engine.h"
#include "kernel/guest.h"
#include "nodetool/graph_runner.h"
#include <chrono>
#include <cstdio>
#include <exception>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <nlohmann/json.hpp>
#include <stdexcept>
#include <string>
#include <vector>

namespace {

void require(bool condition, const std::string& message) {
  if (!condition) throw std::runtime_error("host_contract: " + message);
}

void runGraphRunnerServiceChecks(const std::string& bundlePath,
                                 const std::filesystem::path& temp) {
  namespace fs = std::filesystem;
  using Json = nlohmann::json;

  const fs::path serviceDir = temp / "service";
  fs::create_directories(serviceDir / "assets");

  gr::HostOptions options;
  options.spareContext = false;
  options.sqliteDirectory = serviceDir.string();
  options.assetDir = (serviceDir / "assets").string();
  options.context.userId = "service-user";
  options.context.modelOptionsJson =
      Json{{"databasePath", (serviceDir / "service.sqlite3").string()}}.dump();

  gr::GraphRunner runner(bundlePath, std::move(options));
  require(runner.waitUntilLoaded(30000),
          "GraphRunner failed to load bundle: " + runner.loadError());

  // 1. Storyboard create -> list -> get -> update -> CAS conflict -> delete.
  const auto createdRes =
      runner.call("host.db.storyboards.create", R"({"name":"Service board"})");
  require(createdRes.ok(),
          "storyboards.create failed: " + createdRes.errorCode + " " +
              createdRes.errorMessage);
  const Json created = Json::parse(createdRes.json);
  const std::string boardId = created.at("id").get<std::string>();
  const std::string createdUpdatedAt = created.at("updatedAt").get<std::string>();
  require(!boardId.empty(), "created storyboard id is empty");
  require(created.at("name") == "Service board", "created storyboard name mismatch");

  const auto listRes = runner.call("host.db.storyboards.list", "{}");
  require(listRes.ok(),
          "storyboards.list failed: " + listRes.errorCode + " " +
              listRes.errorMessage);
  const Json listed = Json::parse(listRes.json);
  bool foundCreated = false;
  for (const auto& row : listed.at("rows")) {
    if (row.at("id") == boardId) foundCreated = true;
  }
  require(foundCreated, "storyboards.list did not contain created board");

  const auto getRes =
      runner.call("host.db.storyboards.get", Json{{"id", boardId}}.dump());
  require(getRes.ok(), "storyboards.get failed: " + getRes.errorMessage);
  require(Json::parse(getRes.json).at("name") == "Service board",
          "storyboards.get returned wrong name");

  const auto updateRes = runner.call(
      "host.db.storyboards.update",
      Json{{"id", boardId},
           {"name", "Service board v2"},
           {"baseUpdatedAt", createdUpdatedAt}}
          .dump());
  require(updateRes.ok(),
          "storyboards.update failed: " + updateRes.errorCode + " " +
              updateRes.errorMessage);
  const Json updated = Json::parse(updateRes.json);
  require(updated.at("name") == "Service board v2", "updated name mismatch");
  require(updated.at("updatedAt") != createdUpdatedAt,
          "updatedAt did not advance");

  const auto conflictRes = runner.call(
      "host.db.storyboards.update",
      Json{{"id", boardId},
           {"name", "Stale write"},
           {"baseUpdatedAt", createdUpdatedAt}}
          .dump());
  require(!conflictRes.ok() && conflictRes.errorCode == "conflict",
          "expected conflict on stale baseUpdatedAt, got " +
              conflictRes.errorCode);

  const auto deleteRes =
      runner.call("host.db.storyboards.delete", Json{{"id", boardId}}.dump());
  require(deleteRes.ok(),
          "storyboards.delete failed: " + deleteRes.errorMessage);

  const auto afterDelete =
      runner.call("host.db.storyboards.get", Json{{"id", boardId}}.dump());
  require(afterDelete.ok() && afterDelete.json == "null",
          "expected null after storyboards.delete, got " + afterDelete.json);

  // 2. Scripts, timelineSequences, imageDocuments, workflows, projects,
  //    threads, messages, jobs, assets, entities, and settings through callService.
  const auto scriptRes =
      runner.call("host.db.scripts.create", R"({"name":"Intro script"})");
  require(scriptRes.ok(), "scripts.create failed: " + scriptRes.errorMessage);
  const std::string scriptId = Json::parse(scriptRes.json).at("id").get<std::string>();
  const auto scriptList = runner.call("host.db.scripts.list", "{}");
  require(scriptList.ok() && !Json::parse(scriptList.json).at("rows").empty(),
          "scripts.list empty");
  require(runner.call("host.db.scripts.delete", Json{{"id", scriptId}}.dump()).ok(),
          "scripts.delete failed");

  const auto tlRes = runner.call(
      "host.db.timelineSequences.create",
      R"({"name":"Edit 1","fps":24,"width":1280,"height":720})");
  require(tlRes.ok(), "timelineSequences.create failed: " + tlRes.errorMessage);
  const std::string tlId = Json::parse(tlRes.json).at("id").get<std::string>();
  require(runner.call("host.db.timelineSequences.delete", Json{{"id", tlId}}.dump()).ok(),
          "timelineSequences.delete failed");

  const auto imgDocRes = runner.call(
      "host.db.imageDocuments.create",
      R"({"name":"Sketch 1","width":512,"height":512,"backgroundColor":"#223344"})");
  require(imgDocRes.ok(), "imageDocuments.create failed: " + imgDocRes.errorMessage);
  const std::string imgDocId = Json::parse(imgDocRes.json).at("id").get<std::string>();
  require(runner.call("host.db.imageDocuments.delete", Json{{"id", imgDocId}}.dump()).ok(),
          "imageDocuments.delete failed");

  // Workflows: create -> get -> list(tag) -> update -> CAS conflict -> delete.
  const auto wfRes = runner.call(
      "host.db.workflows.create",
      R"({"name":"Service WF","tags":["svc"],"graph":{"nodes":[],"edges":[]}})");
  require(wfRes.ok(), "workflows.create failed: " + wfRes.errorMessage);
  const Json wfCreated = Json::parse(wfRes.json);
  const std::string wfId = wfCreated.at("id").get<std::string>();
  const std::string wfUpdatedAt = wfCreated.at("updated_at").get<std::string>();
  const auto wfGet = runner.call("host.db.workflows.get", Json{{"id", wfId}}.dump());
  require(wfGet.ok() && Json::parse(wfGet.json).at("name") == "Service WF",
          "workflows.get failed");
  const auto wfList = runner.call("host.db.workflows.list", R"({"tag":"svc"})");
  require(wfList.ok() && !Json::parse(wfList.json).at("rows").empty(),
          "workflows.list(tag) empty");
  const auto wfUpd = runner.call(
      "host.db.workflows.update",
      Json{{"id", wfId}, {"name", "Service WF v2"}, {"baseUpdatedAt", wfUpdatedAt}}.dump());
  require(wfUpd.ok() && Json::parse(wfUpd.json).at("name") == "Service WF v2",
          "workflows.update failed: " + wfUpd.errorMessage);
  const auto wfConflict = runner.call(
      "host.db.workflows.update",
      Json{{"id", wfId}, {"name", "Stale WF"}, {"baseUpdatedAt", wfUpdatedAt}}.dump());
  require(!wfConflict.ok() && wfConflict.errorCode == "conflict",
          "expected conflict on stale workflow baseUpdatedAt, got " + wfConflict.errorCode);
  require(runner.call("host.db.workflows.delete", Json{{"id", wfId}}.dump()).ok(),
          "workflows.delete failed");
  const auto wfAfterDel = runner.call("host.db.workflows.get", Json{{"id", wfId}}.dump());
  require(wfAfterDel.ok() && wfAfterDel.json == "null",
          "expected null after workflows.delete");

  // Projects: create -> get -> list -> update -> delete.
  const auto projRes = runner.call(
      "host.db.projects.create", R"({"name":"Service Project","kind":"spot"})");
  require(projRes.ok(), "projects.create failed: " + projRes.errorMessage);
  const std::string projId = Json::parse(projRes.json).at("id").get<std::string>();
  const auto projGet = runner.call("host.db.projects.get", Json{{"id", projId}}.dump());
  require(projGet.ok() && Json::parse(projGet.json).at("name") == "Service Project",
          "projects.get failed");
  const auto projList = runner.call("host.db.projects.list", "{}");
  require(projList.ok() && !Json::parse(projList.json).at("rows").empty(),
          "projects.list empty");
  const auto projUpd = runner.call(
      "host.db.projects.update",
      Json{{"id", projId}, {"name", "Service Project v2"}, {"kind", "trailer"}}.dump());
  require(projUpd.ok() && Json::parse(projUpd.json).at("kind") == "trailer",
          "projects.update failed: " + projUpd.errorMessage);
  require(runner.call("host.db.projects.delete", Json{{"id", projId}}.dump()).ok(),
          "projects.delete failed");
  const auto projAfterDel = runner.call("host.db.projects.get", Json{{"id", projId}}.dump());
  require(projAfterDel.ok() && projAfterDel.json == "null",
          "expected null after projects.delete");

  // Threads & Messages: create -> get -> list -> update -> delete (messages append-only).
  const auto threadRes = runner.call(
      "host.db.threads.create", R"({"title":"Service Thread","kind":"chat"})");
  require(threadRes.ok(), "threads.create failed: " + threadRes.errorMessage);
  const std::string threadId = Json::parse(threadRes.json).at("id").get<std::string>();
  const auto threadUpd = runner.call(
      "host.db.threads.update",
      Json{{"id", threadId}, {"title", "Service Thread v2"}}.dump());
  require(threadUpd.ok() && Json::parse(threadUpd.json).at("title") == "Service Thread v2",
          "threads.update failed: " + threadUpd.errorMessage);
  const auto threadList = runner.call("host.db.threads.list", "{}");
  require(threadList.ok() && !Json::parse(threadList.json).at("rows").empty(),
          "threads.list empty");

  const auto msgRes = runner.call(
      "host.db.messages.create",
      Json{{"thread_id", threadId}, {"role", "user"}, {"content", "hello service"}}.dump());
  require(msgRes.ok(), "messages.create failed: " + msgRes.errorMessage);
  const std::string msgId = Json::parse(msgRes.json).at("id").get<std::string>();
  const auto msgGet = runner.call("host.db.messages.get", Json{{"id", msgId}}.dump());
  require(msgGet.ok() && Json::parse(msgGet.json).at("content") == "hello service",
          "messages.get failed");
  const auto msgList = runner.call(
      "host.db.messages.list", Json{{"thread_id", threadId}}.dump());
  require(msgList.ok() && !Json::parse(msgList.json).at("rows").empty(),
          "messages.list empty");
  const auto msgUpdDenied = runner.call(
      "host.db.messages.update", Json{{"id", msgId}, {"content", "nope"}}.dump());
  require(!msgUpdDenied.ok() && msgUpdDenied.errorCode == "not_found",
          "expected not_found for append-only messages.update, got " +
              msgUpdDenied.errorCode);
  const auto msgDelDenied =
      runner.call("host.db.messages.delete", Json{{"id", msgId}}.dump());
  require(!msgDelDenied.ok() && msgDelDenied.errorCode == "not_found",
          "expected not_found for append-only messages.delete, got " +
              msgDelDenied.errorCode);
  require(runner.call("host.db.threads.delete", Json{{"id", threadId}}.dump()).ok(),
          "threads.delete failed");
  const auto threadAfterDel =
      runner.call("host.db.threads.get", Json{{"id", threadId}}.dump());
  require(threadAfterDel.ok() && threadAfterDel.json == "null",
          "expected null after threads.delete");

  // Jobs (read-only), assets (read-only), entities, settings.
  const auto jobsList = runner.call("host.db.jobs.list", "{}");
  require(jobsList.ok() && Json::parse(jobsList.json).at("rows").is_array(),
          "jobs.list failed: " + jobsList.errorMessage);
  const auto missingJob =
      runner.call("host.db.jobs.get", R"({"id":"ffffffffffffffffffffffffffffffff"})");
  require(missingJob.ok() && missingJob.json == "null",
          "jobs.get missing id did not return null");
  const auto jobsCreateDenied = runner.call("host.db.jobs.create", "{}");
  require(!jobsCreateDenied.ok() && jobsCreateDenied.errorCode == "not_found",
          "expected not_found for read-only jobs.create, got " +
              jobsCreateDenied.errorCode);

  const auto assetsList = runner.call("host.db.assets.list", "{}");
  require(assetsList.ok() && Json::parse(assetsList.json).at("rows").is_array(),
          "assets.list failed: " + assetsList.errorMessage);
  const auto entitiesList = runner.call("host.db.entities.list", "{}");
  require(entitiesList.ok() && Json::parse(entitiesList.json).at("rows").is_array(),
          "entities.list failed: " + entitiesList.errorMessage);

  const auto settingsList = runner.call("host.db.settings.list", "{}");
  require(settingsList.ok() && Json::parse(settingsList.json).at("rows").is_array(),
          "settings.list failed: " + settingsList.errorMessage);
  const auto missingSetting =
      runner.call("host.db.settings.get", R"({"id":"MISSING_KEY"})");
  require(missingSetting.ok() && missingSetting.json == "null",
          "settings.get missing key did not return null");

  const auto watchDenied = runner.call("host.db.storyboards.watch", "{}");
  require(!watchDenied.ok() && watchDenied.errorCode == "not_found",
          "expected not_found for unary call to watch, got " +
              watchDenied.errorCode);

  // 3. Structured error codes: invalid, not_found, not_granted.
  const auto invalidRes =
      runner.call("host.db.storyboards.create", R"({"name":""})");
  require(!invalidRes.ok() && invalidRes.errorCode == "invalid",
          "expected invalid for empty name, got " + invalidRes.errorCode);

  const auto unknownRes = runner.call("host.db.nonexistent.list", "{}");
  require(!unknownRes.ok() && unknownRes.errorCode == "not_found",
          "expected not_found for unknown service, got " + unknownRes.errorCode);

  const auto readonlyRes = runner.call("host.db.assets.create", "{}");
  require(!readonlyRes.ok() && readonlyRes.errorCode == "not_found",
          "expected not_found for read-only collection create, got " +
              readonlyRes.errorCode);

  // 4. Without a configured databasePath, host.db.* fails with not_granted.
  gr::HostOptions ungrantedOptions;
  ungrantedOptions.spareContext = false;
  gr::GraphRunner ungrantedRunner(bundlePath, std::move(ungrantedOptions));
  require(ungrantedRunner.waitUntilLoaded(30000),
          "Ungranted GraphRunner failed to load: " + ungrantedRunner.loadError());
  const auto deniedRes = ungrantedRunner.call("host.db.storyboards.list", "{}");
  require(!deniedRes.ok() && deniedRes.errorCode == "not_granted",
          "expected not_granted without databasePath, got " + deniedRes.errorCode);
}

}  // namespace

int main(int argc, char** argv) {
  try {
    namespace fs = std::filesystem;
    const auto temp =
        fs::temp_directory_path() /
        ("gr-host-contract-" +
         std::to_string(
             std::chrono::steady_clock::now().time_since_epoch().count()));
    struct RemoveDirectory {
      fs::path path;
      explicit RemoveDirectory(fs::path p) : path(std::move(p)) {}
      ~RemoveDirectory() {
        std::error_code ec;
        fs::remove_all(path, ec);
      }
      RemoveDirectory(const RemoveDirectory&) = delete;
      RemoveDirectory& operator=(const RemoveDirectory&) = delete;
      RemoveDirectory(RemoveDirectory&&) = delete;
      RemoveDirectory& operator=(RemoveDirectory&&) = delete;
    } cleanup{temp};

    if (argc < 2 || argc > 3) {
      throw std::runtime_error("Expected fixture bundle [service bundle]");
    }
    fs::create_directories(temp / "assets");

    gr::HostOptions options;
    options.sqliteDirectory = temp.string();
    options.assetDir = (temp / "assets").string();
    // workspaceDir intentionally left empty so io.files("project") exercises
    // the not_granted contract case on the native backend.

    auto engine = gr::js::createQuickJsEngine();
    engine->set(engine->global(), "__hostContractRoot",
                engine->string(temp.string()));
    gr::Guest guest(*engine, options);

    std::ifstream input(argv[1], std::ios::binary);
    const std::vector<uint8_t> bundle{std::istreambuf_iterator<char>(input), {}};
    if (bundle.empty()) throw std::runtime_error("Empty host contract bundle");
    guest.load(bundle, argv[1]);

    const auto result = nlohmann::json::parse(engine->toString(
        engine->evaluateScript("String(globalThis.__hostContractResult)",
                               "result.js")));
    std::cout << result.dump(2) << '\n';
    if (!result.at("ok").get<bool>() || result.at("total").get<int>() < 27) {
      throw std::runtime_error("Native host contract suite failed");
    }

    const std::string serviceBundle = argc == 3 ? argv[2] : argv[1];
    runGraphRunnerServiceChecks(serviceBundle, temp);
    std::cout << "GraphRunner::call host.db.* service checks passed ("
              << serviceBundle << ")\n";
    return 0;
  } catch (const std::exception& e) {
    std::fprintf(stderr, "%s\n", e.what());
    return 1;
  } catch (...) {
    std::fprintf(stderr, "Unknown exception\n");
    return 1;
  }
}
