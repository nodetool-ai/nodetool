#include "aiassist/JsonBoundary.h"
#include "aiassist/StoryEdits.h"
#include "aiassist/AssistDocument.h"
#include <QRegularExpression>
#include <limits>
#include "edit/ClipOps.h"
#include "edit/EditActions.h"
#include <QSet>
#include <QUuid>
#include <algorithm>
#include <cmath>
namespace nt::aiassist {
std::optional<QString> resolveId(const QString& input, const QStringList& authorized) {
    if (authorized.contains(input)) { return input; }
    static const QRegularExpression shortId(QStringLiteral("^[0-9a-f]{12}$"));
    if (input.size() != 12 || !shortId.match(input).hasMatch()) { return std::nullopt; }
    static const QRegularExpression fullId(QStringLiteral("^[0-9a-f]{32}$"));
    std::optional<QString> result;
    for (const auto& id : authorized) {
        if (id.size() == 32 && fullId.match(id).hasMatch() && id.startsWith(input)) {
            if (result) { return std::nullopt; }
            result = id;
        }
    }
    return result;
}
QJsonObject correctTranscript(QJsonObject document, const QJsonObject& payload) { return typed::viaTyped(document, typed::correctTranscript, payload); }
QJsonObject deleteTranscriptRange(QJsonObject document, const QJsonObject& payload) { return typed::viaTyped(document, typed::deleteTranscriptRange, payload); }
QJsonObject removeFillers(QJsonObject document, const QJsonObject& payload) { return typed::viaTyped(document, typed::removeFillers, payload); }
QJsonArray transcript(const QJsonObject& document) {
    QJsonArray rows;
    for (const auto& value : document.value("clips").toArray()) {
        const auto clip = value.toObject();
        const auto words = clip.value("caption").toObject().value("words").toArray();
        for (qsizetype i = 0; i < words.size(); ++i) {
            auto word = words.at(i).toObject();
            word.insert("absoluteStartMs", clip.value("startMs").toDouble() + word.value("startMs").toDouble());
            word.insert("absoluteEndMs", clip.value("startMs").toDouble() + word.value("endMs").toDouble());
            word.insert("clipId", clip.value("id"));
            word.insert("wordIndex", static_cast<int>(i));
            rows.append(word);
        }
    }
    return rows;
}
bool acceptsResult(const QJsonObject& observed, const QJsonObject& current) {
    return !observed.value("id").toString().isEmpty() && observed == current;
}
}
