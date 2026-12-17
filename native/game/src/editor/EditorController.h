#pragma once
#include "AddableComponentModel.h"
#include "AnimationGraphModel.h"
#include "AssetBrowserModel.h"
#include "LogModel.h"
#include "EntityTreeModel.h"
#include "GameAppMenu.h"
#include "GameAssetThumbnailProvider.h"
#include "GameCommands.h"
#include "InspectorModel.h"
#include "MultiplayerPlayerModel.h"
#include "ParticleEmitterModel.h"
#include "ProfilerSampleModel.h"
#include "SceneListModel.h"
#include "ScriptListModel.h"
#include "core/Session.h"
#include "editor/host/EditorMultiplayerHost.h"
#include "editor/host/GameStore.h"
#include "editor/host/GameWorkspaceModel.h"
#include <nodetool/qt/receiver.h>
#include "player/JsonSaveHost.h"
#include "player/PlayerInput.h"
#include "render/GameViewport.h"
#include <QImage>
#include <QLocalServer>
#include <QLocalSocket>
#include <QObject>
#include <QProcessEnvironment>
#include <QPointer>
#include <QProcess>
#include <QQuaternion>
#include <QStringList>
#include <QTimer>
#include <QVariantList>
#include <QVariantMap>
#include <QVector3D>
#include <array>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <span>
#include <string_view>
#include <thread>
#include <unordered_map>
#include <variant>
#include <vector>

namespace nodetool::game {
class GameAssetStage;
// Thread affinity: Qt GUI thread only (playback_ worker communicates via playInput_ and
// FrameMailbox).
class EditorController final : public QObject {
  Q_OBJECT

  // Row-level list models
  Q_PROPERTY(nodetool::game::SceneListModel *sceneModel READ sceneModel CONSTANT)
  Q_PROPERTY(nodetool::game::EntityTreeModel *entityTreeModel READ entityTreeModel CONSTANT)
  Q_PROPERTY(nodetool::game::InspectorModel *inspectorModel READ inspectorModel CONSTANT)
  Q_PROPERTY(nodetool::game::AddableComponentModel *addableComponentModel READ addableComponentModel
                 CONSTANT)
  Q_PROPERTY(nodetool::game::ScriptListModel *scriptListModel READ scriptListModel CONSTANT)
  Q_PROPERTY(nodetool::game::AssetBrowserModel *assetBrowserModel READ assetBrowserModel CONSTANT)
  Q_PROPERTY(nodetool::logpanel::LogModel *consoleLogModel READ consoleLogModel CONSTANT)
  Q_PROPERTY(
      nodetool::game::ProfilerSampleModel *profilerSampleModel READ profilerSampleModel CONSTANT)
  Q_PROPERTY(nodetool::game::MultiplayerPlayerModel *multiplayerPlayerModel READ
                 multiplayerPlayerModel CONSTANT)
  Q_PROPERTY(
      nodetool::game::ParticleEmitterModel *particleEmitterModel READ particleEmitterModel CONSTANT)
  Q_PROPERTY(
      nodetool::game::AnimationGraphModel *animationGraphModel READ animationGraphModel CONSTANT)
  Q_PROPERTY(nodetool::commands::CommandRegistry *commandRegistry READ commandRegistry CONSTANT)
  Q_PROPERTY(nodetool::game::GameWorkspaceModel *workspace READ workspace CONSTANT)
  Q_PROPERTY(nodetool::game::GameAppMenu *appMenu READ appMenu CONSTANT)

  // Active scene and selection state
  Q_PROPERTY(QString activeSceneId READ activeSceneId WRITE selectScene NOTIFY activeSceneChanged)
  Q_PROPERTY(QString activeSceneName READ activeSceneName NOTIFY activeSceneChanged)
  Q_PROPERTY(
      QString activeSceneBackgroundColor READ activeSceneBackgroundColor NOTIFY activeSceneChanged)
  Q_PROPERTY(double activeSceneGravityX READ activeSceneGravityX NOTIFY activeSceneChanged)
  Q_PROPERTY(double activeSceneGravityY READ activeSceneGravityY NOTIFY activeSceneChanged)
  Q_PROPERTY(double activeSceneGravityZ READ activeSceneGravityZ NOTIFY activeSceneChanged)
  Q_PROPERTY(QString activeSceneEnvironmentPreset READ activeSceneEnvironmentPreset NOTIFY
                 activeSceneChanged)
  Q_PROPERTY(bool activeSceneFogEnabled READ activeSceneFogEnabled NOTIFY activeSceneChanged)
  Q_PROPERTY(QString activeSceneFogColor READ activeSceneFogColor NOTIFY activeSceneChanged)
  Q_PROPERTY(double activeSceneFogNear READ activeSceneFogNear NOTIFY activeSceneChanged)
  Q_PROPERTY(double activeSceneFogFar READ activeSceneFogFar NOTIFY activeSceneChanged)
  Q_PROPERTY(QString activeSceneAmbientColor READ activeSceneAmbientColor NOTIFY activeSceneChanged)
  Q_PROPERTY(
      double activeSceneAmbientIntensity READ activeSceneAmbientIntensity NOTIFY activeSceneChanged)

  Q_PROPERTY(QString selectedId READ selectedId WRITE select NOTIFY selectionChanged)
  Q_PROPERTY(QStringList selectedIds READ selectedIds NOTIFY selectionChanged)
  Q_PROPERTY(QString selectedName READ selectedName NOTIFY selectionChanged)
  Q_PROPERTY(QString selectedParentId READ selectedParentId NOTIFY selectionChanged)
  Q_PROPERTY(QStringList selectedEntityScripts READ selectedEntityScripts NOTIFY selectionChanged)
  Q_PROPERTY(int selectedCount READ selectedCount NOTIFY selectionChanged)
  Q_PROPERTY(bool hasSelection READ hasSelection NOTIFY selectionChanged)

  // Document and save state
  Q_PROPERTY(bool hasDocument READ hasDocument NOTIFY documentChanged)
  Q_PROPERTY(QString documentId READ documentId NOTIFY documentChanged)
  Q_PROPERTY(QString documentTitle READ documentTitle NOTIFY documentChanged)
  Q_PROPERTY(int documentSeed READ documentSeed NOTIFY documentChanged)
  Q_PROPERTY(double documentTickRate READ documentTickRate NOTIFY documentChanged)
  Q_PROPERTY(int documentWidth READ documentWidth NOTIFY documentChanged)
  Q_PROPERTY(int documentHeight READ documentHeight NOTIFY documentChanged)
  Q_PROPERTY(QStringList collisionLayerNames READ collisionLayerNames NOTIFY documentChanged)
  Q_PROPERTY(int entityCount READ entityCount NOTIFY documentChanged)
  Q_PROPERTY(qulonglong revision READ revision NOTIFY documentChanged)
  Q_PROPERTY(bool is2D READ is2D NOTIFY documentChanged)
  Q_PROPERTY(QString editEffect READ editEffect NOTIFY documentChanged)
  Q_PROPERTY(bool needsPlayRestart READ needsPlayRestart NOTIFY documentChanged)
  Q_PROPERTY(bool canUndo READ canUndo NOTIFY documentChanged)
  Q_PROPERTY(bool canRedo READ canRedo NOTIFY documentChanged)
  Q_PROPERTY(QString saveState READ saveState NOTIFY saveStateChanged)
  Q_PROPERTY(QString path READ path NOTIFY saveStateChanged)
  Q_PROPERTY(bool dirty READ dirty NOTIFY saveStateChanged)
  Q_PROPERTY(bool saving READ saving NOTIFY saveStateChanged)
  Q_PROPERTY(QString diagnostic READ diagnostic NOTIFY diagnosticChanged)
  // Why the store refuses every save (A6c), for the notices bar. Empty when writable.
  Q_PROPERTY(QString readOnlyNotice READ readOnlyNotice NOTIFY storageChanged)

  // Isolated script diagnostic runner
  Q_PROPERTY(
      bool scriptDiagnosticRunning READ scriptDiagnosticRunning NOTIFY scriptDiagnosticChanged)
  Q_PROPERTY(
      QString scriptDiagnosticSummary READ scriptDiagnosticSummary NOTIFY scriptDiagnosticChanged)
  Q_PROPERTY(
      QString scriptDiagnosticError READ scriptDiagnosticError NOTIFY scriptDiagnosticChanged)

  // Playback and viewport telemetry
  Q_PROPERTY(bool playing READ playing NOTIFY playbackChanged)
  Q_PROPERTY(bool paused READ paused NOTIFY playbackChanged)
  Q_PROPERTY(QString pausedRuntimeSummary READ pausedRuntimeSummary NOTIFY playbackChanged)
  Q_PROPERTY(qulonglong currentTick READ currentTick NOTIFY playbackChanged)
  Q_PROPERTY(double currentScore READ currentScore NOTIFY playbackChanged)
  Q_PROPERTY(QString renderBackend READ renderBackend NOTIFY playbackChanged)
  Q_PROPERTY(double renderCpuMs READ renderCpuMs NOTIFY playbackChanged)
  Q_PROPERTY(double gpuFrameMs READ gpuFrameMs NOTIFY playbackChanged)
  Q_PROPERTY(bool gpuTimestampsSupported READ gpuTimestampsSupported NOTIFY playbackChanged)

  // Optional capabilities, host-injected assistant, and server connection config
  Q_PROPERTY(bool externalPlayerAvailable READ externalPlayerAvailable CONSTANT)
  Q_PROPERTY(bool hasMediaPlayer READ hasMediaPlayer CONSTANT)
  Q_PROPERTY(bool hasChat READ hasChat CONSTANT)
  Q_PROPERTY(QObject *assistantSession READ assistantSession WRITE setAssistantSession NOTIFY
                 assistantSessionChanged)
  Q_PROPERTY(QString serverUrl READ serverUrl WRITE setServerUrl NOTIFY serverConfigChanged)
  Q_PROPERTY(QString cloudGameId READ cloudGameId WRITE setCloudGameId NOTIFY serverConfigChanged)

  // Local multiplayer host & live network diagnostics (per-property NOTIFY signals so 62.5 Hz
  // telemetry updates do not invalidate unrelated QML bindings)
  Q_PROPERTY(bool multiplayerRunning READ multiplayerRunning NOTIFY multiplayerRunningChanged)
  Q_PROPERTY(int multiplayerPlayerCount READ multiplayerPlayerCount NOTIFY
                 multiplayerPlayerCountChanged)
  Q_PROPERTY(int multiplayerConnectedPlayers READ multiplayerConnectedPlayers NOTIFY
                 multiplayerConnectedPlayersChanged)
  Q_PROPERTY(int multiplayerPort READ multiplayerPort NOTIFY multiplayerPortChanged)
  Q_PROPERTY(qulonglong multiplayerAuthoritativeTick READ multiplayerAuthoritativeTick NOTIFY
                 multiplayerAuthoritativeTickChanged)
  Q_PROPERTY(double multiplayerAvgRttMs READ multiplayerAvgRttMs NOTIFY multiplayerAvgRttMsChanged)
  Q_PROPERTY(double multiplayerDownstreamKibPerSec READ multiplayerDownstreamKibPerSec NOTIFY
                 multiplayerDownstreamKibPerSecChanged)
  Q_PROPERTY(double multiplayerCorrectionMeters READ multiplayerCorrectionMeters NOTIFY
                 multiplayerCorrectionMetersChanged)
  Q_PROPERTY(double multiplayerMaxCorrectionMeters READ multiplayerMaxCorrectionMeters NOTIFY
                 multiplayerMaxCorrectionMetersChanged)
  Q_PROPERTY(QString multiplayerError READ multiplayerError NOTIFY multiplayerErrorChanged)
  Q_PROPERTY(QString multiplayerImpairmentProfile READ multiplayerImpairmentProfile WRITE
                 setMultiplayerImpairmentProfile NOTIFY multiplayerImpairmentProfileChanged)
  Q_PROPERTY(
      QStringList multiplayerImpairmentProfiles READ multiplayerImpairmentProfiles CONSTANT)

  // Authored document multiplayer & touch control settings
  Q_PROPERTY(bool multiplayerEnabled READ multiplayerEnabled NOTIFY documentChanged)
  Q_PROPERTY(int multiplayerMaxPlayers READ multiplayerMaxPlayers NOTIFY documentChanged)
  Q_PROPERTY(int multiplayerSnapshotRate READ multiplayerSnapshotRate NOTIFY documentChanged)
  Q_PROPERTY(double multiplayerReconnectGraceSeconds READ multiplayerReconnectGraceSeconds NOTIFY
                 documentChanged)
  Q_PROPERTY(QString multiplayerEndpoint READ multiplayerEndpoint NOTIFY documentChanged)
  Q_PROPERTY(bool touchControlsEnabled READ touchControlsEnabled NOTIFY documentChanged)
  Q_PROPERTY(QString touchControlsLayout READ touchControlsLayout NOTIFY documentChanged)
  Q_PROPERTY(double touchControlsDeadzone READ touchControlsDeadzone NOTIFY documentChanged)
  Q_PROPERTY(
      double touchControlsLookSensitivity READ touchControlsLookSensitivity NOTIFY documentChanged)

  // Non-authored viewport and camera settings (outside undo)
  Q_PROPERTY(QString transformTool READ transformTool WRITE setTransformTool NOTIFY
                 viewportSettingsChanged)
  Q_PROPERTY(QString coordinateSpace READ coordinateSpace WRITE setCoordinateSpace NOTIFY
                 viewportSettingsChanged)
  Q_PROPERTY(bool snapEnabled READ snapEnabled WRITE setSnapEnabled NOTIFY viewportSettingsChanged)
  Q_PROPERTY(double snapMove READ snapMove WRITE setSnapMove NOTIFY viewportSettingsChanged)
  Q_PROPERTY(double snapRotate READ snapRotate WRITE setSnapRotate NOTIFY viewportSettingsChanged)
  Q_PROPERTY(double snapScale READ snapScale WRITE setSnapScale NOTIFY viewportSettingsChanged)
  Q_PROPERTY(QString pivotMode READ pivotMode WRITE setPivotMode NOTIFY viewportSettingsChanged)
  Q_PROPERTY(bool flyCamera READ flyCamera WRITE setFlyCamera NOTIFY viewportSettingsChanged)
  Q_PROPERTY(
      bool orthographic READ orthographic WRITE setOrthographic NOTIFY viewportSettingsChanged)
  Q_PROPERTY(
      int overlaysMask READ overlaysMask WRITE setOverlaysMask NOTIFY viewportSettingsChanged)
  Q_PROPERTY(int hoveredGizmoAxis READ hoveredGizmoAxis WRITE setHoveredGizmoAxis NOTIFY
                 viewportSettingsChanged)
  Q_PROPERTY(
      int activeDragAxis READ activeDragAxis WRITE setActiveDragAxis NOTIFY viewportSettingsChanged)

public:
  // One asset load: built on the stage lane, applied on the UI thread. The
  // caches are immutable and shared with GameViewport across threads.
  struct AssetResult {
    std::shared_ptr<const RenderModels> models;
    std::shared_ptr<const RenderImages> images;
    std::shared_ptr<const RenderFonts> fonts;
    QString error;
    // Read on the lane. applyAssets registers them on the GUI thread.
    HudFontBytes fontBytes;
  };

  explicit EditorController(QObject *parent = nullptr);
  ~EditorController() override;
  void openDocumentTyped(schema::NativeGameDocument document, QString path = {});
  // Replaces the file store and stage with host-mode ones (A4). Call before
  // the first open. A null stage keeps the current one.
  void useStorage(std::unique_ptr<GameStore> store, std::unique_ptr<GameAssetStage> stage = {});
  GameStore *store() const { return store_.get(); }
  GameAssetStage *assetStage() const { return stage_.get(); }
  void openDocument(Json document, QString path = {});
  const schema::NativeGameDocument &typedDocument() const;
  // True when the current document's asset load delivered its result.
  bool assetsLoaded() const { return images_ != nullptr && fonts_ != nullptr; }
  int loadedFontCount() const;
  Json document() const;

  // Row-level models
  SceneListModel *sceneModel() noexcept { return &sceneModel_; }
  EntityTreeModel *entityTreeModel() noexcept { return &entityTreeModel_; }
  InspectorModel *inspectorModel() noexcept { return &inspectorModel_; }
  AddableComponentModel *addableComponentModel() noexcept { return &addableComponentModel_; }
  ScriptListModel *scriptListModel() noexcept { return &scriptListModel_; }
  AssetBrowserModel *assetBrowserModel() noexcept { return &assetBrowserModel_; }
  logpanel::LogModel *consoleLogModel() noexcept { return &consoleLogModel_; }
  ProfilerSampleModel *profilerSampleModel() noexcept { return &profilerSampleModel_; }
  MultiplayerPlayerModel *multiplayerPlayerModel() noexcept { return &multiplayerPlayerModel_; }
  ParticleEmitterModel *particleEmitterModel() noexcept { return &particleEmitterModel_; }
  AnimationGraphModel *animationGraphModel() noexcept { return &animationGraphModel_; }
  commands::CommandRegistry *commandRegistry() noexcept { return &commandRegistry_; }
  GameWorkspaceModel *workspace() noexcept { return &workspace_; }
  GameAppMenu *appMenu() noexcept { return &appMenu_; }
  std::unique_ptr<GameAssetThumbnailProvider> createThumbnailProvider() const;

  // Legacy QVariant accessors
  QVariantList entities() const;
  QVariantList assets() const;
  QVariantList scripts() const;
  QVariantList selectedFields() const;
  QVariantList selectedComponents() const;
  QVariantList addableComponents() const;
  QVariantMap selection() const;

  // Active scene & selection scalars
  QString activeSceneId() const { return activeSceneId_; }
  QString activeSceneName() const;
  QString activeSceneBackgroundColor() const;
  double activeSceneGravityX() const;
  double activeSceneGravityY() const;
  double activeSceneGravityZ() const;
  QString activeSceneEnvironmentPreset() const;
  bool activeSceneFogEnabled() const;
  QString activeSceneFogColor() const;
  double activeSceneFogNear() const;
  double activeSceneFogFar() const;
  QString activeSceneAmbientColor() const;
  double activeSceneAmbientIntensity() const;

  QString selectedId() const { return selected_; }
  QStringList selectedIds() const { return selectedIds_; }
  QString selectedName() const;
  QString selectedParentId() const;
  QStringList selectedEntityScripts() const;
  int selectedCount() const { return static_cast<int>(selectedIds_.size()); }
  bool hasSelection() const { return !selectedIds_.isEmpty(); }

  // Document & save scalars
  QString documentId() const;
  QString documentTitle() const;
  int documentSeed() const noexcept { return documentSeed_; }
  double documentTickRate() const noexcept { return documentTickRate_; }
  int documentWidth() const;
  int documentHeight() const;
  QStringList collisionLayerNames() const;
  int entityCount() const;
  QString diagnostic() const { return diagnostic_; }
  QString readOnlyNotice() const;
  QString saveState() const;
  QString path() const { return path_; }
  qulonglong revision() const;
  bool is2D() const {
    return document_ && std::holds_alternative<schema::NativeGame2dDocument>(document_->typed());
  }
  bool dirty() const { return dirty_; }
  bool saving() const { return saving_; }
  QString editEffect() const { return editEffect_; }
  bool needsPlayRestart() const;
  bool canUndo() const;
  bool canRedo() const;

  // Isolated script diagnostic runner scalars
  bool scriptDiagnosticRunning() const noexcept { return scriptDiagnosticRunning_; }
  QString scriptDiagnosticSummary() const { return scriptDiagnosticSummary_; }
  QString scriptDiagnosticError() const { return scriptDiagnosticError_; }

  // Playback & telemetry scalars
  bool playing() const { return bool(session_); }
  bool paused() const { return bool(session_) && !advancing_.load(); }
  QString pausedRuntimeSummary() const;
  qulonglong currentTick() const;
  double currentScore() const;
  QString renderBackend() const;
  double renderCpuMs() const;
  double gpuFrameMs() const;
  bool gpuTimestampsSupported() const;

  // Capabilities, assistant session & server config
  bool externalPlayerAvailable() const;
  QString resolveExternalPlayerExecutable() const;
  // `parent` without NODETOOL_TOKEN, SECRETS_MASTER_KEY and the provider keys
  // (the known secret names and any *_API_KEY, *_API_TOKEN, *_SECRET,
  // *_KEY_ID or *_KEY_SECRET name). The external player gets this
  // environment. Pure function.
  static QProcessEnvironment externalPlayerEnvironment(const QProcessEnvironment &parent);
  QString prepareExternalPlayerDocument();
  bool hasMediaPlayer() const noexcept {
#ifdef GAME_EDITOR_HAS_MEDIA_PLAYER
    return true;
#else
    return false;
#endif
  }
  bool hasChat() const noexcept {
#ifdef GAME_EDITOR_HAS_CHAT
    return true;
#else
    return false;
#endif
  }
  QObject *assistantSession() const noexcept { return assistantSession_.data(); }
  void setAssistantSession(QObject *session);
  QString serverUrl() const { return serverUrl_; }
  void setServerUrl(const QString &url);
  QString cloudGameId() const { return cloudGameId_; }
  void setCloudGameId(const QString &gameId);

  // Local multiplayer host & diagnostics accessors
  EditorMultiplayerHost *multiplayerHost() noexcept { return multiplayerHost_.get(); }
  const EditorMultiplayerHost *multiplayerHost() const noexcept { return multiplayerHost_.get(); }
  void setMultiplayerServerExecutable(const QString &path) { multiplayerServerExecutable_ = path; }
  bool multiplayerRunning() const;
  int multiplayerPlayerCount() const;
  int multiplayerConnectedPlayers() const;
  int multiplayerPort() const;
  qulonglong multiplayerAuthoritativeTick() const;
  double multiplayerAvgRttMs() const;
  double multiplayerDownstreamKibPerSec() const;
  double multiplayerCorrectionMeters() const;
  double multiplayerMaxCorrectionMeters() const;
  QString multiplayerError() const;
  QString multiplayerImpairmentProfile() const;
  void setMultiplayerImpairmentProfile(const QString &profile);
  QStringList multiplayerImpairmentProfiles() const;

  // Authored document multiplayer & touch controls accessors
  bool multiplayerEnabled() const;
  int multiplayerMaxPlayers() const;
  int multiplayerSnapshotRate() const;
  double multiplayerReconnectGraceSeconds() const;
  QString multiplayerEndpoint() const;
  bool touchControlsEnabled() const;
  QString touchControlsLayout() const;
  double touchControlsDeadzone() const;
  double touchControlsLookSensitivity() const;

  // Viewport settings
  QString transformTool() const { return transformTool_; }
  void setTransformTool(const QString &tool);
  QString coordinateSpace() const { return coordinateSpace_; }
  void setCoordinateSpace(const QString &space);
  bool snapEnabled() const { return snapEnabled_; }
  void setSnapEnabled(bool enabled);
  double snapMove() const { return snapMove_; }
  void setSnapMove(double value);
  double snapRotate() const { return snapRotate_; }
  void setSnapRotate(double value);
  double snapScale() const { return snapScale_; }
  void setSnapScale(double value);
  QString pivotMode() const { return pivotMode_; }
  void setPivotMode(const QString &mode);
  bool flyCamera() const { return flyCamera_; }
  void setFlyCamera(bool enabled);
  bool orthographic() const { return orthographic_; }
  void setOrthographic(bool enabled);
  int overlaysMask() const { return overlaysMask_; }
  void setOverlaysMask(int mask);
  int hoveredGizmoAxis() const noexcept { return hoveredGizmoAxis_; }
  void setHoveredGizmoAxis(int axis);
  int activeDragAxis() const noexcept { return activeDragAxis_; }
  void setActiveDragAxis(int axis);

  std::shared_ptr<FrameMailbox> mailbox() const { return mailbox_; }
  GameViewport *viewport() const noexcept { return viewport_.data(); }
  bool hasDocument() const noexcept { return bool(document_); }
  bool isDragging() const noexcept { return drag_.has_value() || activeDragAxis_ != 0; }
  quint64 documentGeneration() const noexcept { return documentGeneration_; }
  // Read-only counters for deterministic performance and publication regression tests.
  [[nodiscard]] std::uint64_t previewPrefabRebuildCount() const noexcept {
    return previewPrefabRebuildCount_;
  }
  [[nodiscard]] std::uint64_t previewHierarchyRebuildCount() const noexcept {
    return previewHierarchyRebuildCount_;
  }
  [[nodiscard]] std::uint64_t previewDragSkipCount() const noexcept {
    return previewDragSkipCount_;
  }
  [[nodiscard]] std::uint64_t publishedDocSnapshotBuilds() const noexcept {
    return publishedDocSnapshotBuilds_;
  }
  Q_INVOKABLE void attachViewport(GameViewport *viewport);
  Q_INVOKABLE void registerShellBridge(QObject *shellRoot, QObject *dockStore);
  QObject *shellRoot() const noexcept { return shellRoot_.data(); }
  QObject *dockStore() const noexcept { return dockStore_.data(); }
  void setOffscreenGrabber(std::function<QImage()> grabber);
  QImage grabEditorWindowImage() const;
  static std::span<const std::string_view> supportedRpcOperations() noexcept;
  Json dispatch(const Json &request);
  // Answers every RPC operation, `save` when its write lands (game-editor-migration
  // D9). `done` runs on the UI thread, at once for every other operation.
  using RpcDone = std::function<void(const Json *result, const Error *error)>;
  void dispatch(const Json &request, RpcDone done);
  bool listen(const QString &name);

  // Document & scene actions
  // open, save and discardDraft are asynchronous (game-editor-migration A1c).
  // The bool result says whether the request started. The outcome arrives in
  // openFinished or saveFinished, and in `done`, on the UI thread. A save
  // made while a save runs waits for it.
  Q_INVOKABLE bool open(const QString &path, bool recover = true);
  Q_INVOKABLE bool save(const QString &path = {});
  Q_INVOKABLE void newDocument(bool is2D = false);
  Q_INVOKABLE QString addScene(const QString &name = {});
  void open(const QString &path, bool recover, std::function<void(bool)> done);
  void save(const QString &path, std::function<void(bool)> done);
  void discardDraft(std::function<void(bool)> done);
  // Copies the draft that the last open kept as a conflict to `path`.
  void exportConflictDraft(const QString &path, std::function<void(bool)> done);
  Q_INVOKABLE bool exportConflictDraft(const QString &path);
  Q_INVOKABLE void selectScene(const QString &sceneId);

  // Selection, clipboard, hierarchy & preset actions
  Q_INVOKABLE void select(const QString &id);
  Q_INVOKABLE void selectAdditive(const QString &id);
  Q_INVOKABLE void selectAll();
  Q_INVOKABLE void clearSelection();
  Q_INVOKABLE bool copySelection();
  Q_INVOKABLE bool pasteSelection();
  Q_INVOKABLE bool duplicateSelection();
  Q_INVOKABLE bool deleteSelection();
  Q_INVOKABLE bool reparentEntity(const QString &entityId, const QString &newParentId);
  Q_INVOKABLE QString addEntityPreset(const QString &preset);

  // Viewport picking & camera actions
  Q_INVOKABLE void pickViewport(double x, double y, bool additive = false);
  quint64 pickViewportAsync(double x, double y, bool additive = false);
  Q_INVOKABLE void frameSelection();
  Q_INVOKABLE void alignSelectionToGround();
  Q_INVOKABLE void setCameraPreset(const QString &preset);
  Q_INVOKABLE void navigateCamera(double x, double y, double z);
  Q_INVOKABLE void panViewport(double pixelDx, double pixelDy, double viewportWidth,
                               double viewportHeight);
  Q_INVOKABLE void zoomViewport(double zoomDelta);

  // Entity, component & rotation editing
  Q_INVOKABLE bool editEntity(const QString &json);
  Q_INVOKABLE bool editEntityField(const QString &path, const QVariant &value);
  Q_INVOKABLE bool addComponent(const QString &componentKey, const QString &variantOption = {},
                                const QVariantMap &initParams = {});
  Q_INVOKABLE bool removeComponent(const QString &componentKey);
  Q_INVOKABLE bool editComponentField(const QString &componentKey, const QString &fieldPath,
                                      const QVariant &value);
  Q_INVOKABLE bool addParticleEmitter(const QString &preset = QStringLiteral("sparks"));
  Q_INVOKABLE bool removeParticleEmitter(const QString &emitterId);
  Q_INVOKABLE bool applyParticlePreset(const QString &emitterId, const QString &preset);
  Q_INVOKABLE bool editParticleEmitterField(const QString &emitterId, const QString &field,
                                            const QVariant &value);
  Q_INVOKABLE bool ensureAnimator3D(const QString &entityId = {});
  Q_INVOKABLE bool addAnimationState(const QString &stateName, const QString &gltfClipName);
  Q_INVOKABLE bool updateAnimationState(const QString &oldStateName, const QString &newStateName,
                                        const QString &gltfClipName);
  Q_INVOKABLE bool removeAnimationState(const QString &stateName);
  Q_INVOKABLE bool setAnimatorInitialClip(const QString &stateName);
  Q_INVOKABLE bool setAnimatorPlaybackRate(double rate);
  Q_INVOKABLE bool setAnimatorLoop(bool loop);
  Q_INVOKABLE QVector3D quaternionToEulerDegrees(double x, double y, double z, double w) const;
  Q_INVOKABLE QQuaternion eulerDegreesToQuaternion(double pitch, double yaw, double roll) const;
  Q_INVOKABLE bool setEntityRotationEuler(double pitch, double yaw, double roll);
  Q_INVOKABLE bool editScript(const QString &id, const QString &source,
                              const QString &language = {});
  Q_INVOKABLE bool createScript(const QString &scriptId, const QString &initialSource = {},
                                const QString &language = QStringLiteral("luau"));
  Q_INVOKABLE bool deleteScript(const QString &scriptId);
  Q_INVOKABLE bool addBehaviorScript(const QString &entityId, const QString &scriptId);
  Q_INVOKABLE bool removeBehaviorScript(const QString &entityId, const QString &scriptId);
  Q_INVOKABLE bool moveBehaviorScript(const QString &entityId, int fromIndex, int toIndex);
  Q_INVOKABLE bool isScriptAttachedToSelected(const QString &scriptId) const;
  Q_INVOKABLE void jumpToEntity(const QString &sceneId, const QString &entityId);
  // Jumps to the entity that a console targetId names (see ConsoleTarget.h).
  Q_INVOKABLE void jumpToConsoleTarget(const QString &targetId);

  // Scene, world, document settings & collision matrix
  Q_INVOKABLE bool editDocumentSetting(const QString &key, const QVariant &value);
  Q_INVOKABLE bool editSceneSetting(const QString &key, const QVariant &value);
  Q_INVOKABLE bool applyEnvironmentPreset(const QString &preset);
  Q_INVOKABLE bool collisionMaskBit(int layerA, int layerB) const;
  Q_INVOKABLE bool setCollisionMaskBit(int layerA, int layerB, bool enabled);

  // Isolated script diagnostic runner
  Q_INVOKABLE bool runScriptDiagnostic(int seconds = 10);
  Q_INVOKABLE void cancelScriptDiagnostic();

  Q_INVOKABLE bool transact(const QString &operations, qulonglong expectedRevision);
  Q_INVOKABLE bool undo();
  Q_INVOKABLE bool redo();

  // Transform drag gestures
  Q_INVOKABLE bool beginDrag(const QString &mode);
  Q_INVOKABLE void previewDrag(double x, double y, double z, double snap);
  Q_INVOKABLE bool endDrag();
  Q_INVOKABLE void cancelDrag();

  // Playback controls
  Q_INVOKABLE bool start();
  Q_INVOKABLE void stop();
  Q_INVOKABLE bool step();
  Q_INVOKABLE bool togglePlayPause();
  Q_INVOKABLE void pause();
  Q_INVOKABLE bool resumePlay();
  Q_INVOKABLE bool restartPlay();
  Q_INVOKABLE bool savePlayState();
  Q_INVOKABLE bool loadPlayState();
  Q_INVOKABLE bool applySimulation();
  Q_INVOKABLE bool launchExternalPlayer();
  Q_INVOKABLE bool launchLocalMultiplayer(int playerCount = 2);
  Q_INVOKABLE void stopLocalMultiplayer();

  // Inspection & runtime input
  Q_INVOKABLE QString documentJson() const;
  Q_INVOKABLE QString selectedJson() const;
  Q_INVOKABLE QString source(const QString &id) const;
  Q_INVOKABLE QString classify(const QString &operations) const;
  Q_INVOKABLE void setAction(const QString &action, bool active);
  Q_INVOKABLE void clearPlayInputs();
  Q_INVOKABLE bool discardDraft();
  // The close dialog's actions. Each emits closeReady once its own save or
  // discard finished, with whether the window may close.
  Q_INVOKABLE bool saveThenClose();
  Q_INVOKABLE bool discardThenClose();
  // Emits idleForClose once no save runs or waits, so a close can proceed.
  Q_INVOKABLE void requestCloseWhenIdle();

signals:
  void changed();
  void documentChanged();
  void activeSceneChanged();
  void selectionChanged();
  void playbackChanged();
  void saveStateChanged();
  void openFinished(bool ok);
  void saveFinished(bool ok);
  void closeReady(bool ok);
  void idleForClose();
  void diagnosticChanged();
  void storageChanged();
  void viewportSettingsChanged();
  void cameraChanged();
  void scriptDiagnosticChanged();
  void assistantSessionChanged();
  void serverConfigChanged();
  void multiplayerRunningChanged();
  void multiplayerPlayerCountChanged();
  void multiplayerConnectedPlayersChanged();
  void multiplayerPortChanged();
  void multiplayerAuthoritativeTickChanged();
  void multiplayerAvgRttMsChanged();
  void multiplayerDownstreamKibPerSecChanged();
  void multiplayerCorrectionMetersChanged();
  void multiplayerMaxCorrectionMetersChanged();
  void multiplayerErrorChanged();
  void multiplayerImpairmentProfileChanged();
  void pickCompleted(quint64 requestId, const QString &entityId);
  void shellBridgeChanged();

private:
  using AuthoredEntity = std::variant<schema::NativeGameEntity, schema::NativeGame2dEntity>;
  using EditorCamera = std::variant<schema::NativeGameFixedCamera, schema::NativeFrame2DCamera>;
  struct Drag {
    std::uint64_t revision;
    QString mode;
    AuthoredEntity entity;
    AuthoredEntity preview;
  };
  struct PendingPick {
    quint64 requestId = 0;
    QString sceneId;
    qulonglong revision = 0;
    bool additive = false;
  };
  struct PendingRuntimeLog {
    QString level;
    QString source;
    QString message;
    QString sceneId;
    QString entityId;
    QString entityName;
    qint64 tick = -1;
  };

  SceneListModel sceneModel_;
  EntityTreeModel entityTreeModel_;
  InspectorModel inspectorModel_;
  AddableComponentModel addableComponentModel_;
  ScriptListModel scriptListModel_;
  AssetBrowserModel assetBrowserModel_;
  logpanel::LogModel consoleLogModel_;
  ProfilerSampleModel profilerSampleModel_;
  MultiplayerPlayerModel multiplayerPlayerModel_;
  ParticleEmitterModel particleEmitterModel_;
  AnimationGraphModel animationGraphModel_;
  commands::CommandRegistry commandRegistry_{QString::fromLatin1(kGameShortcutsSettingsGroup)};
  // Shared with QQmlEngine-owned GameAssetThumbnailProvider instances.
  std::shared_ptr<AssetPathStore> thumbnailPathStore_ = std::make_shared<AssetPathStore>();

  std::unique_ptr<Document> document_;
  std::unique_ptr<Session> session_;
  std::optional<SessionSnapshot> savedPlaySnapshot_;
  std::optional<Drag> drag_;
  QString activeSceneId_;
  QString selected_, diagnostic_, path_, editEffect_;
  QStringList selectedIds_;
  std::vector<AuthoredEntity> clipboard_;
  bool clipboardIs2D_ = false;
  bool dirty_ = false;
  // Advances on every edit, undo and redo. A reload that started before an
  // edit must not replace the edited document.
  quint64 editGeneration_ = 0;
  // Advances only on edits that affect rendered presentation (excludes
  // verified metadata-only edits such as setTitle; R3-13).
  quint64 renderContentGeneration_ = 0;
  // A reload found an external change, but the user edited first. The
  // document no longer matches the store's base, so a save is a conflict.
  bool staleBase_ = false;
  std::size_t undoDepth_ = 0;
  std::size_t redoDepth_ = 0;

  // Non-authored viewport settings
  QString transformTool_ = QStringLiteral("translate");
  QString coordinateSpace_ = QStringLiteral("world");
  bool snapEnabled_ = false;
  double snapMove_ = 0.25;
  double snapRotate_ = 15.0;
  double snapScale_ = 0.25;
  QString pivotMode_ = QStringLiteral("center");
  bool flyCamera_ = false;
  bool orthographic_ = false;
  int overlaysMask_ = static_cast<int>(OverlayGrid | OverlaySelection | OverlayGizmo);
  int hoveredGizmoAxis_ = 0;
  int activeDragAxis_ = 0;

  // Tagged async 3D pick tracking (bounded)
  quint64 pickRequestSeq_ = 0;
  std::deque<PendingPick> pendingPicks_;

  // Telemetry change detection for 60Hz timer
  qulonglong lastObservedTick_ = 0;
  double lastObservedScore_ = 0.0;
  double lastObservedCpuMs_ = 0.0;
  double lastObservedGpuMs_ = 0.0;
  std::optional<std::chrono::steady_clock::time_point> lastProfilerSampleTime_;
  // Guards latestTimings_, pendingRuntimeLogs_, and workerPlaybackFailure_ across
  // playback_ and GUI threads.
  mutable std::mutex telemetryMutex_;
  TickTimings latestTimings_;
  std::deque<PendingRuntimeLog> pendingRuntimeLogs_;
  struct PlaybackFailureState {
    std::uint64_t generation = 0;
    std::string error;
    bool irrecoverable = false;
    bool failed = false;
  };
  PlaybackFailureState workerPlaybackFailure_;
  QString lastLoggedPlaybackError_;
  std::uint64_t lastScheduledViewportSerial_ = 0;
  std::uint64_t lastAnimSyncSerial_ = 0;
  bool lastAnimSyncHasFrame_ = false;
  bool lastAnimSyncValid_ = false;
  bool lastAnimSyncPlaying_ = false;
  QString lastAnimSyncSelected_;

  // Document runtime defaults, 2D scene presentation helpers, and collision matrix
  int documentSeed_ = 1;
  double documentTickRate_ = 60.0;
  int documentWidth_ = 1280;
  int documentHeight_ = 720;
  std::map<std::string, QString> scene2dBackgroundColors_;
  std::array<std::uint16_t, 16> collisionMatrix_ = {
      0xFFFFU, 0xFFFFU, 0xFFFFU, 0xFFFFU, 0xFFFFU, 0xFFFFU, 0xFFFFU, 0xFFFFU,
      0xFFFFU, 0xFFFFU, 0xFFFFU, 0xFFFFU, 0xFFFFU, 0xFFFFU, 0xFFFFU, 0xFFFFU};

  // Isolated script diagnostic runner (joined in ~EditorController and before relaunch)
  bool scriptDiagnosticRunning_ = false;
  QString scriptDiagnosticSummary_;
  QString scriptDiagnosticError_;
  quint64 diagnosticRunId_ = 0;
  std::jthread diagnosticThread_;

  // Optional host-injected assistant session and server connection settings
  QPointer<QObject> assistantSession_;
  QPointer<QObject> shellRoot_;
  QPointer<QObject> dockStore_;
  std::function<QImage()> offscreenGrabber_;
  quint64 documentGeneration_ = 0;
  QString serverUrl_;
  QString cloudGameId_;

  QTimer timer_;
  QLocalServer server_;
  int connections_ = 0;
  player::InputState playInput_;
  struct ExternalPlayerRun {
    QPointer<QProcess> process;
    QString tempDocumentPath;
    // The asset leases the child reads through the staged directory. Held
    // until the child exits (D30 of host-interface-native.md).
    std::shared_ptr<const void> assetPin;
  };
  std::vector<ExternalPlayerRun> externalPlayers_;
  void cleanupExternalPlayers();
  // Owned local multiplayer launcher (all QProcess/socket/temp-file I/O stays in src/editor/host/).
  std::unique_ptr<EditorMultiplayerHost> multiplayerHost_;
  QString multiplayerServerExecutable_;
  struct CachedMultiplayerState {
    bool running = false;
    int playerCount = 0;
    int connectedPlayers = 0;
    int port = 0;
    qulonglong authoritativeTick = 0;
    double avgRttMs = 0.0;
    double downstreamKibPerSec = 0.0;
    double correctionMeters = 0.0;
    double maxCorrectionMeters = 0.0;
    QString error;
    QString impairmentProfile = QStringLiteral("none");
  };
  CachedMultiplayerState mpState_;
  void syncMultiplayerState();
  struct PublishedViewportState {
    quint64 documentGeneration = 0;
    quint64 renderContentGeneration = 0;
    QString activeSceneId;
    const Session *session = nullptr;
    const GameViewport *viewport = nullptr;
    bool valid = false;
    bool operator==(const PublishedViewportState &) const = default;
  };
  PublishedViewportState lastPublishedViewportState_;
  // Shared immutable document snapshot reused across GUI and render threads (R3-1 / R3-13).
  std::shared_ptr<const schema::NativeGameDocument> publishedDocSnapshot_;
  quint64 publishedDocGen_ = 0;
  quint64 publishedDocRenderContentGen_ = 0;
  std::uint64_t publishedDocSnapshotBuilds_ = 0;

  // Cached resolved preview scene reused across camera and drag gestures (R3-2).
  struct PreviewSceneCache {
    quint64 documentGeneration = 0;
    quint64 editGeneration = 0;
    std::string activeSceneId;
    bool is2D = false;
    bool valid = false;
    // 2D base data
    std::vector<schema::NativeFrameEntity2D> baseEntities2d;
    std::unordered_map<std::string, std::size_t> indexById2d;
    std::map<std::string, std::int64_t> authoredOrder2d;
    std::optional<schema::NativeFrame2DCamera> authoredCam2d;
    // 3D base data
    std::vector<RuntimeEntity3D> resolvedEntities3d;
    std::vector<schema::NativeFrameEntity3D> baseEntities3d;
    std::unordered_map<std::string, std::size_t> indexById3d;
    std::vector<bool> hasChildren3d;
    std::map<std::string, schema::NativeGameTransform> baseWorldTransforms3d;
    schema::NativeGameFixedCamera baseResolvedCamera3d;
    std::string activeCameraId3d;
    std::optional<schema::NativeGameEnvironment3D> sceneEnvironment3d;
    decltype(schema::NativeGame3dDocument::presentation) docPresentation3d;
    std::vector<schema::NativeGameHudWidget> docHud3d;
    bool hasCameraRelativeEntities3d = false;
  };
  mutable PreviewSceneCache previewCache_;
  mutable std::uint64_t previewPrefabRebuildCount_ = 0;
  mutable std::uint64_t previewHierarchyRebuildCount_ = 0;
  std::uint64_t previewDragSkipCount_ = 0;

  // Shared with GameViewport so GUI/playback/render threads can exchange immutable frames
  // lock-minimally.
  std::shared_ptr<FrameMailbox> mailbox_ = std::make_shared<FrameMailbox>();
  QPointer<GameViewport> viewport_;
  std::jthread playback_;
  std::atomic<bool> advancing_ = false;
  // GUI-thread-owned playback generation and failure state (R3-10).
  std::uint64_t playbackGeneration_ = 0;
  std::string playbackError_;
  bool sessionIrrecoverable_ = false;
  // Delivers playback failure notifications safely to the UI thread across lifetimes.
  std::shared_ptr<nodetool::qt::Receiver> playbackReceiver_ = nodetool::qt::Receiver::create(this);
  std::optional<schema::NativeGameDocument> savedBase_;
  // Owned storage seam. Its completions capture a QPointer to this object.
  std::unique_ptr<GameStore> store_;
  GameWorkspaceModel workspace_;
  GameAppMenu appMenu_;
  void connectStore();
  void onStoreChanged(const QString &location, bool external);
  void onStoreRemoved(const QString &location);
  // `editGuard` is the edit generation a reload started at. An edit since
  // then keeps the document and reports the conflict instead.
  void openDocumentFromStore(const QString &path, bool recover, std::function<void(bool)> done,
                             std::optional<quint64> editGuard);
  // UI thread. Owns the asset load lane. Destroyed with the controller, which
  // cancels a running load.
  std::unique_ptr<GameAssetStage> stage_;
  // Delivers script diagnostic results to the UI thread. Shared because the
  // diagnostic thread holds a reference while it posts.
  std::shared_ptr<nodetool::qt::Receiver> diagnosticReceiver_ = nodetool::qt::Receiver::create(this);
  std::uint64_t openRequest_ = 0;
  bool saving_ = false;
  struct QueuedSave {
    QString path;
    std::vector<std::function<void(bool)>> done;
  };
  std::optional<QueuedSave> queuedSave_;
  // Waiting for requestCloseWhenIdle.
  bool closeWhenIdle_ = false;
  // Set only while dispatch(request, done) runs: the save branch takes it.
  std::function<void(bool)> *rpcSaveDone_ = nullptr;
  // RPC requests whose answer waits for a save, with the sockets that asked.
  struct PendingRpc {
    Json request;
    std::vector<QPointer<QLocalSocket>> sockets;
  };
  std::map<std::string, PendingRpc> pendingRequests_;
  void answerRpc(QLocalSocket *socket, const Json &request, const Json &response);
  bool externalEdit_ = false;
  std::optional<std::uint64_t> localRevision_;
  std::map<std::string, std::pair<Json, Json>> requests_;
  std::deque<std::string> requestOrder_;
  std::size_t requestBytes_ = 0;
  void halt();
  void resume();
  std::optional<EditorCamera> camera_;
  std::string assetKey_;
  // Shared immutable asset caches passed to GameViewport/GameViewportRenderer across threads.
  std::shared_ptr<const RenderModels> models_;
  std::shared_ptr<const RenderImages> images_;
  std::shared_ptr<const RenderFonts> fonts_;
  void prepareAssets();
  JsonSaveHost jsonSaves_;
  void launchAssets();
  void applyAssets(AssetResult loaded);

  std::string resolveActiveSceneId(const schema::NativeGameDocument &doc) const;
  AuthoredEntity findActiveAuthoredEntity(const schema::NativeGameDocument &doc,
                                          const QString &id) const;
  std::string sceneForActiveEntity(const schema::NativeGameDocument &doc, const QString &id) const;
  bool repairSelectionAndScene();
  void syncModels();
  void syncSelectionModels();
  void syncViewportOverlay();
  void syncValidationDiagnostics();
  void syncCollisionMatrixFromDocument(bool resetDefaults);
  void captureRuntimeFrameLogs(const schema::NativeFrame &frame);
  void drainRuntimeLogsToConsole();
  void recordProfilerTick(const std::shared_ptr<const schema::NativeFrame> &frameSnapshot = nullptr);
  void stopScriptDiagnosticThread();
  bool pasteEntities(const std::vector<AuthoredEntity> &sourceEntities, bool sourceIs2D);
  void cancelPendingPicks();
  void handlePickResult(quint64 requestId, const QString &entityId);
  void pickViewport2D(double x, double y, bool additive);
  void commit(const Json &operations, std::uint64_t expected);
  void commitTyped(const TypedOperations &operations, std::uint64_t expected);
  void ensurePreviewSceneCache(const schema::NativeGameDocument &typedDoc,
                               const std::string &activeSceneId) const;
  schema::NativeFrame buildPreviewFrame(const schema::NativeGameDocument &typedDoc,
                                        const AuthoredEntity *overrideEntity = nullptr) const;
  void publish(std::optional<schema::NativeFrame> prebuiltFrame = std::nullopt);
  void draft();
  bool fail(const std::exception &error);
  // Validates a save request. Fails with a diagnostic when it cannot start.
  bool canStartSave(const QString &requested);
  void startSave(const QString &requested, std::vector<std::function<void(bool)>> done);
  void finishSave(const nodetool::Result<GameStoreSaved> &result, quint64 generation,
                  const schema::NativeGameDocument &saved,
                  std::vector<std::function<void(bool)>> done);
};
} // namespace nodetool::game
