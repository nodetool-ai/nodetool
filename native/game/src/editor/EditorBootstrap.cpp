#include "EditorBootstrap.h"
#include "AddableComponentModel.h"
#include "AnimationGraphModel.h"
#include "AssetBrowserModel.h"
#include "EntityTreeModel.h"
#include "GameAppMenu.h"
#include "GameAssetThumbnailProvider.h"
#include "InspectorModel.h"
#include "MultiplayerPlayerModel.h"
#include "ParticleEmitterModel.h"
#include "ProfilerSampleModel.h"
#include "SceneListModel.h"
#include "ScriptListModel.h"
#include "editor/host/GameWorkspaceModel.h"
#include <AssetLibrary.h>
#include <QCoreApplication>
#include <QObject>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQuickRenderControl>
#include <QQuickRenderTarget>
#include <QUrl>
#include <QVariant>
#include <QtQml/qqmlextensionplugin.h>
#include <rhi/qrhi.h>
#if QT_CONFIG(vulkan)
#include <QVulkanInstance>
#endif

Q_IMPORT_QML_PLUGIN(NodeTool_GameEditorPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_LogPanelPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_CommandsPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_FilesPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_ProjectFolderPlugin)
#if GAME_EDITOR_HAS_MEDIA_PLAYER
Q_IMPORT_QML_PLUGIN(NodeTool_MediaPlayerPlugin)
#endif
#if GAME_EDITOR_HAS_CHAT
Q_IMPORT_QML_PLUGIN(NodeTool_ChatPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_ModelPickerPlugin)
#endif

namespace nodetool::game {

namespace {
void configureEditorEngine(QQmlEngine &engine, EditorController &controller) {
  registerGameEditorTypes();
  engine.addImportPath(QStringLiteral("qrc:/qt/qml"));
  if (!engine.imageProvider(QStringLiteral("game-assets"))) {
    // QQmlEngine takes ownership of the provider; it shares controller's thread-safe
    // AssetPathStore.
    engine.addImageProvider(QStringLiteral("game-assets"),
                            controller.createThumbnailProvider().release());
  }
}
} // namespace

void registerGameEditorTypes() {
  static const bool registered = [] {
    qmlRegisterUncreatableType<EditorController>("NodeTool.Game", 1, 0, "EditorController",
                                                 "Provided by host");
    qmlRegisterUncreatableType<SceneListModel>("NodeTool.Game", 1, 0, "SceneListModel",
                                               "Provided by EditorController");
    qmlRegisterUncreatableType<EntityTreeModel>("NodeTool.Game", 1, 0, "EntityTreeModel",
                                                "Provided by EditorController");
    qmlRegisterUncreatableType<InspectorModel>("NodeTool.Game", 1, 0, "InspectorModel",
                                               "Provided by EditorController");
    qmlRegisterUncreatableType<AddableComponentModel>(
        "NodeTool.Game", 1, 0, "AddableComponentModel", "Provided by EditorController");
    qmlRegisterUncreatableType<ScriptListModel>("NodeTool.Game", 1, 0, "ScriptListModel",
                                                "Provided by EditorController");
    qmlRegisterUncreatableType<AssetBrowserModel>("NodeTool.Game", 1, 0, "AssetBrowserModel",
                                                  "Provided by EditorController");
    qmlRegisterUncreatableType<ProfilerSampleModel>("NodeTool.Game", 1, 0, "ProfilerSampleModel",
                                                    "Provided by EditorController");
    qmlRegisterUncreatableType<MultiplayerPlayerModel>(
        "NodeTool.Game", 1, 0, "MultiplayerPlayerModel", "Provided by EditorController");
    qmlRegisterUncreatableType<ParticleEmitterModel>("NodeTool.Game", 1, 0, "ParticleEmitterModel",
                                                     "Provided by EditorController");
    qmlRegisterUncreatableType<AnimationGraphModel>("NodeTool.Game", 1, 0, "AnimationGraphModel",
                                                    "Provided by EditorController");
    qmlRegisterUncreatableType<ProjectListModel>("NodeTool.Game", 1, 0, "ProjectListModel",
                                                 "Provided by GameWorkspaceModel");
    qmlRegisterUncreatableType<GameWorkspaceModel>("NodeTool.Game", 1, 0, "GameWorkspaceModel",
                                                   "Provided by EditorController");
    qmlRegisterUncreatableType<GameAppMenu>("NodeTool.Game", 1, 0, "GameAppMenu",
                                            "Provided by EditorController");
    qmlRegisterUncreatableType<nodetool::media::AssetLibrary>("NodeTool.Game", 1, 0, "AssetLibrary",
                                                              "Provided by GameWorkspaceModel");
    qmlRegisterType<GameViewport>("NodeTool.Game", 1, 0, "GameViewport");
    return true;
  }();
  (void)registered;
}

bool loadGameEditorWindow(QQmlApplicationEngine &engine, EditorController &controller) {
  configureEditorEngine(engine, controller);
  engine.setInitialProperties({{QStringLiteral("editor"), QVariant::fromValue(&controller)}});
  engine.load(QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/GameEditor/Editor.qml")));
  return !engine.rootObjects().empty();
}

std::unique_ptr<QQuickItem> loadGameEditorContent(QQmlEngine &engine, QQuickWindow &window,
                                                  EditorController &controller) {
  configureEditorEngine(engine, controller);
  QQmlComponent component(
      &engine, QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/GameEditor/EditorContent.qml")));
  if (component.isError()) {
    for (const auto &error : component.errors()) {
      qWarning("EditorContent QML error: %s", qPrintable(error.toString()));
    }
    return nullptr;
  }
  std::unique_ptr<QObject> created(component.createWithInitialProperties(
      {{QStringLiteral("editor"), QVariant::fromValue(&controller)}}));
  if (!created) {
    for (const auto &error : component.errors()) {
      qWarning("EditorContent creation error: %s", qPrintable(error.toString()));
    }
    return nullptr;
  }
  auto *rawItem = qobject_cast<QQuickItem *>(created.get());
  if (!rawItem) {
    qWarning("EditorContent.qml root object is not a QQuickItem");
    return nullptr;
  }
  created.release();
  std::unique_ptr<QQuickItem> item(rawItem);
  item->setParentItem(window.contentItem());
  item->setSize(window.size());
  auto syncSize = [itemPtr = item.get(), windowPtr = &window] {
    itemPtr->setSize(windowPtr->size());
  };
  QObject::connect(&window, &QQuickWindow::widthChanged, item.get(), syncSize);
  QObject::connect(&window, &QQuickWindow::heightChanged, item.get(), syncSize);
  return item;
}

OffscreenRenderHost::OffscreenRenderHost() = default;

OffscreenRenderHost::~OffscreenRenderHost() { shutdown(); }

bool OffscreenRenderHost::initialize(QSize size, QVulkanInstance *vulkan) {
  shutdown();
  if (size.width() <= 0 || size.height() <= 0) {
    return false;
  }
  static const bool backendConfigured = [] {
    if (QQuickWindow::sceneGraphBackend().isEmpty() &&
        qEnvironmentVariableIsEmpty("QT_QUICK_BACKEND")) {
      QQuickWindow::setSceneGraphBackend(QStringLiteral("rhi"));
    }
    return true;
  }();
  (void)backendConfigured;
  control_ = std::make_unique<QQuickRenderControl>();
  window_ = std::make_unique<QQuickWindow>(control_.get());
#if QT_CONFIG(vulkan)
  if (vulkan) {
    window_->setVulkanInstance(vulkan);
  }
#else
  (void)vulkan;
#endif
  window_->setGeometry(0, 0, size.width(), size.height());
  if (!control_->initialize()) {
    shutdown();
    return false;
  }
  if (!createRenderTarget(size)) {
    shutdown();
    return false;
  }
  initialized_ = true;
  return true;
}

void OffscreenRenderHost::shutdown() {
  if (window_) {
    window_->setRenderTarget({});
  }
  if (control_) {
    if (auto *rhiPtr = control_->rhi()) {
      rhiPtr->finish();
    }
  }
  releaseRenderTarget();
  if (control_ && initialized_) {
    control_->invalidate();
  }
  initialized_ = false;
  size_ = {};
  window_.reset();
  control_.reset();
}

QRhi *OffscreenRenderHost::rhi() const { return control_ ? control_->rhi() : nullptr; }

bool OffscreenRenderHost::createRenderTarget(QSize size) {
  auto *rhiPtr = control_ ? control_->rhi() : nullptr;
  if (!rhiPtr) {
    return false;
  }
  colorTexture_.reset(rhiPtr->newTexture(
      QRhiTexture::RGBA8, size, 1, QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
  depthStencil_.reset(rhiPtr->newRenderBuffer(QRhiRenderBuffer::DepthStencil, size));
  if (!colorTexture_ || !depthStencil_ || !colorTexture_->create() || !depthStencil_->create()) {
    releaseRenderTarget();
    return false;
  }
  QRhiTextureRenderTargetDescription description{QRhiColorAttachment(colorTexture_.get())};
  description.setDepthStencilBuffer(depthStencil_.get());
  renderTarget_.reset(rhiPtr->newTextureRenderTarget(description));
  if (!renderTarget_) {
    releaseRenderTarget();
    return false;
  }
  renderPassDesc_.reset(renderTarget_->newCompatibleRenderPassDescriptor());
  renderTarget_->setRenderPassDescriptor(renderPassDesc_.get());
  if (!renderPassDesc_ || !renderTarget_->create()) {
    releaseRenderTarget();
    return false;
  }
  QQuickRenderTarget quickTarget = QQuickRenderTarget::fromRhiRenderTarget(renderTarget_.get());
  quickTarget.setDevicePixelRatio(1.0);
  window_->setRenderTarget(quickTarget);
  size_ = size;
  return true;
}

void OffscreenRenderHost::releaseRenderTarget() {
  renderPassDesc_.reset();
  renderTarget_.reset();
  depthStencil_.reset();
  colorTexture_.reset();
}

void OffscreenRenderHost::renderFrame() {
  if (!initialized_ || !control_ || !window_) {
    return;
  }
  QCoreApplication::processEvents();
  control_->polishItems();
  control_->beginFrame();
  control_->sync();
  control_->render();
  control_->endFrame();
}

QImage OffscreenRenderHost::grabImage() {
  if (!initialized_ || !control_ || !window_ || !colorTexture_) {
    return {};
  }
  auto *rhiPtr = control_->rhi();
  if (!rhiPtr) {
    return {};
  }
  QRhiReadbackResult readback;
  QCoreApplication::processEvents();
  control_->polishItems();
  control_->beginFrame();
  control_->sync();
  control_->render();
  if (auto *cb = control_->commandBuffer()) {
    auto *update = rhiPtr->nextResourceUpdateBatch();
    update->readBackTexture({colorTexture_.get()}, &readback);
    cb->resourceUpdate(update);
  }
  control_->endFrame();
  rhiPtr->finish();
  if (readback.data.isEmpty() || !readback.pixelSize.isValid()) {
    return {};
  }
  QImage image =
      QImage(reinterpret_cast<const uchar *>(readback.data.constData()), readback.pixelSize.width(),
             readback.pixelSize.height(), QImage::Format_RGBA8888)
          .copy();
  if (rhiPtr->isYUpInFramebuffer()) {
    image = image.flipped(Qt::Vertical);
  }
  return image;
}

} // namespace nodetool::game
