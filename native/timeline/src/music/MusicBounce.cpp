#include "music/MusicBounce.h"

#include "assets/AssetImport.h"
#include "server/WorkerStopBridge.h"
#include "assets/AssetWav.h"
#include "audio/AudioEngine.h"
#include "model/DocumentEdit.h"
#include "music/MusicTime.h"
#include "server/SessionRpc.h"

#include <QFileInfo>
#include <QJsonArray>
#include <QPointer>
#include <QTemporaryDir>
#include <QThread>

#include <utility>

namespace nt::music {

namespace {

template <typename Node> void dropFields(Node& node, std::initializer_list<const char*> fields) {
    for (const auto* field : fields) {
        node.extras.remove(QLatin1String(field));
    }
}

}  // namespace

Timeline bounceTimeline(const Timeline& source, BounceKind kind, const std::string& targetTrackId) {
    Timeline copy = source;
    // A new snapshot that no model owns, so no cache keyed by revision is reused.
    copy.revision = 0;
    if (kind == BounceKind::Mix) {
        for (auto& track : copy.tracks) {
            if (track.id == targetTrackId) {
                track.muted = true;
                auto node = track.node.get();
                node.muted = true;
                dropFields(node, {"muted"});
                track.node = schema::Box<schema::TimelineTrack>(std::move(node));
            }
        }
        if (copy.root) {
            copy.root = app::updateTrack(copy.root, QString::fromStdString(targetTrackId), [](schema::TimelineTrack t) {
                t.muted = true;
                dropFields(t, {"muted"});
                return t;
            });
        }
        copy.indexClips();
        return copy;
    }
    std::vector<Track> tracks;
    schema::Rows<schema::TimelineTrack> trackRows;
    for (auto track : copy.tracks) {
        if (track.id != targetTrackId) {
            continue;
        }
        track.muted = false;
        track.solo = false;
        track.volumeDb = 0.0;
        track.pan = 0.0;
        auto node = track.node.get();
        node.effects.reset();
        node.automation.reset();
        node.volumeDb.reset();
        node.pan.reset();
        node.muted.reset();
        node.solo.reset();
        dropFields(node, {"effects", "automation", "volumeDb", "pan", "muted", "solo"});
        track.node = schema::Box<schema::TimelineTrack>(std::move(node));
        trackRows = trackRows.push_back(track.node);
        tracks.push_back(std::move(track));
    }
    std::vector<Clip> clips;
    schema::Rows<schema::TimelineClip> clipRows;
    for (auto clip : copy.clips) {
        if (clip.trackId != targetTrackId || clip.mediaType != MediaType::Audio) {
            continue;
        }
        clip.muted = false;
        clip.volumeDb = 0.0;
        clip.fadeInMs = 0.0;
        clip.fadeOutMs = 0.0;
        clip.fadeInShape.clear();
        clip.fadeOutShape.clear();
        // Keyed Volume lives in the parsed scene (Mixer.cpp clipVolumeEnvelope).
        clip.scene.reset();
        auto node = clip.node.get();
        node.audioEffects.reset();
        node.volumeDb.reset();
        node.fadeInMs.reset();
        node.fadeOutMs.reset();
        node.editCold([](auto& cold) {
            cold.fadeInShape.reset();
            cold.fadeOutShape.reset();
            cold.muted.reset();
        });
        dropFields(node, {"audioEffects", "volumeDb", "fadeInMs", "fadeOutMs", "fadeInShape", "fadeOutShape", "muted"});
        clip.node = schema::Box<schema::TimelineClip>(std::move(node));
        clipRows = clipRows.push_back(clip.node);
        clips.push_back(std::move(clip));
    }
    copy.tracks = std::move(tracks);
    copy.clips = std::move(clips);
    copy.masterVolumeDb = 0.0;
    {
        // A timeline that no document produced gets a root too, so its dry
        // bounce also turns the master limiter off.
        const schema::Root base = copy.root ? copy.root : std::make_shared<const schema::Document>();
        copy.root = app::updateRoot(base, [&](schema::Document doc) {
            if (doc.music()) {
                auto music = **doc.music();
                music.autoCrossfadeMs = 0.0;
                doc.editCold([&](auto& cold) { cold.music = schema::Box<schema::TimelineMusic>(std::move(music)); });
            }
            schema::TimelineMasterChannel master = doc.master ? **doc.master : schema::TimelineMasterChannel{};
            master.effects.reset();
            // Absent, as the old `master.remove("volumeDb")`.
            master.volumeDb = 0.0;
            master.setOmitted(schema::TimelineMasterChannel::Field::VolumeDb);
            // A dry bounce is not panned either.
            master.pan.reset();
            dropFields(master, {"effects", "volumeDb", "pan"});
            // Dry context must preserve asset PCM, including peaks above the master ceiling.
            master.limiter = false;
            doc.master = schema::Box<schema::TimelineMasterChannel>(std::move(master));
            doc.tracks = std::move(trackRows);
            doc.clips = std::move(clipRows);
            return doc;
        });
    }
    copy.indexClips();
    return copy;
}

std::vector<float> renderBounce(const Timeline& source, BounceKind kind, const std::string& targetTrackId,
                                std::int64_t startFrame, std::int64_t frames, std::vector<std::string>* problems,
                                std::function<bool()> cancelled) {
    if (frames <= 0 || startFrame < 0) {
        return {};
    }
    const Timeline changed = bounceTimeline(source, kind, targetTrackId);
    auto pcm = audio::renderOffline(changed, static_cast<int>(kSampleRate), frameToMs(startFrame), frameToMs(frames),
                                    problems, std::move(cancelled));
    if (pcm.empty()) {
        return pcm;
    }
    // renderOffline rounds the duration to frames; whole-frame input is exact.
    pcm.resize(static_cast<std::size_t>(frames) * 2, 0.0f);
    return pcm;
}

QString bounceAssetName(BounceKind kind, std::int64_t startFrame) {
    return QStringLiteral("music-%1-context-%2.wav")
        .arg(kind == BounceKind::Mix ? QStringLiteral("mix") : QStringLiteral("dry"))
        .arg(startFrame);
}

MusicBounce::MusicBounce(QObject* parent) : QObject(parent) {}

MusicBounce::~MusicBounce() {
    if (m_worker) {
        m_worker->requestInterruption();
        m_worker->wait();
    }
}

void MusicBounce::cancel() {
    if (m_worker) {
        m_worker->requestInterruption();
    }
}

bool MusicBounce::start(Job job) {
    if (m_worker || job.frames <= 0 || job.startFrame < 0) {
        return false;
    }
    const QPointer<MusicBounce> self(this);
    // The worker owns `job` by value: the timeline copy, the target and the paths.
    m_worker.reset(QThread::create([self, job = std::move(job)]() {
        BounceResult result;
        result.frames = job.frames;
        const auto interrupted = [] { return QThread::currentThread()->isInterruptionRequested(); };
        const auto post = [&self](BounceResult value) {
            // `self` outlives this thread: ~MusicBounce joins it first.
            QMetaObject::invokeMethod(
                self.data(), [self, value = std::move(value)] {
                    if (self) {
                        self->deliver(value);
                    }
                },
                Qt::QueuedConnection);
        };
        std::vector<std::string> problems;
        const auto pcm = renderBounce(job.timeline, job.kind, job.targetTrackId, job.startFrame, job.frames, &problems,
                                      interrupted);
        if (interrupted()) {
            result.cancelled = true;
            result.error = QStringLiteral("The bounce was cancelled.");
            post(std::move(result));
            return;
        }
        if (pcm.empty() || !problems.empty()) {
            QStringList lines;
            for (const auto& line : problems) {
                lines.append(QString::fromStdString(line));
            }
            result.error = lines.isEmpty() ? QStringLiteral("The context window rendered no audio.")
                                           : QStringLiteral("Context audio is missing: ") + lines.join(QStringLiteral("; "));
            post(std::move(result));
            return;
        }
        QTemporaryDir scratch;
        QString path = job.wavPath;
        if (path.isEmpty()) {
            if (!scratch.isValid()) {
                result.error = QStringLiteral("Could not create a folder for the context bounce.");
                post(std::move(result));
                return;
            }
            path = scratch.filePath(bounceAssetName(job.kind, job.startFrame));
        }
        if (!nt::assets::writeStereoFloatWav(path, pcm)) {
            result.error = QStringLiteral("Could not write the context bounce.");
            post(std::move(result));
            return;
        }
        if (!job.wavPath.isEmpty()) {
            result.wavPath = path;
        }
        if (job.assets || job.upload) {
            nt::server::WorkerStopBridge stop;
            auto assets = job.assets;
            if (!assets && job.upload) {
                assets = nt::assets::serverAssets(job.upload->server, job.upload->token, job.upload->expectedInstance);
            }
            if (!assets) {
                result.error = QStringLiteral("Could not upload the context bounce: no asset host available.");
                post(std::move(result));
                return;
            }
            auto metadata = job.metadata;
            metadata.insert("generation_context", "music");
            metadata.insert("bounce", job.kind == BounceKind::Mix ? QStringLiteral("mix") : QStringLiteral("dry"));
            metadata.insert("start_frame", static_cast<qint64>(job.startFrame));
            metadata.insert("frames", static_cast<qint64>(job.frames));
            QJsonObject fields{{"metadata", metadata}};
            if (!job.projectId.isEmpty()) {
                fields.insert("project_id", job.projectId);
            }
            const auto imported = nt::assets::importFile(*assets, path, fields, stop.token());
            if (interrupted()) {
                result.cancelled = true;
                result.error = QStringLiteral("The bounce was cancelled.");
                post(std::move(result));
                return;
            }
            if (!imported.ok()) {
                result.error = QStringLiteral("Could not upload the context bounce: ") + imported.error;
                post(std::move(result));
                return;
            }
            result.assetId = imported.asset.value("id").toString();
        }
        result.ok = true;
        post(std::move(result));
    }));
    m_worker->start();
    return true;
}

void MusicBounce::deliver(const BounceResult& result) {
    // The worker posted this as its last step, so it is about to return.
    m_worker->wait();
    m_worker.reset();
    emit finished(result);
}

} // namespace nt::music
