#include "facade_util.h"

#include "nodetool/daemon/document_versions.h"
#include "nodetool/daemon/generic_ops.h"
#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <nodetool/documents/document_writer.h>
#include <nodetool/documents/sketch_file.h>

#include <algorithm>
#include <array>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <optional>
#include <set>
#include <sstream>
#include <stop_token>

namespace nodetool::daemon {
namespace {

using Json = nlohmann::json;
using Ordered = nlohmann::ordered_json;
using namespace documents;

std::string isoOfMs(std::int64_t ms) {
    using namespace std::chrono;
    const sys_time<milliseconds> at{milliseconds(ms)};
    const auto day = floor<days>(at);
    const year_month_day date{day};
    const hh_mm_ss<milliseconds> time{at - day};
    std::array<char, 40> text{};
    (void)std::snprintf(text.data(), text.size(), "%04d-%02u-%02uT%02d:%02d:%02d.%03dZ", static_cast<int>(date.year()),
                        static_cast<unsigned>(date.month()), static_cast<unsigned>(date.day()), static_cast<int>(time.hours().count()),
                        static_cast<int>(time.minutes().count()), static_cast<int>(time.seconds().count()),
                        static_cast<int>(time.subseconds().count()));
    return text.data();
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
        std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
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

std::optional<std::filesystem::path> safeRelativeKeyPath(const std::string& key) {
    if (key.empty() || key.front() == '/' || key.find('\\') != std::string::npos || key.find('\0') != std::string::npos) {
        return std::nullopt;
    }
    std::filesystem::path out;
    std::size_t start = 0;
    while (start <= key.size()) {
        const std::size_t slash = std::min(key.find('/', start), key.size());
        const std::string part = key.substr(start, slash - start);
        if (part.empty() || part == "." || part == "..") return std::nullopt;
        out /= wire::pathFromUtf8(part);
        start = slash + 1;
    }
    return out;
}

constexpr int kMaxFileChangedRetries = 3;

std::string lowerAscii(std::string_view text) {
    std::string out(text);
    std::transform(out.begin(), out.end(), out.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return out;
}

struct FileChangedInfo {
    std::string path;
    std::optional<std::string> actualHash;
};

std::optional<FileChangedInfo> parseFileChangedError(const Error& err) {
    if (err.code != Errc::Conflict || err.subject.empty() || err.subject.front() != '{') return std::nullopt;
    const Json data = Json::parse(err.subject, nullptr, false);
    if (!data.is_object() || !data.contains("path") || !data["path"].is_string() || !data.contains("actualHash")) {
        return std::nullopt;
    }
    FileChangedInfo info;
    info.path = data["path"].get<std::string>();
    if (data["actualHash"].is_string()) info.actualHash = data["actualHash"].get<std::string>();
    return info;
}

void discardStageHandleQuietly(const std::shared_ptr<Client>& client, std::string handle) {
    if (!client || handle.empty()) return;
    // Detach via forward so dropping the Op does not cancel the discard RPC.
    (void)client->call("assets.discard", {{"handle", std::move(handle)}}, {}, {Priority::Background, {}})
        .forward([](const Result<Reply>&) {});
}

constexpr std::int64_t kDocumentSchemaVersion = 1;

void appendDocumentRefOps(Json& ops, std::string_view docType, const std::string& docId,
                          const std::string& contentJson, const std::string& writtenAt) {
    const std::vector<std::string> refs = documents::refsOf(contentJson);
    const std::string contentHash = wire::sha256Hex(contentJson);
    const std::string versionId = "current:" + contentHash;
    ops.push_back({{"replaceRefs", std::string(docType)},
                   {"documentId", docId},
                   {"versionId", versionId},
                   {"contentHash", contentHash},
                   {"writtenAt", writtenAt},
                   {"refs", refs},
                   {"scopes", Json::array({"viewer", "editor"})}});
}

std::optional<std::int64_t> jsonInt64(const Json& obj, std::string_view key) {
    if (!obj.is_object()) return std::nullopt;
    const auto it = obj.find(key);
    if (it == obj.end() || it->is_null()) return std::nullopt;
    if (it->is_number_integer() || it->is_number_unsigned()) return it->get<std::int64_t>();
    if (it->is_number_float()) {
        const double d = it->get<double>();
        if (std::isfinite(d)) return static_cast<std::int64_t>(std::llround(d));
    }
    return std::nullopt;
}

std::optional<std::int64_t> orderedInt64(const Ordered& val) {
    if (val.is_number_integer() || val.is_number_unsigned()) return val.get<std::int64_t>();
    if (val.is_number_float()) {
        const double d = val.get<double>();
        if (std::isfinite(d)) return static_cast<std::int64_t>(std::llround(d));
    }
    return std::nullopt;
}

std::string jsonFieldAsText(const Json& obj, std::string_view key, std::string fallback) {
    if (!obj.is_object()) return fallback;
    const auto it = obj.find(key);
    if (it == obj.end() || it->is_null()) return fallback;
    if (it->is_string()) return it->get<std::string>();
    return it->dump();
}

Json readColumnsFor(const DocumentFileSpec& spec) {
    Json cols = Json::array({"id", "project_id", "name", "file_path", "file_hash", "updated_at"});
    switch (spec.kind) {
    case DocumentKind::Script:
    case DocumentKind::JsScript:
        cols.push_back("document");
        break;
    case DocumentKind::Storyboard:
        cols.push_back("document");
        cols.push_back("revision");
        break;
    case DocumentKind::Application:
        cols.push_back("description");
        cols.push_back("document");
        break;
    case DocumentKind::Timeline:
        cols.push_back("fps");
        cols.push_back("width");
        cols.push_back("height");
        cols.push_back("duration_ms");
        cols.push_back("document");
        cols.push_back("revision");
        cols.push_back("last_writer_instance");
        cols.push_back("schema_version");
        break;
    case DocumentKind::Workflow:
        cols.push_back("description");
        cols.push_back("tags");
        cols.push_back("run_mode");
        cols.push_back("settings");
        cols.push_back("graph");
        cols.push_back("last_writer_instance");
        cols.push_back("schema_version");
        break;
    case DocumentKind::ImageDocument:
        cols.push_back("width");
        cols.push_back("height");
        cols.push_back("background_color");
        cols.push_back("thumbnail_asset_id");
        cols.push_back("workflow_id");
        cols.push_back("document");
        cols.push_back("revision");
        break;
    }
    return cols;
}

// Thread-safe async coordinator for multi-step document saves over `rows.write`
// (all 7 document kinds: `script`, `storyboard`, `jsscript`, `application`, `timeline`,
// `workflow`, and `image_document`).
// `m_mutex` guards `m_cancelled`, `m_stepGen`, and `m_active`. All other fields are
// accessed sequentially by the one active step (either an IO completion or the
// work-lane job it hands off to). Held by shared_ptr because async steps span the
// client IO thread and the document work lane.
struct GenericDocumentSaveState : std::enable_shared_from_this<GenericDocumentSaveState> {
    std::shared_ptr<Client> client;
    std::shared_ptr<Lane> work;
    Completion<SaveResult> completion;
    const DocumentFileSpec* spec = nullptr;

    std::string id;
    std::string mutationId;
    std::string writerId;
    std::string baseUpdatedAt;
    std::uint64_t draftConnectionGeneration = 0;
    std::string nextUpdatedAt;
    Json baseSetFields = Json::object();
    std::optional<std::string> requestedName;
    DocumentIncomingEdits incomingEdits;
    std::optional<std::string> requestedTimelineDocRaw;
    std::optional<std::int64_t> requestedSchemaVersion;
    std::optional<Json> timelineOps;
    std::optional<std::string> requestedProjectId;
    std::string workflowSaveType;
    std::string workflowVersionDescription;
    std::string storedThumbnailAssetId;
    bool hasRequestedThumbnailAssetId = false;
    std::optional<std::string> requestedThumbnailAssetId;

    // Populated after loading the current row.
    std::string storedProjectIdRaw;
    std::string storedProjectId;
    std::string targetProjectIdRaw;
    std::string targetProjectId;
    bool movingProject = false;
    std::string storedName;
    std::string storedWriter;
    std::int64_t storedSchemaVersion = 0;
    std::int64_t effectiveSchemaVersion = 0;
    std::optional<Json> keepPrevious;
    std::optional<Json> keepWritten;
    ProjectFileData storedData;
    ProjectFileData currentData;
    bool contentMergedFromDisk = false;

    // Populated for folder-backed projects (target project).
    std::string resolvedProjectRowId;
    std::filesystem::path folderPath;
    std::string storedFilePath;
    std::string storedFileHash;
    std::string filePath;
    std::filesystem::path relKeyPath;
    std::optional<std::string> expectedFileHash;
    bool isFirstPublish = false;
    std::set<std::string> takenFileNamesLower;
    std::set<std::string> recordedPathsLower;
    int fileRetryCount = 0;

    // Old-project file removal when a Workflow moves between projects.
    bool removeOldFile = false;
    std::filesystem::path oldAbsFilePath;
    std::optional<std::string> oldExpectedFileHash;

    mutable std::mutex m_mutex;
    bool m_cancelled = false;
    std::uint64_t m_stepGen = 0;
    std::weak_ptr<nodetool::detail::TaskState> m_active;
    std::optional<std::stop_callback<std::function<void()>>> stopHook;

    std::uint64_t nextStep() {
        std::lock_guard lock(m_mutex);
        return ++m_stepGen;
    }

    void setActive(std::uint64_t step, std::weak_ptr<nodetool::detail::TaskState> next) {
        bool shouldCancel = false;
        {
            std::lock_guard lock(m_mutex);
            // Guard against synchronous/inline completion overwriting a newer step's live Op (P4-NEW1).
            if (step < m_stepGen) return;
            m_active = next;
            shouldCancel = m_cancelled;
        }
        if (shouldCancel) {
            if (auto state = next.lock()) state->cancel(false);
        }
    }

    void cancel() {
        std::weak_ptr<nodetool::detail::TaskState> cur;
        {
            std::lock_guard lock(m_mutex);
            m_cancelled = true;
            cur = m_active;
        }
        if (auto state = cur.lock()) state->cancel(false);
    }

    bool isCancelled() const {
        std::lock_guard lock(m_mutex);
        return m_cancelled || completion.stopToken().stop_requested();
    }

    bool hasContentEdit() const noexcept {
        return spec->kind == DocumentKind::Workflow ? incomingEdits.graphJson.has_value()
                                                    : incomingEdits.documentJson.has_value();
    }

    std::string currentRefSourceJson() const {
        if (spec->kind == DocumentKind::Workflow) return currentData.graphJson;
        if (spec->kind == DocumentKind::ImageDocument) {
            Json projected = Json::object();
            Json parsedDoc = Json::parse(currentData.documentJson, nullptr, false);
            projected["document"] = parsedDoc.is_discarded() ? Json(currentData.documentJson) : std::move(parsedDoc);
            const std::string effectiveThumb = hasRequestedThumbnailAssetId
                                                   ? requestedThumbnailAssetId.value_or(std::string())
                                                   : storedThumbnailAssetId;
            if (!effectiveThumb.empty()) {
                projected["thumbnail_asset_id"] = effectiveThumb;
            }
            return projected.dump();
        }
        return currentData.documentJson;
    }

    void start() {
        auto self = shared_from_this();
        const std::uint64_t step = nextStep();
        auto loadStep =
            client
                ->call("rows.get",
                       {{"kind", std::string(spec->wireName)},
                        {"id", id},
                        {"columns", readColumnsFor(*spec)}},
                       {}, {Priority::Interactive, {}})
                .forward([self](Result<Reply> loaded) { self->onRowLoaded(std::move(loaded)); });
        setActive(step, std::move(loadStep));
    }

    void onRowLoaded(Result<Reply> loaded) {
        if (isCancelled()) {
            completion.complete(nodetool::detail::cancelled());
            return;
        }
        if (!loaded) {
            completion.complete(std::move(loaded).error());
            return;
        }
        const Json currentRow = Json::parse(daemon::detail::textOf(loaded.value().payload), nullptr, false);
        if (currentRow.is_discarded() || currentRow.is_null()) {
            completion.complete(Error{Errc::NotFound, std::string(spec->notFoundMessage), {}});
            return;
        }
        if (!currentRow.is_object()) {
            completion.complete(
                Error{Errc::Corrupt, "rows.get " + std::string(spec->wireName) + " reply is not a JSON object", {}});
            return;
        }

        const std::string userId(client->userId());
        storedProjectIdRaw = jsonString(currentRow, "project_id");
        storedProjectId = answeredProject(userId, storedProjectIdRaw);
        const std::string storedUpdatedAt = jsonString(currentRow, "updated_at");
        storedName = jsonString(currentRow, "name");
        storedFilePath = jsonString(currentRow, "file_path");
        storedFileHash = jsonString(currentRow, "file_hash");
        storedWriter = jsonString(currentRow, "last_writer_instance");
        storedSchemaVersion = jsonInt64(currentRow, "schema_version").value_or(0);
        const std::int64_t storedRevision = jsonInt64(currentRow, "revision").value_or(1);

        storedData.id = id;
        if (spec->kind == DocumentKind::Workflow) {
            storedData.description = jsonString(currentRow, "description");
            storedData.tagsJson = jsonFieldAsText(currentRow, "tags", "[]");
            if (const auto rmIt = currentRow.find("run_mode"); rmIt != currentRow.end() && rmIt->is_string()) {
                storedData.runMode = rmIt->get<std::string>();
            }
            if (const auto stIt = currentRow.find("settings"); stIt != currentRow.end() && !stIt->is_null()) {
                storedData.settingsJson = stIt->is_string() ? stIt->get<std::string>() : stIt->dump();
            }
            storedData.graphJson = jsonFieldAsText(currentRow, "graph", R"({"nodes":[],"edges":[]})");
        } else {
            storedData.documentJson = jsonFieldAsText(currentRow, "document", "{}");
            if (spec->kind == DocumentKind::Application) {
                storedData.description = jsonString(currentRow, "description");
            } else if (spec->kind == DocumentKind::Timeline) {
                storedData.fps = jsonInt64(currentRow, "fps").value_or(30);
                storedData.width = jsonInt64(currentRow, "width").value_or(1920);
                storedData.height = jsonInt64(currentRow, "height").value_or(1080);
                storedData.durationMs = jsonInt64(currentRow, "duration_ms").value_or(0);
            } else if (spec->kind == DocumentKind::ImageDocument) {
                storedData.width = jsonInt64(currentRow, "width").value_or(1024);
                storedData.height = jsonInt64(currentRow, "height").value_or(1024);
                storedData.backgroundColor = jsonString(currentRow, "background_color", "#ffffff");
                if (const auto wfIt = currentRow.find("workflow_id"); wfIt != currentRow.end() && wfIt->is_string()) {
                    storedData.workflowId = wfIt->get<std::string>();
                }
                storedThumbnailAssetId = jsonString(currentRow, "thumbnail_asset_id");
            }
        }

        // If baseUpdatedAt differs from storedUpdatedAt, go straight to rows.write without staging:
        // a committed mutationId replays cleanly, while a real conflict returns Errc::Conflict.
        if (storedUpdatedAt != baseUpdatedAt) {
            targetProjectId = storedProjectId;
            targetProjectIdRaw = storedProjectIdRaw;
            currentData = storedData;
            submitWrite(baseSetFields, Json::array(), {}, false);
            return;
        }

        // Apply kind-specific domain rules once the row is loaded and matches baseUpdatedAt.
        if (spec->hasRevisionColumn) {
            baseSetFields["revision"] = storedRevision + 1;
        }

        if (spec->kind == DocumentKind::Application && incomingEdits.documentJson.has_value()) {
            if (auto ok = checkApplicationRecipePreserved(storedData.documentJson, *incomingEdits.documentJson); !ok) {
                completion.complete(ok.error());
                return;
            }
        }

        if (spec->kind == DocumentKind::Timeline) {
            if (requestedTimelineDocRaw.has_value()) {
                std::int64_t computedDuration = 0;
                auto merged = mergeTimelineDocumentForSave(storedData.documentJson, *requestedTimelineDocRaw,
                                                           &computedDuration);
                if (!merged) {
                    completion.complete(merged.error());
                    return;
                }
                incomingEdits.documentJson = std::move(merged).value();
                baseSetFields["document"] = *incomingEdits.documentJson;
                if (!incomingEdits.durationMs.has_value()) {
                    baseSetFields["duration_ms"] = computedDuration;
                }
                effectiveSchemaVersion = requestedSchemaVersion.value_or(kDocumentSchemaVersion);
                if (effectiveSchemaVersion < storedSchemaVersion) {
                    completion.complete(Error{
                        Errc::SchemaMismatch,
                        "This timeline was saved in schema version " + std::to_string(storedSchemaVersion) +
                            ", and the save is in version " + std::to_string(effectiveSchemaVersion) +
                            ". Update the app to save it.",
                        "schema_version"});
                    return;
                }
                baseSetFields["schema_version"] = effectiveSchemaVersion;
                baseSetFields["last_writer_instance"] = writerId;
                if (!storedWriter.empty() && storedWriter != writerId) {
                    keepPrevious = Json("other_writer");
                }
                keepWritten = Json("auto");
            } else {
                effectiveSchemaVersion = storedSchemaVersion;
            }
        } else if (spec->kind == DocumentKind::ImageDocument) {
            if (incomingEdits.documentJson.has_value()) {
                keepWritten = Json("auto");
            }
        } else if (spec->kind == DocumentKind::Workflow) {
            effectiveSchemaVersion = requestedSchemaVersion.value_or(kDocumentSchemaVersion);
            if (effectiveSchemaVersion < storedSchemaVersion) {
                completion.complete(Error{
                    Errc::SchemaMismatch,
                    "This workflow was saved in schema version " + std::to_string(storedSchemaVersion) +
                        ", and the save is in version " + std::to_string(effectiveSchemaVersion) +
                        ". Update the app to save it.",
                    "schema_version"});
                return;
            }
            baseSetFields["schema_version"] = effectiveSchemaVersion;
            baseSetFields["last_writer_instance"] = writerId;
            if (!storedWriter.empty() && storedWriter != writerId) {
                keepPrevious = Json("other_writer");
            }
            // W2-7: Workflow checkpoints & autosaves snapshot the WRITTEN row (matching
            // save_store.cpp:131-148), while `keepPrevious` preserves a different writer's prior row.
            if (workflowSaveType == "checkpoint") {
                if (!workflowVersionDescription.empty()) {
                    keepWritten = Json{{"label", workflowVersionDescription}};
                } else {
                    keepWritten = Json(true);
                }
            } else if (workflowSaveType == "autosave") {
                keepWritten = Json("auto");
            }
        }

        // Compute effective project target (Workflow supports moving project_id).
        if (spec->kind == DocumentKind::Workflow && requestedProjectId.has_value() &&
            *requestedProjectId != storedProjectIdRaw) {
            targetProjectIdRaw = *requestedProjectId;
            targetProjectId = answeredProject(userId, targetProjectIdRaw);
            movingProject = true;
            baseSetFields["project_id"] = targetProjectIdRaw;
        } else {
            targetProjectIdRaw = storedProjectIdRaw;
            targetProjectId = storedProjectId;
            movingProject = false;
        }

        // Compute currentData from storedData + incomingEdits.
        currentData = storedData;
        if (spec->kind == DocumentKind::Workflow) {
            if (incomingEdits.description.has_value()) currentData.description = *incomingEdits.description;
            if (incomingEdits.tagsJson.has_value()) currentData.tagsJson = *incomingEdits.tagsJson;
            if (incomingEdits.hasRunMode) currentData.runMode = incomingEdits.runMode;
            if (incomingEdits.hasSettings) currentData.settingsJson = incomingEdits.settingsJson;
            if (incomingEdits.graphJson.has_value()) currentData.graphJson = *incomingEdits.graphJson;
        } else {
            if (incomingEdits.documentJson.has_value()) currentData.documentJson = *incomingEdits.documentJson;
            if (spec->kind == DocumentKind::Application && incomingEdits.description.has_value()) {
                currentData.description = *incomingEdits.description;
            }
            if (spec->kind == DocumentKind::Timeline) {
                if (incomingEdits.fps.has_value()) currentData.fps = *incomingEdits.fps;
                if (incomingEdits.width.has_value()) currentData.width = *incomingEdits.width;
                if (incomingEdits.height.has_value()) currentData.height = *incomingEdits.height;
                if (incomingEdits.durationMs.has_value()) {
                    currentData.durationMs = *incomingEdits.durationMs;
                } else if (baseSetFields.contains("duration_ms") && baseSetFields["duration_ms"].is_number_integer()) {
                    currentData.durationMs = baseSetFields["duration_ms"].get<std::int64_t>();
                }
            } else if (spec->kind == DocumentKind::ImageDocument) {
                if (incomingEdits.width.has_value()) currentData.width = *incomingEdits.width;
                if (incomingEdits.height.has_value()) currentData.height = *incomingEdits.height;
                if (incomingEdits.backgroundColor.has_value()) currentData.backgroundColor = *incomingEdits.backgroundColor;
            }
        }

        if (!movingProject) {
            filePath = storedFilePath;
            if (!storedFileHash.empty()) expectedFileHash = storedFileHash;
        } else {
            // Moving projects allocates a fresh path in the destination project (or clears it if folderless).
            filePath.clear();
            expectedFileHash.reset();
        }

        // Resolve the target project first (verifying existence on Workflow project moves).
        auto self = shared_from_this();
        const std::uint64_t step = nextStep();
        auto projStep =
            client->call("rows.get", {{"kind", "project"}, {"id", targetProjectId}}, {}, {Priority::Interactive, {}})
                .forward([self](Result<Reply> projReply) { self->onTargetProjectLoaded(std::move(projReply)); });
        setActive(step, std::move(projStep));
    }

    static bool isLooseOrPersonalProject(std::string_view userId, std::string_view rawProjectId,
                                         std::string_view resolvedProjectId) {
        return rawProjectId.empty() || rawProjectId == "default" ||
               resolvedProjectId == "personal:" + std::string(userId);
    }

    void onTargetProjectLoaded(Result<Reply> projReply) {
        if (isCancelled()) {
            completion.complete(nodetool::detail::cancelled());
            return;
        }
        if (!projReply) {
            // N21: propagate project lookup failures rather than falling through to row-only save.
            completion.complete(std::move(projReply).error());
            return;
        }
        const Json proj = Json::parse(daemon::detail::textOf(projReply.value().payload), nullptr, false);
        if (proj.is_discarded()) {
            completion.complete(Error{Errc::Corrupt, "rows.get project reply is not valid JSON", {}});
            return;
        }
        if (proj.is_null()) {
            if (targetProjectId == "personal:" + std::string(client->userId())) {
                auto self = shared_from_this();
                const std::uint64_t step = nextStep();
                auto listStep =
                    client->call("rows.list", {{"kind", "project"}}, {}, {Priority::Interactive, {}})
                        .forward([self](Result<Reply> listReply) { self->onTargetProjectListLoaded(std::move(listReply)); });
                setActive(step, std::move(listStep));
                return;
            }
            if (movingProject && !isLooseOrPersonalProject(client->userId(), targetProjectIdRaw, targetProjectId)) {
                completion.complete(Error{Errc::NotFound, "Project not found", "project_id"});
                return;
            }
            finishProjectResolution(std::nullopt);
            return;
        }
        if (!proj.is_object()) {
            completion.complete(Error{Errc::Corrupt, "rows.get project reply is not a JSON object", {}});
            return;
        }
        if (movingProject) {
            if (const auto delIt = proj.find("deleted_at");
                delIt != proj.end() && delIt->is_string() && !delIt->get_ref<const std::string&>().empty()) {
                completion.complete(Error{Errc::NotFound, "Project not found", "project_id"});
                return;
            }
        }
        finishProjectResolution(proj);
    }

    void onTargetProjectListLoaded(Result<Reply> listReply) {
        if (isCancelled()) {
            completion.complete(nodetool::detail::cancelled());
            return;
        }
        if (!listReply) {
            completion.complete(std::move(listReply).error());
            return;
        }
        const Json body = Json::parse(daemon::detail::textOf(listReply.value().payload), nullptr, false);
        if (body.is_discarded()) {
            completion.complete(Error{Errc::Corrupt, "rows.list project reply is not valid JSON", {}});
            return;
        }
        const Json* rows = nullptr;
        if (body.is_array()) {
            rows = &body;
        } else if (body.is_object()) {
            for (const char* key : {"projects", "rows"}) {
                if (const auto it = body.find(key); it != body.end() && it->is_array()) {
                    rows = &*it;
                    break;
                }
            }
        }
        if (rows != nullptr) {
            for (const auto& item : *rows) {
                if (item.is_object() && jsonString(item, "kind") == "personal") {
                    finishProjectResolution(item);
                    return;
                }
            }
        }
        finishProjectResolution(std::nullopt);
    }

    static Result<std::optional<std::filesystem::path>> extractProjectFolder(const Json& proj) {
        if (const auto folderIt = proj.find("folder"); folderIt != proj.end() && folderIt->is_object()) {
            const Json& folder = *folderIt;
            const std::string rawPath = jsonString(folder, "path");
            if (rawPath.empty()) {
                return std::optional<std::filesystem::path>();
            }
            if (!folder.value("is_accessible", false)) {
                return Error{Errc::NotFound, "the folder of the project is not available: " + rawPath, "folder"};
            }
            if (!wire::pathFromUtf8(rawPath).is_absolute()) {
                return std::optional<std::filesystem::path>();
            }
            return std::optional<std::filesystem::path>(wire::pathFromUtf8(rawPath));
        }
        const std::string workspaceId = jsonString(proj, "workspace_id");
        if (!workspaceId.empty()) {
            return Error{Errc::NotFound, "the folder of the project is not available: workspace row missing",
                         "folder"};
        }
        return std::optional<std::filesystem::path>();
    }

    void finishProjectResolution(const std::optional<Json>& targetProj) {
        if (targetProj.has_value()) {
            auto extracted = extractProjectFolder(*targetProj);
            if (!extracted) {
                completion.complete(extracted.error());
                return;
            }
            if (extracted.value().has_value()) {
                resolvedProjectRowId = jsonString(*targetProj, "id");
                folderPath = std::move(*extracted.value());
            }
        }

        // If moving a Workflow that had a file in the old project, resolve the old project's folder
        // so we can remove the left-behind file atomically in the same `rows.write` batch.
        if (movingProject && !storedFilePath.empty() && safeRelativeKeyPath(storedFilePath).has_value()) {
            auto self = shared_from_this();
            const std::uint64_t step = nextStep();
            auto oldProjStep =
                client->call("rows.get", {{"kind", "project"}, {"id", storedProjectId}}, {}, {Priority::Interactive, {}})
                    .forward([self](Result<Reply> r) { self->onOldProjectLoaded(std::move(r)); });
            setActive(step, std::move(oldProjStep));
            return;
        }
        proceedAfterProjectLookup();
    }

    void onOldProjectLoaded(Result<Reply> projReply) {
        if (isCancelled()) {
            completion.complete(nodetool::detail::cancelled());
            return;
        }
        if (!projReply) {
            completion.complete(std::move(projReply).error());
            return;
        }
        const Json proj = Json::parse(daemon::detail::textOf(projReply.value().payload), nullptr, false);
        if (proj.is_discarded()) {
            completion.complete(Error{Errc::Corrupt, "rows.get old project reply is not valid JSON", {}});
            return;
        }
        if (proj.is_null() && storedProjectId == "personal:" + std::string(client->userId())) {
            auto self = shared_from_this();
            const std::uint64_t step = nextStep();
            auto listStep =
                client->call("rows.list", {{"kind", "project"}}, {}, {Priority::Interactive, {}})
                    .forward([self](Result<Reply> listReply) { self->onOldProjectListLoaded(std::move(listReply)); });
            setActive(step, std::move(listStep));
            return;
        }
        if (proj.is_object()) {
            handleResolvedOldProject(proj);
            return;
        }
        proceedAfterProjectLookup();
    }

    void onOldProjectListLoaded(Result<Reply> listReply) {
        if (isCancelled()) {
            completion.complete(nodetool::detail::cancelled());
            return;
        }
        if (!listReply) {
            completion.complete(std::move(listReply).error());
            return;
        }
        const Json body = Json::parse(daemon::detail::textOf(listReply.value().payload), nullptr, false);
        if (body.is_discarded()) {
            completion.complete(Error{Errc::Corrupt, "rows.list project reply is not valid JSON", {}});
            return;
        }
        const Json* rows = nullptr;
        if (body.is_array()) {
            rows = &body;
        } else if (body.is_object()) {
            for (const char* key : {"projects", "rows"}) {
                if (const auto it = body.find(key); it != body.end() && it->is_array()) {
                    rows = &*it;
                    break;
                }
            }
        }
        if (rows != nullptr) {
            for (const auto& item : *rows) {
                if (item.is_object() && jsonString(item, "kind") == "personal") {
                    handleResolvedOldProject(item);
                    return;
                }
            }
        }
        proceedAfterProjectLookup();
    }

    Result<Json> buildOldFileRemoveOp() const {
        if (!oldExpectedFileHash.has_value() || oldExpectedFileHash->empty()) {
            return Error{Errc::Conflict,
                         "cannot remove workflow file in source project without a known file hash baseline; "
                         "flush or reconcile before moving: " +
                             storedFilePath,
                         "file_hash",
                         true};
        }
        return Json{{"remove", wire::pathUtf8(oldAbsFilePath)}, {"expectHash", *oldExpectedFileHash}};
    }

    void handleResolvedOldProject(const Json& oldProj) {
        auto extracted = extractProjectFolder(oldProj);
        if (extracted && extracted.value().has_value()) {
            const auto oldRel = safeRelativeKeyPath(storedFilePath);
            if (oldRel.has_value()) {
                removeOldFile = true;
                oldAbsFilePath = *extracted.value() / *oldRel;
                if (!storedFileHash.empty()) oldExpectedFileHash = storedFileHash;
            }
        }
        proceedAfterProjectLookup();
    }

    void proceedAfterProjectLookup() {
        // Require a known publication baseline before relocating a workflow with an existing source file.
        if (removeOldFile) {
            if (auto checkedRm = buildOldFileRemoveOp(); !checkedRm) {
                completion.complete(std::move(checkedRm).error());
                return;
            }
        }

        // Folderless target project: submit row-only write (plus optional old-file removal on move).
        if (folderPath.empty()) {
            Json finalSet = baseSetFields;
            if (movingProject) {
                finalSet["file_path"] = nullptr;
                finalSet["file_hash"] = nullptr;
                finalSet["file_error"] = nullptr;
            }
            Json files = Json::array();
            if (removeOldFile) {
                auto rmOp = buildOldFileRemoveOp();
                if (!rmOp) {
                    completion.complete(std::move(rmOp).error());
                    return;
                }
                files.push_back(std::move(rmOp).value());
            }
            submitWrite(std::move(finalSet), std::move(files), {}, true);
            return;
        }

        const auto existingRel = safeRelativeKeyPath(filePath);
        if (existingRel.has_value()) {
            relKeyPath = *existingRel;
            isFirstPublish = false;
            stageAndPublish();
            return;
        }

        // First publication for a document with null/empty/invalid file_path in a folder-backed project.
        isFirstPublish = true;
        expectedFileHash.reset();
        if (client->supports(wire::capability::kSql)) {
            SqlQueryRequest query;
            const std::string userId(client->userId());
            const std::string table(spec->table);
            if (targetProjectId == "personal:" + userId) {
                if (!resolvedProjectRowId.empty() && resolvedProjectRowId != targetProjectId) {
                    query.sql = "SELECT file_path FROM " + table +
                                " WHERE user_id = ? AND id != ? AND file_path IS NOT NULL "
                                "AND (project_id = '' OR project_id = 'default' OR project_id = ? OR project_id = ?)";
                    query.params = Json::array({userId, id, targetProjectId, resolvedProjectRowId});
                } else {
                    query.sql = "SELECT file_path FROM " + table +
                                " WHERE user_id = ? AND id != ? AND file_path IS NOT NULL "
                                "AND (project_id = '' OR project_id = 'default' OR project_id = ?)";
                    query.params = Json::array({userId, id, targetProjectId});
                }
            } else {
                query.sql = "SELECT file_path FROM " + table +
                            " WHERE user_id = ? AND id != ? AND file_path IS NOT NULL AND project_id = ?";
                query.params = Json::array({userId, id, targetProjectId});
            }
            auto self = shared_from_this();
            const std::uint64_t step = nextStep();
            auto queryStep = client->sqlQuery(std::move(query), {Priority::Interactive, {}})
                                 .forward([self](Result<SqlQueryResult> res) {
                                     self->onRecordedPathsLoaded(std::move(res));
                                 });
            setActive(step, std::move(queryStep));
            return;
        }
        allocateFirstPathOnWorkLane();
    }

    void onRecordedPathsLoaded(Result<SqlQueryResult> res) {
        if (isCancelled()) {
            completion.complete(nodetool::detail::cancelled());
            return;
        }
        if (!res) {
            completion.complete(std::move(res).error());
            return;
        }
        recordedPathsLower.clear();
        for (const auto& row : res.value().rows) {
            if (!row.empty() && row[0].is_string()) {
                recordedPathsLower.insert(lowerAscii(row[0].get_ref<const std::string&>()));
            }
        }
        allocateFirstPathOnWorkLane();
    }

    void allocateFirstPathOnWorkLane() {
        auto self = shared_from_this();
        auto guard = std::make_shared<daemon::detail::QueuedWorkGuard<SaveResult>>(completion);
        auto queued = work->post(Priority::Interactive, [self, guard](std::stop_token stop) {
            if (stop.stop_requested() || self->isCancelled()) {
                guard->disarm();
                self->completion.complete(nodetool::detail::cancelled());
                return;
            }
            self->takenFileNamesLower.clear();
            std::error_code ec;
            const std::filesystem::path kindDir = self->folderPath / wire::pathFromUtf8(self->spec->directory);
            for (std::filesystem::directory_iterator it(kindDir, ec), end; !ec && it != end; it.increment(ec)) {
                self->takenFileNamesLower.insert(lowerAscii(wire::pathUtf8(it->path().filename())));
            }
            const std::string effectiveName = self->requestedName.value_or(self->storedName);
            auto allocated = allocateDocumentFilePath(self->spec->kind, effectiveName, self->takenFileNamesLower,
                                                      self->recordedPathsLower);
            if (!allocated) {
                guard->disarm();
                self->completion.complete(allocated.error());
                return;
            }
            const auto rel = safeRelativeKeyPath(allocated.value());
            if (!rel) {
                guard->disarm();
                self->completion.complete(Error{Errc::Invalid,
                                                "allocated project file path is not safe: " + allocated.value(),
                                                "file_path"});
                return;
            }
            self->filePath = std::move(allocated).value();
            self->relKeyPath = *rel;
            if (stop.stop_requested() || self->isCancelled()) {
                guard->disarm();
                self->completion.complete(nodetool::detail::cancelled());
                return;
            }
            guard->disarm();
            self->stageAndPublish();
        });
        if (!queued) {
            guard->disarm();
            completion.complete(queued.error());
        }
    }

    void stageAndPublish() {
        if (isCancelled()) {
            completion.complete(nodetool::detail::cancelled());
            return;
        }
        const std::string stageName = wire::pathUtf8(relKeyPath.filename());
        auto self = shared_from_this();
        const std::uint64_t step = nextStep();
        auto stageStep =
            client
                ->call("assets.stage",
                       {{"projectId", targetProjectId},
                        {"name", stageName.empty() ? std::string("document.json") : stageName},
                        {"contentType", std::string(spec->contentType)}},
                       {}, {Priority::Interactive, {}})
                .forward([self](Result<Reply> stageReply) mutable {
                    self->onStageAllocated(std::move(stageReply));
                });
        setActive(step, std::move(stageStep));
    }

    void applyMergedFieldsToSet(Json& finalSet) const {
        if (spec->kind == DocumentKind::Workflow) {
            if (hasContentEdit() || contentMergedFromDisk) {
                Json parsedGraph = Json::parse(currentData.graphJson, nullptr, false);
                if (!parsedGraph.is_discarded()) finalSet["graph"] = std::move(parsedGraph);
            }
            if (contentMergedFromDisk) {
                if (currentData.description.has_value()) finalSet["description"] = *currentData.description;
                Json parsedTags = Json::parse(currentData.tagsJson, nullptr, false);
                if (!parsedTags.is_discarded() && parsedTags.is_array()) finalSet["tags"] = std::move(parsedTags);
                finalSet["run_mode"] = currentData.runMode.has_value() ? Json(*currentData.runMode) : Json(nullptr);
                if (currentData.settingsJson.has_value() && !currentData.settingsJson->empty()) {
                    Json parsedSettings = Json::parse(*currentData.settingsJson, nullptr, false);
                    finalSet["settings"] = parsedSettings.is_discarded() ? Json(nullptr) : std::move(parsedSettings);
                } else {
                    finalSet["settings"] = nullptr;
                }
            }
            return;
        }
        if (hasContentEdit() || contentMergedFromDisk) {
            finalSet["document"] = currentData.documentJson;
        }
        if (contentMergedFromDisk) {
            if (spec->kind == DocumentKind::Application && currentData.description.has_value()) {
                finalSet["description"] = *currentData.description;
            } else if (spec->kind == DocumentKind::Timeline) {
                if (currentData.fps.has_value()) finalSet["fps"] = *currentData.fps;
                if (currentData.width.has_value()) finalSet["width"] = *currentData.width;
                if (currentData.height.has_value()) finalSet["height"] = *currentData.height;
                if (currentData.durationMs.has_value()) finalSet["duration_ms"] = *currentData.durationMs;
            } else if (spec->kind == DocumentKind::ImageDocument) {
                if (currentData.width.has_value()) finalSet["width"] = *currentData.width;
                if (currentData.height.has_value()) finalSet["height"] = *currentData.height;
                if (currentData.backgroundColor.has_value()) finalSet["background_color"] = *currentData.backgroundColor;
                finalSet["workflow_id"] =
                    currentData.workflowId.has_value() ? Json(*currentData.workflowId) : Json(nullptr);
            }
        }
    }

    void onStageAllocated(Result<Reply> stageReply) {
        if (isCancelled()) {
            if (stageReply) discardStageHandleQuietly(client, jsonString(stageReply.value().result, "handle"));
            completion.complete(nodetool::detail::cancelled());
            return;
        }
        if (!stageReply) {
            completion.complete(std::move(stageReply).error());
            return;
        }
        const Json& res = stageReply.value().result;
        const std::string handle = jsonString(res, "handle");
        const std::string stagePath = jsonString(res, "path");
        if (handle.empty() || stagePath.empty()) {
            completion.complete(Error{Errc::Corrupt, "assets.stage returned no handle or path", {}});
            return;
        }

        // N27 + sketch OpenRaster: run formatting (including libvips rendering/zip) and
        // staging file I/O on the document work lane, never on the client IO thread.
        struct StagePayload {
            std::shared_ptr<Client> client;
            std::string handle;
            std::string stagePath;
        };
        auto payload = std::make_shared<StagePayload>(StagePayload{client, handle, stagePath});
        auto self = shared_from_this();
        auto guard = std::make_shared<daemon::detail::QueuedWorkGuard<SaveResult>>(
            completion, [payload]() { discardStageHandleQuietly(payload->client, payload->handle); });
        auto queued = work->post(Priority::Interactive, [self, guard, payload](std::stop_token stop) {
            if (stop.stop_requested() || self->isCancelled()) {
                guard->disarm();
                discardStageHandleQuietly(self->client, payload->handle);
                self->completion.complete(nodetool::detail::cancelled());
                return;
            }
            auto formatted = formatDocumentProjectFile(self->spec->kind, self->currentData);
            if (!formatted) {
                guard->disarm();
                discardStageHandleQuietly(self->client, payload->handle);
                self->completion.complete(formatted.error());
                return;
            }
            const std::string& fileText = formatted.value();
            {
                std::ofstream outFile(wire::pathFromUtf8(payload->stagePath), std::ios::binary | std::ios::trunc);
                outFile.write(fileText.data(), static_cast<std::streamsize>(fileText.size()));
                outFile.flush();
                if (!outFile.good()) {
                    guard->disarm();
                    discardStageHandleQuietly(self->client, payload->handle);
                    self->completion.complete(
                        Error{Errc::Internal, "failed to write staged project file", payload->stagePath});
                    return;
                }
            }
            const std::string newHash = wire::sha256Hex(fileText);

            // Re-check cancellation after blocking staging I/O before submitting rows.write (N27).
            if (stop.stop_requested() || self->isCancelled()) {
                guard->disarm();
                discardStageHandleQuietly(self->client, payload->handle);
                self->completion.complete(nodetool::detail::cancelled());
                return;
            }

            Json finalSet = self->baseSetFields;
            self->applyMergedFieldsToSet(finalSet);
            finalSet["file_path"] = self->filePath;
            finalSet["file_hash"] = newHash;
            finalSet["file_error"] = nullptr;

            Json files = Json::array();
            if (self->removeOldFile) {
                auto rmOp = self->buildOldFileRemoveOp();
                if (!rmOp) {
                    guard->disarm();
                    discardStageHandleQuietly(self->client, payload->handle);
                    self->completion.complete(std::move(rmOp).error());
                    return;
                }
                files.push_back(std::move(rmOp).value());
            }
            const std::filesystem::path absTarget = self->folderPath / self->relKeyPath;
            files.push_back({
                {"publish", wire::pathUtf8(absTarget)},
                {"staged", payload->handle},
                {"expectHash",
                 (self->expectedFileHash.has_value() && !self->expectedFileHash->empty())
                     ? Json(*self->expectedFileHash)
                     : Json(nullptr)},
            });
            guard->disarm();
            self->submitWrite(std::move(finalSet), std::move(files), payload->handle, true);
        });
        if (!queued) {
            guard->disarm();
            discardStageHandleQuietly(client, payload->handle);
            completion.complete(queued.error());
        }
    }

    void submitWrite(Json finalSet, Json files, std::string stagedHandle, bool includeRefOps) {
        if (isCancelled()) {
            discardStageHandleQuietly(client, std::move(stagedHandle));
            completion.complete(nodetool::detail::cancelled());
            return;
        }
        Json patchOp = {{"patch", std::string(spec->wireName)},
                        {"id", id},
                        {"expect", {{"updated_at", baseUpdatedAt}}},
                        {"set", std::move(finalSet)}};
        if (keepPrevious.has_value()) {
            patchOp["keepPrevious"] = *keepPrevious;
        }
        if (keepWritten.has_value()) {
            patchOp["keepWritten"] = *keepWritten;
        }

        RowsWriteRequest writeReq;
        writeReq.mutationId = mutationId;
        writeReq.writerId = writerId;
        writeReq.ops = Json::array({std::move(patchOp)});
        if (includeRefOps) {
            appendDocumentRefOps(writeReq.ops, spec->refDocumentType, id, currentRefSourceJson(), nextUpdatedAt);
        }
        writeReq.files = std::move(files);

        Json rev = {{"updatedAt", nextUpdatedAt}};
        if (spec->hasSchemaVersion && effectiveSchemaVersion > 0) {
            rev["schemaVersion"] = effectiveSchemaVersion;
        }
        Json event = {{"kind", std::string(spec->wireName)},
                      {"id", id},
                      {"projectId", targetProjectId},
                      {"change", "updated"},
                      {"revision", std::move(rev)}};
        if (timelineOps.has_value()) {
            event["ops"] = *timelineOps;
        }
        writeReq.events = Json::array({std::move(event)});

        auto self = shared_from_this();
        CallOptions writeOptions;
        writeOptions.priority = Priority::Interactive;
        if (draftConnectionGeneration != 0) { writeOptions.connectionGeneration = draftConnectionGeneration; }
        writeOptions.requireCapabilities = {
            std::string(wire::capability::kStoreGeneric),
            std::string(wire::capability::kRowsReplaceRefs),
        };
        const std::uint64_t step = nextStep();
        auto writeOp = rowsWrite(*client, std::move(writeReq), std::move(writeOptions))
                           .forward([self, stagedHandle = std::move(stagedHandle)](Result<RowsWriteReply> reply) mutable {
                               self->onWriteReply(std::move(reply), std::move(stagedHandle));
                           });
        setActive(step, std::move(writeOp));
    }

    void onWriteReply(Result<RowsWriteReply> reply, std::string stagedHandle) {
        if (!reply) {
            discardStageHandleQuietly(client, std::move(stagedHandle));
            const Error err = reply.error();
            const auto fileChanged = parseFileChangedError(err);
            if (!fileChanged || (folderPath.empty() && !removeOldFile)) {
                completion.complete(err);
                return;
            }
            const bool isOldFileConflict =
                removeOldFile && fileChanged->path == wire::pathUtf8(oldAbsFilePath);
            // A recorded file_path with a missing file_hash means the row is dirty (pending live flush)
            // or unreconciled. Never treat an existing file on disk as a newer external edit against
            // dirty DB state, or a metadata-only save would revert committed live edits.
            if (!isOldFileConflict && !isFirstPublish && storedFileHash.empty() &&
                fileChanged->actualHash.has_value()) {
                completion.complete(Error{Errc::Conflict,
                                          std::string(spec->wireName) +
                                              " has unflushed live edits or no recorded file hash baseline; "
                                              "flush or retry save (" +
                                              filePath + ")",
                                          err.subject,
                                          true});
                return;
            }
            if (fileRetryCount >= kMaxFileChangedRetries) {
                completion.complete(Error{Errc::Conflict,
                                          std::string(spec->wireName) + " file on disk changed repeatedly during save: " +
                                              filePath,
                                          err.subject});
                return;
            }
            ++fileRetryCount;
            handleFileChangedOnWorkLane(*fileChanged, err);
            return;
        }
        const RowsWriteReply& val = reply.value();
        if (!val.results.is_array() || val.results.empty() || !val.results[0].is_object()) {
            completion.complete(
                Error{Errc::Corrupt, "rows.write " + std::string(spec->wireName) + " reply has no row", {}});
            return;
        }
        const Json& row = val.results[0];
        const std::string updatedAt = jsonString(row, "updated_at");
        if (updatedAt.empty()) {
            completion.complete(
                Error{Errc::Corrupt, "rows.write " + std::string(spec->wireName) + " reply has no updated_at", {}});
            return;
        }
        const std::string rowProject = answeredProject(client->userId(), jsonString(row, "project_id", targetProjectId));
        int outSchemaVersion = 0;
        if (spec->hasSchemaVersion) {
            outSchemaVersion = static_cast<int>(jsonInt64(row, "schema_version").value_or(effectiveSchemaVersion));
        }
        completion.complete(SaveResult{Revision{updatedAt, outSchemaVersion}, rowProject, val.replayed});
    }

    // N22 / T5: Reload, validate, 3-way merge external edits (or re-allocate colliding first-publish path)
    // on the document work lane, then retry against the observed hash.
    void handleFileChangedOnWorkLane(FileChangedInfo info, Error originalErr) {
        auto self = shared_from_this();
        auto guard = std::make_shared<daemon::detail::QueuedWorkGuard<SaveResult>>(completion);
        auto queued = work->post(Priority::Interactive,
                                 [self, guard, info = std::move(info), originalErr = std::move(originalErr)](
                                     std::stop_token stop) {
            if (stop.stop_requested() || self->isCancelled()) {
                guard->disarm();
                self->completion.complete(nodetool::detail::cancelled());
                return;
            }

            // Handle file_changed on old-project file removal during Workflow move.
            if (self->removeOldFile && info.path == wire::pathUtf8(self->oldAbsFilePath)) {
                if (!info.actualHash.has_value()) {
                    // Old file is already absent on disk; skip removal and retry.
                    self->removeOldFile = false;
                    self->oldExpectedFileHash.reset();
                    guard->disarm();
                    if (self->folderPath.empty()) {
                        Json finalSet = self->baseSetFields;
                        finalSet["file_path"] = nullptr;
                        finalSet["file_hash"] = nullptr;
                        finalSet["file_error"] = nullptr;
                        self->submitWrite(std::move(finalSet), Json::array(), {}, true);
                    } else {
                        self->stageAndPublish();
                    }
                    return;
                }
                guard->disarm();
                self->completion.complete(Error{Errc::Conflict,
                                                "cannot remove externally modified workflow file in source project: " +
                                                    self->storedFilePath,
                                                originalErr.subject});
                return;
            }

            // First-publish filename collision: pick the next free suffix and retry.
            if (self->isFirstPublish && info.actualHash.has_value()) {
                self->takenFileNamesLower.insert(lowerAscii(wire::pathUtf8(self->relKeyPath.filename())));
                const std::string effectiveName = self->requestedName.value_or(self->storedName);
                auto allocated = allocateDocumentFilePath(self->spec->kind, effectiveName, self->takenFileNamesLower,
                                                          self->recordedPathsLower);
                if (!allocated) {
                    guard->disarm();
                    self->completion.complete(allocated.error());
                    return;
                }
                const auto rel = safeRelativeKeyPath(allocated.value());
                if (!rel) {
                    guard->disarm();
                    self->completion.complete(Error{Errc::Invalid,
                                                    "allocated project file path is not safe: " + allocated.value(),
                                                    "file_path"});
                    return;
                }
                self->filePath = std::move(allocated).value();
                self->relKeyPath = *rel;
                self->expectedFileHash.reset();
                if (stop.stop_requested() || self->isCancelled()) {
                    guard->disarm();
                    self->completion.complete(nodetool::detail::cancelled());
                    return;
                }
                guard->disarm();
                self->stageAndPublish();
                return;
            }

            // Existing file was deleted on disk: republish with expectHash: null.
            if (!info.actualHash.has_value()) {
                self->expectedFileHash.reset();
                if (stop.stop_requested() || self->isCancelled()) {
                    guard->disarm();
                    self->completion.complete(nodetool::detail::cancelled());
                    return;
                }
                guard->disarm();
                self->stageAndPublish();
                return;
            }

            // Defensive check: never merge an existing disk file when the row had no published hash baseline.
            if (self->storedFileHash.empty()) {
                guard->disarm();
                self->completion.complete(Error{Errc::Conflict,
                                                std::string(self->spec->wireName) +
                                                    " has unflushed live edits or no recorded file hash baseline; "
                                                    "flush or retry save (" +
                                                    self->filePath + ")",
                                                originalErr.subject,
                                                true});
                return;
            }

            // Read the externally edited file from disk and hash the exact bytes we inspect.
            const std::filesystem::path absTarget = self->folderPath / self->relKeyPath;
            std::string diskBytes;
            {
                std::ifstream in(absTarget, std::ios::binary);
                if (!in) {
                    guard->disarm();
                    self->completion.complete(Error{Errc::Conflict,
                                                    "cannot read externally modified project file: " + self->filePath,
                                                    originalErr.subject});
                    return;
                }
                std::ostringstream ss;
                ss << in.rdbuf();
                if (in.bad()) {
                    guard->disarm();
                    self->completion.complete(Error{Errc::Conflict,
                                                    "failed reading externally modified project file: " + self->filePath,
                                                    originalErr.subject});
                    return;
                }
                diskBytes = ss.str();
            }
            const std::string observedHash = wire::sha256Hex(diskBytes);

            auto parsed = parseAndValidateDocumentProjectFile(self->spec->kind, diskBytes, self->id);
            if (!parsed) {
                guard->disarm();
                self->completion.complete(Error{Errc::Conflict,
                                                parsed.error().message + " (" + self->filePath + ")",
                                                originalErr.subject});
                return;
            }

            auto merged =
                mergeDocumentProjectFile(self->spec->kind, self->storedData, parsed.value(), self->incomingEdits);
            if (!merged) {
                guard->disarm();
                self->completion.complete(Error{merged.error().code,
                                                merged.error().message + " (" + self->filePath + ")",
                                                originalErr.subject});
                return;
            }
            if (!merged.value().merged) {
                std::string fields;
                for (std::size_t i = 0; i < merged.value().conflicts.size(); ++i) {
                    if (i > 0) fields += ", ";
                    fields += merged.value().conflicts[i];
                }
                guard->disarm();
                self->completion.complete(Error{Errc::Conflict,
                                                "cannot merge external edits to " + self->filePath +
                                                    " (conflicting fields: " + fields + ")",
                                                originalErr.subject});
                return;
            }

            // For NodeTool OpenRaster files (identified by a recorded document id), distinguish
            // an explicitly cleared `"workflow_id": null` from an omitted field or third-party ORA.
            if (self->spec->kind == DocumentKind::ImageDocument && !parsed.value().workflowId.has_value() &&
                !parsed.value().id.empty()) {
                if (auto decodedSketch = decodeSketchProjectFile(diskBytes)) {
                    const Json decodedJson = Json::parse(decodedSketch.value(), nullptr, false);
                    if (decodedJson.is_object() && decodedJson.contains("workflow_id") &&
                        decodedJson["workflow_id"].is_null()) {
                        merged.value().data.workflowId.reset();
                    }
                }
            }

            self->currentData = std::move(merged.value().data);
            self->contentMergedFromDisk = true;
            self->expectedFileHash = observedHash;
            if (stop.stop_requested() || self->isCancelled()) {
                guard->disarm();
                self->completion.complete(nodetool::detail::cancelled());
                return;
            }
            guard->disarm();
            self->stageAndPublish();
        });
        if (!queued) {
            guard->disarm();
            completion.complete(queued.error());
        }
    }
};

Result<void> populateWorkflowRequest(const Ordered& sent, const SaveOptions& options,
                                     GenericDocumentSaveState& state) {
    if (!options.saveType.empty() && options.saveType != "autosave" && options.saveType != "checkpoint") {
        return Error{Errc::Invalid, "saveType is autosave, checkpoint or empty", "options"};
    }
    state.workflowSaveType = options.saveType;
    state.workflowVersionDescription = options.description;

    if (const auto verIt = sent.find("version"); verIt != sent.end() && !verIt->is_null()) {
        if (!verIt->is_object()) {
            return Error{Errc::Invalid, "version must be an object", "version"};
        }
        std::string st;
        if (const auto t = verIt->find("saveType"); t != verIt->end() && t->is_string()) st = t->get<std::string>();
        if (st != "autosave" && st != "checkpoint") {
            return Error{Errc::Invalid, "version.saveType must be autosave or checkpoint", "version"};
        }
        const auto keep = verIt->find("maxAutosaves");
        if (keep == verIt->end() || !keep->is_number_integer()) {
            return Error{Errc::Invalid, "version.maxAutosaves must be an integer", "version"};
        }
        if (state.workflowSaveType.empty()) {
            state.workflowSaveType = st;
            if (const auto d = verIt->find("description"); d != verIt->end() && d->is_string()) {
                state.workflowVersionDescription = d->get<std::string>();
            }
        }
    }

    if (const auto accIt = sent.find("access"); accIt != sent.end() && !accIt->is_null()) {
        if (!accIt->is_string() ||
            (accIt->get_ref<const std::string&>() != "public" && accIt->get_ref<const std::string&>() != "private")) {
            return Error{Errc::Invalid, "access must be public or private", "access"};
        }
        state.baseSetFields["access"] = accIt->get<std::string>();
    }

    if (const auto projIt = sent.find("project_id"); projIt != sent.end() && !projIt->is_null()) {
        if (!projIt->is_string()) {
            return Error{Errc::Invalid, "project_id must be a string", "project_id"};
        }
        state.requestedProjectId = projIt->get<std::string>();
    }

    if (const auto svIt = sent.find("schemaVersion"); svIt != sent.end() && !svIt->is_null()) {
        if (!svIt->is_number_integer()) {
            return Error{Errc::Invalid, "schemaVersion must be an integer", "schemaVersion"};
        }
        const std::int64_t sv = svIt->get<std::int64_t>();
        if (sv > kDocumentSchemaVersion) {
            return Error{Errc::Invalid,
                         "This client writes workflow schema version " + std::to_string(kDocumentSchemaVersion) +
                             ", not " + std::to_string(sv),
                         "schemaVersion"};
        }
        state.requestedSchemaVersion = sv;
    }

    enum class Shape : std::uint8_t { Text, JsonValue, Boolean };
    struct Field {
        std::string_view key;
        Shape shape;
        bool nullable;
    };
    static constexpr std::array<Field, 15> kWorkflowFields{{
        {"name", Shape::Text, false},
        {"tool_name", Shape::Text, true},
        {"description", Shape::Text, false},
        {"tags", Shape::JsonValue, false},
        {"thumbnail", Shape::Text, true},
        {"thumbnail_url", Shape::Text, true},
        {"graph", Shape::JsonValue, false},
        {"settings", Shape::JsonValue, true},
        {"package_name", Shape::Text, true},
        {"path", Shape::Text, true},
        {"run_mode", Shape::Text, true},
        {"workspace_id", Shape::Text, true},
        {"html_app", Shape::Text, true},
        {"app_doc", Shape::JsonValue, true},
        {"receive_clipboard", Shape::Boolean, true},
    }};

    for (const Field& f : kWorkflowFields) {
        const auto it = sent.find(std::string(f.key));
        if (it == sent.end()) continue;
        if (it->is_null()) {
            if (!f.nullable) {
                return Error{Errc::Invalid, std::string(f.key) + " must not be null", std::string(f.key)};
            }
            state.baseSetFields[std::string(f.key)] = nullptr;
            if (f.key == "run_mode") {
                state.incomingEdits.hasRunMode = true;
                state.incomingEdits.runMode = std::nullopt;
            } else if (f.key == "settings") {
                state.incomingEdits.hasSettings = true;
                state.incomingEdits.settingsJson = std::nullopt;
            }
            continue;
        }
        switch (f.shape) {
        case Shape::Text:
            if (!it->is_string()) {
                return Error{Errc::Invalid, std::string(f.key) + " must be a string", std::string(f.key)};
            }
            state.baseSetFields[std::string(f.key)] = it->get<std::string>();
            if (f.key == "name") state.requestedName = it->get<std::string>();
            else if (f.key == "description") state.incomingEdits.description = it->get<std::string>();
            else if (f.key == "run_mode") {
                state.incomingEdits.hasRunMode = true;
                state.incomingEdits.runMode = it->get<std::string>();
            }
            break;
        case Shape::Boolean:
            if (!it->is_boolean()) {
                return Error{Errc::Invalid, std::string(f.key) + " must be a boolean", std::string(f.key)};
            }
            state.baseSetFields[std::string(f.key)] = it->get<bool>();
            break;
        case Shape::JsonValue:
            if (!it->is_structured()) {
                return Error{Errc::Invalid, std::string(f.key) + " must be an object or a list", std::string(f.key)};
            }
            // JsonText columns on nodetool_workflows take structured JSON values in `rows.write`.
            state.baseSetFields[std::string(f.key)] = Json(*it);
            if (f.key == "graph") state.incomingEdits.graphJson = it->dump();
            else if (f.key == "tags") state.incomingEdits.tagsJson = it->dump();
            else if (f.key == "settings") {
                state.incomingEdits.hasSettings = true;
                state.incomingEdits.settingsJson = it->dump();
            }
            break;
        }
    }
    return {};
}

Op<SaveResult> saveDocumentViaRowsWrite(const std::shared_ptr<Client>& client, const std::shared_ptr<Lane>& work,
                                        SaveRequest request) {
    const DocumentFileSpec* spec = documentFileSpec(request.kind);
    if (spec == nullptr) {
        return daemon::detail::failedOp<SaveResult>(
            Error{Errc::Unsupported, "document kind has no native project file codec", "kind"});
    }
    if (auto valid = validateSaveRequest(request); !valid) {
        return daemon::detail::failedOp<SaveResult>(std::move(valid).error());
    }
    if (!work) {
        return daemon::detail::failedOp<SaveResult>(Error{Errc::Internal, "document work lane is missing", {}});
    }
    const std::string rawBody = daemon::detail::textOf(request.body);
    const Ordered sent = Ordered::parse(rawBody, nullptr, false);
    if (sent.is_discarded() || !sent.is_object()) {
        return daemon::detail::failedOp<SaveResult>(Error{Errc::Invalid, "save body is not a JSON object", "body"});
    }

    auto state = std::make_shared<GenericDocumentSaveState>();
    state->client = client;
    state->work = work;
    state->spec = spec;
    state->id = std::move(request.id);
    state->mutationId = std::move(request.mutationId);
    const std::string rawInstance =
        !request.editingInstance.empty() ? std::move(request.editingInstance) : std::string(client->instanceId());
    state->writerId = spec->hasWriter ? (std::string(client->userId()) + ":" + rawInstance) : rawInstance;
    state->baseUpdatedAt = std::move(request.base.updatedAt);
    state->draftConnectionGeneration = request.draftConnectionGeneration;
    state->nextUpdatedAt = nextIsoAfter(state->baseUpdatedAt);
    state->baseSetFields["updated_at"] = state->nextUpdatedAt;

    switch (spec->kind) {
    case DocumentKind::Script: {
        if (const auto it = sent.find("name"); it != sent.end() && it->is_string()) {
            state->requestedName = it->get<std::string>();
            state->baseSetFields["name"] = *state->requestedName;
        }
        if (const auto it = sent.find("document"); it != sent.end() && it->is_object()) {
            state->incomingEdits.documentJson = it->dump();
            state->baseSetFields["document"] = *state->incomingEdits.documentJson;
        }
        if (const auto it = sent.find("timelineId"); it != sent.end()) {
            state->baseSetFields["timeline_id"] = it->is_null() ? Json(nullptr) : Json(it->get<std::string>());
        }
        if (const auto it = sent.find("storyboardId"); it != sent.end()) {
            state->baseSetFields["storyboard_id"] = it->is_null() ? Json(nullptr) : Json(it->get<std::string>());
        }
        break;
    }
    case DocumentKind::Storyboard: {
        if (const auto it = sent.find("name"); it != sent.end() && it->is_string()) {
            state->requestedName = it->get<std::string>();
            state->baseSetFields["name"] = *state->requestedName;
        }
        if (const auto it = sent.find("document"); it != sent.end() && it->is_object()) {
            state->incomingEdits.documentJson = it->dump();
            state->baseSetFields["document"] = *state->incomingEdits.documentJson;
        }
        if (const auto it = sent.find("timelineId"); it != sent.end()) {
            state->baseSetFields["timeline_id"] = it->is_null() ? Json(nullptr) : Json(it->get<std::string>());
        }
        break;
    }
    case DocumentKind::JsScript: {
        if (const auto it = sent.find("name"); it != sent.end() && it->is_string()) {
            state->requestedName = it->get<std::string>();
            state->baseSetFields["name"] = *state->requestedName;
        }
        if (const auto it = sent.find("document"); it != sent.end() && it->is_object()) {
            state->incomingEdits.documentJson = it->dump();
            state->baseSetFields["document"] = *state->incomingEdits.documentJson;
        }
        break;
    }
    case DocumentKind::Application: {
        if (const auto it = sent.find("name"); it != sent.end() && it->is_string()) {
            state->requestedName = it->get<std::string>();
            state->baseSetFields["name"] = *state->requestedName;
        }
        if (const auto it = sent.find("description"); it != sent.end() && it->is_string()) {
            state->incomingEdits.description = it->get<std::string>();
            state->baseSetFields["description"] = *state->incomingEdits.description;
        }
        if (const auto it = sent.find("document"); it != sent.end() && it->is_object()) {
            state->incomingEdits.documentJson = it->dump();
            state->baseSetFields["document"] = *state->incomingEdits.documentJson;
        }
        break;
    }
    case DocumentKind::Timeline: {
        if (const auto opsIt = sent.find("ops"); opsIt != sent.end()) {
            auto ops = validateTimelineOpsJson(opsIt->dump());
            if (!ops) return daemon::detail::failedOp<SaveResult>(std::move(ops).error());
            if (ops.value().has_value()) {
                Json parsedOps = Json::parse(*ops.value(), nullptr, false);
                if (!parsedOps.is_discarded()) state->timelineOps = std::move(parsedOps);
            }
        }
        if (const auto svIt = sent.find("schemaVersion"); svIt != sent.end() && !svIt->is_null()) {
            if (!svIt->is_number_integer()) {
                return daemon::detail::failedOp<SaveResult>(
                    Error{Errc::Invalid, "schemaVersion must be an integer", "schemaVersion"});
            }
            const std::int64_t sv = svIt->get<std::int64_t>();
            if (sv > kDocumentSchemaVersion) {
                return daemon::detail::failedOp<SaveResult>(
                    Error{Errc::Invalid,
                          "This client writes timeline schema version " + std::to_string(kDocumentSchemaVersion) +
                              ", not " + std::to_string(sv),
                          "schemaVersion"});
            }
            state->requestedSchemaVersion = sv;
        }
        if (const auto it = sent.find("name"); it != sent.end() && it->is_string()) {
            state->requestedName = it->get<std::string>();
            state->baseSetFields["name"] = *state->requestedName;
        }
        if (const auto it = sent.find("fps"); it != sent.end() && it->is_number()) {
            if (const auto v = orderedInt64(*it)) {
                state->incomingEdits.fps = *v;
                state->baseSetFields["fps"] = *v;
            }
        }
        if (const auto it = sent.find("width"); it != sent.end() && it->is_number()) {
            if (const auto v = orderedInt64(*it)) {
                state->incomingEdits.width = *v;
                state->baseSetFields["width"] = *v;
            }
        }
        if (const auto it = sent.find("height"); it != sent.end() && it->is_number()) {
            if (const auto v = orderedInt64(*it)) {
                state->incomingEdits.height = *v;
                state->baseSetFields["height"] = *v;
            }
        }
        if (const auto it = sent.find("durationMs"); it != sent.end() && it->is_number()) {
            if (const auto v = orderedInt64(*it)) {
                state->incomingEdits.durationMs = *v;
                state->baseSetFields["duration_ms"] = *v;
            }
        }
        if (const auto it = sent.find("document"); it != sent.end() && it->is_object()) {
            state->requestedTimelineDocRaw = it->dump();
        }
        break;
    }
    case DocumentKind::Workflow: {
        if (auto ok = populateWorkflowRequest(sent, request.options, *state); !ok) {
            return daemon::detail::failedOp<SaveResult>(std::move(ok).error());
        }
        break;
    }
    case DocumentKind::ImageDocument: {
        if (const auto it = sent.find("name"); it != sent.end() && it->is_string()) {
            state->requestedName = it->get<std::string>();
            state->baseSetFields["name"] = *state->requestedName;
        }
        if (const auto it = sent.find("width"); it != sent.end() && it->is_number()) {
            if (const auto v = orderedInt64(*it)) {
                state->incomingEdits.width = *v;
                state->baseSetFields["width"] = *v;
            }
        }
        if (const auto it = sent.find("height"); it != sent.end() && it->is_number()) {
            if (const auto v = orderedInt64(*it)) {
                state->incomingEdits.height = *v;
                state->baseSetFields["height"] = *v;
            }
        }
        if (const auto it = sent.find("backgroundColor"); it != sent.end() && it->is_string()) {
            state->incomingEdits.backgroundColor = it->get<std::string>();
            state->baseSetFields["background_color"] = *state->incomingEdits.backgroundColor;
        }
        if (const auto it = sent.find("thumbnailAssetId"); it != sent.end()) {
            state->hasRequestedThumbnailAssetId = true;
            if (it->is_null()) {
                state->requestedThumbnailAssetId.reset();
                state->baseSetFields["thumbnail_asset_id"] = nullptr;
            } else if (it->is_string()) {
                state->requestedThumbnailAssetId = it->get<std::string>();
                state->baseSetFields["thumbnail_asset_id"] = *state->requestedThumbnailAssetId;
            }
        }
        if (const auto it = sent.find("document"); it != sent.end() && it->is_object()) {
            state->incomingEdits.documentJson = it->dump();
            state->baseSetFields["document"] = *state->incomingEdits.documentJson;
        }
        break;
    }
    }

    auto out = state->completion.operation();
    std::weak_ptr<GenericDocumentSaveState> weakState = state;
    state->stopHook.emplace(state->completion.stopToken(), std::function<void()>([weakState] {
        if (auto live = weakState.lock()) live->cancel();
    }));
    state->start();
    return out;
}

std::optional<DocumentKind> kindFromName(std::string_view name) noexcept {
    return documents::documentKindFromName(name);
}

bool has(const std::vector<DocumentKind>& kinds, DocumentKind kind) {
    return std::find(kinds.begin(), kinds.end(), kind) != kinds.end();
}

// Thread-safe. m_mutex guards m_grants, the one mutable field. The watcher
// table, the subscriptions and the cursors live in the Client (11.2).
namespace {

LiveHistorySummary parseLiveHistory(const Json& obj) {
    LiveHistorySummary out;
    if (!obj.is_object()) return out;
    out.canUndo = obj.value("canUndo", false);
    out.canRedo = obj.value("canRedo", false);
    out.undoLabel = jsonString(obj, "undoLabel");
    out.redoLabel = jsonString(obj, "redoLabel");
    out.undoDepth = jsonInt64(obj, "undoDepth").value_or(0);
    out.redoDepth = jsonInt64(obj, "redoDepth").value_or(0);
    out.topUndoSeq = jsonInt64(obj, "topUndoSeq");
    out.topRedoSeq = jsonInt64(obj, "topRedoSeq");
    out.topUndoMutationId = jsonString(obj, "topUndoMutationId");
    out.topRedoMutationId = jsonString(obj, "topRedoMutationId");
    return out;
}

void applyProjectScope(Json& params, const std::string& projectId) {
    if (!projectId.empty()) {
        params["scope"] = Json{{"projects", Json::array({projectId})}};
    }
}

Result<LiveMutationOutcome> parseLiveMutation(const Json& obj) {
    if (!obj.is_object()) {
        return Error{Errc::Corrupt, "daemon live mutation reply is not a JSON object", {}};
    }
    LiveMutationOutcome out;
    out.kind = jsonString(obj, "kind");
    out.id = jsonString(obj, "id");
    const auto baseRev = jsonInt64(obj, "baseRevision");
    const auto rev = jsonInt64(obj, "revision");
    if (out.kind.empty() || out.id.empty() || !baseRev || *baseRev < 0 || !rev || *rev < 0) {
        return Error{Errc::Corrupt, "daemon live mutation reply is missing required kind, id, or revision fields", {}};
    }
    out.baseRevision = *baseRev;
    out.revision = *rev;
    out.rebasedFrom = jsonInt64(obj, "rebasedFrom");
    out.updatedAt = jsonString(obj, "updatedAt");
    if (const auto it = obj.find("delta"); it != obj.end() && !it->is_null()) {
        out.deltaJson = it->is_string() ? it->get<std::string>() : it->dump();
    }
    out.deltaOmitted = obj.value("deltaOmitted", false);
    if (const auto it = obj.find("history"); it != obj.end()) {
        if (!it->is_object()) {
            return Error{Errc::Corrupt, "daemon live mutation history must be an object", {}};
        }
        out.history = parseLiveHistory(*it);
    }
    if (const auto it = obj.find("idMap"); it != obj.end() && it->is_object()) {
        out.idMapJson = it->dump();
    }
    out.replayed = obj.value("replayed", false);
    return out;
}

Result<Json> parseLiveReplyObject(const Reply& reply) {
    const std::string text = daemon::detail::textOf(reply.payload);
    if (!text.empty()) {
        Json parsed = Json::parse(text, nullptr, false);
        if (parsed.is_discarded() || !parsed.is_object()) {
            return Error{Errc::Corrupt, "daemon live document reply payload is not a valid JSON object", {}};
        }
        return parsed;
    }
    if (reply.result.is_object()) return reply.result;
    return Error{Errc::Corrupt, "daemon live document reply is not a JSON object", {}};
}

} // namespace

class DaemonDocuments final : public Documents {
public:
    DaemonDocuments(std::shared_ptr<Client> client, DocumentGrants grants, std::shared_ptr<Lane> work)
        : m_client(std::move(client)), m_grants(std::move(grants)), m_ownsWork(work == nullptr),
          m_work(work ? std::move(work) : std::make_shared<Lane>(1)) {}
    ~DaemonDocuments() override {
        // Lane::shutdown joins its worker and reports a status. It does not throw.
        if (m_ownsWork) (void)m_work->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    }
    DaemonDocuments(const DaemonDocuments&) = delete;
    DaemonDocuments& operator=(const DaemonDocuments&) = delete;
    DaemonDocuments(DaemonDocuments&&) = delete;
    DaemonDocuments& operator=(DaemonDocuments&&) = delete;

    Op<DocumentEnvelope> load(DocumentKind kind, std::string id, Priority p) override {
        if (!granted(kind, true)) return detail::failedOp<DocumentEnvelope>(Error{Errc::NotGranted, "document grant denied", "readDocuments"});
        return loadDocumentGenericOrLegacy(m_client, kind, std::move(id), p);
    }

    Op<DocumentEnvelope> create(DocumentKind kind, Bytes input) override {
        if (!granted(kind, false)) return detail::failedOp<DocumentEnvelope>(Error{Errc::NotGranted, "document grant denied", "writeDocuments"});
        if (!m_client->supports(wire::capability::kStoreGeneric) ||
            !m_client->supports(wire::capability::kRowsReplaceRefs)) {
            return detail::failedOp<DocumentEnvelope>(
                Error{Errc::Unsupported, "the daemon does not advertise generic store document create",
                      std::string(wire::capability::kStoreGeneric)});
        }
        return createDocumentGenericOrLegacy(m_client, m_work, kind, projectId(), std::move(input));
    }

    Op<SaveResult> save(SaveRequest request) override { return saveVia(m_client, m_work, std::move(request)); }

    Op<Bytes> workflowVersions(VersionCall call, Bytes input) override {
        const bool isRead = call == VersionCall::List;
        if (!granted(DocumentKind::Workflow, isRead)) {
            return detail::failedOp<Bytes>(Error{Errc::NotGranted, "document grant denied", isRead ? "readDocuments" : "writeDocuments"});
        }
        const auto view = input.view();
        const std::string_view text(reinterpret_cast<const char*>(view.data()), view.size());
        const Json parsed = text.empty() ? Json::object() : Json::parse(text, nullptr, false);
        if (parsed.is_discarded() || !parsed.is_object()) {
            return detail::failedOp<Bytes>(Error{Errc::Invalid, "workflowVersions input must be a JSON object", {}});
        }
        const std::string id = parsed.value("id", std::string());
        if (id.empty()) {
            return detail::failedOp<Bytes>(Error{Errc::Invalid, "workflowVersions needs an id", "id"});
        }
        if (call == VersionCall::List) {
            if (!m_client->supports(wire::capability::kStoreGeneric)) {
                return detail::failedOp<Bytes>(Error{Errc::Unsupported,
                                                     "workflowVersions requires store.generic.v1",
                                                     std::string(wire::capability::kStoreGeneric)});
            }
            auto client = m_client;
            Completion<Bytes> done;
            auto op = done.operation();
            CallOptions getOpts;
            getOpts.priority = Priority::Interactive;
            getOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
            auto getOp = client->call("rows.get", {{"kind", "workflow"}, {"id", id}, {"columns", Json::array({"id"})}}, {},
                                      std::move(getOpts));
            documents::detail::link(
                std::move(getOp), done, [client, id](Result<Reply> got, const Completion<Bytes>& out) {
                    if (!got) {
                        out.complete(got.error());
                        return;
                    }
                    const Json row = Json::parse(daemon::detail::textOf(got.value().payload), nullptr, false);
                    if (row.is_discarded() || row.is_null() || !row.is_object()) {
                        out.complete(Error{Errc::NotFound, "workflow " + id + " not found", {}});
                        return;
                    }
                    const std::string fullId = jsonString(row, "id", id);
                    CallOptions listOpts;
                    listOpts.priority = Priority::Interactive;
                    listOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
                    documents::detail::link(
                        client->call("rows.list",
                                     {{"kind", "workflow_version"},
                                      {"where", Json::array({{{"column", "workflow_id"}, {"op", "="}, {"value", fullId}}})},
                                      {"order", Json::array({{{"column", "version"}, {"direction", "desc"}}})},
                                      {"limit", 100}},
                                     {}, std::move(listOpts)),
                        out, [](Result<Reply> listed, const Completion<Bytes>& last) {
                            if (!listed) {
                                last.complete(listed.error());
                                return;
                            }
                            const Json body = Json::parse(daemon::detail::textOf(listed.value().payload), nullptr, false);
                            Json versions = Json::array();
                            if (body.is_object() && body.contains("rows") && body["rows"].is_array()) {
                                versions = body["rows"];
                            } else if (body.is_array()) {
                                versions = body;
                            }
                            last.complete(daemon::detail::bytesOf(Json{{"versions", std::move(versions)}}.dump()));
                        });
                });
            return op;
        }
        if (call == VersionCall::Create) {
            std::optional<std::string> name;
            if (const auto it = parsed.find("name"); it != parsed.end() && it->is_string() && !it->get_ref<const std::string&>().empty()) {
                name = it->get<std::string>();
            }
            std::optional<std::string> description;
            if (const auto it = parsed.find("description"); it != parsed.end() && it->is_string() && !it->get_ref<const std::string&>().empty()) {
                description = it->get<std::string>();
            }
            if (!description.has_value()) {
                return detail::mapReply<Bytes>(
                    createDocumentVersion(*m_client, DocumentKind::Workflow, id, std::move(name)),
                    [](Reply reply) -> Result<Bytes> {
                        if (reply.result.is_object()) {
                            if (const auto ver = reply.result.find("version"); ver != reply.result.end() && ver->is_object()) {
                                return detail::bytesOf(ver->dump());
                            }
                            return detail::bytesOf(reply.result.dump());
                        }
                        return std::move(reply.payload);
                    });
            }
            if (!m_client->supports(wire::capability::kStoreGeneric)) {
                return detail::failedOp<Bytes>(Error{Errc::Unsupported,
                                                     "workflowVersions create requires store.generic.v1",
                                                     std::string(wire::capability::kStoreGeneric)});
            }
            auto client = m_client;
            Completion<Bytes> done;
            auto op = done.operation();
            documents::detail::link(
                client->call("rows.get",
                             {{"kind", "workflow"}, {"id", id}, {"columns", Json::array({"id", "user_id", "graph"})}},
                             {}, {Priority::Interactive, {}}),
                done, [client, id, name, description](Result<Reply> got, const Completion<Bytes>& out) {
                    if (!got) {
                        out.complete(got.error());
                        return;
                    }
                    const Json wf = Json::parse(daemon::detail::textOf(got.value().payload), nullptr, false);
                    if (wf.is_discarded() || wf.is_null() || !wf.is_object()) {
                        out.complete(Error{Errc::NotFound, "Workflow not found", {}});
                        return;
                    }
                    const std::string fullId = jsonString(wf, "id", id);
                    const std::string uid = jsonString(wf, "user_id", std::string(client->userId()));
                    const Json graph = wf.contains("graph") ? wf["graph"] : Json::object();
                    documents::detail::link(
                        client->call("rows.list",
                                     {{"kind", "workflow_version"},
                                      {"where", Json::array({{{"column", "workflow_id"}, {"op", "="}, {"value", fullId}}})},
                                      {"order", Json::array({{{"column", "version"}, {"direction", "desc"}}})},
                                      {"limit", 1},
                                      {"columns", Json::array({"version"})}},
                                     {}, {Priority::Interactive, {}}),
                        out, [client, fullId, uid, graph, name, description](Result<Reply> listed, const Completion<Bytes>& nextOut) {
                            if (!listed) {
                                nextOut.complete(listed.error());
                                return;
                            }
                            std::int64_t nextVer = 1;
                            const Json body = Json::parse(daemon::detail::textOf(listed.value().payload), nullptr, false);
                            if (body.is_object() && body.contains("rows") && body["rows"].is_array() && !body["rows"].empty()) {
                                nextVer = jsonInt64(body["rows"][0], "version").value_or(0) + 1;
                            }
                            Json values = {{"id", transport::randomHex32()},
                                           {"workflow_id", fullId},
                                           {"user_id", uid},
                                           {"name", name ? Json(*name) : Json(nullptr)},
                                           {"description", *description},
                                           {"graph", graph},
                                           {"version", nextVer},
                                           {"save_type", "manual"},
                                           {"created_at", nextIsoAfter("")}};
                            RowsWriteRequest req;
                            req.mutationId = transport::randomHex32();
                            req.ops = Json::array({{{"put", "workflow_version"}, {"values", std::move(values)}}});
                            CallOptions wOpts;
                            wOpts.priority = Priority::Interactive;
                            wOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
                            documents::detail::link(
                                rowsWrite(*client, std::move(req), std::move(wOpts)), nextOut,
                                [](Result<RowsWriteReply> written, const Completion<Bytes>& last) {
                                    if (!written) {
                                        last.complete(written.error());
                                        return;
                                    }
                                    if (written.value().results.is_array() && !written.value().results.empty() &&
                                        written.value().results[0].is_object()) {
                                        Json ver = written.value().results[0];
                                        ver.erase("graph");
                                        last.complete(daemon::detail::bytesOf(ver.dump()));
                                        return;
                                    }
                                    last.complete(Error{Errc::Corrupt, "workflow_version create returned no row", {}});
                                });
                        });
                });
            return op;
        }
        if (call == VersionCall::Delete) {
            if (!parsed.contains("version") || !parsed["version"].is_number_integer()) {
                return detail::failedOp<Bytes>(Error{Errc::Invalid, "deleteVersion needs an integer version", "version"});
            }
            return detail::mapReply<Bytes>(
                deleteDocumentVersion(*m_client, DocumentKind::Workflow, id, parsed["version"].get<int>()),
                [](Reply reply) -> Result<Bytes> {
                    return detail::bytesOf(reply.result.is_object() ? reply.result.dump() : std::string("{}"));
                });
        }
        if (call == VersionCall::Restore) {
            if (!parsed.contains("version") || !parsed["version"].is_number_integer()) {
                return detail::failedOp<Bytes>(Error{Errc::Invalid, "restoreVersion needs an integer version", "version"});
            }
            // Restore commits on the daemon and returns the revision metadata; load the
            // restored workflow body so callers receive the full workflow object.
            struct RestoreChain {
                std::mutex mutex;
                std::weak_ptr<nodetool::detail::TaskState> active;
                std::optional<std::stop_callback<std::function<void()>>> stopHook;
                void setActive(std::weak_ptr<nodetool::detail::TaskState> next) {
                    std::lock_guard lock(mutex);
                    active = std::move(next);
                }
                void cancel() {
                    std::weak_ptr<nodetool::detail::TaskState> cur;
                    {
                        std::lock_guard lock(mutex);
                        cur = active;
                    }
                    if (auto state = cur.lock()) state->cancel(false);
                }
            };
            Completion<Bytes> completion;
            auto out = completion.operation();
            auto chain = std::make_shared<RestoreChain>();
            auto client = m_client;
            auto first = restoreDocumentVersion(*m_client, DocumentKind::Workflow, id, parsed["version"].get<int>(),
                                                std::string(m_client->instanceId()))
                             .forward([chain, client, id, completion](Result<Reply> restored) mutable {
                                 if (!restored) {
                                     completion.complete(std::move(restored).error());
                                     return;
                                 }
                                 auto second =
                                     loadDocumentGenericOrLegacy(client, DocumentKind::Workflow, id, Priority::Interactive)
                                         .forward([chain, completion](Result<DocumentEnvelope> loaded) mutable {
                                             if (!loaded) {
                                                 completion.complete(std::move(loaded).error());
                                                 return;
                                             }
                                             const auto lv = loaded.value().body.view();
                                             const std::string_view ltext(reinterpret_cast<const char*>(lv.data()), lv.size());
                                             const Json body = Json::parse(ltext, nullptr, false);
                                             if (body.is_object()) {
                                                 if (const auto wf = body.find("workflow"); wf != body.end() && wf->is_object()) {
                                                     completion.complete(detail::bytesOf(wf->dump()));
                                                     return;
                                                 }
                                             }
                                             completion.complete(std::move(loaded).value().body);
                                         });
                                 chain->setActive(std::move(second));
                             });
            chain->setActive(std::move(first));
            std::weak_ptr<RestoreChain> weakChain = chain;
            chain->stopHook.emplace(completion.stopToken(), std::function<void()>([weakChain] {
                if (auto live = weakChain.lock()) live->cancel();
            }));
            return out;
        }
        return detail::failedOp<Bytes>(Error{Errc::Unsupported, "unknown workflowVersions call", {}});
    }

    Op<void> remove(DocumentKind kind, std::string id) override {
        if (!granted(kind, false)) return detail::failedOp<void>(Error{Errc::NotGranted, "document grant denied", "writeDocuments"});
        if (!m_client->supports(wire::capability::kStoreGeneric)) {
            return detail::failedOp<void>(
                Error{Errc::Unsupported, "the daemon does not advertise generic store document remove",
                      std::string(wire::capability::kStoreGeneric)});
        }
        return removeDocumentGenericOrLegacy(m_client, m_work, kind, std::move(id));
    }

    Subscription watch(DocumentKind kind, std::string id, std::shared_ptr<Receiver> on,
                       std::function<void(const DocumentEvent&)> fn) override {
        if (!on || !fn) return {};
        return m_client->watch(std::string(documentKindName(kind)), std::move(id), std::move(on),
            [kind, fn = std::move(fn)](const wire::ChangeEvent& event) {
                DocumentEvent out;
                out.kind = kindFromName(event.kind).value_or(kind);
                out.id = event.id;
                switch (event.change) {
                case wire::Change::Created: out.event = ChangeEvent::Created; break;
                case wire::Change::Updated: out.event = ChangeEvent::Updated; break;
                case wire::Change::Deleted: out.event = ChangeEvent::Deleted; break;
                case wire::Change::Resync:
                case wire::Change::Revoked: out.event = ChangeEvent::Resync; break;
                case wire::Change::UiHint:
                    out.event = ChangeEvent::Updated;
                    out.isUiHint = true;
                    out.writerInstance = event.writerInstance;
                    out.uiHintJson = event.uiHint.is_object() ? event.uiHint.dump() : std::string("{}");
                    fn(out);
                    return;
                }
                if (event.revision) {
                    out.revision.updatedAt = event.revision->updatedAt;
                    out.revision.schemaVersion = static_cast<int>(event.revision->schemaVersion.value_or(0));
                    out.revision.rev = event.revision->rev;
                }
                out.writerInstance = event.writerInstance;
                if (event.ops) out.ops = detail::bytesOf(event.ops->dump());
                out.baseRevision = event.baseRev;
                out.mutationId = event.mutationId;
                out.deltaJson = event.deltaJson;
                out.historyJson = event.history.is_object() ? event.history.dump() : std::string{};
                out.deltaOmitted = event.deltaOmitted;
                fn(out);
            });
    }

    bool supportsLiveOps() const noexcept override {
        return m_client->supports(wire::capability::kDocumentsLive);
    }

    Op<LiveSnapshotResult> getSnapshot(std::string kind, std::string id, std::string projectId) override {
        if (!supportsLiveOps()) {
            return detail::failedOp<LiveSnapshotResult>(
                Error{Errc::Unsupported, "daemon does not advertise documents.live.v1",
                      std::string(wire::capability::kDocumentsLive)});
        }
        CallOptions opts;
        opts.priority = Priority::Interactive;
        opts.requireCapabilities = {std::string(wire::capability::kDocumentsLive)};
        Json params{{"kind", std::move(kind)}, {"id", std::move(id)}};
        applyProjectScope(params, projectId);
        return detail::mapReply<LiveSnapshotResult>(
            m_client->call("documents.getSnapshot", std::move(params), {}, std::move(opts)),
            [](Reply reply) -> Result<LiveSnapshotResult> {
                auto obj = parseLiveReplyObject(reply);
                if (!obj) return obj.error();
                const Json& v = obj.value();
                LiveSnapshotResult out;
                out.kind = jsonString(v, "kind");
                out.id = jsonString(v, "id");
                out.projectId = jsonString(v, "projectId");
                const auto rev = jsonInt64(v, "revision");
                if (out.kind.empty() || out.id.empty() || !rev || *rev < 0 || !v.contains("document")) {
                    return Error{Errc::Corrupt, "daemon live snapshot reply is missing required fields", {}};
                }
                const auto& docIt = v.at("document");
                out.documentJson = docIt.is_string() ? docIt.get<std::string>() : docIt.dump();
                out.revision = *rev;
                out.updatedAt = jsonString(v, "updatedAt");
                out.schemaVersion = static_cast<int>(jsonInt64(v, "schemaVersion").value_or(0));
                if (const auto it = v.find("history"); it != v.end()) {
                    if (!it->is_object()) {
                        return Error{Errc::Corrupt, "daemon live snapshot history must be an object", {}};
                    }
                    out.history = parseLiveHistory(*it);
                }
                if (const auto it = v.find("cursor"); it != v.end() && it->is_object()) {
                    out.cursorEpoch = jsonString(*it, "epoch");
                    if (const auto seqIt = it->find("seq"); seqIt != it->end() && seqIt->is_number_unsigned()) {
                        out.cursorSeq = seqIt->get<std::uint64_t>();
                    }
                }
                return out;
            });
    }

    Op<LiveDeltasSinceResult> getDeltasSince(std::string kind, std::string id, std::int64_t fromRevision,
                                             std::string projectId) override {
        if (!supportsLiveOps()) {
            return detail::failedOp<LiveDeltasSinceResult>(
                Error{Errc::Unsupported, "daemon does not advertise documents.live.v1",
                      std::string(wire::capability::kDocumentsLive)});
        }
        CallOptions opts;
        opts.priority = Priority::Interactive;
        opts.requireCapabilities = {std::string(wire::capability::kDocumentsLive)};
        Json params{{"kind", std::move(kind)}, {"id", std::move(id)},
                    {"fromRevision", std::max<std::int64_t>(0, fromRevision)}};
        applyProjectScope(params, projectId);
        return detail::mapReply<LiveDeltasSinceResult>(
            m_client->call("documents.getDeltasSince", std::move(params), {}, std::move(opts)),
            [](Reply reply) -> Result<LiveDeltasSinceResult> {
                auto obj = parseLiveReplyObject(reply);
                if (!obj) return obj.error();
                const Json& v = obj.value();
                LiveDeltasSinceResult out;
                out.kind = jsonString(v, "kind");
                out.id = jsonString(v, "id");
                const auto curRev = jsonInt64(v, "currentRevision");
                if (out.kind.empty() || out.id.empty() || !curRev || *curRev < 0) {
                    return Error{Errc::Corrupt, "daemon getDeltasSince reply is missing required fields", {}};
                }
                out.currentRevision = *curRev;
                out.updatedAt = jsonString(v, "updatedAt");
                out.fullReloadRequired = v.value("fullReloadRequired", false);
                if (const auto it = v.find("deltas"); it != v.end()) {
                    if (!it->is_array()) {
                        return Error{Errc::Corrupt, "daemon getDeltasSince deltas field must be an array", {}};
                    }
                    for (const auto& item : *it) {
                        if (!item.is_object()) {
                            return Error{Errc::Corrupt, "daemon getDeltasSince contains a non-object delta entry", {}};
                        }
                        const auto baseRev = jsonInt64(item, "baseRevision");
                        const auto rev = jsonInt64(item, "revision");
                        if (!baseRev || *baseRev < 0 || !rev || *rev < 0) {
                            return Error{Errc::Corrupt, "daemon getDeltasSince delta entry has invalid revisions", {}};
                        }
                        LiveDeltaEntry entry;
                        entry.baseRevision = *baseRev;
                        entry.revision = *rev;
                        entry.transitionType = jsonString(item, "transitionType");
                        entry.mutationId = jsonString(item, "mutationId");
                        entry.actorInstance = jsonString(item, "actorInstance");
                        if (const auto dIt = item.find("delta"); dIt != item.end() && !dIt->is_null()) {
                            entry.deltaJson = dIt->is_string() ? dIt->get<std::string>() : dIt->dump();
                        }
                        entry.deltaOmitted = item.value("deltaOmitted", false);
                        out.deltas.push_back(std::move(entry));
                    }
                }
                if (const auto it = v.find("history"); it != v.end()) {
                    if (!it->is_object()) {
                        return Error{Errc::Corrupt, "daemon getDeltasSince history must be an object", {}};
                    }
                    out.history = parseLiveHistory(*it);
                }
                return out;
            });
    }

    Op<LiveMutationOutcome> applyOp(LiveApplyOpRequest request) override {
        if (!supportsLiveOps()) {
            return detail::failedOp<LiveMutationOutcome>(
                Error{Errc::Unsupported, "daemon does not advertise documents.live.v1",
                      std::string(wire::capability::kDocumentsLive)});
        }
        const nlohmann::ordered_json opOrdered = nlohmann::ordered_json::parse(request.opJson, nullptr, false);
        if (opOrdered.is_discarded() || !opOrdered.is_object()) {
            return detail::failedOp<LiveMutationOutcome>(Error{Errc::Invalid, "opJson must be a JSON object", "op"});
        }
        Json params{
            {"kind", std::move(request.kind)},
            {"id", std::move(request.id)},
            {"expectedRevision", request.expectedRevision},
            {"mutationId", std::move(request.mutationId)},
            {"editingInstance", request.editingInstance.empty() ? std::string(m_client->instanceId())
                                                                : std::move(request.editingInstance)},
        };
        applyProjectScope(params, request.projectId);
        if (!request.idSeed.empty()) params["idSeed"] = std::move(request.idSeed);
        if (!request.label.empty()) params["label"] = std::move(request.label);
        if (!request.groupId.empty()) params["groupId"] = std::move(request.groupId);
        if (request.allowIndependent) params["allowIndependent"] = true;
        if (!request.requiresMutationId.empty()) params["requiresMutationId"] = std::move(request.requiresMutationId);
        if (!request.nodeTypeContractsJson.empty()) {
            Json contracts = Json::parse(request.nodeTypeContractsJson, nullptr, false);
            if (!contracts.is_discarded() && contracts.is_object()) params["nodeTypeContracts"] = std::move(contracts);
        }
        // CPP-143 / BE-46: send raw UTF-8 op JSON in frame.payload to preserve key order and bypass 1 MiB header cap.
        Bytes opPayload = detail::bytesOf(request.opJson);
        CallOptions opts;
        opts.priority = Priority::Interactive;
        opts.requireCapabilities = {std::string(wire::capability::kDocumentsLive)};
        return detail::mapReply<LiveMutationOutcome>(
            m_client->call("documents.applyOp", std::move(params), std::move(opPayload), std::move(opts)),
            [](Reply reply) -> Result<LiveMutationOutcome> {
                auto obj = parseLiveReplyObject(reply);
                if (!obj) return obj.error();
                return parseLiveMutation(obj.value());
            });
    }

    Op<LiveMutationOutcome> applyBatch(LiveApplyBatchRequest request) override {
        if (!supportsLiveOps()) {
            return detail::failedOp<LiveMutationOutcome>(
                Error{Errc::Unsupported, "daemon does not advertise documents.live.v1",
                      std::string(wire::capability::kDocumentsLive)});
        }
        const nlohmann::ordered_json opsOrdered = nlohmann::ordered_json::parse(request.opsJson, nullptr, false);
        if (opsOrdered.is_discarded() || !opsOrdered.is_array() || opsOrdered.empty()) {
            return detail::failedOp<LiveMutationOutcome>(
                Error{Errc::Invalid, "opsJson must be a non-empty JSON array", "ops"});
        }
        Json params{
            {"kind", std::move(request.kind)},
            {"id", std::move(request.id)},
            {"expectedRevision", request.expectedRevision},
            {"mutationId", std::move(request.mutationId)},
            {"editingInstance", request.editingInstance.empty() ? std::string(m_client->instanceId())
                                                                : std::move(request.editingInstance)},
        };
        applyProjectScope(params, request.projectId);
        if (!request.idSeed.empty()) params["idSeed"] = std::move(request.idSeed);
        if (!request.label.empty()) params["label"] = std::move(request.label);
        if (!request.groupId.empty()) params["groupId"] = std::move(request.groupId);
        if (!request.nodeTypeContractsJson.empty()) {
            Json contracts = Json::parse(request.nodeTypeContractsJson, nullptr, false);
            if (!contracts.is_discarded() && contracts.is_object()) params["nodeTypeContracts"] = std::move(contracts);
        }
        // CPP-143 / BE-46: send raw UTF-8 ops JSON in frame.payload to preserve key order and bypass 1 MiB header cap.
        Bytes opsPayload = detail::bytesOf(request.opsJson);
        CallOptions opts;
        opts.priority = Priority::Interactive;
        opts.requireCapabilities = {std::string(wire::capability::kDocumentsLive)};
        return detail::mapReply<LiveMutationOutcome>(
            m_client->call("documents.applyBatch", std::move(params), std::move(opsPayload), std::move(opts)),
            [](Reply reply) -> Result<LiveMutationOutcome> {
                auto obj = parseLiveReplyObject(reply);
                if (!obj) return obj.error();
                return parseLiveMutation(obj.value());
            });
    }

    Op<LiveMutationOutcome> commitPatch(LiveCommitPatchRequest request) override {
        if (!supportsLiveOps()) {
            return detail::failedOp<LiveMutationOutcome>(
                Error{Errc::Unsupported, "daemon does not advertise documents.live.v1",
                      std::string(wire::capability::kDocumentsLive)});
        }
        Json params{
            {"kind", std::move(request.kind)},
            {"id", std::move(request.id)},
            {"expectedRevision", request.expectedRevision},
            {"mutationId", std::move(request.mutationId)},
            {"payloadFormat", std::move(request.payloadFormat)},
            {"forwardPayload", std::move(request.forwardPayload)},
            {"inversePayload", std::move(request.inversePayload)},
            {"editingInstance", request.editingInstance.empty() ? std::string(m_client->instanceId())
                                                                : std::move(request.editingInstance)},
        };
        applyProjectScope(params, request.projectId);
        if (!request.nextDocumentJson.empty()) params["nextDocumentJson"] = std::move(request.nextDocumentJson);
        if (!request.deltaJson.empty()) {
            Json delta = Json::parse(request.deltaJson, nullptr, false);
            if (!delta.is_discarded()) params["delta"] = std::move(delta);
        }
        if (!request.label.empty()) params["label"] = std::move(request.label);
        if (!request.groupId.empty()) params["groupId"] = std::move(request.groupId);
        CallOptions opts;
        opts.priority = Priority::Interactive;
        opts.requireCapabilities = {std::string(wire::capability::kDocumentsLive)};
        return detail::mapReply<LiveMutationOutcome>(
            m_client->call("documents.commitPatch", std::move(params), std::move(request.fileBytes), std::move(opts)),
            [](Reply reply) -> Result<LiveMutationOutcome> {
                auto obj = parseLiveReplyObject(reply);
                if (!obj) return obj.error();
                return parseLiveMutation(obj.value());
            });
    }

    Op<LiveMutationOutcome> undo(LiveUndoRequest request) override {
        return callUndoRedo("documents.undo", std::move(request));
    }

    Op<LiveMutationOutcome> redo(LiveUndoRequest request) override {
        return callUndoRedo("documents.redo", std::move(request));
    }

    Op<LiveCheckpointOutcome> checkpoint(LiveCheckpointRequest request) override {
        if (!supportsLiveOps()) {
            return detail::failedOp<LiveCheckpointOutcome>(
                Error{Errc::Unsupported, "daemon does not advertise documents.live.v1",
                      std::string(wire::capability::kDocumentsLive)});
        }
        Json params{{"kind", std::move(request.kind)}, {"id", std::move(request.id)}};
        applyProjectScope(params, request.projectId);
        if (request.expectedRevision) params["expectedRevision"] = *request.expectedRevision;
        if (!request.name.empty()) params["name"] = std::move(request.name);
        if (!request.saveType.empty()) params["saveType"] = std::move(request.saveType);
        if (!request.materializedFileHash.empty()) params["materializedFileHash"] = std::move(request.materializedFileHash);
        CallOptions opts;
        opts.priority = Priority::Interactive;
        opts.requireCapabilities = {std::string(wire::capability::kDocumentsLive)};
        return detail::mapReply<LiveCheckpointOutcome>(
            m_client->call("documents.checkpoint", std::move(params), std::move(request.materializedFileBytes),
                           std::move(opts)),
            [](Reply reply) -> Result<LiveCheckpointOutcome> {
                auto obj = parseLiveReplyObject(reply);
                if (!obj) return obj.error();
                const Json& v = obj.value();
                LiveCheckpointOutcome out;
                out.kind = jsonString(v, "kind");
                out.id = jsonString(v, "id");
                const auto rev = jsonInt64(v, "revision");
                if (out.kind.empty() || out.id.empty() || !rev || *rev < 0) {
                    return Error{Errc::Corrupt, "daemon checkpoint reply is missing required fields", {}};
                }
                out.revision = *rev;
                out.updatedAt = jsonString(v, "updatedAt");
                out.fileHash = jsonString(v, "fileHash");
                out.versionId = jsonString(v, "versionId");
                return out;
            });
    }

    Op<void> emitUiHint(LiveUiHintRequest request) override {
        if (!supportsLiveOps()) {
            return detail::failedOp<void>(
                Error{Errc::Unsupported, "daemon does not advertise documents.live.v1",
                      std::string(wire::capability::kDocumentsLive)});
        }
        Json payload = Json::parse(request.payloadJson, nullptr, false);
        if (payload.is_discarded() || !payload.is_object()) {
            return detail::failedOp<void>(Error{Errc::Invalid, "payloadJson must be a JSON object", "payload"});
        }
        Json params{
            {"kind", std::move(request.kind)},
            {"id", std::move(request.id)},
            {"hintType", std::move(request.hintType)},
            {"payload", std::move(payload)},
            {"editingInstance", request.editingInstance.empty() ? std::string(m_client->instanceId())
                                                                : std::move(request.editingInstance)},
        };
        applyProjectScope(params, request.projectId);
        CallOptions opts;
        opts.priority = Priority::Interactive;
        opts.requireCapabilities = {std::string(wire::capability::kDocumentsLive)};
        return detail::mapReply<void>(
            m_client->call("documents.uiHint", std::move(params), {}, std::move(opts)),
            [](Reply) -> Result<void> { return {}; });
    }

    std::string_view backend() const noexcept override { return "daemon"; }
    std::string_view instanceId() const noexcept override { return m_client->instanceId(); }
    DocumentGrants grants() const override {
        std::lock_guard lock(m_mutex);
        return m_grants;
    }
    void setProject(std::string projectId) override {
        std::lock_guard lock(m_mutex);
        m_grants.projectId = std::move(projectId);
    }
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override {
        // The connection is shared with the other backends: the app shuts the Client down.
        return m_ownsWork ? m_work->shutdown(deadline) : ShutdownStatus::Complete;
    }

protected:
    std::shared_ptr<Lane> codecLane() const override { return m_work; }
    std::function<Op<SaveResult>(SaveRequest)> saver() const override {
        return [client = m_client, work = m_work](SaveRequest request) { return saveVia(client, work, std::move(request)); };
    }

private:
    Op<LiveMutationOutcome> callUndoRedo(const char* method, LiveUndoRequest request) {
        if (!supportsLiveOps()) {
            return detail::failedOp<LiveMutationOutcome>(
                Error{Errc::Unsupported, "daemon does not advertise documents.live.v1",
                      std::string(wire::capability::kDocumentsLive)});
        }
        Json params{
            {"kind", std::move(request.kind)},
            {"id", std::move(request.id)},
            {"expectedRevision", request.expectedRevision},
            {"mutationId", std::move(request.mutationId)},
            {"editingInstance", request.editingInstance.empty() ? std::string(m_client->instanceId())
                                                                : std::move(request.editingInstance)},
        };
        applyProjectScope(params, request.projectId);
        if (request.targetSeq) params["targetSeq"] = *request.targetSeq;
        if (!request.targetMutationId.empty()) params["targetMutationId"] = std::move(request.targetMutationId);
        if (request.allowCrossUserUndo) params["allowCrossUserUndo"] = true;
        CallOptions opts;
        opts.priority = Priority::Interactive;
        opts.requireCapabilities = {std::string(wire::capability::kDocumentsLive)};
        return detail::mapReply<LiveMutationOutcome>(
            m_client->call(method, std::move(params), {}, std::move(opts)),
            [](Reply reply) -> Result<LiveMutationOutcome> {
                auto obj = parseLiveReplyObject(reply);
                if (!obj) return obj.error();
                return parseLiveMutation(obj.value());
            });
    }

    static Op<SaveResult> saveVia(const std::shared_ptr<Client>& client, const std::shared_ptr<Lane>& work,
                                  SaveRequest request) {
        if (!documents::detail::mutationIdValid(request.mutationId)) {
            return daemon::detail::failedOp<SaveResult>(Error{Errc::Invalid, "mutationId must be 32 lowercase hex characters", "mutationId"});
        }
        if (request.base.updatedAt.empty()) {
            return daemon::detail::failedOp<SaveResult>(Error{Errc::Invalid, "a save needs base.updatedAt", "base"});
        }
        // T13 (v2): all 7 document kinds save through `rows.write` + `replaceRefs` + `native/documents`.
        if (!client->supports(wire::capability::kStoreGeneric) ||
            !client->supports(wire::capability::kRowsReplaceRefs)) {
            const char* missing = !client->supports(wire::capability::kStoreGeneric)
                                      ? wire::capability::kStoreGeneric.data()
                                      : wire::capability::kRowsReplaceRefs.data();
            return daemon::detail::failedOp<SaveResult>(
                Error{Errc::Unsupported, "the daemon does not advertise generic store document save", missing});
        }
        return saveDocumentViaRowsWrite(client, work, std::move(request));
    }

    bool granted(DocumentKind kind, bool read) const {
        std::lock_guard lock(m_mutex);
        return has(m_grants.writeDocuments, kind) || (read && has(m_grants.readDocuments, kind));
    }
    std::string projectId() const {
        std::lock_guard lock(m_mutex);
        return m_grants.projectId;
    }

    const std::shared_ptr<Client> m_client;
    mutable std::mutex m_mutex;
    DocumentGrants m_grants;  // guarded by m_mutex
    const bool m_ownsWork;
    const std::shared_ptr<Lane> m_work;
};

} // namespace

std::shared_ptr<documents::Documents> openDocuments(std::shared_ptr<Client> client, documents::DocumentGrants grants,
                                                    std::shared_ptr<Lane> work) {
    if (!client) return nullptr;
    if (grants.ownerId.empty()) grants.ownerId = std::string(client->userId());
    return std::make_shared<DaemonDocuments>(std::move(client), std::move(grants), std::move(work));
}

Op<Bytes> documentVersions(Client& client, documents::DocumentKind kind, std::string id) {
    const RawClientAdapter adapter = makeRawAdapter(client);
    if (!adapter.supports(wire::capability::kStoreGeneric)) {
        return detail::failedOp<Bytes>(Error{Errc::Unsupported,
                                             "documentVersions requires store.generic.v1",
                                             std::string(wire::capability::kStoreGeneric)});
    }
    const char* versionKind = nullptr;
    const char* fkCol = nullptr;
    switch (kind) {
    case DocumentKind::Workflow: versionKind = "workflow_version"; fkCol = "workflow_id"; break;
    case DocumentKind::Timeline: versionKind = "timeline_version"; fkCol = "timeline_id"; break;
    case DocumentKind::ImageDocument: versionKind = "image_document_version"; fkCol = "image_document_id"; break;
    case DocumentKind::JsScript: versionKind = "jsscript_version"; fkCol = "js_script_id"; break;
    case DocumentKind::Application: versionKind = "application_version"; fkCol = "application_id"; break;
    case DocumentKind::Script:
    case DocumentKind::Storyboard: break;
    }
    Completion<Bytes> done;
    auto op = done.operation();
    CallOptions getOpts;
    getOpts.priority = Priority::Interactive;
    getOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
    documents::detail::link(
        getRowGeneric(adapter, std::string(documentKindName(kind)), id, Json::array({"id"}), std::move(getOpts)),
        done, [adapter, kind, id, versionKind, fkCol](Result<Reply> got, const Completion<Bytes>& out) {
            if (!got) {
                out.complete(got.error());
                return;
            }
            const Json docRow = Json::parse(daemon::detail::textOf(got.value().payload), nullptr, false);
            if (docRow.is_discarded() || docRow.is_null() || !docRow.is_object()) {
                out.complete(Error{Errc::NotFound, std::string(documentKindName(kind)) + " " + id + " not found", {}});
                return;
            }
            if (versionKind == nullptr) {
                out.complete(daemon::detail::bytesOf(R"({"versions":[]})"));
                return;
            }
            const std::string fullId = jsonString(docRow, "id", id);
            CallOptions listOpts;
            listOpts.priority = Priority::Interactive;
            listOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
            documents::detail::link(
                adapter.call("rows.list",
                             {{"kind", std::string(versionKind)},
                              {"where", Json::array({{{"column", std::string(fkCol)}, {"op", "="}, {"value", fullId}}})},
                              {"order", Json::array({{{"column", "version"}, {"direction", "desc"}}})},
                              {"limit", 100}},
                             {}, std::move(listOpts)),
                out, [kind](Result<Reply> listed, const Completion<Bytes>& last) {
                    if (!listed) {
                        last.complete(listed.error());
                        return;
                    }
                    const Json parsed = Json::parse(daemon::detail::textOf(listed.value().payload), nullptr, false);
                    Json rows = Json::array();
                    if (parsed.is_object() && parsed.contains("rows") && parsed["rows"].is_array()) {
                        rows = parsed["rows"];
                    } else if (parsed.is_array()) {
                        rows = parsed;
                    }
                    Json outVersions = Json::array();
                    for (auto& item : rows) {
                        if (!item.is_object()) continue;
                        item.erase("document");
                        item.erase("graph");
                        item.erase("workflow_graphs");
                        if (kind == DocumentKind::Application && item.contains("released") &&
                            item["released"].is_number_integer()) {
                            item["released"] = item["released"].get<int>() != 0;
                        }
                        outVersions.push_back(std::move(item));
                    }
                    last.complete(daemon::detail::bytesOf(Json{{"versions", std::move(outVersions)}}.dump()));
                });
        });
    return op;
}

} // namespace nodetool::daemon
