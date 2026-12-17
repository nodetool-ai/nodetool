#include "Dispatcher.h"
#include "NativeGameJsonCodec.h"
#include "boundary/RuntimeJsonCodec.h"
#include "core/JsonSave.h"
#include "core/Session.h"
#include <algorithm>
#include <cmath>
#include <deque>
#include <map>
#include <type_traits>
namespace nodetool::game {
Json failure(const std::string &requestId, const std::string &code,
             const std::string &message, const std::string &path) {
  return Json{
      {"protocolVersion", 1},
      {"requestId", requestId},
      {"status", "error"},
      {"error", {{"code", code}, {"message", message}, {"path", path}}}};
}
namespace {
bool is2DDocument(const schema::NativeGameDocument &document) noexcept {
  return std::holds_alternative<schema::NativeGame2dDocument>(document);
}

std::uint64_t documentRevision(const schema::NativeGameDocument &document) {
  if (const auto *doc3d =
          std::get_if<schema::NativeGame3dDocument>(&document)) {
    return static_cast<std::uint64_t>(doc3d->revision);
  }
  if (const auto *doc2d =
          std::get_if<schema::NativeGame2dDocument>(&document)) {
    return static_cast<std::uint64_t>(doc2d->revision);
  }
  throw Error("validation_error", "Unsupported document dimension");
}

void compileScripts(const schema::NativeGameDocument &document) {
  nodetool::game::ScriptHost scripts;
  std::visit(
      [&scripts](const auto &doc) {
        using T = std::decay_t<decltype(doc)>;
        if constexpr (std::is_same_v<T, schema::NativeGame3dDocument> ||
                      std::is_same_v<T, schema::NativeGame2dDocument>) {
          for (const auto &source : doc.scripts) {
            (void)scripts.validateSource(source.source, source.id, source.language);
          }
        }
      },
      document);
}

void finiteTree(const Json &value, std::size_t depth = 0) {
  if (depth > 64) {
    throw Error("snapshot_error", "Snapshot nesting exceeds limit");
  }
  if (value.is_number_float() && !std::isfinite(value.get<double>())) {
    throw Error("snapshot_error", "Nonfinite snapshot value");
  }
  if (value.is_structured()) {
    for (const auto &item : value) {
      finiteTree(item, depth + 1);
    }
  }
}

TickInput decodeTickInput(const Json &input, bool is2D) {
  if (!input.is_object() || (!input.empty() && input.dump().size() > 65536)) {
    throw Error("validation_error", "Input must be bounded object");
  }
  if (input.empty()) {
    return TickInput{};
  }
  const auto validNumber = [](const Json &value) {
    return value.is_number() && std::isfinite(value.get<double>()) &&
           std::abs(value.get<double>()) <= 1000000.;
  };
  if (input.contains("move")) {
    const auto &move = input.at("move");
    const bool valid =
        is2D ? move.is_object() && move.size() == 2 && move.contains("x") &&
                   move.contains("y") && validNumber(move.at("x")) &&
                   validNumber(move.at("y"))
             : move.is_array() && move.size() == 3 &&
                   std::all_of(move.begin(), move.end(), validNumber);
    if (!valid) {
      throw Error(
          "validation_error",
          is2D
              ? "2D input.move must be an {x,y} object with finite bounded numbers"
              : "3D input.move must be a three-number tuple with finite bounded numbers",
          "input.move");
    }
  }
  if (input.contains("jump") && !input.at("jump").is_boolean()) {
    throw Error("validation_error", "input.jump must be boolean", "input.jump");
  }
  if (input.contains("look")) {
    const auto &look = input.at("look");
    if (!look.is_object() || look.size() != 2 || !look.contains("x") ||
        !look.contains("y")) {
      throw Error("validation_error", "input.look must be an {x,y} object",
                  "input.look");
    }
    for (const auto &value : look) {
      if (!validNumber(value)) {
        throw Error("validation_error",
                    "input.look must contain finite bounded numbers",
                    "input.look");
      }
    }
  }
  finiteTree(input);
  if (input.contains("loaded")) {
    validateLoadedSaves(input.at("loaded"));
  }
  return boundary::tickInputFromJson(input);
}

TypedTransaction decodeTransaction(const Json &rawTransaction, bool is2D) {
  const auto normalized =
      normalizeSchema(transactionSchema(is2D ? "2d" : "3d"), rawTransaction);
  if (is2D) {
    return schema::fromJson_NativeGame2dTransaction(normalized);
  }
  return schema::fromJson_NativeGameTransaction(normalized);
}

Json encodeOperations(const TypedOperations &operations) {
  Json encoded = Json::array();
  std::visit(
      [&encoded](const auto &ops) {
        for (const auto &op : ops) {
          encoded.push_back(schema::toJson(op));
        }
      },
      operations);
  return encoded;
}

Json encodeTransactionResult(const DocumentTransactionResult &txResult) {
  return Json{{"document", schema::toJson(txResult.document)},
              {"revision", txResult.revision},
              {"operations", encodeOperations(txResult.operations)},
              {"inverseOperations",
               encodeOperations(txResult.inverseOperations)}};
}
bool hasValidProtocolVersion(const Json &request) {
  const auto it = request.find("protocolVersion");
  if (it == request.end()) {
    return false;
  }
  if (it->is_number_unsigned()) {
    return it->get<std::uint64_t>() == 1;
  }
  if (it->is_number_integer()) {
    return it->get<std::int64_t>() == 1;
  }
  return false;
}
} // namespace

// Thread affinity: single service/worker thread only (not thread-safe).
class Dispatcher::Impl {
  std::map<std::string, Document> sessions_;
  std::map<std::string, std::unique_ptr<nodetool::game::Session>> games_;
  std::map<std::string, std::pair<Json, Json>> cache_;
  std::deque<std::string> cacheOrder_;
  std::size_t cacheBytes_ = 0;

public:
  Json dispatch(const Json &request) {
    const auto requestId = request.value("requestId", std::string{});
    if (requestId.empty() || requestId.size() > 128 ||
        !hasValidProtocolVersion(request)) {
      throw Error("protocol_error",
                  "Expected protocolVersion 1 and bounded requestId");
    }
    const auto cached = cache_.find(requestId);
    if (cached != cache_.end()) {
      if (cached->second.first != request) {
        throw Error("conflict", "Request id reused with different payload");
      }
      return cached->second.second;
    }
    Json result;
    const auto operation = request.at("operation").get<std::string>();
    if (operation == "hello") {
      result = {{"engine", "native-cpp-1"},
                {"build", std::string(nodetool::game::Session::buildIdentity())},
                {"schemaVersion", 4},
                {"schemaVersions", {4, 5}},
                {"dimensions", {"3d", "2d"}},
                {"protocolVersion", 1},
                {"snapshotRestoreScope", "same-session"},
                {"maxFrameBytes", MaxRequestBytes},
                {"capabilities",
                 {"validate", "open", "inspect", "transaction", "undo", "redo",
                  "close", "start", "step", "snapshot", "restore", "frame",
                  "reload"}}};
    } else if (operation == "validate") {
      const auto document =
          nodetool::game::validateDocumentTyped(request.at("document"));
      compileScripts(document);
      result = {{"document", schema::toJson(document)}};
    } else {
      const auto sessionId = request.at("sessionId").get<std::string>();
      if (sessionId.empty() || sessionId.size() > 128) {
        throw Error("validation_error", "Invalid session id");
      }
      if (operation == "open") {
        if (sessions_.contains(sessionId)) {
          throw Error("conflict", "Session already exists");
        }
        if (sessions_.size() >= 32) {
          throw Error("resource_limit", "Session limit reached");
        }
        auto normalized =
            nodetool::game::validateDocumentTyped(request.at("document"));
        compileScripts(normalized);
        auto [session, inserted] =
            sessions_.emplace(sessionId, Document(std::move(normalized)));
        (void)inserted;
        result = {{"document", schema::toJson(session->second.typed())},
                  {"revision", documentRevision(session->second.typed())}};
      } else {
        auto session = sessions_.find(sessionId);
        if (session == sessions_.end()) {
          throw Error("not_found", "Session does not exist");
        }
        try {
          if (operation == "start") {
            games_[sessionId] = std::make_unique<nodetool::game::Session>(
                session->second.typed(), request.value("seed", 1U));
            result = schema::toJson(games_.at(sessionId)->frameTyped());
          } else if (operation == "step" || operation == "snapshot" ||
                     operation == "restore" || operation == "frame" ||
                     operation == "reload") {
            auto game = games_.find(sessionId);
            if (game == games_.end()) {
              throw Error("unavailable_capability",
                          "Start simulation before gameplay operations");
            }
            if (operation == "step") {
              const TickInput tickInput =
                  request.contains("input")
                      ? decodeTickInput(request.at("input"),
                                        is2DDocument(session->second.typed()))
                      : TickInput{};
              result = schema::toJson(game->second->stepTyped(tickInput));
            } else if (operation == "snapshot") {
              result = game->second->snapshot();
            } else if (operation == "restore") {
              game->second->restore(request.at("snapshot"));
              result = schema::toJson(game->second->frameTyped());
            } else if (operation == "reload") {
              Document candidate = session->second;
              if (request.contains("document")) {
                const auto typedTx = decodeTransaction(
                    Json{{"requestId", requestId},
                         {"expectedRevision",
                          documentRevision(session->second.typed())},
                         {"operations",
                          Json::array(
                              {{{"kind", "replaceDocument"},
                                {"document", request.at("document")}}})}},
                    is2DDocument(session->second.typed()));
                candidate.transactTyped(typedTx);
              }
              game->second->reloadTyped(candidate.typed());
              session->second = std::move(candidate);
              result = schema::toJson(game->second->frameTyped());
            } else {
              result = schema::toJson(game->second->frameTyped());
            }
          } else if (operation == "inspect") {
            result = {{"document", schema::toJson(session->second.typed())},
                      {"revision", documentRevision(session->second.typed())}};
          } else if (operation == "transaction") {
            Document candidate = session->second;
            const auto typedTx = decodeTransaction(
                Json{{"requestId", requestId},
                     {"expectedRevision", request.at("expectedRevision")},
                     {"operations", request.at("operations")}},
                is2DDocument(session->second.typed()));
            const auto txResult = candidate.transactTyped(typedTx);
            compileScripts(candidate.typed());
            nodetool::game::checkCancellation();
            if (games_.contains(sessionId)) {
              games_.at(sessionId)->reloadTyped(candidate.typed());
            }
            session->second = std::move(candidate);
            result = encodeTransactionResult(txResult);
            result["sessionRestarted"] = games_.contains(sessionId);
          } else if (operation == "undo") {
            Document candidate = session->second;
            const auto txResult = candidate.undoTyped(
                request.at("expectedRevision").get<std::uint64_t>());
            compileScripts(candidate.typed());
            nodetool::game::checkCancellation();
            if (games_.contains(sessionId)) {
              games_.at(sessionId)->reloadTyped(candidate.typed());
            }
            session->second = std::move(candidate);
            result = encodeTransactionResult(txResult);
          } else if (operation == "redo") {
            Document candidate = session->second;
            const auto txResult = candidate.redoTyped(
                request.at("expectedRevision").get<std::uint64_t>());
            compileScripts(candidate.typed());
            nodetool::game::checkCancellation();
            if (games_.contains(sessionId)) {
              games_.at(sessionId)->reloadTyped(candidate.typed());
            }
            session->second = std::move(candidate);
            result = encodeTransactionResult(txResult);
          } else if (operation == "close") {
            games_.erase(sessionId);
            sessions_.erase(session);
            result = {{"closed", true}};
          } else {
            throw Error("unavailable_capability",
                        "Unsupported operation: " + operation);
          }
        } catch (const Error &error) {
          const auto game = games_.find(sessionId);
          const bool evicted =
              game != games_.end() && game->second->irrecoverable();
          if (evicted) {
            games_.erase(game);
            sessions_.erase(session);
          }
          auto response =
              failure(requestId, error.code, error.what(), error.path);
          if (error.hasDetails()) {
            response["error"]["details"] = Json::parse(error.details.raw);
          }
          if (error.code == "conflict" && !evicted) {
            response["error"]["currentRevision"] =
                documentRevision(session->second.typed());
          }
          remember(requestId, request, response);
          return response;
        }
      }
    }
    Json response{{"protocolVersion", 1},
                  {"requestId", requestId},
                  {"status", "ok"},
                  {"result", result}};
    remember(requestId, request, response);
    return response;
  }
  void remember(const std::string &id, const Json &request,
                const Json &response) {
    cacheBytes_ += request.dump().size() + response.dump().size();
    cache_[id] = {request, response};
    cacheOrder_.push_back(id);
    while (cacheOrder_.size() > 64 ||
           (cacheBytes_ > std::size_t{16} * 1024 * 1024 && cacheOrder_.size() > 1)) {
      const auto &oldest = cache_.at(cacheOrder_.front());
      cacheBytes_ -= oldest.first.dump().size() + oldest.second.dump().size();
      cache_.erase(cacheOrder_.front());
      cacheOrder_.pop_front();
    }
  }

  bool isSession2D(const std::string &sessionId) const {
    if (sessionId.empty() || sessionId.size() > 128) {
      throw Error("validation_error", "Invalid session id");
    }
    const auto session = sessions_.find(sessionId);
    if (session == sessions_.end()) {
      throw Error("not_found", "Session does not exist");
    }
    return is2DDocument(session->second.typed());
  }

  schema::NativeFrame stepSessionTyped(const std::string &sessionId,
                                       const TickInput &input) {
    if (sessionId.empty() || sessionId.size() > 128) {
      throw Error("validation_error", "Invalid session id");
    }
    const auto session = sessions_.find(sessionId);
    if (session == sessions_.end()) {
      throw Error("not_found", "Session does not exist");
    }
    const auto game = games_.find(sessionId);
    if (game == games_.end()) {
      throw Error("unavailable_capability",
                  "Start simulation before gameplay operations");
    }
    const bool is2D = is2DDocument(session->second.typed());
    const auto validScalar = [](double v) {
      return std::isfinite(v) && std::abs(v) <= 1000000.0;
    };
    if (input.move.has_value()) {
      if (is2D) {
        const auto *mv2 = std::get_if<schema::NativeGame2dVector>(&*input.move);
        if (!mv2 || !validScalar(mv2->x) || !validScalar(mv2->y)) {
          throw Error(
              "validation_error",
              "2D input.move must be an {x,y} object with finite bounded numbers",
              "input.move");
        }
      } else {
        const auto *mv3 = std::get_if<Vec3>(&*input.move);
        if (!mv3 || !validScalar((*mv3)[0]) || !validScalar((*mv3)[1]) ||
            !validScalar((*mv3)[2])) {
          throw Error(
              "validation_error",
              "3D input.move must be a three-number tuple with finite bounded numbers",
              "input.move");
        }
      }
    }
    if (input.look.has_value()) {
      if (!validScalar(input.look->x) || !validScalar(input.look->y)) {
        throw Error("validation_error",
                    "input.look must contain finite bounded numbers",
                    "input.look");
      }
    }
    if (!input.loaded.empty()) {
      validateLoadedSaves(input.loaded);
    }
    for (const auto &[key, raw] : input.extras) {
      if (key.empty() || key.size() > 128 || raw.raw.size() > 65536) {
        throw Error("validation_error", "Input extra exceeds limits");
      }
      Json parsed;
      try {
        parsed = Json::parse(raw.raw);
      } catch (const Json::exception &) {
        throw Error("validation_error", "Malformed input extra JSON");
      }
      finiteTree(parsed);
    }
    try {
      return game->second->stepTyped(input);
    } catch (const Error &) {
      if (game->second->irrecoverable()) {
        games_.erase(game);
        sessions_.erase(session);
      }
      throw;
    }
  }

  schema::NativeFrame frameSessionTyped(const std::string &sessionId) const {
    if (sessionId.empty() || sessionId.size() > 128) {
      throw Error("validation_error", "Invalid session id");
    }
    const auto session = sessions_.find(sessionId);
    if (session == sessions_.end()) {
      throw Error("not_found", "Session does not exist");
    }
    const auto game = games_.find(sessionId);
    if (game == games_.end()) {
      throw Error("unavailable_capability",
                  "Start simulation before gameplay operations");
    }
    return game->second->frameTyped();
  }
};

Dispatcher::Dispatcher() : impl_(std::make_unique<Impl>()) {}
Dispatcher::~Dispatcher() = default;
Json Dispatcher::dispatch(const Json &request) {
  return impl_->dispatch(request);
}
bool Dispatcher::isSession2D(const std::string &sessionId) const {
  return impl_->isSession2D(sessionId);
}
schema::NativeFrame Dispatcher::stepSessionTyped(const std::string &sessionId,
                                                 const TickInput &input) {
  return impl_->stepSessionTyped(sessionId, input);
}
schema::NativeFrame
Dispatcher::frameSessionTyped(const std::string &sessionId) const {
  return impl_->frameSessionTyped(sessionId);
}

} // namespace nodetool::game
