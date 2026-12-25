// gr::ModuleRuntime: see include/nodetool/module_runtime.h.
#include "nodetool/module_runtime.h"

#include "host/capabilities.h"
#include "js/engine.h"
#include "kernel/guest.h"
#include "kernel/json.h"
#include "kernel/json_fast.h"
#include "kernel/task.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cstdio>
#include <map>
#include <set>
#include <stdexcept>

#if !defined(_WIN32)
#include <pthread.h>
#endif

namespace gr {

namespace {

using Clock = std::chrono::steady_clock;
using Args = const std::vector<js::Value>&;

// After a cancel, the guest has this long to end the call before the
// JavaScript that runs is stopped (H:T10).
constexpr auto kCancelGrace = std::chrono::milliseconds(500);

// The capabilities every module gets: none reaches a file, the network or a
// secret. A granted need adds its capability.
const std::set<std::string> kBaseCapabilities = {"timers", "intl"};

std::string pathToUtf8(const std::filesystem::path& path) {
  const auto u8 = path.u8string();
  return std::string(reinterpret_cast<const char*>(u8.data()), u8.size());
}

ModuleManifest fromJson(const Json& j) {
  ModuleManifest m;
  m.name = j.at("name").get<std::string>();
  m.version = j.at("version").get<int>();
  m.hostApi = j.at("hostApi").get<int>();
  m.concurrency = j.at("concurrency").get<std::string>();
  if (j.contains("needs") && j["needs"].contains("db")) m.db = j["needs"]["db"].get<std::string>();
  if (j.contains("needs") && j["needs"].contains("folders")) m.folders = j["needs"]["folders"].get<std::string>();
  for (const auto& [name, p] : j.at("procedures").items()) {
    m.procedures.push_back({name, p.value("shape", std::string("call")), p.value("effect", std::string("read"))});
  }
  return m;
}

}  // namespace

ModuleManifest ModuleManifest::parse(std::string_view json) {
  try {
    return fromJson(Json::parse(json));
  } catch (const std::exception& e) {
    throw std::invalid_argument(std::string("not a module manifest: ") + e.what());
  }
}

void ModuleCancel::cancel(ModuleCallId id) noexcept {
  if (id == 0 || open_.load() != id) return;
  cancelled_.store(id);
  connections_.interruptAll();
  std::lock_guard lock(mutex_);
  if (wake_) wake_();
}

void ModuleCancel::shutdown() noexcept {
  shutdown_.store(true);
  cancel(open_.load());
  connections_.interruptAll();
}

// Thread affinity: the owning thread of the ModuleRuntime.
struct ModuleRuntime::Impl {
  struct Call {
    ModuleCallId id = 0;
    ItemSink onItem;
    EndSink onEnd;
    std::optional<Clock::time_point> cancelledAt;
    bool signalled = false;
  };

  std::unique_ptr<js::Engine> engine;
  js::Value module;
  std::optional<Call> call;
  // The call whose end said that work follows, until the guest settles it.
  ModuleCallId settling = 0;
  // The newest call that started: the one `__host.report` may name, and the
  // one whose `settledSink` is pending.
  ModuleCallId reporting = 0;
  SettledSink settledSink;
  std::vector<ModuleReport> reports;
  ModuleCallId nextId = 1;
  // Shared with ModuleRuntime and the embedder's threads.
  std::shared_ptr<ModuleCancel> cancel;

  void finish(ModuleEnd end) {
    if (!call) return;
    Call done = std::move(*call);
    call.reset();
    cancel->open_.store(0);
    if (done.cancelledAt || cancel->cancelled_.load() == done.id) {
      end.ok = false;
      end.code = "Cancelled";
      if (end.message.empty()) end.message = "the call was cancelled";
    }
    // A call with no work after its reply settles at its end: release per-call
    // host resources (such as unclosed folder/file handles) before notifying
    // the embedder, which may start the next call inside onEnd.
    const bool settledNow = settling != done.id;
    if (settledNow && settling == 0 && engine) engine->releaseRunResources();
    if (done.onEnd) done.onEnd(std::move(end));
    if (settledNow) settle(true);
  }

  // Hands the reports to the embedder once per call. `settled` is false
  // when the work after the reply stopped or made no more progress.
  void settle(bool settled) {
    if (!call && settling == 0 && engine) engine->releaseRunResources();
    SettledSink sink = std::move(settledSink);
    settledSink = nullptr;
    ModuleSettled result{settled, std::move(reports)};
    reports.clear();
    if (sink) sink(std::move(result));
  }

  void onGuestEnd(ModuleCallId id, const std::string& text, bool more) {
    if (!call || call->id != id) return;
    if (more) settling = id;
    // Fast path for single-line `{"ok":true,"value":<valid-json-value>}`
    // envelopes written by serveModule: validates the full envelope, exact
    // single JSON value, and absence of raw CR/LF bytes before slicing.
    if (const auto fastValue = json_fast::extractFastModuleOkValue(text)) {
      finish({true, std::string(*fastValue), {}, {}});
      return;
    }
    ModuleEnd end;
    try {
      const Json result = Json::parse(text);
      if (!result.is_object()) {
        end = {false, {}, "Internal", "the guest ended the call with bad JSON: expected an object"};
      } else {
        const auto okIt = result.find("ok");
        end.ok = okIt != result.end() && okIt->is_boolean() && okIt->get<bool>();
        if (end.ok) {
          end.json = result.contains("value") ? result["value"].dump() : "null";
        } else {
          const auto errIt = result.find("error");
          const Json error = (errIt != result.end() && errIt->is_object()) ? *errIt : Json::object();
          const auto codeIt = error.find("code");
          const auto msgIt = error.find("message");
          end.code = (codeIt != error.end() && codeIt->is_string()) ? codeIt->get<std::string>() : std::string("Internal");
          end.message = (msgIt != error.end() && msgIt->is_string()) ? msgIt->get<std::string>() : std::string();
          end.json = error.dump();
        }
      }
    } catch (const std::exception& e) {
      end = {false, {}, "Internal", std::string("the guest ended the call with bad JSON: ") + e.what()};
    }
    finish(std::move(end));
  }

  // Aborts the call's signal once the cancel is seen on this thread.
  void observeCancel() {
    if (!call || cancel->cancelled_.load() != call->id) return;
    if (!call->cancelledAt) call->cancelledAt = Clock::now();
    if (call->signalled) return;
    call->signalled = true;
    const ModuleCallId id = call->id;
    try {
      engine->call(engine->get(module, "cancel"), module, {engine->string(std::to_string(id))});
    } catch (const js::JsError& e) {
      std::fprintf(stderr, "[module] the guest failed to cancel call %llu: %s\n", static_cast<unsigned long long>(id), e.what());
    }
  }

  bool interruptDue() const {
    if (cancel->shuttingDown()) return true;
    return call && call->cancelledAt && Clock::now() - *call->cancelledAt > kCancelGrace;
  }
};

ModuleRuntime::ModuleRuntime(Key, std::unique_ptr<Impl> impl, ModuleManifest manifest, std::shared_ptr<ModuleCancel> cancel)
    : impl_(std::move(impl)), manifest_(std::move(manifest)), cancel_(std::move(cancel)) {}

ModuleRuntime::~ModuleRuntime() {
  {
    std::lock_guard lock(cancel_->mutex_);
    cancel_->wake_ = nullptr;
  }
  // A pending settled sink is dropped: its embedder is ending the runtime.
  impl_->settledSink = nullptr;
  if (impl_->call) impl_->finish({false, {}, "Cancelled", "the module instance ended"});
  Loop::current().setPump(nullptr);
  Loop::current().clearTimers();
  impl_->module = {};
  impl_->engine->releaseRunResources();
  impl_->engine->releaseContextResources();
  impl_->engine.reset();
}

ModuleRuntime::Loaded ModuleRuntime::load(const std::vector<std::uint8_t>& bytecode, std::string_view expectedManifest,
                                          ModuleGrants grants, ModuleLimits limits) {
  ModuleManifest expected;
  try {
    expected = ModuleManifest::parse(expectedManifest);
  } catch (const std::invalid_argument& e) {
    return ModuleLoadError{ModuleLoadErrc::LoadFailed, e.what()};
  }
  {
    std::string named;
    const Json j = Json::parse(expectedManifest, nullptr, /*allow_exceptions=*/false);
    if (const auto bundle = j.find("bundle"); bundle != j.end() && bundle->is_object()) {
      if (const auto hash = bundle->find("bytecodeSha256"); hash != bundle->end() && hash->is_string()) {
        named = hash->get<std::string>();
      }
    }
    if (named.empty()) {
      return ModuleLoadError{ModuleLoadErrc::ManifestMismatch, "the manifest of " + expected.name + " names no bytecode hash"};
    }
    if (named != moduleBytecodeHash(bytecode)) {
      return ModuleLoadError{ModuleLoadErrc::ManifestMismatch,
                             "the bytecode of " + expected.name + " is not the bytecode its manifest names"};
    }
  }
  if (expected.hostApi != kModuleHostApi) {
    return ModuleLoadError{ModuleLoadErrc::Unsupported, "the module needs host API " + std::to_string(expected.hostApi) +
                                                            ", this loader implements " + std::to_string(kModuleHostApi)};
  }
  if (expected.concurrency != "serial") {
    return ModuleLoadError{ModuleLoadErrc::Unsupported, "only the serial scheduler exists"};
  }
  if (!expected.db.empty() && !grants.db) {
    return ModuleLoadError{ModuleLoadErrc::NeedNotGranted, "need db (" + expected.db + ") has no grant"};
  }
  if (!expected.folders.empty() && grants.folders.empty()) {
    return ModuleLoadError{ModuleLoadErrc::NeedNotGranted, "need folders (" + expected.folders + ") has no grant"};
  }
  if (expected.db == "read" && grants.db && !grants.db->queryOnly) {
    return ModuleLoadError{ModuleLoadErrc::NeedNotGranted, "a db read need takes a query_only grant"};
  }

  // Shared with ModuleRuntime and the embedder's threads.
  auto cancel = std::make_shared<ModuleCancel>();
  auto impl = std::make_unique<Impl>();
  impl->cancel = cancel;
  impl->engine = js::createQuickJsEngine();
  js::Engine& e = *impl->engine;
  e.setMemoryLimit(limits.heapBytes);
  // The handler runs on this thread, inside the engine that impl owns.
  Impl* self = impl.get();
  e.setInterruptHandler([self] { return self->interruptDue(); });

  HostOptions options;
  options.inlineHostJobs = true;
  std::set<std::string> installed = kBaseCapabilities;
  if (grants.db && !expected.db.empty()) {
    options.sqliteDirectory = pathToUtf8(grants.db->database.parent_path());
    options.sqliteQueryOnly = grants.db->queryOnly;
    // The capability registers its connections; cancel interrupts them. The
    // registry lives inside the shared cancel object, so alias it.
    options.sqliteConnections = std::shared_ptr<SqliteConnections>(cancel, &cancel->connections_);
    installed.insert("sqlite");
  }
  if (!expected.folders.empty()) {
    for (const auto& folder : grants.folders) {
      (expected.folders == "write" ? options.writeRoots : options.readRoots).push_back(pathToUtf8(folder));
    }
    (expected.folders == "write" ? options.dynamicWriteRoots : options.dynamicReadRoots) = grants.dynamicFolders;
    installed.insert("files");
    installed.insert("folders");
  }
  {
    std::lock_guard lock(cancel->mutex_);
    Loop* loop = &Loop::current();
    cancel->wake_ = [loop] { loop->wake(); };
  }

  try {
    js::Value host = e.object();
    e.set(host, "log", e.function("log", 2, [](js::Engine& en, Args a) {
      const std::string level = a.size() > 0 ? en.toString(a[0]) : "info";
      const std::string message = a.size() > 1 ? en.toString(a[1]) : "";
      std::fprintf(stderr, "[module %s] %s\n", level.c_str(), message.c_str());
      return en.undefined();
    }));
    e.set(host, "end", e.function("end", 3, [self](js::Engine& en, Args a) {
      const bool more = a.size() > 2 && en.toString(a[2]) == "true";
      self->onGuestEnd(static_cast<ModuleCallId>(std::stoull(en.toString(a.at(0)))), en.toString(a.at(1)), more);
      return en.undefined();
    }));
    e.set(host, "settled", e.function("settled", 1, [self](js::Engine& en, Args a) {
      if (self->settling == static_cast<ModuleCallId>(std::stoull(en.toString(a.at(0))))) {
        self->settling = 0;
        self->settle(true);
      }
      return en.undefined();
    }));
    // report(callId, step, documentId, message): one failure of the work a
    // call does after its commit (D12). The embedder gets it with the call's
    // settled result. A report that names another call is dropped.
    e.set(host, "report", e.function("report", 4, [self](js::Engine& en, Args a) {
      // An empty call id names the call that runs or settles: a serial
      // instance has one, and the code that reports does not always know it.
      const std::string named = a.empty() ? std::string() : en.toString(a[0]);
      const ModuleCallId open = self->call ? self->call->id : self->settling;
      const ModuleCallId id = named.empty() ? open : static_cast<ModuleCallId>(std::stoull(named));
      if (id == 0 || id != open || id != self->reporting || !self->settledSink) return en.undefined();
      const auto text = [&](std::size_t i) { return a.size() > i ? en.toString(a[i]) : std::string(); };
      ModuleReport report{text(1), text(2), text(3)};
      // One save asks for its folder more than once. The same failure counts once.
      if (std::find(self->reports.begin(), self->reports.end(), report) == self->reports.end()) {
        self->reports.push_back(std::move(report));
      }
      return en.undefined();
    }));
    e.set(host, "emit", e.function("emit", 2, [self](js::Engine& en, Args a) {
      const auto id = static_cast<ModuleCallId>(std::stoull(en.toString(a.at(0))));
      if (self->call && self->call->id == id && !self->call->cancelledAt && self->call->onItem) {
        self->call->onItem(en.toString(a.at(1)));
      }
      return en.undefined();
    }));
    for (const auto& capability : host::capabilities()) {
      if (!installed.contains(capability.name)) continue;
      js::Value object = e.object();
      capability.install(e, object, options);
      e.set(host, capability.name, object);
    }
    js::Value granted = e.object();
    if (installed.contains("sqlite") && grants.db) {
      // A module that writes files names the database by its full path, which
      // the folder lock files sit beside.
      e.set(granted, "db", e.string(expected.folders.empty() ? pathToUtf8(grants.db->database.filename())
                                                             : pathToUtf8(grants.db->database)));
    }
    if (installed.contains("folders")) {
      js::Value list = e.array();
      std::uint32_t i = 0;
      for (const auto& folder : grants.folders) e.setIndex(list, i++, e.string(pathToUtf8(folder)));
      e.set(granted, "folders", list);
      // "rows": the embedder authorizes project folders by their workspace
      // rows and replaces the set itself, so the guest skips its own list
      // test and the C++ confinement is the one check (D13).
      e.set(granted, "folderSource", e.string(grants.dynamicFolders ? "rows" : "grants"));
    }
    e.set(host, "grants", granted);
    e.set(e.global(), "__host", host);

    const js::Value evaluation = e.evaluateBytecode(Guest::bytecodePayload(bytecode));
    if (e.isPromise(evaluation)) {
      bool done = false;
      std::string error;
      js::then(
          e, evaluation, [&done](js::Engine&, const js::Value&) { done = true; },
          [&done, &error](js::Engine& en, const js::Value& v) {
            done = true;
            error = en.toString(v);
          });
      Loop& loop = Loop::current();
      loop.setPump([&e] { return e.drainJobs() > 0; });
      loop.run([&done] { return done; });
      loop.setPump(nullptr);
      loop.clearTimers();
      if (!done) throw std::runtime_error("the module's top-level await never settled");
      if (!error.empty()) throw std::runtime_error(error);
    }
    impl->module = e.get(e.global(), "__module");
    if (!e.isObject(impl->module)) throw std::runtime_error("the bundle did not define globalThis.__module");
    const std::string own = e.toString(e.call(e.get(impl->module, "manifest"), impl->module, {}));
    ModuleManifest bundled;
    try {
      bundled = ModuleManifest::parse(own);
    } catch (const std::invalid_argument& err) {
      impl->module = {};
      return ModuleLoadError{ModuleLoadErrc::ManifestMismatch, err.what()};
    }
    if (!(bundled == expected)) {
      impl->module = {};
      return ModuleLoadError{ModuleLoadErrc::ManifestMismatch,
                             "the bundle's manifest of " + bundled.name + " v" + std::to_string(bundled.version) +
                                 " differs from the manifest file of " + expected.name + " v" +
                                 std::to_string(expected.version)};
    }
  } catch (const std::exception& err) {
    impl->module = {};
    {
      std::lock_guard lock(cancel->mutex_);
      cancel->wake_ = nullptr;
    }
    Loop::current().setPump(nullptr);
    Loop::current().clearTimers();
    return ModuleLoadError{ModuleLoadErrc::LoadFailed, err.what()};
  }
  return std::make_unique<ModuleRuntime>(Key{}, std::move(impl), std::move(expected), std::move(cancel));
}

ModuleCallId ModuleRuntime::start(std::string_view procedure, const ModuleCaller& caller, std::string payload,
                                  ItemSink onItem, EndSink onEnd, SettledSink onSettled) {
  Impl& s = *impl_;
  if (s.call || s.settling != 0 || cancel_->shuttingDown()) return 0;
  const ModuleCallId id = s.nextId++;
  s.reporting = id;
  s.reports.clear();
  s.settledSink = std::move(onSettled);
  s.call = Impl::Call{id, std::move(onItem), std::move(onEnd), std::nullopt, false};
  cancel_->open_.store(id);
  js::Engine& e = *s.engine;
  const Json who = {{"userId", caller.userId}, {"projectId", caller.projectId}};
  try {
    e.call(e.get(s.module, "start"), s.module,
           {e.string(std::to_string(id)), e.string(procedure), e.string(who.dump()), e.string(payload)});
  } catch (const js::JsError& err) {
    s.finish({false, {}, "Internal", err.what()});
  }
  return id;
}

void ModuleRuntime::pump(std::stop_token stop) {
  Impl& s = *impl_;
  if (!s.call && s.settling == 0) return;
  js::Engine& e = *s.engine;
  Loop& loop = Loop::current();
  loop.setPump([&s, &e] {
    s.observeCancel();
    return e.drainJobs() > 0;
  });
  try {
    loop.run([&] {
      s.observeCancel();
      return (!s.call && s.settling == 0) || stop.stop_requested() || cancel_->shuttingDown();
    });
  } catch (const std::exception& err) {
    s.finish({false, {}, "Internal", err.what()});
  }
  loop.setPump(nullptr);
  if (s.call && !stop.stop_requested()) {
    s.finish({false, {}, cancel_->shuttingDown() ? "Cancelled" : "Internal",
              cancel_->shuttingDown() ? "the module instance is shutting down" : "the call settled no result"});
  }
  if (s.settling != 0 && !stop.stop_requested()) {
    // The work after the reply stopped or can make no more progress. A
    // replay of the call repeats it.
    std::fprintf(stderr, "[module] the work after call %llu did not settle\n", static_cast<unsigned long long>(s.settling));
    s.settling = 0;
    s.settle(false);
  }
  if (!s.call && s.settling == 0) loop.clearTimers();
}

void ModuleRuntime::collectIfIdle() {
  if (!impl_->call && impl_->settling == 0) impl_->engine->collectGarbage();
}

std::size_t ModuleRuntime::heapBytes() const { return impl_->engine->heapBytes(); }

void runOnModuleStack(const std::function<void()>& body) {
#if defined(_WIN32)
  body();
#else
  pthread_attr_t attr;
  pthread_attr_init(&attr);
  pthread_attr_setstacksize(&attr, js::kWorkerStackBytes);
  pthread_t thread;
  auto entry = [](void* arg) -> void* {
    (*static_cast<const std::function<void()>*>(arg))();
    return nullptr;
  };
  const bool started = pthread_create(&thread, &attr, entry, const_cast<std::function<void()>*>(&body)) == 0;
  pthread_attr_destroy(&attr);
  if (started) pthread_join(thread, nullptr);
  else body();
#endif
}

}  // namespace gr
