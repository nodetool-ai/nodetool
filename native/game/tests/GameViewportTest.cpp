#include "render/GameViewport.h"
#include <QCoreApplication>
#include <QGuiApplication>
#include <QImage>
#include <QQuickRenderControl>
#include <QQuickRenderTarget>
#include <QQuickWindow>
#include <QtTest>
#include <memory>
#include <rhi/qrhi.h>
#include <string>
#include <utility>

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
};

int main(int argc, char **argv) {
  QGuiApplication app(argc, argv);
  GameViewportTest test;
  return QTest::qExec(&test, argc, argv);
}

#include "GameViewportTest.moc"
