#pragma once
#include "RunTraceController.h"

#include <QJsonArray>
#include <QJsonObject>
#include <QList>
#include <QString>
#include <QTimer>

// The server's runs.* tRPC queries for RunTraceController, in process. Each
// query is recorded, and its reply arrives on the next event loop turn. With
// `delay` the reply waits in `pending` until the test calls it. With `invalid`
// the reply carries no object, and with `failing` an error.
// UI thread only. A reply holds no pointer to the fake.
class FakeRunServer {
public:
    QList<QString> procedures;
    QList<QJsonObject> inputs;
    nodetool::runtrace::RunTraceController::Reply pending;
    bool delay = false, invalid = false, empty = false, multipleSpans = false, failing = false;
    int extraSpans = 0;
    int extraLogs = 0;
    bool pagedLogs = false;
    int lateDepth = 2;
    bool endpointSpan = false;

    nodetool::runtrace::RunTraceController::Query query() {
        return [this](const QString &procedure, const QJsonObject &input, nodetool::runtrace::RunTraceController::Reply reply) {
            procedures.append(procedure);
            inputs.append(input);
            if (delay) { pending = std::move(reply); return; }
            // Replies arrive later, as a host's do.
            const QJsonValue data = invalid || failing ? QJsonValue{} : QJsonValue(answer(procedure, input));
            const QString error = failing ? QStringLiteral("Server request failed (HTTP 500)") : QString{};
            QTimer::singleShot(0, [reply = std::move(reply), data, error] { reply(data, error); });
        };
    }

    QJsonObject answer(const QString &procedure, const QJsonObject &input) const {
        QJsonObject data;
        const auto run = QJsonObject{{"id", input["id"].toString("run-a")}, {"kind", "workflow"}, {"status", "failed"}, {"started_at", "2026-01-01T00:00:00Z"}, {"ended_at", "2026-01-01T00:00:01Z"}};
        if (procedure == "runs.list") {
            data = {{"runs", empty ? QJsonArray{} : QJsonArray{run, QJsonObject{{"id", "run-b"}, {"kind", "workflow"}, {"status", "completed"}}}}, {"next_cursor", QJsonValue::Null}};
        } else if (procedure == "runs.get") {
            data = {{"run", run}, {"summary", QJsonObject{{"span_count", 1 + extraSpans + (multipleSpans ? 2 : 0)}, {"first_failed_span_id", "1111111111111111"}}}};
        } else if (procedure == "runs.logs") {
            QJsonArray logs{QJsonObject{{"id", "log-a"}, {"span_id", "1111111111111111"}, {"span_name", "Failure <b>plain</b>"}, {"time_ms", 1000}, {"source", "worker"}, {"level", "error"}, {"attributes", QJsonObject{{"log.message", "<b>plain failure</b>"}}}}};
            for (int i = 0; i < extraLogs; ++i) {
                logs.append(QJsonObject{{"id", QString("log-%1").arg(i, 6, 10, QLatin1Char('0'))}, {"span_id", "2222222222222222"}, {"span_name", "Browser preparation"}, {"source", "browser"}, {"time_ms", 1001 + i}, {"level", i % 2 ? "info" : "warn"}, {"attributes", QJsonObject{{"log.message", QString("<b>Event %1</b>").arg(i)}}}});
            }
            if (pagedLogs && input.contains("cursor")) {
                logs = QJsonArray{logs.first(), QJsonObject{{"id", "log-next"}, {"span_id", "3333333333333333"}, {"time_ms", 9999}, {"level", "debug"}, {"attributes", QJsonObject{{"log.message", "Next page"}}}}};
            }
            QJsonArray filtered;
            for (const auto &value : logs) {
                const auto log = value.toObject();
                if ((!input.contains("level") || input["level"] == log["level"])
                    && (!input.contains("source") || input["source"] == log["source"])
                    && (!input.contains("span_id") || input["span_id"] == log["span_id"])) {
                    filtered.append(log);
                }
            }
            data = {{"logs", filtered}, {"next_cursor", pagedLogs && !input.contains("cursor") ? QJsonValue("logs-next") : QJsonValue::Null}};
        } else {
            const QJsonObject record{{"span_id", "1111111111111111"}, {"name", "Failure <b>plain</b>"}, {"start_time_ms", 1000}, {"end_time_ms", 2000}, {"duration_ms", 1000}, {"status", QJsonObject{{"code", "ERROR"}, {"message", "failed"}}}, {"attributes", QJsonObject{{"node.id", "node-a"}, {"large", QString(40000, 'x')}, {"a.literal", "<b>literal value</b>"}, {"gen_ai.usage.cost_usd", 0.125}}}};
            auto detailedRecord = record;
            detailedRecord["events"] = QJsonArray{QJsonObject{{"name", "<b>event</b>"}, {"time_ms", 1250}, {"attributes", QJsonObject{{"event.value", "<i>literal</i>"}}}}, QJsonObject{{"name", "No attributes"}, {"time_ms", 1500}, {"attributes", QJsonObject{}}}};
            QJsonArray nodes{QJsonObject{{"record", detailedRecord}, {"depth", 0}}};
            if (multipleSpans) {
                auto browser = record;
                browser["span_id"] = "2222222222222222";
                browser["name"] = "Browser preparation";
                browser["start_time_ms"] = 1250;
                browser["end_time_ms"] = 1500;
                browser["duration_ms"] = 250;
                browser["status"] = QJsonObject{{"code", "OK"}};
                browser["resource"] = QJsonObject{{"nodetool.trace.source", "browser"}};
                nodes.append(QJsonObject{{"record", browser}, {"depth", 1}});
                auto late = record;
                late["span_id"] = "3333333333333333";
                late["name"] = "Zero duration";
                late["start_time_ms"] = endpointSpan ? 2000 : 1900;
                late["end_time_ms"] = endpointSpan ? 2000 : 1900;
                late["duration_ms"] = 0;
                late["status"] = QJsonObject{{"code", "UNSET"}};
                nodes.append(QJsonObject{{"record", late}, {"depth", lateDepth}});
            }
            for (int i = 0; i < extraSpans; ++i) {
                auto child = record;
                child["span_id"] = QString::number(i + 4, 16).rightJustified(16, '0');
                child["name"] = QString("Server span %1").arg(i);
                child["attributes"] = QJsonObject{};
                child["start_time_ms"] = 1000 + i;
                child["end_time_ms"] = 1001 + i;
                child["duration_ms"] = 1;
                nodes.append(QJsonObject{{"record", child}, {"depth", 1}});
            }
            data = {{"nodes", nodes}, {"limited", false}};
        }
        return data;
    }
};
