#include "LiveSessionState.h"

#include "interfaces/Assign.h"

namespace nodetool::node_editor {

LiveSessionState::LiveSessionState(QObject *parent) : QObject(parent) {}

LiveSessionState::~LiveSessionState() = default;

void LiveSessionState::setSessionState(bool active, bool playing, const QString &statusText,
                                       const QString &errorText) {
    bool changed = assign(active_, active);
    if (assign(playing_, playing)) { changed = true; }
    if (assign(statusText_, statusText)) { changed = true; }
    if (assign(errorText_, errorText)) { changed = true; }
    if (changed) {
        emit stateChanged();
    }
}

void LiveSessionState::setCompileReport(const QStringList &liveNodeLabels, const QStringList &stoppedNodeLabels,
                                        const QString &liveSummary, const QString &stoppedSummary) {
    bool changed = assign(liveNodeLabels_, liveNodeLabels);
    if (assign(stoppedNodeLabels_, stoppedNodeLabels)) { changed = true; }
    if (assign(liveNodesSummary_, liveSummary)) { changed = true; }
    if (assign(stoppedNodesSummary_, stoppedSummary)) { changed = true; }
    if (changed) {
        emit reportChanged();
    }
}

void LiveSessionState::setCandidateError(const QString &errorText) {
    if (assign(errorText_, errorText)) {
        emit stateChanged();
    }
}

void LiveSessionState::setStats(const QString &resolutionText, const QString &streamTimeText,
                                quint64 framesRendered, quint64 planRevision, quint64 planSwaps,
                                quint64 underruns, quint64 linkedStates, int batchInFlight,
                                bool surfaceAttached, bool deviceLost, double streamSeconds,
                                bool audioDeviceRunning) {
    bool changed = assign(resolutionText_, resolutionText);
    if (assign(streamTimeText_, streamTimeText)) { changed = true; }
    if (assign(streamSeconds_, streamSeconds)) { changed = true; }
    if (assign(framesRendered_, framesRendered)) { changed = true; }
    if (assign(planRevision_, planRevision)) { changed = true; }
    if (assign(planSwaps_, planSwaps)) { changed = true; }
    if (assign(underruns_, underruns)) { changed = true; }
    if (assign(linkedStates_, linkedStates)) { changed = true; }
    if (assign(batchInFlight_, batchInFlight)) { changed = true; }
    if (assign(surfaceAttached_, surfaceAttached)) { changed = true; }
    if (assign(deviceLost_, deviceLost)) { changed = true; }
    if (assign(audioDeviceRunning_, audioDeviceRunning)) { changed = true; }
    if (changed) {
        emit statsChanged();
    }
}

void LiveSessionState::resetState() {
    setSessionState(false, false, QStringLiteral("Stopped"), {});
    setCompileReport({}, {}, QStringLiteral("No live nodes"), {});
    setStats({}, QStringLiteral("0:00.0"), 0, 0, 0, 0, 0, 0, false, false, 0.0, false);
}

}  // namespace nodetool::node_editor
