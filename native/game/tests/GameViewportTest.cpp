#include "render/GameViewport.h"
#include "render/ResourceUpdateBatchGuard.h"
#include <QBuffer>
#include <QCoreApplication>
#include <QGuiApplication>
#include <QImage>
#include <QQuickRenderControl>
#include <QQuickRenderTarget>
#include <QQuickWindow>
#include <QSignalSpy>
#include <QtTest>
#include <memory>
#include <rhi/qrhi.h>
#include <string>
#include <utility>
#include <vector>

using namespace nodetool::game;

namespace {

// Thread affinity: Qt GUI thread only (drives QQuickRenderControl
// synchronously on the calling thread for deterministic viewport sync/render
// testing).
class OffscreenViewportHarness {
public:
  explicit OffscreenViewportHarness(QSize size = {128, 128})
      : size_(size), window_(&control_) {}

  OffscreenViewportHarness(const OffscreenViewportHarness &) = delete;
  OffscreenViewportHarness &operator=(const OffscreenViewportHarness &) = delete;

  ~OffscreenViewportHarness() {
    window_.setRenderTarget({});
    target_.reset();
    pass_.reset();
    depth_.reset();
    colorTexture_.reset();
    control_.invalidate();
  }

  bool initialize() {
    viewport_.setParentItem(window_.contentItem());
    viewport_.setSize(size_);
    window_.resize(size_);
    if (!control_.initialize()) {
      return false;
    }
    auto *rhi = control_.rhi();
    if (!rhi) {
      return false;
    }
    colorTexture_.reset(rhi->newTexture(
        QRhiTexture::RGBA8, size_, 1,
        QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
    depth_.reset(rhi->newRenderBuffer(QRhiRenderBuffer::DepthStencil, size_));
    if (!colorTexture_->create() || !depth_->create()) {
      return false;
    }
    QRhiTextureRenderTargetDescription description{
        QRhiColorAttachment(colorTexture_.get())};
    description.setDepthStencilBuffer(depth_.get());
    target_.reset(rhi->newTextureRenderTarget(description));
    pass_.reset(target_->newCompatibleRenderPassDescriptor());
    target_->setRenderPassDescriptor(pass_.get());
    if (!target_->create()) {
      return false;
    }
    window_.setRenderTarget(QQuickRenderTarget::fromRhiRenderTarget(target_.get()));
    initialized_ = true;
    return true;
  }

  GameViewport &viewport() noexcept { return viewport_; }

  bool resizeTarget(QSize newSize) {
    Q_ASSERT(initialized_);
    auto *rhi = control_.rhi();
    if (!rhi) {
      return false;
    }
    size_ = newSize;
    window_.setRenderTarget({});
    target_.reset();
    pass_.reset();
    depth_.reset();
    colorTexture_.reset();

    viewport_.setSize(size_);
    window_.resize(size_);
    colorTexture_.reset(rhi->newTexture(
        QRhiTexture::RGBA8, size_, 1,
        QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
    depth_.reset(rhi->newRenderBuffer(QRhiRenderBuffer::DepthStencil, size_));
    if (!colorTexture_->create() || !depth_->create()) {
      return false;
    }
    QRhiTextureRenderTargetDescription description{
        QRhiColorAttachment(colorTexture_.get())};
    description.setDepthStencilBuffer(depth_.get());
    target_.reset(rhi->newTextureRenderTarget(description));
    pass_.reset(target_->newCompatibleRenderPassDescriptor());
    target_->setRenderPassDescriptor(pass_.get());
    if (!target_->create()) {
      return false;
    }
    window_.setRenderTarget(QQuickRenderTarget::fromRhiRenderTarget(target_.get()));
    return true;
  }

  // Runs two sync+render cycles by default so GameViewport::reportTyped() and
  // renderError() (copied back during synchronize()) reflect the latest frame.
  QImage renderFrames(int count = 2, bool readbackImage = false) {
    Q_ASSERT(initialized_);
    auto *rhi = control_.rhi();
    QRhiReadbackResult readback;
    for (int i = 0; i < count; ++i) {
      viewport_.update();
      QCoreApplication::processEvents();
      control_.polishItems();
      control_.beginFrame();
      control_.sync();
      control_.render();
      if (readbackImage && i + 1 == count) {
        auto *update = rhi->nextResourceUpdateBatch();
        update->readBackTexture({colorTexture_.get()}, &readback);
        control_.commandBuffer()->resourceUpdate(update);
      }
      control_.endFrame();
    }
    if (readbackImage) {
      rhi->finish();
      if (!readback.data.isEmpty()) {
        auto image = QImage(reinterpret_cast<const uchar *>(readback.data.constData()),
                            readback.pixelSize.width(), readback.pixelSize.height(),
                            QImage::Format_RGBA8888)
                         .copy();
        if (rhi->isYUpInFramebuffer()) {
          image = image.flipped(Qt::Vertical);
        }
        return image;
      }
    }
    return {};
  }

private:
  QSize size_;
  QQuickRenderControl control_;
  QQuickWindow window_;
  GameViewport viewport_;
  std::unique_ptr<QRhiTexture> colorTexture_;
  std::unique_ptr<QRhiRenderBuffer> depth_;
  std::unique_ptr<QRhiRenderPassDescriptor> pass_;
  std::unique_ptr<QRhiTextureRenderTarget> target_;
  bool initialized_ = false;
};

schema::NativeGame3dDocument makeDoc3D(const std::string &id) {
  schema::NativeGame3dDocument doc;
  doc.schemaVersion = 5;
  doc.engine = "native-cpp-1";
  doc.dimension = "3d";
  doc.id = id;
  doc.title = id;
  doc.initialSceneId = "main";
  schema::NativeGameFixedCamera cam;
  cam.position = {0.0, 0.0, 4.0};
  cam.target = {0.0, 0.0, 0.0};
  cam.fov = 60.0;
  cam.near = 0.1;
  cam.far = 100.0;
  doc.camera = cam;
  return doc;
}

schema::NativeFrame3D makeFrame3D(std::int64_t tick, int boxCount) {
  schema::NativeFrame3D frame;
  frame.dimension = "3d";
  frame.tick = tick;
  frame.sceneId = "main";
  schema::NativeGameFixedCamera cam;
  cam.position = {0.0, 0.0, 4.0};
  cam.target = {0.0, 0.0, 0.0};
  cam.fov = 60.0;
  cam.near = 0.1;
  cam.far = 100.0;
  frame.camera = cam;
  for (int i = 0; i < boxCount; ++i) {
    schema::NativeFrameEntity3D entity;
    entity.id = "box-" + std::to_string(i);
    entity.transform.position = {double(i) * 0.25, 0.0, 0.0};
    schema::NativeGameVisualPrimitive prim;
    prim.kind = "primitive";
    prim.shape = schema::NativeGameVisualPrimitiveShape::Box;
    prim.size = {2.0, 2.0, 2.0};
    prim.color = {1.0, 0.2, 0.2, 1.0};
    prim.omittedFields_.reset(2);
    entity.visual = prim;
    frame.entities.push_back(std::move(entity));
  }
  return frame;
}

schema::NativeGame2dDocument makeDoc2D(const std::string &id) {
  schema::NativeGame2dDocument doc;
  doc.schemaVersion = 5;
  doc.engine = "native-cpp-1";
  doc.dimension = "2d";
  doc.id = id;
  doc.title = id;
  doc.initialSceneId = "main";
  doc.camera2d = schema::NativeGame2dEntityCamera2d{.zoom = 1.0, .width = 16.0, .height = 9.0};
  schema::NativeGame2dScene scene;
  scene.id = "main";
  scene.name = "Main";
  doc.scenes.push_back(std::move(scene));
  return doc;
}

schema::NativeFrame2D makeFrame2D(std::int64_t tick, int entityCount) {
  schema::NativeFrame2D frame;
  frame.dimension = "2d";
  frame.tick = tick;
  frame.sceneId = "main";
  for (int i = 0; i < entityCount; ++i) {
    schema::NativeFrameEntity2D entity;
    entity.id = "sprite-" + std::to_string(i);
    entity.transform = {.x = double(i) * 1.5, .y = 0.0, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
    schema::NativeGame2dEntitySprite sprite;
    sprite.assetId = "hero";
    sprite.width = 2.0;
    sprite.height = 2.0;
    entity.sprite = sprite;
    frame.entities.push_back(std::move(entity));
  }
  return frame;
}

} // namespace

// Thread affinity: Qt GUI thread only (QTest suite).
class GameViewportTest final : public QObject {
  Q_OBJECT
private slots:
  void mailboxLatestIsSticky() {
    FrameMailbox box;
    QVERIFY(box.latestTyped() == nullptr);

    box.publishTyped(makeFrame3D(11, 1));
    const auto firstRead = box.latestTyped();
    const auto secondRead = box.latestTyped();
    QVERIFY(firstRead != nullptr);
    QCOMPARE(firstRead.get(), secondRead.get());
    QCOMPARE(std::get<schema::NativeFrame3D>(*firstRead).tick, std::int64_t(11));

    box.publishTyped(makeFrame3D(12, 2));
    const auto thirdRead = box.latestTyped();
    QVERIFY(thirdRead != nullptr);
    QCOMPARE(std::get<schema::NativeFrame3D>(*firstRead).tick, std::int64_t(11));
    QCOMPARE(std::get<schema::NativeFrame3D>(*thirdRead).tick, std::int64_t(12));
  }

  void normalMailboxDeliveryAndSteadyStateRedraws() {
    OffscreenViewportHarness harness;
    QVERIFY2(harness.initialize(), "Offscreen QQuickRenderControl initialization failed");

    auto mailbox = std::make_shared<FrameMailbox>();
    mailbox->publishTyped(makeFrame3D(7, 1));
    harness.viewport().setDocumentTyped(makeDoc3D("doc-steady"));
    harness.viewport().setMailbox(mailbox);

    harness.renderFrames(2);
    QVERIFY2(harness.viewport().renderError().isEmpty(),
             qPrintable(harness.viewport().renderError()));
    QCOMPARE(harness.viewport().reportTyped().tick, std::uint64_t(7));
    QCOMPARE(harness.viewport().reportTyped().entitiesRendered, std::size_t(1));
    QVERIFY(harness.viewport().reportTyped().vertices.value_or(0) > 0);

    // Steady-state redraws without publishing a new frame must keep rendering
    // the mailbox's sticky latest frame.
    harness.renderFrames(3);
    QVERIFY2(harness.viewport().renderError().isEmpty(),
             qPrintable(harness.viewport().renderError()));
    QCOMPARE(harness.viewport().reportTyped().tick, std::uint64_t(7));
    QCOMPARE(harness.viewport().reportTyped().entitiesRendered, std::size_t(1));
    QVERIFY(harness.viewport().reportTyped().vertices.value_or(0) > 0);

    // Publishing a new frame on the same mailbox updates the rendered state.
    mailbox->publishTyped(makeFrame3D(8, 2));
    harness.renderFrames(2);
    QVERIFY2(harness.viewport().renderError().isEmpty(),
             qPrintable(harness.viewport().renderError()));
    QCOMPARE(harness.viewport().reportTyped().tick, std::uint64_t(8));
    QCOMPARE(harness.viewport().reportTyped().entitiesRendered, std::size_t(2));
  }

  void disconnectingMailboxClearsStaleFrame3D() {
    OffscreenViewportHarness harness;
    QVERIFY2(harness.initialize(), "Offscreen QQuickRenderControl initialization failed");

    auto mailbox1 = std::make_shared<FrameMailbox>();
    mailbox1->publishTyped(makeFrame3D(12, 1));
    harness.viewport().setDocumentTyped(makeDoc3D("session-1"));
    harness.viewport().setMailbox(mailbox1);

    const QImage withEntity = harness.renderFrames(2, true);
    QVERIFY2(harness.viewport().renderError().isEmpty(),
             qPrintable(harness.viewport().renderError()));
    QCOMPARE(harness.viewport().reportTyped().tick, std::uint64_t(12));
    QCOMPARE(harness.viewport().reportTyped().entitiesRendered, std::size_t(1));
    QVERIFY(harness.viewport().reportTyped().vertices.value_or(0) > 0);
    QVERIFY(!withEntity.isNull());
    // Center pixel should show the reddish box, not the dark (18, 22, 30) background.
    const QColor entityCenter = withEntity.pixelColor(withEntity.width() / 2, withEntity.height() / 2);
    QVERIFY(entityCenter.red() > entityCenter.blue() + 20);

    // Disconnect mailbox and switch to a new document: stale session-1 frame must be cleared.
    harness.viewport().setDocumentTyped(makeDoc3D("session-2"));
    harness.viewport().setMailbox(nullptr);

    const QImage afterDisconnect = harness.renderFrames(2, true);
    QVERIFY2(harness.viewport().renderError().isEmpty(),
             qPrintable(harness.viewport().renderError()));
    QVERIFY(!harness.viewport().frameTyped().has_value());
    QCOMPARE(harness.viewport().reportTyped().tick, std::uint64_t(0));
    QCOMPARE(harness.viewport().reportTyped().entitiesRendered, std::size_t(0));
    QCOMPARE(harness.viewport().reportTyped().vertices.value_or(0), std::size_t(0));
    QVERIFY(!afterDisconnect.isNull());
    const QColor clearedCenter =
        afterDisconnect.pixelColor(afterDisconnect.width() / 2, afterDisconnect.height() / 2);
    QVERIFY(clearedCenter.red() < 40);

    // Reconnecting a fresh mailbox with a new frame resumes delivery.
    auto mailbox2 = std::make_shared<FrameMailbox>();
    mailbox2->publishTyped(makeFrame3D(3, 1));
    harness.viewport().setMailbox(mailbox2);
    harness.renderFrames(2);
    QVERIFY2(harness.viewport().renderError().isEmpty(),
             qPrintable(harness.viewport().renderError()));
    QCOMPARE(harness.viewport().reportTyped().tick, std::uint64_t(3));
    QCOMPARE(harness.viewport().reportTyped().entitiesRendered, std::size_t(1));
  }

  void replacingWithEmptyMailboxClearsStaleFrame3D() {
    OffscreenViewportHarness harness;
    QVERIFY2(harness.initialize(), "Offscreen QQuickRenderControl initialization failed");

    auto mailbox1 = std::make_shared<FrameMailbox>();
    mailbox1->publishTyped(makeFrame3D(19, 2));
    harness.viewport().setDocumentTyped(makeDoc3D("session-a"));
    harness.viewport().setMailbox(mailbox1);

    harness.renderFrames(2);
    QVERIFY2(harness.viewport().renderError().isEmpty(),
             qPrintable(harness.viewport().renderError()));
    QCOMPARE(harness.viewport().reportTyped().tick, std::uint64_t(19));
    QCOMPARE(harness.viewport().reportTyped().entitiesRendered, std::size_t(2));
    QVERIFY(harness.viewport().reportTyped().vertices.value_or(0) > 0);

    // Replace with a brand-new empty mailbox and a new document:
    // renderer must NOT retain session-a's framePtr_ entities.
    auto emptyMailbox = std::make_shared<FrameMailbox>();
    harness.viewport().setDocumentTyped(makeDoc3D("session-b"));
    harness.viewport().setMailbox(emptyMailbox);

    harness.renderFrames(2);
    QVERIFY2(harness.viewport().renderError().isEmpty(),
             qPrintable(harness.viewport().renderError()));
    QVERIFY(!harness.viewport().frameTyped().has_value());
    QCOMPARE(harness.viewport().reportTyped().tick, std::uint64_t(0));
    QCOMPARE(harness.viewport().reportTyped().entitiesRendered, std::size_t(0));
    QCOMPARE(harness.viewport().reportTyped().vertices.value_or(0), std::size_t(0));

    // Once session-b publishes its first frame, the viewport renders it.
    emptyMailbox->publishTyped(makeFrame3D(1, 1));
    harness.renderFrames(2);
    QVERIFY2(harness.viewport().renderError().isEmpty(),
             qPrintable(harness.viewport().renderError()));
    QCOMPARE(harness.viewport().reportTyped().tick, std::uint64_t(1));
    QCOMPARE(harness.viewport().reportTyped().entitiesRendered, std::size_t(1));
  }

  void replacingOrDisconnectingMailboxClearsStaleFrame2D() {
    OffscreenViewportHarness harness;
    QVERIFY2(harness.initialize(), "Offscreen QQuickRenderControl initialization failed");

    auto images = std::make_shared<RenderImages>();
    QImage spriteImg(4, 4, QImage::Format_RGBA8888);
    spriteImg.fill(Qt::red);
    (*images)["hero"] = spriteImg;
    auto mailbox1 = std::make_shared<FrameMailbox>();
    mailbox1->publishTyped(makeFrame2D(5, 1));
    harness.viewport().setImages(images);
    harness.viewport().setDocumentTyped(makeDoc2D("doc2d-1"));
    harness.viewport().setMailbox(mailbox1);

    harness.renderFrames(2);
    QVERIFY2(harness.viewport().renderError().isEmpty(),
             qPrintable(harness.viewport().renderError()));
    QCOMPARE(QString::fromStdString(harness.viewport().reportTyped().dimension), QString("2d"));
    QCOMPARE(harness.viewport().reportTyped().tick, std::uint64_t(5));
    QCOMPARE(harness.viewport().reportTyped().entitiesRendered, std::size_t(1));

    // Replace with an empty mailbox: stale 2D frame must be cleared.
    auto mailbox2 = std::make_shared<FrameMailbox>();
    harness.viewport().setDocumentTyped(makeDoc2D("doc2d-2"));
    harness.viewport().setMailbox(mailbox2);

    harness.renderFrames(2);
    QVERIFY2(harness.viewport().renderError().isEmpty(),
             qPrintable(harness.viewport().renderError()));
    QCOMPARE(harness.viewport().reportTyped().tick, std::uint64_t(0));
    QCOMPARE(harness.viewport().reportTyped().entitiesRendered, std::size_t(0));

    // Publishing to the replacement mailbox delivers the new 2D frame.
    mailbox2->publishTyped(makeFrame2D(6, 1));
    harness.renderFrames(2);
    QVERIFY2(harness.viewport().renderError().isEmpty(),
             qPrintable(harness.viewport().renderError()));
    QCOMPARE(harness.viewport().reportTyped().tick, std::uint64_t(6));
    QCOMPARE(harness.viewport().reportTyped().entitiesRendered, std::size_t(1));

    // Disconnecting the mailbox clears the 2D frame again.
    harness.viewport().setMailbox(nullptr);
    harness.renderFrames(2);
    QVERIFY2(harness.viewport().renderError().isEmpty(),
             qPrintable(harness.viewport().renderError()));
    QCOMPARE(harness.viewport().reportTyped().tick, std::uint64_t(0));
    QCOMPARE(harness.viewport().reportTyped().entitiesRendered, std::size_t(0));
  }

  void replacingMailboxClearsStaleSessionRenderError() {
    OffscreenViewportHarness harness;
    QVERIFY2(harness.initialize(), "Offscreen QQuickRenderControl initialization failed");

    // Publish a frame referencing an unprepared model to trigger a session render error.
    auto badMailbox = std::make_shared<FrameMailbox>();
    schema::NativeFrame3D badFrame = makeFrame3D(1, 0);
    schema::NativeFrameEntity3D badEntity;
    badEntity.id = "broken";
    schema::NativeFrameEntity3DVisualModel missingModel;
    missingModel.kind = "model";
    missingModel.assetId = "not-prepared";
    badEntity.visual = missingModel;
    badFrame.entities.push_back(std::move(badEntity));
    badMailbox->publishTyped(badFrame);

    harness.viewport().setDocumentTyped(makeDoc3D("doc-err"));
    harness.viewport().setModels(std::make_shared<RenderModels>());
    harness.viewport().setMailbox(badMailbox);

    harness.renderFrames(2);
    QVERIFY(!harness.viewport().renderError().isEmpty());

    // Replacing the mailbox with an empty one clears both the stale frame and
    // the stale session render error without needing a document reload.
    harness.viewport().setMailbox(std::make_shared<FrameMailbox>());
    harness.renderFrames(2);
    QVERIFY2(harness.viewport().renderError().isEmpty(),
             qPrintable(harness.viewport().renderError()));
    QCOMPARE(harness.viewport().reportTyped().tick, std::uint64_t(0));
    QCOMPARE(harness.viewport().reportTyped().entitiesRendered, std::size_t(0));
  }

  void replacingMailboxClearsStaleFrameAcrossDimensionsAndPbr() {
    OffscreenViewportHarness harness;
    QVERIFY2(harness.initialize(), "Offscreen QQuickRenderControl initialization failed");

    harness.viewport().setModels(std::make_shared<RenderModels>());
    harness.viewport().setImages(std::make_shared<RenderImages>());
    harness.viewport().setFonts(std::make_shared<RenderFonts>());

    // Session 1: 3D PBR frame (environment present -> Scene3D path).
    schema::NativeGameEnvironment3D env;
    env.background = "#10141c";
    env.ambient.color = "#ffffff";
    env.ambient.intensity = 1.0;
    env.sky = schema::NativeGameEnvironment3DSkyColor{.kind = "color"};
    env.shadows.enabled = false;
    env.postProcessing.enabled = true;
    env.postProcessing.toneMapping = "agx";
    env.postProcessing.antialias = "smaa";
    env.postProcessing.exposure = 1.0;

    auto doc3d = makeDoc3D("pbr-session");
    schema::NativeGameScene scene3d;
    scene3d.id = "main";
    scene3d.name = "Main";
    scene3d.environment = env;
    doc3d.scenes.push_back(std::move(scene3d));

    auto pbrFrame = makeFrame3D(42, 1);
    pbrFrame.environment = env;
    auto mailbox1 = std::make_shared<FrameMailbox>();
    mailbox1->publishTyped(pbrFrame);

    harness.viewport().setDocumentTyped(doc3d);
    harness.viewport().setMailbox(mailbox1);
    harness.renderFrames(2);
    QVERIFY2(harness.viewport().renderError().isEmpty(),
             qPrintable(harness.viewport().renderError()));
    QCOMPARE(harness.viewport().reportTyped().tick, std::uint64_t(42));
    QCOMPARE(harness.viewport().reportTyped().entitiesRendered, std::size_t(1));

    // Replacing with an empty mailbox in the same 3D PBR document clears the
    // stale Scene3D entities and tick.
    harness.viewport().setMailbox(std::make_shared<FrameMailbox>());
    harness.renderFrames(2);
    QVERIFY2(harness.viewport().renderError().isEmpty(),
             qPrintable(harness.viewport().renderError()));
    QCOMPARE(harness.viewport().reportTyped().tick, std::uint64_t(0));
    QCOMPARE(harness.viewport().reportTyped().entitiesRendered, std::size_t(0));

    // Re-attach the populated 3D mailbox, then switch to a 2D document with a
    // disconnected mailbox: fallback2d must not inherit the stale 3D tick.
    harness.viewport().setMailbox(mailbox1);
    harness.renderFrames(2);
    QCOMPARE(harness.viewport().reportTyped().tick, std::uint64_t(42));

    harness.viewport().setDocumentTyped(makeDoc2D("doc2d-after-3d"));
    harness.viewport().setMailbox(nullptr);
    harness.renderFrames(2);
    QVERIFY2(harness.viewport().renderError().isEmpty(),
             qPrintable(harness.viewport().renderError()));
    QCOMPARE(QString::fromStdString(harness.viewport().reportTyped().dimension), QString("2d"));
    QCOMPARE(harness.viewport().reportTyped().tick, std::uint64_t(0));
    QCOMPARE(harness.viewport().reportTyped().entitiesRendered, std::size_t(0));
  }

  void cameraOnlyDocumentUpdatePreservesPresentationState() {
    // Regression for A4-F8: updating camera-only document preview (resetPresentation = false)
    // must NOT reset transient GPU presentation state, whereas a real document transition does.
    OffscreenViewportHarness harness;
    QVERIFY2(harness.initialize(), "Offscreen QQuickRenderControl initialization failed");

    auto doc3d = makeDoc3D("doc-cam-cache");
    auto mailbox = std::make_shared<FrameMailbox>();
    mailbox->publishTyped(makeFrame3D(1, 1));

    harness.viewport().setDocumentTyped(doc3d);
    harness.viewport().setModels(std::make_shared<RenderModels>());
    harness.viewport().setMailbox(mailbox);
    harness.renderFrames(2);
    QVERIFY2(harness.viewport().renderError().isEmpty(),
             qPrintable(harness.viewport().renderError()));

    const auto resetsBefore = harness.viewport().rendererPresentationResets();

    // Camera pan/zoom updates pass resetPresentation = false.
    auto movedCamDoc = doc3d;
    auto cam = std::get<schema::NativeGameFixedCamera>(*movedCamDoc.camera);
    cam.position = {1.5, 0.5, 5.0};
    movedCamDoc.camera = cam;
    auto frame2 = makeFrame3D(1, 1);
    frame2.camera = cam;
    mailbox->publishTyped(frame2);
    harness.viewport().setDocumentTyped(movedCamDoc, false);
    harness.renderFrames(2);

    QCOMPARE(harness.viewport().rendererPresentationResets(), resetsBefore);

    // Explicit document replacement (default resetPresentation = true) DOES reset.
    harness.viewport().setDocumentTyped(makeDoc3D("doc-replaced"));
    harness.renderFrames(2);
    QVERIFY(harness.viewport().rendererPresentationResets() > resetsBefore);
  }

  void lazyFallback3dZeroAllocationIn2DAndPbr3DAndScene2dCacheHits() {
    // Regressions for R3-11, R4-13 (zero Fallback3D GPU allocation in 2D and PBR 3D),
    // R4-10 (Scene2DSubmissionKey cache hits on unchanged 2D snapshots), and R4-21
    // (single static upload of white texture + HUD quad per Fallback3D device init).
    OffscreenViewportHarness harness;
    QVERIFY2(harness.initialize(), "Offscreen QQuickRenderControl initialization failed");

    auto images = std::make_shared<RenderImages>();
    QImage spriteImg(4, 4, QImage::Format_RGBA8888_Premultiplied);
    spriteImg.fill(Qt::red);
    (*images)["hero"] = spriteImg;
    auto mailbox2d = std::make_shared<FrameMailbox>();
    mailbox2d->publishTyped(makeFrame2D(1, 1));

    auto &vp = harness.viewport();
    vp.setImages(images);
    vp.setDocumentTyped(makeDoc2D("doc2d-lazy"));
    vp.setMailbox(mailbox2d);

    harness.renderFrames(2);
    QVERIFY2(vp.renderError().isEmpty(), qPrintable(vp.renderError()));
    QVERIFY2(!vp.fallback3dHasGpuResources(), "2D viewport must not allocate Fallback3D GPU state");
    QCOMPARE(vp.fallback3dPipelineBuilds(), std::uint64_t(0));
    QVERIFY2(vp.rendererHasGpuResources(), "2D viewport must report Scene2D GPU readiness");
    const auto recreates2d = vp.gpuRecreateCount();
    QVERIFY(recreates2d >= 1);

    // Unchanged 2D snapshot must hit Scene2D's committed submission cache (R4-10).
    harness.renderFrames(3);
    QVERIFY2(vp.scene2dSubmissionCacheHits() >= 2,
             "Expected Scene2DSubmissionKey cache hits across unchanged 2D redraws");

    // Suspend & resume in 2D releases Scene2D and recreates it without touching Fallback3D.
    vp.suspendGraphics();
    harness.renderFrames(1);
    QVERIFY(!vp.rendererHasGpuResources());
    QVERIFY(!vp.fallback3dHasGpuResources());
    vp.resumeGraphics();
    harness.renderFrames(2);
    QVERIFY(vp.rendererHasGpuResources());
    QVERIFY(vp.gpuRecreateCount() > recreates2d);
    QVERIFY(!vp.fallback3dHasGpuResources());

    // PBR 3D (with scene.environment) must also keep Fallback3D completely unallocated.
    vp.setModels(std::make_shared<RenderModels>());
    vp.setFonts(std::make_shared<RenderFonts>());
    schema::NativeGameEnvironment3D env;
    env.background = "#10141c";
    env.ambient.color = "#ffffff";
    env.ambient.intensity = 1.0;
    env.sky = schema::NativeGameEnvironment3DSkyColor{.kind = "color"};
    env.shadows.enabled = false;
    env.postProcessing.enabled = true;
    env.postProcessing.toneMapping = "agx";
    env.postProcessing.antialias = "smaa";
    env.postProcessing.exposure = 1.0;

    auto docPbr = makeDoc3D("doc-pbr-lazy");
    schema::NativeGameScene pbrScene;
    pbrScene.id = "main";
    pbrScene.name = "Main";
    pbrScene.environment = env;
    docPbr.scenes.push_back(std::move(pbrScene));
    auto pbrFrame = makeFrame3D(2, 1);
    pbrFrame.environment = env;
    auto mailboxPbr = std::make_shared<FrameMailbox>();
    mailboxPbr->publishTyped(pbrFrame);

    vp.setDocumentTyped(docPbr);
    vp.setMailbox(mailboxPbr);
    harness.renderFrames(2);
    QVERIFY2(vp.renderError().isEmpty(), qPrintable(vp.renderError()));
    QVERIFY2(!vp.fallback3dHasGpuResources(), "PBR 3D viewport must not allocate Fallback3D");
    QCOMPARE(vp.fallback3dPipelineBuilds(), std::uint64_t(0));

    // Only a no-environment 3D document allocates Fallback3D, and uploads static GPU data once.
    auto mailboxFallback = std::make_shared<FrameMailbox>();
    mailboxFallback->publishTyped(makeFrame3D(3, 2));
    vp.setDocumentTyped(makeDoc3D("doc-fallback-3d"));
    vp.setMailbox(mailboxFallback);
    harness.renderFrames(4);
    QVERIFY2(vp.renderError().isEmpty(), qPrintable(vp.renderError()));
    QVERIFY(vp.fallback3dHasGpuResources());
    QCOMPARE(vp.fallback3dStaticUploads(), std::uint64_t(1));
  }

  void fallback3dEmptyHudSkippedUnchangedHudCachedAndResizeRetainsPipelines() {
    // Regressions for R3-16 (skip empty HUD, cache unchanged HUD) and R3-12
    // (retain compatible fallback pipelines across viewport resize).
    OffscreenViewportHarness harness({128, 128});
    QVERIFY2(harness.initialize(), "Offscreen QQuickRenderControl initialization failed");

    auto doc = makeDoc3D("doc-hud-opt");
    auto mailbox = std::make_shared<FrameMailbox>();
    mailbox->publishTyped(makeFrame3D(1, 2));

    auto &vp = harness.viewport();
    vp.setDocumentTyped(doc);
    vp.setMailbox(mailbox);
    harness.renderFrames(2);
    QVERIFY2(vp.renderError().isEmpty(), qPrintable(vp.renderError()));
    QCOMPARE(vp.fallback3dHudUploads(), std::uint64_t(0));
    // Two adjacent untextured boxes merge into 1 draw; empty HUD adds 0 draws (R3-16 / R4-21).
    QCOMPARE(vp.reportTyped().drawCalls, std::size_t(1));

    // Add a HUD text widget referencing {score} (NOT {tick}).
    schema::NativeGameHudWidgetText scoreWidget;
    scoreWidget.kind = "text";
    scoreWidget.text = "Score: {score}";
    scoreWidget.bounds = {0.05, 0.05, 0.5, 0.2};
    doc.hud.push_back(scoreWidget);
    vp.setDocumentTyped(doc, false);

    auto f1 = makeFrame3D(1, 1);
    f1.score = 10.0;
    mailbox->publishTyped(f1);
    harness.renderFrames(2);
    QVERIFY2(vp.renderError().isEmpty(), qPrintable(vp.renderError()));
    QCOMPARE(vp.fallback3dHudUploads(), std::uint64_t(1));
    QCOMPARE(vp.reportTyped().drawCalls, std::size_t(2));

    // Advancing tick with identical score must NOT re-upload HUD.
    auto f2 = makeFrame3D(2, 1);
    f2.score = 10.0;
    mailbox->publishTyped(f2);
    harness.renderFrames(2);
    QCOMPARE(vp.fallback3dHudUploads(), std::uint64_t(1));

    // Changing score DOES re-upload HUD once.
    auto f3 = makeFrame3D(3, 1);
    f3.score = 25.0;
    mailbox->publishTyped(f3);
    harness.renderFrames(2);
    QCOMPARE(vp.fallback3dHudUploads(), std::uint64_t(2));

    // Resizing target must retain compatible mesh and HUD pipelines (zero new builds, R3-12).
    const auto pipelinesBeforeResize = vp.fallback3dPipelineBuilds();
    QVERIFY(harness.resizeTarget({256, 192}));
    harness.renderFrames(2);
    QVERIFY2(vp.renderError().isEmpty(), qPrintable(vp.renderError()));
    QCOMPARE(vp.reportTyped().width.value_or(0), 256);
    QCOMPARE(vp.reportTyped().height.value_or(0), 192);
    QCOMPARE(vp.fallback3dPipelineBuilds(), pipelinesBeforeResize);
    QCOMPARE(vp.fallback3dHudUploads(), std::uint64_t(3));
  }

  void fallback3dDemandDrivenTexturesReplacementInvalidationAndTransactionalRollback() {
    // Regressions for R3-14 (demand-driven textures & replacement invalidation) and
    // R3-15 / R4-17 (transactional rollback on upload failure).
    auto makePngBytes = [](QColor color) -> std::vector<std::uint8_t> {
      QImage img(4, 4, QImage::Format_RGBA8888);
      img.fill(color);
      QByteArray ba;
      QBuffer buf(&ba);
      buf.open(QIODevice::WriteOnly);
      img.save(&buf, "PNG");
      return std::vector<std::uint8_t>(ba.begin(), ba.end());
    };
    auto makeQuadModel = [](std::vector<std::uint8_t> pngBytes) -> std::shared_ptr<PreparedModel> {
      auto model = std::make_shared<PreparedModel>();
      ModelImage img;
      img.bytes = std::move(pngBytes);
      model->images.push_back(std::move(img));
      ModelMaterial mat;
      mat.color = {1.0F, 1.0F, 1.0F, 1.0F};
      mat.image = 0;
      model->materials.push_back(mat);
      ModelPrimitive prim;
      prim.material = 0;
      prim.vertices = {
          {{-1.5F, -1.5F, 0.0F}, {0.0F, 0.0F, 1.0F}, {0.0F, 0.0F}, {1, 1, 1, 1}},
          {{1.5F, -1.5F, 0.0F}, {0.0F, 0.0F, 1.0F}, {1.0F, 0.0F}, {1, 1, 1, 1}},
          {{1.5F, 1.5F, 0.0F}, {0.0F, 0.0F, 1.0F}, {1.0F, 1.0F}, {1, 1, 1, 1}},
          {{-1.5F, 1.5F, 0.0F}, {0.0F, 0.0F, 1.0F}, {0.0F, 1.0F}, {1, 1, 1, 1}},
      };
      prim.indices = {0, 1, 2, 0, 2, 3};
      model->meshes.push_back({std::move(prim)});
      ModelNode node;
      node.local = {1.0F, 0.0F, 0.0F, 0.0F, 0.0F, 1.0F, 0.0F, 0.0F,
                    0.0F, 0.0F, 1.0F, 0.0F, 0.0F, 0.0F, 0.0F, 1.0F};
      node.mesh = 0;
      model->nodes.push_back(node);
      model->roots.push_back(0);
      return model;
    };

    OffscreenViewportHarness harness;
    QVERIFY2(harness.initialize(), "Offscreen QQuickRenderControl initialization failed");

    auto models1 = std::make_shared<RenderModels>();
    (*models1)["used-model"] = makeQuadModel(makePngBytes(QColor(240, 20, 20)));
    (*models1)["unused-model"] = makeQuadModel(makePngBytes(QColor(20, 20, 240)));

    auto frame = makeFrame3D(1, 0);
    schema::NativeFrameEntity3D entity;
    entity.id = "quad";
    schema::NativeFrameEntity3DVisualModel vis;
    vis.kind = "model";
    vis.assetId = "used-model";
    entity.visual = vis;
    frame.entities.push_back(std::move(entity));

    auto mailbox = std::make_shared<FrameMailbox>();
    mailbox->publishTyped(frame);

    auto &vp = harness.viewport();
    vp.setDocumentTyped(makeDoc3D("doc-tex-demand"));
    vp.setModels(models1);
    vp.setMailbox(mailbox);

    const QImage redImg = harness.renderFrames(2, true);
    QVERIFY2(vp.renderError().isEmpty(), qPrintable(vp.renderError()));
    // Only the referenced model's texture must be resident (unused-model skipped).
    QCOMPARE(vp.fallback3dResidentTextures(), std::size_t(1));
    const QColor redCenter = redImg.pixelColor(redImg.width() / 2, redImg.height() / 2);
    QVERIFY2(redCenter.red() > redCenter.green() + 40,
             qPrintable(QString("Expected red center, got (%1,%2,%3)")
                            .arg(redCenter.red())
                            .arg(redCenter.green())
                            .arg(redCenter.blue())));

    // Replace model map with GREEN image under the SAME asset ID and image index 0.
    auto models2 = std::make_shared<RenderModels>();
    (*models2)["used-model"] = makeQuadModel(makePngBytes(QColor(20, 240, 20)));
    vp.setModels(models2);

    const QImage greenImg = harness.renderFrames(2, true);
    QVERIFY2(vp.renderError().isEmpty(), qPrintable(vp.renderError()));
    QCOMPARE(vp.fallback3dResidentTextures(), std::size_t(1));
    const QColor greenCenter = greenImg.pixelColor(greenImg.width() / 2, greenImg.height() / 2);
    QVERIFY2(greenCenter.green() > greenCenter.red() + 40,
             qPrintable(QString("Expected green center after replacement, got (%1,%2,%3)")
                            .arg(greenCenter.red())
                            .arg(greenCenter.green())
                            .arg(greenCenter.blue())));

    // Inject corrupt image bytes: transactional rollback must leave zero staged surfaces.
    auto modelsBad = std::make_shared<RenderModels>();
    (*modelsBad)["used-model"] = makeQuadModel(std::vector<std::uint8_t>{0x00, 0x01, 0x02, 0x03});
    vp.setModels(modelsBad);
    harness.renderFrames(2);
    QVERIFY(!vp.renderError().isEmpty());
    QCOMPARE(vp.fallback3dResidentTextures(), std::size_t(0));

    // Recover by supplying valid models again.
    vp.setModels(models2);
    harness.renderFrames(2);
    QVERIFY2(vp.renderError().isEmpty(), qPrintable(vp.renderError()));
    QCOMPARE(vp.fallback3dResidentTextures(), std::size_t(1));
  }

  void sharedDocumentSnapshotMailboxSerialAndCachedCameraGizmo() {
    // Regressions for R3-1/R4-19 (shared immutable doc snapshot), R3-6/R3-7 (mailbox
    // publicationSerial + latestFrameShared), R3-8 (report sync copy gating), and R3-20
    // (cached camera basis and gizmo hit testing).
    OffscreenViewportHarness harness;
    QVERIFY2(harness.initialize(), "Offscreen QQuickRenderControl initialization failed");

    auto mailbox = std::make_shared<FrameMailbox>();
    QCOMPARE(mailbox->publicationSerial(), std::uint64_t(0));
    mailbox->publishTyped(makeFrame3D(1, 1));
    QCOMPARE(mailbox->publicationSerial(), std::uint64_t(1));
    const auto snap1 = mailbox->latestSnapshot();
    QVERIFY(snap1.frame != nullptr);
    QCOMPARE(snap1.publicationSerial, std::uint64_t(1));

    auto docPtr = std::make_shared<const schema::NativeGameDocument>(makeDoc3D("shared-doc"));
    auto &vp = harness.viewport();
    vp.setDocumentTyped(docPtr);
    vp.setMailbox(mailbox);
    QCOMPARE(vp.currentDocumentSnapshotIdentity(), static_cast<const void *>(docPtr.get()));
    QCOMPARE(vp.latestFrameShared().get(), snap1.frame.get());

    harness.renderFrames(2);
    const auto docSyncsAfterFirst = vp.documentSnapshotSyncCount();
    QVERIFY(docSyncsAfterFirst >= 1);

    // Passing identical shared snapshot with resetPresentation=false must not re-sync doc.
    vp.setDocumentTyped(docPtr, false);
    harness.renderFrames(1);
    QCOMPARE(vp.documentSnapshotSyncCount(), docSyncsAfterFirst);

    // Cached 3D camera basis returns consistent orthonormal axes.
    const QVector3D r1 = vp.cameraRightAxis();
    const QVector3D u1 = vp.cameraUpAxis();
    const QVector3D f1 = vp.cameraForwardAxis();
    QVERIFY(std::abs(QVector3D::dotProduct(r1, u1)) < 1e-4F);
    QVERIFY(std::abs(QVector3D::dotProduct(r1, f1)) < 1e-4F);
    QVERIFY(std::abs(f1.z() + 1.0F) < 1e-4F);

    // Out-of-bounds pick coordinates complete with empty entity ID cleanly.
    QSignalSpy pickSpy(&vp, &GameViewport::entityPickedTagged);
    vp.requestPickTagged(128.0F, 128.0F, 901);
    vp.requestPickTagged(-5.0F, 10.0F, 902);
    harness.renderFrames(2);
    QCoreApplication::processEvents();
    QCOMPARE(pickSpy.count(), 2);
    QCOMPARE(pickSpy.at(0).at(0).toULongLong(), quint64(901));
    QCOMPARE(pickSpy.at(0).at(1).toString(), QString());
    QCOMPARE(pickSpy.at(1).at(0).toULongLong(), quint64(902));
    QCOMPARE(pickSpy.at(1).at(1).toString(), QString());

    mailbox->clear();
    QCOMPARE(mailbox->publicationSerial(), std::uint64_t(2));
  }
};

int main(int argc, char **argv) {
  QGuiApplication app(argc, argv);
  GameViewportTest test;
  return QTest::qExec(&test, argc, argv);
}

#include "GameViewportTest.moc"
