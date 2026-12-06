#pragma once
#include <nodetool/rows/typed.h>

#include <QJsonObject>
#include <QVariantMap>

// Activity rows (ActivitySource) for the NodeTool server records: a workflow
// job, a media generation and a video proxy. Pure functions, any thread.
namespace nodetool::activity {
// "running" and "scheduled": the job states the server can cancel.
bool cancellableJobStatus(const QString& status);
QVariantMap jobRow(const nodetool::rows::Job& job);
// A jobs.get or jobs.list record. An undecodable record gives an empty job row.
QVariantMap jobRow(const QJsonObject& value);
QVariantMap generationRow(const QJsonObject& value);
QVariantMap proxyRow(const nodetool::rows::Asset& asset);
}  // namespace nodetool::activity
