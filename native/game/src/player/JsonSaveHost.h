#pragma once
#include "NativeGameJsonCodec.h"
#include "boundary/RuntimeJsonCodec.h"
#include "core/JsonSave.h"
#include "core/RuntimeTypes.h"
#include "core/Session.h"
#include <QCryptographicHash>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QLockFile>
#include <QSaveFile>
#include <QStandardPaths>
#include <algorithm>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <map>
#include <mutex>
#include <span>
#include <string>
#include <thread>
#include <vector>

namespace nodetool::game {
struct JsonSaveHostReport {
  std::string persistence;
  bool replay = false;
  std::vector<std::string> diagnostics;
  bool operator==(const JsonSaveHostReport &) const = default;
};

// Thread affinity: single thread or externally mutex-guarded (not thread-safe).
class JsonSaveStore {
public:
  explicit JsonSaveStore(std::string gameId = {}, bool durable = false,
                         QString storageRoot = {})
      : durable_(durable) {
    if (durable_) {
      const auto base =
          storageRoot.isEmpty()
              ? QStandardPaths::writableLocation(QStandardPaths::AppDataLocation)
              : storageRoot;
      if (!base.isEmpty()) {
        const auto name =
            QCryptographicHash::hash(
                QByteArray::fromStdString(
                    Json::array({gameId, "native-cpp-1"}).dump()),
                QCryptographicHash::Sha256)
                .toHex();
        root_ = base + "/json-saves/" + QString::fromLatin1(name);
      }
    }
  }
  schema::OpaqueJson performTyped(const schema::NativeSaveRequest &request) {
    if (const auto *save = std::get_if<schema::NativeSaveRequestSave>(&request)) {
      const std::string scope(schema::toJsonString(save->scope));
      Json dataObj = Json::object();
      for (const auto &[k, v] : save->data) {
        dataObj[k] = schema::toJson(v);
      }
      write(scope, save->slot,
            {{"formatVersion", 1}, {"data", std::move(dataObj)}});
      return schema::OpaqueJson{"null"};
    }
    if (const auto *load = std::get_if<schema::NativeSaveRequestLoad>(&request)) {
      const std::string scope(schema::toJsonString(load->scope));
      const Json data = read(scope, load->slot);
      return schema::OpaqueJson{data.dump()};
    }
    const auto &opaque = std::get<schema::OpaqueJson>(request);
    return schema::OpaqueJson{perform(schema::toJson(opaque)).dump()};
  }
  Json perform(const Json &request) {
    const auto scope = request.at("scope").get<std::string>(),
               slot = request.at("slot").get<std::string>();
    if (request.at("kind") == "save") {
      write(scope, slot, {{"formatVersion", 1}, {"data", request.at("data")}});
      return nullptr;
    }
    return read(scope, slot);
  }

private:
  bool durable_;
  QString root_;
  std::map<std::string, Json> memory_;
  QString directory(const std::string &scope) const {
    if (root_.isEmpty()) {
      throw Error("storage_error", "JSON save storage location is unavailable");
    }
    return root_ + "/" + QString::fromStdString(scope);
  }
  Json read(const std::string &scope, const std::string &slot) {
    Json record;
    if (!durable_) {
      const auto found = memory_.find(scope + "/" + slot);
      if (found == memory_.end()) {
        return nullptr;
      }
      record = found->second;
    } else {
      QFile file(directory(scope) + "/" + QString::fromStdString(slot) +
                 ".json");
      if (!file.exists()) {
        return nullptr;
      }
      if (QFileInfo(file).isSymLink() || !QFileInfo(file).isFile()) {
        throw Error("storage_error", "JSON saves require regular files");
      }
      if (!file.open(QIODevice::ReadOnly) || file.size() > 17 * 1024) {
        throw Error("storage_error", "Cannot read bounded JSON save");
      }
      const auto bytes = file.read(17 * 1024 + 1);
      if (bytes.size() > 17 * 1024) {
        throw Error("storage_error", "JSON save exceeds byte limit");
      }
      record = Json::parse(bytes.toStdString());
    }
    if (!record.is_object() || record.size() != 2 ||
        record.value("formatVersion", 0) != 1 || !record.contains("data")) {
      throw Error("storage_error", "Invalid JSON save record");
    }
    validateSaveData(record.at("data"));
    return record.at("data");
  }
  void write(const std::string &scope, const std::string &slot,
             const Json &record) {
    if (!durable_) {
      const auto key = scope + "/" + slot;
      std::size_t count = 0;
      for (const auto &[name, value] : memory_) {
        (void)value;
        if (name.starts_with(scope + "/")) {
          ++count;
        }
      }
      if (!memory_.contains(key) && count >= 16) {
        throw Error("storage_error", "JSON save slot limit reached");
      }
      memory_[key] = record;
      return;
    }
    const auto path = directory(scope);
    if (!QDir().mkpath(path)) {
      throw Error("storage_error", "Cannot create JSON save directory");
    }
    QLockFile lock(path + "/.write.lock");
    if (!lock.tryLock(0)) {
      throw Error("storage_error", "JSON save storage is busy");
    }
    const auto target = path + "/" + QString::fromStdString(slot) + ".json";
    if (!QFile::exists(target) &&
        QDir(path).entryList({"*.json"}, QDir::Files).size() >= 16) {
      throw Error("storage_error", "JSON save slot limit reached");
    }
    if (QFileInfo(target).isSymLink()) {
      throw Error("storage_error", "JSON save symlinks are not supported");
    }
    QSaveFile file(target);
    const auto bytes = QByteArray::fromStdString(record.dump());
    if (!file.open(QIODevice::WriteOnly) || file.write(bytes) != bytes.size() ||
        !file.commit()) {
      throw Error("storage_error", "Cannot atomically write JSON save");
    }
  }
};

/** A serialized bounded IO worker. Completions retain their originating live
 * epoch. */
// Thread affinity: owns a background save worker thread; public methods are
// thread-safe via an internal mutex and condition variable queue.
class JsonSaveWorker {
public:
  explicit JsonSaveWorker(JsonSaveStore store)
      : store_(std::move(store)),
        thread_([this](std::stop_token stop) { run(stop); }) {}
  void reset(std::uint64_t generation) {
    std::scoped_lock lock(mutex_);
    ++epoch_;
    generation_ = generation;
    completed_.clear();
  }
  void submitTyped(const schema::NativeSaveRequest &request) {
    std::scoped_lock lock(mutex_);
    if (queue_.size() + active_ + completed_.size() >= 8) {
      diagnostic("JSON save queue is full");
      return;
    }
    queue_.push_back({epoch_, request});
    wake_.notify_all();
  }
  void submit(const Json &request) {
    submitTyped(schema::fromJson_NativeSaveRequest(request));
  }
  std::vector<LoadedSaveEntry> takeLoadedTyped(std::uint64_t generation) {
    std::scoped_lock lock(mutex_);
    std::vector<LoadedSaveEntry> result;
    if (generation != generation_) {
      return result;
    }
    while (!completed_.empty() && result.size() < 2) {
      result.push_back(std::move(completed_.front()));
      completed_.pop_front();
    }
    return result;
  }
  Json takeLoaded(std::uint64_t generation) {
    auto result = Json::array();
    for (const auto &entry : takeLoadedTyped(generation)) {
      result.push_back({{"scope", entry.scope},
                        {"slot", entry.slot},
                        {"data", schema::toJson(entry.data)}});
    }
    return result;
  }
  void drain() {
    std::unique_lock lock(mutex_);
    wake_.wait(lock, [this] { return queue_.empty() && active_ == 0; });
  }
  std::vector<std::string> diagnosticsTyped() const {
    std::scoped_lock lock(mutex_);
    return diagnostics_;
  }
  Json diagnostics() const {
    Json out = Json::array();
    for (const auto &msg : diagnosticsTyped()) {
      out.push_back(msg);
    }
    return out;
  }

private:
  struct Pending {
    std::uint64_t epoch;
    schema::NativeSaveRequest request;
  };
  JsonSaveStore store_;
  mutable std::mutex mutex_;
  std::condition_variable_any wake_;
  std::deque<Pending> queue_;
  std::deque<LoadedSaveEntry> completed_;
  std::uint64_t generation_ = 0, epoch_ = 0;
  std::size_t active_ = 0;
  std::vector<std::string> diagnostics_;
  std::jthread thread_;
  void diagnostic(const std::string &message) {
    if (diagnostics_.size() < 256) {
      diagnostics_.push_back(message.substr(0, 4096));
    }
  }
  void run(std::stop_token stop) {
    while (!stop.stop_requested()) {
      std::unique_lock lock(mutex_);
      if (!wake_.wait(lock, stop, [this] { return !queue_.empty(); })) {
        return;
      }
      auto pending = std::move(queue_.front());
      queue_.pop_front();
      if (pending.epoch != epoch_) {
        wake_.notify_all();
        continue;
      }
      ++active_;
      lock.unlock();
      schema::OpaqueJson data{"null"};
      std::string error;
      const auto *loadReq =
          std::get_if<schema::NativeSaveRequestLoad>(&pending.request);
      try {
        data = store_.performTyped(pending.request);
        if (loadReq && data.isNull()) {
          error = "JSON save slot is empty";
        }
      } catch (const std::exception &failure) {
        error = failure.what();
      }
      lock.lock();
      --active_;
      if (!error.empty()) {
        diagnostic(error);
      }
      if (pending.epoch == epoch_ && loadReq) {
        completed_.push_back(LoadedSaveEntry{
            std::string(schema::toJsonString(loadReq->scope)), loadReq->slot,
            std::move(data)});
      }
      wake_.notify_all();
    }
  }
};

/** Post-commit JSON storage. Editor memory is ephemeral. Durable IO never runs
 * in simulation. */
// Thread affinity: simulation thread for step/submit/takeLoaded/drain;
// reportTyped()/report() are safe to read from the Qt GUI thread.
class JsonSaveHost {
public:
  explicit JsonSaveHost(std::string gameId = {}, bool durable = false,
                        bool replay = false, QString storageRoot = {})
      : durable_(durable), replay_(replay) {
    if (durable_ && !replay_) {
      worker_ = std::make_unique<JsonSaveWorker>(
          JsonSaveStore(std::move(gameId), true, std::move(storageRoot)));
    }
  }
  std::vector<LoadedSaveEntry> takeLoadedTyped(std::uint64_t generation) {
    resetIfChanged(generation);
    if (worker_) {
      return worker_->takeLoadedTyped(generation);
    }
    std::vector<LoadedSaveEntry> loaded;
    while (!pending_.empty() && loaded.size() < 2) {
      loaded.push_back(std::move(pending_.front()));
      pending_.pop_front();
    }
    return loaded;
  }
  void submitRequestsTyped(
      std::uint64_t generation,
      std::span<const schema::NativeSaveRequest> requests) {
    resetIfChanged(generation);
    for (const auto &request : requests) {
      if (worker_) {
        worker_->submitTyped(request);
        continue;
      }
      schema::OpaqueJson data{"null"};
      const auto *loadReq =
          std::get_if<schema::NativeSaveRequestLoad>(&request);
      try {
        data = memory_.performTyped(request);
        if (loadReq && data.isNull()) {
          diagnostic("JSON save slot is empty");
        }
      } catch (const std::exception &error) {
        diagnostic(error.what());
      }
      if (loadReq) {
        if (pending_.size() >= 8) {
          diagnostic("JSON save load queue is full");
        } else {
          pending_.push_back(LoadedSaveEntry{
              std::string(schema::toJsonString(loadReq->scope)), loadReq->slot,
              std::move(data)});
        }
      }
    }
  }
  schema::NativeFrame stepTyped(Session &session, TickInput input) {
    const auto generation = session.generation();
    resetIfChanged(generation);
    if (!replay_) {
      if (!input.loaded.empty()) {
        throw Error("validation_error",
                    "Recorded loaded input requires replay mode");
      }
      auto loaded = takeLoadedTyped(generation);
      if (!loaded.empty()) {
        input.loaded = std::move(loaded);
      }
    }
    auto frame = session.stepTyped(input);
    lastInputTyped_ = input;
    if (replay_) {
      return frame;
    }
    std::uint64_t frameGeneration = generation;
    std::span<const schema::NativeSaveRequest> requests;
    if (const auto *f3 = std::get_if<schema::NativeFrame3D>(&frame)) {
      frameGeneration =
          static_cast<std::uint64_t>(std::max<int64_t>(0, f3->generation));
      requests = f3->hostRequests;
    } else if (const auto *f2 = std::get_if<schema::NativeFrame2D>(&frame)) {
      frameGeneration =
          static_cast<std::uint64_t>(std::max<int64_t>(0, f2->generation));
      requests = f2->hostRequests;
    }
    submitRequestsTyped(frameGeneration, requests);
    return frame;
  }
  // Legacy JSON boundary wrapper (retained for EditorController & EditorTest).
  Json step(Session &session, Json input) {
    if (!replay_ && input.is_object() && input.contains("loaded")) {
      throw Error("validation_error",
                  "Recorded loaded input requires replay mode");
    }
    auto frame = stepTyped(session, boundary::tickInputFromJson(input));
    lastInput_ = boundary::tickInputToJson(lastInputTyped_);
    return schema::toJson(frame);
  }
  void drain() {
    if (worker_) {
      worker_->drain();
    }
  }
  const TickInput &lastInputTyped() const noexcept { return lastInputTyped_; }
  const Json &lastInput() const noexcept { return lastInput_; }
  JsonSaveHostReport reportTyped() const {
    return JsonSaveHostReport{
        .persistence = durable_ ? "durable" : "memory",
        .replay = replay_,
        .diagnostics = worker_ ? worker_->diagnosticsTyped()
                               : diagnosticsSnapshot(),
    };
  }
  Json report() const {
    const auto r = reportTyped();
    Json diags = Json::array();
    for (const auto &msg : r.diagnostics) {
      diags.push_back(msg);
    }
    return {{"persistence", r.persistence},
            {"replay", r.replay},
            {"diagnostics", std::move(diags)}};
  }

private:
  bool durable_ = false, replay_ = false;
  std::uint64_t generation_ = 0;
  JsonSaveStore memory_;
  std::unique_ptr<JsonSaveWorker> worker_;
  std::deque<LoadedSaveEntry> pending_;
  struct DiagnosticState {
    std::mutex mutex;
    std::vector<std::string> values;
  };
  // Keep the host movable for editor session replacement. Only report data is
  // shared with the GUI, so the simulation and storage work never hold this
  // lock.
  std::unique_ptr<DiagnosticState> diagnostics_ =
      std::make_unique<DiagnosticState>();
  TickInput lastInputTyped_;
  Json lastInput_ = Json::object();
  std::vector<std::string> diagnosticsSnapshot() const {
    std::scoped_lock lock(diagnostics_->mutex);
    return diagnostics_->values;
  }
  void diagnostic(const std::string &message) {
    std::scoped_lock lock(diagnostics_->mutex);
    if (diagnostics_->values.size() < 256) {
      diagnostics_->values.push_back(message.substr(0, 4096));
    }
  }
  void resetIfChanged(std::uint64_t generation) {
    if (generation != generation_) {
      pending_.clear();
      generation_ = generation;
      if (worker_) {
        worker_->reset(generation);
      }
    }
  }
};
} // namespace nodetool::game
