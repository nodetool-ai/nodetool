#pragma once
#include "WorkerFleet.h"

#include <QHash>
#include <QJsonObject>
#include <QJsonValue>
#include <QList>
#include <QPair>
#include <QStringList>

// A server in memory: the answers to each procedure and the calls it received.
struct FakeWorkerServer {
    QHash<QString, QJsonValue> answers;
    QHash<QString, QString> errors;
    QList<QPair<QString, QJsonObject>> calls;

    nodetool::workers::WorkerFleet::Transport transport() {
        return [this](const QString &procedure, const QJsonObject &input, bool, nodetool::workers::WorkerFleet::Reply reply) {
            calls.append({procedure, input});
            reply(answers.value(procedure), errors.value(procedure));
        };
    }
    QStringList procedures() const {
        QStringList names;
        for (const auto &call : calls) { names.append(call.first); }
        return names;
    }
};

