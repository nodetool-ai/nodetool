#pragma once
#include "AddableComponentModel.h"
#include "EntityTreeModel.h"
#include "InspectorModel.h"
#include "SceneListModel.h"
#include "core/Session.h"
#include "player/JsonSaveHost.h"
#include "render/GameViewport.h"
#include <QLocalServer>
#include <QObject>
#include <QPointer>
#include <QQuaternion>
#include <QStringList>
#include <QTimer>
#include <QVariantList>
#include <QVariantMap>
#include <QVector3D>
#include <atomic>
#include <deque>
#include <future>
#include <map>
#include <optional>
#include <span>
#include <string_view>
#include <thread>
#include <variant>
#include <vector>

namespace nodetool::game {
// Thread affinity: Qt GUI thread only (playback_ worker communicates via inputMutex_ and
// FrameMailbox).
class EditorController final : public QObject {
  Q_OBJECT
  // Legacy QVariantList/QVariantMap properties retained for Editor.qml / EditorGestureTest
  // compatibility until A3-Frontend replaces Editor.qml.
  Q_PROPERTY(QVariantList entities READ entities NOTIFY changed)
  Q_PROPERTY(QVariantList assets READ assets NOTIFY changed)
  Q_PROPERTY(QVariantList scripts READ scripts NOTIFY changed)
  Q_PROPERTY(QVariantList selectedFields READ selectedFields NOTIFY changed)
  Q_PROPERTY(QVariantList selectedComponents READ selectedComponents NOTIFY changed)
  Q_PROPERTY(QVariantList addableComponents READ addableComponents NOTIFY changed)
  Q_PROPERTY(QVariantMap selection READ selection NOTIFY changed)

  // Row-level list models
  Q_PROPERTY(nodetool::game::SceneListModel *sceneModel READ sceneModel CONSTANT)
  Q_PROPERTY(nodetool::game::EntityTreeModel *entityTreeModel READ entityTreeModel CONSTANT)
  Q_PROPERTY(nodetool::game::InspectorModel *inspectorModel READ inspectorModel CONSTANT)
  Q_PROPERTY(nodetool::game::AddableComponentModel *addableComponentModel READ addableComponentModel
                 CONSTANT)

  // Active scene and selection state
  Q_PROPERTY(QString activeSceneId READ activeSceneId WRITE selectScene NOTIFY activeSceneChanged)
  Q_PROPERTY(QString selectedId READ selectedId WRITE select NOTIFY selectionChanged)
  Q_PROPERTY(QStringList selectedIds READ selectedIds NOTIFY selectionChanged)
  Q_PROPERTY(QString selectedName READ selectedName NOTIFY selectionChanged)
  Q_PROPERTY(QString selectedParentId READ selectedParentId NOTIFY selectionChanged)
  Q_PROPERTY(int selectedCount READ selectedCount NOTIFY selectionChanged)
  Q_PROPERTY(bool hasSelection READ hasSelection NOTIFY selectionChanged)

  // Document and save state
  Q_PROPERTY(QString documentTitle READ documentTitle NOTIFY documentChanged)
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
  Q_PROPERTY(QString diagnostic READ diagnostic NOTIFY diagnosticChanged)

  // Playback and viewport telemetry
  Q_PROPERTY(bool playing READ playing NOTIFY playbackChanged)
  Q_PROPERTY(bool paused READ paused NOTIFY playbackChanged)
  Q_PROPERTY(qulonglong currentTick READ currentTick NOTIFY playbackChanged)
  Q_PROPERTY(double currentScore READ currentScore NOTIFY playbackChanged)
  Q_PROPERTY(QString renderBackend READ renderBackend NOTIFY playbackChanged)
  Q_PROPERTY(double renderCpuMs READ renderCpuMs NOTIFY playbackChanged)
  Q_PROPERTY(double gpuFrameMs READ gpuFrameMs NOTIFY playbackChanged)
  Q_PROPERTY(bool gpuTimestampsSupported READ gpuTimestampsSupported NOTIFY playbackChanged)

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

public:
  explicit EditorController(QObject *parent = nullptr);
  ~EditorController() override;
  void openDocumentTyped(schema::NativeGameDocument document, QString path = {});
  void openDocument(Json document, QString path = {});
  const schema::NativeGameDocument &typedDocument() const;
  Json document() const;

  // Row-level models
  SceneListModel *sceneModel() noexcept { return &sceneModel_; }
  EntityTreeModel *entityTreeModel() noexcept { return &entityTreeModel_; }
  InspectorModel *inspectorModel() noexcept { return &inspectorModel_; }
  AddableComponentModel *addableComponentModel() noexcept { return &addableComponentModel_; }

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
  QString selectedId() const { return selected_; }
  QStringList selectedIds() const { return selectedIds_; }
  QString selectedName() const;
  QString selectedParentId() const;
  int selectedCount() const { return static_cast<int>(selectedIds_.size()); }
  bool hasSelection() const { return !selectedIds_.isEmpty(); }

  // Document & save scalars
  QString documentTitle() const;
  int entityCount() const;
  QString diagnostic() const { return diagnostic_; }
  QString saveState() const;
  QString path() const { return path_; }
  qulonglong revision() const;
  bool is2D() const {
    return document_ && std::holds_alternative<schema::NativeGame2dDocument>(document_->typed());
  }
  bool dirty() const { return dirty_; }
  QString editEffect() const { return editEffect_; }
  bool needsPlayRestart() const;
  bool canUndo() const;
  bool canRedo() const;

  // Playback & telemetry scalars
  bool playing() const { return bool(session_); }
  bool paused() const { return bool(session_) && !advancing_.load(); }
  qulonglong currentTick() const;
  double currentScore() const;
  QString renderBackend() const;
  double renderCpuMs() const;
  double gpuFrameMs() const;
  bool gpuTimestampsSupported() const;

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

  std::shared_ptr<FrameMailbox> mailbox() const { return mailbox_; }
  Q_INVOKABLE void attachViewport(GameViewport *viewport);
  static std::span<const std::string_view> supportedRpcOperations() noexcept;
  Json dispatch(const Json &request);
  bool listen(const QString &name);

  // Document & scene actions
  Q_INVOKABLE bool open(const QString &path, bool recover = true);
  Q_INVOKABLE bool save(const QString &path = {});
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
  Q_INVOKABLE void frameSelection();
  Q_INVOKABLE void alignSelectionToGround();
  Q_INVOKABLE void setCameraPreset(const QString &preset);
  Q_INVOKABLE void navigateCamera(double x, double y, double z);

  // Entity, component & rotation editing
  Q_INVOKABLE bool editEntity(const QString &json);
  Q_INVOKABLE bool editEntityField(const QString &path, const QVariant &value);
  Q_INVOKABLE bool addComponent(const QString &componentKey, const QString &variantOption = {},
                                const QVariantMap &initParams = {});
  Q_INVOKABLE bool removeComponent(const QString &componentKey);
  Q_INVOKABLE bool editComponentField(const QString &componentKey, const QString &fieldPath,
                                      const QVariant &value);
  Q_INVOKABLE QVector3D quaternionToEulerDegrees(double x, double y, double z, double w) const;
  Q_INVOKABLE QQuaternion eulerDegreesToQuaternion(double pitch, double yaw, double roll) const;
  Q_INVOKABLE bool setEntityRotationEuler(double pitch, double yaw, double roll);
  Q_INVOKABLE bool editScript(const QString &id, const QString &source);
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

  // Inspection & runtime input
  Q_INVOKABLE QString selectedJson() const;
  Q_INVOKABLE QString source(const QString &id) const;
  Q_INVOKABLE QString classify(const QString &operations) const;
  Q_INVOKABLE void setAction(const QString &action, bool active);
  Q_INVOKABLE bool discardDraft();

signals:
  void changed();
  void documentChanged();
  void activeSceneChanged();
  void selectionChanged();
  void playbackChanged();
  void saveStateChanged();
  void diagnosticChanged();
  void viewportSettingsChanged();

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

  SceneListModel sceneModel_;
  EntityTreeModel entityTreeModel_;
  InspectorModel inspectorModel_;
  AddableComponentModel addableComponentModel_;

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
  int overlaysMask_ = 0xFF;

  // Tagged async 3D pick tracking (bounded)
  quint64 pickRequestSeq_ = 0;
  std::deque<PendingPick> pendingPicks_;

  // Telemetry change detection for 60Hz timer
  qulonglong lastObservedTick_ = 0;
  double lastObservedScore_ = 0.0;
  double lastObservedCpuMs_ = 0.0;
  double lastObservedGpuMs_ = 0.0;

  QTimer timer_;
  QLocalServer server_;
  int connections_ = 0;
  std::map<std::string, bool> actions_;
  // Shared with GameViewport so GUI/playback/render threads can exchange immutable frames
  // lock-minimally.
  std::shared_ptr<FrameMailbox> mailbox_ = std::make_shared<FrameMailbox>();
  QPointer<GameViewport> viewport_;
  std::jthread playback_;
  std::mutex inputMutex_;
  std::atomic<bool> advancing_ = false;
  std::string playbackError_;
  std::optional<schema::NativeGameDocument> savedBase_;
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
  struct AssetResult {
    std::string key;
    std::shared_ptr<const RenderModels> models;
    std::shared_ptr<const RenderImages> images;
    QString error;
  };
  std::future<AssetResult> assetLoad_;
  std::shared_ptr<std::atomic<bool>> assetCancel_;
  QTimer assetTimer_;

  std::string resolveActiveSceneId(const schema::NativeGameDocument &doc) const;
  AuthoredEntity findActiveAuthoredEntity(const schema::NativeGameDocument &doc,
                                          const QString &id) const;
  std::string sceneForActiveEntity(const schema::NativeGameDocument &doc, const QString &id) const;
  bool repairSelectionAndScene();
  void syncModels();
  void syncSelectionModels();
  bool pasteEntities(const std::vector<AuthoredEntity> &sourceEntities, bool sourceIs2D);
  void handlePickResult(quint64 requestId, const QString &entityId);
  void pickViewport2D(double x, double y, bool additive);
  void commit(const Json &operations, std::uint64_t expected);
  void commitTyped(const TypedOperations &operations, std::uint64_t expected);
  schema::NativeFrame buildPreviewFrame(const schema::NativeGameDocument &typedDoc,
                                        const AuthoredEntity *overrideEntity = nullptr) const;
  void publish();
  void draft();
  bool fail(const std::exception &error);
  static Json read(const QString &path);
  static void write(const QString &path, const Json &value);
};
} // namespace nodetool::game
