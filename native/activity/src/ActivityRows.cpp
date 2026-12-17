#include "ActivityRows.h"

#include <QJsonDocument>
#include <QStringList>
#include <cmath>
#include <optional>
#include <string_view>

namespace nodetool::activity {
namespace {
QString reportedCost(std::optional<double> value, const QString& currency) {
    if (!value.has_value() || !std::isfinite(*value) || *value < 0.0 || currency.isEmpty()) { return QStringLiteral("Not reported"); }
    return QString::number(*value, 'g', 10) + QStringLiteral(" ") + currency;
}
QString reportedCost(const QJsonValue& value, const QString& currency) {
    return reportedCost(value.isDouble() ? std::optional<double>(value.toDouble()) : std::nullopt, currency);
}
}  // namespace

bool cancellableJobStatus(const QString& status) { return status == u"running" || status == u"scheduled"; }

QVariantMap jobRow(const nodetool::rows::Job& job) {
    const auto status = QString::fromStdString(job.status);
    const auto name = job.name ? QString::fromStdString(*job.name) : QString{};
    const auto workflowId = QString::fromStdString(job.workflow_id);
    const auto finishedAt = job.finished_at ? QString::fromStdString(*job.finished_at) : QString{};
    const auto startedAt = job.started_at ? QString::fromStdString(*job.started_at) : QString{};
    return {
        {QStringLiteral("id"), QString::fromStdString(job.id)},
        {QStringLiteral("source"), QStringLiteral("Server job")},
        {QStringLiteral("kind"), QStringLiteral("Workflow")},
        {QStringLiteral("title"), name.isEmpty() ? workflowId : name},
        {QStringLiteral("status"), status},
        {QStringLiteral("detail"), job.error ? QString::fromStdString(*job.error) : QString{}},
        {QStringLiteral("progress"), -1.0},
        {QStringLiteral("cost"), reportedCost(job.cost, QStringLiteral("(currency not reported)"))},
        {QStringLiteral("cancellable"), cancellableJobStatus(status)},
        {QStringLiteral("updatedAt"), finishedAt.isEmpty() ? startedAt : finishedAt}
    };
}

QVariantMap jobRow(const QJsonObject& value) {
    const QByteArray encoded = QJsonDocument(value).toJson(QJsonDocument::Compact);
    if (const auto decoded = nodetool::rows::decodeJob(std::string_view(encoded.constData(), static_cast<std::size_t>(encoded.size())))) {
        return jobRow(decoded.value());
    }
    return jobRow(nodetool::rows::Job{});
}

QVariantMap generationRow(const QJsonObject& value) {
    const auto status = value.value("status").toString();
    QStringList detail;
    for (const auto* field : {"submission_status", "provider_status", "output_status", "attachment_status", "submission_error", "provider_error", "output_error", "attachment_error"}) {
        const auto state = value.value(QLatin1String(field)).toString();
        if (!state.isEmpty()) { detail.append(QString::fromLatin1(field).replace('_', ' ') + ": " + state); }
    }
    if (value.value("cancellation_requested").toBool()) { detail.append(QStringLiteral("Cancellation requested")); }
    if (!value.value("generation_error").toString().isEmpty()) { detail.append(value.value("generation_error").toString()); }
    auto cost = reportedCost(value.value("cost"), value.value("currency").toString());
    if (cost != u"Not reported" && !value.value("price_source").toString().isEmpty()) { cost += " (" + value.value("price_source").toString() + ")"; }
    if (value.value("quantity").isDouble() && !value.value("billing_unit").toString().isEmpty()) {
        cost += QStringLiteral(" · ") + QString::number(value.value("quantity").toDouble(), 'g', 10) + " " + value.value("billing_unit").toString();
    }
    const bool active = value.value("can_cancel").toBool();
    const auto completedAt = value.value("completed_at").toString();
    return {{QStringLiteral("id"), value.value("generation_id").toString()},
        {QStringLiteral("source"), QStringLiteral("Generation")},
        {QStringLiteral("kind"), value.value("capability").toString()},
        {QStringLiteral("title"), value.value("provider").toString() + " / " + value.value("model").toString()},
        {QStringLiteral("status"), status},
        {QStringLiteral("detail"), detail.join('\n')},
        {QStringLiteral("progress"), -1.0},
        {QStringLiteral("cost"), cost},
        {QStringLiteral("cancellable"), active && !value.value("cancellation_requested").toBool()},
        {QStringLiteral("updatedAt"), completedAt.isEmpty() ? value.value("started_at").toString() : completedAt}};
}

QVariantMap proxyRow(const nodetool::rows::Asset& asset) {
    const auto status = asset.proxy_status
        ? QString::fromUtf8(nodetool::protocol::assets::toJsonString(*asset.proxy_status))
        : QString{};
    return {
        {QStringLiteral("id"), QString::fromStdString(asset.id)},
        {QStringLiteral("source"), QStringLiteral("Proxy")},
        {QStringLiteral("kind"), QStringLiteral("Video proxy")},
        {QStringLiteral("title"), QString::fromStdString(asset.name)},
        {QStringLiteral("status"), status},
        {QStringLiteral("detail"), QStringLiteral("Server asset proxy status. Cancellation and progress are not reported by this source.")},
        {QStringLiteral("progress"), -1.0},
        {QStringLiteral("cost"), QStringLiteral("Not reported")},
        {QStringLiteral("cancellable"), false},
        {QStringLiteral("updatedAt"), asset.updated_at ? QString::fromStdString(*asset.updated_at) : QString{}}
    };
}
}  // namespace nodetool::activity
