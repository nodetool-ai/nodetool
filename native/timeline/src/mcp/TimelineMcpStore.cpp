#include "mcp/TimelineMcpStore.h"

#include "StoryDrafts.h"
#include "assets/librarypreview/PreviewDuration.h"
#include "preview/FfmpegSource.h"
#include "server/TimelineHost.h"
#include "ui/MediaPreviews.h"

#include <nodetool/documents/documents.h>
#include <nodetool/rows/rows.h>
#include <nodetool/rows/typed.h>
#if defined(NODETOOL_APP_HOST_DAEMON)
#include <nodetool/daemon/client.h>
#endif

#include <QBuffer>
#include <QByteArray>
#include <QDateTime>
#include <QTimeZone>
#include <QFile>
#include <QFileInfo>
#include <QImage>
#include <QImageReader>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QMetaObject>
#include <QString>
#include <QTemporaryDir>
#include <QThreadPool>
#include <QTimer>
#include <QUuid>

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <exception>
#include <map>
#include <optional>
#include <set>
#include <stop_token>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace nt::mcp {
namespace {

using nodetool::mcp::Json;
using Reply = nodetool::mcp::CodeRunner::Reply;
using CallDone = nodetool::mcp::ToolProvider::CallDone;
using HostPtr = std::shared_ptr<nt::server::TimelineHost>;
using WeakHost = std::weak_ptr<nt::server::TimelineHost>;
using nodetool::rows::Kind;
using DocKind = nodetool::documents::DocumentKind;

constexpr const char* kNeedsLocal = "This command needs a local project. Open a local project in NodeTool Timeline, then retry.";
constexpr const char* kNeedsDaemon =
    "This command needs the NodeTool document daemon, which this app does not run now. "
    "Start NodeTool Timeline with NODETOOL_DAEMON=1, then retry.";
constexpr const char* kHostClosed = "The project closed before the command finished.";
constexpr const char* kNeedsServer = "This needs a NodeTool server.";
constexpr const char* kOpNeedsServer = "This op needs a NodeTool server";
constexpr const char* kLoraNeedsServer = "lora and palette need a NodeTool server: this app's store cannot write them.";
// The schema text of the two arguments, which the Node tools of the same name take.
constexpr const char* kLoraArgument = "A trained LoRA ref. It needs a NodeTool server: this app refuses it.";
constexpr const char* kPaletteArgument = "A style palette. It needs a NodeTool server: this app refuses it.";

// The long side of an image that view_image answers.
constexpr int kMaxImageSide = 1568;
constexpr qint64 kMaxPathBytes = 512LL * 1024 * 1024;
constexpr qint64 kMaxBase64Bytes = 32LL * 1024 * 1024;
constexpr int kDefaultAwaitSeconds = 300;
constexpr int kMaxAwaitSeconds = 600;
constexpr int kPollMs = 1000;
constexpr int kMaxSaveAttempts = 3;
// The rows a prefix lookup reads: an asset or entity list of one project.
constexpr int kScanRows = 10000;
constexpr int kEntityScan = 1000;
// The smallest page that generations.list reads while it filters on status.
constexpr int kStatusPage = 100;
// The most generations a clip_id filter names: the daemon's limit of an `in` filter.
constexpr int kMaxClipGenerations = 1000;
constexpr int kJpegQuality = 85;

// ---- JSON helpers ------------------------------------------------------------

Json refusal(std::string message) { return Json{{"ok", false}, {"error", std::move(message)}}; }

std::string text(const Json& object, const char* key) {
    if (!object.is_object()) return {};
    const auto it = object.find(key);
    return it != object.end() && it->is_string() ? it->get<std::string>() : std::string();
}

bool has(const Json& object, const char* key) { return object.is_object() && object.contains(key); }

std::optional<double> number(const Json& object, const char* key) {
    if (!object.is_object()) return std::nullopt;
    const auto it = object.find(key);
    if (it == object.end() || !it->is_number()) return std::nullopt;
    return it->get<double>();
}

// A number as JSON: an integer when it has no fraction, so 3 reads as 3, not 3.0.
Json numberJson(double value) {
    if (std::isfinite(value) && value == std::trunc(value) && std::abs(value) < 9.0e15) return static_cast<std::int64_t>(value);
    return value;
}

int intArg(const Json& object, const char* key, int fallback, int low, int high) {
    const auto value = number(object, key);
    if (!value || !std::isfinite(*value)) return fallback;
    return static_cast<int>(std::clamp(std::trunc(*value), double(low), double(high)));
}

const Json& arrayOf(const Json& object, const char* key) {
    static const Json kEmpty = Json::array();
    if (!object.is_object()) return kEmpty;
    const auto it = object.find(key);
    return it != object.end() && it->is_array() ? *it : kEmpty;
}
// A reference into a temporary would dangle.
const Json& arrayOf(Json&& object, const char* key) = delete;

// The JSON of a reply body. Null when the body is empty or no JSON.
Json parseBytes(const nodetool::Bytes& bytes) {
    const auto view = bytes.view();
    const auto* begin = reinterpret_cast<const char*>(view.data());
    Json parsed = Json::parse(begin, begin + view.size(), nullptr, false);
    return parsed.is_discarded() ? Json() : parsed;
}

// One member of an object, or null. Never throws on a value of another type.
Json field(const Json& object, const char* key) {
    if (!object.is_object()) return nullptr;
    const auto it = object.find(key);
    return it != object.end() ? *it : Json();
}

bool isHex(std::string_view value, std::size_t size) {
    return value.size() == size && std::all_of(value.begin(), value.end(), [](char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); });
}

bool isStringArray(const Json& value) {
    return value.is_array() && std::all_of(value.begin(), value.end(), [](const Json& item) { return item.is_string(); });
}

std::string newId() { return QUuid::createUuid().toString(QUuid::Id128).toStdString(); }

QString qs(const std::string& value) { return QString::fromStdString(value); }

QJsonValue toQt(const Json& value) {
    const auto parsed = QJsonDocument::fromJson(QByteArray::fromStdString(Json::array({value}).dump()));
    return parsed.array().isEmpty() ? QJsonValue() : parsed.array().at(0);
}

Json fromQt(const QJsonObject& object) {
    return Json::parse(QJsonDocument(object).toJson(QJsonDocument::Compact).toStdString(), nullptr, false);
}

// Case-insensitive containment, as String.prototype.toLowerCase().includes reads it.
bool containsText(const std::string& haystack, const QString& lowered) {
    return lowered.isEmpty() || qs(haystack).toLower().contains(lowered);
}

std::string errorText(const nodetool::Error& error) {
    if (error.code == nodetool::Errc::Offline && error.subject == "outcome_unknown") {
        return "The connection to the document daemon was lost after the request left, so the change may have landed. "
               "Read the item again before you retry.";
    }
    if (error.code == nodetool::Errc::Cancelled) return "The request was cancelled.";
    return error.message.empty() ? std::string("The store refused the request.") : error.message;
}

// ---- IDs (root AGENTS.md, Resource ID Principles) ----------------------------

// One id, or the text that refuses it. Value.
struct Resolved {
    std::string id;
    std::string error;
};

// An exact 12-hex prefix resolves when one generated id of the scope starts with it.
Resolved resolvePrefix(const std::string& prefix, const std::vector<std::string>& ids, std::string_view one, std::string_view many,
                       std::string_view scope) {
    std::vector<std::string> matches;
    for (const auto& id : ids) {
        if (isHex(id, 32) && id.starts_with(prefix) && std::find(matches.begin(), matches.end(), id) == matches.end()) matches.push_back(id);
    }
    if (matches.size() == 1) return {matches.front(), {}};
    if (matches.empty()) {
        return {{}, "No " + std::string(one) + " " + std::string(scope) + " has an id that starts with " + prefix + "."};
    }
    return {{},
            "The id prefix " + prefix + " is ambiguous: it matches " + std::to_string(matches.size()) + " " + std::string(many) + " " +
                std::string(scope) + ". Pass the full 32-character id."};
}

// ---- Receivers ---------------------------------------------------------------

struct DeleteLater {
    void operator()(QObject* object) const noexcept {
        if (object) object->deleteLater();
    }
};

// Thread-safe post onto the UI thread through an owned anchor, which
// deleteLater() frees on the UI thread. Construct on the UI thread.
class UiReceiver final : public nodetool::Receiver {
public:
    UiReceiver() : m_anchor(std::make_unique<QObject>().release()) {}
    ~UiReceiver() override = default;
    UiReceiver(const UiReceiver&) = delete;
    UiReceiver& operator=(const UiReceiver&) = delete;
    void post(std::function<void()> fn) override { QMetaObject::invokeMethod(m_anchor.get(), std::move(fn), Qt::QueuedConnection); }

private:
    std::unique_ptr<QObject, DeleteLater> m_anchor;
};

// ---- Assets ------------------------------------------------------------------

Json assetSummary(const Json& row) {
    Json out{{"id", text(row, "id")}, {"name", text(row, "name")}, {"content_type", text(row, "content_type")}};
    for (const char* key : {"size", "duration"}) {
        if (const auto value = number(row, key)) out[key] = numberJson(*value);
    }
    for (const char* key : {"parent_id", "created_at"}) {
        if (const auto value = text(row, key); !value.empty()) out[key] = value;
    }
    if (const auto metadata = row.find("metadata"); metadata != row.end() && metadata->is_object()) {
        if (!out.contains("duration")) {
            if (const auto metaDur = number(*metadata, "duration")) out["duration"] = numberJson(*metaDur);
        }
        if (const auto marker = metadata->find("nodetool_entity"); marker != metadata->end() && marker->is_object()) {
            out["entity"] = Json{{"kind", text(*marker, "kind")}, {"name", text(*marker, "name")}};
        }
    }
    return out;
}

// ---- Generations (packages/agents/src/capabilities/generations.ts) -----------

// deriveGenerationStatus of @nodetool-ai/protocol.
std::string derivedStatus(const Json& row) {
    const auto status = text(row, "status");
    const auto provider = text(row, "provider_status");
    const auto output = text(row, "output_status");
    const auto attachment = text(row, "attachment_status");
    const auto submission = text(row, "submission_status");
    if (status == "interrupted") return "interrupted";
    if (output == "ready" && (provider == "failed" || provider == "cancelled" || status == "failed")) return "needs_attention";
    if (provider == "succeeded" && output == "ready") return "completed";
    if (provider == "cancelled") return "cancelled";
    if (status == "cancelled") return provider == "succeeded" ? "recovering" : "cancelled";
    if (status == "failed" || provider == "failed") return "failed";
    if (output == "unavailable" || output == "retrying" || (attachment == "retrying" && output == "pending") ||
        submission == "submission_unknown") {
        return "needs_attention";
    }
    if (status == "needs_attention") return "needs_attention";
    if (status == "completed" || provider == "succeeded") return "recovering";
    if (provider == "running" || provider == "queued" || submission == "submitted") return "running";
    return text(row, "cancel_requested_at").empty() ? "pending" : "running";
}

// The public states of a generation (PUBLIC_STATUSES of the generations capability).
constexpr std::array<std::string_view, 8> kPublicStatuses{"pending", "running", "recovering", "completed",
                                                          "failed", "cancelled", "needs_attention", "interrupted"};

bool isPublicStatus(std::string_view status) { return std::find(kPublicStatuses.begin(), kPublicStatuses.end(), status) != kPublicStatuses.end(); }

// publicGenerationStatus of the generations capability.
std::string generationStatus(const Json& row) {
    const auto status = text(row, "status");
    if (status == "interrupted") return "interrupted";
    if (text(row, "lifecycle_owner") != "durable") return isPublicStatus(status) ? status : "pending";
    return derivedStatus(row);
}

bool settled(const std::string& status) {
    return status == "completed" || status == "failed" || status == "cancelled" || status == "needs_attention" || status == "interrupted";
}

Json predictionColumns() {
    return Json::array({"id", "status", "lifecycle_owner", "submission_status", "provider_status", "output_status",
                                             "attachment_status", "cancel_requested_at", "provider", "model", "capability", "cost",
                                             "currency", "asset_ids", "created_at", "completed_at", "error"});
}

// generationRecord, compact: the fields an agent reads to decide what to do next.
Json generationRecord(const Json& row) {
    Json out{{"generation_id", text(row, "id")}, {"status", generationStatus(row)}};
    for (const char* key : {"provider", "model", "capability", "currency", "created_at", "completed_at"}) {
        if (const auto value = text(row, key); !value.empty()) out[key] = value;
    }
    if (const auto cost = number(row, "cost")) out["cost"] = numberJson(*cost);
    if (const auto error = text(row, "error"); !error.empty()) out["generation_error"] = error;
    Json ids = Json::array();
    for (const auto& id : arrayOf(row, "asset_ids")) {
        if (id.is_string()) ids.push_back(id);
    }
    out["asset_ids"] = ids;
    return out;
}

void setAssetUris(Json& record) {
    Json uris = Json::array();
    for (const auto& id : arrayOf(record, "asset_ids")) uris.push_back("asset://" + id.get<std::string>());
    record["asset_uris"] = std::move(uris);
}

// ---- Entities (packages/agents/src/capabilities/entities.ts) -----------------

bool isEntityKind(const std::string& kind) { return kind == "character" || kind == "location" || kind == "style" || kind == "prop"; }

Json entityRow(const Json& entity) {
    const auto project = text(entity, "project_id");
    return Json{{"id", text(entity, "id")},
                {"asset_id", text(entity, "id")},
                {"name", text(entity, "name")},
                {"kind", text(entity, "kind")},
                {"descriptor", text(entity, "descriptor")},
                {"project_id", project.empty() ? std::string("default") : project}};
}

QString normalizedName(const std::string& name) { return qs(name).trimmed().toLower(); }

// injectEntities of @nodetool-ai/protocol.
Json injectEntities(const std::string& baseText, const Json& entities, const std::optional<std::set<std::string>>& explicitIds) {
    const QString base = qs(baseText);
    const QString lowered = base.toLower();
    const bool empty = base.trimmed().isEmpty();
    QStringList lines;
    Json references = Json::array();
    Json applied = Json::array();
    std::set<std::string> seen;
    for (const auto& entity : entities) {
        const QString descriptor = qs(text(entity, "descriptor")).trimmed();
        if (descriptor.isEmpty()) continue;
        const QString name = qs(text(entity, "name")).trimmed();
        const bool matches = explicitIds ? explicitIds->contains(text(entity, "id"))
                                         : empty || (!name.isEmpty() && lowered.contains(name.toLower()));
        if (!matches) continue;
        const std::string key = (name + QStringLiteral(": ") + descriptor).toStdString();
        if (!seen.insert(key).second) continue;
        applied.push_back(entityRow(entity));
        lines.append(name.isEmpty() ? QStringLiteral("- ") + descriptor : QStringLiteral("- ") + name + QStringLiteral(": ") + descriptor);
        for (const auto& image : arrayOf(entity, "reference_images")) {
            if (const auto id = text(image, "asset_id"); !id.empty()) references.push_back(id);
        }
    }
    const QString prompt = lines.isEmpty() ? base : base + QStringLiteral("\n\nConsistency references:\n") + lines.join('\n');
    return Json{{"prompt", prompt.toStdString()}, {"referenceAssetIds", references}, {"applied", applied}};
}

// ---- Storyboards (packages/agents/src/capabilities/storyboards.ts) -----------

// emptyStoryboardDocument of the models.
Json emptyStoryboardDocument() {
    return Json{{"screenplay", nullptr}, {"shots", Json::array()}, {"brief", ""},          {"style", ""},
                {"entityIds", Json::array()}, {"aspectRatio", "16:9"},  {"setupStage", "done"}, {"genre", ""},
                {"directorModel", nullptr}, {"imageModel", nullptr},  {"videoModel", nullptr}};
}

std::vector<Json> shotsByIndex(const Json& document) {
    std::vector<Json> shots;
    for (const auto& shot : arrayOf(document, "shots")) shots.push_back(shot);
    std::stable_sort(shots.begin(), shots.end(), [](const Json& a, const Json& b) {
        return number(a, "index").value_or(0) < number(b, "index").value_or(0);
    });
    return shots;
}

bool hasObject(const Json& object, const char* key) {
    const auto it = object.is_object() ? object.find(key) : object.end();
    return object.is_object() && it != object.end() && it->is_object();
}

// get_storyboard's answer. `revision` is the board's updatedAt, which an edit's
// expected_revision names.
Json storyboardSummary(const Json& board, const std::string& revision) {
    const Json& document = board.contains("document") ? board["document"] : Json::object();
    const auto shots = shotsByIndex(document);
    Json out{{"id", text(board, "id")},
             {"revision", revision},
             {"name", text(board, "name")},
             {"brief", text(document, "brief")},
             {"style", text(document, "style")},
             {"aspect_ratio", text(document, "aspectRatio")},
             {"image_model", field(document, "imageModel")},
             {"video_model", field(document, "videoModel")},
             {"entity_ids", arrayOf(document, "entityIds")}};
    if (const auto timeline = text(board, "timelineId"); !timeline.empty()) out["timeline_id"] = timeline;
    if (hasObject(document, "screenplay")) {
        for (const char* key : {"narration", "music_prompt"}) {
            if (const auto value = text(document["screenplay"], key); !value.empty()) out[key] = value;
        }
    }
    Json list = Json::array();
    for (const auto& shot : shots) {
        bool picture = hasObject(shot, "clip");
        if (!picture && hasObject(shot, "covered_by")) {
            const auto cover = text(shot["covered_by"], "shot_id");
            picture = std::any_of(shots.begin(), shots.end(), [&cover](const Json& other) { return text(other, "id") == cover && hasObject(other, "clip"); });
        }
        Json entry{{"id", text(shot, "id")},
                   {"index", static_cast<std::int64_t>(number(shot, "index").value_or(0))},
                   {"action", text(shot, "action")},
                   {"status", text(shot, "status")},
                   {"render_mode", text(shot, "render_mode").empty() ? std::string("keyframe") : text(shot, "render_mode")},
                   {"has_keyframe", hasObject(shot, "keyframe")},
                   {"keyframe_asset_id", hasObject(shot, "keyframe") ? field(shot["keyframe"], "asset_id") : Json()},
                   {"has_clip", picture},
                   {"covered_by", field(shot, "covered_by")}};
        for (const char* key : {"slug", "motion", "dialogue", "narration", "end_state", "sound", "scene_id", "duration_source"}) {
            if (const auto value = text(shot, key); !value.empty()) entry[key] = value;
        }
        for (const char* key : {"camera", "graphics", "production"}) {
            if (hasObject(shot, key)) entry[key] = shot[key];
        }
        if (const auto duration = number(shot, "duration_seconds")) entry["duration_seconds"] = numberJson(*duration);
        if (shot.contains("entity_ids") && shot["entity_ids"].is_array()) entry["entity_ids"] = shot["entity_ids"];
        list.push_back(std::move(entry));
    }
    out["shots"] = std::move(list);
    return out;
}

// One shot of an edit, or the text that refuses the target. Value.
struct ShotTarget {
    QString id;
    QString error;
};

// findShot of the storyboard capability: an id, a unique 12-hex prefix, a
// 0-based index or a slug.
ShotTarget findShot(const QJsonObject& board, const Json& target) {
    const auto shots = shotsByIndex(fromQt(board.value("document").toObject()));
    if (target.is_number_integer() && target.get<std::int64_t>() >= 0) {
        for (const auto& shot : shots) {
            if (number(shot, "index").value_or(-1) == double(target.get<std::int64_t>())) return {qs(text(shot, "id")), {}};
        }
        return {{}, QStringLiteral("No shot has index %1.").arg(target.get<std::int64_t>())};
    }
    if (!target.is_string() || QString::fromStdString(target.get<std::string>()).trimmed().isEmpty()) {
        return {{}, QStringLiteral("target is required: a shot id, slug or non-negative 0-based index. Use target, never shot_id.")};
    }
    const std::string wanted = QString::fromStdString(target.get<std::string>()).trimmed().toStdString();
    std::vector<std::string> ids;
    for (const auto& shot : shots) {
        if (text(shot, "id") == wanted) return {qs(wanted), {}};
        ids.push_back(text(shot, "id"));
    }
    if (isHex(wanted, 12)) {
        const auto resolved = resolvePrefix(wanted, ids, "shot", "shots", "on this storyboard");
        if (resolved.error.empty()) return {qs(resolved.id), {}};
        if (resolved.error.find("ambiguous") != std::string::npos) return {{}, qs(resolved.error)};
    }
    bool integral = false;
    const int index = qs(wanted).toInt(&integral);
    if (integral && index >= 0) {
        for (const auto& shot : shots) {
            if (number(shot, "index").value_or(-1) == double(index)) return {qs(text(shot, "id")), {}};
        }
    }
    const QString slug = qs(wanted).toLower();
    for (const auto& shot : shots) {
        if (qs(text(shot, "slug")).trimmed().toLower() == slug) return {qs(text(shot, "id")), {}};
    }
    return {{}, QStringLiteral("No shot matches \"%1\".").arg(qs(wanted))};
}

QJsonObject shotOf(const QJsonObject& board, const QString& id) {
    for (const auto& value : board.value("document").toObject().value("shots").toArray()) {
        if (value.toObject().value("id").toString() == id) return value.toObject();
    }
    return {};
}

// The shot fields that StoryDrafts writes. Each other field needs the server.
QString applyShotFields(QJsonObject& board, const QString& shotId, const Json& op) {
    static const std::set<std::string> kSkip{"op", "target", "after_shot_id", "index", "scene_id"};
    static const std::set<std::string> kDraft{"slug", "action", "dialogue", "notes", "motion", "end_state", "sound",
                                              "duration_seconds", "duration_source", "render_mode", "camera", "graphics"};
    static const std::set<std::string> kPatch{"narration", "entity_ids", "location_id"};
    QJsonObject draft;
    std::vector<std::pair<QString, QJsonValue>> patches;
    for (const auto& [key, value] : op.items()) {
        if (kSkip.contains(key)) continue;
        if (kDraft.contains(key)) {
            QJsonValue next = toQt(value);
            if (key == "camera" && value.is_object()) {
                // A partial camera keeps the fields it does not name.
                auto camera = shotOf(board, shotId).value("camera").toObject();
                for (auto it = value.begin(); it != value.end(); ++it) camera.insert(qs(it.key()), toQt(it.value()));
                next = camera;
            }
            draft.insert(qs(key), next);
        } else if (kPatch.contains(key)) {
            patches.emplace_back(qs(key), toQt(value));
        } else {
            return QStringLiteral("The shot field %1 needs a NodeTool server.").arg(qs(key));
        }
    }
    if (!draft.isEmpty()) {
        const auto result = nt::storyworkspace::applyShotDraft(board, shotId, draft);
        if (!result.ok()) return result.error;
        board = result.resource;
    }
    for (const auto& [field, value] : patches) {
        const auto result = nt::storyworkspace::patchShot(board, shotId, field, value);
        if (!result.ok()) return result.error;
        board = result.resource;
    }
    return {};
}

// One edit_storyboard op on `board`: {op, ok, ...}. A failed op leaves the board unchanged.
Json applyEditOp(QJsonObject& board, const Json& op) {
    const std::string name = text(op, "op");
    Json out{{"op", name}};
    const auto fail = [&out](const QString& error) {
        out["ok"] = false;
        out["error"] = error.toStdString();
        return out;
    };
    if (!op.is_object() || name.empty()) return fail(QStringLiteral("Each op is an object with an op name."));
    QJsonObject next = board;
    const auto takeDraft = [&next](const nt::storyworkspace::DraftResult& result) {
        if (result.ok()) next = result.resource;
        return result.error;
    };
    QString error;
    if (name == "update_shot") {
        const auto shot = findShot(next, field(op, "target"));
        if (!shot.error.isEmpty()) return fail(shot.error);
        error = applyShotFields(next, shot.id, op);
        out["id"] = shot.id.toStdString();
    } else if (name == "add_shot") {
        if (!op.contains("action") || !op["action"].is_string()) return fail(QStringLiteral("add_shot needs an action text."));
        const auto shots = shotsByIndex(fromQt(next.value("document").toObject()));
        QString after;
        if (has(op, "after_shot_id")) {
            const auto anchor = findShot(next, op["after_shot_id"]);
            if (!anchor.error.isEmpty()) return fail(anchor.error);
            after = anchor.id;
        } else if (const auto index = number(op, "index"); index && *index >= 1 && *index <= double(shots.size())) {
            after = qs(text(shots[static_cast<std::size_t>(*index) - 1], "id"));
        }
        const QString id = qs(newId());
        error = takeDraft(nt::storyworkspace::insertShot(next, after, id));
        if (error.isEmpty() && number(op, "index").value_or(-1) == 0 && !shots.empty()) {
            // insertShot appends without an anchor: move the shot to the front of the first scene.
            error = takeDraft(nt::storyworkspace::moveShot(next, id, qs(text(shots.front(), "scene_id")), 0));
        }
        if (error.isEmpty()) error = applyShotFields(next, id, op);
        if (error.isEmpty() && has(op, "scene_id") && op["scene_id"].is_string()) {
            error = takeDraft(nt::storyworkspace::moveShot(next, id, qs(op["scene_id"].get<std::string>()), kScanRows));
        }
        out["id"] = id.toStdString();
    } else if (name == "remove_shot") {
        const auto shot = findShot(next, field(op, "target"));
        if (!shot.error.isEmpty()) return fail(shot.error);
        error = takeDraft(nt::storyworkspace::removeShot(next, shot.id));
        out["id"] = shot.id.toStdString();
    } else if (name == "duplicate_shot") {
        const auto shot = findShot(next, field(op, "target"));
        if (!shot.error.isEmpty()) return fail(shot.error);
        const QString id = qs(newId());
        error = takeDraft(nt::storyworkspace::duplicateShot(next, shot.id, id));
        out["source_id"] = shot.id.toStdString();
        out["id"] = id.toStdString();
    } else if (name == "move_shot") {
        const auto shot = findShot(next, field(op, "target"));
        if (!shot.error.isEmpty()) return fail(shot.error);
        const auto position = number(op, "position");
        if (!position || *position < 0) return fail(QStringLiteral("move_shot needs a 0-based position."));
        const QString scene = has(op, "scene_id") && op["scene_id"].is_string() ? qs(op["scene_id"].get<std::string>())
                                                                               : shotOf(next, shot.id).value("scene_id").toString();
        error = takeDraft(nt::storyworkspace::moveShot(next, shot.id, scene, static_cast<int>(*position)));
        out["id"] = shot.id.toStdString();
    } else if (name == "set_board") {
        static const std::map<std::string, QString> kFields{{"name", QStringLiteral("name")}, {"brief", QStringLiteral("brief")}, {"style", QStringLiteral("style")}, {"aspect_ratio", QStringLiteral("aspectRatio")}};
        bool any = false;
        for (const auto& [key, value] : op.items()) {
            if (key == "op") continue;
            any = true;
            if (const auto field = kFields.find(key); field != kFields.end()) {
                error = takeDraft(nt::storyworkspace::patchBoard(next, field->second, toQt(value)));
            } else if (key == "entity_ids") {
                error = takeDraft(nt::storyworkspace::patchDocument(next, QStringLiteral("entityIds"), toQt(value)));
            } else {
                error = QStringLiteral("The board field %1 needs a NodeTool server.").arg(qs(key));
            }
            if (!error.isEmpty()) break;
        }
        if (!any) error = QStringLiteral("set_board needs a field: name, brief, style, aspect_ratio or entity_ids.");
    } else if (name == "delete_version") {
        const auto shot = findShot(next, field(op, "target"));
        if (!shot.error.isEmpty()) return fail(shot.error);
        const std::string kind = op.contains("kind") ? text(op, "kind") : std::string("keyframe");
        if (kind != "keyframe" && kind != "clip") return fail(QStringLiteral("kind must be \"keyframe\" or \"clip\"."));
        const auto version = number(op, "version");
        if (!version || *version != std::trunc(*version)) return fail(QStringLiteral("version must be a 0-based integer."));
        error = takeDraft(nt::storyworkspace::removeShotVersion(next, shot.id, kind == "keyframe" ? QStringLiteral("image") : QStringLiteral("video"),
                                                                 static_cast<int>(*version)));
        out["id"] = shot.id.toStdString();
    } else {
        return fail(QString::fromLatin1(kOpNeedsServer));
    }
    if (!error.isEmpty()) return fail(error);
    board = next;
    out["ok"] = true;
    return out;
}

// ---- Pictures ----------------------------------------------------------------

// An encoded picture for an MCP image block. Value.
struct Picture {
    QByteArray data;
    QString mimeType;
    int width = 0;
    int height = 0;
};

nodetool::Result<Picture> encodePicture(QImage image) {
    if (image.isNull()) return nodetool::Error{nodetool::Errc::Invalid, "The picture could not be decoded.", {}};
    if (std::max(image.width(), image.height()) > kMaxImageSide) {
        image = image.scaled(kMaxImageSide, kMaxImageSide, Qt::KeepAspectRatio, Qt::SmoothTransformation);
    }
    Picture picture;
    QBuffer buffer(&picture.data);
    buffer.open(QIODevice::WriteOnly);
    const bool alpha = image.hasAlphaChannel();
    const bool saved = alpha ? image.save(&buffer, "PNG") : image.convertToFormat(QImage::Format_RGB888).save(&buffer, "JPEG", kJpegQuality);
    if (!saved || picture.data.isEmpty()) return nodetool::Error{nodetool::Errc::Internal, "The picture could not be encoded.", {}};
    picture.mimeType = alpha ? QStringLiteral("image/png") : QStringLiteral("image/jpeg");
    picture.width = image.width();
    picture.height = image.height();
    return picture;
}

// Pool jobs: the stop token of the job also stops the decode.
nodetool::Result<Picture> readImageFile(const QString& path) {
    QImageReader reader(path);
    reader.setAutoTransform(true);
    const QSize size = reader.size();
    if (size.isValid() && std::max(size.width(), size.height()) > kMaxImageSide) {
        reader.setScaledSize(size.scaled(kMaxImageSide, kMaxImageSide, Qt::KeepAspectRatio));
    }
    QImage image = reader.read();
    if (image.isNull()) {
        return nodetool::Error{nodetool::Errc::Invalid, "The image could not be read: " + reader.errorString().toStdString(), {}};
    }
    return encodePicture(std::move(image));
}

nodetool::Result<Picture> readPosterFrame(const QString& path, const std::stop_token& stop) {
    std::atomic<bool> cancel{false};
    const std::stop_callback onStop(stop, [&cancel] { cancel.store(true); });
    const auto facts = nt::probeMedia(path.toStdString());
    int width = kMaxImageSide;
    if (facts.width > 0 && facts.height > 0) {
        width = facts.width >= facts.height ? std::min(facts.width, kMaxImageSide)
                                            : std::max(1, static_cast<int>(std::lround(double(std::min(facts.height, kMaxImageSide)) * facts.width / facts.height)));
    }
    const auto thumbs = nt::ui::extractThumbnails(path, 1, width, &cancel);
    if (thumbs.empty() || thumbs.front().image.isNull()) {
        return nodetool::Error{nodetool::Errc::Invalid, cancel.load() ? "The frame read was cancelled." : "No frame of the video could be decoded.", {}};
    }
    return encodePicture(thumbs.front().image);
}

nodetool::Result<Picture> decodeDataUrl(const std::string& url) {
    const auto comma = url.find(";base64,");
    if (!url.starts_with("data:image/") || comma == std::string::npos) {
        return nodetool::Error{nodetool::Errc::Invalid, "The frame capture answered no image.", {}};
    }
    const QByteArray bytes = QByteArray::fromBase64(QByteArray::fromStdString(url.substr(comma + 8)));
    QImage image;
    image.loadFromData(bytes);
    return encodePicture(std::move(image));
}

Json imageResult(const Picture& picture, Json facts) {
    facts["width"] = picture.width;
    facts["height"] = picture.height;
    return Json{{"content", Json::array({Json{{"type", "image"}, {"data", picture.data.toBase64().toStdString()}, {"mimeType", picture.mimeType.toStdString()}},
                                         Json{{"type", "text"}, {"text", facts.dump()}}})}};
}

// The file upload_asset / assets.replace prepared off the UI thread. Value.
struct UploadSource {
    qint64 size = 0;
    std::string file;
    std::optional<double> durationSec;
    int width = 0;
    int height = 0;
    double fps = 0.0;
    int rotationDeg = 0;
    std::string metadata;
    // Shared with the importFile/replaceBytes completion so a base64 temp file lives until import finishes.
    std::shared_ptr<QTemporaryDir> tempDir;
};

void probeUploadSource(UploadSource& out, const std::stop_token& stop) {
    const auto facts = nt::assets::probePreviewMedia(out.file, [&stop] { return stop.stop_requested(); });
    QSize size = facts.size;
    if (size.isEmpty()) {
        QImageReader reader(qs(out.file));
        reader.setAutoTransform(true);
        const QSize imageSize = reader.size();
        if (imageSize.isValid() && !imageSize.isEmpty()) size = imageSize;
    }
    Json meta = Json::object();
    if (!facts.hasImage && facts.durationMs > 0.0 && std::isfinite(facts.durationMs)) {
        out.durationSec = facts.durationMs / 1000.0;
        meta["duration"] = *out.durationSec;
    }
    if (!size.isEmpty()) {
        out.width = size.width();
        out.height = size.height();
        meta["width"] = out.width;
        meta["height"] = out.height;
    }
    if (!facts.hasImage && facts.fps > 0.0 && std::isfinite(facts.fps)) {
        out.fps = facts.fps;
        meta["fps"] = out.fps;
    }
    if (facts.rotationDeg != 0) {
        out.rotationDeg = facts.rotationDeg;
        meta["rotation"] = out.rotationDeg;
    }
    if (!meta.empty()) out.metadata = meta.dump();
}

Json assetImportSummary(const std::string& assetId, const Json& row, const UploadSource& source) {
    const auto size2 = number(row, "size").value_or(double(source.size));
    Json out{{"asset_id", assetId},
             {"asset_uri", "asset://" + assetId},
             {"name", text(row, "name")},
             {"content_type", text(row, "content_type")},
             {"size", numberJson(size2)}};
    if (const auto dur = number(row, "duration")) {
        out["duration"] = numberJson(*dur);
    } else if (source.durationSec) {
        out["duration"] = *source.durationSec;
    }
    if (source.width > 0 && source.height > 0) {
        out["width"] = source.width;
        out["height"] = source.height;
    }
    if (source.fps > 0.0) out["fps"] = source.fps;
    if (source.rotationDeg != 0) out["rotation"] = source.rotationDeg;
    return out;
}

// ---- Catalog -----------------------------------------------------------------

// One command of a store object. Value.
struct Spec {
    std::string object;
    std::string name;
    std::string description;
    Json parameters;
    nodetool::mcp::CommandHints hints;
    std::string positional;
};

Json schema(Json properties, Json required = Json::array()) {
    Json out{{"type", "object"}, {"properties", std::move(properties)}};
    if (!required.empty()) out["required"] = std::move(required);
    return out;
}

Json prop(const char* type, const char* description) { return Json{{"type", type}, {"description", description}}; }

constexpr nodetool::mcp::CommandHints kRead{true, false, false};
constexpr nodetool::mcp::CommandHints kCreate{false, false, false};
constexpr nodetool::mcp::CommandHints kChange{false, true, false};

std::vector<Spec> specs() {
    const Json kind = Json{{"type", "string"}, {"enum", {"character", "location", "style", "prop"}}, {"description", "The kind of entity."}};
    const Json storyboardId = schema({{"storyboard_id", prop("string", "Storyboard id.")}}, {"storyboard_id"});
    std::vector<Spec> out{
        {"assets", "list",
         "List the assets of the open project, newest first: id, name, content type, size and length. Filter by name text or by "
         "MIME type prefix.",
         schema({{"query", prop("string", "Only assets whose name contains this text, case-insensitive.")},
                 {"content_type", prop("string", "Only assets whose MIME type starts with this, such as image/, video/ or audio/.")},
                 {"limit", Json{{"type", "number"}, {"description", "Maximum number of assets (default 100, max 500)."}, {"default", 100}}}}),
         kRead, {}},
        {"assets", "get", "Read one asset in full: its row with metadata. Pass an id from assets.list, or its first 12 characters.",
         schema({{"asset_id", prop("string", "The asset id.")}}, {"asset_id"}), kRead, "asset_id"},
        {"assets", "localPath", "The absolute path of the asset's file on this computer. Needs the document daemon.",
         schema({{"asset_id", prop("string", "The asset id.")}}, {"asset_id"}), kRead, "asset_id"},
        {"assets", "delete", "Delete an asset and its file from the open project's library.",
         schema({{"asset_id", prop("string", "The asset id, or its first 12 characters.")}}, {"asset_id"}), kChange, "asset_id"},
        {"assets", "replace",
         "Replace an existing asset's bytes in place, keeping its asset_id and updating size, duration and metadata. Pass an absolute "
         "file_path (up to 512 MiB) or content_base64 (up to 32 MiB). Needs the document daemon.",
         schema({{"asset_id", prop("string", "The existing asset id, or its first 12 characters.")},
                 {"file_path", prop("string", "Absolute path of the replacement file on this computer.")},
                 {"content_base64", prop("string", "Replacement file bytes encoded as base64.")},
                 {"name", prop("string", "Optional filename hint for base64 uploads.")},
                 {"content_type", prop("string", "Optional MIME type hint.")}},
                {"asset_id"}),
         kChange, "asset_id"},
        {"assets", "rescan",
         "Reconcile indexed assets in the open project folder against files on disk, refreshing stale sizes/fingerprints and optionally "
         "pruning dangling rows whose files were deleted. Needs the document daemon.",
         schema({{"prune_missing", prop("boolean", "When true, remove asset rows whose files no longer exist on disk.")}}), kChange, {}},
        {"generations", "list",
         "List this account's media generations, newest first, with status, provider, model, cost and the assets each produced. "
         "Completed means the output is saved. Filter by status, provider, capability or the clip a generation landed on.",
         schema({{"status", Json{{"type", "string"}, {"enum", Json(std::vector<std::string>(kPublicStatuses.begin(), kPublicStatuses.end()))},
                             {"description", "Only generations in this state."}}},
                 {"provider", prop("string", "Only this provider, such as fal_ai.")},
                 {"capability", prop("string", "Only this capability, such as text_to_image, image_to_video or text_to_speech.")},
                 {"clip_id", prop("string", "Only generations whose output landed on this timeline clip: its id or first 12 characters.")},
                 {"limit", Json{{"type", "number"}, {"description", "How many matching generations to return (1-500)."}, {"default", 50}}}}),
         kRead, {}},
        {"generations", "get",
         "Read one generation: status, provider and model, cost, the assets it produced and the clip or take it landed on.",
         schema({{"generation_id", prop("string", "The generation id.")}}, {"generation_id"}), kRead, "generation_id"},
        {"entities", "list",
         "List the reusable production entities (characters, locations, styles, props) with id, name, kind and descriptor.",
         schema({{"kind", kind},
                 {"query", prop("string", "Only entities whose name or descriptor contains this text (case-insensitive).")},
                 {"project_id", prop("string", "Only entities of this project. Omit for the whole library.")},
                 {"limit", prop("number", "Max entities to return (default 100, max 500).")}}),
         kRead, {}},
        {"entities", "get",
         "Read one entity in full: kind, name, descriptor, description, tags, voice and reference images.",
         schema({{"entity_id", prop("string", "The entity's id (its asset id).")}}, {"entity_id"}), kRead, "entity_id"},
        {"entities", "apply",
         "Paste entity descriptors into a prompt for cross-shot consistency. Returns the prompt and the reference image asset ids. "
         "Without entity_ids, entities whose name appears in the text apply, all of them for an empty text.",
         schema({{"text", prop("string", "The base prompt.")},
                 {"entity_ids", Json{{"type", "array"}, {"items", {{"type", "string"}}}, {"description", "Apply exactly these entities."}}}},
                {"text"}),
         kRead, {}},
        {"entities", "create",
         "Make an image asset an entity. The asset must be an image and not an entity yet. A LoRA or a palette needs a NodeTool server.",
         schema({{"asset_id", prop("string", "The image asset to tag.")},
                 {"kind", kind},
                 {"name", prop("string", "Display name. Shot text that names it pulls the descriptor in.")},
                 {"descriptor", prop("string", "The visual description pasted into every prompt that uses the entity.")},
                 {"description", prop("string", "Longer notes. Not put in prompts.")},
                 {"voice_id", Json{{"type", {"string", "null"}}, {"description", "Character voice id for speech."}}},
                 {"tags", Json{{"type", "array"}, {"items", {{"type", "string"}}}, {"description", "Labels for the library."}}},
                 {"lora", Json{{"type", {"object", "null"}}, {"description", kLoraArgument}}},
                 {"palette", Json{{"type", {"array", "null"}}, {"description", kPaletteArgument}}},
                 {"project_id", prop("string", "The project of the entity. Omit for the open project.")}},
                {"asset_id", "kind", "name", "descriptor"}),
         kCreate, {}},
        {"entities", "update",
         "Change an entity's fields. Only the fields you pass change. asset_id swaps the picture and keeps the entity id; null goes "
         "back to its own image.",
         schema({{"entity_id", prop("string", "The entity's id.")},
                 {"asset_id", Json{{"type", {"string", "null"}}, {"description", "The new picture, or null for the entity's own image."}}},
                 {"kind", kind},
                 {"name", prop("string", "New display name.")},
                 {"descriptor", prop("string", "New descriptor.")},
                 {"description", prop("string", "New notes.")},
                 {"voice_id", Json{{"type", {"string", "null"}}, {"description", "New voice id, or null to clear it."}}},
                 {"tags", Json{{"type", {"array", "null"}}, {"items", {{"type", "string"}}}, {"description", "Replacement labels, or null to clear them."}}},
                 {"lora", Json{{"type", {"object", "null"}}, {"description", kLoraArgument}}},
                 {"palette", Json{{"type", {"array", "null"}}, {"description", kPaletteArgument}}},
                 {"project_id", prop("string", "Move the entity to this project. \"default\" takes it out of every project.")}},
                {"entity_id"}),
         kChange, {}},
        {"entities", "delete", "Remove an entity from the library. The image asset stays.",
         schema({{"entity_id", prop("string", "The entity's id.")}}, {"entity_id"}), kChange, "entity_id"},
        {"storyboards", "list", "List the storyboards of the open project, newest first: id, name, shot count and revision.",
         schema({{"limit", prop("number", "Max boards to return (default 20, max 100).")}}), kRead, {}},
        {"storyboards", "get",
         "Read one storyboard: brief, style, aspect ratio, models and every shot with id, index, slug, action, camera, status and "
         "media. `revision` is what edit's expected_revision takes.",
         storyboardId, kRead, "storyboard_id"},
        {"storyboards", "create", "Create a blank storyboard in the open project and return its id. Add shots with storyboards.edit.",
         schema({{"name", prop("string", "Name of the new storyboard.")},
                 {"brief", prop("string", "Board brief.")},
                 {"style", prop("string", "Style text appended to every shot prompt.")},
                 {"aspect_ratio", prop("string", "Shot aspect ratio, such as 16:9 (default).")},
                 {"project_id", prop("string", "The project. Omit for the open project.")},
                 {"id", prop("string", "Optional id. An existing board of yours with this id is answered instead of a new one.")}},
                {"name"}),
         kCreate, {}},
        {"storyboards", "edit",
         "Edit a saved storyboard's shots and settings. Ops run in order and the result is saved; each op answers {op, ok}. "
         "Ops in this app: add_shot {action, slug?, camera?, motion?, dialogue?, narration?, duration_seconds?, duration_source?, "
         "render_mode?, entity_ids?, location_id?, notes?, end_state?, sound?, graphics?, scene_id?, index? | after_shot_id?}, "
         "update_shot {target, ...same fields}, remove_shot {target}, duplicate_shot {target}, move_shot {target, scene_id?, "
         "position}, set_board {name?, brief?, style?, aspect_ratio?, entity_ids?}, delete_version {target, kind: keyframe|clip, "
         "version}. Every other op answers ok:false: it needs a NodeTool server. `target` is a shot id, its 0-based index or its "
         "slug. A storyboard open in a panel shows the change after it reloads.",
         schema({{"storyboard_id", prop("string", "Storyboard id.")},
                 {"name", prop("string", "Rename the storyboard.")},
                 {"expected_revision", prop("string", "The revision that storyboards.get answered. Refuses when the board changed since.")},
                 {"ops", Json{{"type", "array"},
                              {"description", "Operations in order. Each is {\"op\": <name>, ...arguments}."},
                              {"items", {{"type", "object"}, {"properties", {{"op", {{"type", "string"}}}}}, {"required", {"op"}}}}}}},
                {"storyboard_id"}),
         kChange, {}},
        {"storyboards", "delete", "Delete a storyboard you own, with its saved version history. This cannot be undone.", storyboardId,
         kChange, "storyboard_id"},
    };
    for (const auto& [name, what] : std::vector<std::pair<std::string, std::string>>{
             {"render_stills", "Render keyframe stills for the shots"},
             {"render_clips", "Render video clips for the shots"},
             {"assemble_timeline", "Lay the rendered clips into a timeline"},
             {"direct", "Run the Director over the brief to write the shot list"},
             {"finish", "Turn the storyboard graphics into timeline layers"}}) {
        out.push_back({"storyboards", name, what + ". This needs a NodeTool server: in this app the command throws.", storyboardId, kCreate, {}});
    }
    return out;
}

constexpr std::array<std::string_view, 4> kObjects{"assets", "generations", "entities", "storyboards"};

}  // namespace

// ---- State -------------------------------------------------------------------

// The pending work of the store. UI thread only, like the store that owns it.
struct TimelineMcpStore::State {
    // One await_generation poll. UI thread only. Owned by State::waits.
    struct Waiter {
        std::string id;
        std::chrono::steady_clock::time_point started;
        std::chrono::steady_clock::time_point deadline;
        CallDone done;
        WeakHost host;
    };

    explicit State(TimelineMcpStore& store) : owner(&store), receiver(std::make_shared<UiReceiver>()) {}
    // Silences every pending reply, stops the pool's jobs and waits for the
    // running ones, which hold values only.
    ~State() {
        tasks.clear();
        stop.request_stop();
        if (pool) {
            pool->clear();
            pool->waitForDone();
        }
    }
    State(const State&) = delete;
    State& operator=(const State&) = delete;

    // The store that owns this state. Never null while the state lives.
    TimelineMcpStore* owner;
    // Asks the pool's jobs to stop. ~State requests it.
    std::stop_source stop;
    // The threads of file reads, picture and video frame decodes and base64
    // writes. Their thread role is Worker, which a media open needs (a Lane
    // thread has the HostLane role). Created on first use, on the UI thread.
    std::unique_ptr<QThreadPool> pool;
    // Op::then takes a shared_ptr and the operations hold it weakly, so this is
    // the one strong reference: replies stop when the state is destroyed.
    std::shared_ptr<UiReceiver> receiver;
    std::map<std::uint64_t, std::unique_ptr<Waiter>> waits;
    // Destroyed first: each Task silences its delivery.
    std::map<std::uint64_t, nodetool::Task> tasks;
    std::uint64_t next = 0;

    // Runs work(stop) on a pool thread and answers its result as an Op.
    // `work` captures values only.
    template<class T, class F> nodetool::Op<T> offUi(F work) {
        if (!pool) {
            pool = std::make_unique<QThreadPool>();
            pool->setMaxThreadCount(2);
        }
        const nodetool::Completion<T> done;
        auto op = done.operation();
        pool->start([done, work = std::move(work), token = stop.get_token()]() mutable {
            if (token.stop_requested()) return done.complete(nodetool::Error{nodetool::Errc::Cancelled, "The store closed.", {}});
            try {
                done.complete(work(token));
            } catch (const std::exception& e) {
                done.complete(nodetool::Error{nodetool::Errc::Internal, e.what(), {}});
            }
        });
        return op;
    }

    // Runs fn(state, result) on the UI thread when `op` completes, while the store lives.
    template<class T, class F> void when(nodetool::Op<T> op, F fn) {
        const std::uint64_t key = ++next;
        const QPointer<TimelineMcpStore> self(owner);
        tasks.emplace(key, std::move(op).then(receiver, [self, key, fn = std::move(fn)](nodetool::Result<T> result) mutable {
            if (!self) return;
            State& state = *self->m_state;
            // The Task ends after fn; fn may add tasks of its own.
            const auto finished = state.tasks.extract(key);
            fn(state, std::move(result));
        }));
    }

    // The answer of one daemon request: the header's result and the payload as JSON (null when empty). Value.
    struct DaemonAnswer {
        Json result;
        Json payload;
    };

    template<class F> void daemon(const HostPtr& host, std::string method, Json params, F fn) {
#if defined(NODETOOL_APP_HOST_DAEMON)
        const auto client = host ? host->appHost()->daemonClient() : nullptr;
        if (!client) {
            fn(*this, nodetool::Result<DaemonAnswer>(nodetool::Error{nodetool::Errc::Unsupported, kNeedsDaemon, {}}));
            return;
        }
        nodetool::daemon::CallOptions options;
        options.priority = nodetool::Priority::Interactive;
        when(client->call(std::move(method), std::move(params), {}, options),
             [fn = std::move(fn)](State& state, nodetool::Result<nodetool::daemon::Reply> reply) mutable {
                 if (!reply) {
                     fn(state, nodetool::Result<DaemonAnswer>(reply.error()));
                     return;
                 }
                 DaemonAnswer answer{reply.value().result, reply.value().payload.empty() ? Json() : parseBytes(reply.value().payload)};
                 fn(state, nodetool::Result<DaemonAnswer>(std::move(answer)));
             });
#else
        (void)host;
        (void)method;
        (void)params;
        fn(*this, nodetool::Result<DaemonAnswer>(nodetool::Error{nodetool::Errc::Unsupported, kNeedsDaemon, {}}));
#endif
    }

    HostPtr localHost(std::string& error) const {
        HostPtr host = owner->m_services.host ? owner->m_services.host() : nullptr;
        if (!host || !host->isLocal()) {
            error = kNeedsLocal;
            return nullptr;
        }
        return host;
    }

    HostPtr daemonHost(std::string& error) const {
        HostPtr host = localHost(error);
        if (host && !host->appHost()->usesDaemon()) {
            error = kNeedsDaemon;
            return nullptr;
        }
        return host;
    }

    // ---- id resolution -----------------------------------------------------

    template<class F> void withAsset(const HostPtr& host, const std::string& project, const std::string& input, const Reply& reply, F fn) {
        if (input.empty()) {
            reply(refusal("asset_id is required."));
            return;
        }
        if (!isHex(input, 12)) {
            fn(*this, input);
            return;
        }
        if (project.empty()) {
            reply(refusal("Pass the full 32-character asset id: no project is open, so a 12-character prefix has no scope."));
            return;
        }
        // Shared with the folder scan continuation on the UI thread.
        auto target = std::make_shared<std::string>(input);
        scanProjectAssets(host, project, reply,
                          [target = std::move(target), fn = std::move(fn)](State& state, std::vector<Json> rows, const Reply& done) mutable {
                              std::vector<std::string> ids;
                              ids.reserve(rows.size());
                              for (const auto& row : rows) ids.push_back(text(row, "id"));
                              const auto resolved = resolvePrefix(*target, ids, "asset", "assets", "in this project");
                              if (!resolved.error.empty()) {
                                  done(refusal(resolved.error));
                                  return;
                              }
                              fn(state, resolved.id);
                          });
    }

    template<class F> void withEntity(const HostPtr& host, const std::string& input, const Reply& reply, F fn) {
        if (input.empty()) {
            reply(refusal("entity_id is required (use entities.list to find one)."));
            return;
        }
        if (!isHex(input, 12)) {
            fn(*this, input);
            return;
        }
        when(host->rows()->list(Kind::Entity, Json{{"limit", kEntityScan}}.dump(), nodetool::Priority::Interactive),
             [input, reply, fn = std::move(fn)](State& state, nodetool::Result<nodetool::Bytes> list) mutable {
                 if (!list) {
                     reply(refusal(errorText(list.error())));
                     return;
                 }
                 std::vector<std::string> ids;
                 for (const auto& entity : parseBytes(list.value())) ids.push_back(text(entity, "id"));
                 const auto resolved = resolvePrefix(input, ids, "entity", "entities", "in the entity library");
                 if (!resolved.error.empty()) {
                     reply(refusal(resolved.error));
                     return;
                 }
                 fn(state, resolved.id);
             });
    }

    template<class F> void withStoryboard(const HostPtr& host, const std::string& project, const std::string& input, const Reply& reply, F fn) {
        if (input.empty()) {
            reply(refusal("storyboard_id is required (use storyboards.list to find one)."));
            return;
        }
        if (!isHex(input, 12)) {
            fn(*this, input);
            return;
        }
        Json query = Json::object();
        if (!project.empty()) query["projectId"] = project;
        when(host->rows()->list(Kind::Storyboard, query.dump(), nodetool::Priority::Interactive),
             [input, reply, fn = std::move(fn)](State& state, nodetool::Result<nodetool::Bytes> list) mutable {
                 if (!list) {
                     reply(refusal(errorText(list.error())));
                     return;
                 }
                 std::vector<std::string> ids;
                 for (const auto& board : parseBytes(list.value())) ids.push_back(text(board, "id"));
                 const auto resolved = resolvePrefix(input, ids, "storyboard", "storyboards", "in this project");
                 if (!resolved.error.empty()) {
                     reply(refusal(resolved.error));
                     return;
                 }
                 fn(state, resolved.id);
             });
    }

    // rows.list of a rows.generic.v1 kind: fn(state, rows) or a refusal.
    template<class F> void genericRows(const HostPtr& host, Json params, const Reply& reply, F fn) {
        daemon(host, "rows.list", std::move(params), [reply, fn = std::move(fn)](State& state, nodetool::Result<DaemonAnswer> answer) mutable {
            if (!answer) {
                reply(refusal(errorText(answer.error())));
                return;
            }
            fn(state, arrayOf(answer.value().payload, "rows"));
        });
    }

    template<class F> void withGeneration(const HostPtr& host, const std::string& input, const Reply& reply, F fn) {
        if (input.empty()) {
            reply(refusal("generation_id is required."));
            return;
        }
        if (!isHex(input, 12)) {
            fn(*this, input);
            return;
        }
        // Every id that starts with the prefix sorts between the prefix and the prefix followed by "g".
        const Json where = Json::array({Json{{"column", "id"}, {"op", ">"}, {"value", input}}, Json{{"column", "id"}, {"op", "<"}, {"value", input + "g"}}});
        genericRows(host, Json{{"kind", "prediction"}, {"where", where}, {"limit", 2}, {"columns", Json::array({"id"})}}, reply,
                    [input, reply, fn = std::move(fn)](State& state, const Json& rows) mutable {
                        std::vector<std::string> ids;
                        for (const auto& row : rows) ids.push_back(text(row, "id"));
                        const auto resolved = resolvePrefix(input, ids, "generation", "generations", "of this account");
                        if (!resolved.error.empty()) {
                            reply(refusal(resolved.error));
                            return;
                        }
                        fn(state, resolved.id);
                    });
    }

    // The record of one generation with its outputs and the targets they landed on.
    void fetchGeneration(const HostPtr& host, const std::string& id, Reply reply) {
        const WeakHost weak = host;
        const Json byId = Json::array({Json{{"column", "id"}, {"op", "="}, {"value", id}}});
        genericRows(host, Json{{"kind", "prediction"}, {"where", byId}, {"limit", 1}}, reply, [weak, id, reply](State& state, const Json& rows) {
            if (rows.empty()) {
                reply(refusal("Generation " + id + " was not found."));
                return;
            }
            const auto host = weak.lock();
            if (!host) {
                reply(refusal(kHostClosed));
                return;
            }
            Json record = generationRecord(rows.front());
            if (const Json parameters = field(rows.front(), "parameters"); parameters.is_object()) record["parameters"] = parameters;
            const Json byGeneration = Json::array({Json{{"column", "generation_id"}, {"op", "="}, {"value", id}}});
            state.genericRows(
                host,
                Json{{"kind", "generation_output"}, {"where", byGeneration}, {"limit", 100},
                     {"columns", Json::array({"id", "asset_id", "status", "output_type", "error"})}},
                reply, [weak, byGeneration, record, reply](State& state, const Json& outputs) mutable {
                    Json list = Json::array();
                    for (const auto& output : outputs) {
                        Json entry{{"id", text(output, "id")}, {"status", text(output, "status")}};
                        if (const auto asset = text(output, "asset_id"); !asset.empty()) {
                            entry["asset_id"] = asset;
                            auto& ids = record["asset_ids"];
                            if (std::find(ids.begin(), ids.end(), Json(asset)) == ids.end()) ids.push_back(asset);
                        }
                        if (const auto error = text(output, "error"); !error.empty()) entry["error"] = error;
                        list.push_back(std::move(entry));
                    }
                    record["outputs"] = std::move(list);
                    setAssetUris(record);
                    const auto host = weak.lock();
                    if (!host) {
                        reply(refusal(kHostClosed));
                        return;
                    }
                    state.genericRows(host,
                                      Json{{"kind", "generation_attachment"}, {"where", byGeneration}, {"limit", 100},
                                           {"columns", Json::array({"id", "output_id", "target_type", "target_id", "status", "selected"})}},
                                      reply, [record, reply](State&, const Json& attachments) mutable {
                                          Json landed = Json::array();
                                          for (const auto& attachment : attachments) {
                                              Json entry{{"target_type", text(attachment, "target_type")},
                                                         {"target_id", text(attachment, "target_id")},
                                                         {"status", text(attachment, "status")},
                                                         {"selected", field(attachment, "selected").is_boolean() ? field(attachment, "selected") : Json(false)}};
                                              if (text(attachment, "target_type") == "timeline_clip") entry["clip_id"] = text(attachment, "target_id");
                                              landed.push_back(std::move(entry));
                                          }
                                          record["attached_to"] = std::move(landed);
                                          reply(std::move(record));
                                      });
                });
        });
    }

    // ---- assets ------------------------------------------------------------

    // Walks project root and every project subdirectory (content_type: "folder") so flat
    // project-wide MCP asset operations (`assets.list`, 12-char prefix resolution) find
    // assets inside folders such as Imported/ (F35/F37). UI thread only.
    struct AssetFolderScan {
        std::string project;
        Reply reply;
        std::vector<std::string> parents;
        std::size_t index = 0;
        std::vector<Json> rows;
        std::set<std::string> seen;
    };

    template<class F> void continueProjectAssetScan(const WeakHost& weak, std::shared_ptr<AssetFolderScan> scan, F finish) {
        if (scan->index >= scan->parents.size()) {
            std::sort(scan->rows.begin(), scan->rows.end(), [](const Json& a, const Json& b) {
                return text(a, "created_at") > text(b, "created_at");
            });
            finish(*this, std::move(scan->rows), scan->reply);
            return;
        }
        const auto host = weak.lock();
        if (!host) return scan->reply(refusal(kHostClosed));
        Json q{{"page_size", kScanRows}, {"project_id", scan->project}};
        if (!scan->parents[scan->index].empty()) q["parent_id"] = scan->parents[scan->index];
        ++scan->index;
        nodetool::rows::ListOptions options;
        options.rawQueryJson = q.dump();
        when(host->rows()->listPage(Kind::Asset, std::move(options), nodetool::Priority::Interactive),
             [weak, scan = std::move(scan), finish = std::move(finish)](State& state, nodetool::Result<nodetool::rows::RowPage> page) mutable {
                 if (!page) return scan->reply(refusal(errorText(page.error())));
                 const Json body = parseBytes(page.value().body);
                 for (const auto& row : arrayOf(body, "assets")) {
                     if (text(row, "content_type") == "folder") continue;
                     const std::string id = text(row, "id");
                     if (id.empty() || !scan->seen.insert(id).second) continue;
                     scan->rows.push_back(row);
                 }
                 state.continueProjectAssetScan(weak, std::move(scan), std::move(finish));
             });
    }

    template<class F> void scanProjectAssets(const HostPtr& host, std::string project, Reply reply, F finish) {
        // Shared across the sequential folder list continuations on the UI thread.
        auto scan = std::make_shared<AssetFolderScan>();
        scan->project = std::move(project);
        scan->reply = std::move(reply);
        scan->parents.emplace_back();  // project root
        nodetool::rows::ListOptions folderOpts;
        folderOpts.rawQueryJson = Json{{"page_size", kScanRows}, {"project_id", scan->project}, {"content_type", "folder"}}.dump();
        const WeakHost weak = host;
        when(host->rows()->listPage(Kind::Asset, std::move(folderOpts), nodetool::Priority::Interactive),
             [weak, scan = std::move(scan), finish = std::move(finish)](State& state, nodetool::Result<nodetool::rows::RowPage> page) mutable {
                 if (!page) return scan->reply(refusal(errorText(page.error())));
                 const Json body = parseBytes(page.value().body);
                 for (const auto& dir : arrayOf(body, "assets")) {
                     if (const std::string id = text(dir, "id"); !id.empty()) scan->parents.push_back(id);
                 }
                 state.continueProjectAssetScan(weak, std::move(scan), std::move(finish));
             });
    }

    void assetsList(const Json& args, const Json& target, const Reply& reply) {
        std::string error;
        const auto host = localHost(error);
        if (!host) return reply(refusal(error));
        const QString query = qs(text(args, "query")).trimmed().toLower();
        const int limit = intArg(args, "limit", 100, 1, 500);
        const std::string project = text(target, "project");
        const std::string type = text(args, "content_type");
        if (type.empty() && !project.empty()) {
            // An unfiltered project list returns one directory at a time; scan root and every
            // project subdirectory so flat MCP asset queries see Imported/ and other folders.
            scanProjectAssets(host, project, reply, [query, limit](State&, std::vector<Json> rows, const Reply& done) {
                Json assets = Json::array();
                bool more = false;
                for (const auto& row : rows) {
                    if (!containsText(text(row, "name"), query)) continue;
                    if (static_cast<int>(assets.size()) == limit) {
                        more = true;
                        break;
                    }
                    assets.push_back(assetSummary(row));
                }
                const auto count = assets.size();
                done(Json{{"assets", std::move(assets)}, {"count", count}, {"more", more}});
            });
            return;
        }
        Json q{{"page_size", query.isEmpty() ? limit : kScanRows}};
        if (!project.empty()) q["project_id"] = project;
        if (!type.empty()) q["content_type"] = type;
        nodetool::rows::ListOptions options;
        options.rawQueryJson = q.dump();
        when(host->rows()->listPage(Kind::Asset, std::move(options), nodetool::Priority::Interactive),
             [query, limit, reply](State&, nodetool::Result<nodetool::rows::RowPage> page) {
                 if (!page) return reply(refusal(errorText(page.error())));
                 const Json body = parseBytes(page.value().body);
                 Json assets = Json::array();
                 bool more = page.value().hasMore;
                 for (const auto& row : arrayOf(body, "assets")) {
                     if (!containsText(text(row, "name"), query)) continue;
                     if (static_cast<int>(assets.size()) == limit) {
                         more = true;
                         break;
                     }
                     assets.push_back(assetSummary(row));
                 }
                 const auto count = assets.size();
                 reply(Json{{"assets", std::move(assets)}, {"count", count}, {"more", more}});
             });
    }

    void assetsGet(const Json& args, const Json& target, const Reply& reply) {
        std::string error;
        const auto host = localHost(error);
        if (!host) return reply(refusal(error));
        const WeakHost weak = host;
        withAsset(host, text(target, "project"), text(args, "asset_id"), reply, [weak, reply](State& state, const std::string& id) {
            const auto host = weak.lock();
            if (!host) return reply(refusal(kHostClosed));
            state.when(host->rows()->get(Kind::Asset, id, nodetool::Priority::Interactive), [id, reply](State&, nodetool::Result<nodetool::Bytes> row) {
                if (!row) return reply(refusal(errorText(row.error())));
                if (const auto decoded = nodetool::rows::decodeAsset(row.value()); !decoded) {
                    return reply(refusal(decoded.error().code == nodetool::Errc::NotFound ? "Asset " + id + " was not found." : errorText(decoded.error())));
                }
                Json asset = parseBytes(row.value());
                asset.erase("user_id");
                asset["asset_uri"] = "asset://" + id;
                reply(std::move(asset));
            });
        });
    }

    void assetsLocalPath(const Json& args, const Json& target, const Reply& reply) {
        std::string error;
        const auto host = daemonHost(error);
        if (!host) return reply(refusal(error));
        const WeakHost weak = host;
        withAsset(host, text(target, "project"), text(args, "asset_id"), reply, [weak, reply](State& state, const std::string& id) {
            const auto host = weak.lock();
            if (!host) return reply(refusal(kHostClosed));
            state.daemon(host, "assets.localPath", Json{{"id", id}}, [id, reply](State&, nodetool::Result<DaemonAnswer> answer) {
                if (!answer) return reply(refusal(errorText(answer.error())));
                reply(Json{{"asset_id", id}, {"path", text(answer.value().result, "path")}});
            });
        });
    }

    void assetsDelete(const Json& args, const Json& target, const Reply& reply) {
        std::string error;
        const auto host = localHost(error);
        if (!host) return reply(refusal(error));
        const auto assets = host->assets();
        if (!assets || !assets->supports(nodetool::app::AssetWrite::Delete)) {
            return reply(refusal("This project host cannot delete assets."));
        }
        const WeakHost weak = host;
        withAsset(host, text(target, "project"), text(args, "asset_id"), reply, [weak, reply](State& state, const std::string& id) {
            const auto host = weak.lock();
            if (!host) return reply(refusal(kHostClosed));
            const auto assets = host->assets();
            if (!assets) return reply(refusal("This project host cannot delete assets."));
            // Shared with the Op::then callback so the capture is noexcept-movable.
            auto assetId = std::make_shared<std::string>(id);
            state.when(assets->remove(id), [assetId, reply](State&, nodetool::Result<void> removed) {
                if (!removed) return reply(refusal(errorText(removed.error())));
                reply(Json{{"ok", true}, {"deleted", true}, {"asset_id", *assetId}});
            });
        });
    }

    void replaceAssetBytes(const std::shared_ptr<nt::server::TimelineHost>& host, const std::string& project, const std::string& assetId,
                           const std::string& name, const std::string& contentType, UploadSource source,
                           std::function<void(Json)> onSuccess, std::function<void(const std::string&)> onError) {
        struct ReplaceCtx {
            std::string assetId;
            std::string handle;
            std::string error;
            UploadSource source;
            std::function<void(Json)> onSuccess;
            std::function<void(const std::string&)> onError;
        };
        // Shared across the staged daemon callbacks on the UI thread only.
        auto ctx = std::make_shared<ReplaceCtx>(ReplaceCtx{assetId, {}, {}, std::move(source), std::move(onSuccess), std::move(onError)});
        const WeakHost weak = host;
        Json stage{{"projectId", project}, {"name", name.empty() ? QFileInfo(qs(ctx->source.file)).fileName().toStdString() : name}};
        if (!contentType.empty()) stage["contentType"] = contentType;
        daemon(host, "assets.stage", std::move(stage), [weak, ctx](State& state, nodetool::Result<DaemonAnswer> staged) {
            if (!staged) return ctx->onError(errorText(staged.error()));
            ctx->handle = text(staged.value().result, "handle");
            if (ctx->handle.empty()) return ctx->onError("The daemon answered no staging handle.");
            const auto host = weak.lock();
            if (!host) return ctx->onError(kHostClosed);
            Json params{{"id", ctx->assetId}, {"handle", ctx->handle}, {"source", ctx->source.file}};
            if (ctx->source.durationSec) params["duration"] = *ctx->source.durationSec;
            if (!ctx->source.metadata.empty()) {
                const Json meta = Json::parse(ctx->source.metadata, nullptr, false);
                if (meta.is_object()) params["metadata"] = meta;
            }
            state.daemon(host, "assets.replaceBytes", std::move(params),
                         [weak, ctx](State& state, nodetool::Result<DaemonAnswer> replaced) {
                             if (!replaced) {
                                 ctx->error = errorText(replaced.error());
                                 if (const auto h = weak.lock()) {
                                     state.daemon(h, "assets.discard", Json{{"handle", ctx->handle}},
                                                  [ctx](State&, nodetool::Result<DaemonAnswer>) { ctx->onError(ctx->error); });
                                     return;
                                 }
                                 return ctx->onError(ctx->error);
                             }
                             const auto answer = [ctx](const Json& row) {
                                 ctx->onSuccess(assetImportSummary(ctx->assetId, row, ctx->source));
                             };
                             const Json& payload = replaced.value().payload;
                             if (payload.is_object() && !text(payload, "content_type").empty()) return answer(payload);
                             const auto h = weak.lock();
                             if (!h) return ctx->onError(kHostClosed);
                             state.when(h->rows()->get(Kind::Asset, ctx->assetId, nodetool::Priority::Interactive),
                                        [answer, ctx](State&, nodetool::Result<nodetool::Bytes> row) {
                                            if (!row) return ctx->onError(errorText(row.error()));
                                            answer(parseBytes(row.value()));
                                        });
                         });
        });
    }

    void assetsReplace(const Json& args, const Json& target, const Reply& reply) {
        std::string error;
        const auto host = daemonHost(error);
        if (!host) return reply(refusal(error));
        const std::string project = text(target, "project");
        if (project.empty()) return reply(refusal("Open a local project first."));
        const std::string path = text(args, "file_path");
        const std::string base64 = text(args, "content_base64");
        if (path.empty() == base64.empty()) return reply(refusal("Provide exactly one of content_base64 or file_path."));
        const QString qpath = qs(path);
        if (!path.empty() && !QFileInfo(qpath).isAbsolute()) return reply(refusal("file_path must be an absolute path on this computer."));
        const std::string name = !qs(text(args, "name")).trimmed().isEmpty()
                                     ? qs(text(args, "name")).trimmed().toStdString()
                                     : (path.empty() ? std::string("upload.bin") : QFileInfo(qpath).fileName().toStdString());
        if (static_cast<qint64>(base64.size()) > (kMaxBase64Bytes / 3 + 1) * 4) return reply(refusal("content_base64 is larger than 32 MiB."));
        struct ReplaceRequest {
            std::string project;
            std::string assetId;
            std::string path;
            QString qpath;
            std::string base64;
            std::string name;
            std::string contentType;
        };
        // Immutable across the offUi worker; assetId is written on the UI thread before offUi starts.
        auto req = std::make_shared<ReplaceRequest>(ReplaceRequest{project, {}, path, qpath, base64, name, text(args, "content_type")});
        const WeakHost weak = host;
        withAsset(host, project, text(args, "asset_id"), reply, [weak, req, reply](State& state, const std::string& id) {
            req->assetId = id;
            auto source = state.offUi<UploadSource>([req](const std::stop_token& stop) -> nodetool::Result<UploadSource> {
                UploadSource out;
                if (!req->base64.empty()) {
                    auto decoded = QByteArray::fromBase64Encoding(QByteArray::fromStdString(req->base64), QByteArray::AbortOnBase64DecodingErrors);
                    if (!decoded) return nodetool::Error{nodetool::Errc::Invalid, "content_base64 must be valid base64.", {}};
                    if (decoded.decoded.size() > kMaxBase64Bytes) return nodetool::Error{nodetool::Errc::Invalid, "content_base64 is larger than 32 MiB.", {}};
                    auto dir = std::make_shared<QTemporaryDir>();
                    if (!dir->isValid()) return nodetool::Error{nodetool::Errc::Internal, "Could not create a temporary folder for upload.", {}};
                    QString leaf = QFileInfo(qs(req->name)).fileName();
                    if (leaf.isEmpty() || leaf == u"." || leaf == u"..") leaf = QStringLiteral("upload.bin");
                    const QString tempFile = dir->filePath(leaf);
                    QFile file(tempFile);
                    if (!file.open(QIODevice::WriteOnly | QIODevice::Truncate) || file.write(decoded.decoded) != decoded.decoded.size()) {
                        return nodetool::Error{nodetool::Errc::Internal, "The temporary upload file could not be written: " + file.errorString().toStdString(), {}};
                    }
                    out.size = decoded.decoded.size();
                    out.file = tempFile.toStdString();
                    out.tempDir = std::move(dir);
                } else {
                    const QFileInfo info(req->qpath);
                    if (!info.exists() || !info.isFile()) return nodetool::Error{nodetool::Errc::NotFound, "file_path names no file on this computer.", {}};
                    if (info.size() > kMaxPathBytes) return nodetool::Error{nodetool::Errc::Invalid, "The file is larger than 512 MiB.", {}};
                    out.size = info.size();
                    out.file = req->path;
                }
                probeUploadSource(out, stop);
                return out;
            });
            state.when(std::move(source), [weak, req, reply](State& state, nodetool::Result<UploadSource> ready) {
                if (!ready) return reply(refusal(ready.error().message));
                const auto host = weak.lock();
                if (!host) return reply(refusal(kHostClosed));
                state.replaceAssetBytes(
                    host, req->project, req->assetId, req->name, req->contentType, std::move(ready).value(),
                    [reply](Json out) { reply(std::move(out)); },
                    [reply](const std::string& msg) { reply(refusal(msg)); });
            });
        });
    }

    void assetsRescan(const Json& args, const Json& target, const Reply& reply) {
        std::string error;
        const auto host = daemonHost(error);
        if (!host) return reply(refusal(error));
        const std::string project = text(target, "project");
        if (project.empty()) return reply(refusal("Open a local project first."));
        const bool pruneMissing = args.contains("prune_missing") && args["prune_missing"].is_boolean() && args["prune_missing"].get<bool>();
        daemon(host, "assets.rescan", Json{{"projectId", project}, {"pruneMissing", pruneMissing}},
               [reply](State&, nodetool::Result<DaemonAnswer> answer) {
                   if (!answer) return reply(refusal(errorText(answer.error())));
                   reply(answer.value().result);
               });
    }

    // ---- generations -------------------------------------------------------

    // The filters of one generations.list call (LIST_GENERATIONS_SCHEMA of generations.specs.ts). Value.
    struct GenerationQuery {
        Json where = Json::array();  // the daemon's filters on provider, capability and id
        std::string status;          // the public state; empty: every state
        int limit = 50;
        std::string clipId;          // the clip the generations landed on; empty: no clip filter
    };

    void generationsList(const Json& args, const Reply& reply) {
        std::string error;
        const auto host = daemonHost(error);
        if (!host) return reply(refusal(error));
        GenerationQuery query;
        query.status = text(args, "status");
        if (!query.status.empty() && !isPublicStatus(query.status)) {
            std::string names;
            for (const auto status : kPublicStatuses) names += (names.empty() ? "" : ", ") + std::string(status);
            return reply(refusal("status must be one of: " + names + "."));
        }
        query.limit = intArg(args, "limit", 50, 1, 500);
        for (const char* key : {"provider", "capability"}) {
            if (const auto value = text(args, key); !value.empty()) query.where.push_back(Json{{"column", key}, {"op", "="}, {"value", value}});
        }
        const std::string clip = text(args, "clip_id");
        if (clip.empty()) return listGenerations(host, std::move(query), Json::array(), nullptr, 0, reply);
        const WeakHost weak = host;
        withClipGenerations(host, clip, reply, [weak, query = std::move(query), reply](State& state, const std::string& clipId, Json ids) mutable {
            if (ids.empty()) return reply(Json{{"generations", Json::array()}});
            const auto host = weak.lock();
            if (!host) return reply(refusal(kHostClosed));
            query.clipId = clipId;
            query.where.push_back(Json{{"column", "id"}, {"op", "in"}, {"value", std::move(ids)}});
            state.listGenerations(host, std::move(query), Json::array(), nullptr, 0, reply);
        });
    }

    // fn(state, clip id, the ids of the generations attached to it). `input`
    // is a clip id or its first 12 characters (Resource ID Principles): a
    // prefix that starts more than one attached clip's id is refused.
    template<class F> void withClipGenerations(const HostPtr& host, const std::string& input, const Reply& reply, F fn) {
        const Json clips = Json{{"column", "target_type"}, {"op", "="}, {"value", "timeline_clip"}};
        const Json columns = Json::array({"generation_id", "target_id"});
        const WeakHost weak = host;
        const auto exact = Json::array({clips, Json{{"column", "target_id"}, {"op", "="}, {"value", input}}});
        genericRows(host, Json{{"kind", "generation_attachment"}, {"where", exact}, {"limit", kMaxClipGenerations}, {"columns", columns}}, reply,
                    [weak, clips, columns, input, reply, fn = std::move(fn)](State& state, const Json& rows) mutable {
                        if (!rows.empty() || !isHex(input, 12)) return fn(state, input, idsOf(rows));
                        const auto host = weak.lock();
                        if (!host) return reply(refusal(kHostClosed));
                        // Every id that starts with the prefix sorts between the prefix and the prefix followed by "g".
                        const auto range = Json::array({clips, Json{{"column", "target_id"}, {"op", ">"}, {"value", input}},
                                                        Json{{"column", "target_id"}, {"op", "<"}, {"value", input + "g"}}});
                        state.genericRows(host, Json{{"kind", "generation_attachment"}, {"where", range}, {"limit", kMaxClipGenerations}, {"columns", columns}},
                                          reply, [input, reply, fn = std::move(fn)](State& state, const Json& matches) mutable {
                                              std::vector<std::string> clipIds;
                                              for (const auto& row : matches) {
                                                  const auto id = text(row, "target_id");
                                                  if (id.starts_with(input) && std::find(clipIds.begin(), clipIds.end(), id) == clipIds.end()) clipIds.push_back(id);
                                              }
                                              if (clipIds.empty()) return fn(state, input, Json::array());
                                              const auto resolved = resolvePrefix(input, clipIds, "clip", "clips", "with a generation");
                                              if (!resolved.error.empty()) return reply(refusal(resolved.error));
                                              Json rows = Json::array();
                                              for (const auto& row : matches) {
                                                  if (text(row, "target_id") == resolved.id) rows.push_back(row);
                                              }
                                              fn(state, resolved.id, idsOf(rows));
                                          });
                    });
    }

    // The distinct generation ids of attachment rows.
    static Json idsOf(const Json& rows) {
        Json ids = Json::array();
        std::set<std::string> seen;
        for (const auto& row : rows) {
            if (const auto id = text(row, "generation_id"); !id.empty() && seen.insert(id).second) ids.push_back(id);
        }
        return ids;
    }

    // One page of generations.list, newest first. Without a status filter the
    // first page answers. With one, the state is derived from each row, so
    // older pages are read until `limit` rows match or kScanRows rows were read.
    void listGenerations(const HostPtr& host, GenerationQuery query, Json list, Json cursor, int scanned, const Reply& reply) {
        const int page = query.status.empty() ? query.limit : std::max(query.limit, kStatusPage);
        Json params{{"kind", "prediction"},
                    {"where", query.where},
                    {"order", Json::array({Json{{"column", "created_at"}, {"direction", "desc"}}})},
                    {"limit", page},
                    {"columns", predictionColumns()}};
        if (cursor.is_string()) params["cursor"] = std::move(cursor);
        const WeakHost weak = host;
        daemon(host, "rows.list", std::move(params),
               [weak, query = std::move(query), list = std::move(list), scanned, reply](State& state, nodetool::Result<DaemonAnswer> answer) mutable {
                   if (!answer) return reply(refusal(errorText(answer.error())));
                   const Json& payload = answer.value().payload;
                   const Json& rows = arrayOf(payload, "rows");
                   for (const auto& row : rows) {
                       if (list.size() >= static_cast<std::size_t>(query.limit)) break;
                       Json record = generationRecord(row);
                       if (!query.status.empty() && text(record, "status") != query.status) continue;
                       setAssetUris(record);
                       if (!query.clipId.empty()) record["clip_id"] = query.clipId;
                       list.push_back(std::move(record));
                   }
                   scanned += static_cast<int>(rows.size());
                   Json next = field(payload, "next");
                   if (list.size() >= static_cast<std::size_t>(query.limit) || query.status.empty() || !next.is_string()) {
                       return reply(Json{{"generations", std::move(list)}});
                   }
                   if (scanned >= kScanRows) {
                       return reply(Json{{"generations", std::move(list)},
                                         {"note", "Read the newest " + std::to_string(scanned) +
                                                      " generations; older ones were not searched. Narrow the list with provider or capability."}});
                   }
                   const auto host = weak.lock();
                   if (!host) return reply(refusal(kHostClosed));
                   state.listGenerations(host, std::move(query), std::move(list), std::move(next), scanned, reply);
               });
    }

    void generationsGet(const Json& args, const Reply& reply) {
        std::string error;
        const auto host = daemonHost(error);
        if (!host) return reply(refusal(error));
        const WeakHost weak = host;
        withGeneration(host, text(args, "generation_id"), reply, [weak, reply](State& state, const std::string& id) {
            const auto host = weak.lock();
            if (!host) return reply(refusal(kHostClosed));
            state.fetchGeneration(host, id, reply);
        });
    }

    // ---- entities ----------------------------------------------------------

    void entitiesList(const Json& args, const Reply& reply) {
        std::string error;
        const auto host = daemonHost(error);
        if (!host) return reply(refusal(error));
        Json query{{"limit", kEntityScan}};
        const auto kind = text(args, "kind");
        if (!kind.empty()) query["kind"] = kind;
        if (const auto project = text(args, "project_id"); !project.empty()) query["projectId"] = project;
        const QString needle = qs(text(args, "query")).trimmed().toLower();
        const int limit = intArg(args, "limit", 100, 1, 500);
        when(host->rows()->list(Kind::Entity, query.dump(), nodetool::Priority::Interactive),
             [needle, limit, reply](State&, nodetool::Result<nodetool::Bytes> list) {
                 if (!list) return reply(refusal(errorText(list.error())));
                 Json entities = Json::array();
                 int total = 0;
                 for (const auto& entity : parseBytes(list.value())) {
                     if (!containsText(text(entity, "name"), needle) && !containsText(text(entity, "descriptor"), needle)) continue;
                     ++total;
                     if (static_cast<int>(entities.size()) < limit) entities.push_back(entityRow(entity));
                 }
                 const auto count = entities.size();
                 reply(Json{{"entities", std::move(entities)}, {"count", count}, {"total", total}});
             });
    }

    void entitiesGet(const Json& args, const Reply& reply) {
        std::string error;
        const auto host = daemonHost(error);
        if (!host) return reply(refusal(error));
        const WeakHost weak = host;
        withEntity(host, text(args, "entity_id"), reply, [weak, reply](State& state, const std::string& id) {
            const auto host = weak.lock();
            if (!host) return reply(refusal(kHostClosed));
            state.when(host->rows()->get(Kind::Entity, id, nodetool::Priority::Interactive), [id, reply](State&, nodetool::Result<nodetool::Bytes> row) {
                if (!row) return reply(refusal(errorText(row.error())));
                const Json entity = parseBytes(row.value());
                if (!entity.is_object()) return reply(refusal("Entity " + id + " was not found."));
                reply(Json{{"entity", entity}});
            });
        });
    }

    void entitiesApply(const Json& args, const Reply& reply) {
        std::string error;
        const auto host = daemonHost(error);
        if (!host) return reply(refusal(error));
        if (!has(args, "text") || !args["text"].is_string()) return reply(refusal("text is required and must be a string."));
        std::optional<std::set<std::string>> explicitIds;
        if (has(args, "entity_ids") && isStringArray(args["entity_ids"]) && !args["entity_ids"].empty()) {
            explicitIds.emplace();
            for (const auto& id : args["entity_ids"]) explicitIds->insert(id.get<std::string>());
        }
        const std::string base = args["text"].get<std::string>();
        when(host->rows()->list(Kind::Entity, Json{{"limit", kEntityScan}}.dump(), nodetool::Priority::Interactive),
             [base, explicitIds, reply](State&, nodetool::Result<nodetool::Bytes> list) {
                 if (!list) return reply(refusal(errorText(list.error())));
                 const Json entities = parseBytes(list.value());
                 Json out = injectEntities(base, entities.is_array() ? entities : Json::array(), explicitIds);
                 if (explicitIds) {
                     Json missing = Json::array();
                     for (const auto& id : *explicitIds) {
                         const bool found = std::any_of(entities.begin(), entities.end(), [&id](const Json& entity) { return text(entity, "id") == id; });
                         if (!found) missing.push_back(id);
                     }
                     if (!missing.empty()) out["missing_entity_ids"] = std::move(missing);
                 }
                 reply(std::move(out));
             });
    }

    // The optional fields of an entity write as the daemon's input names them, or a refusal text.
    static std::string entityFields(const Json& args, Json& input) {
        if (has(args, "lora") || has(args, "palette")) return kLoraNeedsServer;
        if (has(args, "kind")) {
            if (!isEntityKind(text(args, "kind"))) return "kind must be one of: character, location, style, prop.";
            input["kind"] = text(args, "kind");
        }
        for (const char* field : {"name", "descriptor"}) {
            if (!has(args, field)) continue;
            if (!args[field].is_string() || qs(args[field].get<std::string>()).trimmed().isEmpty()) {
                return std::string(field) + " must be a non-empty string.";
            }
            input[field] = args[field];
        }
        if (has(args, "description")) {
            if (!args["description"].is_string()) return "description must be a string.";
            input["description"] = args["description"];
        }
        if (has(args, "voice_id")) {
            if (!args["voice_id"].is_string() && !args["voice_id"].is_null()) return "voice_id must be a string or null.";
            input["voiceId"] = args["voice_id"];
        }
        if (has(args, "tags")) {
            // The daemon refuses tags: null. An empty list clears the labels the same way.
            if (args["tags"].is_null()) input["tags"] = Json::array();
            else if (isStringArray(args["tags"])) input["tags"] = args["tags"];
            else return "tags must be an array of strings or null.";
        }
        if (has(args, "project_id")) {
            if (!args["project_id"].is_string() || text(args, "project_id").empty()) return "project_id must be a non-empty string.";
            input["projectId"] = args["project_id"];
        }
        return {};
    }

    static Json parseAssetMetadata(const Json& asset) {
        if (!asset.is_object()) return Json::object();
        const auto it = asset.find("metadata");
        if (it == asset.end() || it->is_null()) return Json::object();
        if (it->is_object()) return *it;
        if (it->is_string()) {
            const Json parsed = Json::parse(it->get_ref<const std::string&>(), nullptr, false);
            if (!parsed.is_discarded() && parsed.is_object()) return parsed;
        }
        return Json::object();
    }

    static std::string nextAssetIso(const std::string& previous) {
        const qint64 nowMs = QDateTime::currentMSecsSinceEpoch();
        qint64 prevMs = -1;
        if (!previous.empty()) {
            const QDateTime parsed = QDateTime::fromString(qs(previous), Qt::ISODateWithMs);
            if (parsed.isValid()) prevMs = parsed.toMSecsSinceEpoch();
        }
        const qint64 nextMs = prevMs >= nowMs ? prevMs + 1 : nowMs;
        return QDateTime::fromMSecsSinceEpoch(nextMs, QTimeZone::utc()).toString(Qt::ISODateWithMs).toStdString();
    }

    static std::string systemEntityRefusal(const Json& asset, const Json& metadata, const std::string& fallbackId) {
        const auto it = metadata.find("nodetool_entity");
        if (it == metadata.end() || !it->is_object()) return {};
        if (!it->value("system", false)) return {};
        std::string label = text(asset, "name");
        if (label.empty()) label = text(asset, "id");
        if (label.empty()) label = fallbackId;
        return "\"" + label + "\" is a shipped style preset and cannot be changed. Use \"Add your own style\" to make an editable copy.";
    }

    static std::string answeredProjectId(const HostPtr& host, const std::string& projectId) {
        if (!projectId.empty() && projectId != "default") return projectId;
        const std::string uid = host->appHost()->userId().toStdString();
        return "personal:" + (uid.empty() ? std::string("1") : uid);
    }

    // Patches an asset row via generic `rows.write` (`store.generic.v1`) and reads back the entity view.
    template<class F> void writeAssetPatch(const HostPtr& host, const std::string& assetId, const std::string& baseUpdatedAt,
                                           Json setFields, const std::string& projectId, F fn) {
#if defined(NODETOOL_APP_HOST_DAEMON)
        const auto client = host ? host->appHost()->daemonClient() : nullptr;
        if (!client) {
            fn(*this, nodetool::Result<nodetool::daemon::RowsWriteReply>(
                          nodetool::Error{nodetool::Errc::Unsupported, kNeedsDaemon, {}}));
            return;
        }
        nodetool::daemon::RowsWriteRequest req;
        req.mutationId = QUuid::createUuid().toString(QUuid::Id128).toStdString();
        Json patchOp = {{"patch", "asset"}, {"id", assetId}, {"set", std::move(setFields)}};
        if (!baseUpdatedAt.empty()) patchOp["expect"] = {{"updated_at", baseUpdatedAt}};
        req.ops = Json::array({std::move(patchOp)});
        req.events = Json::array({{{"kind", "asset"},
                                   {"id", assetId},
                                   {"projectId", answeredProjectId(host, projectId)},
                                   {"change", "updated"}}});
        nodetool::daemon::CallOptions opts;
        opts.priority = nodetool::Priority::Interactive;
        opts.requireCapabilities = {std::string(nodetool::daemon::wire::capability::kStoreGeneric)};
        when(nodetool::daemon::rowsWrite(*client, std::move(req), std::move(opts)), std::move(fn));
#else
        (void)host;
        (void)assetId;
        (void)baseUpdatedAt;
        (void)setFields;
        (void)projectId;
        fn(*this, nodetool::Result<int>(nodetool::Error{nodetool::Errc::Unsupported, kNeedsDaemon, {}}));
#endif
    }

    void writeEntityMarker(const HostPtr& host, const std::string& targetAssetId, const Json& input, bool requireExistingMarker,
                           const Reply& reply) {
        const WeakHost weak = host;
        daemon(host, "rows.get",
               Json{{"kind", "asset"},
                    {"id", targetAssetId},
                    {"columns", Json::array({"id", "name", "project_id", "content_type", "metadata", "workspace_path", "updated_at"})}},
               [weak, targetAssetId, input, requireExistingMarker, reply](State& state, nodetool::Result<DaemonAnswer> got) {
                   if (!got) return reply(refusal(errorText(got.error())));
                   const Json& asset = got.value().payload;
                   if (!asset.is_object()) return reply(refusal("Asset " + targetAssetId + " was not found."));
                   const std::string fullId = text(asset, "id").empty() ? targetAssetId : text(asset, "id");
                   const Json storedMeta = parseAssetMetadata(asset);
                   if (const std::string locked = systemEntityRefusal(asset, storedMeta, fullId); !locked.empty()) {
                       return reply(refusal(locked));
                   }
                   const auto existingMarkerIt = storedMeta.find("nodetool_entity");
                   const bool hasMarker = existingMarkerIt != storedMeta.end() && existingMarkerIt->is_object();
                   if (requireExistingMarker && !hasMarker) {
                       return reply(refusal("Entity " + fullId + " was not found."));
                   }
                   if (!requireExistingMarker) {
                       const std::string contentType = text(asset, "content_type");
                       if (!contentType.starts_with("image/")) {
                           const std::string label = text(asset, "name").empty() ? fullId : text(asset, "name");
                           return reply(refusal(label + " is a " + contentType + " asset; entities are image assets."));
                       }
                   }

                   Json nextMarker = hasMarker ? *existingMarkerIt : Json::object();
                   for (const char* key : {"kind", "name", "descriptor", "description", "tags"}) {
                       if (input.contains(key)) nextMarker[key] = input[key];
                   }
                   if (input.contains("voiceId")) {
                       if (input["voiceId"].is_null()) nextMarker.erase("voice_id");
                       else nextMarker["voice_id"] = input["voiceId"];
                   }
                   if (input.contains("imageAssetId")) {
                       const std::string imageId = text(input, "imageAssetId");
                       if (!imageId.empty() && imageId != fullId) nextMarker["reference_asset_id"] = imageId;
                       else nextMarker.erase("reference_asset_id");
                   }

                   const std::string currentProject = text(asset, "project_id").empty() ? std::string("default") : text(asset, "project_id");
                   std::string nextProject = currentProject;
                   if (const std::string requestedProject = text(input, "projectId"); !requestedProject.empty()) {
                       if (!text(asset, "workspace_path").empty() && currentProject != requestedProject) {
                           return reply(refusal("Asset " + fullId +
                                                " is a file in its project folder and cannot change project on this host."));
                       }
                       nextProject = requestedProject;
                   }

                   Json nextMeta = storedMeta;
                   nextMeta["nodetool_entity"] = std::move(nextMarker);
                   const std::string baseAt = text(asset, "updated_at");
                   const std::string nextAt = nextAssetIso(baseAt);
                   Json setFields = {{"metadata", std::move(nextMeta)}, {"project_id", nextProject}, {"updated_at", nextAt}};

                   const auto host = weak.lock();
                   if (!host) return reply(refusal(kHostClosed));
                   state.writeAssetPatch(host, fullId, baseAt, std::move(setFields), nextProject,
                                         [weak, fullId, reply](State& state, const auto& written) {
                                             if (!written) return reply(refusal(errorText(written.error())));
                                             const auto host = weak.lock();
                                             if (!host) return reply(refusal(kHostClosed));
                                             state.when(host->rows()->get(Kind::Entity, fullId, nodetool::Priority::Interactive),
                                                        [fullId, reply](State&, nodetool::Result<nodetool::Bytes> row) {
                                                            if (!row) return reply(refusal(errorText(row.error())));
                                                            const Json entity = parseBytes(row.value());
                                                            if (!entity.is_object()) {
                                                                return reply(refusal("Entity " + fullId + " was not readable after write."));
                                                            }
                                                            const std::string id = text(entity, "id").empty() ? fullId : text(entity, "id");
                                                            reply(Json{{"entity", entity}, {"entity_id", id}, {"id", id}});
                                                        });
                                         });
               });
    }

    void entitiesCreate(const Json& args, const Json& target, const Reply& reply) {
        std::string error;
        const auto host = daemonHost(error);
        if (!host) return reply(refusal(error));
        for (const char* field : {"kind", "name", "descriptor"}) {
            if (!has(args, field)) return reply(refusal(std::string(field) + " is required."));
        }
        Json input = Json::object();
        if (auto problem = entityFields(args, input); !problem.empty()) return reply(refusal(problem));
        if (!input.contains("projectId") && !text(target, "project").empty()) input["projectId"] = text(target, "project");
        const WeakHost weak = host;
        withAsset(host, text(target, "project"), text(args, "asset_id"), reply, [weak, input, reply](State& state, const std::string& assetId) {
            const auto host = weak.lock();
            if (!host) return reply(refusal(kHostClosed));
            // An entity that exists already is changed with update, as create_entity refuses it.
            state.when(host->rows()->get(Kind::Entity, assetId, nodetool::Priority::Interactive),
                       [weak, input, assetId, reply](State& state, nodetool::Result<nodetool::Bytes> row) {
                           if (!row) return reply(refusal(errorText(row.error())));
                           if (parseBytes(row.value()).is_object()) {
                               return reply(refusal("That asset is already an entity — use entities.update to change it."));
                           }
                           const auto host = weak.lock();
                           if (!host) return reply(refusal(kHostClosed));
                           Json query{{"limit", kEntityScan}, {"kind", input.at("kind")}};
                           if (input.contains("projectId")) query["projectId"] = input.at("projectId");
                           state.when(host->rows()->list(Kind::Entity, query.dump(), nodetool::Priority::Interactive),
                                      [weak, input, assetId, reply](State& state, nodetool::Result<nodetool::Bytes> list) mutable {
                                          if (!list) return reply(refusal(errorText(list.error())));
                                          const QString wanted = normalizedName(text(input, "name"));
                                          for (const auto& entity : parseBytes(list.value())) {
                                              if (text(entity, "kind") == text(input, "kind") && normalizedName(text(entity, "name")) == wanted) {
                                                  return reply(refusal("An entity named \"" + text(input, "name") + "\" (" + text(input, "kind") +
                                                                       ") exists already: " + text(entity, "id") +
                                                                       ". Change it with entities.update, or pick another name."));
                                              }
                                          }
                                          const auto host = weak.lock();
                                          if (!host) return reply(refusal(kHostClosed));
                                          input["imageAssetId"] = assetId;
                                          state.writeEntityMarker(host, assetId, input, false, reply);
                                      });
                       });
        });
    }

    void entitiesUpdate(const Json& args, const Json& target, const Reply& reply) {
        std::string error;
        const auto host = daemonHost(error);
        if (!host) return reply(refusal(error));
        Json input = Json::object();
        if (auto problem = entityFields(args, input); !problem.empty()) return reply(refusal(problem));
        const bool swap = has(args, "asset_id");
        if (swap && !args["asset_id"].is_null() && text(args, "asset_id").empty()) {
            return reply(refusal("asset_id must be a non-empty string, or null to go back to the entity's own image."));
        }
        if (input.empty() && !swap) {
            return reply(refusal("Nothing to update — pass at least one field to change (kind, name, descriptor, description, voice_id, "
                                 "tags, project_id, asset_id)."));
        }
        const WeakHost weak = host;
        const std::string project = text(target, "project");
        const std::string picture = swap ? text(args, "asset_id") : std::string();
        withEntity(host, text(args, "entity_id"), reply, [weak, project, picture, swap, input, reply](State& state, const std::string& id) mutable {
            const auto save = [weak, id, reply](State& state, const Json& nextInput) {
                const auto host = weak.lock();
                if (!host) return reply(refusal(kHostClosed));
                state.writeEntityMarker(host, id, nextInput, true, reply);
            };
            if (!swap) return save(state, input);
            // Null, or the entity's own id, shows the entity's own image again.
            if (picture.empty()) {
                input["imageAssetId"] = id;
                return save(state, input);
            }
            const auto host = weak.lock();
            if (!host) return reply(refusal(kHostClosed));
            state.withAsset(host, project, picture, reply, [weak, input, save, reply](State& state, const std::string& assetId) mutable {
                const auto host = weak.lock();
                if (!host) return reply(refusal(kHostClosed));
                state.daemon(host, "rows.get",
                             Json{{"kind", "asset"},
                                  {"id", assetId},
                                  {"columns", Json::array({"id", "name", "content_type"})}},
                             [input, assetId, save, reply](State& state, nodetool::Result<DaemonAnswer> got) mutable {
                                 if (!got) return reply(refusal(errorText(got.error())));
                                 const Json& pic = got.value().payload;
                                 if (!pic.is_object()) return reply(refusal("Asset " + assetId + " was not found."));
                                 const std::string contentType = text(pic, "content_type");
                                 if (!contentType.starts_with("image/")) {
                                     const std::string label = text(pic, "name").empty() ? assetId : text(pic, "name");
                                     return reply(refusal(label + " is a " + contentType + " asset; entities are image assets."));
                                 }
                                 input["imageAssetId"] = text(pic, "id").empty() ? assetId : text(pic, "id");
                                 save(state, input);
                             });
            });
        });
    }

    void entitiesDelete(const Json& args, const Reply& reply) {
        std::string error;
        const auto host = daemonHost(error);
        if (!host) return reply(refusal(error));
        const WeakHost weak = host;
        withEntity(host, text(args, "entity_id"), reply, [weak, reply](State& state, const std::string& id) {
            const auto host = weak.lock();
            if (!host) return reply(refusal(kHostClosed));
            state.daemon(host, "rows.get",
                         Json{{"kind", "asset"},
                              {"id", id},
                              {"columns", Json::array({"id", "name", "project_id", "metadata", "updated_at"})}},
                         [weak, id, reply](State& state, nodetool::Result<DaemonAnswer> got) {
                             if (!got) return reply(refusal(errorText(got.error())));
                             const Json& asset = got.value().payload;
                             if (!asset.is_object()) return reply(refusal("Entity " + id + " was not found."));
                             const std::string fullId = text(asset, "id").empty() ? id : text(asset, "id");
                             Json nextMeta = parseAssetMetadata(asset);
                             if (const std::string locked = systemEntityRefusal(asset, nextMeta, fullId); !locked.empty()) {
                                 return reply(refusal(locked));
                             }
                             if (!nextMeta.contains("nodetool_entity")) {
                                 return reply(refusal("Entity " + fullId + " was not found."));
                             }
                             nextMeta.erase("nodetool_entity");
                             const std::string baseAt = text(asset, "updated_at");
                             const std::string nextAt = nextAssetIso(baseAt);
                             const std::string projectId = text(asset, "project_id").empty() ? std::string("default") : text(asset, "project_id");
                             const auto host = weak.lock();
                             if (!host) return reply(refusal(kHostClosed));
                             state.writeAssetPatch(host, fullId, baseAt,
                                                   Json{{"metadata", std::move(nextMeta)}, {"updated_at", nextAt}},
                                                   projectId, [fullId, reply](State&, const auto& written) {
                                                       if (!written) return reply(refusal(errorText(written.error())));
                                                       reply(Json{{"ok", true}, {"entity_id", fullId}, {"asset_id", fullId}});
                                                   });
                         });
        });
    }

    // ---- storyboards -------------------------------------------------------

    void storyboardsList(const Json& args, const Json& target, const Reply& reply) {
        std::string error;
        const auto host = localHost(error);
        if (!host) return reply(refusal(error));
        Json query = Json::object();
        if (const auto project = text(target, "project"); !project.empty()) query["projectId"] = project;
        const int limit = intArg(args, "limit", 20, 1, 100);
        when(host->rows()->list(Kind::Storyboard, query.dump(), nodetool::Priority::Interactive), [limit, reply](State&, nodetool::Result<nodetool::Bytes> list) {
            if (!list) return reply(refusal(errorText(list.error())));
            Json boards = Json::array();
            for (const auto& board : parseBytes(list.value())) {
                if (static_cast<int>(boards.size()) == limit) break;
                boards.push_back(Json{{"id", text(board, "id")},
                                      {"name", text(board, "name")},
                                      {"shots", numberJson(number(board, "shotCount").value_or(0))},
                                      {"updated_at", text(board, "updatedAt")},
                                      {"revision", text(board, "updatedAt")}});
            }
            reply(Json{{"storyboards", std::move(boards)}});
        });
    }

    void storyboardsGet(const Json& args, const Json& target, const Reply& reply) {
        std::string error;
        const auto host = localHost(error);
        if (!host) return reply(refusal(error));
        const WeakHost weak = host;
        withStoryboard(host, text(target, "project"), text(args, "storyboard_id"), reply, [weak, reply](State& state, const std::string& id) {
            const auto host = weak.lock();
            if (!host) return reply(refusal(kHostClosed));
            state.when(host->documents()->load(DocKind::Storyboard, id), [id, reply](State&, nodetool::Result<nodetool::documents::DocumentEnvelope> loaded) {
                if (!loaded) {
                    return reply(refusal(loaded.error().code == nodetool::Errc::NotFound ? "Storyboard " + id + " was not found." : errorText(loaded.error())));
                }
                reply(storyboardSummary(parseBytes(loaded.value().body), loaded.value().revision.updatedAt));
            });
        });
    }

    void storyboardsCreate(const Json& args, const Json& target, const Reply& reply) {
        std::string error;
        const auto host = localHost(error);
        if (!host) return reply(refusal(error));
        const QString name = qs(text(args, "name")).trimmed();
        if (name.isEmpty()) return reply(refusal("name is required and must be a non-empty string."));
        Json document = emptyStoryboardDocument();
        if (const auto brief = qs(text(args, "brief")).trimmed(); !brief.isEmpty()) document["brief"] = brief.toStdString();
        if (const auto style = qs(text(args, "style")).trimmed(); !style.isEmpty()) document["style"] = style.toStdString();
        if (const auto ratio = qs(text(args, "aspect_ratio")).trimmed(); !ratio.isEmpty()) document["aspectRatio"] = ratio.toStdString();
        const Json body{{"name", name.toStdString()}, {"document", document}};
        Json params{{"kind", "storyboard"}, {"body", body}};
        if (const auto id = text(args, "id"); !id.empty()) params["id"] = id;
        const auto project = !text(args, "project_id").empty() ? text(args, "project_id") : text(target, "project");
        if (!project.empty()) params["projectId"] = project;
        when(host->call("documents.create", params.dump()), [reply](State&, nodetool::Result<nodetool::Bytes> created) {
            if (!created) return reply(refusal(errorText(created.error())));
            const Json board = parseBytes(created.value());
            const auto id = text(board, "id");
            reply(Json{{"ok", true},
                       {"storyboard_id", id},
                       {"id", id},
                       {"name", text(board, "name")},
                       {"project_id", text(board, "projectId")},
                       {"shots", board.contains("document") ? arrayOf(board["document"], "shots").size() : 0},
                       {"updated_at", text(board, "updatedAt")},
                       {"revision", text(board, "updatedAt")}});
        });
    }

    void storyboardsDelete(const Json& args, const Json& target, const Reply& reply) {
        std::string error;
        const auto host = localHost(error);
        if (!host) return reply(refusal(error));
        const WeakHost weak = host;
        withStoryboard(host, text(target, "project"), text(args, "storyboard_id"), reply, [weak, reply](State& state, const std::string& id) {
            const auto host = weak.lock();
            if (!host) return reply(refusal(kHostClosed));
            state.when(host->call("documents.remove", Json{{"kind", "storyboard"}, {"id", id}}.dump()), [id, reply](State&, nodetool::Result<nodetool::Bytes> removed) {
                if (!removed) {
                    return reply(refusal(removed.error().code == nodetool::Errc::NotFound ? "Storyboard " + id + " was not found." : errorText(removed.error())));
                }
                reply(Json{{"ok", true}, {"storyboard_id", id}, {"deleted", true}});
            });
        });
    }

    void storyboardsEdit(const Json& args, const Json& target, const Reply& reply) {
        std::string error;
        const auto host = localHost(error);
        if (!host) return reply(refusal(error));
        if (has(args, "expected_revision") && !args["expected_revision"].is_string()) {
            return reply(refusal("expected_revision must be the revision text that storyboards.get answered."));
        }
        if (has(args, "ops") && !args["ops"].is_array()) return reply(refusal("ops must be an array of {op, ...} objects."));
        if (arrayOf(args, "ops").empty() && !has(args, "name")) return reply(refusal("Pass ops, or a name to rename the storyboard."));
        const WeakHost weak = host;
        // One mutation id for the whole edit: a save that conflicted recorded nothing, and a repeat after a lost connection replays.
        const std::string mutationId = newId();
        withStoryboard(host, text(target, "project"), text(args, "storyboard_id"), reply, [weak, args, mutationId, reply](State& state, const std::string& id) {
            state.editAttempt(weak, id, args, mutationId, 1, reply);
        });
    }

    void editAttempt(const WeakHost& weak, const std::string& id, const Json& args, const std::string& mutationId, int attempt, const Reply& reply) {
        const auto host = weak.lock();
        if (!host) return reply(refusal(kHostClosed));
        when(host->documents()->load(DocKind::Storyboard, id),
             [weak, id, args, mutationId, attempt, reply](State& state, nodetool::Result<nodetool::documents::DocumentEnvelope> loaded) {
                 if (!loaded) {
                     return reply(refusal(loaded.error().code == nodetool::Errc::NotFound ? "Storyboard " + id + " was not found." : errorText(loaded.error())));
                 }
                 const auto revision = loaded.value().revision;
                 const auto expected = text(args, "expected_revision");
                 if (!expected.empty() && expected != revision.updatedAt) {
                     return reply(refusal("The storyboard changed since revision " + expected + "; it is at revision " + revision.updatedAt +
                                          " now. Read it again with storyboards.get, then retry."));
                 }
                 const Json body = parseBytes(loaded.value().body);
                 const QJsonObject before = toQt(body).toObject();
                 QJsonObject board = before;
                 Json results = Json::array();
                 int failed = 0;
                 if (has(args, "name")) {
                     const auto renamed = nt::storyworkspace::patchBoard(board, QStringLiteral("name"), toQt(args["name"]));
                     if (!renamed.ok()) return reply(refusal(renamed.error.toStdString()));
                     board = renamed.resource;
                 }
                 std::string firstErrors;
                 for (const auto& op : arrayOf(args, "ops")) {
                     Json result = applyEditOp(board, op);
                     if (!result.value("ok", false)) {
                         ++failed;
                         firstErrors += (firstErrors.empty() ? "" : "; ") + text(result, "op") + ": " + text(result, "error");
                     }
                     results.push_back(std::move(result));
                 }
                 if (!results.empty() && failed == static_cast<int>(results.size()) && !has(args, "name")) {
                     return reply(refusal("No op applied, so nothing was saved. " + firstErrors));
                 }
                 const auto shotCount = board.value("document").toObject().value("shots").toArray().size();
                 if (board == before) {
                     return reply(Json{{"ok", true}, {"storyboard_id", id}, {"revision", revision.updatedAt}, {"saved", false},
                                       {"shots", shotCount}, {"results", results}, {"failed", failed}});
                 }
                 const auto host = weak.lock();
                 if (!host) return reply(refusal(kHostClosed));
                 nodetool::documents::SaveRequest save;
                 save.kind = DocKind::Storyboard;
                 save.id = id;
                 save.mutationId = mutationId;
                 save.base = revision;
                 const QJsonObject input{{"name", board.value("name")}, {"document", board.value("document")}};
                 const QByteArray encoded = QJsonDocument(input).toJson(QJsonDocument::Compact);
                 std::vector<std::byte> bytes(static_cast<std::size_t>(encoded.size()));
                 std::transform(encoded.begin(), encoded.end(), bytes.begin(), [](char c) { return static_cast<std::byte>(c); });
                 save.body = nodetool::Bytes(std::move(bytes));
                 state.when(host->documents()->save(std::move(save)),
                            [weak, id, args, mutationId, attempt, reply, results, failed, shotCount](State& state, nodetool::Result<nodetool::documents::SaveResult> saved) {
                                if (!saved) {
                                    const bool conflict = saved.error().code == nodetool::Errc::Conflict;
                                    if (conflict && text(args, "expected_revision").empty() && attempt < kMaxSaveAttempts) {
                                        return state.editAttempt(weak, id, args, mutationId, attempt + 1, reply);
                                    }
                                    return reply(refusal(conflict ? "The storyboard changed while the edit was saved. Read it again with storyboards.get, then retry."
                                                                  : errorText(saved.error())));
                                }
                                reply(Json{{"ok", true}, {"storyboard_id", id}, {"revision", saved.value().revision.updatedAt}, {"saved", true},
                                           {"shots", shotCount}, {"results", results}, {"failed", failed}});
                            });
             });
    }

    // ---- direct tools ------------------------------------------------------

    void uploadAsset(const Json& args, const Json& target, const CallDone& done) {
        const auto fail = [done](const std::string& message) { done(nodetool::mcp::errorResult(message)); };
        std::string error;
        const auto host = localHost(error);
        if (!host) return fail(error);
        const auto assets = host->assets();
        if (!assets || !assets->supports(nodetool::app::AssetWrite::Import)) {
            return fail("This project host cannot import assets.");
        }
        const std::string path = text(args, "file_path");
        const std::string base64 = text(args, "content_base64");
        if (path.empty() == base64.empty()) return fail("Provide exactly one of content_base64 or file_path.");
        const QString qpath = qs(path);
        if (!path.empty() && !QFileInfo(qpath).isAbsolute()) return fail("file_path must be an absolute path on this computer.");
        const std::string name = !qs(text(args, "name")).trimmed().isEmpty() ? qs(text(args, "name")).trimmed().toStdString()
                                                                            : (path.empty() ? std::string() : QFileInfo(qpath).fileName().toStdString());
        if (name.empty()) return fail("name is required for a base64 upload.");
        const std::string project = text(target, "project");
        if (project.empty()) return fail("Open a local project first: an upload goes into the project's Imported folder.");
        if (static_cast<qint64>(base64.size()) > (kMaxBase64Bytes / 3 + 1) * 4) return fail("content_base64 is larger than 32 MiB.");
        const bool overwrite = args.contains("overwrite") && args["overwrite"].is_boolean() && args["overwrite"].get<bool>();
        const std::string targetAssetId = text(args, "asset_id");
        struct UploadRequest {
            std::string path;
            QString qpath;
            std::string base64;
            std::string name;
            std::string contentType;
            std::string project;
            bool overwrite = false;
            std::string targetAssetId;
            std::string assetId;  // written on the UI thread after importFile completes
            UploadSource source;  // written on the UI thread after offUi completes
        };
        // Immutable across the offUi worker, then read/updated sequentially on the UI thread.
        auto req = std::make_shared<UploadRequest>(UploadRequest{
            path, qpath, base64, name, text(args, "content_type"), project, overwrite, targetAssetId, {}, {},
        });
        // The stat, media probe or base64 decode and temp write leave the UI thread.
        auto source = offUi<UploadSource>([req](const std::stop_token& stop) -> nodetool::Result<UploadSource> {
            UploadSource out;
            if (!req->base64.empty()) {
                auto decoded = QByteArray::fromBase64Encoding(QByteArray::fromStdString(req->base64), QByteArray::AbortOnBase64DecodingErrors);
                if (!decoded) return nodetool::Error{nodetool::Errc::Invalid, "content_base64 must be valid base64.", {}};
                if (decoded.decoded.size() > kMaxBase64Bytes) return nodetool::Error{nodetool::Errc::Invalid, "content_base64 is larger than 32 MiB.", {}};
                // Shared with the importFile continuation so the temp directory lives until import ends.
                auto dir = std::make_shared<QTemporaryDir>();
                if (!dir->isValid()) return nodetool::Error{nodetool::Errc::Internal, "Could not create a temporary folder for upload.", {}};
                QString leaf = QFileInfo(qs(req->name)).fileName();
                if (leaf.isEmpty() || leaf == u"." || leaf == u"..") leaf = QStringLiteral("upload.bin");
                const QString tempFile = dir->filePath(leaf);
                QFile file(tempFile);
                if (!file.open(QIODevice::WriteOnly | QIODevice::Truncate) || file.write(decoded.decoded) != decoded.decoded.size()) {
                    return nodetool::Error{nodetool::Errc::Internal, "The temporary upload file could not be written: " + file.errorString().toStdString(), {}};
                }
                out.size = decoded.decoded.size();
                out.file = tempFile.toStdString();
                out.tempDir = std::move(dir);
            } else {
                const QFileInfo info(req->qpath);
                if (!info.exists() || !info.isFile()) return nodetool::Error{nodetool::Errc::NotFound, "file_path names no file on this computer.", {}};
                if (info.size() > kMaxPathBytes) return nodetool::Error{nodetool::Errc::Invalid, "The file is larger than 512 MiB.", {}};
                out.size = info.size();
                out.file = req->path;
            }
            probeUploadSource(out, stop);
            return out;
        });
        const WeakHost weak = host;
        when(std::move(source), [weak, req, fail, done](State& state, nodetool::Result<UploadSource> read) {
            if (!read) return fail(read.error().message);
            const auto host = weak.lock();
            if (!host) return fail(kHostClosed);
            req->source = std::move(read).value();
            const auto doImport = [weak, req, fail, done](State& state) {
                const auto host = weak.lock();
                if (!host) return fail(kHostClosed);
                const auto assets = host->assets();
                if (!assets) return fail("This project host cannot import assets.");
                nodetool::app::AssetImport request;
                request.file = req->source.file;
                request.name = req->name;
                request.contentType = req->contentType;
                request.projectId = req->project;
                request.duration = req->source.durationSec;
                request.metadata = req->source.metadata;
                state.when(assets->importFile(std::move(request)),
                           [weak, req, tempDir = req->source.tempDir, fail, done](State& state,
                                                                                  nodetool::Result<nodetool::app::ImportedAsset> imported) {
                               if (!imported) return fail(errorText(imported.error()));
                               const Json asset = Json::parse(imported.value().asset, nullptr, false);
                               req->assetId = text(asset, "id");
                               if (req->assetId.empty()) return fail("The asset import answered no id.");
                               const auto answer = [req, done](const Json& row) {
                                   done(nodetool::mcp::jsonResult(assetImportSummary(req->assetId, row, req->source)));
                               };
                               if (!text(asset, "content_type").empty()) return answer(asset);
                               const auto host = weak.lock();
                               if (!host) return fail(kHostClosed);
                               state.when(host->rows()->get(Kind::Asset, req->assetId, nodetool::Priority::Interactive),
                                          [answer, fail](State&, nodetool::Result<nodetool::Bytes> row) {
                                              if (!row) return fail(errorText(row.error()));
                                              answer(parseBytes(row.value()));
                                          });
                           });
            };
            const auto doReplace = [weak, req, fail, done](State& state, const std::string& id) {
                const auto host = weak.lock();
                if (!host) return fail(kHostClosed);
                state.replaceAssetBytes(
                    host, req->project, id, req->name, req->contentType, req->source,
                    [done](Json out) { done(nodetool::mcp::jsonResult(std::move(out))); },
                    [fail](const std::string& msg) { fail(msg); });
            };
            if (!req->targetAssetId.empty()) {
                std::string daemonErr;
                if (!state.daemonHost(daemonErr)) return fail(daemonErr);
                const Reply refuse = [fail](Json reply) { fail(nodetool::mcp::refusalOf(reply).value_or("Asset lookup failed.")); };
                state.withAsset(host, req->project, req->targetAssetId, refuse,
                                [doReplace](State& state, const std::string& id) { doReplace(state, id); });
                return;
            }
            if (req->overwrite) {
                std::string daemonErr;
                if (state.daemonHost(daemonErr)) {
                    const Reply fallback = [fail](Json reply) { fail(nodetool::mcp::refusalOf(reply).value_or("Asset scan failed.")); };
                    state.scanProjectAssets(host, req->project, fallback,
                                            [req, doImport, doReplace](State& state, std::vector<Json> rows, const Reply&) {
                                                for (const auto& row : rows) {
                                                    if (text(row, "name") == req->name && !text(row, "id").empty()) {
                                                        doReplace(state, text(row, "id"));
                                                        return;
                                                    }
                                                }
                                                doImport(state);
                                            });
                    return;
                }
            }
            doImport(state);
        });
    }

    void viewImage(const Json& args, const Json& target, const CallDone& done) {
        const auto fail = [done](const std::string& message) { done(nodetool::mcp::errorResult(message)); };
        const bool byAsset = has(args, "asset_id") && !text(args, "asset_id").empty();
        const auto time = number(args, "time");
        if (byAsset == time.has_value()) return fail("Provide exactly one of asset_id or time.");
        if (time) {
            if (!std::isfinite(*time) || *time < 0) return fail("time must be a number of seconds at or after zero.");
            if (!owner->m_services.captureFrame) return fail("This app cannot capture a timeline frame now.");
            const QPointer<TimelineMcpStore> self(owner);
            const double seconds = *time;
            owner->m_services.captureFrame(seconds * 1000.0, [self, seconds, fail, done](Json reply) {
                if (!self) return;
                if (const auto refused = nodetool::mcp::refusalOf(reply)) return fail(*refused);
                const auto& frames = arrayOf(reply, "frames");
                const std::string url = frames.empty() ? std::string() : text(frames.front(), "dataUrl");
                State& state = *self->m_state;
                state.when(state.offUi<Picture>([url](const std::stop_token&) { return decodeDataUrl(url); }),
                           [seconds, fail, done](State&, nodetool::Result<Picture> picture) {
                               if (!picture) return fail(picture.error().message);
                               done(imageResult(picture.value(), Json{{"time", seconds}}));
                           });
            });
            return;
        }
        std::string error;
        const auto host = daemonHost(error);
        if (!host) return fail(error);
        const WeakHost weak = host;
        const Reply refuse = [fail](Json reply) { fail(nodetool::mcp::refusalOf(reply).value_or("The asset could not be read.")); };
        withAsset(host, text(target, "project"), text(args, "asset_id"), refuse, [weak, fail, done](State& state, const std::string& id) {
            const auto host = weak.lock();
            if (!host) return fail(kHostClosed);
            state.when(host->rows()->get(Kind::Asset, id, nodetool::Priority::Interactive), [weak, id, fail, done](State& state, nodetool::Result<nodetool::Bytes> row) {
                if (!row) return fail(errorText(row.error()));
                const Json asset = parseBytes(row.value());
                if (!asset.is_object()) return fail("Asset " + id + " was not found.");
                const std::string type = text(asset, "content_type");
                const bool video = type.starts_with("video/");
                if (!type.starts_with("image/") && !video) {
                    return fail("view_image shows images and videos; " + text(asset, "name") + " is a " + type + " asset.");
                }
                const auto host = weak.lock();
                if (!host) return fail(kHostClosed);
                state.daemon(host, "assets.localPath", Json{{"id", id}}, [id, video, fail, done](State& state, nodetool::Result<DaemonAnswer> located) {
                    if (!located) return fail(errorText(located.error()));
                    const QString path = qs(text(located.value().result, "path"));
                    auto read = state.offUi<Picture>([path, video](const std::stop_token& stop) {
                        return video ? readPosterFrame(path, stop) : readImageFile(path);
                    });
                    state.when(std::move(read), [id, fail, done](State&, nodetool::Result<Picture> picture) {
                        if (!picture) return fail(picture.error().message);
                        done(imageResult(picture.value(), Json{{"asset_id", id}}));
                    });
                });
            });
        });
    }

    void awaitGeneration(const Json& args, const CallDone& done) {
        const auto fail = [done](const std::string& message) { done(nodetool::mcp::errorResult(message)); };
        std::string error;
        const auto host = daemonHost(error);
        if (!host) return fail(error);
        const int seconds = intArg(args, "timeout_seconds", kDefaultAwaitSeconds, 1, kMaxAwaitSeconds);
        const WeakHost weak = host;
        const Reply refuse = [fail](Json reply) { fail(nodetool::mcp::refusalOf(reply).value_or("The generation could not be read.")); };
        withGeneration(host, text(args, "generation_id"), refuse, [weak, seconds, done](State& state, const std::string& id) {
            const std::uint64_t key = ++state.next;
            auto waiter = std::make_unique<Waiter>();
            waiter->id = id;
            waiter->started = std::chrono::steady_clock::now();
            waiter->deadline = waiter->started + std::chrono::seconds(seconds);
            waiter->done = done;
            waiter->host = weak;
            state.waits.emplace(key, std::move(waiter));
            state.poll(key);
        });
    }

    // One read of an awaited generation. Answers when it settled or the time
    // is up, else reads again a second later on a single-shot UI timer.
    void poll(std::uint64_t key) {
        const auto found = waits.find(key);
        if (found == waits.end()) return;
        const auto host = found->second->host.lock();
        if (!host) return finishWait(key, nodetool::mcp::errorResult(kHostClosed));
        const QPointer<TimelineMcpStore> self(owner);
        fetchGeneration(host, found->second->id, [self, key](Json record) {
            if (!self) return;
            State& state = *self->m_state;
            const auto it = state.waits.find(key);
            if (it == state.waits.end()) return;
            if (const auto refused = nodetool::mcp::refusalOf(record)) return state.finishWait(key, nodetool::mcp::errorResult(*refused));
            const Waiter& waiter = *it->second;
            const auto now = std::chrono::steady_clock::now();
            const bool finished = settled(text(record, "status"));
            if (!finished && now + std::chrono::milliseconds(kPollMs) <= waiter.deadline) {
                // The timer's context is the store: a store that is gone runs no read.
                QTimer::singleShot(kPollMs, state.owner, [self, key] {
                    if (self) self->m_state->poll(key);
                });
                return;
            }
            if (!finished) record["waited_seconds"] = std::chrono::duration_cast<std::chrono::seconds>(now - waiter.started).count();
            state.finishWait(key, nodetool::mcp::jsonResult(record));
        });
    }

    void finishWait(std::uint64_t key, Json result) {
        const auto found = waits.find(key);
        if (found == waits.end()) return;
        const CallDone done = std::move(found->second->done);
        waits.erase(found);
        done(std::move(result));
    }
};

// ---- TimelineMcpStore -------------------------------------------------------------

TimelineMcpStore::TimelineMcpStore(Services services, QObject* parent)
    : QObject(parent),
      m_services(std::move(services)),
      m_state(std::make_unique<State>(*this)) {}

TimelineMcpStore::~TimelineMcpStore() = default;

void TimelineMcpStore::addTo(nodetool::mcp::CommandCatalog& catalog) {
    const auto table = specs();
    const auto find = [&table](std::string_view tool) -> const Spec* {
        for (const auto& spec : table) {
            if (spec.object + "_" + spec.name == tool) return &spec;
        }
        return nullptr;
    };
    const nodetool::mcp::CommandCatalog::Classify classify = [find](std::string_view tool) -> std::optional<nodetool::mcp::CommandHints> {
        const Spec* spec = find(tool);
        return spec ? std::optional(spec->hints) : std::nullopt;
    };
    const nodetool::mcp::CommandCatalog::Positional positional = [find](std::string_view tool) {
        const Spec* spec = find(tool);
        return spec ? spec->positional : std::string();
    };
    for (const auto& object : kObjects) {
        Json manifest = Json::array();
        for (const auto& spec : table) {
            if (spec.object == object) {
                manifest.push_back(Json{{"name", spec.object + "_" + spec.name}, {"description", spec.description}, {"parameters", spec.parameters}});
            }
        }
        catalog.add(object, manifest, object + "_", classify, {}, positional);
    }
}

nodetool::mcp::Json TimelineMcpStore::directTools() {
    const auto annotations = [](bool readOnly) {
        return Json{{"readOnlyHint", readOnly}, {"destructiveHint", false}, {"openWorldHint", false}};
    };
    Json tools = Json::array({
        Json{{"name", "upload_asset"},
             {"description",
              "Add a file to the open project's asset library, into its Imported folder, probing duration and dimensions. Pass an absolute "
              "file_path on this computer (up to 512 MiB) or content_base64 (up to 32 MiB). Set overwrite: true (or pass asset_id) to replace "
              "an existing asset in place instead of creating a duplicate. Returns the asset id and media facts."},
             {"inputSchema",
              schema({{"file_path", prop("string", "Absolute path of a file on this computer.")},
                      {"content_base64", prop("string", "File bytes encoded as base64.")},
                      {"name", prop("string", "Asset name. Defaults to the file name of file_path; required for content_base64.")},
                      {"content_type", prop("string", "MIME type. Inferred from the name when omitted.")},
                      {"overwrite", prop("boolean", "When true, replace an existing asset with the same name in place.")},
                      {"asset_id", prop("string", "Replace this specific existing asset id in place.")}})},
             {"annotations", annotations(false)}},
        Json{{"name", "view_image"},
             {"description",
              "See an image: an image asset, the poster frame of a video asset, or the composited timeline frame at a time. The image "
              "is at most 1568 pixels on its long side. Pass exactly one of asset_id or time."},
             {"inputSchema",
              schema({{"asset_id", prop("string", "An image or video asset id, or its first 12 characters.")},
                      {"time", prop("number", "Timeline time in seconds.")}})},
             {"annotations", annotations(true)}},
        Json{{"name", "await_generation"},
             {"description",
              "Wait for a running generation to settle and return its record: status, provider and model, cost, its assets and the "
              "clip or take it landed on. A timeout returns the current record with the seconds waited; call again to keep waiting. "
              "Starts nothing and spends nothing."},
             {"inputSchema",
              schema({{"generation_id", prop("string", "The generation id.")},
                      {"timeout_seconds", Json{{"type", "number"}, {"description", "How long to wait (1-600)."}, {"default", kDefaultAwaitSeconds}}}},
                     {"generation_id"})},
             {"annotations", annotations(true)}},
    });
    return tools;
}

bool TimelineMcpStore::dispatch(const nodetool::mcp::Command& command, nodetool::mcp::Json arguments, const nodetool::mcp::Json& target,
                                const nodetool::mcp::CodeRunner::Reply& reply) {
    if (std::find(kObjects.begin(), kObjects.end(), command.object) == kObjects.end()) return false;
    State& s = *m_state;
    const std::string& object = command.object;
    const std::string& name = command.name;
    const Json& args = arguments.is_object() ? arguments : Json::object();
    if (object == "assets") {
        if (name == "list") s.assetsList(args, target, reply);
        else if (name == "get") s.assetsGet(args, target, reply);
        else if (name == "localPath") s.assetsLocalPath(args, target, reply);
        else if (name == "delete") s.assetsDelete(args, target, reply);
        else if (name == "replace") s.assetsReplace(args, target, reply);
        else if (name == "rescan") s.assetsRescan(args, target, reply);
        else return false;
    } else if (object == "generations") {
        if (name == "list") s.generationsList(args, reply);
        else if (name == "get") s.generationsGet(args, reply);
        else return false;
    } else if (object == "entities") {
        if (name == "list") s.entitiesList(args, reply);
        else if (name == "get") s.entitiesGet(args, reply);
        else if (name == "apply") s.entitiesApply(args, reply);
        else if (name == "create") s.entitiesCreate(args, target, reply);
        else if (name == "update") s.entitiesUpdate(args, target, reply);
        else if (name == "delete") s.entitiesDelete(args, reply);
        else return false;
    } else {
        if (name == "list") s.storyboardsList(args, target, reply);
        else if (name == "get") s.storyboardsGet(args, target, reply);
        else if (name == "create") s.storyboardsCreate(args, target, reply);
        else if (name == "edit") s.storyboardsEdit(args, target, reply);
        else if (name == "delete") s.storyboardsDelete(args, target, reply);
        else if (name == "render_stills" || name == "render_clips" || name == "assemble_timeline" || name == "direct" || name == "finish") {
            reply(refusal(kNeedsServer));
        } else {
            return false;
        }
    }
    return true;
}

void TimelineMcpStore::callDirect(const std::string& name, nodetool::mcp::Json arguments, const nodetool::mcp::Json& target,
                                  nodetool::mcp::ToolProvider::CallDone done) {
    const Json& args = arguments.is_object() ? arguments : Json::object();
    if (name == "upload_asset") m_state->uploadAsset(args, target, done);
    else if (name == "view_image") m_state->viewImage(args, target, done);
    else if (name == "await_generation") m_state->awaitGeneration(args, done);
    else done(nodetool::mcp::errorResult("Unknown tool: " + name + "."));
}

}  // namespace nt::mcp
