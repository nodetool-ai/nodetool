#include "core/Session.h"
#include "document/Document.h"
#include "render/GameViewport.h"
#include "render/PostFX3D.h"
#include "render/RenderProfile.h"
#include "render/Scene3D.h"
#include <QCoreApplication>
#include <QGuiApplication>
#include <QQuickRenderControl>
#include <QQuickRenderTarget>
#include <QQuickWindow>
#include <QtTest>
#include <cmath>
#include <fstream>
#include <memory>
#include <rhi/qrhi.h>
#include <sstream>
#include <string>
#include <utility>
#include <vector>

using namespace nodetool::game;

namespace {

schema::NativeGameDocument loadPlaygroundFullDocument() {
  std::ifstream file(GAME_PLAYGROUND_FULL_FIXTURE);
  if (!file) {
    throw std::runtime_error(std::string("Cannot open fixture: ") + GAME_PLAYGROUND_FULL_FIXTURE);
  }
  std::ostringstream buffer;
  buffer << file.rdbuf();
  return parseDocumentText(buffer.str());
}

// Thread affinity: Qt GUI/render test thread only.
struct OffscreenRhiTarget {
  std::unique_ptr<QRhi> rhi;
  std::unique_ptr<QRhiTexture> color;
  std::unique_ptr<QRhiRenderBuffer> depth;
  std::unique_ptr<QRhiTextureRenderTarget> target;
  std::unique_ptr<QRhiRenderPassDescriptor> pass;

  bool init(QRhi::Implementation backend, QSize size) {
    if (backend == QRhi::Null) {
      QRhiNullInitParams params;
      rhi.reset(QRhi::create(QRhi::Null, &params));
    }
#ifdef Q_OS_MACOS
    else if (backend == QRhi::Metal) {
      QRhiMetalInitParams params;
      rhi.reset(QRhi::create(QRhi::Metal, &params));
    }
#endif
    else {
      return false;
    }
    if (!rhi) {
      return false;
    }
    color.reset(rhi->newTexture(QRhiTexture::RGBA8, size, 1,
                                QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
    depth.reset(rhi->newRenderBuffer(QRhiRenderBuffer::DepthStencil, size));
    if (!color->create() || !depth->create()) {
      return false;
    }
    QRhiTextureRenderTargetDescription desc{QRhiColorAttachment(color.get())};
    desc.setDepthStencilBuffer(depth.get());
    target.reset(rhi->newTextureRenderTarget(desc));
    pass.reset(target->newCompatibleRenderPassDescriptor());
    target->setRenderPassDescriptor(pass.get());
    return target->create();
  }

  RenderReport renderOnce(Scene3D &scene, const schema::NativeGame3dDocument &doc,
                          const schema::NativeFrame3D &frame,
                          const std::shared_ptr<const SceneModels3D> &models,
                          const std::shared_ptr<const RenderImages> &images,
                          const std::shared_ptr<const RenderFonts> &fonts) {
    QRhiCommandBuffer *cb = nullptr;
    if (rhi->beginOffscreenFrame(&cb) != QRhi::FrameOpSuccess) {
      throw std::runtime_error("beginOffscreenFrame failed");
    }
    RenderReport report;
    try {
      report = scene.renderTyped(rhi.get(), cb, target.get(), doc, frame, models, images, fonts);
    } catch (...) {
      (void)rhi->endOffscreenFrame();
      throw;
    }
    if (rhi->endOffscreenFrame() != QRhi::FrameOpSuccess) {
      throw std::runtime_error("endOffscreenFrame failed");
    }
    rhi->finish();
    return report;
  }
};

// Thread affinity: Qt GUI thread only.
class OffscreenViewportHarness {
public:
  explicit OffscreenViewportHarness(QSize size = {256, 192}) : size_(size), window_(&control_) {}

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
    QRhiTextureRenderTargetDescription description{QRhiColorAttachment(colorTexture_.get())};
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

  void renderFrames(int count = 2) {
    Q_ASSERT(initialized_);
    for (int i = 0; i < count; ++i) {
      viewport_.update();
      QCoreApplication::processEvents();
      control_.polishItems();
      control_.beginFrame();
      control_.sync();
      control_.render();
      control_.endFrame();
    }
    QCoreApplication::processEvents();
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

} // namespace

// Thread affinity: Qt GUI thread only (QTest suite).
class RenderProfileTest final : public QObject {
  Q_OBJECT
private slots:
  void presetDefaultsAndSanitization() {
    const auto high = makeRenderProfile(RenderProfilePreset::DesktopHigh);
    const auto med = makeRenderProfile(RenderProfilePreset::DesktopMedium);
    const auto mob = makeRenderProfile(RenderProfilePreset::MobileBaseline);
    const auto low = makeRenderProfile(RenderProfilePreset::MobileLow);

    QCOMPARE(renderProfilePresetName(high.preset), std::string_view("desktop-high"));
    QCOMPARE(renderProfilePresetName(med.preset), std::string_view("desktop-medium"));
    QCOMPARE(renderProfilePresetName(mob.preset), std::string_view("mobile-baseline"));
    QCOMPARE(renderProfilePresetName(low.preset), std::string_view("mobile-low"));

    QCOMPARE(parseRenderProfilePreset("desktop-high"),
             std::optional<RenderProfilePreset>(RenderProfilePreset::DesktopHigh));
    QCOMPARE(parseRenderProfilePreset("DesktopMedium"),
             std::optional<RenderProfilePreset>(RenderProfilePreset::DesktopMedium));
    QCOMPARE(parseRenderProfilePreset("mobile-baseline"),
             std::optional<RenderProfilePreset>(RenderProfilePreset::MobileBaseline));
    QCOMPARE(parseRenderProfilePreset("low"),
             std::optional<RenderProfilePreset>(RenderProfilePreset::MobileLow));
    QVERIFY(!parseRenderProfilePreset("ultra-invalid").has_value());

    // Monotonic quality and GPU memory budget ceilings.
    QVERIFY(high.maxShadowMapSize >= med.maxShadowMapSize);
    QVERIFY(med.maxShadowMapSize >= mob.maxShadowMapSize);
    QVERIFY(high.maxShadowCascades >= med.maxShadowCascades);
    QVERIFY(high.maxTextureBytes > med.maxTextureBytes);
    QVERIFY(med.maxTextureBytes > mob.maxTextureBytes);
    QVERIFY(mob.maxTextureBytes > low.maxTextureBytes);
    QVERIFY(high.maxMeshBytes > med.maxMeshBytes);
    QVERIFY(med.maxMeshBytes > mob.maxMeshBytes);
    QVERIFY(mob.maxMeshBytes > low.maxMeshBytes);
    QVERIFY(high.maxPostFxTargetBytes > low.maxPostFxTargetBytes);
    QVERIFY(high.shadowsEnabled && high.bloomEnabled && high.smaaEnabled && high.gtaoAllowed);
    QVERIFY(mob.shadowsEnabled && !mob.bloomEnabled && mob.smaaEnabled && !mob.gtaoAllowed);
    QVERIFY(!low.shadowsEnabled && !low.bloomEnabled && !low.smaaEnabled && !low.gtaoAllowed);

    // Sanitization clamps NaN/Inf/out-of-range inputs deterministically.
    RenderProfile dirty = high;
    dirty.resolutionScale = std::numeric_limits<float>::quiet_NaN();
    dirty.minResolutionScale = 0.1F;
    dirty.maxResolutionScale = 2.5F;
    dirty.maxShadowMapSize = 99999;
    dirty.maxShadowCascades = 99;
    dirty.targetFrameTimeMs = -5.0;
    dirty.postProcessingEnabled = false;
    dirty.bloomEnabled = true;
    dirty.smaaEnabled = true;
    const auto clean = sanitizeRenderProfile(dirty);
    QVERIFY(clean.minResolutionScale >= RenderProfile::kMinAllowedResolutionScale);
    QVERIFY(clean.maxResolutionScale <= RenderProfile::kMaxAllowedResolutionScale);
    QVERIFY(clean.resolutionScale >= clean.minResolutionScale &&
            clean.resolutionScale <= clean.maxResolutionScale);
    QCOMPARE(clean.maxShadowMapSize, 2048);
    QCOMPARE(clean.maxShadowCascades, 4);
    QVERIFY(clean.targetFrameTimeMs >= 4.0);
    QVERIFY(!clean.bloomEnabled && !clean.smaaEnabled && !clean.vignetteEnabled);
  }

  void dynamicResolutionAdaptation() {
    // Fixed scale on DesktopHigh ignores frame time spikes.
    DynamicResolutionController fixedCtrl(makeRenderProfile(RenderProfilePreset::DesktopHigh));
    for (int i = 0; i < 10; ++i) {
      QCOMPARE(fixedCtrl.observeFrameTimeMs(40.0), 1.0F);
    }
    QCOMPARE(fixedCtrl.scaleChangeCount(), std::uint64_t(0));

    // Adaptive scale on DesktopMedium steps down on GPU budget overruns and recovers cleanly.
    auto med = makeRenderProfile(RenderProfilePreset::DesktopMedium);
    med.minResolutionScale = 0.50F;
    med.maxResolutionScale = 1.00F;
    med.resolutionScale = 1.00F;
    med.targetFrameTimeMs = 16.67;
    DynamicResolutionController ctrl(med);
    QCOMPARE(ctrl.currentScale(), 1.0F);

    for (int i = 0; i < 12; ++i) {
      (void)ctrl.observeFrameTimeMs(28.0);
    }
    const float reduced = ctrl.currentScale();
    QVERIFY2(reduced < 0.85F && reduced >= 0.50F, "Dynamic resolution must scale down under load");
    QVERIFY(ctrl.scaleChangeCount() > 0);

    // Feed sustained fast frames -> recovers upward.
    for (int i = 0; i < 40; ++i) {
      (void)ctrl.observeFrameTimeMs(7.5);
    }
    QVERIFY2(ctrl.currentScale() > reduced, "Dynamic resolution must recover when headroom returns");
    QVERIFY(ctrl.currentScale() <= 1.0F);

    const QSize scaled = computeScaledRenderSize({1280, 720}, 0.50F);
    QCOMPARE(scaled, QSize(640, 360));
  }

  void scalableProfilesApplyToScene3DOnNullAndMetal() {
    const auto doc = loadPlaygroundFullDocument();
    const auto &doc3d = std::get<schema::NativeGame3dDocument>(doc);
    Session session(doc, 42);
    (void)session.joinPlayer(0);
    const auto frame = std::get<schema::NativeFrame3D>(session.stepTyped({}));

    auto models = std::make_shared<SceneModels3D>();
    auto images = std::make_shared<RenderImages>();
    auto fonts = std::make_shared<RenderFonts>();

    std::vector<QRhi::Implementation> backends = {QRhi::Null};
#ifdef Q_OS_MACOS
    backends.push_back(QRhi::Metal);
#endif

    for (const auto backend : backends) {
      OffscreenRhiTarget gpu;
      if (!gpu.init(backend, {320, 240})) {
        if (backend == QRhi::Null) {
          QFAIL("QRhi::Null initialization failed");
        }
        continue;
      }

      Scene3D scene;
      scene.setGtaoEnabled(true);

      // 1. DesktopHigh: 4 directional cascades + 6 point shadow faces = 10 layers, 2048px, bloom,
      // SMAA, full-res GTAO.
      scene.setRenderProfilePreset(RenderProfilePreset::DesktopHigh);
      const auto rHigh = gpu.renderOnce(scene, doc3d, frame, models, images, fonts);
      QCOMPARE(rHigh.shadowMapSize.value_or(0), 2048);
      QCOMPARE(rHigh.shadowLayers.value_or(0), std::size_t(10));
      QVERIFY(rHigh.shadowDrawCalls.value_or(0) > 0);
      QVERIFY(rHigh.postfx.has_value() && rHigh.postfx->active && rHigh.postfx->bloom);
      QCOMPARE(rHigh.smaa.value_or(""), std::string("1x-medium"));
      QCOMPARE(rHigh.gtaoEnabled.value_or(false), true);
      QCOMPARE(scene.activeRenderSize(), QSize(320, 240));
      QCOMPARE(rHigh.imageGpuByteBudget.value_or(0),
               makeRenderProfile(RenderProfilePreset::DesktopHigh).maxTextureBytes);

      // 2. DesktopMedium: 2 directional cascades + 6 point faces = 8 layers, 1024px, half-res GTAO.
      scene.setRenderProfilePreset(RenderProfilePreset::DesktopMedium);
      const auto rMed = gpu.renderOnce(scene, doc3d, frame, models, images, fonts);
      QCOMPARE(rMed.shadowMapSize.value_or(0), 1024);
      QCOMPARE(rMed.shadowLayers.value_or(0), std::size_t(8));
      QVERIFY(rMed.postfx.has_value() && rMed.postfx->active && rMed.postfx->bloom);
      QCOMPARE(rMed.gtaoEnabled.value_or(false), true);
      QVERIFY(rMed.gtaoTextureBytes.value_or(0) < rHigh.gtaoTextureBytes.value_or(0));

      // Drive dynamic resolution down via GPU frame time feedback.
      for (int i = 0; i < 8; ++i) {
        scene.recordGpuFrameTimeMs(30.0);
      }
      const auto rMedScaled = gpu.renderOnce(scene, doc3d, frame, models, images, fonts);
      QVERIFY(scene.activeResolutionScale() < 1.0F);
      QVERIFY(scene.activeRenderSize().width() < 320);
      QCOMPARE(rMedScaled.width.value_or(0), 320);
      QCOMPARE(rMedScaled.height.value_or(0), 240);

      // 3. MobileBaseline: 2 cascades, 0 point shadows, 512px, no bloom, no GTAO, SMAA active.
      scene.setRenderProfilePreset(RenderProfilePreset::MobileBaseline);
      const auto rMob = gpu.renderOnce(scene, doc3d, frame, models, images, fonts);
      QCOMPARE(rMob.shadowMapSize.value_or(0), 512);
      QCOMPARE(rMob.shadowLayers.value_or(0), std::size_t(2));
      QVERIFY(rMob.postfx.has_value() && rMob.postfx->active && !rMob.postfx->bloom);
      QCOMPARE(rMob.smaa.value_or(""), std::string("1x-medium"));
      QCOMPARE(rMob.gtaoEnabled.value_or(true), false);
      QVERIFY(scene.activeRenderSize().width() < 320);

      // 4. MobileLow: shadows disabled, PostFX/SMAA/bloom/GTAO disabled, zero shadow & post target
      // bytes, strictly fewer total draw calls.
      scene.setRenderProfilePreset(RenderProfilePreset::MobileLow);
      const auto rLow = gpu.renderOnce(scene, doc3d, frame, models, images, fonts);
      QCOMPARE(rLow.shadowMapSize.value_or(-1), 0);
      QCOMPARE(rLow.shadowLayers.value_or(99), std::size_t(0));
      QCOMPARE(rLow.shadowDrawCalls.value_or(99), std::size_t(0));
      QVERIFY(rLow.postfx.has_value() && !rLow.postfx->active);
      QCOMPARE(rLow.smaa.value_or(""), std::string("off"));
      QCOMPARE(rLow.targetBytes.value_or(99), std::size_t(0));
      QCOMPARE(rLow.gtaoEnabled.value_or(true), false);
      QVERIFY(rLow.totalDrawCalls.value_or(999) < rHigh.totalDrawCalls.value_or(0));

      // 5. GPU memory ceiling enforcement: tighter PostFX budget throws resource_limit cleanly,
      // and switching to MobileLow recovers immediately.
      RenderProfile tight = makeRenderProfile(RenderProfilePreset::DesktopHigh);
      tight.maxPostFxTargetBytes = 1024ULL * 1024ULL;
      scene.setRenderProfile(tight);
      // 320x240 PostFX with bloom needs ~2.8 MiB > 1 MiB ceiling -> must throw resource_limit.
      bool threwBudget = false;
      try {
        (void)gpu.renderOnce(scene, doc3d, frame, models, images, fonts);
      } catch (const Error &err) {
        threwBudget = (err.code == "resource_limit");
      }
      QVERIFY2(threwBudget, "Tight PostFX target byte budget must enforce resource_limit");

      scene.setRenderProfilePreset(RenderProfilePreset::MobileLow);
      const auto recovered = gpu.renderOnce(scene, doc3d, frame, models, images, fonts);
      QVERIFY(recovered.entitiesRendered > 0 && recovered.entitiesRendered <= rHigh.entitiesRendered);
    }
  }

  void gpuSuspensionAndCleanRecreationOnNullAndMetal() {
    const auto doc = loadPlaygroundFullDocument();
    const auto &doc3d = std::get<schema::NativeGame3dDocument>(doc);
    Session session(doc, 7);
    (void)session.joinPlayer(0);
    const auto frame = std::get<schema::NativeFrame3D>(session.stepTyped({}));

    auto models = std::make_shared<SceneModels3D>();
    auto images = std::make_shared<RenderImages>();
    auto fonts = std::make_shared<RenderFonts>();

    std::vector<QRhi::Implementation> backends = {QRhi::Null};
#ifdef Q_OS_MACOS
    backends.push_back(QRhi::Metal);
#endif

    for (const auto backend : backends) {
      auto gpu = std::make_unique<OffscreenRhiTarget>();
      if (!gpu->init(backend, {256, 192})) {
        if (backend == QRhi::Null) {
          QFAIL("QRhi::Null initialization failed");
        }
        continue;
      }

      Scene3D scene;
      scene.setRenderProfilePreset(RenderProfilePreset::DesktopMedium);
      QVERIFY(!scene.hasGpuResources());

      const auto r1 = gpu->renderOnce(scene, doc3d, frame, models, images, fonts);
      QVERIFY(scene.hasGpuResources());
      QCOMPARE(scene.gpuRecreateCount(), std::uint64_t(1));
      QVERIFY(r1.entitiesRendered > 0);

      // Suspend GPU resources (simulating app backgrounding) and recreate on the same QRhi.
      scene.suspendGpuResources();
      QVERIFY(!scene.hasGpuResources());
      QCOMPARE(scene.gpuSuspendCount(), std::uint64_t(1));

      const auto r2 = gpu->renderOnce(scene, doc3d, frame, models, images, fonts);
      QVERIFY(scene.hasGpuResources());
      QCOMPARE(scene.gpuRecreateCount(), std::uint64_t(2));
      QCOMPARE(r2.entitiesRendered, r1.entitiesRendered);

      // Suspend again, destroy QRhi completely (surface/device loss), create a brand-new QRhi.
      scene.suspendGpuResources();
      QVERIFY(!scene.hasGpuResources());
      gpu.reset();

      gpu = std::make_unique<OffscreenRhiTarget>();
      QVERIFY(gpu->init(backend, {256, 192}));
      const auto r3 = gpu->renderOnce(scene, doc3d, frame, models, images, fonts);
      QVERIFY(scene.hasGpuResources());
      QCOMPARE(scene.gpuRecreateCount(), std::uint64_t(3));
      QCOMPARE(r3.entitiesRendered, r1.entitiesRendered);
    }
  }

  void gameViewportSuspendResumeAndEpochReset() {
    OffscreenViewportHarness harness({256, 192});
    QVERIFY2(harness.initialize(), "Offscreen QQuickRenderControl initialization failed");

    const auto doc = loadPlaygroundFullDocument();
    Session session(doc, 11);
    (void)session.joinPlayer(0);
    auto frame1 = session.stepTyped({});

    auto mailbox = std::make_shared<FrameMailbox>();
    mailbox->publishTyped(frame1);

    auto &vp = harness.viewport();
    vp.setDocumentTyped(doc);
    vp.setModels(std::make_shared<RenderModels>());
    vp.setImages(std::make_shared<RenderImages>());
    vp.setFonts(std::make_shared<RenderFonts>());
    vp.setMailbox(mailbox);
    vp.setRenderProfilePreset(RenderProfilePreset::DesktopMedium);

    harness.renderFrames(2);
    QVERIFY2(vp.renderError().isEmpty(), qPrintable(vp.renderError()));
    QVERIFY(vp.rendererHasGpuResources());
    const auto recreatesBeforeSuspend = vp.gpuRecreateCount();
    QVERIFY(recreatesBeforeSuspend >= 1);

    // Queue a tagged pick, then suspend graphics -> pick must drain empty and GPU resources release.
    std::vector<std::pair<quint64, QString>> receivedPicks;
    QObject::connect(&vp, &GameViewport::entityPickedTagged, &vp,
                     [&](quint64 id, const QString &entityId) {
                       receivedPicks.emplace_back(id, entityId);
                     });
    vp.requestPickTagged(128.0F, 96.0F, 77);
    vp.suspendGraphics();
    QVERIFY(vp.isGraphicsSuspended());
    harness.renderFrames(2);
    QVERIFY(!vp.rendererHasGpuResources());
    QVERIFY(!receivedPicks.empty());
    QCOMPARE(receivedPicks.back().first, quint64(77));
    QVERIFY(receivedPicks.back().second.isEmpty());

    // Resume graphics with MobileLow profile -> GPU resources cleanly recreated.
    vp.setRenderProfilePreset(RenderProfilePreset::MobileLow);
    vp.resumeGraphics();
    QVERIFY(!vp.isGraphicsSuspended());
    harness.renderFrames(2);
    QVERIFY2(vp.renderError().isEmpty(), qPrintable(vp.renderError()));
    QVERIFY(vp.rendererHasGpuResources());
    QVERIFY(vp.gpuRecreateCount() > recreatesBeforeSuspend);
    QCOMPARE(vp.reportTyped().smaa.value_or(""), std::string("off"));

    // Explicit epoch/match reset clears mailbox, pending picks, and increments presentation resets.
    const auto resetsBefore = vp.rendererPresentationResets();
    receivedPicks.clear();
    vp.requestPickTagged(64.0F, 64.0F, 88);
    vp.resetPresentationState(2);
    QVERIFY(!vp.frameTyped().has_value());
    harness.renderFrames(2);
    QVERIFY(vp.rendererPresentationResets() > resetsBefore);
    QVERIFY(!receivedPicks.empty());
    QCOMPARE(receivedPicks.back().first, quint64(88));
    QVERIFY(receivedPicks.back().second.isEmpty());

    // Publish new epoch frame (scene transition to playground_b) -> renders cleanly.
    auto frameEpoch2 = std::get<schema::NativeFrame3D>(frame1);
    frameEpoch2.generation = 2;
    frameEpoch2.sceneId = "playground_b";
    mailbox->publishTyped(frameEpoch2);
    harness.renderFrames(2);
    QVERIFY2(vp.renderError().isEmpty(), qPrintable(vp.renderError()));
    QVERIFY(vp.frameTyped().has_value());
  }

  void changingGraphicsQualityProducesZeroPhysicsDivergence() {
    const auto doc = loadPlaygroundFullDocument();
    const auto &doc3d = std::get<schema::NativeGame3dDocument>(doc);

    Session simHigh(doc, 12345);
    Session simVarying(doc, 12345);
    std::vector<PlayerId> highPlayers;
    std::vector<PlayerId> varyingPlayers;
    for (std::uint32_t slot = 0; slot < 4; ++slot) {
      highPlayers.push_back(simHigh.joinPlayer(slot));
      varyingPlayers.push_back(simVarying.joinPlayer(slot));
    }

    OffscreenRhiTarget gpuHigh;
    OffscreenRhiTarget gpuVarying;
    QVERIFY(gpuHigh.init(QRhi::Null, {320, 240}));
    QVERIFY(gpuVarying.init(QRhi::Null, {320, 240}));

    Scene3D sceneHigh;
    sceneHigh.setGtaoEnabled(true);
    sceneHigh.setRenderProfilePreset(RenderProfilePreset::DesktopHigh);

    Scene3D sceneVarying;
    sceneVarying.setGtaoEnabled(true);
    sceneVarying.setRenderProfilePreset(RenderProfilePreset::DesktopMedium);

    auto models = std::make_shared<SceneModels3D>();
    auto images = std::make_shared<RenderImages>();
    auto fonts = std::make_shared<RenderFonts>();

    for (std::uint32_t tick = 0; tick < 90; ++tick) {
      MultiplayerTickInput mpInput;
      mpInput.players.resize(4);
      for (std::size_t i = 0; i < 4; ++i) {
        auto &pf = mpInput.players[i];
        pf.playerId = highPlayers[i];
        pf.sequence = tick + 1;
        if (i == 0) {
          pf.input.move = Vec3{1.0, 0.0, 0.0}; // Push crate
          pf.input.jump = (tick == 15);
        } else if (i == 1) {
          pf.input.move = Vec3{1.0, 0.0, -0.3}; // Push crate cooperatively
        } else if (i == 2) {
          pf.input.move = Vec3{0.0, 0.0, 0.0}; // Ride moving platform
        } else {
          pf.input.move = Vec3{0.0, 0.0, 1.0}; // Push hinged door
        }
      }

      const auto frameHigh = std::get<schema::NativeFrame3D>(simHigh.stepMultiplayerTyped(mpInput));

      MultiplayerTickInput mpInputVarying = mpInput;
      for (std::size_t i = 0; i < 4; ++i) {
        mpInputVarying.players[i].playerId = varyingPlayers[i];
      }
      const auto frameVarying =
          std::get<schema::NativeFrame3D>(simVarying.stepMultiplayerTyped(mpInputVarying));

      // Switch graphics profiles, trigger dynamic resolution scaling, and suspend/resume GPU on
      // sceneVarying while sceneHigh stays on DesktopHigh.
      if (tick == 20) {
        sceneVarying.setRenderProfilePreset(RenderProfilePreset::MobileBaseline);
      } else if (tick == 40) {
        for (int k = 0; k < 6; ++k) {
          sceneVarying.recordGpuFrameTimeMs(48.0);
        }
      } else if (tick == 55) {
        sceneVarying.suspendGpuResources();
        sceneVarying.setRenderProfilePreset(RenderProfilePreset::MobileLow);
      } else if (tick == 75) {
        sceneVarying.setRenderProfilePreset(RenderProfilePreset::DesktopHigh);
      }

      const auto rHigh = gpuHigh.renderOnce(sceneHigh, doc3d, frameHigh, models, images, fonts);
      const auto rVar =
          gpuVarying.renderOnce(sceneVarying, doc3d, frameVarying, models, images, fonts);
      // MobileLow disables shadows, allowing conservative frustum culling of
      // offscreen entities that DesktopHigh retains as shadow casters (R1-7).
      QVERIFY(rVar.entitiesRendered > 0 && rVar.entitiesRendered <= rHigh.entitiesRendered);

      // Assert ZERO physics or gameplay state divergence across every entity!
      QCOMPARE(frameHigh.tick, frameVarying.tick);
      QCOMPARE(frameHigh.score, frameVarying.score);
      QCOMPARE(frameHigh.entities.size(), frameVarying.entities.size());
      for (std::size_t e = 0; e < frameHigh.entities.size(); ++e) {
        const auto &a = frameHigh.entities[e];
        const auto &b = frameVarying.entities[e];
        QCOMPARE(a.id, b.id);
        QCOMPARE(a.transform, b.transform);
        QCOMPARE(a.velocity, b.velocity);
        QCOMPARE(a.grounded, b.grounded);
      }
    }
  }

  void presentationResetAndSuspendPreserveInFlightReadbackStorage() {
    // Regression for A4-F1: clearing transient state or suspending GPU mid-frame
    // must cancel the logical callback immediately while keeping QRhiReadbackResult
    // alive until physical QRhi completion.
    const auto doc = loadPlaygroundFullDocument();
    const auto &doc3d = std::get<schema::NativeGame3dDocument>(doc);
    Session session(doc, 13);
    (void)session.joinPlayer(0);
    const auto frame = std::get<schema::NativeFrame3D>(session.stepTyped({}));

    auto models = std::make_shared<SceneModels3D>();
    auto images = std::make_shared<RenderImages>();
    auto fonts = std::make_shared<RenderFonts>();

    std::vector<QRhi::Implementation> backends = {QRhi::Null};
#ifdef Q_OS_MACOS
    backends.push_back(QRhi::Metal);
#endif

    for (const auto backend : backends) {
      OffscreenRhiTarget gpu;
      if (!gpu.init(backend, {160, 120})) {
        if (backend == QRhi::Null) {
          QFAIL("QRhi::Null initialization failed");
        }
        continue;
      }

      Scene3D scene;
      scene.setRenderProfilePreset(RenderProfilePreset::DesktopMedium);

      // 1. Mid-frame clearTransientPresentationState(): callback fires once with nullopt,
      // physical readback stays alive until endOffscreenFrame() + finish().
      int callbackCount = 0;
      std::optional<std::string> lastPicked = std::string("sentinel");
      QRhiCommandBuffer *cb = nullptr;
      QCOMPARE(gpu.rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
      (void)scene.renderTyped(gpu.rhi.get(), cb, gpu.target.get(), doc3d, frame, models, images,
                              fonts);
      scene.requestPickInFrame(gpu.rhi.get(), cb, {160, 120}, doc3d, frame, models, images, 80, 60,
                               [&](std::optional<std::string> picked) {
                                 ++callbackCount;
                                 lastPicked = std::move(picked);
                               });
      if (backend != QRhi::Null) {
        QCOMPARE(scene.inFlightPickReadbackCount(), std::size_t(1));
      }
      scene.clearTransientPresentationState();
      QCOMPARE(callbackCount, 1);
      if (backend != QRhi::Null) {
        QVERIFY(!lastPicked.has_value());
        QCOMPARE(scene.inFlightPickReadbackCount(), std::size_t(1));
      }
      QCOMPARE(gpu.rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
      gpu.rhi->finish();
      QCOMPARE(callbackCount, 1);
      QCOMPARE(scene.inFlightPickReadbackCount(), std::size_t(0));

      // 2. Mid-frame suspendGpuResources(): same lifetime safety guarantee.
      callbackCount = 0;
      lastPicked = std::string("sentinel");
      cb = nullptr;
      QCOMPARE(gpu.rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
      (void)scene.renderTyped(gpu.rhi.get(), cb, gpu.target.get(), doc3d, frame, models, images,
                              fonts);
      scene.requestPickInFrame(gpu.rhi.get(), cb, {160, 120}, doc3d, frame, models, images, 80, 60,
                               [&](std::optional<std::string> picked) {
                                 ++callbackCount;
                                 lastPicked = std::move(picked);
                               });
      if (backend != QRhi::Null) {
        QCOMPARE(scene.inFlightPickReadbackCount(), std::size_t(1));
      }
      scene.suspendGpuResources();
      QVERIFY(!scene.hasGpuResources());
      QCOMPARE(callbackCount, 1);
      if (backend != QRhi::Null) {
        QVERIFY(!lastPicked.has_value());
        QCOMPARE(scene.inFlightPickReadbackCount(), std::size_t(1));
      }
      QCOMPARE(gpu.rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
      gpu.rhi->finish();
      QCOMPARE(callbackCount, 1);
      QCOMPARE(scene.inFlightPickReadbackCount(), std::size_t(0));
    }
  }

  void profileEvictionInvalidatesCachedDrawsBeforeInFramePick() {
    // Regression for A4-F2: evicting meshes via setRenderProfile() must invalidate
    // lastRenderCache/draws so a subsequent in-frame pick on the same command buffer
    // never dereferences dangling SceneMesh3D pointers.
    const auto doc = loadPlaygroundFullDocument();
    const auto &doc3d = std::get<schema::NativeGame3dDocument>(doc);
    Session session(doc, 17);
    (void)session.joinPlayer(0);
    const auto frame = std::get<schema::NativeFrame3D>(session.stepTyped({}));

    auto models = std::make_shared<SceneModels3D>();
    auto images = std::make_shared<RenderImages>();
    auto fonts = std::make_shared<RenderFonts>();

    OffscreenRhiTarget gpu;
    QVERIFY(gpu.init(QRhi::Null, {160, 120}));

    Scene3D scene;
    scene.setRenderProfilePreset(RenderProfilePreset::DesktopHigh);

    QRhiCommandBuffer *cb = nullptr;
    QCOMPARE(gpu.rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
    const auto report =
        scene.renderTyped(gpu.rhi.get(), cb, gpu.target.get(), doc3d, frame, models, images, fonts);
    QVERIFY(report.meshBytes.value_or(0) > 0);

    // Lower mesh byte cap below currently cached bytes to trigger mesh cache clear.
    RenderProfile tighter = makeRenderProfile(RenderProfilePreset::MobileLow);
    tighter.maxMeshBytes = 1024ULL;
    scene.setRenderProfile(tighter);

    // Restore a workable cap so re-collection succeeds cleanly instead of using dangling draws.
    RenderProfile workable = makeRenderProfile(RenderProfilePreset::MobileLow);
    scene.setRenderProfile(workable);

    bool pickedCalled = false;
    scene.requestPickInFrame(gpu.rhi.get(), cb, {160, 120}, doc3d, frame, models, images, 80, 60,
                             [&](std::optional<std::string>) { pickedCalled = true; });
    QCOMPARE(gpu.rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
    gpu.rhi->finish();
    QVERIFY(pickedCalled);
  }

  void scaledPickEdgeCoordinatesAndDynamicMeshEntryLimit() {
    // Regression for A4-F10 (edge-pixel scaled pick) and A4-F9 (maxDynamicMeshEntries cap).
    schema::NativeGame3dDocument doc3d;
    doc3d.schemaVersion = 5;
    doc3d.engine = "native-cpp-1";
    doc3d.dimension = "3d";
    doc3d.id = "edge-pick-test";
    doc3d.title = "Edge Pick";
    doc3d.initialSceneId = "main";

    schema::NativeGameFixedCamera cam;
    cam.position = {0.0, 0.0, 2.0};
    cam.target = {0.0, 0.0, 0.0};
    cam.fov = 60.0;
    cam.near = 0.1;
    cam.far = 100.0;
    doc3d.camera = cam;

    schema::NativeGameEnvironment3D env;
    env.background = "#10141c";
    env.ambient.color = "#ffffff";
    env.ambient.intensity = 1.0;
    env.sky = schema::NativeGameEnvironment3DSkyColor{.kind = "color"};
    env.shadows.enabled = false;
    env.postProcessing.enabled = false;
    env.postProcessing.toneMapping = "none";
    env.postProcessing.antialias = "off";

    schema::NativeFrame3D frame;
    frame.dimension = "3d";
    frame.tick = 1;
    frame.sceneId = "main";
    frame.camera = cam;
    frame.environment = env;

    // A large wall filling the entire viewport including pixel (99, 99).
    schema::NativeFrameEntity3D wall;
    wall.id = "wall_entity";
    wall.transform.position = {0.0, 0.0, 0.0};
    wall.transform.scale = {1.0, 1.0, 1.0};
    schema::NativeGameVisualPrimitive prim;
    prim.kind = "primitive";
    prim.shape = schema::NativeGameVisualPrimitiveShape::Box;
    prim.size = {20.0, 20.0, 0.5};
    prim.color = {0.8, 0.2, 0.2};
    wall.visual = prim;
    frame.entities.push_back(wall);

    auto models = std::make_shared<SceneModels3D>();
    auto images = std::make_shared<RenderImages>();
    auto fonts = std::make_shared<RenderFonts>();

#ifdef Q_OS_MACOS
    {
      OffscreenRhiTarget metalGpu;
      if (metalGpu.init(QRhi::Metal, {100, 100})) {
        Scene3D scene;
        scene.setEntityPickingEnabled(true);
        RenderProfile scaled = makeRenderProfile(RenderProfilePreset::MobileLow);
        scaled.dynamicResolutionEnabled = false;
        scaled.resolutionScale = 0.5F;
        scaled.minResolutionScale = 0.5F;
        scaled.maxResolutionScale = 0.5F;
        scene.setRenderProfile(scaled);

        (void)metalGpu.renderOnce(scene, doc3d, frame, models, images, fonts);
        QCOMPARE(scene.activeRenderSize(), QSize(50, 50));
        // Rightmost/bottommost valid output pixels must map inside [0, 49] and hit wall_entity.
        QCOMPARE(scene.pickEntityId(99, 99), std::optional<std::string>("wall_entity"));
        QCOMPARE(scene.pickEntityId(99, 0), std::optional<std::string>("wall_entity"));
        QCOMPARE(scene.pickEntityId(0, 99), std::optional<std::string>("wall_entity"));
        // Out-of-bounds output coordinates must still return nullopt.
        QVERIFY(!scene.pickEntityId(100, 50).has_value());
        QVERIFY(!scene.pickEntityId(50, 100).has_value());
        QVERIFY(!scene.pickEntityId(-1, 50).has_value());
      }
    }
#endif

    // Regression for A4-F9: maxDynamicMeshEntries must be enforced within a single frame
    // even when dynamic byte limits have plenty of headroom.
    {
      OffscreenRhiTarget nullGpu;
      QVERIFY(nullGpu.init(QRhi::Null, {128, 128}));

      // Build a minimal 129-joint CPU-skinning model so each entity allocates 1 dynamic mesh.
      auto skinnedModel = std::make_shared<PreparedModel>();
      constexpr std::size_t kFallbackJointCount = 129;
      constexpr std::array<float, 16> kIdentity = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1};
      ModelPrimitive prim;
      for (const auto &pos : std::array<std::array<float, 3>, 3>{
               {{0.0f, 0.0f, 0.0f}, {1.0f, 0.0f, 0.0f}, {0.0f, 1.0f, 0.0f}}}) {
        ModelVertex v;
        v.position = pos;
        v.normal = {0.0f, 0.0f, 1.0f};
        v.joints = {0, 0, 0, 0};
        v.weights = {1.0f, 0.0f, 0.0f, 0.0f};
        prim.vertices.push_back(v);
      }
      prim.indices = {0, 1, 2};
      skinnedModel->meshes = {{prim}};
      ModelSkin skin;
      for (std::size_t j = 0; j < kFallbackJointCount; ++j) {
        ModelNode node;
        node.local = kIdentity;
        if (j == 0) {
          node.mesh = 0;
          node.skin = 0;
        }
        skinnedModel->nodes.push_back(node);
        skin.joints.push_back(static_cast<int>(j));
        skin.inverseBind.push_back(kIdentity);
      }
      skinnedModel->roots = {0};
      skinnedModel->skins.push_back(std::move(skin));

      auto dynModels = std::make_shared<SceneModels3D>();
      (*dynModels)["dyn-rig"] = skinnedModel;

      // 8 dynamic meshes fit within maxDynamicMeshEntries = 8; adding a 9th in the same frame
      // must throw resource_limit even when byte budgets have ample headroom.
      schema::NativeFrame3D dynFrame8 = frame;
      dynFrame8.entities.clear();
      for (int i = 0; i < 8; ++i) {
        schema::NativeFrameEntity3D ent;
        ent.id = "dyn_" + std::to_string(i);
        ent.transform.position = {double(i), 0.0, 0.0};
        ent.transform.scale = {1.0, 1.0, 1.0};
        schema::NativeFrameEntity3DVisualModel vis;
        vis.kind = "model";
        vis.assetId = "dyn-rig";
        ent.visual = vis;
        dynFrame8.entities.push_back(std::move(ent));
      }

      Scene3D scene;
      RenderProfile tightEntries = makeRenderProfile(RenderProfilePreset::MobileLow);
      tightEntries.maxDynamicMeshEntries = 8;
      tightEntries.maxDynamicMeshBytes = 64ULL * 1024ULL * 1024ULL;
      scene.setRenderProfile(tightEntries);

      const auto rep8 = nullGpu.renderOnce(scene, doc3d, dynFrame8, dynModels, images, fonts);
      QCOMPARE(rep8.entitiesRendered, std::size_t(8));
      QCOMPARE(rep8.dynamicMeshAllocations.value_or(0), std::size_t(8));

      schema::NativeFrame3D dynFrame9 = dynFrame8;
      schema::NativeFrameEntity3D ninthEnt;
      ninthEnt.id = "dyn_8";
      ninthEnt.transform.position = {8.0, 0.0, 0.0};
      ninthEnt.transform.scale = {1.0, 1.0, 1.0};
      schema::NativeFrameEntity3DVisualModel vis9;
      vis9.kind = "model";
      vis9.assetId = "dyn-rig";
      ninthEnt.visual = vis9;
      dynFrame9.entities.push_back(std::move(ninthEnt));

      bool threwEntryLimit = false;
      try {
        (void)nullGpu.renderOnce(scene, doc3d, dynFrame9, dynModels, images, fonts);
      } catch (const Error &err) {
        threwEntryLimit = (err.code == "resource_limit");
      }
      QVERIFY2(threwEntryLimit, "Exceeding maxDynamicMeshEntries in one frame must throw resource_limit");
    }
  }

  void gameViewportRecoveryEpochAndPostResetPick() {
    // Regressions for A4-F3 (suspend+resume before sync), A4-F4 (profile downgrade clears
    // recoverable error), A4-F6 (epoch rejection on mailbox), A4-F7 (pick after reset survives).
    OffscreenViewportHarness harness({320, 240});
    QVERIFY2(harness.initialize(), "Offscreen QQuickRenderControl initialization failed");

    const auto doc = loadPlaygroundFullDocument();
    Session session(doc, 21);
    (void)session.joinPlayer(0);
    auto frame1 = session.stepTyped({});

    auto mailbox = std::make_shared<FrameMailbox>();
    mailbox->publishTyped(frame1);

    auto &vp = harness.viewport();
    vp.setDocumentTyped(doc);
    vp.setModels(std::make_shared<RenderModels>());
    vp.setImages(std::make_shared<RenderImages>());
    vp.setFonts(std::make_shared<RenderFonts>());
    vp.setMailbox(mailbox);
    vp.setRenderProfilePreset(RenderProfilePreset::DesktopMedium);

    harness.renderFrames(2);
    QVERIFY2(vp.renderError().isEmpty(), qPrintable(vp.renderError()));
    const auto recreatesBeforePair = vp.gpuRecreateCount();

    // A4-F3: suspendGraphics() followed immediately by resumeGraphics() BEFORE synchronize()
    // must still release and recreate GPU resources once.
    vp.suspendGraphics();
    vp.resumeGraphics();
    QVERIFY(!vp.isGraphicsSuspended());
    harness.renderFrames(2);
    QVERIFY2(vp.renderError().isEmpty(), qPrintable(vp.renderError()));
    QVERIFY(vp.rendererHasGpuResources());
    QVERIFY2(vp.gpuRecreateCount() > recreatesBeforePair,
             "Suspend+resume before synchronize() must recreate GPU resources");

    // A4-F4: a tight profile budget error must clear automatically when switching to a lower
    // profile without replacing the mailbox or document.
    RenderProfile tight = makeRenderProfile(RenderProfilePreset::DesktopHigh);
    tight.maxPostFxTargetBytes = 1024ULL * 1024ULL;
    vp.setRenderProfile(tight);
    harness.renderFrames(2);
    QVERIFY2(!vp.renderError().isEmpty(), "Expected PostFX budget error on tight profile");

    vp.setRenderProfilePreset(RenderProfilePreset::MobileLow);
    harness.renderFrames(2);
    QVERIFY2(vp.renderError().isEmpty(), qPrintable(vp.renderError()));
    QVERIFY(vp.reportTyped().entitiesRendered > 0);

    // A4-F6: stale epoch frames published AFTER resetPresentationState(newEpoch) must be rejected.
    const auto staleResetGen = mailbox->resetGeneration();
    vp.resetPresentationState(5);
    auto oldFrame = std::get<schema::NativeFrame3D>(frame1);
    oldFrame.generation = 4;
    QVERIFY2(!mailbox->publishTyped(oldFrame), "Stale epoch frame must be rejected by FrameMailbox");
    QVERIFY2(!mailbox->publishTyped(oldFrame, 4), "Explicit stale epoch must be rejected");
    QVERIFY2(!mailbox->publishTypedForGeneration(oldFrame, staleResetGen, 5),
             "Stale reset generation must be rejected");
    QVERIFY(!vp.frameTyped().has_value());
    harness.renderFrames(2);
    QVERIFY(!vp.frameTyped().has_value());

    // A4-F7: a pick submitted AFTER resetPresentationState() and before synchronize()
    // must survive the reset transition and complete normally (not be drained as stale).
    auto newFrame = std::get<schema::NativeFrame3D>(frame1);
    newFrame.generation = 5;
    QVERIFY(mailbox->publishTyped(newFrame));

    std::vector<std::pair<quint64, QString>> receivedPicks;
    QObject::connect(&vp, &GameViewport::entityPickedTagged, &vp,
                     [&](quint64 id, const QString &entityId) {
                       receivedPicks.emplace_back(id, entityId);
                     });
    vp.requestPickTagged(160.0F, 120.0F, 505);
    harness.renderFrames(2);
    QVERIFY2(!receivedPicks.empty(), "Post-reset pick must complete");
    QCOMPARE(receivedPicks.back().first, quint64(505));
  }

  void dynamicMeshDowngradeAndMobilePostFxBudget() {
    // Regression for R1-5 (enforcing reduced dynamic mesh limits immediately on
    // profile downgrade, even when all entries were used on the previous frame)
    // and R1-12/R2-1 (MobileBaseline 2560x1440 * 0.85 = 2176x1224 fits within
    // the 128 MiB PostFX budget).
    {
      const auto mobileProfile = makeRenderProfile(RenderProfilePreset::MobileBaseline);
      schema::NativeGameEnvironment3D env;
      env.omittedFields_.reset(3);
      schema::NativeGameEnvironment3DPostProcessingBloom bloom;
      bloom.intensity = 0.5;
      env.postProcessing.bloom = bloom;
      const auto mobileEnv = applyRenderProfileToEnvironment(env, mobileProfile);
      const QSize scaled1440 = computeScaledRenderSize({2560, 1440}, mobileProfile.resolutionScale);
      QCOMPARE(scaled1440, QSize(2176, 1224));
      const auto requiredBytes = PostFX3D::requiredTargetBytes(scaled1440, mobileEnv);
      QVERIFY2(requiredBytes <= mobileProfile.maxPostFxTargetBytes,
               qPrintable(QString("Expected MobileBaseline 2176x1224 PostFX bytes (%1) <= 128 MiB (%2)")
                              .arg(requiredBytes)
                              .arg(mobileProfile.maxPostFxTargetBytes)));
    }

    // R1-5: 12 dynamic meshes rendered under DesktopHigh (256 entry cap), then
    // downgraded to an 8-entry cap between frames. Re-rendering all 12 must
    // throw resource_limit immediately rather than remaining over cap on hits;
    // rendering 8 must succeed with <= 8 entries.
    OffscreenRhiTarget nullGpu;
    QVERIFY(nullGpu.init(QRhi::Null, {160, 120}));

    schema::NativeGame3dDocument doc3d;
    doc3d.schemaVersion = 5;
    doc3d.engine = "native-cpp-1";
    doc3d.dimension = "3d";
    doc3d.id = "downgrade-dyn-test";
    doc3d.title = "Downgrade Dyn Test";
    doc3d.initialSceneId = "main";
    schema::NativeGameFixedCamera cam;
    cam.position = {0.0, 0.0, 10.0};
    cam.target = {0.0, 0.0, 0.0};
    cam.fov = 60.0;
    doc3d.camera = cam;

    auto cpuSkinModel = std::make_shared<PreparedModel>();
    cpuSkinModel->roots = {0};
    constexpr std::array<float, 16> kIdentity = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1};
    ModelNode meshNode;
    meshNode.local = kIdentity;
    meshNode.mesh = 0;
    meshNode.skin = 0;
    cpuSkinModel->nodes.push_back(meshNode);
    ModelSkin bigSkin;
    for (int j = 0; j < 130; ++j) {
      ModelNode jointNode;
      jointNode.local = kIdentity;
      cpuSkinModel->nodes.push_back(jointNode);
      bigSkin.joints.push_back(j + 1);
      bigSkin.inverseBind.push_back(kIdentity);
    }
    cpuSkinModel->skins.push_back(std::move(bigSkin));
    ModelPrimitive tri;
    for (int v = 0; v < 3; ++v) {
      ModelVertex mv;
      mv.position = {float(v == 1), float(v == 2), 0.0F};
      mv.normal = {0.0F, 0.0F, 1.0F};
      mv.joints = {0, 0, 0, 0};
      mv.weights = {1.0F, 0.0F, 0.0F, 0.0F};
      tri.vertices.push_back(mv);
    }
    tri.indices = {0, 1, 2};
    cpuSkinModel->meshes.push_back({std::move(tri)});

    auto dynModels = std::make_shared<SceneModels3D>();
    dynModels->emplace("dyn-rig", cpuSkinModel);
    auto images = std::make_shared<RenderImages>();
    auto fonts = std::make_shared<RenderFonts>();

    auto makeDynFrame = [&cam](int count, int tick) {
      schema::NativeFrame3D f;
      f.sceneId = "main";
      f.tick = tick;
      f.generation = 1;
      f.camera = cam;
      schema::NativeGameEnvironment3D env;
      env.background = "#101010";
      env.ambient.color = "#ffffff";
      env.ambient.intensity = 1.0;
      env.sky = schema::NativeGameEnvironment3DSkyColor{.kind = "color"};
      env.shadows.enabled = false;
      env.postProcessing.enabled = true;
      env.postProcessing.toneMapping = "agx";
      env.postProcessing.antialias = "smaa";
      f.environment = env;
      for (int i = 0; i < count; ++i) {
        schema::NativeFrameEntity3D ent;
        ent.id = "dyn_" + std::to_string(i);
        ent.transform.position = {double(i) * 0.25, 0.0, 0.0};
        ent.transform.scale = {1.0, 1.0, 1.0};
        schema::NativeFrameEntity3DVisualModel vis;
        vis.kind = "model";
        vis.assetId = "dyn-rig";
        ent.visual = vis;
        f.entities.push_back(std::move(ent));
      }
      return f;
    };

    Scene3D scene;
    scene.setRenderProfilePreset(RenderProfilePreset::DesktopHigh);
    const auto rep12 = nullGpu.renderOnce(scene, doc3d, makeDynFrame(12, 1), dynModels, images, fonts);
    QCOMPARE(rep12.entitiesRendered, std::size_t(12));
    QCOMPARE(rep12.sceneMeshCount.value_or(0), std::size_t(12));

    // Downgrade to 8 dynamic mesh entries between frames.
    RenderProfile tighter = makeRenderProfile(RenderProfilePreset::MobileLow);
    tighter.maxDynamicMeshEntries = 8;
    tighter.maxDynamicMeshBytes = 64ULL * 1024ULL * 1024ULL;
    scene.setRenderProfile(tighter);

    bool threwOverCap = false;
    try {
      (void)nullGpu.renderOnce(scene, doc3d, makeDynFrame(12, 2), dynModels, images, fonts);
    } catch (const Error &err) {
      threwOverCap = (err.code == "resource_limit");
    }
    QVERIFY2(threwOverCap,
             "Downgrading maxDynamicMeshEntries must enforce cap even on warm-cache hits");

    // A frame with 8 dynamic meshes fits cleanly under the downgraded cap.
    const auto rep8 = nullGpu.renderOnce(scene, doc3d, makeDynFrame(8, 3), dynModels, images, fonts);
    QCOMPARE(rep8.entitiesRendered, std::size_t(8));
    QVERIFY(rep8.sceneMeshCount.value_or(99) <= std::size_t(8));
  }
};

QTEST_MAIN(RenderProfileTest)
#include "RenderProfileTest.moc"
