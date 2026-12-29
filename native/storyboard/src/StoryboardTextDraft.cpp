#include "StoryboardTextDraft.h"
#include "StoryWorkspace.h"

#include <QJsonArray>
#include <QPointer>

StoryboardTextDraft::StoryboardTextDraft(StoryWorkspace* workspace)
    : QObject(workspace), m_workspace(workspace), m_bridge(this) {
    connect(&m_bridge, &StoryboardMarkdownBridge::diagnosticsChanged,
            this, &StoryboardTextDraft::diagnosticsChanged);
    connect(&m_bridge, &StoryboardMarkdownBridge::outlineChanged,
            this, &StoryboardTextDraft::outlineChanged);

    if (m_workspace) {
        connect(m_workspace, &StoryWorkspace::resourceChanged,
                this, &StoryboardTextDraft::onWorkspaceResourceChanged);
        connect(m_workspace, &StoryWorkspace::changed,
                this, &StoryboardTextDraft::onWorkspaceChanged);
        connect(m_workspace, &StoryWorkspace::saveFinished,
                this, &StoryboardTextDraft::onWorkspaceSaveFinished);
        resetToWorkspace(m_workspace->activeResourceJson());
    }
}

QString StoryboardTextDraft::stateName() const {
    switch (m_state) {
    case State::Clean: return QStringLiteral("clean");
    case State::Dirty: return QStringLiteral("dirty");
    case State::Invalid: return QStringLiteral("invalid");
    case State::Conflict: return QStringLiteral("conflict");
    case State::Applying: return QStringLiteral("applying");
    case State::Saving: return QStringLiteral("saving");
    case State::SaveFailed: return QStringLiteral("saveFailed");
    }
    return QStringLiteral("clean");
}

bool StoryboardTextDraft::hasBlockingWarnings() const {
    for (const auto& entry : m_bridge.diagnostics().entries()) {
        if (entry.code != QLatin1String("missing_action")) {
            return true;
        }
    }
    return false;
}

bool StoryboardTextDraft::canApply() const {
    if (!m_workspace || m_documentId.isEmpty() || busy() || m_hasConflict || m_state == State::Conflict) {
        return false;
    }
    if (m_state == State::Invalid || hasBlockingWarnings()) {
        return false;
    }
    return m_markdown != m_confirmedMarkdown || m_mutationAccepted || m_state == State::Dirty ||
           (m_state == State::SaveFailed && !m_mutationAccepted);
}

bool StoryboardTextDraft::canRetrySave() const {
    return m_workspace && !m_workspace->serviceMode() &&
           m_state == State::SaveFailed && m_mutationAccepted &&
           m_draftGeneration == m_submittedGeneration;
}

void StoryboardTextDraft::setState(State next) {
    if (m_state == next) {
        return;
    }
    m_state = next;
    emit stateChanged();
}

bool StoryboardTextDraft::isBaseCurrent(const QJsonObject& activeResource) const {
    if (!m_workspace || m_documentId.isEmpty()) {
        return false;
    }
    if (activeResource.value(u"id").toString() != m_documentId) {
        return false;
    }
    if (m_workspace->serviceMode()) {
        return m_workspace->serviceRevision() == m_baseServiceRevision;
    }
    return m_workspace->documentGeneration() == m_baseLocalGeneration;
}

void StoryboardTextDraft::parkActiveDraft() {
    if (m_documentId.isEmpty()) {
        return;
    }
    if (!dirty()) {
        m_parkedDrafts.remove(m_documentId);
        return;
    }
    ParkedDraft parked;
    parked.baseDocument = m_baseDocument;
    parked.baseServiceRevision = m_baseServiceRevision;
    parked.baseLocalGeneration = m_baseLocalGeneration;
    parked.markdown = m_markdown;
    parked.confirmedMarkdown = m_confirmedMarkdown;
    parked.submittedMarkdown = m_submittedMarkdown;
    parked.submittedDocument = m_submittedDocument;
    parked.draftGeneration = m_draftGeneration;
    parked.submittedGeneration = m_submittedGeneration;
    parked.state = busy() ? (m_mutationAccepted ? State::SaveFailed : State::Dirty) : m_state;
    parked.hasConflict = m_hasConflict;
    parked.mutationAccepted = m_mutationAccepted;
    parked.retainedServiceEdit = m_retainedServiceEdit;
    parked.statusError = m_statusError;
    m_parkedDrafts.insert(m_documentId, std::move(parked));
}

bool StoryboardTextDraft::restoreParkedDraft(const QString& documentId, const QJsonObject& resource) {
    const QJsonObject doc = resource.value(u"document").toObject();
    const bool isStoryboard = !documentId.isEmpty() && doc.value(u"shots").isArray();
    if (!isStoryboard || !m_parkedDrafts.contains(documentId)) {
        return false;
    }

    const ParkedDraft parked = m_parkedDrafts.take(documentId);
    m_documentId = documentId;
    m_baseDocument = parked.baseDocument;
    m_confirmedMarkdown = parked.confirmedMarkdown;
    m_submittedMarkdown = parked.submittedMarkdown;
    m_submittedDocument = parked.submittedDocument;
    m_draftGeneration = parked.draftGeneration;
    m_submittedGeneration = parked.submittedGeneration;
    m_hasConflict = parked.hasConflict;
    m_mutationAccepted = parked.mutationAccepted;
    m_serviceApplied = false;
    m_retainedServiceEdit = parked.retainedServiceEdit;
    m_statusError = parked.statusError;

    const bool unchangedBase = (doc == m_baseDocument);
    if (unchangedBase) {
        m_baseServiceRevision = m_workspace ? m_workspace->serviceRevision() : -1;
        m_baseLocalGeneration = m_workspace ? m_workspace->documentGeneration() : 0;
    } else {
        m_baseServiceRevision = parked.baseServiceRevision;
        m_baseLocalGeneration = parked.baseLocalGeneration;
        m_hasConflict = true;
        if (m_statusError.isEmpty()) {
            m_statusError = QStringLiteral("The storyboard changed since this draft was edited. Reload before applying.");
        }
    }

    const bool textChanged = m_markdown != parked.markdown;
    m_markdown = parked.markdown;
    m_bridge.confirmBaseline(m_confirmedMarkdown, m_baseDocument);
    m_bridge.setMarkdown(m_markdown);
    parseAgainstBase();

    State nextState = parked.state;
    if (m_hasConflict) {
        nextState = State::Conflict;
    } else if (hasBlockingWarnings()) {
        nextState = State::Invalid;
    } else if (nextState == State::SaveFailed) {
        nextState = State::SaveFailed;
    } else if (m_markdown != m_confirmedMarkdown || m_mutationAccepted) {
        nextState = State::Dirty;
    } else {
        nextState = State::Clean;
    }

    if (textChanged) {
        emit markdownChanged();
    }
    m_state = nextState;
    emit stateChanged();
    return true;
}

void StoryboardTextDraft::resetToWorkspace(const QJsonObject& resource) {
    const QString id = resource.value(u"id").toString();
    const QJsonObject doc = resource.value(u"document").toObject();
    const bool isStoryboard = !id.isEmpty() && doc.value(u"shots").isArray();

    m_documentId = isStoryboard ? id : QString{};
    if (!m_documentId.isEmpty()) {
        m_parkedDrafts.remove(m_documentId);
    }
    m_baseDocument = isStoryboard ? doc : QJsonObject{};
    m_baseServiceRevision = m_workspace ? m_workspace->serviceRevision() : -1;
    m_baseLocalGeneration = m_workspace ? m_workspace->documentGeneration() : 0;
    m_hasConflict = false;
    m_mutationAccepted = false;
    m_serviceApplied = false;
    m_retainedServiceEdit = false;
    m_statusError.clear();

    if (isStoryboard) {
        m_bridge.loadDocument(m_baseDocument.toVariantMap(), m_entities);
        m_confirmedMarkdown = m_bridge.markdown();
        m_parsedDocument = QJsonObject::fromVariantMap(m_bridge.parsedDocument().toMap());
        m_hasParsedDocument = true;
    } else {
        m_bridge.loadDocument({}, {});
        m_confirmedMarkdown.clear();
        m_parsedDocument = {};
        m_hasParsedDocument = false;
    }

    const bool textChanged = m_markdown != m_confirmedMarkdown;
    m_markdown = m_confirmedMarkdown;
    if (textChanged) {
        emit markdownChanged();
    }
    const State prevState = m_state;
    m_state = State::Clean;
    if (prevState != m_state || textChanged) {
        emit stateChanged();
    }
}

void StoryboardTextDraft::setEntities(const QVariantMap& entities) {
    if (m_entities == entities) {
        return;
    }
    m_entities = entities;
    if (m_documentId.isEmpty()) {
        return;
    }
    if (m_state == State::Clean && m_markdown == m_confirmedMarkdown) {
        resetToWorkspace(m_workspace ? m_workspace->activeResourceJson() : QJsonObject{});
    } else if (!busy()) {
        parseAgainstBase();
    }
}

void StoryboardTextDraft::setMarkdown(const QString& text) {
    if (m_markdown == text) {
        return;
    }
    m_markdown = text;
    ++m_draftGeneration;
    m_bridge.setMarkdown(text);

    if (m_state == State::SaveFailed) {
        // Keep m_mutationAccepted intact: editing text (even back to the last
        // persisted text) does not revert an accepted workspace mutation.
        m_statusError.clear();
    }

    emit markdownChanged();

    if (busy()) {
        // Keep Applying/Saving visible while in-flight; newer draftGeneration
        // guarantees completion will transition to Dirty rather than Clean.
        emit stateChanged();
        return;
    }
    if (m_hasConflict) {
        setState(State::Conflict);
        return;
    }
    if (m_markdown == m_confirmedMarkdown && !m_mutationAccepted) {
        m_statusError.clear();
        setState(State::Clean);
    } else {
        setState(State::Dirty);
    }
    emit stateChanged();
}

bool StoryboardTextDraft::parseAgainstBase() {
    const bool clean = m_bridge.parse(m_markdown, m_baseDocument.toVariantMap(), m_entities);
    m_parsedDocument = QJsonObject::fromVariantMap(m_bridge.parsedDocument().toMap());
    m_hasParsedDocument = true;
    return clean;
}

bool StoryboardTextDraft::parseNow() {
    const bool clean = parseAgainstBase();
    const bool blocking = hasBlockingWarnings();
    if (!busy()) {
        if (m_hasConflict) {
            setState(State::Conflict);
        } else if (blocking) {
            setState(State::Invalid);
        } else if (m_markdown != m_confirmedMarkdown || m_mutationAccepted) {
            if (m_state != State::SaveFailed) {
                setState(State::Dirty);
            }
        } else {
            setState(State::Clean);
        }
        emit stateChanged();
    }
    return clean;
}

bool StoryboardTextDraft::apply() {
    if (!m_workspace || m_documentId.isEmpty() || busy()) {
        return false;
    }

    parseAgainstBase();
    if (hasBlockingWarnings()) {
        setState(State::Invalid);
        emit stateChanged();
        return false;
    }

    const QJsonObject active = m_workspace->activeResourceJson();
    if (m_hasConflict || !isBaseCurrent(active)) {
        m_hasConflict = true;
        m_statusError = QStringLiteral("The storyboard changed since this draft was loaded. Reload before applying.");
        setState(State::Conflict);
        emit stateChanged();
        return false;
    }

    if (m_markdown == m_confirmedMarkdown && !m_mutationAccepted) {
        m_statusError.clear();
        setState(State::Clean);
        emit stateChanged();
        return true;
    }

    const quint64 submittedGen = m_draftGeneration;
    const QString submittedMd = m_markdown;
    const QJsonObject submittedDoc = m_parsedDocument;
    QJsonObject edited = active;
    edited.insert(QStringLiteral("document"), submittedDoc);

    m_submittedGeneration = submittedGen;
    m_submittedMarkdown = submittedMd;
    m_submittedDocument = submittedDoc;
    m_statusError.clear();

    if (m_workspace->serviceMode()) {
        m_serviceApplied = false;
        m_retainedServiceEdit = false;
        setState(State::Applying);
        const QPointer<StoryboardTextDraft> self(this);
        const bool queued = m_workspace->replaceResourceGuarded(
            edited, m_documentId, m_baseServiceRevision, m_baseLocalGeneration,
            [self, submittedGen, submittedMd, submittedDoc]() {
                if (!self || !self->m_workspace) {
                    return;
                }
                self->m_serviceApplied = true;
                self->m_confirmedMarkdown = submittedMd;
                self->m_baseDocument = self->m_workspace->activeResourceJson().value(u"document").toObject();
                self->m_baseServiceRevision = self->m_workspace->serviceRevision();
                self->m_hasConflict = false;
                self->m_mutationAccepted = false;
                self->m_statusError.clear();
                self->m_bridge.confirmBaseline(submittedMd, self->m_baseDocument);
                if (self->m_draftGeneration == submittedGen && self->m_markdown == self->m_confirmedMarkdown) {
                    self->setState(State::Clean);
                } else {
                    self->parseAgainstBase();
                    self->setState(self->hasBlockingWarnings() ? State::Invalid : State::Dirty);
                }
                emit self->stateChanged();
                emit self->documentApplied(submittedDoc.toVariantMap());
            });
        if (!queued) {
            if (m_workspace->serviceRevision() != m_baseServiceRevision) {
                m_hasConflict = true;
                m_statusError = QStringLiteral("The storyboard changed on the service before this edit was sent.");
                setState(State::Conflict);
            } else {
                m_statusError = m_workspace->error().isEmpty()
                    ? QStringLiteral("Could not send Markdown update to the document service.")
                    : m_workspace->error();
                setState(State::SaveFailed);
            }
            emit stateChanged();
            return false;
        }
        emit stateChanged();
        return true;
    }

    // Local / server controller mode: apply to workspace draft, then wait for save confirmation.
    m_saveHandledSync = false;
    setState(State::Applying);

    m_inLocalApply = true;
    const bool replaced = m_workspace->replaceResourceGuarded(
        edited, m_documentId, m_baseServiceRevision, m_baseLocalGeneration);
    m_inLocalApply = false;

    if (!replaced) {
        if (!isBaseCurrent(m_workspace->activeResourceJson())) {
            m_hasConflict = true;
            m_statusError = QStringLiteral("The storyboard changed before this edit could be applied.");
            setState(State::Conflict);
        } else {
            m_statusError = m_workspace->error().isEmpty()
                ? QStringLiteral("Could not apply Markdown changes.")
                : m_workspace->error();
            setState(State::SaveFailed);
        }
        emit stateChanged();
        return false;
    }

    m_baseDocument = submittedDoc;
    m_baseLocalGeneration = m_workspace->documentGeneration();

    // If the edit reverted the workspace back to the exact persisted baseline,
    // there is nothing left to save.
    if (!m_workspace->dirty()) {
        m_confirmedMarkdown = submittedMd;
        m_baseDocument = m_workspace->activeResourceJson().value(u"document").toObject();
        m_mutationAccepted = false;
        m_hasConflict = false;
        m_statusError.clear();
        m_bridge.confirmBaseline(submittedMd, m_baseDocument);
        if (m_draftGeneration == submittedGen && m_markdown == m_confirmedMarkdown) {
            setState(State::Clean);
        } else {
            parseAgainstBase();
            setState(hasBlockingWarnings() ? State::Invalid : State::Dirty);
        }
        emit stateChanged();
        emit documentApplied(submittedDoc.toVariantMap());
        return true;
    }

    m_mutationAccepted = true;
    setState(State::Saving);

    const bool saveStarted = m_workspace->save();
    if (m_saveHandledSync) {
        return m_state != State::SaveFailed && m_state != State::Conflict;
    }
    if (!saveStarted) {
        m_statusError = m_workspace->error().isEmpty()
            ? QStringLiteral("Save could not start. Your changes are kept in the workspace draft.")
            : m_workspace->error();
        setState(State::SaveFailed);
        emit stateChanged();
        return false;
    }

    emit stateChanged();
    return true;
}

bool StoryboardTextDraft::retrySave() {
    if (!canRetrySave()) {
        return false;
    }
    m_saveHandledSync = false;
    m_statusError.clear();
    setState(State::Saving);
    const bool started = m_workspace->save();
    if (m_saveHandledSync) {
        return m_state != State::SaveFailed && m_state != State::Conflict;
    }
    if (!started) {
        m_statusError = m_workspace->error().isEmpty()
            ? QStringLiteral("Retry save could not start.")
            : m_workspace->error();
        setState(State::SaveFailed);
        emit stateChanged();
        return false;
    }
    emit stateChanged();
    return true;
}

void StoryboardTextDraft::reloadFromWorkspace() {
    if (!m_workspace) {
        return;
    }
    if (m_retainedServiceEdit && m_workspace->serviceEditsRetained()) {
        m_workspace->discardRetainedServiceEdits();
    }
    m_retainedServiceEdit = false;
    resetToWorkspace(m_workspace->activeResourceJson());
}

void StoryboardTextDraft::discard() {
    if (!m_workspace) {
        return;
    }
    if (m_hasConflict || m_state == State::Conflict || m_state == State::SaveFailed || m_mutationAccepted) {
        reloadFromWorkspace();
        return;
    }
    const bool textChanged = m_markdown != m_confirmedMarkdown;
    m_markdown = m_confirmedMarkdown;
    m_bridge.reset();
    m_statusError.clear();
    if (textChanged) {
        emit markdownChanged();
    }
    setState(State::Clean);
    emit stateChanged();
}

int StoryboardTextDraft::lineOffsetForLine(int line) const {
    return m_bridge.lineOffsetForLine(line);
}

QVariant StoryboardTextDraft::diagnosticAt(int index) const {
    return m_bridge.diagnosticAt(index);
}

void StoryboardTextDraft::onWorkspaceResourceChanged() {
    if (!m_workspace || m_inLocalApply) {
        return;
    }
    const QJsonObject active = m_workspace->activeResourceJson();
    const QString activeId = active.value(u"id").toString();

    if (activeId != m_documentId) {
        parkActiveDraft();
        if (!restoreParkedDraft(activeId, active)) {
            resetToWorkspace(active);
        }
        return;
    }
    if (m_state == State::Applying || m_state == State::Saving) {
        return;
    }
    if (m_state == State::Clean && m_markdown == m_confirmedMarkdown && !m_mutationAccepted) {
        resetToWorkspace(active);
        return;
    }
    if (!isBaseCurrent(active)) {
        m_hasConflict = true;
        setState(State::Conflict);
        emit stateChanged();
    }
}

void StoryboardTextDraft::onWorkspaceChanged() {
    if (!m_workspace) {
        return;
    }
    if (m_state == State::Applying && m_workspace->serviceMode() && !m_serviceApplied) {
        if (m_workspace->serviceEditsRetained()) {
            m_retainedServiceEdit = true;
            m_hasConflict = true;
            m_statusError = m_workspace->error().isEmpty()
                ? QStringLiteral("The storyboard changed while this edit was queued.")
                : m_workspace->error();
            setState(State::Conflict);
            emit stateChanged();
            return;
        }
        if (!m_workspace->servicePending()) {
            if (m_workspace->serviceRevision() != m_baseServiceRevision) {
                m_hasConflict = true;
                m_statusError = m_workspace->error().isEmpty()
                    ? QStringLiteral("The storyboard changed on the service.")
                    : m_workspace->error();
                setState(State::Conflict);
            } else {
                m_statusError = m_workspace->error().isEmpty()
                    ? QStringLiteral("The document service rejected this edit.")
                    : m_workspace->error();
                setState(State::SaveFailed);
            }
            emit stateChanged();
        }
    }
}

void StoryboardTextDraft::onWorkspaceSaveFinished(bool ok, const QString& error) {
    if (m_state != State::Saving) {
        return;
    }
    m_saveHandledSync = true;
    if (ok) {
        m_confirmedMarkdown = m_submittedMarkdown;
        m_baseDocument = m_workspace ? m_workspace->activeResourceJson().value(u"document").toObject() : m_submittedDocument;
        m_baseLocalGeneration = m_workspace ? m_workspace->documentGeneration() : m_baseLocalGeneration;
        m_mutationAccepted = false;
        m_hasConflict = false;
        m_statusError.clear();
        m_bridge.confirmBaseline(m_confirmedMarkdown, m_baseDocument);
        if (m_draftGeneration == m_submittedGeneration && m_markdown == m_confirmedMarkdown) {
            setState(State::Clean);
        } else {
            parseAgainstBase();
            setState(hasBlockingWarnings() ? State::Invalid : State::Dirty);
        }
        emit stateChanged();
        emit documentApplied(m_submittedDocument.toVariantMap());
    } else {
        if (m_workspace) {
            const QJsonObject activeDoc = m_workspace->activeResourceJson().value(u"document").toObject();
            if (activeDoc == m_submittedDocument) {
                m_baseDocument = activeDoc;
                m_baseLocalGeneration = m_workspace->documentGeneration();
            }
        }
        m_statusError = !error.isEmpty()
            ? error
            : (m_workspace && !m_workspace->error().isEmpty()
                ? m_workspace->error()
                : QStringLiteral("Save was not confirmed. Your draft is retained."));
        setState(State::SaveFailed);
        emit stateChanged();
    }
}
