#include "TempoJson.h"
#include "TempoProviders.h"
#include "app/PanelRegistry.h"
#include "model/DocumentFields.h"
#include "wiring/RulerProviders.h"
#include "wiring/SnapProviders.h"

#include <QDebug>
#include <algorithm>
#include <exception>

namespace {
const bool toolbarRegistered = nt::app::registerPanel({
    QStringLiteral("toolbar"), QStringLiteral("tempo"),
    QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/Timeline/src/ui/Tempo/TempoToolbar.qml")),
    10, QStringLiteral("Tempo")});

const bool rulerRegistered = nt::wiring::registerRulerProvider(QStringLiteral("bars"), nt::tempo::barRulerTicks);

const bool snapRegistered = nt::wiring::registerSnapProvider(QStringLiteral("tempo.beats"),
    [](const nt::wiring::SnapRequest& request) -> std::vector<double> {
        bool hasMidiTrack = false;
        if (request.root) {
            for (const auto& track : request.root->tracks) {
                if (track.get().typeOr() == u"midi") { hasMidiTrack = true; break; }
            }
        } else {
            const auto tracks = request.document.value("tracks").toArray();
            hasMidiTrack = std::ranges::any_of(tracks, [](const QJsonValue& track) {
                return track.toObject().value("type") == "midi";
            });
        }
        if (!hasMidiTrack && request.rulerMode != QStringLiteral("bars")) { return {}; }
        try {
            const QJsonObject tempoSource = request.root
                ? QJsonObject{{QStringLiteral("tempo"), nt::doc::tempoJson(*request.root)}}
                : request.document;
            return nt::tempo::visibleTempoGrid({nt::tempo::json::tempo(tempoSource),
                request.gridDivision.toStdString(), request.fromMs, request.toMs});
        } catch (const std::exception& error) {
            qWarning().noquote() << "Tempo beat snap provider failed:" << error.what();
            return {};
        }
    });
}
