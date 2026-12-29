#include "StoryWorkspaceFixture.h"
#include "common/save_json.h"
#include "qt-json/OrderedJson.h"

#include <QJsonArray>

namespace nt::storyboard::test {

DeterministicStoryController::DeterministicStoryController(QJsonObject initial, QObject* parent)
    : QObject(parent), m_result(initial), m_persisted(std::move(initial)) {}

bool DeterministicStoryController::saveStoryboard(const QJsonObject& edited, const QByteArray&) {
    ++saveStarts;
    if (failNextSaveStart) {
        failNextSaveStart = false;
        m_error = QStringLiteral("Simulated save failure");
        emit changed();
        return false;
    }
    m_error.clear();
    if (deferSaves) {
        pendingSave = edited;
        m_busy = true;
        emit changed();
        return true;
    }
    m_result = edited;
    m_persisted = edited;
    emit changed();
    return true;
}

void DeterministicStoryController::finishDeferredSave(bool ok, const QString& errorMessage) {
    m_busy = false;
    if (ok) {
        m_result = pendingSave;
        m_persisted = pendingSave;
        m_error.clear();
    } else {
        m_error = errorMessage.isEmpty() ? QStringLiteral("Deferred save failed") : errorMessage;
    }
    emit changed();
}

void DeterministicStoryController::injectExternalUpdate(QJsonObject next) {
    m_result = next;
    m_persisted = std::move(next);
    m_error.clear();
    emit changed();
}

void DeterministicStoryController::reopenFromDisk() {
    m_result = m_persisted;
    m_error.clear();
    emit changed();
}

QByteArray DeterministicStoryController::persistedJsonBytes() const {
    const auto ord = nt::qtjson::toOrdered(m_persisted);
    if (!ord) {
        return {};
    }
    const std::string dumped = nodetool::document_cores::savejson::stringifyExact(ord.value, 0);
    return QByteArray(dumped.data(), static_cast<qsizetype>(dumped.size()));
}

QJsonObject DeterministicStoryController::parseBoardJsonBytes(const QByteArray& bytes) {
    const auto parsed = nt::qtjson::parseJsonValue(bytes);
    return (parsed && parsed.value.isObject()) ? parsed.value.toObject() : QJsonObject{};
}

StoryWorkspaceFixture::StoryWorkspaceFixture(QJsonObject initialBoard)
    : m_controller(std::move(initialBoard)) {
    m_workspace.setController(&m_controller);
}

QJsonObject StoryWorkspaceFixture::legacyWaterlineBoard() {
    return QJsonObject{
        {QStringLiteral("id"), QStringLiteral("bd71d3f9d5784b1b8c476e8ad7298d41")},
        {QStringLiteral("name"), QStringLiteral("Sommernacht am See")},
        {QStringLiteral("updatedAt"), QStringLiteral("2026-12-28T10:00:00Z")},
        {QStringLiteral("document"), QJsonObject{
            {QStringLiteral("brief"), QStringLiteral("Summer evening on the lake.")},
            {QStringLiteral("style"), QStringLiteral("35mm natural")},
            {QStringLiteral("aspectRatio"), QStringLiteral("16:9")},
            {QStringLiteral("entityIds"), QJsonArray{}},
            {QStringLiteral("screenplay"), QJsonObject{
                {QStringLiteral("id"), QStringLiteral("sp-1")},
                {QStringLiteral("type"), QStringLiteral("screenplay")},
                {QStringLiteral("title"), QStringLiteral("Sommernacht am See")},
                {QStringLiteral("scenes"), QJsonArray{
                    QJsonObject{
                        {QStringLiteral("id"), QStringLiteral("sc-1")},
                        {QStringLiteral("type"), QStringLiteral("scene")},
                        {QStringLiteral("slugline"), QStringLiteral("EXT. LAKE - DUSK")},
                    },
                }},
            }},
            {QStringLiteral("shots"), QJsonArray{
                QJsonObject{
                    {QStringLiteral("id"), QStringLiteral("sh-1")},
                    {QStringLiteral("index"), 0},
                    {QStringLiteral("scene_id"), QStringLiteral("sc-1")},
                    {QStringLiteral("slug"), QStringLiteral("Waterline")},
                    {QStringLiteral("action"), QStringLiteral("Calm water mirrors amber dusk.")},
                    {QStringLiteral("camera"), QStringLiteral("Extreme wide, low at the waterline")},
                    {QStringLiteral("duration_seconds"), 4.0},
                    {QStringLiteral("status"), QStringLiteral("planned")},
                    {QStringLiteral("custom_seed"), qint64(9007199254740993LL)},
                },
                QJsonObject{
                    {QStringLiteral("id"), QStringLiteral("sh-2")},
                    {QStringLiteral("index"), 1},
                    {QStringLiteral("scene_id"), QStringLiteral("sc-1")},
                    {QStringLiteral("slug"), QStringLiteral("Lantern")},
                    {QStringLiteral("action"), QStringLiteral("A warm lantern glows on the dock.")},
                    {QStringLiteral("camera"), QJsonValue::Null},
                    {QStringLiteral("duration_seconds"), 3.0},
                    {QStringLiteral("status"), QStringLiteral("planned")},
                },
            }},
        }},
    };
}

} // namespace nt::storyboard::test
