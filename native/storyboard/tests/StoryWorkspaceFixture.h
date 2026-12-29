#pragma once

// Reusable real-model fixture for storyboard QML integration tests (P3.2).
// Wires a real StoryWorkspace (with real StoryboardShotModel,
// StoryboardSceneModel, StoryboardTextDraft) to a deterministic controller
// supporting synchronous, deferred, failing, and externally mutated saves.
//
// Thread affinity: UI thread only.

#include "StoryWorkspace.h"

#include <QByteArray>
#include <QJsonObject>
#include <QObject>
#include <QString>
#include <QVariantMap>

namespace nt::storyboard::test {

class DeterministicStoryController final : public QObject {
    Q_OBJECT
    Q_PROPERTY(QVariantMap result READ result NOTIFY changed)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(QString error READ error NOTIFY changed)
public:
    explicit DeterministicStoryController(QJsonObject initial, QObject* parent = nullptr);

    QVariantMap result() const { return m_result.toVariantMap(); }
    QJsonObject resultJson() const { return m_result; }
    bool busy() const { return m_busy; }
    QString error() const { return m_error; }

    int saveStarts = 0;
    bool failNextSaveStart = false;
    bool deferSaves = false;
    QJsonObject pendingSave;

    Q_INVOKABLE QString draftScope() const { return m_scope; }
    Q_INVOKABLE QVariantList linkedResources() const { return {}; }
    Q_INVOKABLE bool saveStoryboard(const QJsonObject& edited, const QByteArray&);

    void finishDeferredSave(bool ok, const QString& errorMessage = {});
    void injectExternalUpdate(QJsonObject next);
    void reopenFromDisk();
    QByteArray persistedJsonBytes() const;

    static QJsonObject parseBoardJsonBytes(const QByteArray& bytes);

signals:
    void changed();

private:
    QString m_scope = QStringLiteral("test-scope");
    QJsonObject m_result;
    QJsonObject m_persisted;
    bool m_busy = false;
    QString m_error;
};

class StoryWorkspaceFixture final {
public:
    explicit StoryWorkspaceFixture(QJsonObject initialBoard);

    DeterministicStoryController& controller() { return m_controller; }
    StoryWorkspace& workspace() { return m_workspace; }

    static QJsonObject legacyWaterlineBoard();

private:
    DeterministicStoryController m_controller;
    StoryWorkspace m_workspace;
};

} // namespace nt::storyboard::test
