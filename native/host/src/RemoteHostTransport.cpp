#include "RemoteHostTransport.h"

#include <QByteArray>
#include <QCoreApplication>
#include <QEventLoop>
#include <QJsonDocument>
#include <QJsonObject>
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QPointer>
#include <QSet>
#include <QUrlQuery>
#include <nlohmann/json.hpp>

#include <algorithm>
#include <cctype>
#include <limits>
#include <optional>
#include <set>
#include <utility>
#include <vector>

namespace nodetool::host {

namespace {

using json = nlohmann::json;

constexpr const char* kBackendName = "server-client";
constexpr const char* kEntityMetadataKey = "nodetool_entity";
constexpr int kDefaultPageLimit = 50;
constexpr int kEntityAssetPageSize = 1000;
constexpr int kDefaultAsyncTimeoutMs = 30000;
constexpr int kMaxJobFilterPages = 20;

QString httpEquivalentScheme(const QString& scheme) {
  if (scheme == QLatin1String("wss")) {
    return QStringLiteral("https");
  }
  if (scheme == QLatin1String("ws")) {
    return QStringLiteral("http");
  }
  return scheme;
}

void attachServerToken(QNetworkRequest& request, const QUrl& server, const QString& token) {
  if (token.isEmpty()) {
    return;
  }
  const QUrl& url = request.url();
  const QString scheme = httpEquivalentScheme(url.scheme());
  if (scheme != httpEquivalentScheme(server.scheme()) ||
      (scheme != QLatin1String("http") && scheme != QLatin1String("https")) ||
      url.host().isEmpty() ||
      url.host().compare(server.host(), Qt::CaseInsensitive) != 0) {
    return;
  }
  const int defaultPort = scheme == QLatin1String("https") ? 443 : 80;
  if (url.port(defaultPort) != server.port(defaultPort)) {
    return;
  }
  request.setRawHeader("Authorization", "Bearer " + token.toUtf8());
  request.setAttribute(QNetworkRequest::RedirectPolicyAttribute,
                       QNetworkRequest::ManualRedirectPolicy);
}

QUrl buildEndpointUrl(const QUrl& baseUrl, const QString& pathSuffix) {
  QUrl url = baseUrl;
  QString basePath = url.path();
  while (basePath.endsWith(QLatin1Char('/'))) {
    basePath.chop(1);
  }
  url.setPath(basePath + pathSuffix);
  url.setQuery(QString{});
  url.setFragment({});
  return url;
}

std::string toLowerAscii(std::string_view input) {
  std::string out;
  out.reserve(input.size());
  for (unsigned char c : input) {
    out.push_back(static_cast<char>(std::tolower(c)));
  }
  return out;
}

std::string trimAscii(std::string_view input) {
  size_t begin = 0;
  while (begin < input.size() && std::isspace(static_cast<unsigned char>(input[begin]))) {
    ++begin;
  }
  size_t end = input.size();
  while (end > begin && std::isspace(static_cast<unsigned char>(input[end - 1]))) {
    --end;
  }
  return std::string(input.substr(begin, end - begin));
}

std::string normEntityName(std::string_view input) {
  return toLowerAscii(trimAscii(input));
}

std::string optString(const json& obj, const char* key) {
  if (const auto it = obj.find(key); it != obj.end() && it->is_string()) {
    return it->get<std::string>();
  }
  return {};
}

int optInt(const json& obj, const char* key, int fallback) {
  if (const auto it = obj.find(key); it != obj.end() && it->is_number_integer()) {
    return it->get<int>();
  }
  return fallback;
}

bool optBool(const json& obj, const char* key, bool fallback = false) {
  if (const auto it = obj.find(key); it != obj.end() && it->is_boolean()) {
    return it->get<bool>();
  }
  return fallback;
}

RawCallResponse makeError(ErrorCode code, std::string message) {
  return RawCallResponse{
      .ok = false,
      .valueJson = {},
      .error = Error{code, std::move(message), kBackendName},
  };
}

RawCallResponse makeOkJson(const json& value) {
  return RawCallResponse{
      .ok = true,
      .valueJson = value.dump(),
      .error = {},
  };
}

ErrorCode mapTrpcErrorCode(std::string_view code, int httpStatus) {
  if (code == "NOT_FOUND") return ErrorCode::NotFound;
  if (code == "CONFLICT") return ErrorCode::Conflict;
  if (code == "BAD_REQUEST") return ErrorCode::Invalid;
  if (code == "FORBIDDEN" || code == "UNAUTHORIZED") return ErrorCode::NotGranted;
  if (httpStatus == 404) return ErrorCode::NotFound;
  if (httpStatus == 409) return ErrorCode::Conflict;
  if (httpStatus == 400) return ErrorCode::Invalid;
  if (httpStatus == 401 || httpStatus == 403) return ErrorCode::NotGranted;
  return ErrorCode::Unknown;
}

struct TrpcCallOutcome {
  bool ok = false;
  json data;
  Error error;
};

TrpcCallOutcome parseTrpcReply(QNetworkReply* reply) {
  const QByteArray bytes = reply->readAll();
  const int httpStatus = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
  const QNetworkReply::NetworkError netErr = reply->error();
  const QString netErrStr = reply->errorString();

  if (netErr == QNetworkReply::OperationCanceledError) {
    return TrpcCallOutcome{
        .ok = false,
        .data = nullptr,
        .error = Error{ErrorCode::Cancelled, "Remote host request cancelled", kBackendName},
    };
  }

  const json parsed = json::parse(bytes.begin(), bytes.end(), nullptr, false);
  if (!parsed.is_discarded() && parsed.is_object()) {
    if (const auto errIt = parsed.find("error"); errIt != parsed.end() && errIt->is_object()) {
      const json& errObj = *errIt;
      std::string message = optString(errObj, "message");
      std::string trpcCode;
      if (const auto dataIt = errObj.find("data"); dataIt != errObj.end() && dataIt->is_object()) {
        trpcCode = optString(*dataIt, "code");
      }
      if (message.empty()) {
        message = !trpcCode.empty() ? trpcCode : "Server rejected request";
      }
      return TrpcCallOutcome{
          .ok = false,
          .data = nullptr,
          .error = Error{mapTrpcErrorCode(trpcCode, httpStatus), std::move(message), kBackendName},
      };
    }

    if (const auto resIt = parsed.find("result"); resIt != parsed.end() && resIt->is_object()) {
      if (const auto dataIt = resIt->find("data"); dataIt != resIt->end()) {
        return TrpcCallOutcome{
            .ok = true,
            .data = *dataIt,
            .error = {},
        };
      }
    }
  }

  if (netErr != QNetworkReply::NoError) {
    ErrorCode code = ErrorCode::Transport;
    if (httpStatus == 404) {
      code = ErrorCode::NotFound;
    } else if (httpStatus == 409) {
      code = ErrorCode::Conflict;
    } else if (httpStatus == 400) {
      code = ErrorCode::Invalid;
    } else if (httpStatus == 401 || httpStatus == 403) {
      code = ErrorCode::NotGranted;
    }
    return TrpcCallOutcome{
        .ok = false,
        .data = nullptr,
        .error = Error{code, netErrStr.toStdString(), kBackendName},
    };
  }

  return TrpcCallOutcome{
      .ok = false,
      .data = nullptr,
      .error = Error{ErrorCode::Invalid, "Invalid tRPC response payload", kBackendName},
  };
}

struct PaginatedSlice {
  json rows = json::array();
  json next = nullptr;
};

PaginatedSlice paginateJsonArray(const json& items, const char* idKey, int limit,
                                 const std::string& cursor) {
  PaginatedSlice out;
  if (!items.is_array()) {
    return out;
  }
  const int safeLimit = limit > 0 ? limit : kDefaultPageLimit;
  size_t start = 0;
  if (!cursor.empty()) {
    start = items.size();
    for (size_t i = 0; i < items.size(); ++i) {
      if (items[i].is_object() && optString(items[i], idKey) == cursor) {
        start = i + 1;
        break;
      }
    }
  }
  const size_t end = std::min(items.size(), start + static_cast<size_t>(safeLimit));
  for (size_t i = start; i < end; ++i) {
    out.rows.push_back(items[i]);
  }
  if (end < items.size() && !out.rows.empty() && out.rows.back().is_object()) {
    const std::string nextId = optString(out.rows.back(), idKey);
    if (!nextId.empty()) {
      out.next = nextId;
    }
  }
  return out;
}

json normalizeAssetRow(json obj) {
  if (!obj.is_object()) {
    return obj;
  }
  obj.erase("get_url");
  obj.erase("thumb_url");
  obj.erase("proxy_url");
  obj.erase("proxy_status");
  return obj;
}

json normalizeProjectRow(json obj) {
  if (!obj.is_object()) {
    return obj;
  }
  obj.erase("folder");
  if (!obj.contains("created_at") && obj.contains("createdAt") && obj["createdAt"].is_string()) {
    obj["created_at"] = obj["createdAt"];
  }
  if (!obj.contains("updated_at") && obj.contains("updatedAt") && obj["updatedAt"].is_string()) {
    obj["updated_at"] = obj["updatedAt"];
  }
  if (!obj.contains("archived")) {
    const auto archIt = obj.find("archivedAt");
    obj["archived"] = archIt != obj.end() && archIt->is_string() && !archIt->get<std::string>().empty();
  }
  return obj;
}

std::string entityMimeExt(std::string_view contentType) {
  if (contentType == "image/jpeg" || contentType == "image/jpg") return "jpg";
  if (contentType == "image/webp") return "webp";
  if (contentType == "image/gif") return "gif";
  if (contentType == "image/bmp") return "bmp";
  return "png";
}

std::optional<json> entityRowFromAsset(const json& asset, const std::string& fallbackProjectId) {
  if (!asset.is_object()) {
    return std::nullopt;
  }
  const auto metaIt = asset.find("metadata");
  if (metaIt == asset.end() || !metaIt->is_object()) {
    return std::nullopt;
  }
  const auto markerIt = metaIt->find(kEntityMetadataKey);
  if (markerIt == metaIt->end() || !markerIt->is_object()) {
    return std::nullopt;
  }
  const json& marker = *markerIt;
  if (optString(marker, "kind").empty() || optString(marker, "name").empty() ||
      optString(marker, "descriptor").empty()) {
    return std::nullopt;
  }

  const std::string assetId = optString(asset, "id");
  const std::string contentType = optString(asset, "content_type");
  const std::string swapped = optString(marker, "reference_asset_id");
  const std::string thumbnail = optString(marker, "thumbnail");

  json refImage;
  if (!swapped.empty() && swapped != assetId) {
    refImage = json{{"type", "image"}, {"asset_id", swapped}, {"uri", "asset://" + swapped}};
  } else if (!thumbnail.empty()) {
    refImage = json{{"type", "image"}, {"uri", thumbnail}};
  } else {
    refImage = json{{"type", "image"},
                    {"asset_id", assetId},
                    {"uri", "asset://" + assetId + "." + entityMimeExt(contentType)}};
  }

  json candidate = marker;
  candidate.erase("reference_asset_id");
  candidate.erase("thumbnail");
  candidate["type"] = "entity";
  candidate["id"] = assetId;
  const std::string assetProjectId = optString(asset, "project_id");
  candidate["project_id"] = assetProjectId.empty() ? fallbackProjectId : assetProjectId;
  candidate["reference_images"] = json::array({std::move(refImage)});
  if (const std::string createdAt = optString(asset, "created_at"); !createdAt.empty()) {
    candidate["created_at"] = createdAt;
  }
  if (const std::string updatedAt = optString(asset, "updated_at"); !updatedAt.empty()) {
    candidate["updated_at"] = updatedAt;
  }
  return candidate;
}

json normalizeSettingsList(const json& res) {
  json rows = json::array();
  if (!res.is_object() || !res.contains("settings") || !res["settings"].is_array()) {
    return rows;
  }
  for (const auto& item : res["settings"]) {
    if (!item.is_object() || optBool(item, "is_secret", false)) {
      continue;
    }
    const std::string key = optString(item, "env_var");
    if (key.empty()) {
      continue;
    }
    json val = nullptr;
    if (const auto vit = item.find("value"); vit != item.end() && !vit->is_null()) {
      if (vit->is_string()) {
        val = *vit;
      } else {
        val = vit->dump();
      }
    }
    rows.push_back(json{
        {"key", key},
        {"value", val},
        {"description", optString(item, "description")},
        {"updated_at", nullptr},
    });
  }
  std::sort(rows.begin(), rows.end(), [](const json& a, const json& b) {
    return optString(a, "key") < optString(b, "key");
  });
  return rows;
}

void copyIfPresent(json& dst, const json& src, const char* srcKey, const char* dstKey = nullptr) {
  const auto it = src.find(srcKey);
  if (it != src.end()) {
    dst[dstKey != nullptr ? dstKey : srcKey] = *it;
  }
}

void copyIfNonNull(json& dst, const json& src, const char* srcKey, const char* dstKey = nullptr) {
  const auto it = src.find(srcKey);
  if (it != src.end() && !it->is_null()) {
    dst[dstKey != nullptr ? dstKey : srcKey] = *it;
  }
}

}  // namespace

struct RemoteHostTransport::OperationState {
  bool cancelled = false;
  bool settled = false;
  std::vector<QPointer<QNetworkReply>> replies;
  std::function<void(RawCallResponse)> onDone;
  std::function<void()> onCleanup;

  void trackReply(QNetworkReply* reply) {
    replies.emplace_back(reply);
  }

  void finish(RawCallResponse response) {
    if (settled) {
      return;
    }
    settled = true;
    replies.clear();
    if (auto cleanup = std::move(onCleanup)) {
      cleanup();
    }
    if (auto done = std::move(onDone)) {
      done(std::move(response));
    }
  }

  void cancel() {
    if (settled) {
      return;
    }
    cancelled = true;
    settled = true;
    auto active = std::move(replies);
    replies.clear();
    onCleanup = nullptr;
    for (const QPointer<QNetworkReply>& reply : active) {
      if (reply) {
        reply->abort();
      }
    }
    if (auto done = std::move(onDone)) {
      done(makeError(ErrorCode::Cancelled, "Remote host request cancelled"));
    }
  }
};

namespace {

void sendTrpc(QNetworkAccessManager& nam, const QUrl& baseUrl, const QString& authToken,
              const std::shared_ptr<RemoteHostTransport::OperationState>& op,
              const QString& procedure, const std::optional<json>& input, bool mutation,
              int timeoutMs, std::function<void(TrpcCallOutcome)> onOutcome) {
  if (op->cancelled || op->settled) {
    return;
  }
  QUrl url = buildEndpointUrl(baseUrl, QStringLiteral("/trpc/") + procedure);
  QByteArray body;
  if (input.has_value()) {
    const std::string dumped = input->dump();
    body = QByteArray(dumped.data(), static_cast<qsizetype>(dumped.size()));
    if (!mutation) {
      const QByteArray encoded = QUrl::toPercentEncoding(QString::fromUtf8(body));
      url.setQuery(QStringLiteral("input=") + QString::fromLatin1(encoded), QUrl::StrictMode);
    }
  }

  QNetworkRequest request(url);
  request.setTransferTimeout(timeoutMs > 0 ? timeoutMs : kDefaultAsyncTimeoutMs);
  request.setAttribute(QNetworkRequest::RedirectPolicyAttribute,
                       QNetworkRequest::ManualRedirectPolicy);
  request.setRawHeader("X-Nodetool-Client", "native-host");
  if (mutation) {
    request.setHeader(QNetworkRequest::ContentTypeHeader, QStringLiteral("application/json"));
  }
  attachServerToken(request, baseUrl, authToken);

  QNetworkReply* reply = mutation ? nam.post(request, body) : nam.get(request);
  op->trackReply(reply);

  QObject::connect(
      reply, &QNetworkReply::finished, reply,
      [op, reply, onOutcome = std::move(onOutcome)]() mutable {
        TrpcCallOutcome outcome = parseTrpcReply(reply);
        reply->deleteLater();
        if (op->cancelled || op->settled) {
          return;
        }
        if (onOutcome) {
          onOutcome(std::move(outcome));
        }
      });
}

void hydrateSummaries(QNetworkAccessManager& nam, const QUrl& baseUrl, const QString& authToken,
                      const std::shared_ptr<RemoteHostTransport::OperationState>& op,
                      const QString& getProcedure, PaginatedSlice slice, int timeoutMs) {
  if (slice.rows.empty()) {
    op->finish(makeOkJson(json{{"rows", json::array()}, {"next", slice.next}}));
    return;
  }

  // Shared ownership is required because N parallel hydration replies each
  // populate their ordered entry and the final reply completes the operation.
  struct Batch {
    std::vector<std::optional<json>> entries;
    size_t remaining = 0;
    bool failed = false;
    json next;
  };
  auto batch = std::make_shared<Batch>();
  batch->entries.resize(slice.rows.size());
  batch->remaining = slice.rows.size();
  batch->next = std::move(slice.next);

  for (size_t i = 0; i < slice.rows.size(); ++i) {
    const std::string itemId = optString(slice.rows[i], "id");
    if (itemId.empty()) {
      --batch->remaining;
      if (batch->remaining == 0 && !batch->failed) {
        json hydrated = json::array();
        for (auto& entry : batch->entries) {
          if (entry.has_value()) {
            hydrated.push_back(std::move(*entry));
          }
        }
        op->finish(makeOkJson(json{{"rows", std::move(hydrated)}, {"next", batch->next}}));
      }
      continue;
    }

    sendTrpc(nam, baseUrl, authToken, op, getProcedure, json{{"id", itemId}}, false, timeoutMs,
             [op, batch, i](TrpcCallOutcome out) {
               if (batch->failed || op->cancelled || op->settled) {
                 return;
               }
               if (!out.ok) {
                 if (out.error.code != ErrorCode::NotFound) {
                   batch->failed = true;
                   op->finish(RawCallResponse{false, {}, std::move(out.error)});
                   return;
                 }
               } else {
                 batch->entries[i] = std::move(out.data);
               }
               if (--batch->remaining == 0) {
                 json hydrated = json::array();
                 for (auto& entry : batch->entries) {
                   if (entry.has_value()) {
                     hydrated.push_back(std::move(*entry));
                   }
                 }
                 op->finish(
                     makeOkJson(json{{"rows", std::move(hydrated)}, {"next", batch->next}}));
               }
             });
  }
}

void fetchFilteredJobsPage(QNetworkAccessManager& nam, const QUrl& baseUrl,
                           const QString& authToken,
                           const std::shared_ptr<RemoteHostTransport::OperationState>& op,
                           const std::string& wantedStatus, const json& baseArgs, int limit,
                           const std::string& cursor, int timeoutMs,
                           std::shared_ptr<json> accumulated, int pagesFetched,
                           const std::string& pageCursor) {
  json args = baseArgs;
  args["limit"] = 500;
  if (!pageCursor.empty()) {
    args["start_key"] = pageCursor;
  }
  QPointer<QNetworkAccessManager> weakNam(&nam);
  sendTrpc(nam, baseUrl, authToken, op, QStringLiteral("jobs.list"), args, false, timeoutMs,
           [weakNam, baseUrl = baseUrl, authToken = authToken, op, wantedStatus = wantedStatus,
            baseArgs = baseArgs, limit, cursor = cursor, timeoutMs,
            accumulated = std::move(accumulated), pagesFetched](TrpcCallOutcome out) {
             if (!weakNam) {
               op->finish(makeError(ErrorCode::Cancelled, "Remote host transport closed"));
               return;
             }
             if (!out.ok) {
               op->finish(RawCallResponse{false, {}, std::move(out.error)});
               return;
             }
             if (out.data.is_object() && out.data.contains("jobs") && out.data["jobs"].is_array()) {
               for (const auto& job : out.data["jobs"]) {
                 if (job.is_object() && optString(job, "status") == wantedStatus) {
                   accumulated->push_back(job);
                 }
               }
             }
             const std::string nextKey = optString(out.data, "next_start_key");
             if (!nextKey.empty() && pagesFetched + 1 < kMaxJobFilterPages) {
               fetchFilteredJobsPage(*weakNam, baseUrl, authToken, op, wantedStatus, baseArgs, limit,
                                     cursor, timeoutMs, accumulated, pagesFetched + 1, nextKey);
               return;
             }
             PaginatedSlice slice = paginateJsonArray(*accumulated, "id", limit, cursor);
             op->finish(makeOkJson(json{{"rows", std::move(slice.rows)}, {"next", slice.next}}));
           });
}

}  // namespace

// ── Public utilities ────────────────────────────────────────────────────────

QUrl normalizeServerBaseUrl(const QString& rawUrl) {
  const QString trimmed = rawUrl.trimmed();
  if (trimmed.isEmpty()) {
    return {};
  }
  QUrl url(trimmed);
  const QString scheme = url.scheme().toLower();
  if (!url.isValid() || (scheme != QLatin1String("http") && scheme != QLatin1String("https")) ||
      url.host().isEmpty() || !url.userInfo().isEmpty()) {
    return {};
  }
  url.setScheme(scheme);
  QString path = url.path();
  while (path.endsWith(QLatin1Char('/'))) {
    path.chop(1);
  }
  url.setPath(path);
  url.setQuery(QString{});
  url.setFragment({});
  return url;
}

QString mapResourceTypeToCollection(QStringView resourceType) {
  const QString lower = resourceType.toString().trimmed().toLower();
  if (lower == QLatin1String("asset") || lower == QLatin1String("assets")) {
    return QStringLiteral("assets");
  }
  if (lower == QLatin1String("storyboard") || lower == QLatin1String("storyboards")) {
    return QStringLiteral("storyboards");
  }
  if (lower == QLatin1String("script") || lower == QLatin1String("scripts")) {
    return QStringLiteral("scripts");
  }
  if (lower == QLatin1String("timelinesequence") || lower == QLatin1String("timeline") ||
      lower == QLatin1String("timeline_sequence") ||
      lower == QLatin1String("timelinesequences")) {
    return QStringLiteral("timelineSequences");
  }
  if (lower == QLatin1String("imagedocument") || lower == QLatin1String("image_document") ||
      lower == QLatin1String("sketch") || lower == QLatin1String("imagedocuments")) {
    return QStringLiteral("imageDocuments");
  }
  if (lower == QLatin1String("entity") || lower == QLatin1String("entities")) {
    return QStringLiteral("entities");
  }
  if (lower == QLatin1String("workflow") || lower == QLatin1String("workflows")) {
    return QStringLiteral("workflows");
  }
  if (lower == QLatin1String("job") || lower == QLatin1String("jobs")) {
    return QStringLiteral("jobs");
  }
  if (lower == QLatin1String("thread") || lower == QLatin1String("threads")) {
    return QStringLiteral("threads");
  }
  if (lower == QLatin1String("message") || lower == QLatin1String("messages")) {
    return QStringLiteral("messages");
  }
  if (lower == QLatin1String("project") || lower == QLatin1String("projects")) {
    return QStringLiteral("projects");
  }
  if (lower == QLatin1String("setting") || lower == QLatin1String("appsetting") ||
      lower == QLatin1String("settings")) {
    return QStringLiteral("settings");
  }
  return {};
}

std::string errorCodeToString(ErrorCode code) {
  switch (code) {
    case ErrorCode::NotFound:
      return "not_found";
    case ErrorCode::Conflict:
      return "conflict";
    case ErrorCode::NotGranted:
      return "not_granted";
    case ErrorCode::Invalid:
      return "invalid";
    case ErrorCode::Cancelled:
      return "cancelled";
    case ErrorCode::Transport:
      return "transport";
    case ErrorCode::Unknown:
      return "unknown";
  }
  return "unknown";
}

gr::ServiceCallResult toServiceCallResult(const RawCallResponse& raw) {
  gr::ServiceCallResult out;
  if (raw.ok) {
    out.status = gr::ServiceCallResult::Status::Ok;
    out.json = raw.valueJson;
    return out;
  }
  out.status = raw.error.code == ErrorCode::Cancelled
                   ? gr::ServiceCallResult::Status::Cancelled
                   : gr::ServiceCallResult::Status::Error;
  out.errorCode = errorCodeToString(raw.error.code);
  out.errorMessage = raw.error.message;
  return out;
}

// ── RemoteHostTransport ─────────────────────────────────────────────────────

RemoteHostTransport::RemoteHostTransport(std::string baseUrl, std::string authToken)
    : m_baseUrl(normalizeServerBaseUrl(QString::fromStdString(baseUrl))),
      m_authToken(QString::fromStdString(authToken)) {}

RemoteHostTransport::~RemoteHostTransport() {
  try {
    cancelAll();
  } catch (const std::exception& err) {
    qWarning("RemoteHostTransport::~RemoteHostTransport: %s", err.what());
  } catch (...) {
    qWarning("RemoteHostTransport::~RemoteHostTransport: unknown exception");
  }
  m_nam.reset();
}

void RemoteHostTransport::cancelAll() {
  auto active = std::move(m_ops);
  m_ops.clear();
  for (auto it = active.begin(); it != active.end(); ++it) {
    if (it.value()) {
      it.value()->cancel();
    }
  }
}

bool RemoteHostTransport::cancel(CancelToken token) {
  if (token.id == 0) {
    return false;
  }
  const auto it = m_ops.find(token.id);
  if (it == m_ops.end()) {
    return false;
  }
  auto op = std::move(it.value());
  m_ops.erase(it);
  if (op) {
    op->cancel();
  }
  return true;
}

CancelToken RemoteHostTransport::callAsync(std::string_view service, std::string_view requestJson,
                                           std::function<void(RawCallResponse)> callback) {
  if (!m_baseUrl.isValid()) {
    if (callback) {
      callback(makeError(ErrorCode::Invalid, "Invalid remote server URL"));
    }
    return CancelToken{0};
  }
  if (!m_nam) {
    m_nam = std::make_unique<QNetworkAccessManager>();
  }

  const uint64_t token = m_nextToken++;
  auto op = std::make_shared<OperationState>();
  op->onDone = std::move(callback);
  std::weak_ptr<RemoteHostTransport> weakSelf = weak_from_this();
  op->onCleanup = [weakSelf, token]() {
    if (auto self = weakSelf.lock()) {
      self->m_ops.remove(token);
    }
  };
  m_ops.insert(token, op);

  dispatchOperation(*m_nam, op, service, requestJson, kDefaultAsyncTimeoutMs);
  return op->settled ? CancelToken{0} : CancelToken{token};
}

RawCallResponse RemoteHostTransport::callSync(std::string_view service,
                                              std::string_view requestJson,
                                              std::chrono::milliseconds timeout) {
  if (!m_baseUrl.isValid()) {
    return makeError(ErrorCode::Invalid, "Invalid remote server URL");
  }

  const int timeoutMs = static_cast<int>(
      std::clamp<int64_t>(timeout.count(), 1, std::numeric_limits<int>::max()));

  QNetworkAccessManager localNam;
  QEventLoop loop;
  QTimer timer;
  timer.setSingleShot(true);

  RawCallResponse response;
  bool timedOut = false;

  auto op = std::make_shared<OperationState>();
  op->onDone = [&response, &loop](RawCallResponse res) {
    response = std::move(res);
    if (loop.isRunning()) {
      loop.quit();
    }
  };

  QObject::connect(&timer, &QTimer::timeout, &loop, [op, &timedOut, &loop]() {
    timedOut = true;
    op->cancel();
    if (loop.isRunning()) {
      loop.quit();
    }
  });

  timer.start(timeoutMs);
  dispatchOperation(localNam, op, service, requestJson, timeoutMs);
  if (!op->settled) {
    loop.exec();
  }
  timer.stop();
  if (!op->settled) {
    op->cancel();
  }
  if (timedOut) {
    return makeError(ErrorCode::Transport, "Remote host request timed out");
  }
  return response;
}

void RemoteHostTransport::dispatchOperation(QNetworkAccessManager& nam,
                                            const std::shared_ptr<OperationState>& op,
                                            std::string_view service, std::string_view requestJson,
                                            int timeoutMs) const {
  constexpr std::string_view kPrefix = "host.db.";
  if (!service.starts_with(kPrefix)) {
    op->finish(makeError(ErrorCode::NotFound, "Unknown service: " + std::string(service)));
    return;
  }
  const std::string_view tail = service.substr(kPrefix.size());
  const size_t dot = tail.find('.');
  if (dot == std::string_view::npos || dot == 0 || dot + 1 >= tail.size() ||
      tail.find('.', dot + 1) != std::string_view::npos) {
    op->finish(makeError(ErrorCode::NotFound, "Unknown service: " + std::string(service)));
    return;
  }
  const std::string_view collection = tail.substr(0, dot);
  const std::string_view action = tail.substr(dot + 1);

  json req = json::object();
  if (!requestJson.empty()) {
    req = json::parse(requestJson.begin(), requestJson.end(), nullptr, false);
    if (req.is_discarded() || !req.is_object()) {
      op->finish(makeError(ErrorCode::Invalid, "Request payload must be a JSON object"));
      return;
    }
  }

  const std::string projectId = optString(req, "projectId");
  const std::string defaultProjectId = projectId.empty() ? std::string("default") : projectId;

  auto extractQuery = [&req]() -> json {
    if (const auto it = req.find("query"); it != req.end() && it->is_object()) {
      return *it;
    }
    json q = req;
    q.erase("cursor");
    q.erase("projectId");
    return q;
  };
  auto extractInput = [&req]() -> json {
    if (const auto it = req.find("input"); it != req.end() && it->is_object()) {
      return *it;
    }
    json in = req;
    in.erase("projectId");
    return in;
  };
  auto extractPatch = [&req]() -> json {
    if (const auto it = req.find("patch"); it != req.end() && it->is_object()) {
      return *it;
    }
    json p = req;
    p.erase("id");
    p.erase("projectId");
    return p;
  };
  const std::string cursor = optString(req, "cursor");

  auto requireId = [&](bool allowKey = false) -> std::optional<std::string> {
    std::string id = optString(req, "id");
    if (id.empty() && allowKey) {
      id = optString(req, "key");
    }
    if (id.empty()) {
      op->finish(makeError(ErrorCode::Invalid, "id must be a non-empty string"));
      return std::nullopt;
    }
    return id;
  };

  // Helper for standard `get` where NOT_FOUND resolves to JSON null.
  auto doStandardGet = [&](const QString& proc, const std::string& id,
                           std::function<json(json)> transform = nullptr) {
    sendTrpc(nam, m_baseUrl, m_authToken, op, proc, json{{"id", id}}, false, timeoutMs,
             [op, transform = std::move(transform)](TrpcCallOutcome out) {
               if (!out.ok) {
                 if (out.error.code == ErrorCode::NotFound) {
                   op->finish(makeOkJson(nullptr));
                   return;
                 }
                 op->finish(RawCallResponse{false, {}, std::move(out.error)});
                 return;
               }
               op->finish(makeOkJson(transform ? transform(std::move(out.data)) : out.data));
             });
  };

  auto doStandardDelete = [&](const QString& proc, const std::string& id) {
    sendTrpc(nam, m_baseUrl, m_authToken, op, proc, json{{"id", id}}, true, timeoutMs,
             [op](TrpcCallOutcome out) {
               if (!out.ok) {
                 op->finish(RawCallResponse{false, {}, std::move(out.error)});
                 return;
               }
               op->finish(makeOkJson(nullptr));
             });
  };

  auto doStandardMutate = [&](const QString& proc, const json& payload,
                              std::function<json(json)> transform = nullptr) {
    sendTrpc(nam, m_baseUrl, m_authToken, op, proc, payload, true, timeoutMs,
             [op, transform = std::move(transform)](TrpcCallOutcome out) {
               if (!out.ok) {
                 op->finish(RawCallResponse{false, {}, std::move(out.error)});
                 return;
               }
               op->finish(makeOkJson(transform ? transform(std::move(out.data)) : out.data));
             });
  };

  // ── 1. assets ─────────────────────────────────────────────────────────────
  if (collection == "assets") {
    if (action == "get") {
      auto id = requireId();
      if (!id) return;
      doStandardGet(QStringLiteral("assets.get"), *id, normalizeAssetRow);
      return;
    }
    if (action == "list") {
      const json q = extractQuery();
      json input = json::object();
      copyIfNonNull(input, q, "parent_id");
      copyIfNonNull(input, q, "content_type");
      copyIfNonNull(input, q, "workflow_id");
      copyIfNonNull(input, q, "job_id");
      copyIfNonNull(input, q, "page_size");
      if (!projectId.empty()) input["project_id"] = projectId;
      if (!cursor.empty()) input["cursor"] = cursor;
      sendTrpc(nam, m_baseUrl, m_authToken, op, QStringLiteral("assets.list"), input, false,
               timeoutMs, [op](TrpcCallOutcome out) {
                 if (!out.ok) {
                   op->finish(RawCallResponse{false, {}, std::move(out.error)});
                   return;
                 }
                 json rows = json::array();
                 if (out.data.is_object() && out.data.contains("assets") &&
                     out.data["assets"].is_array()) {
                   for (const auto& item : out.data["assets"]) {
                     rows.push_back(normalizeAssetRow(item));
                   }
                 }
                 json next = out.data.is_object() && out.data.contains("next")
                                 ? out.data["next"]
                                 : json(nullptr);
                 op->finish(makeOkJson(json{{"rows", std::move(rows)}, {"next", std::move(next)}}));
               });
      return;
    }
  }

  // ── 2. storyboards ────────────────────────────────────────────────────────
  if (collection == "storyboards") {
    if (action == "get") {
      auto id = requireId();
      if (!id) return;
      doStandardGet(QStringLiteral("storyboards.get"), *id);
      return;
    }
    if (action == "list") {
      const json q = extractQuery();
      const int limit = optInt(q, "limit", kDefaultPageLimit);
      json input = json::object();
      if (!projectId.empty()) input["projectId"] = projectId;
      copyIfNonNull(input, q, "recastOf");
      sendTrpc(nam, m_baseUrl, m_authToken, op, QStringLiteral("storyboards.list"), input, false,
               timeoutMs,
               [weakNam = QPointer<QNetworkAccessManager>(&nam), baseUrl = m_baseUrl,
                authToken = m_authToken, op, limit, cursor = cursor,
                timeoutMs](TrpcCallOutcome out) {
                 if (!weakNam) {
                   op->finish(makeError(ErrorCode::Cancelled, "Remote host transport closed"));
                   return;
                 }
                 if (!out.ok) {
                   op->finish(RawCallResponse{false, {}, std::move(out.error)});
                   return;
                 }
                 PaginatedSlice slice = paginateJsonArray(out.data, "id", limit, cursor);
                 hydrateSummaries(*weakNam, baseUrl, authToken, op,
                                  QStringLiteral("storyboards.get"), std::move(slice), timeoutMs);
               });
      return;
    }
    if (action == "create") {
      const json in = extractInput();
      const std::string name = optString(in, "name");
      json payload = {{"name", name.empty() ? std::string("Untitled storyboard") : name}};
      copyIfNonNull(payload, in, "id");
      if (!projectId.empty()) payload["projectId"] = projectId;
      copyIfNonNull(payload, in, "document");
      doStandardMutate(QStringLiteral("storyboards.create"), payload);
      return;
    }
    if (action == "update") {
      auto id = requireId();
      if (!id) return;
      const json p = extractPatch();
      json payload = {{"id", *id}};
      copyIfNonNull(payload, p, "name");
      copyIfNonNull(payload, p, "document");
      copyIfPresent(payload, p, "timelineId");
      copyIfNonNull(payload, p, "baseUpdatedAt");
      doStandardMutate(QStringLiteral("storyboards.update"), payload);
      return;
    }
    if (action == "delete") {
      auto id = requireId();
      if (!id) return;
      doStandardDelete(QStringLiteral("storyboards.delete"), *id);
      return;
    }
  }

  // ── 3. scripts ────────────────────────────────────────────────────────────
  if (collection == "scripts") {
    if (action == "get") {
      auto id = requireId();
      if (!id) return;
      doStandardGet(QStringLiteral("scripts.get"), *id);
      return;
    }
    if (action == "list") {
      const json q = extractQuery();
      const int limit = optInt(q, "limit", kDefaultPageLimit);
      json input = json::object();
      if (!projectId.empty()) input["projectId"] = projectId;
      copyIfNonNull(input, q, "timelineId");
      sendTrpc(nam, m_baseUrl, m_authToken, op, QStringLiteral("scripts.list"), input, false,
               timeoutMs,
               [weakNam = QPointer<QNetworkAccessManager>(&nam), baseUrl = m_baseUrl,
                authToken = m_authToken, op, limit, cursor = cursor,
                timeoutMs](TrpcCallOutcome out) {
                 if (!weakNam) {
                   op->finish(makeError(ErrorCode::Cancelled, "Remote host transport closed"));
                   return;
                 }
                 if (!out.ok) {
                   op->finish(RawCallResponse{false, {}, std::move(out.error)});
                   return;
                 }
                 PaginatedSlice slice = paginateJsonArray(out.data, "id", limit, cursor);
                 hydrateSummaries(*weakNam, baseUrl, authToken, op, QStringLiteral("scripts.get"),
                                  std::move(slice), timeoutMs);
               });
      return;
    }
    if (action == "create") {
      const json in = extractInput();
      const std::string name = optString(in, "name");
      json payload = {{"name", name.empty() ? std::string("Untitled script") : name}};
      copyIfNonNull(payload, in, "id");
      if (!projectId.empty()) payload["projectId"] = projectId;
      copyIfNonNull(payload, in, "document");
      doStandardMutate(QStringLiteral("scripts.create"), payload);
      return;
    }
    if (action == "update") {
      auto id = requireId();
      if (!id) return;
      const json p = extractPatch();
      json payload = {{"id", *id}};
      copyIfNonNull(payload, p, "name");
      copyIfNonNull(payload, p, "document");
      copyIfPresent(payload, p, "timelineId");
      copyIfPresent(payload, p, "storyboardId");
      copyIfNonNull(payload, p, "baseUpdatedAt");
      doStandardMutate(QStringLiteral("scripts.update"), payload);
      return;
    }
    if (action == "delete") {
      auto id = requireId();
      if (!id) return;
      doStandardDelete(QStringLiteral("scripts.delete"), *id);
      return;
    }
  }

  // ── 4. timelineSequences (tRPC router: timeline) ──────────────────────────
  if (collection == "timelineSequences") {
    if (action == "get") {
      auto id = requireId();
      if (!id) return;
      doStandardGet(QStringLiteral("timeline.get"), *id);
      return;
    }
    if (action == "list") {
      const json q = extractQuery();
      const int limit = optInt(q, "limit", kDefaultPageLimit);
      json input = json::object();
      if (!projectId.empty()) input["projectId"] = projectId;
      sendTrpc(nam, m_baseUrl, m_authToken, op, QStringLiteral("timeline.list"), input, false,
               timeoutMs,
               [weakNam = QPointer<QNetworkAccessManager>(&nam), baseUrl = m_baseUrl,
                authToken = m_authToken, op, limit, cursor = cursor,
                timeoutMs](TrpcCallOutcome out) {
                 if (!weakNam) {
                   op->finish(makeError(ErrorCode::Cancelled, "Remote host transport closed"));
                   return;
                 }
                 if (!out.ok) {
                   op->finish(RawCallResponse{false, {}, std::move(out.error)});
                   return;
                 }
                 PaginatedSlice slice = paginateJsonArray(out.data, "id", limit, cursor);
                 hydrateSummaries(*weakNam, baseUrl, authToken, op, QStringLiteral("timeline.get"),
                                  std::move(slice), timeoutMs);
               });
      return;
    }
    if (action == "create") {
      const json in = extractInput();
      const std::string name = optString(in, "name");
      json payload = {
          {"name", name.empty() ? std::string("Untitled timeline") : name},
          {"projectId", defaultProjectId},
      };
      copyIfNonNull(payload, in, "id");
      copyIfNonNull(payload, in, "fps");
      copyIfNonNull(payload, in, "width");
      copyIfNonNull(payload, in, "height");
      copyIfNonNull(payload, in, "templateId");
      copyIfNonNull(payload, in, "document");
      doStandardMutate(QStringLiteral("timeline.create"), payload);
      return;
    }
    if (action == "update") {
      auto id = requireId();
      if (!id) return;
      const json p = extractPatch();
      json payload = {{"id", *id}};
      copyIfNonNull(payload, p, "name");
      copyIfNonNull(payload, p, "fps");
      copyIfNonNull(payload, p, "width");
      copyIfNonNull(payload, p, "height");
      copyIfNonNull(payload, p, "durationMs");
      copyIfNonNull(payload, p, "document");
      copyIfNonNull(payload, p, "baseUpdatedAt");
      doStandardMutate(QStringLiteral("timeline.update"), payload);
      return;
    }
    if (action == "delete") {
      auto id = requireId();
      if (!id) return;
      doStandardDelete(QStringLiteral("timeline.delete"), *id);
      return;
    }
  }

  // ── 5. imageDocuments (tRPC router: sketch) ───────────────────────────────
  if (collection == "imageDocuments") {
    if (action == "get") {
      auto id = requireId();
      if (!id) return;
      doStandardGet(QStringLiteral("sketch.get"), *id);
      return;
    }
    if (action == "list") {
      const json q = extractQuery();
      const int limit = optInt(q, "limit", kDefaultPageLimit);
      json input = json::object();
      if (!projectId.empty()) input["projectId"] = projectId;
      sendTrpc(nam, m_baseUrl, m_authToken, op, QStringLiteral("sketch.list"), input, false,
               timeoutMs,
               [weakNam = QPointer<QNetworkAccessManager>(&nam), baseUrl = m_baseUrl,
                authToken = m_authToken, op, limit, cursor = cursor,
                timeoutMs](TrpcCallOutcome out) {
                 if (!weakNam) {
                   op->finish(makeError(ErrorCode::Cancelled, "Remote host transport closed"));
                   return;
                 }
                 if (!out.ok) {
                   op->finish(RawCallResponse{false, {}, std::move(out.error)});
                   return;
                 }
                 PaginatedSlice slice = paginateJsonArray(out.data, "id", limit, cursor);
                 hydrateSummaries(*weakNam, baseUrl, authToken, op, QStringLiteral("sketch.get"),
                                  std::move(slice), timeoutMs);
               });
      return;
    }
    if (action == "create") {
      const json in = extractInput();
      const std::string name = optString(in, "name");
      json payload = {
          {"name", name.empty() ? std::string("Untitled sketch") : name},
          {"projectId", defaultProjectId},
      };
      copyIfNonNull(payload, in, "id");
      copyIfNonNull(payload, in, "width");
      copyIfNonNull(payload, in, "height");
      copyIfNonNull(payload, in, "backgroundColor");
      copyIfNonNull(payload, in, "document");
      doStandardMutate(QStringLiteral("sketch.create"), payload);
      return;
    }
    if (action == "update") {
      auto id = requireId();
      if (!id) return;
      const json p = extractPatch();
      json payload = {{"id", *id}};
      copyIfNonNull(payload, p, "name");
      copyIfNonNull(payload, p, "width");
      copyIfNonNull(payload, p, "height");
      copyIfNonNull(payload, p, "backgroundColor");
      copyIfNonNull(payload, p, "document");
      copyIfPresent(payload, p, "thumbnailAssetId");
      copyIfNonNull(payload, p, "baseUpdatedAt");
      doStandardMutate(QStringLiteral("sketch.update"), payload);
      return;
    }
    if (action == "delete") {
      auto id = requireId();
      if (!id) return;
      doStandardDelete(QStringLiteral("sketch.delete"), *id);
      return;
    }
  }

  // ── 6. entities (stored as nodetool_entity marker on image assets) ────────
  if (collection == "entities") {
    if (action == "get") {
      auto id = requireId();
      if (!id) return;
      sendTrpc(nam, m_baseUrl, m_authToken, op, QStringLiteral("assets.get"), json{{"id", *id}},
               false, timeoutMs,
               [op, defaultProjectId = defaultProjectId](TrpcCallOutcome out) {
                 if (!out.ok) {
                   if (out.error.code == ErrorCode::NotFound) {
                     op->finish(makeOkJson(nullptr));
                     return;
                   }
                   op->finish(RawCallResponse{false, {}, std::move(out.error)});
                   return;
                 }
                 auto entity = entityRowFromAsset(out.data, defaultProjectId);
                 op->finish(makeOkJson(entity ? *entity : json(nullptr)));
               });
      return;
    }
    if (action == "list") {
      const json q = extractQuery();
      const int limit = optInt(q, "limit", kDefaultPageLimit);
      const std::string kindFilter = optString(q, "kind");
      std::string nameFilter = optString(q, "nameContains");
      if (nameFilter.empty()) {
        nameFilter = optString(q, "name");
      }
      const std::string wantedName = normEntityName(nameFilter);
      std::vector<std::string> wantedTags;
      if (const std::string singleTag = optString(q, "tag"); !singleTag.empty()) {
        wantedTags.push_back(singleTag);
      }
      if (const auto tagsIt = q.find("tags"); tagsIt != q.end() && tagsIt->is_array()) {
        for (const auto& t : *tagsIt) {
          if (t.is_string()) wantedTags.push_back(t.get<std::string>());
        }
      }

      json listInput = {{"content_type", "image"}, {"page_size", kEntityAssetPageSize}};
      if (!projectId.empty()) listInput["project_id"] = projectId;
      sendTrpc(nam, m_baseUrl, m_authToken, op, QStringLiteral("assets.list"), listInput, false,
               timeoutMs,
               [op, defaultProjectId = defaultProjectId, kindFilter = kindFilter,
                wantedName = wantedName, wantedTags = std::move(wantedTags), limit,
                cursor = cursor](TrpcCallOutcome out) {
                 if (!out.ok) {
                   op->finish(RawCallResponse{false, {}, std::move(out.error)});
                   return;
                 }
                 json rows = json::array();
                 if (out.data.is_object() && out.data.contains("assets") &&
                     out.data["assets"].is_array()) {
                   for (const auto& asset : out.data["assets"]) {
                     auto row = entityRowFromAsset(asset, defaultProjectId);
                     if (!row) continue;
                     if (!kindFilter.empty() && optString(*row, "kind") != kindFilter) continue;
                     if (!wantedName.empty() &&
                         normEntityName(optString(*row, "name")).find(wantedName) ==
                             std::string::npos) {
                       continue;
                     }
                     if (!wantedTags.empty()) {
                       std::set<std::string> ownTags;
                       if (const auto tit = row->find("tags");
                           tit != row->end() && tit->is_array()) {
                         for (const auto& t : *tit) {
                           if (t.is_string()) ownTags.insert(t.get<std::string>());
                         }
                       }
                       bool allPresent = true;
                       for (const auto& needed : wantedTags) {
                         if (ownTags.find(needed) == ownTags.end()) {
                           allPresent = false;
                           break;
                         }
                       }
                       if (!allPresent) continue;
                     }
                     rows.push_back(std::move(*row));
                   }
                 }
                 PaginatedSlice slice = paginateJsonArray(rows, "id", limit, cursor);
                 op->finish(makeOkJson(json{{"rows", std::move(slice.rows)}, {"next", slice.next}}));
               });
      return;
    }
    if (action == "create") {
      const json in = extractInput();
      const std::string imageAssetId = optString(in, "imageAssetId");
      if (imageAssetId.empty()) {
        op->finish(makeError(ErrorCode::Invalid, "imageAssetId is required"));
        return;
      }
      sendTrpc(nam, m_baseUrl, m_authToken, op, QStringLiteral("assets.get"),
               json{{"id", imageAssetId}}, false, timeoutMs,
               [weakNam = QPointer<QNetworkAccessManager>(&nam), baseUrl = m_baseUrl,
                authToken = m_authToken, op, in = in, defaultProjectId = defaultProjectId,
                timeoutMs](TrpcCallOutcome assetOut) {
                 if (!weakNam) {
                   op->finish(makeError(ErrorCode::Cancelled, "Remote host transport closed"));
                   return;
                 }
                 if (!assetOut.ok) {
                   op->finish(RawCallResponse{false, {}, std::move(assetOut.error)});
                   return;
                 }
                 const std::string ct = optString(assetOut.data, "content_type");
                 if (!ct.starts_with("image/")) {
                   op->finish(makeError(ErrorCode::Invalid, "Entities must reference image assets"));
                   return;
                 }
                 json metadata =
                     assetOut.data.contains("metadata") && assetOut.data["metadata"].is_object()
                         ? assetOut.data["metadata"]
                         : json::object();
                 json marker =
                     metadata.contains(kEntityMetadataKey) && metadata[kEntityMetadataKey].is_object()
                         ? metadata[kEntityMetadataKey]
                         : json::object();
                 copyIfNonNull(marker, in, "kind");
                 copyIfNonNull(marker, in, "name");
                 copyIfNonNull(marker, in, "descriptor");
                 copyIfNonNull(marker, in, "description");
                 copyIfNonNull(marker, in, "tags");
                 if (const auto vit = in.find("voiceId"); vit != in.end()) {
                   if (vit->is_null()) {
                     marker.erase("voice_id");
                   } else {
                     marker["voice_id"] = *vit;
                   }
                 }
                 metadata[kEntityMetadataKey] = std::move(marker);
                 sendTrpc(*weakNam, baseUrl, authToken, op, QStringLiteral("assets.update"),
                          json{{"id", optString(assetOut.data, "id")}, {"metadata", metadata}},
                          true, timeoutMs,
                          [op, defaultProjectId = defaultProjectId](TrpcCallOutcome updOut) {
                            if (!updOut.ok) {
                              op->finish(RawCallResponse{false, {}, std::move(updOut.error)});
                              return;
                            }
                            auto entity = entityRowFromAsset(updOut.data, defaultProjectId);
                            if (!entity) {
                              op->finish(makeError(ErrorCode::Invalid,
                                                   "Entity marker on asset was not readable"));
                              return;
                            }
                            op->finish(makeOkJson(*entity));
                          });
               });
      return;
    }
    if (action == "update") {
      auto id = requireId();
      if (!id) return;
      const json p = extractPatch();
      sendTrpc(nam, m_baseUrl, m_authToken, op, QStringLiteral("assets.get"), json{{"id", *id}},
               false, timeoutMs,
               [weakNam = QPointer<QNetworkAccessManager>(&nam), baseUrl = m_baseUrl,
                authToken = m_authToken, op, p = p, defaultProjectId = defaultProjectId, id = *id,
                timeoutMs](TrpcCallOutcome assetOut) {
                 if (!weakNam) {
                   op->finish(makeError(ErrorCode::Cancelled, "Remote host transport closed"));
                   return;
                 }
                 if (!assetOut.ok) {
                   op->finish(RawCallResponse{false, {}, std::move(assetOut.error)});
                   return;
                 }
                 if (!entityRowFromAsset(assetOut.data, defaultProjectId)) {
                   op->finish(makeError(ErrorCode::NotFound, "Entity not found: " + id));
                   return;
                 }
                 json metadata =
                     assetOut.data.contains("metadata") && assetOut.data["metadata"].is_object()
                         ? assetOut.data["metadata"]
                         : json::object();
                 json marker = metadata[kEntityMetadataKey];
                 copyIfNonNull(marker, p, "kind");
                 copyIfNonNull(marker, p, "name");
                 copyIfNonNull(marker, p, "descriptor");
                 copyIfNonNull(marker, p, "description");
                 copyIfNonNull(marker, p, "tags");
                 if (const auto vit = p.find("voiceId"); vit != p.end()) {
                   if (vit->is_null()) {
                     marker.erase("voice_id");
                   } else {
                     marker["voice_id"] = *vit;
                   }
                 }
                 if (const std::string imgId = optString(p, "imageAssetId"); !imgId.empty()) {
                   if (imgId != optString(assetOut.data, "id")) {
                     marker["reference_asset_id"] = imgId;
                   } else {
                     marker.erase("reference_asset_id");
                   }
                 }
                 metadata[kEntityMetadataKey] = std::move(marker);
                 sendTrpc(*weakNam, baseUrl, authToken, op, QStringLiteral("assets.update"),
                          json{{"id", optString(assetOut.data, "id")}, {"metadata", metadata}},
                          true, timeoutMs,
                          [op, defaultProjectId = defaultProjectId](TrpcCallOutcome updOut) {
                            if (!updOut.ok) {
                              op->finish(RawCallResponse{false, {}, std::move(updOut.error)});
                              return;
                            }
                            auto entity = entityRowFromAsset(updOut.data, defaultProjectId);
                            if (!entity) {
                              op->finish(makeError(ErrorCode::Invalid,
                                                   "Entity marker on asset was not readable"));
                              return;
                            }
                            op->finish(makeOkJson(*entity));
                          });
               });
      return;
    }
    if (action == "delete") {
      auto id = requireId();
      if (!id) return;
      sendTrpc(nam, m_baseUrl, m_authToken, op, QStringLiteral("assets.get"), json{{"id", *id}},
               false, timeoutMs,
               [weakNam = QPointer<QNetworkAccessManager>(&nam), baseUrl = m_baseUrl,
                authToken = m_authToken, op, defaultProjectId = defaultProjectId, id = *id,
                timeoutMs](TrpcCallOutcome assetOut) {
                 if (!weakNam) {
                   op->finish(makeError(ErrorCode::Cancelled, "Remote host transport closed"));
                   return;
                 }
                 if (!assetOut.ok) {
                   op->finish(RawCallResponse{false, {}, std::move(assetOut.error)});
                   return;
                 }
                 if (!entityRowFromAsset(assetOut.data, defaultProjectId)) {
                   op->finish(makeError(ErrorCode::NotFound, "Entity not found: " + id));
                   return;
                 }
                 json metadata =
                     assetOut.data.contains("metadata") && assetOut.data["metadata"].is_object()
                         ? assetOut.data["metadata"]
                         : json::object();
                 metadata.erase(kEntityMetadataKey);
                 sendTrpc(*weakNam, baseUrl, authToken, op, QStringLiteral("assets.update"),
                          json{{"id", optString(assetOut.data, "id")}, {"metadata", metadata}},
                          true, timeoutMs, [op](TrpcCallOutcome updOut) {
                            if (!updOut.ok) {
                              op->finish(RawCallResponse{false, {}, std::move(updOut.error)});
                              return;
                            }
                            op->finish(makeOkJson(nullptr));
                          });
               });
      return;
    }
  }

  // ── 7. workflows ──────────────────────────────────────────────────────────
  if (collection == "workflows") {
    if (action == "get") {
      auto id = requireId();
      if (!id) return;
      doStandardGet(QStringLiteral("workflows.get"), *id);
      return;
    }
    if (action == "list") {
      const json q = extractQuery();
      json input = {{"limit", optInt(q, "limit", kDefaultPageLimit)}};
      copyIfNonNull(input, q, "run_mode");
      copyIfNonNull(input, q, "tag");
      if (!projectId.empty()) input["project_id"] = projectId;
      if (!cursor.empty()) input["cursor"] = cursor;
      sendTrpc(nam, m_baseUrl, m_authToken, op, QStringLiteral("workflows.list"), input, false,
               timeoutMs, [op](TrpcCallOutcome out) {
                 if (!out.ok) {
                   op->finish(RawCallResponse{false, {}, std::move(out.error)});
                   return;
                 }
                 json rows = out.data.is_object() && out.data.contains("workflows") &&
                                     out.data["workflows"].is_array()
                                 ? out.data["workflows"]
                                 : json::array();
                 json next = out.data.is_object() && out.data.contains("next")
                                 ? out.data["next"]
                                 : json(nullptr);
                 op->finish(makeOkJson(json{{"rows", std::move(rows)}, {"next", std::move(next)}}));
               });
      return;
    }
    if (action == "create") {
      const json in = extractInput();
      json payload = {
          {"name", optString(in, "name")},
          {"graph",
           in.contains("graph") && in["graph"].is_object()
               ? in["graph"]
               : json{{"nodes", json::array()}, {"edges", json::array()}}},
      };
      if (!projectId.empty()) payload["project_id"] = projectId;
      copyIfPresent(payload, in, "description");
      copyIfPresent(payload, in, "tool_name");
      copyIfPresent(payload, in, "package_name");
      copyIfPresent(payload, in, "path");
      copyIfPresent(payload, in, "tags");
      copyIfPresent(payload, in, "thumbnail");
      copyIfPresent(payload, in, "thumbnail_url");
      copyIfPresent(payload, in, "access");
      copyIfPresent(payload, in, "settings");
      copyIfPresent(payload, in, "run_mode");
      copyIfPresent(payload, in, "workspace_id");
      copyIfPresent(payload, in, "html_app");
      copyIfPresent(payload, in, "app_doc");
      doStandardMutate(QStringLiteral("workflows.create"), payload);
      return;
    }
    if (action == "update") {
      auto id = requireId();
      if (!id) return;
      const json p = extractPatch();
      // Mirror packages/sdk/src/host.ts: workflows.update takes the full
      // workflow body, so hydrate existing fields first and apply the patch.
      sendTrpc(nam, m_baseUrl, m_authToken, op, QStringLiteral("workflows.get"), json{{"id", *id}},
               false, timeoutMs,
               [weakNam = QPointer<QNetworkAccessManager>(&nam), baseUrl = m_baseUrl,
                authToken = m_authToken, op, id = *id, p = p,
                timeoutMs](TrpcCallOutcome existingOut) {
                 if (!weakNam) {
                   op->finish(makeError(ErrorCode::Cancelled, "Remote host transport closed"));
                   return;
                 }
                 if (!existingOut.ok) {
                   op->finish(RawCallResponse{false, {}, std::move(existingOut.error)});
                   return;
                 }
                 const json& ex = existingOut.data;
                 json payload = {
                     {"id", id},
                     {"name", p.contains("name") && p["name"].is_string() ? p["name"] : ex["name"]},
                     {"graph",
                      p.contains("graph") && p["graph"].is_object()
                          ? p["graph"]
                          : (ex.contains("graph") && ex["graph"].is_object()
                                 ? ex["graph"]
                                 : json{{"nodes", json::array()}, {"edges", json::array()}})},
                 };
                 auto mergeField = [&](const char* key) {
                   if (p.contains(key)) {
                     payload[key] = p[key];
                   } else if (ex.contains(key)) {
                     payload[key] = ex[key];
                   }
                 };
                 for (const char* field : {"tool_name", "package_name", "path", "tags",
                                           "description", "thumbnail", "thumbnail_url", "access",
                                           "settings", "run_mode", "workspace_id", "html_app",
                                           "app_doc"}) {
                   mergeField(field);
                 }
                 if (const std::string baseUpd = optString(p, "baseUpdatedAt"); !baseUpd.empty()) {
                   payload["expected_updated_at"] = baseUpd;
                 } else if (const std::string exUpd = optString(ex, "updated_at"); !exUpd.empty()) {
                   payload["expected_updated_at"] = exUpd;
                 }
                 sendTrpc(*weakNam, baseUrl, authToken, op, QStringLiteral("workflows.update"),
                          payload, true, timeoutMs, [op](TrpcCallOutcome updOut) {
                            if (!updOut.ok) {
                              op->finish(RawCallResponse{false, {}, std::move(updOut.error)});
                              return;
                            }
                            op->finish(makeOkJson(updOut.data));
                          });
               });
      return;
    }
    if (action == "delete") {
      auto id = requireId();
      if (!id) return;
      doStandardDelete(QStringLiteral("workflows.delete"), *id);
      return;
    }
  }

  // ── 8. jobs ───────────────────────────────────────────────────────────────
  if (collection == "jobs") {
    if (action == "get") {
      auto id = requireId();
      if (!id) return;
      doStandardGet(QStringLiteral("jobs.get"), *id);
      return;
    }
    if (action == "list") {
      const json q = extractQuery();
      const int limit = optInt(q, "limit", kDefaultPageLimit);
      json baseArgs = {{"include_outputs", optBool(q, "include_outputs", false)}};
      copyIfNonNull(baseArgs, q, "workflow_id");
      if (!projectId.empty()) baseArgs["project_id"] = projectId;

      const std::string wantedStatus = optString(q, "status");
      if (!wantedStatus.empty()) {
        // Shared ownership across recursive pagination callbacks.
        auto acc = std::make_shared<json>(json::array());
        fetchFilteredJobsPage(nam, m_baseUrl, m_authToken, op, wantedStatus, baseArgs, limit,
                              cursor, timeoutMs, std::move(acc), 0, {});
        return;
      }

      baseArgs["limit"] = limit;
      if (!cursor.empty()) baseArgs["start_key"] = cursor;
      sendTrpc(nam, m_baseUrl, m_authToken, op, QStringLiteral("jobs.list"), baseArgs, false,
               timeoutMs, [op](TrpcCallOutcome out) {
                 if (!out.ok) {
                   op->finish(RawCallResponse{false, {}, std::move(out.error)});
                   return;
                 }
                 json rows = out.data.is_object() && out.data.contains("jobs") &&
                                     out.data["jobs"].is_array()
                                 ? out.data["jobs"]
                                 : json::array();
                 json next = out.data.is_object() && out.data.contains("next_start_key")
                                 ? out.data["next_start_key"]
                                 : json(nullptr);
                 op->finish(makeOkJson(json{{"rows", std::move(rows)}, {"next", std::move(next)}}));
               });
      return;
    }
  }

  // ── 9. threads ────────────────────────────────────────────────────────────
  if (collection == "threads") {
    if (action == "get") {
      auto id = requireId();
      if (!id) return;
      doStandardGet(QStringLiteral("threads.get"), *id);
      return;
    }
    if (action == "list") {
      const json q = extractQuery();
      json input = {{"limit", optInt(q, "limit", kDefaultPageLimit)}};
      copyIfNonNull(input, q, "reverse");
      copyIfNonNull(input, q, "workflow_id");
      if (!projectId.empty()) input["project_id"] = projectId;
      if (!cursor.empty()) input["cursor"] = cursor;
      sendTrpc(nam, m_baseUrl, m_authToken, op, QStringLiteral("threads.list"), input, false,
               timeoutMs, [op](TrpcCallOutcome out) {
                 if (!out.ok) {
                   op->finish(RawCallResponse{false, {}, std::move(out.error)});
                   return;
                 }
                 json rows = out.data.is_object() && out.data.contains("threads") &&
                                     out.data["threads"].is_array()
                                 ? out.data["threads"]
                                 : json::array();
                 json next = out.data.is_object() && out.data.contains("next")
                                 ? out.data["next"]
                                 : json(nullptr);
                 op->finish(makeOkJson(json{{"rows", std::move(rows)}, {"next", std::move(next)}}));
               });
      return;
    }
    if (action == "create") {
      const json in = extractInput();
      json payload = json::object();
      copyIfNonNull(payload, in, "title");
      copyIfPresent(payload, in, "workflow_id");
      copyIfNonNull(payload, in, "kind");
      if (!projectId.empty()) payload["project_id"] = projectId;
      doStandardMutate(QStringLiteral("threads.create"), payload);
      return;
    }
    if (action == "update") {
      auto id = requireId();
      if (!id) return;
      const json p = extractPatch();
      if (!p.contains("title") || !p["title"].is_string()) {
        op->finish(makeError(ErrorCode::Invalid, "At least one field must be provided"));
        return;
      }
      doStandardMutate(QStringLiteral("threads.update"), json{{"id", *id}, {"title", p["title"]}});
      return;
    }
    if (action == "delete") {
      auto id = requireId();
      if (!id) return;
      doStandardDelete(QStringLiteral("threads.delete"), *id);
      return;
    }
  }

  // ── 10. messages ──────────────────────────────────────────────────────────
  if (collection == "messages") {
    if (action == "get") {
      auto id = requireId();
      if (!id) return;
      doStandardGet(QStringLiteral("messages.get"), *id);
      return;
    }
    if (action == "list") {
      const json q = extractQuery();
      const std::string threadId = optString(q, "thread_id");
      if (threadId.empty()) {
        op->finish(makeError(ErrorCode::Invalid, "thread_id is required to list messages"));
        return;
      }
      json input = {
          {"thread_id", threadId},
          {"limit", optInt(q, "limit", 100)},
      };
      copyIfNonNull(input, q, "reverse");
      if (!cursor.empty()) input["cursor"] = cursor;
      sendTrpc(nam, m_baseUrl, m_authToken, op, QStringLiteral("messages.list"), input, false,
               timeoutMs, [op](TrpcCallOutcome out) {
                 if (!out.ok) {
                   op->finish(RawCallResponse{false, {}, std::move(out.error)});
                   return;
                 }
                 json rows = out.data.is_object() && out.data.contains("messages") &&
                                     out.data["messages"].is_array()
                                 ? out.data["messages"]
                                 : json::array();
                 json next = out.data.is_object() && out.data.contains("next")
                                 ? out.data["next"]
                                 : json(nullptr);
                 op->finish(makeOkJson(json{{"rows", std::move(rows)}, {"next", std::move(next)}}));
               });
      return;
    }
    if (action == "create") {
      const json in = extractInput();
      json payload = {
          {"thread_id", optString(in, "thread_id")},
          {"role", optString(in, "role")},
          {"content", in.contains("content") ? in["content"] : json("")},
      };
      copyIfPresent(payload, in, "workflow_id");
      copyIfPresent(payload, in, "name");
      copyIfPresent(payload, in, "tool_call_id");
      copyIfPresent(payload, in, "tool_calls");
      doStandardMutate(QStringLiteral("messages.create"), payload);
      return;
    }
  }

  // ── 11. projects ──────────────────────────────────────────────────────────
  if (collection == "projects") {
    if (action == "get") {
      auto id = requireId();
      if (!id) return;
      doStandardGet(QStringLiteral("projects.get"), *id, [](json detail) {
        if (detail.is_object() && detail.contains("project") && detail["project"].is_object()) {
          return normalizeProjectRow(std::move(detail["project"]));
        }
        return normalizeProjectRow(std::move(detail));
      });
      return;
    }
    if (action == "list") {
      const json q = extractQuery();
      const int limit = optInt(q, "limit", kDefaultPageLimit);
      const bool archivedOnly = optBool(q, "archived", false);
      const QString proc =
          archivedOnly ? QStringLiteral("projects.archived") : QStringLiteral("projects.list");
      sendTrpc(nam, m_baseUrl, m_authToken, op, proc, json::object(), false, timeoutMs,
               [op, limit, cursor = cursor](TrpcCallOutcome out) {
                 if (!out.ok) {
                   op->finish(RawCallResponse{false, {}, std::move(out.error)});
                   return;
                 }
                 json normalized = json::array();
                 if (out.data.is_array()) {
                   for (const auto& item : out.data) {
                     normalized.push_back(normalizeProjectRow(item));
                   }
                 }
                 PaginatedSlice slice = paginateJsonArray(normalized, "id", limit, cursor);
                 op->finish(makeOkJson(json{{"rows", std::move(slice.rows)}, {"next", slice.next}}));
               });
      return;
    }
    if (action == "create") {
      const json in = extractInput();
      json payload = {{"name", optString(in, "name")}};
      copyIfNonNull(payload, in, "id");
      copyIfNonNull(payload, in, "kind");
      doStandardMutate(QStringLiteral("projects.create"), payload, normalizeProjectRow);
      return;
    }
    if (action == "update") {
      auto id = requireId();
      if (!id) return;
      const json p = extractPatch();
      json payload = {{"id", *id}};
      copyIfNonNull(payload, p, "name");
      copyIfNonNull(payload, p, "kind");
      doStandardMutate(QStringLiteral("projects.update"), payload, normalizeProjectRow);
      return;
    }
    if (action == "delete") {
      auto id = requireId();
      if (!id) return;
      doStandardDelete(QStringLiteral("projects.delete"), *id);
      return;
    }
  }

  // ── 12. settings ──────────────────────────────────────────────────────────
  if (collection == "settings") {
    if (action == "get") {
      auto key = requireId(true);
      if (!key) return;
      sendTrpc(nam, m_baseUrl, m_authToken, op, QStringLiteral("settings.list"), std::nullopt,
               false, timeoutMs, [op, wantedKey = *key](TrpcCallOutcome out) {
                 if (!out.ok) {
                   op->finish(RawCallResponse{false, {}, std::move(out.error)});
                   return;
                 }
                 const json rows = normalizeSettingsList(out.data);
                 for (const auto& row : rows) {
                   if (optString(row, "key") == wantedKey) {
                     op->finish(makeOkJson(row));
                     return;
                   }
                 }
                 op->finish(makeOkJson(nullptr));
               });
      return;
    }
    if (action == "list") {
      const json q = extractQuery();
      std::optional<std::set<std::string>> wantedKeys;
      if (const auto kit = q.find("keys"); kit != q.end() && kit->is_array()) {
        wantedKeys.emplace();
        for (const auto& item : *kit) {
          if (item.is_string()) {
            wantedKeys->insert(item.get<std::string>());
          }
        }
      }
      sendTrpc(nam, m_baseUrl, m_authToken, op, QStringLiteral("settings.list"), std::nullopt,
               false, timeoutMs,
               [op, wantedKeys = std::move(wantedKeys), cursor = cursor](TrpcCallOutcome out) {
                 if (!out.ok) {
                   op->finish(RawCallResponse{false, {}, std::move(out.error)});
                   return;
                 }
                 const json allRows = normalizeSettingsList(out.data);
                 json filtered = json::array();
                 for (const auto& row : allRows) {
                   if (!wantedKeys || wantedKeys->count(optString(row, "key")) > 0) {
                     filtered.push_back(row);
                   }
                 }
                 const int pageSize = filtered.empty() ? 1 : static_cast<int>(filtered.size());
                 PaginatedSlice slice = paginateJsonArray(filtered, "key", pageSize, cursor);
                 op->finish(makeOkJson(json{{"rows", std::move(slice.rows)}, {"next", slice.next}}));
               });
      return;
    }
  }

  op->finish(makeError(ErrorCode::NotFound, "Unknown service: " + std::string(service)));
}

// ── RemoteResourceObserver ──────────────────────────────────────────────────

RemoteResourceObserver::RemoteResourceObserver(QObject* parent)
    : QObject(parent), m_socket(QString{}, QWebSocketProtocol::VersionLatest, this) {
  m_socket.setMaxAllowedIncomingMessageSize(quint64{8} * 1024 * 1024);
  m_reconnectTimer.setSingleShot(true);

  connect(&m_socket, &QWebSocket::connected, this, &RemoteResourceObserver::onSocketConnected);
  connect(&m_socket, &QWebSocket::disconnected, this,
          &RemoteResourceObserver::onSocketDisconnected);
  connect(&m_socket, &QWebSocket::errorOccurred, this, &RemoteResourceObserver::onSocketError);
  connect(&m_socket, &QWebSocket::textMessageReceived, this,
          &RemoteResourceObserver::onTextMessage);
  connect(&m_socket, &QWebSocket::binaryMessageReceived, this,
          &RemoteResourceObserver::onBinaryMessage);
  connect(&m_reconnectTimer, &QTimer::timeout, this, &RemoteResourceObserver::onReconnectTimeout);
}

RemoteResourceObserver::~RemoteResourceObserver() {
  stop();
  disconnect(&m_socket, nullptr, this, nullptr);
  disconnect(&m_reconnectTimer, nullptr, this, nullptr);
}

void RemoteResourceObserver::start(const QUrl& baseUrl, const QString& authToken) {
  stop();
  if (!baseUrl.isValid()) {
    return;
  }
  m_baseUrl = baseUrl;
  m_authToken = authToken;
  m_active = true;
  m_reconnectDelayMs = 500;
  openSocket();
}

void RemoteResourceObserver::stop() {
  m_active = false;
  m_reconnectTimer.stop();
  setTextModeReady(false);
  if (m_socket.state() != QAbstractSocket::UnconnectedState) {
    m_socket.abort();
  }
  m_baseUrl.clear();
  m_authToken.clear();
}

void RemoteResourceObserver::openSocket() {
  if (!m_active || !m_baseUrl.isValid()) {
    return;
  }
  QUrl wsUrl = buildEndpointUrl(m_baseUrl, QStringLiteral("/ws"));
  wsUrl.setScheme(m_baseUrl.scheme() == QLatin1String("https") ? QStringLiteral("wss")
                                                               : QStringLiteral("ws"));
  QNetworkRequest request(wsUrl);
  request.setRawHeader("X-Nodetool-Client", "native-host");
  attachServerToken(request, m_baseUrl, m_authToken);
  m_socket.open(request);
}

void RemoteResourceObserver::onSocketConnected() {
  m_reconnectDelayMs = 500;
  m_socket.sendTextMessage(QStringLiteral(R"({"command":"set_mode","data":{"mode":"text"}})"));
}

void RemoteResourceObserver::onSocketDisconnected() {
  setTextModeReady(false);
  scheduleReconnect();
}

void RemoteResourceObserver::onSocketError(QAbstractSocket::SocketError) {
  setTextModeReady(false);
  scheduleReconnect();
}

void RemoteResourceObserver::onReconnectTimeout() {
  if (m_active && m_socket.state() == QAbstractSocket::UnconnectedState) {
    openSocket();
  }
}

void RemoteResourceObserver::scheduleReconnect() {
  if (!m_active || m_reconnectTimer.isActive()) {
    return;
  }
  m_reconnectTimer.start(m_reconnectDelayMs);
  m_reconnectDelayMs = std::min(m_reconnectDelayMs * 2, 5000);
}

void RemoteResourceObserver::setTextModeReady(bool ready) {
  if (m_textModeReady == ready) {
    return;
  }
  m_textModeReady = ready;
  emit connectedChanged();
}

void RemoteResourceObserver::onBinaryMessage(const QByteArray& bytes) {
  // The server sends its set_mode acknowledgement using the previous (binary
  // MsgPack) mode before switching outgoing frames to JSON text.
  const QByteArray fixMap =
      QByteArray::fromHex("81a76d657373616765b04d6f64652073657420746f2074657874");
  const QByteArray map16 =
      QByteArray::fromHex("de0001a76d657373616765b04d6f64652073657420746f2074657874");
  if (bytes == fixMap || bytes == map16) {
    setTextModeReady(true);
  }
}

void RemoteResourceObserver::onTextMessage(const QString& message) {
  const QByteArray utf8 = message.toUtf8();
  QJsonParseError err{};
  const QJsonDocument doc = QJsonDocument::fromJson(utf8, &err);
  if (err.error != QJsonParseError::NoError || !doc.isObject()) {
    return;
  }
  const QJsonObject obj = doc.object();
  if (obj.value(QStringLiteral("message")).toString() == QLatin1String("Mode set to text")) {
    setTextModeReady(true);
    return;
  }
  const QString type = obj.value(QStringLiteral("type")).toString();
  if (type == QLatin1String("ping")) {
    m_socket.sendTextMessage(QStringLiteral(R"({"type":"pong"})"));
    return;
  }
  if (type == QLatin1String("resource_change")) {
    const QString resourceType = obj.value(QStringLiteral("resource_type")).toString();
    const QString collection = mapResourceTypeToCollection(resourceType);
    if (!collection.isEmpty()) {
      emit collectionChanged(collection);
    }
    return;
  }
  if (type == QLatin1String("resource_resync")) {
    emit resyncRequested();
  }
}

}  // namespace nodetool::host
