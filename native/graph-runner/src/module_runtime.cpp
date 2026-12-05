// gr::ModuleRuntime: see include/nodetool/module_runtime.h.
#include "nodetool/module_runtime.h"

#include "host/capabilities.h"
#include "js/engine.h"
#include "kernel/guest.h"
#include "kernel/json.h"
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

std::string moduleBytecodeHash(std::span<const std::uint8_t> bytes) {
  static constexpr std::array<std::uint32_t, 64> k = {
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2};
  std::array<std::uint32_t, 8> h = {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                                    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
  const auto rotr = [](std::uint32_t x, int n) { return (x >> n) | (x << (32 - n)); };
  // The message, padded to whole 64-byte blocks with the bit length last.
  std::vector<std::uint8_t> m(bytes.begin(), bytes.end());
  const std::uint64_t bits = std::uint64_t(bytes.size()) * 8;
  m.push_back(0x80);
  while (m.size() % 64 != 56) m.push_back(0);
  for (int i = 7; i >= 0; --i) m.push_back(static_cast<std::uint8_t>(bits >> (i * 8)));
  for (std::size_t block = 0; block < m.size(); block += 64) {
    std::array<std::uint32_t, 64> w{};
    for (std::size_t i = 0; i < 16; ++i) {
      const std::uint8_t* p = &m[block + i * 4];
      w[i] = (std::uint32_t(p[0]) << 24) | (std::uint32_t(p[1]) << 16) | (std::uint32_t(p[2]) << 8) | p[3];
    }
    for (std::size_t i = 16; i < 64; ++i) {
      const std::uint32_t s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >> 3);
      const std::uint32_t s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    auto [a, b, c, d, e, f, g, hh] = h;
    for (std::size_t i = 0; i < 64; ++i) {
      const std::uint32_t t1 = hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + k[i] + w[i];
      const std::uint32_t t2 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
      hh = g; g = f; f = e; e = d + t1; d = c; c = b; b = a; a = t1 + t2;
    }
    const std::array<std::uint32_t, 8> add = {a, b, c, d, e, f, g, hh};
    for (std::size_t i = 0; i < 8; ++i) h[i] += add[i];
  }
  static constexpr char hex[] = "0123456789abcdef";
  std::string out;
  out.reserve(64);
  for (const std::uint32_t word : h) {
    for (int shift = 28; shift >= 0; shift -= 4) out.push_back(hex[(word >> shift) & 0xf]);
  }
  return out;
}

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
    if (done.onEnd) done.onEnd(std::move(end));
    // A call with no work after its reply settles at its end.
    if (settling != done.id) settle(true);
  }

  // Hands the reports to the embedder once per call. `settled` is false
  // when the work after the reply stopped or made no more progress.
  void settle(bool settled) {
    SettledSink sink = std::move(settledSink);
    settledSink = nullptr;
    ModuleSettled result{settled, std::move(reports)};
    reports.clear();
    if (sink) sink(std::move(result));
  }

  void onGuestEnd(ModuleCallId id, const std::string& text, bool more) {
    if (!call || call->id != id) return;
    if (more) settling = id;
    // serveModule writes an ok end as JSON.stringify({ok: true, value}), so
    // the text after the prefix is the value's JSON as it stands.
    static constexpr std::string_view kOk = R"({"ok":true,"value":)";
    if (text.size() > kOk.size() && text.starts_with(kOk) && text.back() == '}') {
      finish({true, text.substr(kOk.size(), text.size() - kOk.size() - 1), {}, {}});
      return;
    }
    ModuleEnd end;
    try {
      const Json result = Json::parse(text);
      end.ok = result.value("ok", false);
      if (end.ok) {
        end.json = result.contains("value") ? result["value"].dump() : "null";
      } else {
        const Json error = result.value("error", Json::object());
        end.code = error.value("code", std::string("Internal"));
        end.message = error.value("message", std::string());
        end.json = error.dump();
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
    try {
      engine->call(engine->get(module, "cancel"), module, {engine->string(std::to_string(call->id))});
    } catch (const js::JsError&) {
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
    try {
      const Json j = Json::parse(expectedManifest);
      if (j.contains("bundle") && j["bundle"].is_object()) named = j["bundle"].value("bytecodeSha256", std::string());
    } catch (const std::exception&) {
      // parse() above accepted the text, so this does not happen.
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
