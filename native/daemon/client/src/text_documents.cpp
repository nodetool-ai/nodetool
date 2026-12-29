#include "nodetool/daemon/text_documents.h"

#include "facade_util.h"
#include "nodetool/daemon/generic_ops.h"
#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <optional>
#include <sstream>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace nodetool::daemon {
namespace {

namespace fs = std::filesystem;
using Json = nlohmann::json;

constexpr std::size_t kMaxNameLength = 200;
constexpr std::size_t kPartialHashSpan = std::size_t{1024} * 1024;
constexpr int kKeptAutosaves = 20;
constexpr std::string_view kReplacement = "\xEF\xBF\xBD";
constexpr std::string_view kByteOrderMark = "\xEF\xBB\xBF";

std::string isoOfMs(std::int64_t ms) {
    using namespace std::chrono;
    const sys_time<milliseconds> at{milliseconds(ms)};
    const auto day = floor<days>(at);
    const year_month_day date{day};
    const hh_mm_ss<milliseconds> time{at - day};
    std::array<char, 40> text{};
    (void)std::snprintf(text.data(), text.size(), "%04d-%02u-%02uT%02d:%02d:%02d.%03dZ", static_cast<int>(date.year()),
                        static_cast<unsigned>(date.month()), static_cast<unsigned>(date.day()),
                        static_cast<int>(time.hours().count()), static_cast<int>(time.minutes().count()),
                        static_cast<int>(time.seconds().count()), static_cast<int>(time.subseconds().count()));
    return text.data();
}

std::string nowIso() {
    const auto ms =
        std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch())
            .count();
    return isoOfMs(ms);
}

std::int64_t msOfIso(const std::string& text) {
    using namespace std::chrono;
    int y = 0;
    unsigned mo = 0;
    unsigned d = 0;
    int h = 0;
    int mi = 0;
    int sec = 0;
    int millis = 0;
    // NOLINTNEXTLINE(cert-err34-c,bugprone-unchecked-string-to-number-conversion): field count checked
    if (std::sscanf(text.c_str(), "%4d-%2u-%2uT%2d:%2d:%2d.%3dZ", &y, &mo, &d, &h, &mi, &sec, &millis) != 7) return -1;
    const year_month_day date{year(y), month(mo), day(d)};
    if (!date.ok()) return -1;
    const sys_time<milliseconds> at = sys_time<milliseconds>{sys_days(date)} + hours(h) + minutes(mi) + seconds(sec) + milliseconds(millis);
    return at.time_since_epoch().count();
}

std::string nextIsoAfter(const std::string& previous) {
    const std::int64_t now =
        std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch())
            .count();
    const std::int64_t prev = msOfIso(previous);
    return isoOfMs(prev >= now ? prev + 1 : now);
}

std::string jsonString(const Json& obj, std::string_view key, std::string fallback = {}) {
    if (!obj.is_object()) return fallback;
    const auto it = obj.find(key);
    return (it != obj.end() && it->is_string()) ? it->get<std::string>() : std::move(fallback);
}

std::string answeredProject(std::string_view userId, const std::string& projectId) {
    if (projectId.empty() || projectId == "default") return "personal:" + std::string(userId);
    return projectId;
}

CallOptions genericOpts() {
    CallOptions opts;
    opts.priority = Priority::Interactive;
    opts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
    return opts;
}

std::string decodeUtf8Strict(std::string_view bytes) {
    std::string out;
    out.reserve(bytes.size());
    std::size_t needed = 0;
    std::size_t seen = 0;
    std::size_t start = 0;
    unsigned lower = 0x80;
    unsigned upper = 0xBF;
    for (std::size_t i = 0; i < bytes.size();) {
        const auto byte = static_cast<unsigned char>(bytes[i]);
        if (needed == 0) {
            start = i;
            if (byte <= 0x7F) {
                out.push_back(bytes[i]);
            } else if (byte >= 0xC2 && byte <= 0xDF) {
                needed = 1;
            } else if (byte >= 0xE0 && byte <= 0xEF) {
                if (byte == 0xE0) lower = 0xA0;
                if (byte == 0xED) upper = 0x9F;
                needed = 2;
            } else if (byte >= 0xF0 && byte <= 0xF4) {
                if (byte == 0xF0) lower = 0x90;
                if (byte == 0xF4) upper = 0x8F;
                needed = 3;
            } else {
                out += kReplacement;
            }
            ++i;
            continue;
        }
        if (byte < lower || byte > upper) {
            needed = 0;
            seen = 0;
            lower = 0x80;
            upper = 0xBF;
            out += kReplacement;
            continue;
        }
        lower = 0x80;
        upper = 0xBF;
        ++seen;
        ++i;
        if (seen == needed) {
            out.append(bytes.substr(start, i - start));
            needed = 0;
            seen = 0;
        }
    }
    if (needed != 0) out += kReplacement;
    return out;
}

bool isValidUtf8(std::string_view bytes) { return decodeUtf8Strict(bytes) == bytes; }

std::string decodeUtf8Text(std::string_view bytes) {
    if (bytes.starts_with(kByteOrderMark)) bytes.remove_prefix(kByteOrderMark.size());
    return decodeUtf8Strict(bytes);
}

std::size_t utf16Length(std::string_view value) {
    std::size_t units = 0;
    for (const char c : value) {
        const auto byte = static_cast<unsigned char>(c);
        if ((byte & 0xC0U) == 0x80U) continue;
        units += byte >= 0xF0 ? 2 : 1;
    }
    return units;
}

std::string trimmed(std::string_view value) {
    while (!value.empty() && (value.front() == ' ' || value.front() == '\t' || value.front() == '\n' ||
                              value.front() == '\r' || value.front() == '\f' || value.front() == '\v')) {
        value.remove_prefix(1);
    }
    while (!value.empty() && (value.back() == ' ' || value.back() == '\t' || value.back() == '\n' ||
                              value.back() == '\r' || value.back() == '\f' || value.back() == '\v')) {
        value.remove_suffix(1);
    }
    return std::string(value);
}

bool isMarkdownAsset(const Json& asset) {
    const std::string ct = jsonString(asset, "content_type");
    if (ct == "text/markdown" || ct == "text/x-markdown") return true;
    std::string name = jsonString(asset, "name");
    std::transform(name.begin(), name.end(), name.begin(),
                   [](unsigned char c) { return static_cast<char>(c >= 'A' && c <= 'Z' ? c + 32 : c); });
    return name.ends_with(".md") || name.ends_with(".markdown");
}

Result<void> validateMarkdownAsset(const Json& asset, const std::string& requestedId) {
    if (asset.is_discarded() || asset.is_null() || !asset.is_object() || jsonString(asset, "content_type") == "folder") {
        return Error{Errc::NotFound, "Document " + requestedId + " was not found.", "id"};
    }
    if (!isMarkdownAsset(asset)) {
        return Error{Errc::NotFound,
                     jsonString(asset, "name") + " is not a Markdown document (" + jsonString(asset, "content_type") + ").",
                     "id"};
    }
    return {};
}

std::optional<fs::path> safeRelativePath(const std::string& stored) {
    if (stored.empty() || stored.front() == '/' || stored.find('\\') != std::string::npos ||
        stored.find('\0') != std::string::npos) {
        return std::nullopt;
    }
    fs::path out;
    std::size_t start = 0;
    while (start <= stored.size()) {
        const std::size_t slash = std::min(stored.find('/', start), stored.size());
        const std::string part = stored.substr(start, slash - start);
        if (part.empty() || part == "." || part == "..") return std::nullopt;
        out /= wire::pathFromUtf8(part);
        start = slash + 1;
    }
    return out;
}

std::string partialHash(std::string_view bytes) {
    const std::size_t headEnd = std::min(bytes.size(), kPartialHashSpan);
    const std::size_t tailStart = std::max(headEnd, bytes.size() > kPartialHashSpan ? bytes.size() - kPartialHashSpan : 0);
    std::string hashed(bytes.substr(0, headEnd));
    hashed += bytes.substr(tailStart);
    hashed += ":" + std::to_string(bytes.size());
    return wire::sha256Hex(hashed);
}

Json extractRows(const Bytes& payload) {
    const Json parsed = Json::parse(detail::textOf(payload), nullptr, false);
    if (parsed.is_object() && parsed.contains("rows") && parsed["rows"].is_array()) return parsed["rows"];
    if (parsed.is_array()) return parsed;
    return Json::array();
}

Json shownVersion(const Json& row) {
    return {
        {"version", row.value("version", 0)},
        {"name", row.contains("name") ? row["name"] : Json(nullptr)},
        {"save_type", jsonString(row, "save_type", "manual")},
        {"cause_id", row.contains("cause_id") ? row["cause_id"] : Json(nullptr)},
        {"created_at", jsonString(row, "created_at")},
        {"content_hash", jsonString(row, "content_hash")},
    };
}

void discardStageQuietly(const RawClientAdapter& adapter, std::string handle) {
    if (handle.empty()) return;
    (void)adapter.call("assets.discard", {{"handle", std::move(handle)}}, {}, {Priority::Background, {}})
        .forward([](const Result<Reply>&) {});
}

Op<RowsWriteReply> rowsWriteAdapter(const RawClientAdapter& adapter, RowsWriteRequest req, CallOptions opts) {
    Json body = Json::object();
    Json params = Json::object();
    if (!req.mutationId.empty()) {
        body["mutationId"] = req.mutationId;
        params["mutationId"] = req.mutationId;
    }
    if (!req.ops.is_null() && !req.ops.empty()) body["ops"] = std::move(req.ops);
    if (!req.files.is_null() && !req.files.empty()) body["files"] = std::move(req.files);
    if (!req.events.is_null() && !req.events.empty()) body["events"] = std::move(req.events);

    Completion<RowsWriteReply> out;
    auto op = out.operation();
    documents::detail::link(
        adapter.call("rows.write", std::move(params), detail::bytesOf(body.dump()), std::move(opts)), out,
        [](Result<Reply> reply, const Completion<RowsWriteReply>& done) {
            if (!reply) {
                done.complete(reply.error());
                return;
            }
            RowsWriteReply parsed;
            if (reply.value().result.is_object()) parsed.replayed = reply.value().result.value("replayed", false);
            const std::string text = detail::textOf(reply.value().payload);
            if (!text.empty()) {
                const Json j = Json::parse(text, nullptr, false);
                if (j.is_discarded() || !j.is_object()) {
                    done.complete(Error{Errc::Corrupt, "rows.write payload is not a JSON object", {}});
                    return;
                }
                if (const auto it = j.find("results"); it != j.end() && it->is_array()) parsed.results = *it;
            }
            done.complete(std::move(parsed));
        });
    return op;
}

void resolveProjectFolder(const RawClientAdapter& adapter, const std::string& projectId,
                          std::function<void(Result<fs::path>)> done) {
    const std::string personalId = "personal:" + adapter.userId;
    const auto extractFolder = [](const Json& proj) -> Result<fs::path> {
        if (proj.is_object() && proj.contains("folder") && proj["folder"].is_object()) {
            const Json& folder = proj["folder"];
            const std::string p = jsonString(folder, "path");
            if (!p.empty() && folder.value("is_accessible", false)) {
                return wire::pathFromUtf8(p);
            }
        }
        return Error{Errc::NotFound, "The file cannot be reached in its project folder.", "folder"};
    };
    (void)adapter.call("rows.get", {{"kind", "project"}, {"id", projectId}}, {}, {Priority::Interactive, {}})
        .forward([adapter, projectId, personalId, extractFolder, done = std::move(done)](Result<Reply> r) mutable {
            if (!r) {
                done(r.error());
                return;
            }
            const Json proj = Json::parse(detail::textOf(r.value().payload), nullptr, false);
            if (proj.is_null() && projectId == personalId) {
                (void)adapter.call("rows.list", {{"kind", "project"}}, {}, {Priority::Interactive, {}})
                    .forward([extractFolder, done = std::move(done)](Result<Reply> lr) mutable {
                        if (!lr) {
                            done(lr.error());
                            return;
                        }
                        for (const auto& item : extractRows(lr.value().payload)) {
                            if (item.is_object() && jsonString(item, "kind") == "personal") {
                                done(extractFolder(item));
                                return;
                            }
                        }
                        done(Error{Errc::NotFound, "The file cannot be reached in its project folder.", "folder"});
                    });
                return;
            }
            done(extractFolder(proj));
        });
}

// Always runs on `adapter.workLane()` (W3-10), never on the client IO thread.
Result<std::optional<std::string>> readAssetMarkdown(const Json& asset, const fs::path& absPath,
                                                     std::optional<std::string>* outRawBytes = nullptr) {
    if (asset.contains("metadata") && asset["metadata"].is_object() &&
        asset["metadata"].value("workspace_offline", false)) {
        return Error{Errc::NotFound, "The file of " + jsonString(asset, "name") + " cannot be reached in its project folder.",
                     "workspace_offline"};
    }
    std::error_code ec;
    if (fs::is_symlink(absPath, ec)) {
        return Error{Errc::NotFound, "The file of " + jsonString(asset, "name") + " cannot be reached in its project folder.",
                     "workspace_path"};
    }
    std::ifstream in(absPath, std::ios::binary);
    if (!in) return std::optional<std::string>();
    std::ostringstream ss;
    ss << in.rdbuf();
    std::string raw = ss.str();
    if (outRawBytes != nullptr) *outRawBytes = raw;
    return std::optional<std::string>(decodeUtf8Text(raw));
}

void appendAutosavePruneOps(Json& ops, const Json& existingVersions, int keepAfterInsert) {
    std::vector<std::string> autosaveIds;
    // existingVersions is ordered version DESC; iterate backwards (oldest first).
    for (auto it = existingVersions.rbegin(); it != existingVersions.rend(); ++it) {
        if (it->is_object() && jsonString(*it, "save_type") == "autosave") {
            const std::string vid = jsonString(*it, "id");
            if (!vid.empty()) autosaveIds.push_back(vid);
        }
    }
    const std::size_t allowedExisting = static_cast<std::size_t>(std::max(0, keepAfterInsert - 1));
    for (std::size_t i = 0; i + allowedExisting < autosaveIds.size(); ++i) {
        ops.push_back({{"delete", "text_document_version"},
                       {"id", autosaveIds[i]},
                       {"expect", {{"id", autosaveIds[i]}}}});
    }
}

} // namespace

Op<Reply> writeTextDocument(Client& client, TextWrite write) {
    const RawClientAdapter adapter = makeRawAdapter(client);
    if (!adapter.supports(wire::capability::kStoreGeneric)) {
        return detail::failedOp<Reply>(Error{Errc::Unsupported, "writeTextDocument requires store.generic.v1",
                                             std::string(wire::capability::kStoreGeneric)});
    }
    if (!isValidUtf8(write.markdown)) {
        return detail::failedOp<Reply>(Error{Errc::Invalid, "the Markdown is not valid UTF-8", "markdown"});
    }
    if (write.cause) {
        const std::string& st = write.cause->saveType;
        if (st != "agent_turn" && st != "workflow_run" && st != "manual" && st != "autosave" && st != "restore") {
            return detail::failedOp<Reply>(
                Error{Errc::Invalid, "cause.saveType must be agent_turn, workflow_run, manual, autosave or restore", "cause"});
        }
    }
    const auto work = adapter.workLane ? adapter.workLane() : nullptr;
    if (!work) {
        return detail::failedOp<Reply>(Error{Errc::Internal, "writeTextDocument requires a work lane", "work"});
    }

    Completion<Reply> done;
    auto op = done.operation();
    documents::detail::link(
        getRowGeneric(adapter, "asset", write.id,
                      Json::array({"id", "user_id", "project_id", "name", "content_type", "workspace_path",
                                   "metadata", "content_hash", "updated_at"}),
                      genericOpts()),
        done, [adapter, work, write](Result<Reply> got, const Completion<Reply>& out) {
            if (!got) {
                out.complete(got.error());
                return;
            }
            const Json asset = Json::parse(detail::textOf(got.value().payload), nullptr, false);
            if (auto ok = validateMarkdownAsset(asset, write.id); !ok) {
                out.complete(ok.error());
                return;
            }
            const std::string fullId = jsonString(asset, "id", write.id);
            const std::string baseAt = jsonString(asset, "updated_at");
            if (!write.expectedUpdatedAt.empty() && baseAt != write.expectedUpdatedAt) {
                out.complete(Error{Errc::Conflict,
                                   jsonString(asset, "name") + " changed since it was read. Read it again and repeat the edit.",
                                   "updated_at"});
                return;
            }
            const std::string wsPath = jsonString(asset, "workspace_path");
            const auto relPath = safeRelativePath(wsPath);
            if (!relPath.has_value()) {
                out.complete(Error{Errc::Unsupported, jsonString(asset, "name") + " has no file in a project folder",
                                   "workspace_path"});
                return;
            }
            const std::string projectId = answeredProject(adapter.userId, jsonString(asset, "project_id"));
            resolveProjectFolder(adapter, projectId,
                                 [adapter, work, write, asset, fullId, baseAt, projectId, relPath = *relPath,
                                  out](Result<fs::path> folderRes) {
                if (!folderRes) {
                    out.complete(folderRes.error());
                    return;
                }
                const fs::path absPath = folderRes.value() / relPath;

                // W3-10: Read and hash the current file on `work`, never on the client IO thread.
                struct WriteReadCtx {
                    RawClientAdapter adapter;
                    std::shared_ptr<Lane> work;
                    TextWrite write;
                    Json asset;
                    std::string fullId;
                    std::string baseAt;
                    std::string projectId;
                    fs::path absPath;
                    fs::path relPath;
                    Completion<Reply> out;
                };
                auto readCtx = std::make_shared<WriteReadCtx>(
                    WriteReadCtx{adapter, work, write, asset, fullId, baseAt, projectId, absPath, relPath, out});
                auto readGuard = std::make_shared<detail::QueuedWorkGuard<Reply>>(out);
                auto readQueued = work->post(
                    Priority::Interactive,
                    [readCtx, readGuard](std::stop_token stop) {
                        const auto& adapter = readCtx->adapter;
                        const auto& work = readCtx->work;
                        const auto& write = readCtx->write;
                        const auto& asset = readCtx->asset;
                        const auto& fullId = readCtx->fullId;
                        const auto& baseAt = readCtx->baseAt;
                        const auto& projectId = readCtx->projectId;
                        const auto& absPath = readCtx->absPath;
                        const auto& relPath = readCtx->relPath;
                        const auto& out = readCtx->out;
                        if (stop.stop_requested() || out.stopToken().stop_requested()) {
                            readGuard->disarm();
                            out.complete(nodetool::detail::cancelled());
                            return;
                        }
                        std::optional<std::string> prevRaw;
                        auto currentRes = readAssetMarkdown(asset, absPath, &prevRaw);
                        if (!currentRes) {
                            readGuard->disarm();
                            out.complete(currentRes.error());
                            return;
                        }
                        const std::optional<std::string> previousText = std::move(currentRes).value();
                        const std::optional<std::string> actualFileHash =
                            prevRaw.has_value() ? std::optional<std::string>(wire::sha256Hex(*prevRaw)) : std::nullopt;
                        std::optional<std::string> expectHash;
                        const std::string assetName = jsonString(asset, "name");

                        if (write.expectedContentHash.has_value()) {
                            if (write.expectedContentHash->empty()) {
                                if (actualFileHash.has_value()) {
                                    readGuard->disarm();
                                    out.complete(Error{Errc::Conflict,
                                                       assetName +
                                                           " appeared on disk since it was read. Read it again and "
                                                           "repeat the edit.",
                                                       "content_hash"});
                                    return;
                                }
                                expectHash = std::nullopt;
                            } else {
                                if (!actualFileHash.has_value() || *actualFileHash != *write.expectedContentHash) {
                                    readGuard->disarm();
                                    out.complete(Error{Errc::Conflict,
                                                       assetName +
                                                           " changed on disk since it was read. Read it again and "
                                                           "repeat the edit.",
                                                       "content_hash"});
                                    return;
                                }
                                expectHash = *write.expectedContentHash;
                            }
                        } else {
                            if (!write.expectedUpdatedAt.empty()) {
                                const Json meta = (asset.contains("metadata") && asset["metadata"].is_object())
                                                      ? asset["metadata"]
                                                      : Json::object();
                                const std::string storedContentHash = jsonString(asset, "content_hash");
                                const std::string storedWsSha256 = jsonString(meta, "workspace_sha256");
                                const std::string storedWsHash = jsonString(meta, "workspace_hash");
                                std::optional<std::size_t> storedWsSize;
                                if (const auto szIt = meta.find("workspace_size");
                                    szIt != meta.end() && szIt->is_number_integer()) {
                                    const std::int64_t v = szIt->get<std::int64_t>();
                                    if (v >= 0) storedWsSize = static_cast<std::size_t>(v);
                                }
                                bool externalMismatch = false;
                                if (prevRaw.has_value()) {
                                    externalMismatch =
                                        (!storedWsSha256.empty() && *actualFileHash != storedWsSha256) ||
                                        (!storedContentHash.empty() && *actualFileHash != storedContentHash) ||
                                        (!storedWsHash.empty() && partialHash(*prevRaw) != storedWsHash) ||
                                        (storedWsSize.has_value() && prevRaw->size() != *storedWsSize);
                                } else {
                                    externalMismatch = !storedWsSha256.empty() || !storedWsHash.empty() ||
                                                       !storedContentHash.empty() ||
                                                       (storedWsSize.has_value() && *storedWsSize > 0);
                                }
                                if (externalMismatch) {
                                    readGuard->disarm();
                                    out.complete(Error{Errc::Conflict,
                                                       assetName +
                                                           " changed on disk since it was last synced. Read it again "
                                                           "and repeat the edit.",
                                                       "content_hash"});
                                    return;
                                }
                            }
                            expectHash = actualFileHash;
                        }

                        const std::optional<std::string> previousTextHash =
                            previousText.has_value() ? std::optional<std::string>(wire::sha256Hex(*previousText))
                                                     : std::nullopt;
                        if (stop.stop_requested() || out.stopToken().stop_requested()) {
                            readGuard->disarm();
                            out.complete(nodetool::detail::cancelled());
                            return;
                        }

                        const auto proceedStage = [adapter, work, write, asset, fullId, baseAt, projectId, absPath,
                                                   relPath, previousText, previousTextHash, expectHash,
                                                   out](const Json& existingVersions) {
                            const std::string stageName = wire::pathUtf8(relPath.filename());
                            documents::detail::link(
                                adapter.call("assets.stage",
                                             {{"projectId", projectId},
                                              {"name", stageName.empty() ? std::string("document.md") : stageName},
                                              {"contentType", "text/markdown"}},
                                             {}, {Priority::Interactive, {}}),
                                out,
                                [adapter, work, write, asset, fullId, baseAt, projectId, absPath, previousText,
                                 previousTextHash, expectHash,
                                 existingVersions](Result<Reply> stageReply, const Completion<Reply>& nextOut) {
                                    if (!stageReply) {
                                        nextOut.complete(stageReply.error());
                                        return;
                                    }
                                    const std::string handle = jsonString(stageReply.value().result, "handle");
                                    const std::string stagePath = jsonString(stageReply.value().result, "path");
                                    if (handle.empty() || stagePath.empty()) {
                                        nextOut.complete(Error{Errc::Corrupt, "assets.stage returned no handle or path", {}});
                                        return;
                                    }
                                    // W3-10: Write, flush, and hash staged file off the IO thread.
                                    struct WriteStageCtx {
                                        RawClientAdapter adapter;
                                        TextWrite write;
                                        Json asset;
                                        std::string fullId;
                                        std::string baseAt;
                                        std::string projectId;
                                        fs::path absPath;
                                        std::optional<std::string> previousText;
                                        std::optional<std::string> previousTextHash;
                                        std::optional<std::string> expectHash;
                                        Json existingVersions;
                                        std::string handle;
                                        std::string stagePath;
                                        Completion<Reply> nextOut;
                                    };
                                    auto stageCtx = std::make_shared<WriteStageCtx>(WriteStageCtx{
                                        adapter, write, asset, fullId, baseAt, projectId, absPath, previousText,
                                        previousTextHash, expectHash, existingVersions, handle, stagePath, nextOut});
                                    auto stageGuard = std::make_shared<detail::QueuedWorkGuard<Reply>>(
                                        nextOut,
                                        [stageCtx]() { discardStageQuietly(stageCtx->adapter, stageCtx->handle); });
                                    auto stageQueued = work->post(
                                        Priority::Interactive,
                                        [stageCtx, stageGuard](std::stop_token stageStop) {
                                            const auto& adapter = stageCtx->adapter;
                                            const auto& write = stageCtx->write;
                                            const auto& asset = stageCtx->asset;
                                            const auto& fullId = stageCtx->fullId;
                                            const auto& baseAt = stageCtx->baseAt;
                                            const auto& projectId = stageCtx->projectId;
                                            const auto& absPath = stageCtx->absPath;
                                            const auto& previousText = stageCtx->previousText;
                                            const auto& previousTextHash = stageCtx->previousTextHash;
                                            const auto& expectHash = stageCtx->expectHash;
                                            const auto& existingVersions = stageCtx->existingVersions;
                                            const auto& handle = stageCtx->handle;
                                            const auto& stagePath = stageCtx->stagePath;
                                            const auto& nextOut = stageCtx->nextOut;
                                            if (stageStop.stop_requested() || nextOut.stopToken().stop_requested()) {
                                                stageGuard->disarm();
                                                discardStageQuietly(adapter, handle);
                                                nextOut.complete(nodetool::detail::cancelled());
                                                return;
                                            }
                                            {
                                                std::ofstream outFile(wire::pathFromUtf8(stagePath),
                                                                      std::ios::binary | std::ios::trunc);
                                                outFile.write(write.markdown.data(),
                                                              static_cast<std::streamsize>(write.markdown.size()));
                                                outFile.flush();
                                                if (!outFile.good()) {
                                                    stageGuard->disarm();
                                                    discardStageQuietly(adapter, handle);
                                                    nextOut.complete(Error{Errc::Internal,
                                                                           "failed writing staged markdown file",
                                                                           stagePath});
                                                    return;
                                                }
                                            }
                                            const std::string pHash = partialHash(write.markdown);
                                            const std::string writtenHash = wire::sha256Hex(write.markdown);
                                            if (stageStop.stop_requested() || nextOut.stopToken().stop_requested()) {
                                                stageGuard->disarm();
                                                discardStageQuietly(adapter, handle);
                                                nextOut.complete(nodetool::detail::cancelled());
                                                return;
                                            }
                                            Json metadata = Json::object();
                                            if (asset.contains("metadata") && asset["metadata"].is_object()) {
                                                metadata = asset["metadata"];
                                                metadata.erase("workspace_offline");
                                            }
                                            metadata["workspace_size"] = write.markdown.size();
                                            metadata["workspace_hash"] = pHash;
                                            metadata["workspace_sha256"] = writtenHash;
                                            const std::string nextAt = nextIsoAfter(baseAt);

                                            Json ops = Json::array();
                                            ops.push_back({{"patch", "asset"},
                                                           {"id", fullId},
                                                           {"expect", {{"updated_at", baseAt}}},
                                                           {"set",
                                                            {{"size", static_cast<double>(write.markdown.size())},
                                                             {"metadata", std::move(metadata)},
                                                             {"content_hash", nullptr},
                                                             {"updated_at", nextAt}}}});

                                            Json versionOut = nullptr;
                                            if (write.cause && previousText.has_value() && previousTextHash.has_value() &&
                                                *previousText != write.markdown) {
                                                const std::string& prevHash = *previousTextHash;
                                                bool foundCause = false;
                                                if (!write.cause->causeId.empty()) {
                                                    for (auto it = existingVersions.rbegin();
                                                         it != existingVersions.rend(); ++it) {
                                                        if (it->is_object() &&
                                                            jsonString(*it, "cause_id") == write.cause->causeId) {
                                                            versionOut = shownVersion(*it);
                                                            foundCause = true;
                                                            break;
                                                        }
                                                    }
                                                }
                                                if (!foundCause) {
                                                    const bool automatic = write.cause->saveType == "agent_turn" ||
                                                                           write.cause->saveType == "autosave";
                                                    const bool dupNewest = automatic && !existingVersions.empty() &&
                                                                           existingVersions[0].is_object() &&
                                                                           jsonString(existingVersions[0], "content_hash") ==
                                                                               prevHash;
                                                    if (!dupNewest) {
                                                        std::int64_t nextVer = 1;
                                                        if (!existingVersions.empty() && existingVersions[0].is_object()) {
                                                            nextVer =
                                                                existingVersions[0].value("version", std::int64_t{0}) + 1;
                                                        }
                                                        const std::string createdAt = nowIso();
                                                        Json verRow = {
                                                            {"id", transport::randomHex32()},
                                                            {"asset_id", fullId},
                                                            {"user_id", jsonString(asset, "user_id", adapter.userId)},
                                                            {"name", nullptr},
                                                            {"version", nextVer},
                                                            {"save_type", write.cause->saveType},
                                                            {"cause_id",
                                                             write.cause->causeId.empty()
                                                                 ? Json(nullptr)
                                                                 : Json(write.cause->causeId)},
                                                            {"content", *previousText},
                                                            {"content_hash", prevHash},
                                                            {"created_at", createdAt},
                                                        };
                                                        versionOut = shownVersion(verRow);
                                                        ops.push_back(
                                                            {{"put", "text_document_version"}, {"values", std::move(verRow)}});
                                                        if (write.cause->saveType == "autosave") {
                                                            appendAutosavePruneOps(ops, existingVersions, kKeptAutosaves);
                                                        }
                                                    }
                                                }
                                            }

                                            RowsWriteRequest req;
                                            req.mutationId = transport::randomHex32();
                                            req.ops = std::move(ops);
                                            req.files = Json::array(
                                                {{{"publish", wire::pathUtf8(absPath)},
                                                  {"staged", handle},
                                                  {"expectHash", expectHash ? Json(*expectHash) : Json(nullptr)}}});
                                            req.events = Json::array({{{"kind", "asset"},
                                                                       {"id", fullId},
                                                                       {"projectId", projectId},
                                                                       {"change", "updated"},
                                                                       {"revision", {{"updatedAt", nextAt}}}}});
                                            stageGuard->disarm();
                                            struct WriteReplyCtx {
                                                RawClientAdapter adapter;
                                                std::string handle;
                                                std::string nextAt;
                                                std::string writtenHash;
                                                Json versionOut;
                                            };
                                            auto replyCtx = std::make_shared<WriteReplyCtx>(WriteReplyCtx{
                                                adapter, handle, nextAt, writtenHash, std::move(versionOut)});
                                            documents::detail::link(
                                                rowsWriteAdapter(adapter, std::move(req), genericOpts()), nextOut,
                                                [replyCtx](Result<RowsWriteReply> written,
                                                           const Completion<Reply>& last) {
                                                    if (!written) {
                                                        discardStageQuietly(replyCtx->adapter, replyCtx->handle);
                                                        last.complete(written.error());
                                                        return;
                                                    }
                                                    last.complete(
                                                        Reply{Json{{"revision",
                                                                    {{"updatedAt", replyCtx->nextAt},
                                                                     {"schemaVersion", nullptr},
                                                                     {"contentHash", replyCtx->writtenHash}}},
                                                                   {"version", replyCtx->versionOut}},
                                                              {}});
                                                });
                                        });
                                    if (!stageQueued) {
                                        stageGuard->disarm();
                                        discardStageQuietly(adapter, handle);
                                        nextOut.complete(stageQueued.error());
                                    }
                                });
                        };

                        readGuard->disarm();
                        if (!write.cause) {
                            proceedStage(Json::array());
                            return;
                        }
                        documents::detail::link(
                            adapter.call("rows.list",
                                         {{"kind", "text_document_version"},
                                          {"where", Json::array({{{"column", "asset_id"}, {"op", "="}, {"value", fullId}}})},
                                          {"order", Json::array({{{"column", "version"}, {"direction", "desc"}}})},
                                          {"limit", 100},
                                          {"columns",
                                           Json::array({"id", "version", "name", "save_type", "cause_id", "content_hash",
                                                        "created_at"})}},
                                         {}, genericOpts()),
                            out, [proceedStage](Result<Reply> listed, const Completion<Reply>& nextOut) {
                                if (!listed) {
                                    nextOut.complete(listed.error());
                                    return;
                                }
                                proceedStage(extractRows(listed.value().payload));
                            });
                    });
                if (!readQueued) {
                    readGuard->disarm();
                    out.complete(readQueued.error());
                }
            });
        });
    return op;
}

Op<Bytes> textDocumentVersions(Client& client, std::string id) {
    const RawClientAdapter adapter = makeRawAdapter(client);
    if (!adapter.supports(wire::capability::kStoreGeneric)) {
        return detail::failedOp<Bytes>(Error{Errc::Unsupported, "textDocumentVersions requires store.generic.v1",
                                             std::string(wire::capability::kStoreGeneric)});
    }

    Completion<Bytes> done;
    auto op = done.operation();
    documents::detail::link(
        getRowGeneric(adapter, "asset", id, Json::array({"id", "name", "content_type"}), genericOpts()), done,
        [adapter, id](Result<Reply> got, const Completion<Bytes>& out) {
            if (!got) {
                out.complete(got.error());
                return;
            }
            const Json asset = Json::parse(detail::textOf(got.value().payload), nullptr, false);
            if (auto ok = validateMarkdownAsset(asset, id); !ok) {
                out.complete(ok.error());
                return;
            }
            const std::string fullId = jsonString(asset, "id", id);
            documents::detail::link(
                adapter.call("rows.list",
                             {{"kind", "text_document_version"},
                              {"where", Json::array({{{"column", "asset_id"}, {"op", "="}, {"value", fullId}}})},
                              {"order", Json::array({{{"column", "version"}, {"direction", "desc"}}})},
                              {"limit", 100},
                              {"columns",
                               Json::array({"version", "name", "save_type", "cause_id", "content_hash", "created_at"})}},
                             {}, genericOpts()),
                out, [](Result<Reply> listed, const Completion<Bytes>& last) {
                    if (!listed) {
                        last.complete(listed.error());
                        return;
                    }
                    Json outList = Json::array();
                    for (const auto& row : extractRows(listed.value().payload)) {
                        if (row.is_object()) outList.push_back(shownVersion(row));
                    }
                    last.complete(detail::bytesOf(Json{{"versions", std::move(outList)}}.dump()));
                });
        });
    return op;
}

Op<Bytes> textDocumentVersion(Client& client, std::string id, int version) {
    const RawClientAdapter adapter = makeRawAdapter(client);
    if (!adapter.supports(wire::capability::kStoreGeneric)) {
        return detail::failedOp<Bytes>(Error{Errc::Unsupported, "textDocumentVersion requires store.generic.v1",
                                             std::string(wire::capability::kStoreGeneric)});
    }
    if (version < 1) return detail::failedOp<Bytes>(Error{Errc::Invalid, "assets.textVersion needs a version number from 1", "version"});

    Completion<Bytes> done;
    auto op = done.operation();
    documents::detail::link(
        getRowGeneric(adapter, "asset", id, Json::array({"id", "name", "content_type"}), genericOpts()), done,
        [adapter, id, version](Result<Reply> got, const Completion<Bytes>& out) {
            if (!got) {
                out.complete(got.error());
                return;
            }
            const Json asset = Json::parse(detail::textOf(got.value().payload), nullptr, false);
            if (auto ok = validateMarkdownAsset(asset, id); !ok) {
                out.complete(ok.error());
                return;
            }
            const std::string fullId = jsonString(asset, "id", id);
            documents::detail::link(
                adapter.call("rows.list",
                             {{"kind", "text_document_version"},
                              {"where", Json::array({{{"column", "asset_id"}, {"op", "="}, {"value", fullId}},
                                                     {{"column", "version"}, {"op", "="}, {"value", version}}})},
                              {"limit", 1}},
                             {}, genericOpts()),
                out, [version](Result<Reply> listed, const Completion<Bytes>& last) {
                    if (!listed) {
                        last.complete(listed.error());
                        return;
                    }
                    const Json rows = extractRows(listed.value().payload);
                    if (rows.empty() || !rows[0].is_object()) {
                        last.complete(Error{Errc::NotFound, "Version " + std::to_string(version) + " not found", "version"});
                        return;
                    }
                    Json body = shownVersion(rows[0]);
                    body["content"] = jsonString(rows[0], "content");
                    last.complete(detail::bytesOf(body.dump()));
                });
        });
    return op;
}

Op<Reply> createTextDocumentVersion(Client& client, std::string id, std::string saveType,
                                    std::optional<std::string> name) {
    const RawClientAdapter adapter = makeRawAdapter(client);
    if (!adapter.supports(wire::capability::kStoreGeneric)) {
        return detail::failedOp<Reply>(Error{Errc::Unsupported, "createTextDocumentVersion requires store.generic.v1",
                                             std::string(wire::capability::kStoreGeneric)});
    }
    if (saveType != "manual" && saveType != "autosave" && saveType != "agent_turn") {
        return detail::failedOp<Reply>(Error{Errc::Invalid, "saveType must be manual, autosave or agent_turn", "saveType"});
    }
    if (name.has_value() && utf16Length(*name) > kMaxNameLength) {
        return detail::failedOp<Reply>(Error{Errc::Invalid, "name must be a string of at most 200 characters", "name"});
    }
    const auto work = adapter.workLane ? adapter.workLane() : nullptr;
    if (!work) {
        return detail::failedOp<Reply>(Error{Errc::Internal, "createTextDocumentVersion requires a work lane", "work"});
    }

    Completion<Reply> done;
    auto op = done.operation();
    documents::detail::link(
        getRowGeneric(adapter, "asset", id,
                      Json::array({"id", "user_id", "project_id", "name", "content_type", "workspace_path",
                                   "metadata"}),
                      genericOpts()),
        done, [adapter, work, id, saveType, name](Result<Reply> got, const Completion<Reply>& out) {
            if (!got) {
                out.complete(got.error());
                return;
            }
            const Json asset = Json::parse(detail::textOf(got.value().payload), nullptr, false);
            if (auto ok = validateMarkdownAsset(asset, id); !ok) {
                out.complete(ok.error());
                return;
            }
            const std::string fullId = jsonString(asset, "id", id);
            const auto relPath = safeRelativePath(jsonString(asset, "workspace_path"));
            if (!relPath.has_value()) {
                out.complete(Error{Errc::Unsupported, jsonString(asset, "name") + " has no file in a project folder",
                                   "workspace_path"});
                return;
            }
            const std::string projectId = answeredProject(adapter.userId, jsonString(asset, "project_id"));
            resolveProjectFolder(adapter, projectId,
                                 [adapter, work, asset, fullId, saveType, name, relPath = *relPath,
                                  out](Result<fs::path> folderRes) {
                if (!folderRes) {
                    out.complete(folderRes.error());
                    return;
                }
                const fs::path absPath = folderRes.value() / relPath;
                // W3-10: Read and hash file off the IO thread.
                struct CreateVerCtx {
                    RawClientAdapter adapter;
                    Json asset;
                    std::string fullId;
                    std::string saveType;
                    std::optional<std::string> name;
                    fs::path absPath;
                    Completion<Reply> out;
                };
                auto ctx = std::make_shared<CreateVerCtx>(
                    CreateVerCtx{adapter, asset, fullId, saveType, name, absPath, out});
                auto guard = std::make_shared<detail::QueuedWorkGuard<Reply>>(out);
                auto queued = work->post(
                    Priority::Interactive,
                    [ctx, guard](std::stop_token stop) {
                        const auto& adapter = ctx->adapter;
                        const auto& asset = ctx->asset;
                        const auto& fullId = ctx->fullId;
                        const auto& saveType = ctx->saveType;
                        const auto& name = ctx->name;
                        const auto& absPath = ctx->absPath;
                        const auto& out = ctx->out;
                        if (stop.stop_requested() || out.stopToken().stop_requested()) {
                            guard->disarm();
                            out.complete(nodetool::detail::cancelled());
                            return;
                        }
                        auto contentRes = readAssetMarkdown(asset, absPath);
                        if (!contentRes) {
                            guard->disarm();
                            out.complete(contentRes.error());
                            return;
                        }
                        if (!contentRes.value().has_value()) {
                            guard->disarm();
                            out.complete(Error{Errc::NotFound, "The file of " + jsonString(asset, "name") + " is missing.",
                                               "file"});
                            return;
                        }
                        const std::string content = std::move(*contentRes.value());
                        const std::string contentHash = wire::sha256Hex(content);
                        if (stop.stop_requested() || out.stopToken().stop_requested()) {
                            guard->disarm();
                            out.complete(nodetool::detail::cancelled());
                            return;
                        }
                        guard->disarm();
                        documents::detail::link(
                            adapter.call("rows.list",
                                         {{"kind", "text_document_version"},
                                          {"where", Json::array({{{"column", "asset_id"}, {"op", "="}, {"value", fullId}}})},
                                          {"order", Json::array({{{"column", "version"}, {"direction", "desc"}}})},
                                          {"limit", 100},
                                          {"columns", Json::array({"id", "version", "save_type", "content_hash"})}},
                                         {}, genericOpts()),
                            out,
                            [adapter, asset, fullId, saveType, name, content, contentHash](
                                Result<Reply> listed, const Completion<Reply>& nextOut) {
                                if (!listed) {
                                    nextOut.complete(listed.error());
                                    return;
                                }
                                const Json rows = extractRows(listed.value().payload);
                                const bool automatic =
                                    saveType == "autosave" || (saveType == "agent_turn" && (!name || trimmed(*name).empty()));
                                if (automatic && !rows.empty() && rows[0].is_object() &&
                                    jsonString(rows[0], "content_hash") == contentHash) {
                                    nextOut.complete(Reply{Json{{"version", nullptr}}, {}});
                                    return;
                                }
                                std::int64_t nextVer = 1;
                                if (!rows.empty() && rows[0].is_object()) {
                                    nextVer = rows[0].value("version", std::int64_t{0}) + 1;
                                }
                                Json verRow = {
                                    {"id", transport::randomHex32()},
                                    {"asset_id", fullId},
                                    {"user_id", jsonString(asset, "user_id", adapter.userId)},
                                    {"name", name ? Json(*name) : Json(nullptr)},
                                    {"version", nextVer},
                                    {"save_type", saveType},
                                    {"cause_id", nullptr},
                                    {"content", content},
                                    {"content_hash", contentHash},
                                    {"created_at", nowIso()},
                                };
                                const Json shown = shownVersion(verRow);
                                Json ops = Json::array({{{"put", "text_document_version"}, {"values", std::move(verRow)}}});
                                if (saveType == "autosave") appendAutosavePruneOps(ops, rows, kKeptAutosaves);
                                RowsWriteRequest req;
                                req.mutationId = transport::randomHex32();
                                req.ops = std::move(ops);
                                documents::detail::link(
                                    rowsWriteAdapter(adapter, std::move(req), genericOpts()), nextOut,
                                    [shown](Result<RowsWriteReply> written, const Completion<Reply>& last) {
                                        if (!written) {
                                            last.complete(written.error());
                                            return;
                                        }
                                        last.complete(Reply{Json{{"version", shown}}, {}});
                                    });
                            });
                    });
                if (!queued) {
                    guard->disarm();
                    out.complete(queued.error());
                }
            });
        });
    return op;
}

Op<Reply> renameTextDocumentVersion(Client& client, std::string id, int version, std::optional<std::string> name) {
    const RawClientAdapter adapter = makeRawAdapter(client);
    if (!adapter.supports(wire::capability::kStoreGeneric)) {
        return detail::failedOp<Reply>(Error{Errc::Unsupported, "renameTextDocumentVersion requires store.generic.v1",
                                             std::string(wire::capability::kStoreGeneric)});
    }
    if (version < 1) return detail::failedOp<Reply>(Error{Errc::Invalid, "assets.renameTextVersion needs a version number from 1", "version"});
    if (name.has_value()) {
        if (utf16Length(*name) > kMaxNameLength) {
            return detail::failedOp<Reply>(Error{Errc::Invalid, "name must be a string of at most 200 characters", "name"});
        }
        *name = trimmed(*name);
        if (name->empty()) name.reset();
    }

    Completion<Reply> done;
    auto op = done.operation();
    documents::detail::link(
        getRowGeneric(adapter, "asset", id, Json::array({"id", "name", "content_type"}), genericOpts()), done,
        [adapter, id, version, name](Result<Reply> got, const Completion<Reply>& out) {
            if (!got) {
                out.complete(got.error());
                return;
            }
            const Json asset = Json::parse(detail::textOf(got.value().payload), nullptr, false);
            if (auto ok = validateMarkdownAsset(asset, id); !ok) {
                out.complete(ok.error());
                return;
            }
            const std::string fullId = jsonString(asset, "id", id);
            const std::string assetName = jsonString(asset, "name");
            documents::detail::link(
                adapter.call("rows.list",
                             {{"kind", "text_document_version"},
                              {"where", Json::array({{{"column", "asset_id"}, {"op", "="}, {"value", fullId}},
                                                     {{"column", "version"}, {"op", "="}, {"value", version}}})},
                              {"limit", 1}},
                             {}, genericOpts()),
                out, [adapter, assetName, version, name](Result<Reply> listed, const Completion<Reply>& nextOut) {
                    if (!listed) {
                        nextOut.complete(listed.error());
                        return;
                    }
                    const Json rows = extractRows(listed.value().payload);
                    if (rows.empty() || !rows[0].is_object()) {
                        nextOut.complete(Error{Errc::NotFound, assetName + " has no version " + std::to_string(version) + ".",
                                               "version"});
                        return;
                    }
                    Json updated = rows[0];
                    updated["name"] = name ? Json(*name) : Json(nullptr);
                    const std::string verId = jsonString(rows[0], "id");
                    RowsWriteRequest req;
                    req.mutationId = transport::randomHex32();
                    req.ops = Json::array({{{"patch", "text_document_version"},
                                            {"id", verId},
                                            {"expect", {{"id", verId}}},
                                            {"set", {{"name", updated["name"]}}}}});
                    documents::detail::link(
                        rowsWriteAdapter(adapter, std::move(req), genericOpts()), nextOut,
                        [shown = shownVersion(updated)](Result<RowsWriteReply> written,
                                                        const Completion<Reply>& last) {
                            if (!written) {
                                last.complete(written.error());
                                return;
                            }
                            last.complete(Reply{Json{{"version", shown}}, {}});
                        });
                });
        });
    return op;
}

Op<Reply> deleteTextDocumentVersion(Client& client, std::string id, int version) {
    const RawClientAdapter adapter = makeRawAdapter(client);
    if (!adapter.supports(wire::capability::kStoreGeneric)) {
        return detail::failedOp<Reply>(Error{Errc::Unsupported, "deleteTextDocumentVersion requires store.generic.v1",
                                             std::string(wire::capability::kStoreGeneric)});
    }
    if (version < 1) return detail::failedOp<Reply>(Error{Errc::Invalid, "assets.deleteTextVersion needs a version number from 1", "version"});

    Completion<Reply> done;
    auto op = done.operation();
    documents::detail::link(
        getRowGeneric(adapter, "asset", id, Json::array({"id", "name", "content_type"}), genericOpts()), done,
        [adapter, id, version](Result<Reply> got, const Completion<Reply>& out) {
            if (!got) {
                out.complete(got.error());
                return;
            }
            const Json asset = Json::parse(detail::textOf(got.value().payload), nullptr, false);
            if (auto ok = validateMarkdownAsset(asset, id); !ok) {
                out.complete(ok.error());
                return;
            }
            const std::string fullId = jsonString(asset, "id", id);
            const std::string assetName = jsonString(asset, "name");
            documents::detail::link(
                adapter.call("rows.list",
                             {{"kind", "text_document_version"},
                              {"where", Json::array({{{"column", "asset_id"}, {"op", "="}, {"value", fullId}},
                                                     {{"column", "version"}, {"op", "="}, {"value", version}}})},
                              {"limit", 1},
                              {"columns", Json::array({"id"})}},
                             {}, genericOpts()),
                out, [adapter, assetName, version](Result<Reply> listed, const Completion<Reply>& nextOut) {
                    if (!listed) {
                        nextOut.complete(listed.error());
                        return;
                    }
                    const Json rows = extractRows(listed.value().payload);
                    if (rows.empty() || !rows[0].is_object()) {
                        nextOut.complete(Error{Errc::NotFound, assetName + " has no version " + std::to_string(version) + ".",
                                               "version"});
                        return;
                    }
                    const std::string verId = jsonString(rows[0], "id");
                    RowsWriteRequest req;
                    req.mutationId = transport::randomHex32();
                    req.ops = Json::array({{{"delete", "text_document_version"},
                                            {"id", verId},
                                            {"expect", {{"id", verId}}}}});
                    documents::detail::link(
                        rowsWriteAdapter(adapter, std::move(req), genericOpts()), nextOut,
                        [version](Result<RowsWriteReply> written, const Completion<Reply>& last) {
                            if (!written) {
                                last.complete(written.error());
                                return;
                            }
                            last.complete(Reply{Json{{"deletedVersion", version}}, {}});
                        });
                });
        });
    return op;
}

Op<Reply> restoreTextDocumentVersion(Client& client, std::string id, int version) {
    const RawClientAdapter adapter = makeRawAdapter(client);
    if (!adapter.supports(wire::capability::kStoreGeneric)) {
        return detail::failedOp<Reply>(Error{Errc::Unsupported, "restoreTextDocumentVersion requires store.generic.v1",
                                             std::string(wire::capability::kStoreGeneric)});
    }
    if (version < 1) return detail::failedOp<Reply>(Error{Errc::Invalid, "assets.restoreTextVersion needs a version number from 1", "version"});
    const auto work = adapter.workLane ? adapter.workLane() : nullptr;
    if (!work) {
        return detail::failedOp<Reply>(Error{Errc::Internal, "restoreTextDocumentVersion requires a work lane", "work"});
    }

    Completion<Reply> done;
    auto op = done.operation();
    documents::detail::link(
        getRowGeneric(adapter, "asset", id,
                      Json::array({"id", "user_id", "project_id", "name", "content_type", "workspace_path",
                                   "metadata", "updated_at"}),
                      genericOpts()),
        done, [adapter, work, id, version](Result<Reply> got, const Completion<Reply>& out) {
            if (!got) {
                out.complete(got.error());
                return;
            }
            const Json asset = Json::parse(detail::textOf(got.value().payload), nullptr, false);
            if (auto ok = validateMarkdownAsset(asset, id); !ok) {
                out.complete(ok.error());
                return;
            }
            const std::string fullId = jsonString(asset, "id", id);
            const std::string assetName = jsonString(asset, "name");
            const std::string baseAt = jsonString(asset, "updated_at");
            const auto relPath = safeRelativePath(jsonString(asset, "workspace_path"));
            if (!relPath.has_value()) {
                out.complete(Error{Errc::Unsupported, assetName + " has no file in a project folder", "workspace_path"});
                return;
            }
            const std::string projectId = answeredProject(adapter.userId, jsonString(asset, "project_id"));

            // W3-11: Query the requested version directly by (asset_id, version) so retained
            // manual versions older than the latest 100 are always found, then fetch newest separately.
            documents::detail::link(
                adapter.call("rows.list",
                             {{"kind", "text_document_version"},
                              {"where", Json::array({{{"column", "asset_id"}, {"op", "="}, {"value", fullId}},
                                                     {{"column", "version"}, {"op", "="}, {"value", version}}})},
                              {"limit", 1}},
                             {}, genericOpts()),
                out,
                [adapter, work, asset, fullId, assetName, baseAt, projectId, version, relPath = *relPath](
                    Result<Reply> targetListed, const Completion<Reply>& nextOut) {
                    if (!targetListed) {
                        nextOut.complete(targetListed.error());
                        return;
                    }
                    const Json targetRows = extractRows(targetListed.value().payload);
                    if (targetRows.empty() || !targetRows[0].is_object()) {
                        nextOut.complete(Error{Errc::NotFound, assetName + " has no version " + std::to_string(version) + ".",
                                               "version"});
                        return;
                    }
                    const std::string restoredContent = jsonString(targetRows[0], "content");
                    const std::string restoredName = jsonString(targetRows[0], "name");

                    documents::detail::link(
                        adapter.call("rows.list",
                                     {{"kind", "text_document_version"},
                                      {"where", Json::array({{{"column", "asset_id"}, {"op", "="}, {"value", fullId}}})},
                                      {"order", Json::array({{{"column", "version"}, {"direction", "desc"}}})},
                                      {"limit", 1},
                                      {"columns", Json::array({"version", "content_hash"})}},
                                     {}, genericOpts()),
                        nextOut,
                        [adapter, work, asset, fullId, baseAt, projectId, version, relPath, restoredContent,
                         restoredName](Result<Reply> newestListed, const Completion<Reply>& afterNewest) {
                            if (!newestListed) {
                                afterNewest.complete(newestListed.error());
                                return;
                            }
                            const Json newestRows = extractRows(newestListed.value().payload);
                            const std::int64_t newestNum =
                                (!newestRows.empty() && newestRows[0].is_object())
                                    ? newestRows[0].value("version", std::int64_t{0})
                                    : 0;
                            const std::string newestHash =
                                (!newestRows.empty() && newestRows[0].is_object())
                                    ? jsonString(newestRows[0], "content_hash")
                                    : std::string();

                            resolveProjectFolder(
                                adapter, projectId,
                                [adapter, work, asset, fullId, baseAt, projectId, version, relPath, restoredContent,
                                 restoredName, newestNum, newestHash, afterNewest](Result<fs::path> folderRes) {
                                    if (!folderRes) {
                                        afterNewest.complete(folderRes.error());
                                        return;
                                    }
                                    const fs::path absPath = folderRes.value() / relPath;
                                    // W3-10: Read and hash current file off the IO thread.
                                    auto readGuard = std::make_shared<detail::QueuedWorkGuard<Reply>>(afterNewest);
                                    auto readQueued = work->post(
                                        Priority::Interactive,
                                        [adapter, work, asset, fullId, baseAt, projectId, version, absPath, relPath,
                                         restoredContent, restoredName, newestNum, newestHash, afterNewest,
                                         readGuard](std::stop_token stop) {
                                            if (stop.stop_requested() || afterNewest.stopToken().stop_requested()) {
                                                readGuard->disarm();
                                                afterNewest.complete(nodetool::detail::cancelled());
                                                return;
                                            }
                                            std::optional<std::string> currentRaw;
                                            auto currentRes = readAssetMarkdown(asset, absPath, &currentRaw);
                                            if (!currentRes) {
                                                readGuard->disarm();
                                                afterNewest.complete(currentRes.error());
                                                return;
                                            }
                                            const std::optional<std::string> currentText = std::move(currentRes).value();
                                            if (currentText.has_value() && *currentText == restoredContent) {
                                                readGuard->disarm();
                                                const std::string sameHash = wire::sha256Hex(restoredContent);
                                                afterNewest.complete(
                                                    Reply{Json{{"restoredVersion", version},
                                                               {"latestVersion", newestNum > 0 ? newestNum : version},
                                                               {"revision",
                                                                {{"updatedAt", baseAt},
                                                                 {"schemaVersion", nullptr},
                                                                 {"contentHash", sameHash}}},
                                                               {"changed", false}},
                                                          {}});
                                                return;
                                            }
                                            const std::optional<std::string> expectHash =
                                                currentRaw.has_value()
                                                    ? std::optional<std::string>(wire::sha256Hex(*currentRaw))
                                                    : std::nullopt;
                                            const std::optional<std::string> currentTextHash =
                                                currentText.has_value()
                                                    ? std::optional<std::string>(wire::sha256Hex(*currentText))
                                                    : std::nullopt;
                                            if (stop.stop_requested() || afterNewest.stopToken().stop_requested()) {
                                                readGuard->disarm();
                                                afterNewest.complete(nodetool::detail::cancelled());
                                                return;
                                            }
                                            const std::string stageName = wire::pathUtf8(relPath.filename());
                                            readGuard->disarm();
                                            documents::detail::link(
                                                adapter.call("assets.stage",
                                                             {{"projectId", projectId},
                                                              {"name",
                                                               stageName.empty() ? std::string("document.md") : stageName},
                                                              {"contentType", "text/markdown"}},
                                                             {}, {Priority::Interactive, {}}),
                                                afterNewest,
                                                [adapter, work, asset, fullId, baseAt, projectId, version, absPath,
                                                 restoredContent, restoredName, newestNum, newestHash, currentText,
                                                 currentTextHash, expectHash](Result<Reply> stageReply,
                                                                              const Completion<Reply>& finalOut) {
                                                    if (!stageReply) {
                                                        finalOut.complete(stageReply.error());
                                                        return;
                                                    }
                                                    const std::string handle = jsonString(stageReply.value().result, "handle");
                                                    const std::string stagePath = jsonString(stageReply.value().result, "path");
                                                    if (handle.empty() || stagePath.empty()) {
                                                        finalOut.complete(
                                                            Error{Errc::Corrupt, "assets.stage returned no handle or path", {}});
                                                        return;
                                                    }
                                                    // W3-10: Write, flush, and hash restored file off the IO thread.
                                                    struct RestoreStageCtx {
                                                        RawClientAdapter adapter;
                                                        Json asset;
                                                        std::string fullId;
                                                        std::string baseAt;
                                                        std::string projectId;
                                                        int version = 0;
                                                        fs::path absPath;
                                                        std::string restoredContent;
                                                        std::string restoredName;
                                                        std::int64_t newestNum = 0;
                                                        std::string newestHash;
                                                        std::optional<std::string> currentText;
                                                        std::optional<std::string> currentTextHash;
                                                        std::optional<std::string> expectHash;
                                                        std::string handle;
                                                        std::string stagePath;
                                                        Completion<Reply> finalOut;
                                                    };
                                                    auto stageCtx = std::make_shared<RestoreStageCtx>(RestoreStageCtx{
                                                        adapter, asset, fullId, baseAt, projectId, version, absPath,
                                                        restoredContent, restoredName, newestNum, newestHash,
                                                        currentText, currentTextHash, expectHash, handle, stagePath,
                                                        finalOut});
                                                    auto stageGuard = std::make_shared<detail::QueuedWorkGuard<Reply>>(
                                                        finalOut,
                                                        [stageCtx]() {
                                                            discardStageQuietly(stageCtx->adapter, stageCtx->handle);
                                                        });
                                                    auto stageQueued = work->post(
                                                        Priority::Interactive,
                                                        [stageCtx, stageGuard](std::stop_token stageStop) {
                                                            const auto& adapter = stageCtx->adapter;
                                                            const auto& asset = stageCtx->asset;
                                                            const auto& fullId = stageCtx->fullId;
                                                            const auto& baseAt = stageCtx->baseAt;
                                                            const auto& projectId = stageCtx->projectId;
                                                            const int version = stageCtx->version;
                                                            const auto& absPath = stageCtx->absPath;
                                                            const auto& restoredContent = stageCtx->restoredContent;
                                                            const auto& restoredName = stageCtx->restoredName;
                                                            const std::int64_t newestNum = stageCtx->newestNum;
                                                            const auto& newestHash = stageCtx->newestHash;
                                                            const auto& currentText = stageCtx->currentText;
                                                            const auto& currentTextHash = stageCtx->currentTextHash;
                                                            const auto& expectHash = stageCtx->expectHash;
                                                            const auto& handle = stageCtx->handle;
                                                            const auto& stagePath = stageCtx->stagePath;
                                                            const auto& finalOut = stageCtx->finalOut;
                                                            if (stageStop.stop_requested() ||
                                                                finalOut.stopToken().stop_requested()) {
                                                                stageGuard->disarm();
                                                                discardStageQuietly(adapter, handle);
                                                                finalOut.complete(nodetool::detail::cancelled());
                                                                return;
                                                            }
                                                            {
                                                                std::ofstream outFile(wire::pathFromUtf8(stagePath),
                                                                                      std::ios::binary | std::ios::trunc);
                                                                outFile.write(
                                                                    restoredContent.data(),
                                                                    static_cast<std::streamsize>(restoredContent.size()));
                                                                outFile.flush();
                                                                if (!outFile.good()) {
                                                                    stageGuard->disarm();
                                                                    discardStageQuietly(adapter, handle);
                                                                    finalOut.complete(Error{
                                                                        Errc::Internal,
                                                                        "failed writing staged markdown file", stagePath});
                                                                    return;
                                                                }
                                                            }
                                                            const std::string pHash = partialHash(restoredContent);
                                                            const std::string restoredHash = wire::sha256Hex(restoredContent);
                                                            if (stageStop.stop_requested() ||
                                                                finalOut.stopToken().stop_requested()) {
                                                                stageGuard->disarm();
                                                                discardStageQuietly(adapter, handle);
                                                                finalOut.complete(nodetool::detail::cancelled());
                                                                return;
                                                            }
                                                            Json metadata = Json::object();
                                                            if (asset.contains("metadata") && asset["metadata"].is_object()) {
                                                                metadata = asset["metadata"];
                                                                metadata.erase("workspace_offline");
                                                            }
                                                            metadata["workspace_size"] = restoredContent.size();
                                                            metadata["workspace_hash"] = pHash;
                                                            metadata["workspace_sha256"] = restoredHash;
                                                            const std::string nextAt = nextIsoAfter(baseAt);
                                                            const std::string uid =
                                                                jsonString(asset, "user_id", adapter.userId);
                                                            const std::string createdAt = nowIso();

                                                            Json ops = Json::array();
                                                            std::int64_t nextVer = newestNum + 1;
                                                            if (currentText.has_value() && currentTextHash.has_value()) {
                                                                if (newestNum == 0 || newestHash != *currentTextHash) {
                                                                    ops.push_back(
                                                                        {{"put", "text_document_version"},
                                                                         {"values",
                                                                          {{"id", transport::randomHex32()},
                                                                           {"asset_id", fullId},
                                                                           {"user_id", uid},
                                                                           {"name", nullptr},
                                                                           {"version", nextVer++},
                                                                           {"save_type", "restore"},
                                                                           {"cause_id", nullptr},
                                                                           {"content", *currentText},
                                                                           {"content_hash", *currentTextHash},
                                                                           {"created_at", createdAt}}}});
                                                                }
                                                            }
                                                            ops.push_back(
                                                                {{"patch", "asset"},
                                                                 {"id", fullId},
                                                                 {"expect", {{"updated_at", baseAt}}},
                                                                 {"set",
                                                                  {{"size", static_cast<double>(restoredContent.size())},
                                                                   {"metadata", std::move(metadata)},
                                                                   {"content_hash", nullptr},
                                                                   {"updated_at", nextAt}}}});
                                                            const std::string label =
                                                                !restoredName.empty()
                                                                    ? restoredName
                                                                    : ("Version " + std::to_string(version));
                                                            const std::int64_t latestVer = nextVer;
                                                            ops.push_back({{"put", "text_document_version"},
                                                                           {"values",
                                                                            {{"id", transport::randomHex32()},
                                                                             {"asset_id", fullId},
                                                                             {"user_id", uid},
                                                                             {"name", "Restored from " + label},
                                                                             {"version", latestVer},
                                                                             {"save_type", "restore"},
                                                                             {"cause_id", nullptr},
                                                                             {"content", restoredContent},
                                                                             {"content_hash", restoredHash},
                                                                             {"created_at", createdAt}}}});

                                                            RowsWriteRequest req;
                                                            req.mutationId = transport::randomHex32();
                                                            req.ops = std::move(ops);
                                                            req.files = Json::array(
                                                                {{{"publish", wire::pathUtf8(absPath)},
                                                                  {"staged", handle},
                                                                  {"expectHash", expectHash ? Json(*expectHash)
                                                                                            : Json(nullptr)}}});
                                                            req.events = Json::array(
                                                                {{{"kind", "asset"},
                                                                  {"id", fullId},
                                                                  {"projectId", projectId},
                                                                  {"change", "updated"},
                                                                  {"revision", {{"updatedAt", nextAt}}}}});
                                                            stageGuard->disarm();
                                                            struct RestoreReplyCtx {
                                                                RawClientAdapter adapter;
                                                                std::string handle;
                                                                int version = 0;
                                                                std::int64_t latestVer = 0;
                                                                std::string nextAt;
                                                                std::string restoredHash;
                                                            };
                                                            auto replyCtx = std::make_shared<RestoreReplyCtx>(
                                                                RestoreReplyCtx{adapter, handle, version, latestVer,
                                                                                nextAt, restoredHash});
                                                            documents::detail::link(
                                                                rowsWriteAdapter(adapter, std::move(req), genericOpts()),
                                                                finalOut,
                                                                [replyCtx](
                                                                    Result<RowsWriteReply> written,
                                                                    const Completion<Reply>& last) {
                                                                    if (!written) {
                                                                        discardStageQuietly(replyCtx->adapter,
                                                                                            replyCtx->handle);
                                                                        last.complete(written.error());
                                                                        return;
                                                                    }
                                                                    last.complete(
                                                                        Reply{Json{{"restoredVersion", replyCtx->version},
                                                                                   {"latestVersion", replyCtx->latestVer},
                                                                                   {"revision",
                                                                                    {{"updatedAt", replyCtx->nextAt},
                                                                                     {"schemaVersion", nullptr},
                                                                                     {"contentHash",
                                                                                      replyCtx->restoredHash}}},
                                                                                   {"changed", true}},
                                                                              {}});
                                                                });
                                                        });
                                                    if (!stageQueued) {
                                                        stageGuard->disarm();
                                                        discardStageQuietly(adapter, handle);
                                                        finalOut.complete(stageQueued.error());
                                                    }
                                                });
                                        });
                                    if (!readQueued) {
                                        readGuard->disarm();
                                        afterNewest.complete(readQueued.error());
                                    }
                                });
                        });
                });
        });
    return op;
}

} // namespace nodetool::daemon
