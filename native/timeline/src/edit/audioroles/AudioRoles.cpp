#include "AudioRoles.h"

#include "AudioRoleJson.h"
#include "aiassist/StoryEdits.h"
#include "app/Preferences/PreferencesSettings.h"
#include "edit/SpeechJoins.h"

#include <QJsonArray>
#include <QMetaObject>
#include <QSet>
#include <QSettings>
#include <QThread>

#include <algorithm>
#include <cmath>
#include <set>

using namespace nt::audioroles;

namespace {

QString plural(int n, const char* one, const char* many) { return QStringLiteral("%1 %2").arg(n).arg(QLatin1String(n == 1 ? one : many)); }

QString db(double value) { return QString::number(value, 'f', 1); }

// m:ss.s, the time a person finds a filler at.
QString clock(double ms) {
    const double seconds = std::max(0.0, ms) / 1000.0;
    const int minutes = static_cast<int>(seconds / 60);
    return QStringLiteral("%1:%2").arg(minutes).arg(seconds - minutes * 60, 4, 'f', 1, QLatin1Char('0'));
}

nt::edit::JoinFade joinFadeOn(const QStringList& trackIds) {
    nt::edit::JoinFade fade{nt::edit::kSpeechJoinFadeMs, {}};
    for (const auto& id : trackIds) fade.trackIds.insert(id);
    return fade;
}

bool ducked(const QString& role) { return role == u"music" || role == u"ambience"; }

// What an analysis depends on: every clip as the mix reads it, and the tracks, but not what the action writes.
// Matching and normalizing ignore every volume, since they render the clip at a volume of their own. Ducking
// hears the trigger clips with their volume and dips from the track fader, so it keeps both, except for the
// volume of the clips it ducks. The volume lanes are left out: a switched-off lane is checked when the edit is made.
// A result is applied only to a document with the same key.
QJsonObject analysisKey(const nt::Timeline& timeline, bool keepVolumes, const QSet<QString>& ignoreVolumeOf) {
    QJsonArray clips;
    for (const auto& clip : timeline.clips) {
        auto raw = clip.node.get().toJson();
        if (!keepVolumes || ignoreVolumeOf.contains(QString::fromStdString(clip.id))) raw.remove("volumeDb");
        clips.append(QJsonObject{{"clip", raw}, {"media", QString::fromStdString(clip.mediaPath)},
                                 {"audio", QString::fromStdString(clip.audioPath)}});
    }
    QJsonArray tracks;
    for (const auto& track : timeline.tracks) {
        auto raw = track.node.get().toJson();
        raw.remove("automation");
        if (!keepVolumes) raw.remove("volumeDb");
        tracks.append(raw);
    }
    return {{"clips", clips}, {"tracks", tracks}};
}

}  // namespace

AudioRoles* AudioRoles::forTimeline(TimelineModel* timeline) {
    if (!timeline) return nullptr;
    if (auto* existing = timeline->findChild<AudioRoles*>(QString(), Qt::FindDirectChildrenOnly)) return existing;
    return new AudioRoles(timeline);
}

AudioRoles::AudioRoles(TimelineModel* timeline) : QObject(timeline), m_timeline(timeline) {
    const auto settings = nt::app::openTimelinePreferences();
    for (const auto& role : roles()) {
        const double value = settings->value(QStringLiteral("audio/targetLufs/") + role, defaultTargetLufs(role)).toDouble();
        m_targets.insert(role, std::isfinite(value) ? std::clamp(value, -60.0, 0.0) : defaultTargetLufs(role));
    }
    m_duck.reduceDb = std::clamp(settings->value("audio/duck/reduceDb", 15.0).toDouble(), 0.0, 40.0);
    m_duck.sensitivity = std::clamp(settings->value("audio/duck/sensitivity", 6.0).toDouble(), 0.0, 10.0);
    m_duck.fadeS = std::clamp(settings->value("audio/duck/fadeS", 0.8).toDouble(), 0.0, 5.0);
    QStringList against;
    for (const auto& role : settings->value("audio/duck/against", QStringList{"dialogue"}).toStringList()) {
        if (isRole(role) && !ducked(role)) against.append(role);
    }
    m_duck.against = against.isEmpty() ? QStringList{QStringLiteral("dialogue")} : against;
    // A timeline replaced under a running job makes the job's result stale. The generation check in
    // `start` catches it, and the panel offers to run it again.
}

AudioRoles::~AudioRoles() {
    if (m_cancel) m_cancel->store(true);
    if (m_thread) {
        m_thread->wait();
        // native-rules #2: naked delete of a raw QThread*
        delete m_thread;
        m_thread = nullptr;
    }
}

void AudioRoles::saveSettings() const {
    const auto settings = nt::app::openTimelinePreferences();
    for (auto it = m_targets.begin(); it != m_targets.end(); ++it) {
        settings->setValue(QStringLiteral("audio/targetLufs/") + it.key(), it.value());
    }
    settings->setValue("audio/duck/reduceDb", m_duck.reduceDb);
    settings->setValue("audio/duck/sensitivity", m_duck.sensitivity);
    settings->setValue("audio/duck/fadeS", m_duck.fadeS);
    settings->setValue("audio/duck/against", m_duck.against);
}

QVariantMap AudioRoles::targets() const { return m_targets; }

void AudioRoles::setTarget(const QString& role, double lufs) {
    if (!isRole(role) || !std::isfinite(lufs)) return;
    lufs = std::clamp(lufs, -60.0, 0.0);
    if (m_targets.value(role).toDouble() == lufs) return;
    m_targets.insert(role, lufs);
    saveSettings();
    emit settingsChanged();
}
void AudioRoles::setDuckReduceDb(double value) {
    if (!std::isfinite(value)) return;
    value = std::clamp(std::abs(value), 0.0, 40.0);
    if (value == m_duck.reduceDb) return;
    m_duck.reduceDb = value;
    saveSettings();
    emit settingsChanged();
}
void AudioRoles::setDuckSensitivity(double value) {
    if (!std::isfinite(value)) return;
    value = std::clamp(value, 0.0, 10.0);
    if (value == m_duck.sensitivity) return;
    m_duck.sensitivity = value;
    saveSettings();
    emit settingsChanged();
}
void AudioRoles::setDuckFadeS(double value) {
    if (!std::isfinite(value)) return;
    value = std::clamp(value, 0.0, 5.0);
    if (value == m_duck.fadeS) return;
    m_duck.fadeS = value;
    saveSettings();
    emit settingsChanged();
}
void AudioRoles::setDuckAgainst(const QStringList& list) {
    QStringList next;
    for (const auto& role : roles()) {
        if (list.contains(role) && !ducked(role)) next.append(role);
    }
    if (next.isEmpty() || next == m_duck.against) return;
    m_duck.against = next;
    saveSettings();
    emit settingsChanged();
}

void AudioRoles::report(const QString& text, bool error) {
    m_message = text;
    m_messageIsError = error;
    emit messageChanged();
}
void AudioRoles::dismissMessage() {
    if (m_message.isEmpty()) return;
    report({}, false);
}

QString AudioRoles::roleOf(const QString& clipId) const {
    if (!m_timeline) return {};
    const auto* clip = m_timeline->timeline().findClip(clipId.toStdString());
    return clip && soundingType(clip->node.get().mediaTypeOr()) ? effectiveClipRole(clip->node.get()) : QString();
}

QVariantMap AudioRoles::roleSummary(const QStringList& ids) const {
    QString shared, name, mediaType;
    int count = 0, explicitCount = 0, lockedCount = 0;
    bool mixed = false;
    for (const auto& id : ids) {
        if (!m_timeline) break;
        const auto* clip = m_timeline->timeline().findClip(id.toStdString());
        if (!clip || !soundingType(clip->node.get().mediaTypeOr())) continue;
        const auto role = effectiveClipRole(clip->node.get());
        if (isRole(clip->node.get().audioRoleOr())) ++explicitCount;
        const auto* track = m_timeline->timeline().findTrack(clip->trackId);
        if (clip->node.get().lockedOr() || (track && track->locked)) ++lockedCount;
        if (count == 0) {
            shared = role;
            name = clip->node.get().name();
            mediaType = clip->node.get().mediaTypeOr();
        } else if (role != shared) {
            mixed = true;
        }
        ++count;
    }
    // `explicitCount`: how many of them have the role as a field. The others read it from how they were made.
    // `lockedCount`: how many of them are locked, or on a locked track.
    // `name` and `mediaType`: those of the first of them, for a panel that shows one clip.
    return {{"role", mixed ? QStringLiteral("mixed") : shared}, {"count", count}, {"explicitCount", explicitCount},
            {"lockedCount", lockedCount}, {"name", name}, {"mediaType", mediaType}};
}

bool AudioRoles::setRole(const QStringList& ids, const QString& role) {
    if (!m_timeline || busy() || (!role.isEmpty() && !isRole(role))) return false;
    return m_timeline->applyEdit("setClipsAudioRole", {{"selectedIds", QJsonArray::fromStringList(ids)}, {"role", role}}) != 0;
}

// Sounding, unlocked clips among `ids` (all when empty) whose role `wantRole` accepts.
QStringList AudioRoles::soundingIds(const QStringList& ids, const std::function<bool(const QString&)>& wantRole,
                                    int* skippedNoRole, int* skippedLocked) const {
    QStringList out;
    if (!m_timeline) return out;
    const auto& timeline = m_timeline->timeline();
    const bool all = ids.isEmpty();
    const QSet<QString> chosen(ids.begin(), ids.end());
    for (const auto& clip : timeline.clips) {
        const auto id = QString::fromStdString(clip.id);
        if (!all && !chosen.contains(id)) continue;
        if (!soundingType(clip.node.get().mediaTypeOr())) continue;
        const auto* track = timeline.findTrack(clip.trackId);
        if (clip.node.get().lockedOr() || (track && track->locked)) {
            if (!all && skippedLocked) ++*skippedLocked;
            continue;
        }
        if (!wantRole(effectiveClipRole(clip.node.get()))) {
            if (!all && skippedNoRole) ++*skippedNoRole;
            continue;
        }
        out.append(id);
    }
    return out;
}

void AudioRoles::cancel() {
    if (m_cancel) m_cancel->store(true);
}

void AudioRoles::start(const QString& task, std::function<QJsonObject(const nt::Timeline&)> keyOf,
                       std::function<void(const CancelFn&, const ProgressFn&)> work, std::function<bool()> apply) {
    m_cancel = std::make_shared<std::atomic_bool>(false);
    m_generation = m_timeline->documentGeneration();
    m_keyOf = std::move(keyOf);
    m_key = m_keyOf(m_timeline->timeline());
    m_task = task;
    m_progress = 0;
    const auto cancelFlag = m_cancel;
    const QPointer<AudioRoles> self(this);
    auto* thread = QThread::create([self, cancelFlag, work = std::move(work)] {
        const CancelFn cancelled = [cancelFlag] { return cancelFlag->load(std::memory_order_relaxed); };
        const ProgressFn progress = [self, cancelFlag](double fraction) {
            if (!self || cancelFlag->load(std::memory_order_relaxed)) return;
            QMetaObject::invokeMethod(self.data(), [self, fraction] {
                if (self && self->m_thread) {
                    self->m_progress = std::clamp(fraction, 0.0, 1.0);
                    emit self->progressChanged();
                }
            }, Qt::QueuedConnection);
        };
        work(cancelled, progress);
    });
    m_thread = thread;
    m_thread->setObjectName(QStringLiteral("audio-roles-analysis"));
    connect(thread, &QThread::finished, this, [this, thread, cancelFlag, task, apply = std::move(apply)] {
        if (m_thread != thread) return;
        m_thread = nullptr;
        thread->deleteLater();
        m_progress = 0;
        const QString finishedTask = task;
        bool applied = false;
        if (cancelFlag->load()) {
            report(QStringLiteral("Cancelled. Nothing was changed."), false);
        } else if (!m_timeline || m_timeline->documentGeneration() != m_generation ||
                   m_keyOf(m_timeline->timeline()) != m_key) {
            report(QStringLiteral("The timeline changed while measuring, so nothing was changed. Run it again."), true);
        } else {
            applied = apply();
        }
        m_task.clear();
        emit busyChanged();
        emit progressChanged();
        emit finished(finishedTask, applied);
    });
    emit busyChanged();
    emit progressChanged();
    thread->start();
}

void AudioRoles::matchLoudness(const QStringList& ids) {
    if (!m_timeline || busy()) return;
    int noRole = 0, locked = 0;
    const auto chosen = soundingIds(ids, [](const QString& role) { return !role.isEmpty(); }, &noRole, &locked);
    if (chosen.isEmpty()) {
        report(!ids.isEmpty() && noRole > 0 ? QStringLiteral("Choose a role for the clip first: Dialogue, Music, SFX or Ambience.")
               : locked > 0                 ? QStringLiteral("The selected clips are locked.")
                                            : QStringLiteral("No clip has a role yet. Choose Dialogue, Music, SFX or Ambience for a clip."),
               true);
        return;
    }
    report({}, false);
    std::vector<std::string> list;
    for (const auto& id : chosen) list.push_back(id.toStdString());
    const auto snapshot = m_timeline->snapshot();
    const auto settingsTargets = m_targets;
    m_measurements.clear();
    start(QStringLiteral("match"), [](const nt::Timeline& t) { return analysisKey(t, false, {}); },
        // native-rules #12: lambda captures raw this and runs on the worker thread, writes m_measurements
        [this, snapshot, list, settingsTargets](const CancelFn& cancelled, const ProgressFn& progress) {
            const Goal goal{[settingsTargets](const nt::Clip& clip) {
                return settingsTargets.value(effectiveClipRole(clip.node.get()), defaultTargetLufs({})).toDouble();
            }, false};
            m_measurements = measureClips(*snapshot, list, goal, cancelled, progress);
        },
        [this, skipped = noRole + locked] {
            const auto plan = volumesFor(m_measurements);
            const auto volumes = plan.volumes;
            const int silent = plan.silent, clamped = plan.clamped;
            if (volumes.isEmpty()) {
                report(plan.firstProblem.isEmpty() ? QStringLiteral("There was nothing to match.") : plan.firstProblem, true);
                return false;
            }
            const bool applied = m_timeline->applyEdit("setClipsVolumeDb", {{"volumes", volumes}}) != 0;
            QString text = applied ? QStringLiteral("Matched %1 to their role targets.").arg(plural(int(volumes.size()), "clip", "clips"))
                                   : QStringLiteral("The clips already match their role targets.");
            if (silent > 0) text += QStringLiteral(" %1 not measured. %2").arg(plural(silent, "clip was", "clips were"), plan.firstProblem);
            if (skipped > 0) text += QStringLiteral(" %1 skipped for having no role or being locked.").arg(plural(skipped, "clip", "clips"));
            if (clamped > 0) text += QStringLiteral(" %1 limited to the volume range.").arg(plural(clamped, "clip", "clips"));
            if (plan.missed > 0) text += QStringLiteral(" %1 kept off the target by its effects.").arg(plural(plan.missed, "clip was", "clips were"));
            report(text, false);
            return applied;
        });
}

void AudioRoles::normalize(const QStringList& ids, const QString& mode, double target) {
    if (!m_timeline || busy()) return;
    const bool peak = mode == u"peak";
    if ((!peak && mode != u"loudness") || !std::isfinite(target)) return;
    int noRole = 0, locked = 0;
    const auto chosen = soundingIds(ids, [](const QString&) { return true; }, &noRole, &locked);
    if (chosen.isEmpty()) {
        report(QStringLiteral("None of the selected clips has sound to measure."), true);
        return;
    }
    report({}, false);
    std::vector<std::string> list;
    for (const auto& id : chosen) list.push_back(id.toStdString());
    const auto snapshot = m_timeline->snapshot();
    m_measurements.clear();
    start(QStringLiteral("normalize"), [](const nt::Timeline& t) { return analysisKey(t, false, {}); },
        // native-rules #12: lambda captures raw this and runs on the worker thread, writes m_measurements
        [this, snapshot, list, peak, target](const CancelFn& cancelled, const ProgressFn& progress) {
            const Goal goal{[target](const nt::Clip&) { return target; }, peak};
            m_measurements = measureClips(*snapshot, list, goal, cancelled, progress);
        },
        [this, peak, target] {
            const auto plan = volumesFor(m_measurements);
            const auto volumes = plan.volumes;
            const int silent = plan.silent, clamped = plan.clamped;
            if (volumes.isEmpty()) {
                report(plan.firstProblem.isEmpty() ? QStringLiteral("There was nothing to normalize.") : plan.firstProblem, true);
                return false;
            }
            const bool applied = m_timeline->applyEdit("setClipsVolumeDb", {{"volumes", volumes}}) != 0;
            QString text = applied ? QStringLiteral("Normalized %1 to %2 %3.").arg(plural(int(volumes.size()), "clip", "clips"), db(target),
                                                                                     peak ? QStringLiteral("dBFS") : QStringLiteral("LUFS"))
                                   : QStringLiteral("The clips already sit at %1 %2.").arg(db(target), peak ? QStringLiteral("dBFS") : QStringLiteral("LUFS"));
            if (silent > 0) text += QStringLiteral(" %1 not measured. %2").arg(plural(silent, "clip was", "clips were"), plan.firstProblem);
            if (clamped > 0) text += QStringLiteral(" %1 limited to the volume range.").arg(plural(clamped, "clip", "clips"));
            if (plan.missed > 0) text += QStringLiteral(" %1 kept off the target by its effects.").arg(plural(plan.missed, "clip was", "clips were"));
            report(text, false);
            return applied;
        });
}

void AudioRoles::duck(const QStringList& ids) {
    if (!m_timeline || busy()) return;
    int notDucked = 0, locked = 0;
    const auto chosen = soundingIds(ids, [](const QString& role) { return ducked(role); }, &notDucked, &locked);
    if (chosen.isEmpty()) {
        report(locked > 0 && notDucked == 0 ? QStringLiteral("The selected clips are locked.")
                                            : QStringLiteral("Select Music or Ambience clips to duck. Ducking lowers them under Dialogue."),
               true);
        return;
    }
    report({}, false);
    std::vector<std::string> list;
    for (const auto& id : chosen) list.push_back(id.toStdString());
    const auto snapshot = m_timeline->snapshot();
    const auto settings = m_duck;
    m_plans.clear();
    const QSet<QString> targets(chosen.begin(), chosen.end());
    start(QStringLiteral("duck"), [targets](const nt::Timeline& t) { return analysisKey(t, true, targets); },
        // native-rules #12: lambda captures raw this and runs on the worker thread, writes m_plans
        [this, snapshot, list, settings](const CancelFn& cancelled, const ProgressFn& progress) {
            m_plans = planDucking(*snapshot, list, settings, cancelled, progress);
        },
        [this, skipped = notDucked + locked] {
            int dipped = 0, problems = 0;
            QString firstProblem;
            std::size_t passages = 0;
            for (const auto& plan : m_plans) {
                if (!plan.problem.isEmpty()) { ++problems; if (firstProblem.isEmpty()) firstProblem = plan.problem; continue; }
                if (!plan.points.empty()) dipped += plan.clips;
                passages += plan.regionsMs.size();
            }
            const auto payload = duckingPayload(m_plans);
            if (payload.value("entries").toArray().isEmpty()) {
                report(firstProblem.isEmpty() ? QStringLiteral("There was nothing to duck.") : firstProblem, true);
                return false;
            }
            const bool applied = m_timeline->applyEdit("applyDucking", payload) != 0;
            QString text;
            if (dipped > 0) {
                text = QStringLiteral("Ducked %1 under %2.").arg(plural(dipped, "clip", "clips"),
                    plural(int(passages), "passage", "passages"));
            } else {
                text = applied ? QStringLiteral("No trigger sound overlaps these clips, so their ducking was cleared.")
                               : QStringLiteral("No trigger sound overlaps these clips, so they need no ducking.");
            }
            if (dipped > 0 && !applied) text = QStringLiteral("The ducking is already up to date.");
            if (problems > 0) text += QStringLiteral(" %1").arg(firstProblem);
            if (skipped > 0) text += QStringLiteral(" %1 skipped for not being Music or Ambience, or being locked.").arg(plural(skipped, "clip", "clips"));
            report(text, false);
            return applied;
        });
}

bool AudioRoles::measureWordCut(const WordCutRequest& request, std::function<bool(const WordCutPlan&)> apply) {
    if (!m_timeline || busy() || !apply) return false;
    report({}, false);
    const auto snapshot = m_timeline->snapshot();
    // Shared because two lambdas hold it and either can be destroyed last: the worker fills it before its
    // thread ends, and the finish handler reads it after QThread::finished, which is the handoff.
    auto plan = std::make_shared<WordCutPlan>();
    start(QStringLiteral("words"), [](const nt::Timeline& t) { return analysisKey(t, true, {}); },
        [snapshot, plan, request](const CancelFn& cancelled, const ProgressFn&) {
            *plan = planWordCut(*snapshot, request, cancelled);
        },
        [plan, apply = std::move(apply)] { return apply(*plan); });
    return true;
}

void AudioRoles::deleteWords(double startMs, double endMs) {
    if (!m_timeline || busy()) return;
    const auto cut = nt::aiassist::typed::wordCut(*m_timeline->root(), startMs, endMs);
    if (!cut) {
        report(QStringLiteral("No caption words lie in that range."), true);
        return;
    }
    const WordCutRequest request{cut->clipIds, cut->clipSpan.startMs, cut->clipSpan.endMs, cut->removed, cut->before, cut->after};
    const QString text = cut->text;
    const QPointer<AudioRoles> self(this);
    measureWordCut(request, [self, text, startMs](const WordCutPlan& plan) {
        if (!self || !self->m_timeline) return false;
        const QString words = QStringLiteral("\"%1\" at %2").arg(text, clock(startMs));
        if (plan.held) {
            self->report(QStringLiteral("Nothing was cut: %1 runs straight into speech, with no quiet to cut at.").arg(words), true);
            return false;
        }
        QJsonObject payload{{"startMs", plan.startMs}, {"endMs", plan.endMs}};
        nt::edit::insertJoinFade(payload, joinFadeOn(plan.fadeTrackIds));
        const bool applied = self->m_timeline->applyEdit("assist.deleteTranscriptRange", payload) != 0;
        if (!applied) {
            self->report(QStringLiteral("Nothing was cut. Unlock the clips under %1.").arg(words), true);
        } else if (!plan.measured) {
            self->report(QStringLiteral("Cut %1 at the word times, because no sound was found for the clip.").arg(words), false);
        } else {
            self->report(plan.snapped ? QStringLiteral("Cut %1, moved off the word times onto quiet so no word is clipped.").arg(words)
                                      : QStringLiteral("Cut %1.").arg(words), false);
        }
        return applied;
    });
}

void AudioRoles::removeFillers() {
    if (!m_timeline || busy()) return;
    if (!nt::aiassist::typed::removeFillers(m_timeline->root(), {}).root) {
        report(QStringLiteral("No filler words in the captions."), true);
        return;
    }
    report({}, false);
    const auto snapshot = m_timeline->snapshot();
    // Shared because two lambdas hold it and either can be destroyed last: the worker fills it before its
    // thread ends, and the finish handler reads it after QThread::finished, which is the handoff.
    auto plan = std::make_shared<FillerCutPlan>();
    start(QStringLiteral("fillers"), [](const nt::Timeline& t) { return analysisKey(t, true, {}); },
        [snapshot, plan](const CancelFn& cancelled, const ProgressFn& progress) {
            *plan = planFillerCuts(*snapshot, cancelled, progress);
        },
        [this, plan] {
            const int held = static_cast<int>(plan->held.size());
            const int cut = static_cast<int>(plan->ranges.size());
            QJsonObject payload{{"ranges", plan->ranges}};
            nt::edit::insertJoinFade(payload, joinFadeOn(plan->fadeTrackIds));
            const bool applied = cut > 0 && m_timeline->applyEdit("assist.removeFillers", payload) != 0;
            QString text;
            if (applied) {
                text = QStringLiteral("Cut %1.").arg(plural(cut, "filler", "fillers"));
                const int onQuiet = plan->snapped;
                if (onQuiet > 0) {
                    text += QStringLiteral(" %1 moved off the word times onto quiet, so no word is clipped.").arg(plural(onQuiet, "cut was", "cuts were"));
                }
            } else if (held > 0) {
                text = QStringLiteral("Nothing was cut.");
            } else {
                text = QStringLiteral("The captions have no filler words to cut.");
            }
            if (held > 0) {
                QStringList at;
                for (const auto& filler : plan->held) {
                    if (at.size() == 3) { at.append(QStringLiteral("…")); break; }
                    at.append(filler.text.isEmpty() ? clock(filler.atMs) : QStringLiteral("\"%1\" at %2").arg(filler.text, clock(filler.atMs)));
                }
                text += QStringLiteral(" %1 left in place because %2 straight into speech: %3.")
                            .arg(plural(held, "filler was", "fillers were"), held == 1 ? QStringLiteral("it runs") : QStringLiteral("they run"),
                                 at.join(QStringLiteral(", ")));
            }
            if (plan->unmeasured > 0) {
                text += QStringLiteral(" %1 at the word times, because no sound was found for the clip.").arg(plural(plan->unmeasured, "filler was cut", "fillers were cut"));
            }
            report(text, false);
            return applied;
        });
}

