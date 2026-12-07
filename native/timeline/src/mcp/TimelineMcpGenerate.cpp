#include "mcp/TimelineMcpGenerate.h"

#include "ai/GenerationTransport.h"
#include "aiassist/AssistDocument.h"
#include "server/GenerationTarget.h"
#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"

#include <nodetool/app_host/app_host.h>
#if defined(NODETOOL_APP_HOST_DAEMON)
#include <nodetool/daemon/client.h>
#endif

#include <QElapsedTimer>
#include <QJsonArray>
#include <QMetaObject>
#include <QPointer>
#include <QTimer>
#include <QUuid>
#include <QVariantList>

#include <array>
#include <cmath>
#include <cstdint>
#include <map>
#include <string_view>
#include <utility>

namespace nt::mcp {

namespace {

using nodetool::mcp::Json;
namespace core = nodetool::mcp;

// The waits of one call, in milliseconds.
constexpr int kPollMs = 500;                // between two reads of the generation state
constexpr int kRecordPollMs = 150;          // between two reads while the call waits for its record
constexpr int kConnectPollMs = 250;         // between two reads while the sidecar connects
constexpr qint64 kMaxWaitMs = 600'000;      // the longest wait for a take without background, or for a text answer
constexpr qint64 kConnectWaitMs = 45'000;   // the longest wait for the sidecar's connection
constexpr qint64 kRecordWaitMs = 30'000;    // the longest wait for the generation record
// The longest wait for a cancelled job of the controller to settle. A durable record turns
// cancelled only when the provider confirms, at the sidecar's next recovery pass (every 30 s):
// the call answers "cancelling" before that.
constexpr qint64 kCancelWaitMs = 10'000;
constexpr int kRecordFailures = 3;          // failed record reads before the call stops reading

constexpr const char* kConnecting = "Generation is connecting";
constexpr const char* kRecordNeedsLocal = "NodeTool Timeline reads generation records only in a local project.";
constexpr const char* kRecordNeedsDaemon =
    "NodeTool Timeline reads generation records only through the NodeTool document daemon (NODETOOL_DAEMON=1).";

// Media tools place a clip and wait for its take. Text tools send one tier 1 command and answer
// its text. Cancel stops a generation.
enum class Kind : std::uint8_t { Image, Video, Speech, VideoEdit, Music, Animate, References, ImageEdit, Text, Transcribe, Cancel };

// One generation tool. Immutable, any thread.
struct Tool {
    std::string_view name;
    Kind kind;
    std::string_view capability;  // the Node provider capability it mirrors
    std::string_view media;       // the `type` of its results
    const char* clipKind;         // the kind of ui_timeline_generate_clip; null for the clip edit and the text tools
};

constexpr std::array<Tool, 11> kTools{{
    {"generate_image", Kind::Image, "text_to_image", "image", "text-to-image"},
    {"generate_video", Kind::Video, "text_to_video", "video", "text-to-video"},
    {"generate_speech", Kind::Speech, "text_to_speech", "audio", "text-to-audio"},
    {"edit_video", Kind::VideoEdit, "video_to_video", "video", nullptr},
    {"generate_music", Kind::Music, "text_to_music", "audio", "text-to-music"},
    {"animate_image", Kind::Animate, "image_to_video", "video", "image-to-video"},
    {"generate_video_from_references", Kind::References, "reference_to_video", "video", "text-to-video"},
    {"edit_image", Kind::ImageEdit, "image_to_image", "image", "image-to-image"},
    {"generate_text", Kind::Text, "generate_message", "text", nullptr},
    {"transcribe_audio", Kind::Transcribe, "automatic_speech_recognition", "transcription", nullptr},
    {"cancel_generation", Kind::Cancel, "", "", nullptr},
}};

const Tool* toolOf(std::string_view name) {
    for (const Tool& tool : kTools) {
        if (tool.name == name) return &tool;
    }
    return nullptr;
}

const Tool& toolNamed(std::string_view name) {
    const Tool* tool = toolOf(name);
    Q_ASSERT(tool);
    return *tool;
}

// True for a tool that places a clip and waits for its take.
bool placesMedia(const Tool& tool) { return tool.kind != Kind::Text && tool.kind != Kind::Transcribe && tool.kind != Kind::Cancel; }

std::string text(const Json& object, const char* key) {
    const auto it = object.find(key);
    return it != object.end() && it->is_string() ? it->get<std::string>() : std::string();
}

QString qtext(const Json& object, const char* key) { return QString::fromStdString(text(object, key)); }

bool blank(const std::string& value) { return value.find_first_not_of(" \t\r\n") == std::string::npos; }

QString newRequestId() { return QUuid::createUuid().toString(QUuid::Id128); }

// The model id and its provider: `model` is an id, or an object {id | model, provider} as find_model returns.
std::pair<std::string, std::string> modelOf(const Json& arguments) {
    const auto it = arguments.find("model");
    if (it == arguments.end()) return {};
    if (it->is_string()) return {it->get<std::string>(), std::string()};
    if (!it->is_object()) return {};
    std::string id = text(*it, "id");
    if (id.empty()) id = text(*it, "model");
    return {id, text(*it, "provider")};
}

// The asset id of `value`: a bare id or an asset:// URI. Empty for a path or a URL.
std::string assetIdOf(std::string value) {
    if (value.rfind("asset://", 0) == 0) value.erase(0, 8);
    if (value.empty() || value.find_first_of("/\\:. ") != std::string::npos) return {};
    return value;
}

// Copies the number at `key` into `command` as `field`. An error text for a value that is not a
// number, or not above `minimum` (at or above it when `inclusive`).
std::string copyNumber(const Json& arguments, const char* key, QVariantMap& command, const char* field, double minimum,
                       bool inclusive, double scale = 1) {
    const auto it = arguments.find(key);
    if (it == arguments.end() || it->is_null()) return {};
    if (!it->is_number()) return std::string(key) + " must be a number.";
    const double value = it->get<double>();
    if (!std::isfinite(value) || value < minimum || (!inclusive && value == minimum)) {
        return std::string(key) + (inclusive ? " must not be negative." : " must be above zero.");
    }
    command.insert(QString::fromLatin1(field), value * scale);
    return {};
}

void copyText(const Json& arguments, const char* key, QVariantMap& command, const char* field) {
    if (const std::string value = text(arguments, key); !value.empty()) {
        command.insert(QString::fromLatin1(field), QString::fromStdString(value));
    }
}

// The source image of animate_image and edit_image: `sourceClipId` or `sourceAssetId`.
std::string copySource(const Json& arguments, QVariantMap& command) {
    const std::string clip = text(arguments, "clip_id");
    const std::string file = text(arguments, "input_file");
    if (clip.empty() == file.empty()) {
        return "Pass clip_id, an image clip on the timeline, or input_file, an image asset id or asset:// URI. Pass one of them.";
    }
    if (!clip.empty()) {
        command.insert(QStringLiteral("sourceClipId"), QString::fromStdString(clip));
        return {};
    }
    const std::string asset = assetIdOf(file);
    if (asset.empty()) return "input_file must be an image asset id or an asset:// URI. The timeline reads no workspace files.";
    command.insert(QStringLiteral("sourceAssetId"), QString::fromStdString(asset));
    return {};
}

// The references of generate_video_from_references: image assets and entities.
std::string copyReferences(const Json& arguments, QVariantMap& command) {
    QVariantList images;
    QVariantList entities;
    if (const auto it = arguments.find("reference_files"); it != arguments.end() && !it->is_null()) {
        if (!it->is_array()) return "reference_files must be a list of image asset ids or asset:// URIs.";
        for (const Json& item : *it) {
            const std::string asset = item.is_string() ? assetIdOf(item.get<std::string>()) : std::string();
            if (asset.empty()) return "reference_files must hold image asset ids or asset:// URIs. The timeline reads no workspace files.";
            images.append(QString::fromStdString(asset));
        }
    }
    if (const auto it = arguments.find("entity_ids"); it != arguments.end() && !it->is_null()) {
        if (!it->is_array()) return "entity_ids must be a list of entity ids.";
        for (const Json& item : *it) {
            if (!item.is_string() || blank(item.get<std::string>())) return "entity_ids must hold entity ids.";
            entities.append(QString::fromStdString(item.get<std::string>()));
        }
    }
    if (images.isEmpty() && entities.isEmpty()) {
        return "Pass reference_files (image asset ids or asset:// URIs) or entity_ids: at least one reference.";
    }
    if (!images.isEmpty()) command.insert(QStringLiteral("referenceImageIds"), images);
    if (!entities.isEmpty()) command.insert(QStringLiteral("referenceEntityIds"), entities);
    return {};
}

constexpr const char* kPickModel = "Pass provider and model, such as provider \"fal_ai\" and model \"fal-ai/flux/schnell\". Pick them with find_model.";

// The arguments of the timeline command that starts the media tool `tool`. An error text for bad arguments.
std::string commandOf(const Tool& tool, const Json& arguments, const std::string& provider, const std::string& model,
                      QVariantMap& command) {
    if (provider.empty() || model.empty()) return kPickModel;
    const char* promptKey = tool.kind == Kind::Speech ? "text" : "prompt";
    const std::string prompt = text(arguments, promptKey);
    if (blank(prompt)) return std::string("Pass a nonempty ") + promptKey + ".";
    command.insert(QStringLiteral("provider"), QString::fromStdString(provider));
    command.insert(QStringLiteral("model"), QString::fromStdString(model));
    if (tool.kind == Kind::VideoEdit) {
        const std::string clip = text(arguments, "clip_id");
        if (clip.empty()) return "Pass clip_id: the id of the video clip to change.";
        command.insert(QStringLiteral("clip_id"), QString::fromStdString(clip));
        command.insert(QStringLiteral("instruction"), QString::fromStdString(prompt));
        return {};
    }
    command.insert(QStringLiteral("kind"), QString::fromLatin1(tool.clipKind));
    command.insert(QStringLiteral("prompt"), QString::fromStdString(prompt));
    command.insert(QStringLiteral("autoGenerate"), true);
    copyText(arguments, "track_id", command, "trackId");
    std::string problem = copyNumber(arguments, "start_ms", command, "startMs", 0, true);
    if (tool.kind == Kind::Speech) {
        const std::string voice = text(arguments, "voice");
        if (voice.empty()) return "Pass voice: a voice id of the provider. The timeline needs one for speech.";
        command.insert(QStringLiteral("voice"), QString::fromStdString(voice));
    } else if (tool.kind != Kind::Music) {
        copyText(arguments, "aspect_ratio", command, "aspectRatio");
        copyText(arguments, "resolution", command, "resolution");
    }
    if (problem.empty() && (tool.kind == Kind::Animate || tool.kind == Kind::ImageEdit)) problem = copySource(arguments, command);
    if (problem.empty() && tool.kind == Kind::References) problem = copyReferences(arguments, command);
    if (problem.empty() && tool.kind == Kind::Image) {
        problem = copyNumber(arguments, "width", command, "width", 0, false);
        if (problem.empty()) problem = copyNumber(arguments, "height", command, "height", 0, false);
    }
    if (problem.empty() && tool.kind == Kind::ImageEdit) {
        problem = copyNumber(arguments, "target_width", command, "width", 0, false);
        if (problem.empty()) problem = copyNumber(arguments, "target_height", command, "height", 0, false);
    }
    if (problem.empty() && (tool.kind == Kind::Image || tool.kind == Kind::ImageEdit)) {
        problem = copyNumber(arguments, "duration_ms", command, "durationMs", 0, false);
    }
    if (problem.empty() && (tool.kind == Kind::Video || tool.kind == Kind::Music || tool.kind == Kind::Animate || tool.kind == Kind::References)) {
        problem = copyNumber(arguments, "duration_seconds", command, "durationMs", 0, false, 1000);
    }
    return problem;
}

Json prop(const char* type, const char* description) { return Json{{"type", type}, {"description", description}}; }

Json idList(const char* description) {
    return Json{{"type", "array"}, {"items", Json{{"type", "string"}}}, {"description", description}};
}

// What a tool's schema carries besides its own properties.
enum class Shape : std::uint8_t { Media, Text, Plain };

Json toolObject(const Tool& tool, const char* title, std::string description, Json properties, Json required, Shape shape = Shape::Media) {
    if (shape != Shape::Plain) {
        properties["provider"] = prop("string", "The provider id from find_model, such as fal_ai.");
        properties["model"] = prop("string", "The model id from find_model. The whole find_model hit {provider, id} is also accepted.");
    }
    if (shape == Shape::Media) {
        properties["background"] = prop("boolean",
                                        "true: answer at once with the generation_id while the generation runs. Collect the asset with "
                                        "await_generation. Default false: wait for the take, up to 600 s.");
    }
    properties["timeline_id"] = prop("string", "The open timeline's id or its first 12 characters. Default: the open timeline.");
    properties["project"] = prop("string", "The open project's id or name. Default: the open project.");
    return Json{{"name", std::string(tool.name)},
                {"description", std::move(description)},
                {"inputSchema", Json{{"type", "object"}, {"properties", std::move(properties)}, {"required", std::move(required)}}},
                {"annotations", Json{{"title", title},
                                     {"readOnlyHint", false},
                                     {"destructiveHint", false},
                                     {"idempotentHint", tool.kind == Kind::Cancel},
                                     {"openWorldHint", true}}}};
}

Json placement(Json properties, const char* trackDescription) {
    properties["track_id"] = prop("string", trackDescription);
    properties["start_ms"] = prop("number", "The start of the new clip on the timeline, in milliseconds. Default: the end of the track's last clip.");
    return properties;
}

Json sourceProperties(Json properties, const char* clipDescription) {
    properties["clip_id"] = prop("string", clipDescription);
    properties["input_file"] = prop("string",
                                    "The source image as an asset: its full asset id or asset:// URI. It goes in as its own source clip on "
                                    "a hidden \"Sources\" track. Pass clip_id or input_file.");
    return properties;
}

// Thread-safe post onto the UI thread through an owned anchor, which deleteLater() frees on the
// UI thread. Construct on the UI thread.
class UiReceiver final : public nodetool::Receiver {
public:
    UiReceiver() : m_anchor(std::make_unique<QObject>().release()) {}
    ~UiReceiver() override = default;
    UiReceiver(const UiReceiver&) = delete;
    UiReceiver& operator=(const UiReceiver&) = delete;
    UiReceiver(UiReceiver&&) = delete;
    UiReceiver& operator=(UiReceiver&&) = delete;
    void post(std::function<void()> fn) override { QMetaObject::invokeMethod(m_anchor.get(), std::move(fn), Qt::QueuedConnection); }

private:
    struct DeleteLater {
        void operator()(QObject* object) const noexcept {
            if (object) object->deleteLater();
        }
    };
    std::unique_ptr<QObject, DeleteLater> m_anchor;
};

// One media call, from its first command to its answer. UI thread only. Held by value in State::jobs.
struct Job {
    const Tool* tool = nullptr;
    Json target;
    std::string provider;
    std::string model;
    bool background = false;
    core::ToolProvider::CallDone done;
    QVariantMap command;  // the arguments of the command that starts the generation
    bool retried = false;
    bool finished = false;  // answered: the entry waits for its queued removal
    QString clipId;
    QString requestId;
    QString assetId;
    QString takeId;
    std::string generationId;
    std::string recordError;  // why the call cannot read its generation record
    int recordFailures = 0;
    bool recordPending = false;
    QElapsedTimer waited;  // since the start of the wait (the connection, then the generation)
    QElapsedTimer landed;  // since the take arrived, while the record is still unread
#if defined(NODETOOL_APP_HOST_DAEMON)
    nodetool::Task recordRead;  // the running rows.list; destroying it drops the answer
#endif
};

// One text or cancel call: generate_text, transcribe_audio or cancel_generation. Each sends tier 1
// commands over State::transport and answers from their replies. UI thread only. Held by value in
// State::calls.
struct Call {
    const Tool* tool = nullptr;
    Json target;
    std::string provider;
    std::string model;
    core::ToolProvider::CallDone done;
    bool finished = false;  // answered: the entry waits for its queued removal
    QString command;        // the tier 1 command to send next
    QJsonObject data;       // its data
    QString requestId;      // the RPC request id of the command in flight; empty while none is
    bool waiting = false;   // the command waits for the transport to connect
    QString clipId;         // transcribe_audio: the clip whose asset it reads
    QString assetId;        // transcribe_audio: the asset it reads
    QString cancelRequest;  // cancel_generation: the request id to cancel
    std::string generationId;  // cancel_generation: the generation id it was given
    QString cancelOutcome;     // cancel_generation: the outcome of the cancel_generation command
    QElapsedTimer waited;      // since the cancelled controller job started to settle
#if defined(NODETOOL_APP_HOST_DAEMON)
    nodetool::Task recordRead;  // the rows.list of a generation id; destroying it drops the answer
#endif
};

#if defined(NODETOOL_APP_HOST_DAEMON)
Json payloadJson(const nodetool::Bytes& payload) {
    const auto bytes = payload.view();
    const auto* begin = reinterpret_cast<const char*>(bytes.data());
    return Json::parse(begin, begin + bytes.size(), nullptr, false);
}
#endif

}  // namespace

// The running calls. UI thread only. Owned by TimelineMcpGenerate through m_state. Each later
// step (a timer, a command reply, a daemon answer, a transport reply) finds its call by id
// through a QPointer to the owner, so a step after the owner's destruction does nothing.
// Destroying State destroys the calls: their reads are cancelled and their callers get no answer.
struct TimelineMcpGenerate::State {
    using Step = void (State::*)(std::uint64_t);
    using ReplyStep = void (State::*)(std::uint64_t, const QVariantMap&);

    explicit State(TimelineMcpGenerate& owner) : owner(owner) {}
    // The transport's signals reach the owner, which outlives State: cut them first, so no
    // signal of the closing transport finds the calls already gone.
    ~State() {
        if (transport) QObject::disconnect(transport.get(), nullptr, &owner, nullptr);
    }
    State(const State&) = delete;
    State& operator=(const State&) = delete;
    State(State&&) = delete;
    State& operator=(State&&) = delete;

    TimelineMcpGenerate& owner;
    // Shared: Op::then takes its receiver by shared_ptr and keeps it while an answer is queued.
    std::shared_ptr<UiReceiver> receiver = std::make_shared<UiReceiver>();
    // The connection of the text and cancel calls to the open timeline's generation service: its
    // server, or the provider sidecar of a local project. Opened on first use. Its signals reach
    // the owner's thread; destroying it closes the socket and drops their delivery.
    std::unique_ptr<nt::ai::GenerationTransport> transport;
    QString transportTimeline;  // the timeline the transport is configured for
    QString transportError;     // the last error the transport reported
    // Declared after the receiver and the transport, so the calls and their Tasks go first.
    std::map<std::uint64_t, Job> jobs;
    std::map<std::uint64_t, Call> calls;
    std::uint64_t nextId = 0;

    Job* find(std::uint64_t id) {
        const auto it = jobs.find(id);
        return it == jobs.end() || it->second.finished ? nullptr : &it->second;
    }

    Call* findCall(std::uint64_t id) {
        const auto it = calls.find(id);
        return it == calls.end() || it->second.finished ? nullptr : &it->second;
    }

    void later(std::uint64_t id, int ms, Step step) {
        QTimer::singleShot(ms, &owner, [self = QPointer<TimelineMcpGenerate>(&owner), id, step] {
            if (self) (self->m_state.get()->*step)(id);
        });
    }

    // Runs one ui_timeline_* command for the call `id`, a media job or a text call.
    void run(std::uint64_t id, const QString& tool, QVariantMap args, ReplyStep step) {
        const Json* target = nullptr;
        if (Job* job = find(id)) target = &job->target;
        if (Call* call = findCall(id)) target = &call->target;
        if (!target) return;
        if (!owner.m_services.runTimelineTool) {
            if (find(id)) fail(id, "NodeTool Timeline cannot run its commands yet.");
            else failCall(id, "NodeTool Timeline cannot run its commands yet.");
            return;
        }
        args.insert(QStringLiteral("timeline_id"), qtext(*target, "timeline_id"));
        owner.m_services.runTimelineTool(tool, args, [self = QPointer<TimelineMcpGenerate>(&owner), id, step](const QVariantMap& reply) {
            if (self) (self->m_state.get()->*step)(id, reply);
        });
    }

    // ── Media tools ──

    void start(std::uint64_t id) {
        Job* job = find(id);
        if (!job) return;
        const QString tool = job->tool->clipKind ? QStringLiteral("ui_timeline_generate_clip") : QStringLiteral("ui_timeline_generatively_edit_clip");
        run(id, tool, job->command, &State::started);
    }

    void started(std::uint64_t id, const QVariantMap& reply) {
        Job* job = find(id);
        if (!job) return;
        if (!reply.value(QStringLiteral("ok")).toBool()) {
            const QString error = reply.value(QStringLiteral("error")).toString();
            if (!job->retried && error.startsWith(QLatin1String(kConnecting))) {
                // The command opened the connection. Wait for it, then start once more.
                job->retried = true;
                job->waited.start();
                later(id, kConnectPollMs, &State::awaitConnection);
                return;
            }
            fail(id, error.isEmpty() ? "The timeline did not start the generation." : error.toStdString());
            return;
        }
        const QVariantMap generation = reply.value(QStringLiteral("generation")).toMap();
        job->requestId = generation.value(QStringLiteral("requestId")).toString();
        if (job->tool->clipKind) {
            job->clipId = reply.value(QStringLiteral("clipId")).toString();
        } else {
            job->clipId = job->command.value(QStringLiteral("clip_id")).toString();
        }
        if (job->requestId.isEmpty()) {
            fail(id, "The timeline started the generation without a request id. Read generation.candidates with timeline.get_state.");
            return;
        }
        job->waited.start();
        tick(id);
    }

    void awaitConnection(std::uint64_t id) { run(id, QStringLiteral("ui_timeline_get_state"), {}, &State::connection); }

    void connection(std::uint64_t id, const QVariantMap& reply) {
        Job* job = find(id);
        if (!job) return;
        const QVariantMap generation = reply.value(QStringLiteral("generation")).toMap();
        if (generation.isEmpty()) {
            const QString error = reply.value(QStringLiteral("error")).toString();
            fail(id, error.isEmpty() ? "The timeline generation controller is unavailable." : error.toStdString());
            return;
        }
        if (generation.value(QStringLiteral("ready")).toBool()) {
            start(id);
            return;
        }
        if (job->waited.elapsed() > kConnectWaitMs) {
            const QString error = generation.value(QStringLiteral("error")).toString();
            fail(id, "Generation did not connect in " + std::to_string(kConnectWaitMs / 1000) + " s." +
                         (error.isEmpty() ? std::string() : " " + error.toStdString()));
            return;
        }
        later(id, kConnectPollMs, &State::awaitConnection);
    }

    void tick(std::uint64_t id) {
        Job* job = find(id);
        if (!job) return;
        if (job->generationId.empty() && job->recordError.empty() && !job->recordPending) readRecord(id);
        const bool recordSettled = !job->generationId.empty() || !job->recordError.empty();
        if (!job->assetId.isEmpty()) {
            // The take is in. Wait a little for the record, whose id is the generation_id.
            if (recordSettled || job->landed.elapsed() > kRecordWaitMs) {
                answer(id, completed(*job));
                return;
            }
            later(id, kRecordPollMs, &State::tick);
            return;
        }
        if (job->background && (recordSettled || job->waited.elapsed() > kRecordWaitMs)) {
            answer(id, receipt(*job));
            return;
        }
        // Until it answers, a background call also reads the state, so a generation that fails
        // before its record exists answers its error, not a receipt.
        run(id, QStringLiteral("ui_timeline_get_state"), {}, &State::observed);
    }

    void observed(std::uint64_t id, const QVariantMap& reply) {
        Job* job = find(id);
        if (!job) return;
        const QVariantMap generation = reply.value(QStringLiteral("generation")).toMap();
        if (generation.isEmpty()) {
            fail(id, "The timeline generation controller closed before the take arrived.");
            return;
        }
        for (const QVariant& value : generation.value(QStringLiteral("candidates")).toList()) {
            const QVariantMap take = value.toMap();
            if (take.value(QStringLiteral("requestId")).toString() != job->requestId &&
                take.value(QStringLiteral("id")).toString() != job->requestId) {
                continue;
            }
            if (take.value(QStringLiteral("status")).toString() != QLatin1String("success")) continue;
            const QString asset = take.value(QStringLiteral("assetId")).toString();
            if (asset.isEmpty()) continue;
            job->assetId = asset;
            job->takeId = take.value(QStringLiteral("id")).toString();
            if (const QString clip = take.value(QStringLiteral("clipId")).toString(); !clip.isEmpty()) job->clipId = clip;
            if (const QString known = take.value(QStringLiteral("generationId")).toString(); !known.isEmpty() && job->generationId.empty()) {
                job->generationId = known.toStdString();
            }
            job->landed.start();
            tick(id);
            return;
        }
        const bool idle = !generation.value(QStringLiteral("busy")).toBool() && !generation.value(QStringLiteral("resolving")).toBool();
        if (idle) {
            const QString error = generation.value(QStringLiteral("error")).toString();
            if (generation.value(QStringLiteral("requestId")).toString() != job->requestId) {
                fail(id, "The generation ended without a take. Another generation started on this timeline.");
            } else if (!error.isEmpty()) {
                fail(id, "The generation failed: " + error.toStdString());
            } else {
                fail(id, "The generation ended (" + generation.value(QStringLiteral("state")).toString().toStdString() + ") without a take.");
            }
            return;
        }
        if (job->waited.elapsed() > kMaxWaitMs) {
            answer(id, running(*job));
            return;
        }
        later(id, job->background ? kRecordPollMs : kPollMs, &State::tick);
    }

    // Starts one read of the prediction row whose `column` is `value`, through the daemon of the
    // active local host. The answer goes to `answered`. Without a local daemon the read does not
    // start, and the text says why.
#if defined(NODETOOL_APP_HOST_DAEMON)
    using RecordStep = void (State::*)(std::uint64_t, const nodetool::Result<nodetool::daemon::Reply>&);
    std::string readPrediction(std::uint64_t id, const char* column, const std::string& value, RecordStep answered, nodetool::Task& task) {
        const auto host = nt::server::activeTimelineHost();
        if (!host || !host->isLocal()) return kRecordNeedsLocal;
        const auto client = host->appHost()->daemonClient();
        if (!client) return kRecordNeedsDaemon;
        Json params{{"kind", "prediction"},
                    {"where", Json::array({Json{{"column", column}, {"op", "="}, {"value", value}}})},
                    {"order", Json::array({Json{{"column", "created_at"}, {"direction", "desc"}}})},
                    {"columns", Json::array({"id", "request_id", "status"})},
                    {"limit", 1}};
        nodetool::daemon::CallOptions options;
        options.priority = nodetool::Priority::Background;
        task = client->call("rows.list", std::move(params), {}, options)
                   .then(receiver, [self = QPointer<TimelineMcpGenerate>(&owner), id, answered](nodetool::Result<nodetool::daemon::Reply> reply) {
                       if (self) (self->m_state.get()->*answered)(id, reply);
                   });
        return {};
    }

    // The first row of a rows.list answer, or null.
    static Json firstRow(const nodetool::Result<nodetool::daemon::Reply>& reply) {
        if (!reply) return {};
        const Json body = payloadJson(reply.value().payload);
        const auto rows = body.is_object() ? body.find("rows") : body.end();
        if (rows == body.end() || !rows->is_array() || rows->empty()) return {};
        return rows->front();
    }
#endif

    // Starts one read of the prediction row whose request_id is the call's request id. Without a
    // local daemon the call records why in recordError.
    void readRecord(std::uint64_t id) {
        Job* job = find(id);
        if (!job) return;
#if defined(NODETOOL_APP_HOST_DAEMON)
        job->recordError = readPrediction(id, "request_id", job->requestId.toStdString(), &State::recordAnswered, job->recordRead);
        job->recordPending = job->recordError.empty();
#else
        job->recordError = kRecordNeedsDaemon;
#endif
    }

#if defined(NODETOOL_APP_HOST_DAEMON)
    void recordAnswered(std::uint64_t id, const nodetool::Result<nodetool::daemon::Reply>& reply) {
        Job* job = find(id);
        if (!job) return;
        job->recordPending = false;
        if (!reply) {
            if (reply.error().code != nodetool::Errc::Cancelled && ++job->recordFailures >= kRecordFailures) {
                job->recordError = "The generation record could not be read: " + reply.error().message;
            }
            return;
        }
        if (const Json row = firstRow(reply); row.is_object()) job->generationId = text(row, "id");
    }
#endif

    // The fields of every answer of a started call.
    static Json base(const Job& job) {
        Json body{{"type", std::string(job.tool->media)},
                  {"provider", job.provider},
                  {"model", job.model},
                  {"capability", std::string(job.tool->capability)},
                  {"target", job.target},
                  {"generation_id", job.generationId.empty() ? Json() : Json(job.generationId)}};
        if (!job.clipId.isEmpty()) body["clip_id"] = job.clipId.toStdString();
        if (!job.requestId.isEmpty()) body["request_id"] = job.requestId.toStdString();
        if (job.generationId.empty()) {
            body["record_error"] = (job.recordError.empty() ? std::string("The generation record did not appear.") : job.recordError) +
                                   " The request id is " + job.requestId.toStdString() + ".";
        }
        return body;
    }

    static std::string applyHint(const Job& job, const std::string& take) {
        return "apply it with timeline.apply_take({clip_id: \"" + job.clipId.toStdString() + "\", take_id: \"" + take +
               "\"}) in execute_code.";
    }

    static Json receipt(const Job& job) {
        Json body = base(job);
        body["status"] = "running";
        body["background"] = true;
        // The timeline names a direct take by its request id.
        body["take_id"] = job.requestId.toStdString();
        body["next"] = job.generationId.empty()
                           ? "The generation runs on. Find its take in generation.candidates of timeline.get_state, then " +
                                 applyHint(job, job.requestId.toStdString())
                           : "Call await_generation with this generation_id to collect the asset. The take then waits on clip " +
                                 job.clipId.toStdString() + " for review: look at it, then " + applyHint(job, job.requestId.toStdString());
        return body;
    }

    static Json completed(const Job& job) {
        Json body = base(job);
        body["status"] = "completed";
        if (job.background) body["background"] = true;
        body["asset_id"] = job.assetId.toStdString();
        body["asset_uri"] = "asset://" + job.assetId.toStdString();
        body["take_id"] = job.takeId.toStdString();
        body["next"] = "The take waits on clip " + job.clipId.toStdString() +
                       " for review. Look at it (view_image shows an image or the first frame of a video), then " +
                       applyHint(job, job.takeId.toStdString());
        return body;
    }

    static Json running(const Job& job) {
        Json body = base(job);
        body["status"] = "running";
        body["next"] = job.generationId.empty()
                           ? "The generation still runs after 600 s. Read its take in generation.candidates of timeline.get_state."
                           : "The generation still runs after 600 s. Call await_generation with this generation_id to wait for it.";
        return body;
    }

    // Answers the call once. The entry stays until a queued removal, so no Task is destroyed inside its own answer.
    void finish(std::uint64_t id, Json result) {
        Job* job = find(id);
        if (!job) return;
        job->finished = true;
        core::ToolProvider::CallDone done = std::move(job->done);
        QMetaObject::invokeMethod(
            &owner,
            [self = QPointer<TimelineMcpGenerate>(&owner), id] {
                if (self) self->m_state->jobs.erase(id);
            },
            Qt::QueuedConnection);
        if (done) done(std::move(result));
    }

    void answer(std::uint64_t id, const Json& body) { finish(id, core::jsonResult(body)); }

    void fail(std::uint64_t id, const std::string& message) {
        const Job* job = find(id);
        if (!job) return;
        if (job->requestId.isEmpty()) {
            // Nothing started: no generation, no money spent.
            finish(id, core::errorResult(message));
            return;
        }
        Json body = base(*job);
        body["status"] = "failed";
        body["error"] = message;
        Json result = core::jsonResult(body);
        result["isError"] = true;
        finish(id, std::move(result));
    }

    // ── Text and cancel tools ──

    // The transport for the timeline of `target`, configured and opening. Null, with `error` set,
    // when the timeline's generation service takes no tier 1 calls.
    nt::ai::GenerationTransport* transportFor(const Json& target, std::string& error) {
        const QString timeline = qtext(target, "timeline_id");
        if (transport && transportTimeline == timeline) {
            if (!transport->ready()) transport->open();
            return transport.get();
        }
        const auto saveTarget = nt::server::generationTarget(timeline);
        if (!saveTarget) {
            error = "NodeTool Timeline has no generation service for this timeline. Open a project timeline.";
            return nullptr;
        }
        if (!saveTarget->expectedInstance.isEmpty()) {
            error = "Generation is unavailable for a server that requires instance verification.";
            return nullptr;
        }
        if (const QString refusal = nt::server::localGenerationRefusal(*saveTarget); !refusal.isEmpty()) {
            error = refusal.toStdString();
            return nullptr;
        }
        if (!transport) {
            transport = std::make_unique<nt::ai::GenerationTransport>();
            const QPointer<TimelineMcpGenerate> self(&owner);
            QObject::connect(transport.get(), &nt::ai::GenerationTransport::readyChanged, &owner, [self] {
                if (self) self->m_state->transportReady();
            });
            QObject::connect(transport.get(), &nt::ai::GenerationTransport::response, &owner, [self](const QJsonObject& message) {
                if (self) self->m_state->replied(message);
            });
            QObject::connect(transport.get(), &nt::ai::GenerationTransport::error, &owner, [self](const QString& message) {
                if (self) self->m_state->transportError = message;
            });
            QObject::connect(transport.get(), &nt::ai::GenerationTransport::disconnected, &owner, [self] {
                if (self) self->m_state->transportClosed("The generation service disconnected.");
            });
        } else {
            // The connection of another timeline: its calls get no answer on the new one.
            transportClosed("The open timeline changed before the answer arrived.");
        }
        transport->configure(*saveTarget);
        transportTimeline = timeline;
        transportError.clear();
        transport->open();
        return transport.get();
    }

    // Sends the call's command, now or once the transport connects.
    void send(std::uint64_t id) {
        Call* call = findCall(id);
        if (!call) return;
        std::string error;
        nt::ai::GenerationTransport* connection = transportFor(call->target, error);
        if (!connection) {
            failCall(id, error);
            return;
        }
        if (!connection->ready()) {
            if (!call->waiting) {
                call->waiting = true;
                later(id, static_cast<int>(kConnectWaitMs), &State::connectTimedOut);
            }
            return;
        }
        call->waiting = false;
        const QString requestId = newRequestId();
        if (!connection->send(call->command, call->data, requestId)) {
            failCall(id, "NodeTool Timeline could not send " + call->command.toStdString() + " to the generation service.");
            return;
        }
        call->requestId = requestId;
        QTimer::singleShot(static_cast<int>(kMaxWaitMs), &owner, [self = QPointer<TimelineMcpGenerate>(&owner), id, requestId] {
            if (self) self->m_state->replyTimedOut(id, requestId);
        });
    }

    void transportReady() {
        if (!transport || !transport->ready()) return;
        std::vector<std::uint64_t> waiting;
        for (const auto& [id, call] : calls) {
            if (!call.finished && call.waiting) waiting.push_back(id);
        }
        for (const std::uint64_t id : waiting) send(id);
    }

    // Fails every call that waits for the transport or for a reply on it.
    void transportClosed(const std::string& message) {
        std::vector<std::uint64_t> pending;
        for (const auto& [id, call] : calls) {
            if (!call.finished && (call.waiting || !call.requestId.isEmpty())) pending.push_back(id);
        }
        const std::string detail = transportError.isEmpty() ? std::string() : " " + transportError.toStdString();
        for (const std::uint64_t id : pending) failCall(id, message + detail);
    }

    void connectTimedOut(std::uint64_t id) {
        const Call* call = findCall(id);
        if (!call || !call->waiting) return;
        failCall(id, "The generation service did not connect in " + std::to_string(kConnectWaitMs / 1000) + " s." +
                         (transportError.isEmpty() ? std::string() : " " + transportError.toStdString()));
    }

    void replyTimedOut(std::uint64_t id, const QString& requestId) {
        const Call* call = findCall(id);
        if (!call || call->requestId != requestId) return;
        failCall(id, "The generation service did not answer " + call->command.toStdString() + " in " +
                         std::to_string(kMaxWaitMs / 1000) + " s.");
    }

    void replied(const QJsonObject& message) {
        const QString requestId = message.value(QStringLiteral("request_id")).toString();
        if (requestId.isEmpty()) return;
        for (auto& [id, call] : calls) {
            if (call.finished || call.requestId != requestId) continue;
            call.requestId.clear();
            const std::uint64_t key = id;  // the entry may go during the step
            if (message.value(QStringLiteral("error")).isObject()) {
                const QString error = message.value(QStringLiteral("error")).toObject().value(QStringLiteral("message")).toString();
                failCall(key, error.isEmpty() ? "The generation service refused " + call.command.toStdString() + "." : error.toStdString());
                return;
            }
            answered(key, message.value(QStringLiteral("result")).toObject());
            return;
        }
    }

    // One reply of the call's command.
    void answered(std::uint64_t id, const QJsonObject& result) {
        Call* call = findCall(id);
        if (!call) return;
        if (call->tool->kind == Kind::Text) {
            const QJsonValue limit = call->data.value(QStringLiteral("max_tokens"));
            finishCall(id, TimelineMcpGenerate::textAnswer(textBase(*call), result,
                                                           limit.isDouble() ? std::optional<qint64>(limit.toInteger()) : std::nullopt));
            return;
        }
        if (call->tool->kind == Kind::Transcribe) {
            const QString transcript = result.value(QStringLiteral("text")).toString();
            Json words = Json::array();
            for (const QJsonValue& value : result.value(QStringLiteral("words")).toArray()) {
                const QJsonObject word = value.toObject();
                words.push_back(Json{{"word", word.value(QStringLiteral("word")).toString().toStdString()},
                                     {"start_ms", word.value(QStringLiteral("startMs")).toDouble()},
                                     {"end_ms", word.value(QStringLiteral("endMs")).toDouble()}});
            }
            Json body = textBase(*call);
            body["text"] = transcript.toStdString();
            body["full_length"] = transcript.size();
            body["words"] = std::move(words);
            body["asset_id"] = call->assetId.toStdString();
            if (!call->clipId.isEmpty()) body["clip_id"] = call->clipId.toStdString();
            answerCall(id, body);
            return;
        }
        // cancel_generation: the cancel reply, then the lookup that reads the status.
        if (call->command == QLatin1String("cancel_generation")) {
            for (const QJsonValue& value : result.value(QStringLiteral("generations")).toArray()) {
                const QJsonObject row = value.toObject();
                if (row.value(QStringLiteral("request_id")).toString() != call->cancelRequest) continue;
                call->cancelOutcome = row.value(QStringLiteral("status")).toString();
                if (call->generationId.empty()) call->generationId = row.value(QStringLiteral("generation_id")).toString().toStdString();
            }
            if (call->cancelOutcome.isEmpty() && result.value(QStringLiteral("aborted")).toArray().contains(call->cancelRequest)) {
                call->cancelOutcome = QStringLiteral("aborted");
            }
            if (call->cancelOutcome.isEmpty()) {
                Json body = cancelBase(*call);
                body["cancelled"] = false;
                body["status"] = "not_found";
                body["next"] = "No generation of this timeline's generation service has this request id.";
                answerCall(id, body);
                return;
            }
            call->command = QStringLiteral("lookup_generations");
            call->data = QJsonObject{{QStringLiteral("request_ids"), QJsonArray{call->cancelRequest}}};
            send(id);
            return;
        }
        QString status;
        for (const QJsonValue& value : result.value(QStringLiteral("generations")).toArray()) {
            const QJsonObject row = value.toObject();
            if (row.value(QStringLiteral("request_id")).toString() != call->cancelRequest) continue;
            status = row.value(QStringLiteral("status")).toString();
            if (call->generationId.empty()) call->generationId = row.value(QStringLiteral("generation_id")).toString().toStdString();
        }
        const bool cancelled = call->cancelOutcome != QLatin1String("not_running");
        if (cancelled && (status.isEmpty() || status == QLatin1String("running") || status == QLatin1String("pending"))) {
            status = QStringLiteral("cancelling");
        }
        Json body = cancelBase(*call);
        body["cancelled"] = cancelled;
        body["status"] = status.isEmpty() ? std::string("unknown") : status.toStdString();
        body["cancel_outcome"] = call->cancelOutcome.toStdString();
        answerCall(id, body);
    }

    static Json textBase(const Call& call) {
        return Json{{"type", std::string(call.tool->media)}, {"provider", call.provider}, {"model", call.model}, {"target", call.target}};
    }

    static Json cancelBase(const Call& call) {
        return Json{{"request_id", call.cancelRequest.toStdString()},
                    {"generation_id", call.generationId.empty() ? Json() : Json(call.generationId)},
                    {"target", call.target}};
    }

    // transcribe_audio of a clip: the asset the clip shows.
    void transcribeClip(std::uint64_t id) {
        if (findCall(id)) run(id, QStringLiteral("ui_timeline_get_state"), {}, &State::clipRead);
    }

    void clipRead(std::uint64_t id, const QVariantMap& reply) {
        Call* call = findCall(id);
        if (!call) return;
        if (!reply.value(QStringLiteral("ok")).toBool()) {
            const QString error = reply.value(QStringLiteral("error")).toString();
            failCall(id, error.isEmpty() ? "NodeTool Timeline could not read the timeline." : error.toStdString());
            return;
        }
        const QVariantList clips = reply.value(QStringLiteral("clips")).toList();
        QStringList ids;
        for (const QVariant& value : clips) ids.append(value.toMap().value(QStringLiteral("id")).toString());
        const auto resolved = nt::aiassist::resolveId(call->clipId, ids);
        if (!resolved) {
            failCall(id, "Clip " + call->clipId.toStdString() + " is missing or ambiguous on the open timeline.");
            return;
        }
        for (const QVariant& value : clips) {
            const QVariantMap clip = value.toMap();
            if (clip.value(QStringLiteral("id")).toString() != *resolved) continue;
            const QString media = clip.value(QStringLiteral("mediaType")).toString();
            if (media != QLatin1String("audio") && media != QLatin1String("video")) {
                failCall(id, "Clip " + resolved->toStdString() + " is not an audio or video clip.");
                return;
            }
            const QString asset = clip.value(QStringLiteral("currentAssetId")).toString();
            if (asset.isEmpty()) {
                failCall(id, "Clip " + resolved->toStdString() + " shows no asset yet.");
                return;
            }
            call->clipId = *resolved;
            call->assetId = asset;
            call->data.insert(QStringLiteral("asset_id"), asset);
            send(id);
            return;
        }
    }

    // cancel_generation by generation id: its request id from the generation record.
    void cancelByGeneration(std::uint64_t id) {
        Call* call = findCall(id);
        if (!call) return;
#if defined(NODETOOL_APP_HOST_DAEMON)
        if (const std::string problem = readPrediction(id, "id", call->generationId, &State::generationAnswered, call->recordRead); !problem.empty()) {
            failCall(id, problem + " Pass request_id instead.");
        }
#else
        failCall(id, std::string(kRecordNeedsDaemon) + " Pass request_id instead.");
#endif
    }

#if defined(NODETOOL_APP_HOST_DAEMON)
    void generationAnswered(std::uint64_t id, const nodetool::Result<nodetool::daemon::Reply>& reply) {
        Call* call = findCall(id);
        if (!call) return;
        if (!reply) {
            failCall(id, "The generation record could not be read: " + reply.error().message);
            return;
        }
        const Json row = firstRow(reply);
        const std::string requestId = row.is_object() ? text(row, "request_id") : std::string();
        if (requestId.empty()) {
            failCall(id, row.is_object() ? "Generation " + call->generationId + " has no request id. It is not a generation of this timeline."
                                         : "No generation record has the id " + call->generationId + ".");
            return;
        }
        call->cancelRequest = QString::fromStdString(requestId);
        cancelRequest(id);
    }
#endif

    // cancel_generation by request id: the controller's own job, else the generation service.
    void cancelRequest(std::uint64_t id) {
        Call* call = findCall(id);
        if (!call) return;
        run(id, QStringLiteral("ui_timeline_cancel_generation"), QVariantMap{{QStringLiteral("request_id"), call->cancelRequest}},
            &State::controllerCancelled);
    }

    void controllerCancelled(std::uint64_t id, const QVariantMap& reply) {
        Call* call = findCall(id);
        if (!call) return;
        if (reply.value(QStringLiteral("ok")).toBool() && reply.value(QStringLiteral("cancelled")).toBool()) {
            call->waited.start();
            settle(id, reply);
            return;
        }
        // Not the controller's running job, no controller, or a controller that could not send the
        // cancel: the generation service cancels the request in its record.
        call->command = QStringLiteral("cancel_generation");
        call->data = QJsonObject{{QStringLiteral("request_ids"), QJsonArray{call->cancelRequest}}};
        send(id);
    }

    void settleRead(std::uint64_t id) { run(id, QStringLiteral("ui_timeline_get_state"), {}, &State::settle); }

    // Waits for the cancelled controller job to leave its busy states.
    void settle(std::uint64_t id, const QVariantMap& reply) {
        Call* call = findCall(id);
        if (!call) return;
        const QVariantMap generation = reply.value(QStringLiteral("generation")).toMap();
        const bool busy = generation.value(QStringLiteral("busy")).toBool();
        if (busy && call->waited.elapsed() < kCancelWaitMs) {
            later(id, kPollMs, &State::settleRead);
            return;
        }
        const QString state = generation.value(QStringLiteral("state")).toString();
        Json body = cancelBase(*call);
        body["cancelled"] = true;
        body["status"] = busy ? std::string("cancelling") : (state.isEmpty() ? std::string("cancelled") : state.toStdString());
        if (const QString error = generation.value(QStringLiteral("error")).toString(); !error.isEmpty() && !busy) body["error"] = error.toStdString();
        body["next"] = busy ? "The provider has not confirmed the cancellation yet. Read generation.state with timeline.get_state."
                            : "The generation stopped. Its draft clip stays on the timeline: delete it with timeline.delete_clip if it is not needed.";
        answerCall(id, body);
    }

    // Answers the call once. The entry stays until a queued removal, so no Task is destroyed inside its own answer.
    void finishCall(std::uint64_t id, Json result) {
        Call* call = findCall(id);
        if (!call) return;
        call->finished = true;
        core::ToolProvider::CallDone done = std::move(call->done);
        QMetaObject::invokeMethod(
            &owner,
            [self = QPointer<TimelineMcpGenerate>(&owner), id] {
                if (self) self->m_state->calls.erase(id);
            },
            Qt::QueuedConnection);
        if (done) done(std::move(result));
    }

    void answerCall(std::uint64_t id, const Json& body) { finishCall(id, core::jsonResult(body)); }

    void failCall(std::uint64_t id, const std::string& message) { finishCall(id, core::errorResult(message)); }

    // Starts one text or cancel call.
    void startCall(const Tool& tool, Json arguments, const Json& target, core::ToolProvider::CallDone done) {
        Call call;
        call.tool = &tool;
        call.target = target;
        if (tool.kind == Kind::Cancel) {
            call.cancelRequest = qtext(arguments, "request_id").trimmed();
            call.generationId = QString::fromStdString(text(arguments, "generation_id")).trimmed().toStdString();
            if (call.cancelRequest.isEmpty() && call.generationId.empty()) {
                done(core::errorResult("Pass generation_id or request_id: the ids a generate tool returned."));
                return;
            }
        } else {
            auto [model, modelProvider] = modelOf(arguments);
            std::string provider = text(arguments, "provider");
            if (provider.empty()) provider = std::move(modelProvider);
            if (provider.empty() || model.empty()) {
                done(core::errorResult(kPickModel));
                return;
            }
            call.provider = std::move(provider);
            call.model = std::move(model);
            call.data = QJsonObject{{QStringLiteral("provider"), QString::fromStdString(call.provider)},
                                    {QStringLiteral("model"), QString::fromStdString(call.model)}};
            if (tool.kind == Kind::Text) {
                const std::string prompt = text(arguments, "prompt");
                if (blank(prompt)) {
                    done(core::errorResult("Pass a nonempty prompt."));
                    return;
                }
                call.command = QStringLiteral("generate_text");
                call.data.insert(QStringLiteral("prompt"), QString::fromStdString(prompt));
                if (const std::string system = text(arguments, "system"); !blank(system)) {
                    call.data.insert(QStringLiteral("system"), QString::fromStdString(system));
                }
                if (const auto it = arguments.find("max_tokens"); it != arguments.end() && !it->is_null()) {
                    if (!it->is_number_integer() || it->get<std::int64_t>() <= 0) {
                        done(core::errorResult("max_tokens must be a positive integer."));
                        return;
                    }
                    call.data.insert(QStringLiteral("max_tokens"), static_cast<qint64>(it->get<std::int64_t>()));
                }
            } else {
                const std::string file = text(arguments, "input_file");
                call.clipId = qtext(arguments, "clip_id");
                if (file.empty() == call.clipId.isEmpty()) {
                    done(core::errorResult("Pass input_file, an audio asset id or asset:// URI, or clip_id, an audio or video clip. Pass one of them."));
                    return;
                }
                if (!file.empty()) {
                    const std::string asset = assetIdOf(file);
                    if (asset.empty()) {
                        done(core::errorResult("input_file must be an audio asset id or an asset:// URI. The timeline reads no workspace files."));
                        return;
                    }
                    call.assetId = QString::fromStdString(asset);
                    call.data.insert(QStringLiteral("asset_id"), call.assetId);
                }
                call.command = QStringLiteral("transcribe_audio");
                if (const std::string language = text(arguments, "language"); !blank(language)) {
                    call.data.insert(QStringLiteral("language"), QString::fromStdString(language));
                }
            }
        }
        call.done = std::move(done);
        const std::uint64_t id = nextId++;
        const bool byGeneration = call.cancelRequest.isEmpty();
        const bool fromClip = call.assetId.isEmpty();
        calls.emplace(id, std::move(call));
        if (tool.kind == Kind::Cancel) {
            if (byGeneration) cancelByGeneration(id);
            else cancelRequest(id);
        } else if (tool.kind == Kind::Transcribe && fromClip) {
            transcribeClip(id);
        } else {
            send(id);
        }
    }
};

TimelineMcpGenerate::TimelineMcpGenerate(Services services, QObject* parent)
    : QObject(parent), m_services(std::move(services)), m_state(std::make_unique<State>(*this)) {}

TimelineMcpGenerate::~TimelineMcpGenerate() = default;

nodetool::mcp::Json TimelineMcpGenerate::directTools() {
    constexpr const char* kVideoTrack =
        "The track of the new clip: its id or first 12 characters. Default: the first unlocked video track, or a new one.";
    constexpr const char* kAudioTrack =
        "The track of the new clip: its id or first 12 characters. Default: the first unlocked audio track, or a new one.";
    Json image = placement(Json{{"prompt", prop("string", "What the image shows.")},
                                {"width", prop("integer", "Width in pixels.")},
                                {"height", prop("integer", "Height in pixels.")},
                                {"aspect_ratio", prop("string", "Aspect ratio, such as 16:9.")},
                                {"resolution", prop("string", "Resolution tier of the model, such as 1K.")},
                                {"duration_ms", prop("number", "The length of the new clip in milliseconds. Default 5000.")}},
                           kVideoTrack);
    Json video = placement(Json{{"prompt", prop("string", "What the video shows.")},
                                {"aspect_ratio", prop("string", "Aspect ratio, such as 16:9.")},
                                {"resolution", prop("string", "Resolution, such as 720p.")},
                                {"duration_seconds", prop("number", "The length to generate, in seconds. Default 5.")}},
                           kVideoTrack);
    Json speech = placement(Json{{"text", prop("string", "The words to speak.")},
                                 {"voice", prop("string", "A voice id of the provider. The timeline needs one.")}},
                            kAudioTrack);
    Json edit{{"clip_id", prop("string", "The video clip to change: its id or first 12 characters.")},
              {"prompt", prop("string", "What to change, such as \"make it night\".")}};
    Json music = placement(Json{{"prompt", prop("string", "What the music sounds like: style, mood, instruments.")},
                                {"duration_seconds", prop("number", "The length to generate, in seconds. Default 30.")}},
                           kAudioTrack);
    Json animate = placement(
        sourceProperties(Json{{"prompt", prop("string", "What moves in the shot and how the camera moves.")},
                              {"aspect_ratio", prop("string", "Aspect ratio, such as 16:9.")},
                              {"resolution", prop("string", "Resolution, such as 720p.")},
                              {"duration_seconds", prop("number", "The length to generate, in seconds. Default 5.")}},
                         "The image clip to animate: its id or first 12 characters. Pass clip_id or input_file."),
        kVideoTrack);
    Json references = placement(
        Json{{"prompt", prop("string", "What happens in the shot and how the camera moves. The references say who and what is in it.")},
             {"reference_files", idList("Image assets that condition the clip: full asset ids or asset:// URIs.")},
             {"entity_ids", idList("Entities of the library whose reference images condition the clip.")},
             {"aspect_ratio", prop("string", "Aspect ratio, such as 16:9.")},
             {"resolution", prop("string", "Resolution, such as 720p.")},
             {"duration_seconds", prop("number", "The length to generate, in seconds. Default 5.")}},
        kVideoTrack);
    Json editImage = placement(
        sourceProperties(Json{{"prompt", prop("string", "What to change, such as \"make it snow\".")},
                              {"target_width", prop("integer", "Width of the result in pixels.")},
                              {"target_height", prop("integer", "Height of the result in pixels.")},
                              {"aspect_ratio", prop("string", "Aspect ratio of the result, such as 1:1.")},
                              {"resolution", prop("string", "Resolution tier of the model, such as 1K.")},
                              {"duration_ms", prop("number", "The length of the new clip in milliseconds. Default 5000.")}},
                         "The image clip to change: its id or first 12 characters. Pass clip_id or input_file."),
        kVideoTrack);
    Json generateText{{"prompt", prop("string", "The user prompt.")},
                      {"system", prop("string", "An optional system instruction.")},
                      {"max_tokens", prop("integer", "The most output tokens. Default: the model's.")}};
    Json transcribe{{"input_file", prop("string", "The audio as an asset: its full asset id or asset:// URI. Pass input_file or clip_id.")},
                    {"clip_id", prop("string", "An audio or video clip on the timeline: its id or first 12 characters. Its asset is read.")},
                    {"language", prop("string", "An optional ISO 639-1 language hint, such as en.")}};
    Json cancel{{"generation_id", prop("string", "The generation_id a generate tool returned.")},
                {"request_id", prop("string", "The request_id a generate tool returned. Pass generation_id or request_id.")}};
    constexpr const char* kReview =
        " This spends provider credits. The result is a take that waits on the clip for review. Look at it, then apply it with "
        "timeline.apply_take({clip_id, take_id}) in execute_code.";
    const auto pick = [](const char* capability) { return std::string(" Pick provider and model with find_model (capability ") + capability + ")."; };
    return Json::array({
        toolObject(toolNamed("generate_image"), "Generate image",
                   std::string("Generate an image with a provider model and put it on the open timeline as a new clip, at track_id "
                               "and start_ms. One undo removes the clip.") +
                       pick("text_to_image") + kReview,
                   std::move(image), Json::array({"provider", "model", "prompt"})),
        toolObject(toolNamed("generate_video"), "Generate video",
                   std::string("Generate a video with a provider model and put it on the open timeline as a new clip, at track_id "
                               "and start_ms. One undo removes the clip.") +
                       pick("text_to_video") + kReview,
                   std::move(video), Json::array({"provider", "model", "prompt"})),
        toolObject(toolNamed("generate_speech"), "Generate speech",
                   std::string("Speak text with a provider voice and put the audio on the open timeline as a new clip, at track_id "
                               "and start_ms. One undo removes the clip.") +
                       pick("text_to_speech") + kReview,
                   std::move(speech), Json::array({"provider", "model", "text", "voice"})),
        toolObject(toolNamed("edit_video"), "Edit video clip",
                   std::string("Change a video clip on the open timeline with a video-to-video model, as the clip's generative edit "
                               "does. The clip must show its whole source at normal speed.") +
                       pick("video_to_video") + kReview,
                   std::move(edit), Json::array({"provider", "model", "clip_id", "prompt"})),
        toolObject(toolNamed("generate_music"), "Generate music",
                   std::string("Generate music from a text prompt with a provider model and put it on the open timeline as a new "
                               "music clip, at track_id and start_ms. One undo removes the clip.") +
                       pick("text_to_music") + kReview,
                   std::move(music), Json::array({"provider", "model", "prompt"})),
        toolObject(toolNamed("animate_image"), "Animate image",
                   std::string("Animate an image into a video with a provider model and put it on the open timeline as a new video "
                               "clip, at track_id and start_ms. The source is clip_id, an image clip on the timeline, or input_file, "
                               "an image asset. An asset goes in as its own source clip on a hidden \"Sources\" track. One undo "
                               "removes the new clips.") +
                       pick("image_to_video") + kReview,
                   std::move(animate), Json::array({"provider", "model", "prompt"})),
        toolObject(toolNamed("generate_video_from_references"), "Generate video from references",
                   std::string("Generate a video conditioned on reference images and entities with a provider model, and put it on "
                               "the open timeline as a new clip, at track_id and start_ms. Use it when the references define who "
                               "and what is in the shot: prompt then describes the action and the camera, not the subjects. One "
                               "undo removes the clip.") +
                       pick("reference_to_video") + kReview,
                   std::move(references), Json::array({"provider", "model", "prompt"})),
        toolObject(toolNamed("edit_image"), "Edit image",
                   std::string("Change an image with a provider model and put the result on the open timeline as a new image clip, "
                               "at track_id and start_ms. The source is clip_id, an image clip on the timeline, or input_file, an "
                               "image asset. An asset goes in as its own source clip on a hidden \"Sources\" track. One undo "
                               "removes the new clips.") +
                       pick("image_to_image") + kReview,
                   std::move(editImage), Json::array({"provider", "model", "prompt"})),
        toolObject(toolNamed("generate_text"), "Generate text",
                   std::string("Run one language-model call and answer its text. It changes no clip and makes no asset. This spends "
                               "provider credits.") +
                       pick("generate_message"),
                   std::move(generateText), Json::array({"provider", "model", "prompt"}), Shape::Text),
        toolObject(toolNamed("transcribe_audio"), "Transcribe audio",
                   std::string("Transcribe audio to text with a provider model: input_file, an audio asset, or clip_id, an audio or "
                               "video clip on the timeline. Answers the text and its words with their times in milliseconds. It "
                               "changes no clip. This spends provider credits.") +
                       pick("automatic_speech_recognition"),
                   std::move(transcribe), Json::array({"provider", "model"}), Shape::Text),
        toolObject(toolNamed("cancel_generation"), "Cancel generation",
                   "Stop a running generation by the generation_id or request_id that a generate tool returned. The timeline's own "
                   "running generation stops through its generation controller, any other through the generation service. Answers "
                   "the resulting status: cancelled, cancelling while the provider has not confirmed it, or the status of a "
                   "generation that had already ended. The draft clip of a stopped generation stays on the timeline.",
                   std::move(cancel), Json::array(), Shape::Plain),
    });
}

Json TimelineMcpGenerate::textAnswer(Json body, const QJsonObject& reply, std::optional<qint64> maxTokens) {
    const QString text = reply.value(QStringLiteral("text")).toString();
    if (text.trimmed().isEmpty()) {
        // The generate_text reply carries no finish reason and no token count, only {text, data}.
        const std::string model = body.value("provider", std::string()) + "/" + body.value("model", std::string());
        const std::string budget = maxTokens ? "the whole max_tokens of " + std::to_string(*maxTokens) : std::string("its whole default output budget");
        const std::string fix = maxTokens ? "Raise max_tokens or leave it out" : "Pass a max_tokens larger than the model's default";
        return core::errorResult("The model " + model + " returned no text. A reasoning model can spend " + budget +
                                 " on reasoning before it writes the answer. " + fix + ", then retry.");
    }
    body["text"] = text.toStdString();
    return core::jsonResult(body);
}

bool TimelineMcpGenerate::handles(const std::string& name) { return toolOf(name) != nullptr; }

void TimelineMcpGenerate::callDirect(const std::string& name, nodetool::mcp::Json arguments, const nodetool::mcp::Json& target,
                                     nodetool::mcp::ToolProvider::CallDone done) {
    const Tool* tool = toolOf(name);
    if (!tool) {
        done(core::errorResult("Unknown tool: " + name + "."));
        return;
    }
    if (!arguments.is_object()) arguments = Json::object();
    if (!placesMedia(*tool)) {
        m_state->startCall(*tool, std::move(arguments), target, std::move(done));
        return;
    }
    auto [model, modelProvider] = modelOf(arguments);
    std::string provider = text(arguments, "provider");
    if (provider.empty()) provider = std::move(modelProvider);
    Job job;
    if (const std::string problem = commandOf(*tool, arguments, provider, model, job.command); !problem.empty()) {
        done(core::errorResult(problem));
        return;
    }
    const auto background = arguments.find("background");
    job.background = background != arguments.end() && background->is_boolean() && background->get<bool>();
    job.tool = tool;
    job.target = target;
    job.provider = std::move(provider);
    job.model = std::move(model);
    job.done = std::move(done);
    const std::uint64_t id = m_state->nextId++;
    m_state->jobs.emplace(id, std::move(job));
    m_state->start(id);
}

}  // namespace nt::mcp
