#pragma once

#include <QObject>
#include <QString>
#include <QStringList>
#include <QVariantList>
#include <QVariantMap>
#include <cstdint>
#include <unordered_map>

namespace nodetool::game {

class EditorController;

// Thread affinity: Qt GUI thread only.
// Exposes all native game editor features as typed `ui_game_*` AI Assistant host tools
// with game_id scoping, drag-conflict guards, and async completion for viewport capture,
// 3D GPU picking, and isolated Luau diagnostics.
class GameChatHost final : public QObject {
  Q_OBJECT

public:
  explicit GameChatHost(EditorController &controller, QObject *parent = nullptr);
  ~GameChatHost() override;

  // Canonical game identifier for the open document: cloudGameId if set, else documentId,
  // else "native-local:<generation>" for unsaved local documents.
  QString gameId() const;

  // Validated resource-ID matcher: exact match or exact 12-character hex prefix of a 32-hex ID.
  static bool resourceIdMatches(const QString &full, const QString &input);

  // Returns the complete JSON-Schema tool manifest (all 26 `ui_game_*` tools).
  static QVariantList tools();

  // Returns true if `name` is one of the registered `ui_game_*` tools.
  static bool handles(const QString &name);

  // Builds the ChatSession hostContext payload (ui_context + surface system_prompt).
  QVariantMap hostContext() const;

  // Executes a `ui_game_*` tool. If the result contains `{"deferred": true}`, completion is
  // delivered later via `toolCompleted(callId, result, error)`.
  QVariantMap execute(const QString &name, const QVariantMap &args, const QString &callId = {});

signals:
  void contextChanged();
  void toolCompleted(const QString &callId, const QVariantMap &result, const QString &error);

private:
  struct PendingPickWait {
    QString callId;
    quint64 generation = 0;
  };

  struct PendingDiagnosticWait {
    QString callId;
    quint64 generation = 0;
  };

  QVariantMap mutationMeta() const;
  QVariantMap guardWritable(bool allowWhilePlaying = true) const;
  QString resolveTargetEntityId(const QVariantMap &args, QString &error,
                                bool requireSelectionIfOmitted = true) const;
  bool ensureEntitySelected(const QString &entityId, QString &error);
  QVariantList serializeScenes() const;
  QVariantList serializeHierarchyRows() const;
  QVariantList serializeScripts(bool includeSource) const;
  QVariantList serializeAssets(const QString &tabFilter, const QString &kindFilter,
                               const QString &searchText) const;
  QVariantMap serializeViewportState() const;
  QVariantMap serializeConsole(int limit, bool includeValidation) const;
  QVariantMap serializeProfiler(int maxSamples) const;
  QVariantMap serializeLayoutState() const;
  QVariantList serializeCommands(const QString &filter, bool enabledOnly) const;

  QVariantMap execGetState(const QVariantMap &args);
  QVariantMap execGetDocument(const QVariantMap &args);
  QVariantMap execDocumentIo(const QVariantMap &args, const QString &callId);
  QVariantMap execHistory(const QVariantMap &args);
  QVariantMap execTransact(const QVariantMap &args);
  QVariantMap execSettings(const QVariantMap &args);
  QVariantMap execScene(const QVariantMap &args);
  QVariantMap execHierarchy(const QVariantMap &args);
  QVariantMap execSelect(const QVariantMap &args);
  QVariantMap execInspectEntity(const QVariantMap &args);
  QVariantMap execEditEntity(const QVariantMap &args);
  QVariantMap execEditComponent(const QVariantMap &args);
  QVariantMap execParticles(const QVariantMap &args);
  QVariantMap execAnimationGraph(const QVariantMap &args);
  QVariantMap execScript(const QVariantMap &args);
  QVariantMap execScriptDiagnostic(const QVariantMap &args, const QString &callId);
  QVariantMap execAssets(const QVariantMap &args);
  QVariantMap execPlay(const QVariantMap &args);
  QVariantMap execViewport(const QVariantMap &args, const QString &callId);
  QVariantMap execCaptureViewport(const QVariantMap &args, const QString &callId);
  QVariantMap execConsole(const QVariantMap &args);
  QVariantMap execProfiler(const QVariantMap &args);
  QVariantMap execLayout(const QVariantMap &args);
  QVariantMap execListCommands(const QVariantMap &args);
  QVariantMap execRunCommand(const QVariantMap &args, const QString &callId);
  QVariantMap execShortcuts(const QVariantMap &args);

  QVariantMap captureViewportNow(const QString &target, int width, bool restoreOverlays,
                                 int savedOverlaysMask);
  void handlePickCompleted(quint64 requestId, const QString &entityId);
  void handleScriptDiagnosticChanged();
  void failPendingAsyncCalls(const QString &reason);

  EditorController &controller_;
  std::unordered_map<quint64, PendingPickWait> pendingPicks_;
  std::vector<PendingDiagnosticWait> pendingDiagnostics_;
};

} // namespace nodetool::game
