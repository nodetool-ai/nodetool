#include "ScriptLineEditor.h"
#include "aiassist/AssistController.h"
#include "ScriptAuthoring.h"
#include <QUuid>
#include <limits>

namespace {
QString newId() { return QUuid::createUuid().toString(QUuid::Id128); }
QJsonObject documentOf(const QJsonObject& script) { return script.value("document").toObject(); }
bool isScript(const QJsonObject& resource) { return documentOf(resource).value("sections").isArray(); }
QString savedLineText(const QJsonObject& script, const QString& lineId) {
    for (const auto& section : documentOf(script).value("sections").toArray()) {
        for (const auto& value : section.toObject().value("lines").toArray()) {
            const auto line = value.toObject();
            if (line.value("id").toString() == lineId) { return line.value("text").toString(); }
        }
    }
    return {};
}
}

void ScriptLineEditor::setController(AssistController* controller) {
    if (m_controller == controller) { return; }
    disconnect(m_changedConnection);
    m_controller = controller;
    m_pending.reset();
    if (controller) { m_changedConnection = connect(controller, &AssistController::changed, this, &ScriptLineEditor::observe); }
    clearHistory();
    emit controllerChanged();
}
QJsonObject ScriptLineEditor::script() const {
    return m_controller ? QJsonObject::fromVariantMap(m_controller->result().toMap()) : QJsonObject{};
}
bool ScriptLineEditor::canEdit() const {
    return m_controller && !m_controller->busy() && !m_pending;
}
QString ScriptLineEditor::draftText(const QString& lineId) const {
    for (const auto& value : m_controller->scriptRows()) {
        const auto row = value.toMap();
        if (row.value("kind").toString() == "line" && row.value("id").toString() == lineId) { return row.value("text").toString(); }
    }
    return {};
}
bool ScriptLineEditor::begin(Kind kind, const QJsonObject& source) {
    if (!canEdit() || !isScript(source) || source.value("updatedAt").toString().isEmpty()) { return false; }
    m_pending = Pending{kind, source.value("id").toString(), documentOf(source), {}, {}};
    m_error.clear();
    emit historyChanged();
    return true;
}
void ScriptLineEditor::abandon() {
    if (!m_pending) { return; }
    const auto pending = std::move(*m_pending);
    m_pending.reset();
    if (!pending.draftLineId.isEmpty() && m_controller) { m_controller->setScriptLineDraft(pending.scriptId, pending.draftLineId, pending.draftText); }
    emit historyChanged();
}
bool ScriptLineEditor::save(const QJsonObject& source, const QJsonObject& updated, const QString& draftLineId, const QString& text) {
    if (updated == source || !begin(Kind::Edit, source)) { return false; }
    const auto scriptId = source.value("id").toString();
    if (!draftLineId.isEmpty() && m_pending) {
        // The draft for an edited line moves into the saved document, and comes back if the save fails.
        m_pending->draftLineId = draftLineId;
        m_pending->draftText = draftText(draftLineId);
    }
    if (!draftLineId.isEmpty()) { m_controller->setScriptLineDraft(scriptId, draftLineId, text); }
    if (!m_controller->saveScript(updated)) { abandon(); return false; }
    return true;
}
void ScriptLineEditor::observe() {
    if (!m_controller || m_controller->busy()) { return; }
    const auto current = script();
    const auto document = documentOf(current);
    const auto scriptId = current.value("id").toString();
    if (m_pending) {
        auto pending = std::move(*m_pending);
        m_pending.reset();
        if (!isScript(current) || scriptId != pending.scriptId || document == pending.before) {
            // The save failed or changed nothing.
            if (!pending.draftLineId.isEmpty() && scriptId == pending.scriptId) { m_controller->setScriptLineDraft(pending.scriptId, pending.draftLineId, pending.draftText); }
            emit historyChanged();
            return;
        }
        const Step step{document, pending.before};
        if (pending.kind == Kind::Undo) {
            m_undo.pop_back();
            m_redo.push_back(step);
        } else {
            if (pending.kind == Kind::Redo) { m_redo.pop_back(); } else { m_redo.clear(); }
            m_undo.push_back(step);
        }
        // Both neighbours now start from the document the server confirmed.
        if (!m_undo.empty()) { m_undo.back().expected = document; }
        if (!m_redo.empty()) { m_redo.back().expected = document; }
        m_scriptId = pending.scriptId;
        emit historyChanged();
        return;
    }
    if ((m_undo.empty() && m_redo.empty()) || !isScript(current)) { return; }
    const auto& expected = !m_undo.empty() ? m_undo.back().expected : m_redo.back().expected;
    if (scriptId != m_scriptId || document != expected) { clearHistory(); }
}
void ScriptLineEditor::clearHistory(const QString& error) {
    if (m_undo.empty() && m_redo.empty() && m_error == error) { return; }
    m_undo.clear();
    m_redo.clear();
    m_error = error;
    emit historyChanged();
}
bool ScriptLineEditor::restore(Kind kind) {
    auto& stack = kind == Kind::Undo ? m_undo : m_redo;
    if (stack.empty() || !canEdit()) { return false; }
    const auto source = script();
    if (source.value("id").toString() != m_scriptId || documentOf(source) != stack.back().expected) {
        clearHistory(QStringLiteral("The script changed after that edit, so its history was cleared."));
        return false;
    }
    auto updated = source;
    updated.insert("document", stack.back().target);
    if (!begin(kind, source)) { return false; }
    if (!m_controller->saveScript(updated)) { abandon(); return false; }
    return true;
}
bool ScriptLineEditor::undo() { return restore(Kind::Undo); }
bool ScriptLineEditor::redo() { return restore(Kind::Redo); }

bool ScriptLineEditor::removeLine(const QString& lineId) {
    if (!canEdit()) { return false; }
    const auto source = script();
    const auto updated = nt::script::removeScriptLine(source, {{"lineId", lineId}});
    // A removed line keeps no draft, or the draft would show as a remote removal.
    const bool drafted = m_controller->hasScriptLineDraft(source.value("id").toString(), lineId);
    return save(source, updated, drafted ? lineId : QString{}, savedLineText(source, lineId));
}
QString ScriptLineEditor::insertLine(const QString& anchorLineId, bool above) {
    if (!canEdit()) { return {}; }
    const auto source = script();
    const auto lineId = newId();
    const auto updated = nt::script::insertScriptLine(source, {{"anchorLineId", anchorLineId}, {"placement", above ? "above" : "below"}, {"lineId", lineId}});
    return save(source, updated) ? lineId : QString{};
}
QString ScriptLineEditor::appendLineToSection(const QString& sectionId) {
    if (!canEdit()) { return {}; }
    const auto source = script();
    const auto lineId = newId();
    const auto updated = nt::script::insertScriptLine(source, {{"sectionId", sectionId}, {"index", std::numeric_limits<int>::max()}, {"lineId", lineId}});
    return save(source, updated) ? lineId : QString{};
}
QString ScriptLineEditor::duplicateLine(const QString& lineId) {
    if (!canEdit()) { return {}; }
    const auto source = script();
    const auto newLineId = newId();
    const auto updated = nt::script::duplicateScriptLine(source, {{"lineId", lineId}, {"newLineId", newLineId}});
    return save(source, updated) ? newLineId : QString{};
}
QString ScriptLineEditor::splitLine(const QString& lineId, const QString& before, const QString& after) {
    if (!canEdit()) { return {}; }
    const auto source = script();
    const auto newLineId = newId();
    const auto updated = nt::script::splitScriptLine(source, {{"lineId", lineId}, {"before", before}, {"after", after}, {"newLineId", newLineId}});
    return save(source, updated, lineId, before) ? newLineId : QString{};
}
bool ScriptLineEditor::moveLine(const QString& lineId, int delta) {
    if (!canEdit()) { return false; }
    const auto source = script();
    return save(source, nt::script::stepScriptLine(source, {{"lineId", lineId}, {"delta", delta}}));
}
bool ScriptLineEditor::canMoveLine(const QString& lineId, int delta) const {
    const auto source = script();
    return isScript(source) && nt::script::stepScriptLine(source, {{"lineId", lineId}, {"delta", delta}}) != source;
}
QString ScriptLineEditor::addSection(const QString& title) {
    if (!canEdit()) { return {}; }
    const auto source = script();
    const auto lineId = newId();
    const auto updated = nt::script::addScriptSection(source, {{"sectionId", newId()}, {"title", title}, {"lineId", lineId}});
    return save(source, updated) ? lineId : QString{};
}
bool ScriptLineEditor::setSectionTitle(const QString& sectionId, const QString& title) {
    if (!canEdit()) { return false; }
    const auto source = script();
    return save(source, nt::script::setScriptSectionTitle(source, {{"sectionId", sectionId}, {"title", title}}));
}
bool ScriptLineEditor::removeSection(const QString& sectionId) {
    if (!canEdit()) { return false; }
    const auto source = script();
    return save(source, nt::script::removeScriptSection(source, {{"sectionId", sectionId}}));
}
QString ScriptLineEditor::addSpeaker(const QString& lineId) {
    if (!canEdit()) { return {}; }
    const auto source = script();
    const auto speakerId = newId();
    const auto updated = nt::script::addScriptSpeaker(source, {{"speakerId", speakerId}, {"lineId", lineId}});
    return save(source, updated) ? speakerId : QString{};
}
bool ScriptLineEditor::removeSpeaker(const QString& speakerId) {
    if (!canEdit()) { return false; }
    const auto source = script();
    return save(source, nt::script::removeScriptSpeaker(source, {{"speakerId", speakerId}}));
}
bool ScriptLineEditor::updateLine(const QString& lineId, const QJsonObject& fields) {
    if (!begin(Kind::Edit, script())) { return false; }
    if (!m_controller->updateScriptLine(lineId, fields)) { abandon(); return false; }
    return true;
}
bool ScriptLineEditor::saveLine(const QString& lineId) {
    const auto source = script();
    if (!begin(Kind::Edit, source)) { return false; }
    if (!m_controller->saveScriptLineDraft(source.value("id").toString(), lineId)) { abandon(); return false; }
    return true;
}
