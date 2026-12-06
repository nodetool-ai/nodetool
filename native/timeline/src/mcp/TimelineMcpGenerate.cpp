#include "mcp/TimelineMcpGenerate.h"

#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"

#include <nodetool/app_host/app_host.h>
#if defined(NODETOOL_APP_HOST_DAEMON)
#include <nodetool/daemon/client.h>
#endif

#include <QElapsedTimer>
#include <QMetaObject>
#include <QPointer>
#include <QTimer>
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
constexpr qint64 kMaxWaitMs = 600'000;      // the longest wait for a take without background
constexpr qint64 kConnectWaitMs = 45'000;   // the longest wait for the sidecar's connection
constexpr qint64 kRecordWaitMs = 30'000;    // the longest wait for the generation record
constexpr int kRecordFailures = 3;          // failed record reads before the call stops reading

constexpr const char* kConnecting = "Generation is connecting";
constexpr const char* kRecordNeedsLocal = "NodeTool Timeline reads generation records only in a local project.";
constexpr const char* kRecordNeedsDaemon =
    "NodeTool Timeline reads generation records only through the NodeTool document daemon (NODETOOL_DAEMON=1).";

enum class Kind : std::uint8_t { Image, Video, Speech, VideoEdit };

// One generation tool. Immutable, any thread.
struct Tool {
    std::string_view name;
    Kind kind;
    std::string_view capability;  // the Node provider capability it mirrors
    std::string_view media;       // the `type` of its results
    const char* clipKind;         // the kind of ui_timeline_generate_clip; null for the edit
};

constexpr std::array<Tool, 4> kTools{{
    {"generate_image", Kind::Image, "text_to_image", "image", "text-to-image"},
    {"generate_video", Kind::Video, "text_to_video", "video", "text-to-video"},
    {"generate_speech", Kind::Speech, "text_to_speech", "audio", "text-to-audio"},
    {"edit_video", Kind::VideoEdit, "video_to_video", "video", nullptr},
}};

const Tool* toolOf(std::string_view name) {
    for (const Tool& tool : kTools) {
        if (tool.name == name) return &tool;
    }
    return nullptr;
}

std::string text(const Json& object, const char* key) {
    const auto it = object.find(key);
    return it != object.end() && it->is_string() ? it->get<std::string>() : std::string();
}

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

// The arguments of the timeline command that starts `tool`. An error text for bad arguments.
std::string commandOf(const Tool& tool, const Json& arguments, const std::string& provider, const std::string& model,
                      QVariantMap& command) {
    if (provider.empty() || model.empty()) {
        return "Pass provider and model, such as provider \"fal_ai\" and model \"fal-ai/flux/schnell\". "
               "list_models and find_model in the Node MCP list them.";
    }
    const char* promptKey = tool.kind == Kind::Speech ? "text" : "prompt";
    const std::string prompt = text(arguments, promptKey);
    if (prompt.find_first_not_of(" \t\r\n") == std::string::npos) return std::string("Pass a nonempty ") + promptKey + ".";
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
    } else {
        copyText(arguments, "aspect_ratio", command, "aspectRatio");
        copyText(arguments, "resolution", command, "resolution");
    }
    if (problem.empty() && tool.kind == Kind::Image) {
        problem = copyNumber(arguments, "width", command, "width", 0, false);
        if (problem.empty()) problem = copyNumber(arguments, "height", command, "height", 0, false);
        if (problem.empty()) problem = copyNumber(arguments, "duration_ms", command, "durationMs", 0, false);
    }
    if (problem.empty() && tool.kind == Kind::Video) {
        problem = copyNumber(arguments, "duration_seconds", command, "durationMs", 0, false, 1000);
    }
    return problem;
}

Json prop(const char* type, const char* description) { return Json{{"type", type}, {"description", description}}; }

Json toolObject(const Tool& tool, const char* title, std::string description, Json properties, Json required) {
    properties["provider"] = prop("string", "The provider id, such as fal_ai.");
    properties["model"] = prop("string", "The model id of the provider. An object {provider, id} from find_model is also accepted.");
    properties["background"] = prop("boolean",
                                    "true: answer at once with the generation_id while the generation runs. Collect the asset with "
                                    "await_generation. Default false: wait for the take, up to 600 s.");
    properties["timeline_id"] = prop("string", "The open timeline's id or its first 12 characters. Default: the open timeline.");
    properties["project"] = prop("string", "The open project's id or name. Default: the open project.");
    return Json{{"name", std::string(tool.name)},
                {"description", std::move(description)},
                {"inputSchema", Json{{"type", "object"}, {"properties", std::move(properties)}, {"required", std::move(required)}}},
                {"annotations", Json{{"title", title},
                                     {"readOnlyHint", false},
                                     {"destructiveHint", false},
                                     {"idempotentHint", false},
                                     {"openWorldHint", true}}}};
}

Json placement(Json properties, const char* trackDescription) {
    properties["track_id"] = prop("string", trackDescription);
    properties["start_ms"] = prop("number", "The start of the new clip on the timeline, in milliseconds. Default: the end of the track's last clip.");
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

// One call, from its first command to its answer. UI thread only. Held by value in State::jobs.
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

#if defined(NODETOOL_APP_HOST_DAEMON)
Json payloadJson(const nodetool::Bytes& payload) {
    const auto bytes = payload.view();
    const auto* begin = reinterpret_cast<const char*>(bytes.data());
    return Json::parse(begin, begin + bytes.size(), nullptr, false);
}
#endif

}  // namespace

// The running calls. UI thread only. Owned by TimelineMcpGenerate through m_state. Each later
// step (a timer, a command reply, a daemon answer) finds its call by id through a QPointer to the
// owner, so a step after the owner's destruction does nothing. Destroying State destroys the
// calls: their record reads are cancelled and their callers get no answer.
struct TimelineMcpGenerate::State {
    using Step = void (State::*)(std::uint64_t);
    using ReplyStep = void (State::*)(std::uint64_t, const QVariantMap&);

    explicit State(TimelineMcpGenerate& owner) : owner(owner) {}

    TimelineMcpGenerate& owner;
    // Shared: Op::then takes its receiver by shared_ptr and keeps it while an answer is queued.
    std::shared_ptr<UiReceiver> receiver = std::make_shared<UiReceiver>();
    // Declared after the receiver, so the calls and their Tasks go first.
    std::map<std::uint64_t, Job> jobs;
    std::uint64_t nextId = 0;

    Job* find(std::uint64_t id) {
        const auto it = jobs.find(id);
        return it == jobs.end() || it->second.finished ? nullptr : &it->second;
    }

    void later(std::uint64_t id, int ms, Step step) {
        QTimer::singleShot(ms, &owner, [self = QPointer<TimelineMcpGenerate>(&owner), id, step] {
            if (self) (self->m_state.get()->*step)(id);
        });
    }

    void run(std::uint64_t id, const QString& tool, QVariantMap args, ReplyStep step) {
        Job* job = find(id);
        if (!job) return;
        if (!owner.m_services.runTimelineTool) {
            fail(id, "NodeTool Timeline cannot run its commands yet.");
            return;
        }
        args.insert(QStringLiteral("timeline_id"), QString::fromStdString(text(job->target, "timeline_id")));
        owner.m_services.runTimelineTool(tool, args, [self = QPointer<TimelineMcpGenerate>(&owner), id, step](const QVariantMap& reply) {
            if (self) (self->m_state.get()->*step)(id, reply);
        });
    }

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

    // Starts one read of the prediction row whose request_id is the call's request id, through the
    // daemon of the active local host. Without one the call records why in recordError.
    void readRecord(std::uint64_t id) {
        Job* job = find(id);
        if (!job) return;
#if defined(NODETOOL_APP_HOST_DAEMON)
        const auto host = nt::server::activeTimelineHost();
        if (!host || !host->isLocal()) {
            job->recordError = kRecordNeedsLocal;
            return;
        }
        const auto client = host->appHost()->daemonClient();
        if (!client) {
            job->recordError = kRecordNeedsDaemon;
            return;
        }
        Json params{{"kind", "prediction"},
                    {"where", Json::array({Json{{"column", "request_id"}, {"op", "="}, {"value", job->requestId.toStdString()}}})},
                    {"order", Json::array({Json{{"column", "created_at"}, {"direction", "desc"}}})},
                    {"columns", Json::array({"id", "status"})},
                    {"limit", 1}};
        nodetool::daemon::CallOptions options;
        options.priority = nodetool::Priority::Background;
        job->recordPending = true;
        job->recordRead = client->call("rows.list", std::move(params), {}, options)
                              .then(receiver, [self = QPointer<TimelineMcpGenerate>(&owner), id](nodetool::Result<nodetool::daemon::Reply> reply) {
                                  if (self) self->m_state->recordAnswered(id, reply);
                              });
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
        const Json body = payloadJson(reply.value().payload);
        const auto rows = body.is_object() ? body.find("rows") : body.end();
        if (rows == body.end() || !rows->is_array() || rows->empty()) return;
        job->generationId = text(rows->front(), "id");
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
};

TimelineMcpGenerate::TimelineMcpGenerate(Services services, QObject* parent)
    : QObject(parent), m_services(std::move(services)), m_state(std::make_unique<State>(*this)) {}

TimelineMcpGenerate::~TimelineMcpGenerate() = default;

nodetool::mcp::Json TimelineMcpGenerate::directTools() {
    constexpr const char* kVideoTrack =
        "The track of the new clip: its id or first 12 characters. Default: the first unlocked video track, or a new one.";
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
                            "The track of the new clip: its id or first 12 characters. Default: the first unlocked audio track, or a new one.");
    Json edit{{"clip_id", prop("string", "The video clip to change: its id or first 12 characters.")},
              {"prompt", prop("string", "What to change, such as \"make it night\".")}};
    constexpr const char* kReview =
        " This spends provider credits. The result is a take that waits on the clip for review. Look at it, then apply it with "
        "timeline.apply_take({clip_id, take_id}) in execute_code.";
    return Json::array({
        toolObject(kTools[0], "Generate image",
                   (std::string("Generate an image with a provider model and put it on the open timeline as a new clip, at track_id "
                                "and start_ms. One undo removes the clip.") +
                    kReview),
                   std::move(image), Json::array({"provider", "model", "prompt"})),
        toolObject(kTools[1], "Generate video",
                   (std::string("Generate a video with a provider model and put it on the open timeline as a new clip, at track_id "
                                "and start_ms. One undo removes the clip.") +
                    kReview),
                   std::move(video), Json::array({"provider", "model", "prompt"})),
        toolObject(kTools[2], "Generate speech",
                   (std::string("Speak text with a provider voice and put the audio on the open timeline as a new clip, at track_id "
                                "and start_ms. One undo removes the clip.") +
                    kReview),
                   std::move(speech), Json::array({"provider", "model", "text", "voice"})),
        toolObject(kTools[3], "Edit video clip",
                   (std::string("Change a video clip on the open timeline with a video-to-video model, as the clip's generative edit "
                                "does. The clip must show its whole source at normal speed.") +
                    kReview),
                   std::move(edit), Json::array({"provider", "model", "clip_id", "prompt"})),
    });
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
