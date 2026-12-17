#include "DockConformance.h"

#include <QJsonArray>
#include <QJsonDocument>
#include <iostream>
#include <string>

namespace {

QJsonObject serializeDropMove(const std::optional<DockDropMove> &move) {
    if (!move.has_value()) {
        return {};
    }
    QJsonObject obj;
    obj.insert(QStringLiteral("type"), QStringLiteral("move"));
    obj.insert(QStringLiteral("panelId"), move->panelId);
    obj.insert(QStringLiteral("region"), move->region);
    obj.insert(QStringLiteral("groupId"), move->groupId);
    obj.insert(QStringLiteral("index"), move->index);
    if (move->anchor.has_value()) {
        QJsonObject anchorObj;
        anchorObj.insert(QStringLiteral("groupId"), move->anchor->groupId);
        anchorObj.insert(QStringLiteral("side"), move->anchor->side);
        obj.insert(QStringLiteral("anchor"), anchorObj);
    }
    return obj;
}

} // namespace

QJsonObject dockConformanceResponse(const QJsonObject &req, const DockHostPolicy &policy) {
    const QString method = req.value(QStringLiteral("method")).toString();
    const QJsonArray args = req.value(QStringLiteral("args")).toArray();
    const bool identity = req.value(QStringLiteral("identity")).toBool(false);

    QJsonObject response;
    QString error;

    if (method == QStringLiteral("createLayout")) {
        const QString name = args.isEmpty() ? QString() : args.at(0).toString();
        response.insert(QStringLiteral("value"), serializeToJson(createDockLayout(policy, name)));
    } else if (method == QStringLiteral("presets")) {
        QJsonArray arr;
        for (const QString &preset : policy.presets) {
            arr.append(preset);
        }
        response.insert(QStringLiteral("value"), arr);
    } else if (method == QStringLiteral("hydrate")) {
        const QJsonValue raw = args.isEmpty() ? QJsonValue(QJsonValue::Null) : args.at(0);
        response.insert(QStringLiteral("value"), serializeToJson(hydrateFromJson(raw, policy)));
    } else if (method == QStringLiteral("registerMissingPanels")) {
        const DockLayoutState layout = hydrateFromJson(args.at(0), policy);
        std::vector<DockPanelMeta> panels;
        for (const QJsonValue &entryVal : args.at(1).toArray()) {
            const QJsonObject obj = entryVal.toObject();
            panels.push_back(DockPanelMeta{
                obj.value(QStringLiteral("id")).toString(),
                obj.value(QStringLiteral("title")).toString(),
                obj.value(QStringLiteral("icon")).toString(),
                obj.value(QStringLiteral("defaultRegion")).toString()});
        }
        const QString presetName = args.size() > 2 ? args.at(2).toString() : QString();
        response.insert(QStringLiteral("value"), serializeToJson(registerMissingPanels(layout, panels, policy, presetName)));
    } else if (method == QStringLiteral("transition")) {
        const DockLayoutState initial = hydrateFromJson(args.at(0), policy);
        const DockLayoutState next = applyDockAction(initial, args.at(1).toObject(), policy, &error);

        if (!error.isEmpty()) {
            response.insert(QStringLiteral("error"), error);
        } else if (identity) {
            response.insert(QStringLiteral("value"), sameDockLayout(initial, next));
        } else {
            response.insert(QStringLiteral("value"), serializeToJson(next));
        }
    } else if (method == QStringLiteral("dockDropAction")) {
        const DockLayoutState layout = hydrateFromJson(args.at(0), policy);
        const QString panelId = args.at(1).toString();
        const QJsonObject target = args.at(2).toObject();
        QStringList available;
        for (const QJsonValue &idVal : args.at(3).toArray()) {
            available.append(idVal.toString());
        }
        const auto move = computeDockDropMove(
            layout,
            panelId,
            target.value(QStringLiteral("kind")).toString(),
            target.value(QStringLiteral("region")).toString(),
            target.value(QStringLiteral("groupId")).toString(),
            target.value(QStringLiteral("zone")).toString(),
            target.value(QStringLiteral("index")).toInt(),
            [&available](const QString &id) { return available.contains(id); });
        if (!move.has_value()) {
            response.insert(QStringLiteral("value"), QJsonValue::Null);
        } else {
            response.insert(QStringLiteral("value"), serializeDropMove(move));
        }
    } else if (method == QStringLiteral("dockMoveToRegion")) {
        const DockLayoutState layout = hydrateFromJson(args.at(0), policy);
        const QString panelId = args.at(1).toString();
        const QString region = args.at(2).toString();
        const DockDropMove move = computeDockMoveToRegion(layout, panelId, region);
        response.insert(QStringLiteral("value"), serializeDropMove(move));
    } else {
        response.insert(QStringLiteral("error"), QStringLiteral("Unknown method: ") + method);
    }

    return response;
}

int runDockConformanceCli(const DockHostPolicy &policy) {
    std::string line;
    if (!std::getline(std::cin, line)) {
        return 1;
    }
    const QJsonDocument reqDoc = QJsonDocument::fromJson(QByteArray::fromStdString(line));
    if (!reqDoc.isObject()) {
        std::cout << R"({"error":"Invalid request JSON"})" << '\n';
        return 0;
    }
    const QJsonObject response = dockConformanceResponse(reqDoc.object(), policy);
    std::cout << QJsonDocument(response).toJson(QJsonDocument::Compact).toStdString() << '\n';
    return 0;
}

