#include "nodetool/daemon/document_versions.h"

#include "facade_util.h"
#include "nodetool/daemon/generic_ops.h"
#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <nodetool/documents/document_writer.h>

#include <algorithm>
#include <array>
#include <cctype>
#include <chrono>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <utility>

namespace nodetool::daemon {
namespace {

using Json = nlohmann::json;
using namespace documents;

constexpr std::size_t kMaxNameLength = 200;

struct VersionSpec {
    DocumentKind kind;
    const char* versionKind;
    const char* fkColumn;
    const char* contentColumn;
    const char* refType;
    bool editable;
    bool hasRevision;
    bool hasSchemaVersion;
    const char* missingMessage;
};

constexpr std::array<VersionSpec, 5> kVersionSpecs{{
    {DocumentKind::Workflow, "workflow_version", "workflow_id", "graph", "workflow", true, false, true,
     "Version not found"},
    {DocumentKind::Timeline, "timeline_version", "timeline_id", "document", "timeline", true, true, true,
     "Timeline version not found"},
    {DocumentKind::ImageDocument, "image_document_version", "image_document_id", "document", "sketch", true, true,
     false, "Sketch version not found"},
    {DocumentKind::JsScript, "jsscript_version", "js_script_id", "document", "jsscript", true, false, false,
     "JS script version not found"},
    {DocumentKind::Application, "application_version", "application_id", "document", "application", false, false, false,
     "Application version not found"},
}};

const VersionSpec* findSpec(DocumentKind kind) noexcept {
    for (const auto& s : kVersionSpecs) {
        if (s.kind == kind) return &s;
    }
    return nullptr;
}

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

Json extractRows(const Bytes& payload) {
    const Json parsed = Json::parse(detail::textOf(payload), nullptr, false);
    if (parsed.is_object() && parsed.contains("rows") && parsed["rows"].is_array()) return parsed["rows"];
    if (parsed.is_array()) return parsed;
    return Json::array();
}

Json stripContent(Json row, const VersionSpec& spec) {
    row.erase("document");
    row.erase("graph");
    row.erase("workflow_graphs");
    if (!spec.editable && row.contains("released") && row["released"].is_number_integer()) {
        row["released"] = row["released"].get<int>() != 0;
    }
    return row;
}

Op<RowsWriteReply> rowsWriteAdapter(const RawClientAdapter& adapter, RowsWriteRequest req, CallOptions opts) {
    Json body = Json::object();
    Json params = Json::object();
    if (!req.mutationId.empty()) {
        body["mutationId"] = req.mutationId;
        params["mutationId"] = req.mutationId;
    }
    if (!req.writerId.empty()) body["writerId"] = std::move(req.writerId);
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

namespace fs = std::filesystem;

std::string lowerAscii(std::string_view text) {
    std::string out(text);
    std::transform(out.begin(), out.end(), out.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return out;
}

std::optional<fs::path> safeRelativeKeyPath(const std::string& key) {
    if (key.empty() || key.front() == '/' || key.find('\\') != std::string::npos || key.find('\0') != std::string::npos) {
        return std::nullopt;
    }
    fs::path out;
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

void discardStageQuietly(const RawClientAdapter& adapter, std::string handle) {
    if (handle.empty()) return;
    (void)adapter.call("assets.discard", {{"handle", std::move(handle)}}, {}, {Priority::Background, {}})
        .forward([](const Result<Reply>&) {});
}

Result<std::optional<fs::path>> extractProjectFolder(const Json& proj) {
    if (!proj.is_object()) return std::optional<fs::path>();
    if (const auto fIt = proj.find("folder"); fIt != proj.end() && fIt->is_object()) {
        const Json& folder = *fIt;
        const std::string rawPath = jsonString(folder, "path");
        if (rawPath.empty()) return std::optional<fs::path>();
        if (!folder.value("is_accessible", false)) {
            return Error{Errc::NotFound, "the folder of the project is not available: " + rawPath, "folder"};
        }
        if (!wire::pathFromUtf8(rawPath).is_absolute()) return std::optional<fs::path>();
        return std::optional<fs::path>(wire::pathFromUtf8(rawPath));
    }
    if (!jsonString(proj, "workspace_id").empty()) {
        return Error{Errc::NotFound, "the folder of the project is not available: workspace row missing", "folder"};
    }
    return std::optional<fs::path>();
}

void resolveProjectFolderAsync(const RawClientAdapter& adapter, const std::string& projectId,
                               std::function<void(Result<std::optional<fs::path>>)> done) {
    const std::string personalId = "personal:" + adapter.userId;
    (void)adapter.call("rows.get", {{"kind", "project"}, {"id", projectId}}, {}, {Priority::Interactive, {}})
        .forward([adapter, projectId, personalId, done = std::move(done)](Result<Reply> r) mutable {
            if (!r) {
                done(r.error());
                return;
            }
            const Json proj = Json::parse(detail::textOf(r.value().payload), nullptr, false);
            if (proj.is_discarded()) {
                done(Error{Errc::Corrupt, "rows.get project reply is not valid JSON", {}});
                return;
            }
            if (proj.is_null() && projectId == personalId) {
                (void)adapter.call("rows.list", {{"kind", "project"}}, {}, {Priority::Interactive, {}})
                    .forward([done = std::move(done)](Result<Reply> lr) mutable {
                        if (!lr) {
                            done(lr.error());
                            return;
                        }
                        for (const auto& item : extractRows(lr.value().payload)) {
                            if (item.is_object() && jsonString(item, "kind") == "personal") {
                                done(extractProjectFolder(item));
                                return;
                            }
                        }
                        done(std::optional<fs::path>());
                    });
                return;
            }
            if (proj.is_null()) {
                done(std::optional<fs::path>());
                return;
            }
            done(extractProjectFolder(proj));
        });
}

// Thread-safe async coordinator for W3-8 generic document version restore (DB row + refs +
// undo snapshot + off-IO-thread project file staging and atomic publish under CAS).
struct GenericRestoreState : std::enable_shared_from_this<GenericRestoreState> {
    RawClientAdapter adapter;
    const VersionSpec* spec = nullptr;
    const DocumentFileSpec* fileSpec = nullptr;
    std::string requestedId;
    int version = 0;
    std::string editingInstance;
    Completion<Reply> completion;

    std::string fullId;
    std::string baseAt;
    std::string nextAt;
    std::string projectId;
    std::string rawInstance;
    std::int64_t schemaVer = 0;
    std::string docName;
    std::string filePath;
    fs::path relKeyPath;
    std::optional<fs::path> folderPath;
    std::optional<std::string> expectFileHash;
    Json baseSet = Json::object();
    ProjectFileData fileData;
    std::string refSource;

    void start() {
        Json docCols = Json::array({"id", "project_id", "name", "file_path", "file_hash", "updated_at"});
        if (spec->hasRevision) docCols.push_back("revision");
        if (spec->hasSchemaVersion) docCols.push_back("schema_version");
        switch (spec->kind) {
        case DocumentKind::Workflow:
            docCols.push_back("description");
            docCols.push_back("tags");
            docCols.push_back("run_mode");
            docCols.push_back("settings");
            break;
        case DocumentKind::ImageDocument:
            docCols.push_back("workflow_id");
            docCols.push_back("thumbnail_asset_id");
            break;
        default: break;
        }
        CallOptions getOpts;
        getOpts.priority = Priority::Interactive;
        getOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric),
                                       std::string(wire::capability::kRowsReplaceRefs)};
        auto self = shared_from_this();
        documents::detail::link(
            getRowGeneric(adapter, std::string(documentKindName(spec->kind)), requestedId, std::move(docCols),
                          std::move(getOpts)),
            completion, [self](Result<Reply> got, const Completion<Reply>& out) {
                if (!got) {
                    out.complete(got.error());
                    return;
                }
                const Json docRow = Json::parse(detail::textOf(got.value().payload), nullptr, false);
                if (docRow.is_discarded() || docRow.is_null() || !docRow.is_object()) {
                    out.complete(Error{Errc::NotFound, std::string(documentKindName(self->spec->kind)) + " not found",
                                       "id"});
                    return;
                }
                self->onDocLoaded(docRow);
            });
    }

    void onDocLoaded(const Json& docRow) {
        fullId = jsonString(docRow, "id", requestedId);
        baseAt = jsonString(docRow, "updated_at");
        nextAt = nextIsoAfter(baseAt);
        projectId = answeredProject(adapter.userId, jsonString(docRow, "project_id"));
        docName = jsonString(docRow, "name");
        filePath = jsonString(docRow, "file_path");
        if (const std::string h = jsonString(docRow, "file_hash"); !h.empty()) expectFileHash = h;
        rawInstance = editingInstance.empty() ? adapter.instanceId : editingInstance;
        schemaVer = spec->hasSchemaVersion ? std::max<std::int64_t>(1, docRow.value("schema_version", std::int64_t{1})) : 0;

        auto self = shared_from_this();
        documents::detail::link(
            adapter.call("rows.list",
                         {{"kind", std::string(spec->versionKind)},
                          {"where", Json::array({{{"column", std::string(spec->fkColumn)}, {"op", "="}, {"value", fullId}},
                                                 {{"column", "version"}, {"op", "="}, {"value", version}}})},
                          {"limit", 1}},
                         {}, {Priority::Interactive, {}}),
            completion, [self, docRow](Result<Reply> listed, const Completion<Reply>& out) {
                if (!listed) {
                    out.complete(listed.error());
                    return;
                }
                const Json rows = extractRows(listed.value().payload);
                if (rows.empty() || !rows[0].is_object()) {
                    out.complete(Error{Errc::NotFound, self->spec->missingMessage, "version"});
                    return;
                }
                self->onVersionLoaded(docRow, rows[0]);
            });
    }

    void onVersionLoaded(const Json& docRow, const Json& ver) {
        const std::string storedWriterId = spec->hasSchemaVersion ? (adapter.userId + ":" + rawInstance) : rawInstance;
        baseSet = {{"updated_at", nextAt}};
        if (spec->hasRevision) baseSet["revision"] = docRow.value("revision", std::int64_t{1}) + 1;
        if (spec->hasSchemaVersion) {
            baseSet["schema_version"] = schemaVer;
            baseSet["last_writer_instance"] = storedWriterId;
        }
        fileData.id = fullId;
        switch (spec->kind) {
        case DocumentKind::Workflow: {
            const Json graphVal = ver.contains("graph")
                                      ? (ver["graph"].is_string()
                                             ? Json::parse(ver["graph"].get_ref<const std::string&>(), nullptr, false)
                                             : ver["graph"])
                                      : Json::object();
            if (graphVal.is_discarded() || !graphVal.is_object()) {
                completion.complete(Error{Errc::Corrupt, "workflow version graph is not a JSON object", "graph"});
                return;
            }
            baseSet["graph"] = graphVal;
            refSource = graphVal.dump();
            fileData.graphJson = refSource;
            fileData.description = jsonString(docRow, "description");
            if (const auto tIt = docRow.find("tags"); tIt != docRow.end() && !tIt->is_null()) {
                fileData.tagsJson = tIt->is_string() ? tIt->get<std::string>() : tIt->dump();
            } else {
                fileData.tagsJson = "[]";
            }
            if (const auto rIt = docRow.find("run_mode"); rIt != docRow.end() && rIt->is_string()) {
                fileData.runMode = rIt->get<std::string>();
            }
            if (const auto sIt = docRow.find("settings"); sIt != docRow.end() && !sIt->is_null()) {
                fileData.settingsJson = sIt->is_string() ? sIt->get<std::string>() : sIt->dump();
            }
            break;
        }
        case DocumentKind::Timeline: {
            const std::string docStr = ver.contains("document") && ver["document"].is_string()
                                           ? ver["document"].get<std::string>()
                                           : ver.value("document", Json::object()).dump();
            baseSet["document"] = docStr;
            if (ver.contains("fps")) baseSet["fps"] = ver["fps"];
            if (ver.contains("width")) baseSet["width"] = ver["width"];
            if (ver.contains("height")) baseSet["height"] = ver["height"];
            if (ver.contains("duration_ms")) baseSet["duration_ms"] = ver["duration_ms"];
            refSource = docStr;
            fileData.documentJson = docStr;
            fileData.fps = ver.value("fps", std::int64_t{30});
            fileData.width = ver.value("width", std::int64_t{1920});
            fileData.height = ver.value("height", std::int64_t{1080});
            fileData.durationMs = ver.value("duration_ms", std::int64_t{0});
            break;
        }
        case DocumentKind::ImageDocument: {
            const std::string docStr = ver.contains("document") && ver["document"].is_string()
                                           ? ver["document"].get<std::string>()
                                           : ver.value("document", Json::object()).dump();
            baseSet["document"] = docStr;
            if (ver.contains("width")) baseSet["width"] = ver["width"];
            if (ver.contains("height")) baseSet["height"] = ver["height"];
            if (ver.contains("background_color")) baseSet["background_color"] = ver["background_color"];
            Json refProj = {{"document", Json::parse(docStr, nullptr, false)}};
            if (const std::string thumb = jsonString(docRow, "thumbnail_asset_id"); !thumb.empty()) {
                refProj["thumbnail_asset_id"] = thumb;
            }
            refSource = refProj.dump();
            fileData.documentJson = docStr;
            fileData.width = ver.value("width", std::int64_t{1024});
            fileData.height = ver.value("height", std::int64_t{1024});
            fileData.backgroundColor = jsonString(ver, "background_color", "#ffffff");
            if (const auto wfIt = docRow.find("workflow_id"); wfIt != docRow.end() && wfIt->is_string()) {
                fileData.workflowId = wfIt->get<std::string>();
            }
            break;
        }
        default: {
            const std::string docStr = ver.contains("document") && ver["document"].is_string()
                                           ? ver["document"].get<std::string>()
                                           : ver.value("document", Json::object()).dump();
            baseSet["document"] = docStr;
            refSource = docStr;
            fileData.documentJson = docStr;
            break;
        }
        }

        auto self = shared_from_this();
        resolveProjectFolderAsync(adapter, projectId, [self](Result<std::optional<fs::path>> folderRes) {
            if (!folderRes) {
                self->completion.complete(folderRes.error());
                return;
            }
            self->folderPath = std::move(folderRes).value();
            if (!self->folderPath.has_value() || self->fileSpec == nullptr) {
                self->submitWrite(self->baseSet, Json::array(), {});
                return;
            }
            const auto work = self->adapter.workLane ? self->adapter.workLane() : nullptr;
            if (!work) {
                self->completion.complete(Error{Errc::Internal, "version restore file sync requires a work lane", "work"});
                return;
            }
            if (const auto rel = safeRelativeKeyPath(self->filePath)) {
                self->relKeyPath = *rel;
                self->stageAndPublish(work);
                return;
            }
            // No file_path recorded yet in a folder-backed project: allocate a safe path on the work lane.
            auto queued = work->post(Priority::Interactive, [self, work](std::stop_token stop) {
                if (stop.stop_requested() || self->completion.stopToken().stop_requested()) {
                    self->completion.complete(nodetool::detail::cancelled());
                    return;
                }
                std::set<std::string> taken;
                std::error_code ec;
                const fs::path kindDir = *self->folderPath / wire::pathFromUtf8(self->fileSpec->directory);
                for (fs::directory_iterator it(kindDir, ec), end; !ec && it != end; it.increment(ec)) {
                    taken.insert(lowerAscii(wire::pathUtf8(it->path().filename())));
                }
                auto allocated = allocateDocumentFilePath(self->spec->kind, self->docName, taken, {});
                if (!allocated) {
                    self->completion.complete(allocated.error());
                    return;
                }
                const auto rel = safeRelativeKeyPath(allocated.value());
                if (!rel) {
                    self->completion.complete(Error{Errc::Invalid, "allocated file path is not safe", "file_path"});
                    return;
                }
                self->filePath = std::move(allocated).value();
                self->relKeyPath = *rel;
                self->expectFileHash.reset();
                self->stageAndPublish(work);
            });
            if (!queued) self->completion.complete(queued.error());
        });
    }

    void stageAndPublish(const std::shared_ptr<Lane>& work) {
        if (completion.stopToken().stop_requested()) {
            completion.complete(nodetool::detail::cancelled());
            return;
        }
        const std::string stageName = wire::pathUtf8(relKeyPath.filename());
        auto self = shared_from_this();
        documents::detail::link(
            adapter.call("assets.stage",
                         {{"projectId", projectId},
                          {"name", stageName.empty() ? std::string("document.json") : stageName},
                          {"contentType", std::string(fileSpec->contentType)}},
                         {}, {Priority::Interactive, {}}),
            completion, [self, work](Result<Reply> stageReply, const Completion<Reply>& out) {
                if (!stageReply) {
                    out.complete(stageReply.error());
                    return;
                }
                const std::string handle = jsonString(stageReply.value().result, "handle");
                const std::string stagePath = jsonString(stageReply.value().result, "path");
                if (handle.empty() || stagePath.empty()) {
                    out.complete(Error{Errc::Corrupt, "assets.stage returned no handle or path", {}});
                    return;
                }
                auto queued = work->post(Priority::Interactive, [self, handle, stagePath](std::stop_token stop) {
                    if (stop.stop_requested() || self->completion.stopToken().stop_requested()) {
                        discardStageQuietly(self->adapter, handle);
                        self->completion.complete(nodetool::detail::cancelled());
                        return;
                    }
                    auto formatted = formatDocumentProjectFile(self->spec->kind, self->fileData);
                    if (!formatted) {
                        discardStageQuietly(self->adapter, handle);
                        self->completion.complete(formatted.error());
                        return;
                    }
                    const std::string& bytes = formatted.value();
                    {
                        std::ofstream outFile(wire::pathFromUtf8(stagePath), std::ios::binary | std::ios::trunc);
                        outFile.write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
                        outFile.flush();
                        if (!outFile.good()) {
                            discardStageQuietly(self->adapter, handle);
                            self->completion.complete(
                                Error{Errc::Internal, "failed to write staged restored project file", stagePath});
                            return;
                        }
                    }
                    const std::string newHash = wire::sha256Hex(bytes);
                    if (stop.stop_requested() || self->completion.stopToken().stop_requested()) {
                        discardStageQuietly(self->adapter, handle);
                        self->completion.complete(nodetool::detail::cancelled());
                        return;
                    }
                    Json finalSet = self->baseSet;
                    finalSet["file_path"] = self->filePath;
                    finalSet["file_hash"] = newHash;
                    finalSet["file_error"] = nullptr;
                    const fs::path absTarget = *self->folderPath / self->relKeyPath;
                    Json files = Json::array({{{"publish", wire::pathUtf8(absTarget)},
                                               {"staged", handle},
                                               {"expectHash",
                                                (self->expectFileHash.has_value() && !self->expectFileHash->empty())
                                                    ? Json(*self->expectFileHash)
                                                    : Json(nullptr)}}});
                    self->submitWrite(std::move(finalSet), std::move(files), handle);
                });
                if (!queued) {
                    discardStageQuietly(self->adapter, handle);
                    out.complete(queued.error());
                }
            });
    }

    void submitWrite(Json finalSet, Json files, std::string stagedHandle) {
        const std::vector<std::string> refs = documents::refsOf(refSource);
        const std::string contentHash = wire::sha256Hex(refSource);
        RowsWriteRequest req;
        req.mutationId = transport::randomHex32();
        req.writerId = rawInstance;
        req.ops = Json::array({
            {{"patch", std::string(documentKindName(spec->kind))},
             {"id", fullId},
             {"expect", {{"updated_at", baseAt}}},
             {"keepPrevious", {{"label", "Before restore to v" + std::to_string(version)}}},
             {"set", std::move(finalSet)}},
            {{"replaceRefs", std::string(spec->refType)},
             {"documentId", fullId},
             {"versionId", "current:" + contentHash},
             {"contentHash", contentHash},
             {"writtenAt", nextAt},
             {"refs", refs},
             {"scopes", Json::array({"viewer", "editor"})}},
        });
        req.files = std::move(files);
        Json rev = {{"updatedAt", nextAt}};
        if (spec->hasSchemaVersion) rev["schemaVersion"] = schemaVer;
        req.events = Json::array({{{"kind", std::string(documentKindName(spec->kind))},
                                   {"id", fullId},
                                   {"projectId", projectId},
                                   {"change", "updated"},
                                   {"revision", rev}}});
        CallOptions wOpts;
        wOpts.priority = Priority::Interactive;
        wOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric),
                                     std::string(wire::capability::kRowsReplaceRefs)};
        auto self = shared_from_this();
        documents::detail::link(
            rowsWriteAdapter(adapter, std::move(req), std::move(wOpts)), completion,
            [self, stagedHandle = std::move(stagedHandle)](Result<RowsWriteReply> written,
                                                           const Completion<Reply>& last) mutable {
                if (!written) {
                    discardStageQuietly(self->adapter, std::move(stagedHandle));
                    // W3P2-4: never blindly retry a `file_changed` conflict with `actualHash` during
                    // version restore, because doing so would overwrite unincorporated edits on disk.
                    last.complete(written.error());
                    return;
                }
                last.complete(Reply{Json{{"restoredVersion", self->version},
                                         {"revision", {{"updatedAt", self->nextAt}, {"schemaVersion", self->schemaVer}}},
                                         {"projectId", self->projectId},
                                         {"afterCommit", Json::array()}},
                                    {}});
            });
    }
};

} // namespace

Op<Bytes> documentVersion(Client& client, DocumentKind kind, std::string id, int version) {
    const RawClientAdapter adapter = makeRawAdapter(client);
    if (!adapter.supports(wire::capability::kStoreGeneric)) {
        return detail::failedOp<Bytes>(Error{Errc::Unsupported, "documents.version requires store.generic.v1",
                                             std::string(wire::capability::kStoreGeneric)});
    }
    if (version < 1) return detail::failedOp<Bytes>(Error{Errc::Invalid, "documents.version needs a version number from 1", "version"});
    const VersionSpec* spec = findSpec(kind);
    if (spec == nullptr) {
        return detail::failedOp<Bytes>(Error{Errc::Unsupported, std::string("a ") + std::string(documentKindName(kind)) + " keeps no versions", {}});
    }

    Completion<Bytes> done;
    auto op = done.operation();
    CallOptions getOpts;
    getOpts.priority = Priority::Interactive;
    getOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
    documents::detail::link(
        getRowGeneric(adapter, std::string(documentKindName(kind)), id, Json::array({"id"}), std::move(getOpts)),
        done, [adapter, spec, id, version](Result<Reply> got, const Completion<Bytes>& out) {
            if (!got) {
                out.complete(got.error());
                return;
            }
            const Json docRow = Json::parse(detail::textOf(got.value().payload), nullptr, false);
            if (docRow.is_discarded() || docRow.is_null() || !docRow.is_object()) {
                out.complete(Error{Errc::NotFound, std::string(documentKindName(spec->kind)) + " not found", "id"});
                return;
            }
            const std::string fullId = jsonString(docRow, "id", id);
            CallOptions listOpts;
            listOpts.priority = Priority::Interactive;
            listOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
            documents::detail::link(
                adapter.call("rows.list",
                             {{"kind", std::string(spec->versionKind)},
                              {"where", Json::array({{{"column", std::string(spec->fkColumn)}, {"op", "="}, {"value", fullId}},
                                                     {{"column", "version"}, {"op", "="}, {"value", version}}})},
                              {"limit", 1}},
                             {}, std::move(listOpts)),
                out, [spec](Result<Reply> listed, const Completion<Bytes>& last) {
                    if (!listed) {
                        last.complete(listed.error());
                        return;
                    }
                    const Json rows = extractRows(listed.value().payload);
                    if (rows.empty() || !rows[0].is_object()) {
                        last.complete(Error{Errc::NotFound, spec->missingMessage, "version"});
                        return;
                    }
                    Json row = rows[0];
                    if (const auto cIt = row.find(spec->contentColumn); cIt != row.end() && cIt->is_string()) {
                        Json parsed = Json::parse(cIt->get_ref<const std::string&>(), nullptr, false);
                        if (parsed.is_discarded() || !parsed.is_object()) {
                            last.complete(Error{Errc::Corrupt, "version content is not a valid JSON object", spec->contentColumn});
                            return;
                        }
                        row[spec->contentColumn] = std::move(parsed);
                    }
                    if (!spec->editable) {
                        if (const auto wgIt = row.find("workflow_graphs"); wgIt != row.end() && wgIt->is_string()) {
                            Json parsed = Json::parse(wgIt->get_ref<const std::string&>(), nullptr, false);
                            if (!parsed.is_discarded()) row["workflow_graphs"] = std::move(parsed);
                        }
                        if (row.contains("released") && row["released"].is_number_integer()) {
                            row["released"] = row["released"].get<int>() != 0;
                        }
                    }
                    last.complete(detail::bytesOf(row.dump()));
                });
        });
    return op;
}

Op<Reply> createDocumentVersion(Client& client, DocumentKind kind, std::string id, std::optional<std::string> name) {
    const RawClientAdapter adapter = makeRawAdapter(client);
    if (!adapter.supports(wire::capability::kStoreGeneric)) {
        return detail::failedOp<Reply>(Error{Errc::Unsupported, "documents.createVersion requires store.generic.v1",
                                             std::string(wire::capability::kStoreGeneric)});
    }
    const VersionSpec* spec = findSpec(kind);
    if (spec == nullptr) {
        return detail::failedOp<Reply>(Error{Errc::Unsupported, std::string("a ") + std::string(documentKindName(kind)) + " keeps no versions", {}});
    }
    if (!spec->editable) {
        return detail::failedOp<Reply>(Error{Errc::Unsupported, "documents.createVersion does not serve the kind application", {}});
    }
    if (kind != DocumentKind::Workflow && name.has_value() && utf16Length(*name) > kMaxNameLength) {
        return detail::failedOp<Reply>(Error{Errc::Invalid, "name must be a string of at most 200 characters", "name"});
    }

    Json cols = Json::array({"id", "user_id"});
    switch (kind) {
    case DocumentKind::Workflow: cols.push_back("graph"); break;
    case DocumentKind::Timeline:
        cols.push_back("fps");
        cols.push_back("width");
        cols.push_back("height");
        cols.push_back("duration_ms");
        cols.push_back("document");
        break;
    case DocumentKind::ImageDocument:
        cols.push_back("width");
        cols.push_back("height");
        cols.push_back("background_color");
        cols.push_back("document");
        break;
    default: cols.push_back("document"); break;
    }

    Completion<Reply> done;
    auto op = done.operation();
    CallOptions getOpts;
    getOpts.priority = Priority::Interactive;
    getOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
    documents::detail::link(
        getRowGeneric(adapter, std::string(documentKindName(kind)), id, std::move(cols), std::move(getOpts)),
        done, [adapter, spec, id, name](Result<Reply> got, const Completion<Reply>& out) {
            if (!got) {
                out.complete(got.error());
                return;
            }
            const Json docRow = Json::parse(detail::textOf(got.value().payload), nullptr, false);
            if (docRow.is_discarded() || docRow.is_null() || !docRow.is_object()) {
                out.complete(Error{Errc::NotFound, std::string(documentKindName(spec->kind)) + " not found", "id"});
                return;
            }
            const std::string fullId = jsonString(docRow, "id", id);
            CallOptions listOpts;
            listOpts.priority = Priority::Interactive;
            listOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
            documents::detail::link(
                adapter.call("rows.list",
                             {{"kind", std::string(spec->versionKind)},
                              {"where", Json::array({{{"column", std::string(spec->fkColumn)}, {"op", "="}, {"value", fullId}}})},
                              {"order", Json::array({{{"column", "version"}, {"direction", "desc"}}})},
                              {"limit", 1},
                              {"columns", Json::array({"version"})}},
                             {}, std::move(listOpts)),
                out, [adapter, spec, docRow, fullId, name](Result<Reply> listed, const Completion<Reply>& nextOut) {
                    if (!listed) {
                        nextOut.complete(listed.error());
                        return;
                    }
                    std::int64_t nextVer = 1;
                    const Json rows = extractRows(listed.value().payload);
                    if (!rows.empty() && rows[0].is_object() && rows[0].contains("version") && rows[0]["version"].is_number_integer()) {
                        nextVer = rows[0]["version"].get<std::int64_t>() + 1;
                    }
                    Json values = {{"id", transport::randomHex32()},
                                   {spec->fkColumn, fullId},
                                   {"user_id", jsonString(docRow, "user_id", adapter.userId)},
                                   {"name", name ? Json(*name) : Json(nullptr)},
                                   {"version", nextVer},
                                   {"save_type", "manual"},
                                   {"created_at", nowIso()}};
                    switch (spec->kind) {
                    case DocumentKind::Workflow:
                        values["description"] = nullptr;
                        values["graph"] = docRow.contains("graph") ? docRow["graph"] : Json::object();
                        break;
                    case DocumentKind::Timeline:
                        values["fps"] = docRow.value("fps", 30);
                        values["width"] = docRow.value("width", 1920);
                        values["height"] = docRow.value("height", 1080);
                        values["duration_ms"] = docRow.value("duration_ms", 0);
                        values["document"] = docRow.contains("document") && docRow["document"].is_string()
                                                 ? docRow["document"].get<std::string>()
                                                 : docRow.value("document", Json::object()).dump();
                        break;
                    case DocumentKind::ImageDocument:
                        values["width"] = docRow.value("width", 1024);
                        values["height"] = docRow.value("height", 1024);
                        values["background_color"] = jsonString(docRow, "background_color", "#ffffff");
                        values["document"] = docRow.contains("document") && docRow["document"].is_string()
                                                 ? docRow["document"].get<std::string>()
                                                 : docRow.value("document", Json::object()).dump();
                        break;
                    default:
                        values["document"] = docRow.contains("document") && docRow["document"].is_string()
                                                 ? docRow["document"].get<std::string>()
                                                 : docRow.value("document", Json::object()).dump();
                        break;
                    }
                    RowsWriteRequest req;
                    req.mutationId = transport::randomHex32();
                    req.ops = Json::array({{{"put", std::string(spec->versionKind)}, {"values", std::move(values)}}});
                    CallOptions wOpts;
                    wOpts.priority = Priority::Interactive;
                    wOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
                    documents::detail::link(
                        rowsWriteAdapter(adapter, std::move(req), std::move(wOpts)), nextOut,
                        [spec](Result<RowsWriteReply> written, const Completion<Reply>& last) {
                            if (!written) {
                                last.complete(written.error());
                                return;
                            }
                            if (!written.value().results.is_array() || written.value().results.empty() ||
                                !written.value().results[0].is_object()) {
                                last.complete(Error{Errc::Corrupt, "version create returned no row", {}});
                                return;
                            }
                            Json ver = stripContent(written.value().results[0], *spec);
                            last.complete(Reply{Json{{"version", std::move(ver)}}, {}});
                        });
                });
        });
    return op;
}

Op<Reply> renameDocumentVersion(Client& client, DocumentKind kind, std::string id, int version,
                                std::optional<std::string> name) {
    const RawClientAdapter adapter = makeRawAdapter(client);
    if (!adapter.supports(wire::capability::kStoreGeneric)) {
        return detail::failedOp<Reply>(Error{Errc::Unsupported, "documents.renameVersion requires store.generic.v1",
                                             std::string(wire::capability::kStoreGeneric)});
    }
    if (version < 1) return detail::failedOp<Reply>(Error{Errc::Invalid, "documents.renameVersion needs a version number from 1", "version"});
    const VersionSpec* spec = findSpec(kind);
    if (spec == nullptr) {
        return detail::failedOp<Reply>(Error{Errc::Unsupported, std::string("a ") + std::string(documentKindName(kind)) + " keeps no versions", {}});
    }
    if (!spec->editable) {
        return detail::failedOp<Reply>(Error{Errc::Unsupported, "documents.renameVersion does not serve the kind application", {}});
    }
    if (name.has_value()) {
        if (utf16Length(*name) > kMaxNameLength) {
            return detail::failedOp<Reply>(Error{Errc::Invalid, "name must be a string of at most 200 characters", "name"});
        }
        *name = trimmed(*name);
        if (name->empty()) name.reset();
    }

    Completion<Reply> done;
    auto op = done.operation();
    CallOptions getOpts;
    getOpts.priority = Priority::Interactive;
    getOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
    documents::detail::link(
        getRowGeneric(adapter, std::string(documentKindName(kind)), id, Json::array({"id"}), std::move(getOpts)),
        done, [adapter, spec, id, version, name](Result<Reply> got, const Completion<Reply>& out) {
            if (!got) {
                out.complete(got.error());
                return;
            }
            const Json docRow = Json::parse(detail::textOf(got.value().payload), nullptr, false);
            if (docRow.is_discarded() || docRow.is_null() || !docRow.is_object()) {
                out.complete(Error{Errc::NotFound, std::string(documentKindName(spec->kind)) + " not found", "id"});
                return;
            }
            const std::string fullId = jsonString(docRow, "id", id);
            documents::detail::link(
                adapter.call("rows.list",
                             {{"kind", std::string(spec->versionKind)},
                              {"where", Json::array({{{"column", std::string(spec->fkColumn)}, {"op", "="}, {"value", fullId}},
                                                     {{"column", "version"}, {"op", "="}, {"value", version}}})},
                              {"limit", 1},
                              {"columns", Json::array({"id"})}},
                             {}, {Priority::Interactive, {}}),
                out, [adapter, spec, name](Result<Reply> listed, const Completion<Reply>& nextOut) {
                    if (!listed) {
                        nextOut.complete(listed.error());
                        return;
                    }
                    const Json rows = extractRows(listed.value().payload);
                    if (rows.empty() || !rows[0].is_object()) {
                        nextOut.complete(Error{Errc::NotFound, spec->missingMessage, "version"});
                        return;
                    }
                    const std::string rowId = jsonString(rows[0], "id");
                    RowsWriteRequest req;
                    req.mutationId = transport::randomHex32();
                    req.ops = Json::array({{{"patch", std::string(spec->versionKind)},
                                            {"id", rowId},
                                            {"expect", {{"id", rowId}}},
                                            {"set", {{"name", name ? Json(*name) : Json(nullptr)}}}}});
                    CallOptions wOpts;
                    wOpts.priority = Priority::Interactive;
                    wOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
                    documents::detail::link(
                        rowsWriteAdapter(adapter, std::move(req), std::move(wOpts)), nextOut,
                        [spec](Result<RowsWriteReply> written, const Completion<Reply>& last) {
                            if (!written) {
                                last.complete(written.error());
                                return;
                            }
                            if (!written.value().results.is_array() || written.value().results.empty() ||
                                !written.value().results[0].is_object()) {
                                last.complete(Error{Errc::Corrupt, "version rename returned no row", {}});
                                return;
                            }
                            Json ver = stripContent(written.value().results[0], *spec);
                            last.complete(Reply{Json{{"version", std::move(ver)}}, {}});
                        });
                });
        });
    return op;
}

Op<Reply> deleteDocumentVersion(Client& client, DocumentKind kind, std::string id, int version) {
    const RawClientAdapter adapter = makeRawAdapter(client);
    if (!adapter.supports(wire::capability::kStoreGeneric)) {
        return detail::failedOp<Reply>(Error{Errc::Unsupported, "documents.deleteVersion requires store.generic.v1",
                                             std::string(wire::capability::kStoreGeneric)});
    }
    if (version < 1) return detail::failedOp<Reply>(Error{Errc::Invalid, "documents.deleteVersion needs a version number from 1", "version"});
    const VersionSpec* spec = findSpec(kind);
    if (spec == nullptr) {
        return detail::failedOp<Reply>(Error{Errc::Unsupported, std::string("a ") + std::string(documentKindName(kind)) + " keeps no versions", {}});
    }
    if (!spec->editable) {
        return detail::failedOp<Reply>(Error{Errc::Unsupported, "documents.deleteVersion does not serve the kind application", {}});
    }

    Completion<Reply> done;
    auto op = done.operation();
    CallOptions getOpts;
    getOpts.priority = Priority::Interactive;
    getOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
    documents::detail::link(
        getRowGeneric(adapter, std::string(documentKindName(kind)), id, Json::array({"id"}), std::move(getOpts)),
        done, [adapter, spec, id, version](Result<Reply> got, const Completion<Reply>& out) {
            if (!got) {
                out.complete(got.error());
                return;
            }
            const Json docRow = Json::parse(detail::textOf(got.value().payload), nullptr, false);
            if (docRow.is_discarded() || docRow.is_null() || !docRow.is_object()) {
                out.complete(Error{Errc::NotFound, std::string(documentKindName(spec->kind)) + " not found", "id"});
                return;
            }
            const std::string fullId = jsonString(docRow, "id", id);
            documents::detail::link(
                adapter.call("rows.list",
                             {{"kind", std::string(spec->versionKind)},
                              {"where", Json::array({{{"column", std::string(spec->fkColumn)}, {"op", "="}, {"value", fullId}},
                                                     {{"column", "version"}, {"op", "="}, {"value", version}}})},
                              {"limit", 1},
                              {"columns", Json::array({"id"})}},
                             {}, {Priority::Interactive, {}}),
                out, [adapter, spec, version](Result<Reply> listed, const Completion<Reply>& nextOut) {
                    if (!listed) {
                        nextOut.complete(listed.error());
                        return;
                    }
                    const Json rows = extractRows(listed.value().payload);
                    if (rows.empty() || !rows[0].is_object()) {
                        nextOut.complete(Error{Errc::NotFound, spec->missingMessage, "version"});
                        return;
                    }
                    const std::string verId = jsonString(rows[0], "id");
                    RowsWriteRequest req;
                    req.mutationId = transport::randomHex32();
                    req.ops = Json::array({{{"delete", std::string(spec->versionKind)},
                                            {"id", verId},
                                            {"expect", {{"id", verId}}}}});
                    CallOptions wOpts;
                    wOpts.priority = Priority::Interactive;
                    wOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
                    documents::detail::link(
                        rowsWriteAdapter(adapter, std::move(req), std::move(wOpts)), nextOut,
                        [version](Result<RowsWriteReply> written, const Completion<Reply>& last) {
                            if (!written) last.complete(written.error());
                            else last.complete(Reply{Json{{"deletedVersion", version}}, {}});
                        });
                });
        });
    return op;
}

Op<Reply> restoreDocumentVersion(Client& client, DocumentKind kind, std::string id, int version,
                                 std::string editingInstance) {
    const RawClientAdapter adapter = makeRawAdapter(client);
    if (!adapter.supports(wire::capability::kStoreGeneric) || !adapter.supports(wire::capability::kRowsReplaceRefs)) {
        const char* missing = !adapter.supports(wire::capability::kStoreGeneric)
                                  ? wire::capability::kStoreGeneric.data()
                                  : wire::capability::kRowsReplaceRefs.data();
        return detail::failedOp<Reply>(Error{Errc::Unsupported, "documents.restoreVersion requires generic store", missing});
    }
    if (!editingInstance.empty() && !documents::detail::mutationIdValid(editingInstance)) {
        return detail::failedOp<Reply>(
            Error{Errc::Invalid, "editingInstance must be 32 lowercase hex characters", "editingInstance"});
    }
    if (version < 1) return detail::failedOp<Reply>(Error{Errc::Invalid, "documents.restoreVersion needs a version number from 1", "version"});
    const VersionSpec* spec = findSpec(kind);
    if (spec == nullptr) {
        return detail::failedOp<Reply>(Error{Errc::Unsupported, std::string("a ") + std::string(documentKindName(kind)) + " keeps no versions", {}});
    }
    if (!spec->editable) {
        return detail::failedOp<Reply>(Error{Errc::Unsupported, "documents.restoreVersion does not serve the kind application", {}});
    }

    auto state = std::make_shared<GenericRestoreState>();
    state->adapter = adapter;
    state->spec = spec;
    state->fileSpec = documentFileSpec(kind);
    state->requestedId = std::move(id);
    state->version = version;
    state->editingInstance = std::move(editingInstance);
    auto op = state->completion.operation();
    state->start();
    return op;
}

} // namespace nodetool::daemon
