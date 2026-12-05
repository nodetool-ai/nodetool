#pragma once
#include <QJsonArray>  // json-boundary: wire validation_issues array decode
#include <QJsonObject> // json-boundary: wire job_update validation issue decode
#include <QJsonValue>  // json-boundary: dynamic model value inspection
#include <QPair>
#include <QRegularExpression>
#include <QString>
#include <QVector>

namespace nodetool::node_editor {

struct FieldValidationIssue {
    QString nodeId;
    QString property;
    QString code;
    QString message;
    bool operator==(const FieldValidationIssue &) const = default;
};

inline QString modelTypeDisplayName(const QString &modelType) {
    if (modelType == QLatin1String("image_model")) { return QStringLiteral("image model"); }
    if (modelType == QLatin1String("video_model")) { return QStringLiteral("video model"); }
    if (modelType == QLatin1String("language_model")) { return QStringLiteral("language model"); }
    if (modelType == QLatin1String("tts_model")) { return QStringLiteral("text-to-speech model"); }
    if (modelType == QLatin1String("asr_model")) { return QStringLiteral("speech-to-text model"); }
    if (modelType == QLatin1String("music_model")) { return QStringLiteral("music model"); }
    if (modelType == QLatin1String("audio_to_audio_model")) { return QStringLiteral("audio model"); }
    if (modelType == QLatin1String("embedding_model")) { return QStringLiteral("embedding model"); }
    if (modelType == QLatin1String("rerank_model")) { return QStringLiteral("reranking model"); }
    if (modelType == QLatin1String("llama_model")) { return QStringLiteral("Ollama model"); }
    if (modelType == QLatin1String("model_3d_model")) { return QStringLiteral("3D model"); }
    if (modelType.startsWith(QLatin1String("hf."))) { return QStringLiteral("HuggingFace model"); }
    if (modelType.startsWith(QLatin1String("tjs."))) { return QStringLiteral("Transformers.js model"); }
    return QStringLiteral("model");
}

inline QString selectModelPrompt(const QString &modelType) {
    const QString label = modelTypeDisplayName(modelType);
    const QChar first = label.isEmpty() ? QChar('m') : label.at(0).toLower();
    const bool vowel = first == QLatin1Char('a') || first == QLatin1Char('e')
        || first == QLatin1Char('i') || first == QLatin1Char('o') || first == QLatin1Char('u');
    return (vowel ? QStringLiteral("Select an ") : QStringLiteral("Select a ")) + label;
}

// Mirrors isUnsetModel in packages/node-sdk/src/validation.ts.
inline bool isUnsetModelValue(const QJsonValue &value) { // json-boundary: dynamic model ref inspection
    if (value.isNull() || value.isUndefined()) { return true; }
    if (value.isString()) { return value.toString().trimmed().isEmpty(); }
    if (!value.isObject()) { return true; }
    const auto obj = value.toObject();
    const QString id = obj.value(QStringLiteral("id")).toString().trimmed();
    const QString repoId = obj.value(QStringLiteral("repo_id")).toString().trimmed();
    if (id.isEmpty() && repoId.isEmpty()) { return true; }
    const QString provider = obj.value(QStringLiteral("provider")).toString().trimmed();
    return provider == QLatin1String("empty") && repoId.isEmpty();
}

// Converts backend / agent-oriented validation text into concise UI copy.
inline QString humanValidationMessage(const QString &code, const QString &property, const QString &rawMessage) {
    static const QRegularExpression modelRequiredRe(QStringLiteral(R"(requires a ([A-Za-z0-9_.-]+) to be selected)"));
    if (code == QLatin1String("unset_model") || modelRequiredRe.match(rawMessage).hasMatch()) {
        const auto m = modelRequiredRe.match(rawMessage);
        return selectModelPrompt(m.hasMatch() ? m.captured(1) : QString{});
    }
    if (code == QLatin1String("model_kind_mismatch")) {
        return QStringLiteral("Selected model is not compatible with this field");
    }
    if (code == QLatin1String("required")) {
        return QStringLiteral("Required field is not set");
    }
    QString cleaned = rawMessage.trimmed();
    // Strip agent-only tool / schema instructions appended after em-dash or backticks.
    static const QRegularExpression agentAssignRe(QStringLiteral(R"(\s*[—-]\s*assign\s+\{[\s\S]*$)"));
    static const QRegularExpression agentFindModelRe(QStringLiteral(R"(\s*`find_model`[\s\S]*$)"));
    static const QRegularExpression agentPickRe(QStringLiteral(R"(\s*Pick a model for this capability with[\s\S]*$)"));
    cleaned.remove(agentAssignRe);
    cleaned.remove(agentFindModelRe);
    cleaned.remove(agentPickRe);
    cleaned = cleaned.trimmed();
    if (!cleaned.isEmpty()) { return cleaned; }
    return property.isEmpty() ? QStringLiteral("Invalid field value")
                              : QStringLiteral("%1 is required").arg(property);
}

inline QVector<FieldValidationIssue> extractValidationIssues(const QJsonObject &event) { // json-boundary: wire validation_issues decode
    QVector<FieldValidationIssue> result;
    const auto rawIssues = event.value(QStringLiteral("validation_issues"));
    if (rawIssues.isArray()) {
        for (const auto &entry : rawIssues.toArray()) {
            const auto obj = entry.toObject();
            const QString nodeId = obj.value(QStringLiteral("node_id")).toString().trimmed();
            if (nodeId.isEmpty()) { continue; }
            const QString property = obj.value(QStringLiteral("property")).toString().trimmed();
            const QString code = obj.value(QStringLiteral("code")).toString().trimmed();
            const QString rawMessage = obj.value(QStringLiteral("message")).toString();
            result.append(FieldValidationIssue{
                .nodeId = nodeId,
                .property = property,
                .code = code,
                .message = humanValidationMessage(code, property, rawMessage),
            });
        }
    }
    if (!result.isEmpty()) { return result; }

    // Fallback: parse formatted "Graph validation failed..." error text when a backend
    // sends only the error string without structured validation_issues.
    const QString errorText = event.value(QStringLiteral("error")).toString();
    if (!errorText.contains(QLatin1String("Graph validation failed"))) { return result; }
    static const QRegularExpression lineRe(QStringLiteral(R"re((?:^|\n)\s*-\s+(.+?)\s+on node "([^"]+)"(?:\s+\([^)]*\))?)re"));
    static const QRegularExpression propRe(QStringLiteral(R"re((?:Property|Required dynamic input|Dynamic input) "([^"]+)")re"));
    auto it = lineRe.globalMatch(errorText);
    while (it.hasNext()) {
        const auto match = it.next();
        const QString rawMsg = match.captured(1).trimmed();
        const QString nodeId = match.captured(2).trimmed();
        if (nodeId.isEmpty()) { continue; }
        const auto propMatch = propRe.match(rawMsg);
        const QString property = propMatch.hasMatch() ? propMatch.captured(1) : QString{};
        const QString code = rawMsg.contains(QLatin1String("to be selected")) ? QStringLiteral("unset_model")
                           : rawMsg.contains(QLatin1String("is not set"))     ? QStringLiteral("required")
                                                                               : QString{};
        result.append(FieldValidationIssue{
            .nodeId = nodeId,
            .property = property,
            .code = code,
            .message = humanValidationMessage(code, property, rawMsg),
        });
    }
    return result;
}

// The validation issues a successful document command resolves. A field with
// an empty property clears every issue on that node. Batches recurse, so a
// wire dropped on a card row or a node picked for a dragged wire (both send
// a batch ending in addEdge) clears the issue as a plain addEdge does.
struct ValidationResolution {
    bool all = false;
    QVector<QPair<QString, QString>> fields;
};

inline void collectValidationResolution(const QJsonObject &command, ValidationResolution &out, int depth = 0) { // json-boundary: document command inspection
    if (depth > 64) { return; }
    const auto op = command.value(QStringLiteral("op")).toString();
    if (op == QLatin1String("batch")) {
        for (const auto &entry : command.value(QStringLiteral("commands")).toArray()) {
            collectValidationResolution(entry.toObject(), out, depth + 1);
        }
    } else if (op == QLatin1String("setProperty") || op == QLatin1String("removeProperty")) {
        out.fields.append({command.value(QStringLiteral("id")).toString(), command.value(QStringLiteral("name")).toString()});
    } else if (op == QLatin1String("addEdge")) {
        const auto edge = command.value(QStringLiteral("edge")).toObject();
        out.fields.append({edge.value(QStringLiteral("target")).toString(), edge.value(QStringLiteral("targetHandle")).toString()});
    } else if (op == QLatin1String("reconnectEdge")) {
        const auto edge = command.value(QStringLiteral("connection")).toObject();
        out.fields.append({edge.value(QStringLiteral("target")).toString(), edge.value(QStringLiteral("targetHandle")).toString()});
    } else if (op == QLatin1String("removeNodes")) {
        for (const auto &removed : command.value(QStringLiteral("ids")).toArray()) {
            out.fields.append({removed.toString(), QString{}});
        }
    } else if (op == QLatin1String("replaceGraph")) {
        out.all = true;
    }
}

inline ValidationResolution validationResolution(const QJsonObject &command) { // json-boundary: document command inspection
    ValidationResolution out;
    collectValidationResolution(command, out);
    return out;
}

} // namespace nodetool::node_editor
