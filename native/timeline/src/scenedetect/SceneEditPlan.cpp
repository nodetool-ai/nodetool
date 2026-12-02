#include "scenedetect/SceneEditPlan.h"

#include "edit/StructureEdits.h"
#include "markers/MarkerOps.h"

#include <QSet>

#include <algorithm>
#include <cmath>

namespace nt::shots {
namespace {
constexpr double kPlaceToleranceMs = 0.5;

bool samePlace(const QJsonObject& clip, const CutRequest& request) {
    return std::abs(edit::clipStartMs(clip) - request.startMs) <= kPlaceToleranceMs &&
           std::abs(edit::clipDurationMs(clip) - request.durationMs) <= kPlaceToleranceMs &&
           std::abs(clip.value(u"inPointMs").toDouble(0.0) - request.inPointMs) <= kPlaceToleranceMs;
}

int indexOfClip(const edit::ClipList& clips, const QString& id) {
    for (size_t i = 0; i < clips.size(); ++i) {
        if (edit::clipId(clips[i]) == id) { return static_cast<int>(i); }
    }
    return -1;
}

// The times strictly inside the clip, earliest first, once each.
std::vector<double> usableTimes(const CutRequest& request) {
    std::vector<double> times;
    for (const double at : request.atMs) {
        if (std::isfinite(at) && at > request.startMs + kPlaceToleranceMs &&
            at < request.startMs + request.durationMs - kPlaceToleranceMs) {
            times.push_back(at);
        }
    }
    std::sort(times.begin(), times.end());
    times.erase(std::unique(times.begin(), times.end()), times.end());
    return times;
}
}  // namespace

edit::EditDoc editDocOf(const QJsonObject& raw) {
    edit::EditDoc doc;
    for (const auto& clip : raw.value("clips").toArray()) { doc.clips.push_back(clip.toObject()); }
    for (const auto& value : raw.value("tracks").toArray()) {
        const auto track = value.toObject();
        doc.tracks.push_back({track.value("id").toString(), track.value("type").toString(), track.value("locked").toBool()});
    }
    for (const auto& value : raw.value("mediaTracks").toArray()) {
        doc.clipsWithMediaTracks.insert(value.toObject().value("clipId").toString());
    }
    return doc;
}

CutPlan planCuts(const edit::EditDoc& doc, const std::vector<CutRequest>& requests) {
    CutPlan plan;
    plan.clips = doc.clips;
    plan.outcomes.assign(requests.size(), CutOutcome::Changed);
    for (size_t r = 0; r < requests.size(); ++r) {
        const auto& request = requests[r];
        const int at = indexOfClip(plan.clips, request.clipId);
        if (at < 0 || !samePlace(plan.clips[static_cast<size_t>(at)], request)) { continue; }
        if (edit::editableUserTargets(doc, {request.clipId}, true, false).empty()) {
            plan.outcomes[r] = CutOutcome::Locked;
            continue;
        }
        const auto times = usableTimes(request);
        if (times.empty()) {
            plan.outcomes[r] = CutOutcome::NoCuts;
            continue;
        }
        const QString track = edit::clipTrackId(plan.clips[static_cast<size_t>(at)]);
        QString current = request.clipId;
        int made = 0;
        for (const double time : times) {
            QSet<QString> known;
            for (const auto& clip : plan.clips) { known.insert(edit::clipId(clip)); }
            auto next = edit::splitClipsLinkAware(plan.clips, time, {current}, doc.clipsWithMediaTracks);
            if (next.size() == plan.clips.size()) { break; }
            QString right;
            for (const auto& clip : next) {
                if (!known.contains(edit::clipId(clip)) && edit::clipTrackId(clip) == track && edit::clipStartMs(clip) == time) {
                    right = edit::clipId(clip);
                    break;
                }
            }
            plan.clips = std::move(next);
            ++made;
            if (right.isEmpty()) { break; }
            current = right;
        }
        plan.outcomes[r] = made > 0 ? CutOutcome::Cut : CutOutcome::CannotSplit;
        if (made > 0) {
            plan.points += made;
            ++plan.clipsCut;
        }
    }
    return plan;
}

QJsonArray addCutMarkers(QJsonArray existing, std::span<const double> timesMs, double fps) {
    const double half = 500.0 / std::max(1.0, fps);
    std::vector<double> times(timesMs.begin(), timesMs.end());
    std::sort(times.begin(), times.end());
    const auto& palette = markers::colors();
    QJsonArray result = existing;
    for (const double time : times) {
        if (!std::isfinite(time) || time < 0) { continue; }
        const bool taken = std::any_of(result.begin(), result.end(), [&](const QJsonValue& marker) {
            return std::abs(marker.toObject().value("timeMs").toDouble(-1e9) - time) < half;
        });
        if (taken) { continue; }
        QJsonObject fields{{"timeMs", time}, {"label", "Scene cut"}};
        if (const auto green = std::find_if(palette.begin(), palette.end(), [](const auto& c) { return c.id == u"green"; });
            green != palette.end()) {
            fields.insert("color", green->css);
        }
        result = markers::add(result, fields);
    }
    return result;
}

}  // namespace nt::shots

namespace nt::shots::typed {
namespace {
using schema::TimelineClip;
using edit::structural::Work;

std::vector<CutRequest> requestsOf(const QJsonObject& payload) {
    std::vector<CutRequest> requests;
    for (const auto& value : payload.value("clips").toArray()) {
        const auto clip = value.toObject();
        CutRequest request{clip.value("id").toString(), clip.value("startMs").toDouble(), clip.value("durationMs").toDouble(), clip.value("inPointMs").toDouble(), {}};
        for (const auto& at : clip.value("atMs").toArray()) { request.atMs.push_back(at.toDouble()); }
        requests.push_back(std::move(request));
    }
    return requests;
}
}  // namespace

app::EditResult cut(const schema::Root& root, const QJsonObject& payload) {
    const auto requests = requestsOf(payload);
    edit::DocIndex index(root);
    const auto mediaOwners = edit::structural::mediaOwnerIds(*root);
    Work work = edit::structural::workOf(root);
    int points = 0;
    for (const auto& request : requests) {
        const auto find = [&](const QString& id) -> std::optional<std::size_t> {
            for (std::size_t i = 0; i < work.size(); ++i) { if (work[i]->idOr() == id) { return i; } }
            return std::nullopt;
        };
        const auto at = find(request.clipId);
        if (!at) { continue; }
        const auto& clip = work[*at].get();
        if (std::abs(clip.startMsOr() - request.startMs) > kPlaceToleranceMs || std::abs(clip.durationMsOr() - request.durationMs) > kPlaceToleranceMs ||
            std::abs(clip.inPointMsOr(0.0) - request.inPointMs) > kPlaceToleranceMs) { continue; }
        if (index.editableTargets({request.clipId}, true, false).empty()) { continue; }
        const auto times = usableTimes(request);
        if (times.empty()) { continue; }
        const QString track = clip.trackIdOr();
        QString current = request.clipId;
        int made = 0;
        for (const double time : times) {
            QSet<QString> known;
            for (const auto& box : work) { known.insert(box->idOr()); }
            auto next = edit::structural::splitClipsLinkAware(work, time, {current}, mediaOwners);
            if (next.size() == work.size()) { break; }
            QString right;
            for (const auto& box : next) {
                if (!known.contains(box->idOr()) && box->trackIdOr() == track && box->startMsOr() == time) { right = box->idOr(); break; }
            }
            work = std::move(next);
            ++made;
            if (right.isEmpty()) { break; }
            current = right;
        }
        points += made;
    }
    if (points == 0) { return {}; }
    return {edit::structural::rootOf(root, work), {}};
}

app::EditResult markers(const schema::Root& root, const QJsonObject& payload) {
    std::vector<double> times;
    for (const auto& at : payload.value("timesMs").toArray()) { times.push_back(at.toDouble()); }
    std::sort(times.begin(), times.end());
    const double half = 500.0 / std::max(1.0, root->fpsOr(30));
    const auto& palette = markers::colors();
    const auto green = std::find_if(palette.begin(), palette.end(), [](const auto& c) { return c.id == u"green"; });
    auto rows = root->markers;
    for (const double time : times) {
        if (!std::isfinite(time) || time < 0) { continue; }
        const bool taken = std::any_of(rows.begin(), rows.end(), [&](const auto& marker) { return std::abs(marker.timeMs - time) < half; });
        if (taken) { continue; }
        schema::TimelineMarker marker;
        marker.id = markers::newId();
        marker.timeMs = std::floor(time + 0.5);
        marker.label = QStringLiteral("Scene cut");
        if (green != palette.end()) { marker.color = green->css; }
        rows = rows.push_back(std::move(marker));
    }
    auto doc = root->withMarkers(std::move(rows));
    if (doc == *root) { return {}; }
    return {std::make_shared<const schema::Document>(std::move(doc)), {}};
}
}  // namespace nt::shots::typed
