#include "NativeGameJsonCodec.h"
#include "boundary/RuntimeJsonCodec.h"
#include "core/PlayerInput.h"
#include "core/Session.h"
#include "player/JsonSaveHost.h"
#include "player/PlayerAudio.h"
#include "player/PlayerInput.h"
#include "render/GameViewport.h"
#include <QCommandLineParser>
#include <QFile>
#include <QGuiApplication>
#include <QKeySequence>
#include <QQuickRenderControl>
#include <QQuickRenderTarget>
#include <QQuickWindow>
#include <QSGRendererInterface>
#include <QTimer>
#if QT_CONFIG(vulkan)
#include <QVulkanInstance>
#endif
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <fstream>
#include <future>
#include <iostream>
#include <mutex>
#include <rhi/qrhi.h>
#include <set>
#include <thread>

using namespace nodetool::game;
using player::InputState;
namespace {
Json readJson(const QString &path) {
  std::ifstream file(path.toStdString());
  if (!file) {
    throw Error("file", "Cannot open " + path.toStdString());
  }
  Json result;
  file >> result;
  return result;
}
void writeJson(const QString &path, const Json &value) {
  if (path.isEmpty()) {
    return;
  }
  std::ofstream file(path.toStdString());
  file << value.dump(2) << '\n';
  if (!file) {
    throw Error("file", "Cannot write " + path.toStdString());
  }
}
std::uint64_t frameTick(const schema::NativeFrame &frame) {
  if (const auto *f3 = std::get_if<schema::NativeFrame3D>(&frame)) {
    return static_cast<std::uint64_t>(std::max<int64_t>(0, f3->tick));
  }
  if (const auto *f2 = std::get_if<schema::NativeFrame2D>(&frame)) {
    return static_cast<std::uint64_t>(std::max<int64_t>(0, f2->tick));
  }
  return 0;
}
bool presentationMatches(const schema::NativeFrame &a,
                         const schema::NativeFrame &b) {
  if (a.index() != b.index()) {
    return false;
  }
  if (const auto *a3 = std::get_if<schema::NativeFrame3D>(&a)) {
    const auto &b3 = std::get<schema::NativeFrame3D>(b);
    return a3->tick == b3.tick && a3->entities == b3.entities &&
           a3->camera == b3.camera;
  }
  if (const auto *a2 = std::get_if<schema::NativeFrame2D>(&a)) {
    const auto &b2 = std::get<schema::NativeFrame2D>(b);
    return a2->tick == b2.tick && a2->entities == b2.entities &&
           a2->camera == b2.camera;
  }
  return a == b;
}
Json serializeAudioReport(const PlayerAudioReport &audio,
                          const JsonSaveHostReport &saves) {
  auto out = boundary::playerAudioReportToJson(audio);
  out["voices"] = audio.activeVoices;
  Json diags = Json::array();
  for (const auto &msg : saves.diagnostics) {
    diags.push_back(msg);
  }
  out["jsonSaveStorage"] = {{"persistence", saves.persistence},
                            {"replay", saves.replay},
                            {"diagnostics", std::move(diags)}};
  return out;
}
std::string unquoteExtra(const std::string &raw) {
  if (raw.size() >= 2 && raw.front() == '"' && raw.back() == '"') {
    return raw.substr(1, raw.size() - 2);
  }
  return raw;
}
int capture(GameViewport &item, QQuickRenderControl &control,
            QQuickWindow &window, QSize size, const QString &path,
            std::size_t benchmarkFrames, Json &captureTimings) {
  item.setParentItem(window.contentItem());
  item.setSize(size);
  window.resize(size);
  if (!control.initialize()) {
    throw Error("render", "QQuickRenderControl could not initialize the "
                          "requested graphics backend");
  }
  auto *rhi = control.rhi();
  std::unique_ptr<QRhiTexture> texture(rhi->newTexture(
      QRhiTexture::RGBA8, size, 1,
      QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
  std::unique_ptr<QRhiRenderBuffer> depth(
      rhi->newRenderBuffer(QRhiRenderBuffer::DepthStencil, size));
  if (!texture->create() || !depth->create()) {
    throw Error("render", "Capture target allocation failed");
  }
  QRhiTextureRenderTargetDescription description{
      QRhiColorAttachment(texture.get())};
  description.setDepthStencilBuffer(depth.get());
  std::unique_ptr<QRhiTextureRenderTarget> target(
      rhi->newTextureRenderTarget(description));
  std::unique_ptr<QRhiRenderPassDescriptor> pass(
      target->newCompatibleRenderPassDescriptor());
  target->setRenderPassDescriptor(pass.get());
  if (!target->create()) {
    throw Error("render", "Capture render target creation failed");
  }
  window.setRenderTarget(QQuickRenderTarget::fromRhiRenderTarget(target.get()));
  QRhiReadbackResult readback;
  std::vector<double> frameTimes;
  const auto count = benchmarkFrames ? benchmarkFrames + 30 : 4;
  for (std::size_t frame = 0; frame < count; ++frame) {
    const auto started = std::chrono::steady_clock::now();
    item.update();
    QCoreApplication::processEvents();
    control.polishItems();
    control.beginFrame();
    control.sync();
    control.render();
    if (frame + 1 == count) {
      auto *update = rhi->nextResourceUpdateBatch();
      update->readBackTexture({texture.get()}, &readback);
      control.commandBuffer()->resourceUpdate(update);
    }
    control.endFrame();
    if (benchmarkFrames) {
      rhi->finish();
      if (frame >= 30) {
        frameTimes.push_back(std::chrono::duration<double, std::milli>(
                                 std::chrono::steady_clock::now() - started)
                                 .count());
      }
    }
    if (!item.renderError().isEmpty()) {
      throw Error("render", item.renderError().toStdString());
    }
  }
  rhi->finish();
  if (!frameTimes.empty()) {
    std::sort(frameTimes.begin(), frameTimes.end());
    captureTimings = {
        {"samples", frameTimes.size()},
        {"warmup", 30},
        {"p95Ms",
         frameTimes.at(
             static_cast<std::size_t>(std::ceil(frameTimes.size() * .95)) - 1)},
        {"p50Ms", frameTimes.at((frameTimes.size() - 1) / 2)},
        {"maxMs", frameTimes.back()},
        {"measurement", "wall time including command recording, upload "
                        "submission, and GPU completion; fixed committed pose"},
        {"gpuOnlyMs", nullptr}};
  }
  if (readback.data.isEmpty()) {
    throw Error("render", "Capture returned no pixels, backend " +
                              std::to_string(int(rhi->backend())) + " device " +
                              rhi->driverInfo().deviceName.toStdString());
  }
  auto image =
      QImage(reinterpret_cast<const uchar *>(readback.data.constData()),
             readback.pixelSize.width(), readback.pixelSize.height(),
             QImage::Format_RGBA8888)
          .copy();
  if (rhi->isYUpInFramebuffer()) {
    image = image.flipped(Qt::Vertical);
  }
  if (!image.save(path)) {
    throw Error("file", "Could not write capture " + path.toStdString());
  }
  window.setRenderTarget({});
  control.invalidate();
  return 0;
}
} // namespace
int main(int argc, char **argv) {
  if (argc == 2 && std::string(argv[1]) == "--capabilities") {
    std::cout << Json({{"engine", "native-cpp-1"},
                       {"schemaVersion", 4},
                       {"schemaVersions", Json::array({4, 5})},
                       {"dimensions", Json::array({"3d", "2d"})},
                       {"qt", QT_VERSION_STR},
                       {"player", true},
                       {"capture", true},
                       {"graphicsProbed", false},
                       {"snapshotRestoreScope", "same-session"}})
                     .dump()
              << '\n';
    return 0;
  }
  QGuiApplication app(argc, argv);
  app.setApplicationName("game-player");
  QCommandLineParser parser;
  parser.setApplicationDescription("Play or capture a native NodeTool game");
  parser.addHelpOption();
  parser.addPositionalArgument("document", "Native game document JSON");
  parser.addOptions(
      {{{"c", "capture"},
        "Capture an exact committed tick without a window",
        "path"},
       {"tick", "Tick to capture", "tick", "0"},
       {"verify-restore",
        "Verify same-session snapshot restoration before capturing"},
       {"quit-after", "Exit interactive playback after this committed tick",
        "tick"},
       {"width", "Viewport width", "pixels", "640"},
       {"height", "Viewport height", "pixels", "480"},
       {"inputs", "Recorded input frames JSON array", "path"},
       {"replay-saves", "Replay recorded JSON load results without storage IO"},
       {"report", "Write structured render report", "path"},
       {"record-inputs", "Write interactive input frames on exit", "path"},
       {"assets-dir", "Root of the prepared asset manifest", "path"},
       {"audio-capture", "Write offline stereo WAV while capturing", "path"},
       {"benchmark-frames",
        "Measure synchronized render frames after 30 warmup frames", "count",
        "0"}});
  parser.process(app);
  try {
    if (parser.positionalArguments().size() != 1) {
      throw Error("argument", "Provide one native game document");
    }
    bool validWidth = false, validHeight = false, validTick = false;
    const int width = parser.value("width").toInt(&validWidth),
              height = parser.value("height").toInt(&validHeight);
    const auto ticks = parser.value("tick").toULongLong(&validTick);
    if (!validWidth || !validHeight || !validTick || width < 64 ||
        height < 64 || width > 4096 || height > 4096 || ticks > 1'000'000) {
      throw Error("argument",
                  "Viewport must be 64..4096 pixels and tick 0..1000000");
    }
    bool validBenchmark = false;
    const auto benchmarkFrames =
        parser.value("benchmark-frames").toULongLong(&validBenchmark);
    if (!validBenchmark || benchmarkFrames > 10000 ||
        (benchmarkFrames && !parser.isSet("capture"))) {
      throw Error("argument",
                  "Benchmark requires capture and 1..10000 measured frames");
    }
    if (parser.isSet("verify-restore") && !parser.isSet("capture")) {
      throw Error("argument", "Restore verification requires capture");
    }
    const auto assetStarted = std::chrono::steady_clock::now();
    // Boundary ingress: decode document and recorded inputs JSON once.
    const auto typedDoc =
        validateDocumentTyped(readJson(parser.positionalArguments().front()));
    std::vector<TickInput> typedInputs;
    if (parser.isSet("inputs")) {
      const auto rawInputs = readJson(parser.value("inputs"));
      if (!rawInputs.is_array() || rawInputs.size() > 1'000'000) {
        throw Error("argument", "Inputs must be a bounded JSON array");
      }
      typedInputs.reserve(rawInputs.size());
      for (const auto &entry : rawInputs) {
        typedInputs.push_back(boundary::tickInputFromJson(entry));
      }
    }
    const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&typedDoc);
    const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&typedDoc);
    const bool is2D = doc2d != nullptr;
    const std::string gameId = doc3d ? doc3d->id : (doc2d ? doc2d->id : "");
    const std::string gameTitle =
        doc3d ? doc3d->title : (doc2d ? doc2d->title : "NodeTool game");
    const std::vector<schema::NativeGameInputAction> emptyInputActions;
    const auto &inputActions =
        doc3d ? doc3d->inputActions
              : (doc2d ? doc2d->inputActions : emptyInputActions);
    const auto root =
        parser.isSet("assets-dir")
            ? std::filesystem::path(parser.value("assets-dir").toStdString())
            : std::filesystem::path(
                  parser.positionalArguments().front().toStdString())
                  .parent_path();
    std::vector<AssetManifestEntry> manifestEntries;
    const auto appendAsset = [&](const auto &asset) {
      AssetManifestEntry entry;
      entry.id = asset.id;
      entry.kind = std::string(schema::toJsonString(asset.kind));
      entry.path = asset.path;
      entry.digest = asset.digest;
      entry.size = static_cast<std::size_t>(std::max<std::int64_t>(0, asset.size));
      entry.dependencies = asset.dependencies;
      if (asset.importSettings.has_value()) {
        AssetImportSettings settings;
        if (!asset.importSettings->omittedFields_.test(
                schema::NativeGameAssetImportSettings::kOmitted_maxVertices) &&
            asset.importSettings->maxVertices >= 0) {
          settings.maxVertices =
              static_cast<std::size_t>(asset.importSettings->maxVertices);
        }
        if (!asset.importSettings->omittedFields_.test(
                schema::NativeGameAssetImportSettings::kOmitted_maxIndices) &&
            asset.importSettings->maxIndices >= 0) {
          settings.maxIndices =
              static_cast<std::size_t>(asset.importSettings->maxIndices);
        }
        if (!asset.importSettings->omittedFields_.test(
                schema::NativeGameAssetImportSettings::kOmitted_maxNodes) &&
            asset.importSettings->maxNodes >= 0) {
          settings.maxNodes =
              static_cast<std::size_t>(asset.importSettings->maxNodes);
        }
        entry.importSettings = settings;
      }
      manifestEntries.push_back(std::move(entry));
    };
    if (doc3d) {
      manifestEntries.reserve(doc3d->assets.size());
      for (const auto &asset : doc3d->assets) {
        appendAsset(asset);
      }
    } else if (doc2d) {
      manifestEntries.reserve(doc2d->assets.size());
      for (const auto &asset : doc2d->assets) {
        appendAsset(asset);
      }
    }
    PreparedAssets assets(root, std::move(manifestEntries));
    auto renderModels = std::make_shared<RenderModels>();
    std::shared_ptr<const RenderImages> renderImages;
    auto assetLoad = std::async(std::launch::async, [&]() {
      if (!doc3d) {
        return;
      }
      for (const auto &scene : doc3d->scenes) {
        const auto resolved = resolvePrefabsTyped(typedDoc, scene.id);
        for (const auto &entry : resolved) {
          const auto *e3d = std::get_if<RuntimeEntity3D>(&entry);
          if (!e3d || !e3d->authored.visual.has_value()) {
            continue;
          }
          if (const auto *vm = std::get_if<schema::NativeGameVisualModel>(
                  &*e3d->authored.visual)) {
            (*renderModels)[vm->assetId] = assets.model(vm->assetId);
          }
        }
      }
    });
    assetLoad.get();
    if (doc3d) {
      renderImages = std::make_shared<RenderImages>(
          prepareImagesTyped(assets, doc3d->assets));
    } else if (doc2d) {
      renderImages = std::make_shared<RenderImages>(
          prepareImagesTyped(assets, doc2d->assets));
    } else {
      renderImages = std::make_shared<RenderImages>();
    }
    const auto renderFonts =
        doc3d ? prepareHudFonts3DTyped(assets, doc3d->assets)
              : std::make_shared<const RenderFonts>();
    const auto assetPrepareMs =
        std::chrono::duration<double, std::milli>(
            std::chrono::steady_clock::now() - assetStarted)
            .count();
    PlayerAudioReport typedAudioReport;
    JsonSaveHostReport typedSaveReport;
    Json simulationFailure = Json::object();
    std::vector<float> audioCapture;
    const auto mailbox = std::make_shared<FrameMailbox>();
    InputState input;
    input.recording = parser.isSet("record-inputs");
    input.lookEnabled = GameViewport::acceptsCameraLookTyped(typedDoc);
    std::promise<void> prepared;
    auto ready = prepared.get_future();
    const bool offscreen = parser.isSet("capture");
    std::jthread simulation([&](std::stop_token stop) {
      try {
        Session session(typedDoc);
        JsonSaveHost jsonSaves(gameId, true, parser.isSet("replay-saves"));
        PlayerAudio audio(assets, typedDoc, offscreen);
        audio.consumeFrameTyped(session.frameTyped());
        for (std::uint64_t tick = 0; tick < ticks; ++tick) {
          if (stop.stop_requested()) {
            throw Error("cancelled", "Player preparation cancelled");
          }
          const auto stepped = jsonSaves.stepTyped(
              session, tick < typedInputs.size() ? typedInputs[tick] : TickInput{});
          audio.consumeFrameTyped(stepped);
          const auto pcm = audio.mixTick();
          if (parser.isSet("audio-capture")) {
            if (audioCapture.size() + pcm.size() > 48'000 * 2 * 300) {
              throw Error("resource_limit",
                          "Audio capture exceeds five minutes");
            }
            audioCapture.insert(audioCapture.end(), pcm.begin(), pcm.end());
          }
        }
        if (parser.isSet("verify-restore")) {
          const auto committed = session.frameTyped();
          const auto checkpoint = session.snapshotTyped();
          session.stepTyped({});
          session.restoreTyped(checkpoint);
          const auto restored = session.frameTyped();
          if (!presentationMatches(restored, committed)) {
            throw Error("snapshot_error",
                        "Restored committed presentation differs");
          }
        }
        mailbox->publishTyped(session.frameTyped());
        jsonSaves.drain();
        typedAudioReport = audio.reportTyped();
        typedSaveReport = jsonSaves.reportTyped();
        prepared.set_value();
        if (offscreen) {
          return;
        }
        auto deadline = std::chrono::steady_clock::now();
        while (!stop.stop_requested()) {
          deadline += std::chrono::microseconds(16667);
          if (!input.paused.load()) {
            auto value = player::consumeInputTyped(input);
            const auto look = value.look;
            value = movementInputTyped(value.actions, is2D);
            if (look.has_value()) {
              value.look = look;
            }
            auto stepped = jsonSaves.stepTyped(session, value);
            if (input.recording) {
              std::scoped_lock lock(input.mutex);
              input.recordedTyped.back() = jsonSaves.lastInputTyped();
            }
            audio.consumeFrameTyped(stepped);
            audio.mixTick();
            mailbox->publishTyped(std::move(stepped));
          }
          std::this_thread::sleep_until(deadline);
          if (std::chrono::steady_clock::now() - deadline >
              std::chrono::milliseconds(250)) {
            deadline = std::chrono::steady_clock::now();
          }
        }
        jsonSaves.drain();
        typedAudioReport = audio.reportTyped();
        typedSaveReport = jsonSaves.reportTyped();
      } catch (...) {
        const auto failure = std::current_exception();
        try {
          std::rethrow_exception(failure);
        } catch (const Error &error) {
          simulationFailure = {{"status", "error"},
                               {"code", error.code},
                               {"message", error.what()},
                               {"path", error.path}};
        } catch (const std::exception &error) {
          simulationFailure = {{"status", "error"},
                               {"code", "simulation"},
                               {"message", error.what()}};
        } catch (...) {
          simulationFailure = {{"status", "error"},
                               {"code", "simulation"},
                               {"message", "Player simulation failed"}};
        }
        try {
          prepared.set_exception(failure);
        } catch (const std::future_error &) {
          std::cerr << simulationFailure.dump() << '\n';
          QMetaObject::invokeMethod(
              &app, [&app]() { app.exit(1); }, Qt::QueuedConnection);
        }
      }
    });
    ready.get();
    // One renderer implementation is used in both paths. Qt owns the viewport
    // only while its parent item is alive, and the stack item is detached
    // first.
    const bool useVulkan = qgetenv("QSG_RHI_BACKEND") == "vulkan";
#if QT_CONFIG(vulkan)
    QVulkanInstance vulkan;
    if (useVulkan) {
      QQuickWindow::setGraphicsApi(QSGRendererInterface::Vulkan);
      if (!vulkan.create()) {
        throw Error("render", "Vulkan instance creation failed: " +
                                  std::to_string(vulkan.errorCode()));
      }
    }
#else
    if (useVulkan) {
      throw Error(
          "render",
          "Vulkan was requested, but this Qt build has no Vulkan support");
    }
#endif
    if (offscreen) {
      QQuickRenderControl control;
      QQuickWindow window(&control);
#if QT_CONFIG(vulkan)
      if (useVulkan) {
        window.setVulkanInstance(&vulkan);
      }
#endif
      GameViewport item;
      item.setDocumentTyped(typedDoc);
      item.setModels(renderModels);
      item.setImages(renderImages);
      item.setFonts(renderFonts);
      item.setMailbox(mailbox);
      Json captureTimings = Json::object();
      const int result =
          capture(item, control, window, {width, height},
                  parser.value("capture"), benchmarkFrames, captureTimings);
      // Boundary egress: serialize typed reports to CLI JSON.
      auto report = boundary::renderReportToBoundaryJson(item.reportTyped());
      const auto latestFrame = mailbox->latestTyped();
      report["committedTick"] = latestFrame ? frameTick(*latestFrame) : 0ULL;
      report["restoreVerified"] = parser.isSet("verify-restore");
      report["capture"] = parser.value("capture").toStdString();
      report["build"] = std::string(Session::buildIdentity());
      report["configuration"] = GAME_BUILD_CONFIGURATION;
      report["qt"] = QT_VERSION_STR;
      report["audio"] = serializeAudioReport(typedAudioReport, typedSaveReport);
      report["assetPrepareMs"] = assetPrepareMs;
      report["frameTimings"] = captureTimings;
      if (parser.isSet("audio-capture")) {
        const auto bytes = encodeWave(audioCapture);
        std::ofstream file(parser.value("audio-capture").toStdString(),
                           std::ios::binary);
        file.write(reinterpret_cast<const char *>(bytes.data()),
                   std::streamsize(bytes.size()));
        if (!file) {
          throw Error("file", "Cannot write audio capture");
        }
      }
      writeJson(parser.value("report"), report);
      std::cout << report.dump() << '\n';
      item.setParentItem(nullptr);
      return result;
    }
    QQuickWindow window;
#if QT_CONFIG(vulkan)
    if (useVulkan) {
      window.setVulkanInstance(&vulkan);
    }
#endif
    window.setTitle(QString::fromStdString(
        gameTitle.empty() ? std::string("NodeTool game") : gameTitle));
    window.resize(width, height);
    GameViewport item;
    item.setParentItem(window.contentItem());
    item.setSize({double(width), double(height)});
    item.setDocumentTyped(typedDoc);
    item.setModels(renderModels);
    item.setImages(renderImages);
    item.setFonts(renderFonts);
    item.setMailbox(mailbox);
    item.setInputHandlerTyped([&](const TickInput &value) {
      const auto keyIt = value.extras.find("key");
      const auto mouseIt = value.extras.find("mouse");
      const auto pressedIt = value.extras.find("pressed");
      const bool pressed =
          pressedIt != value.extras.end() && pressedIt->second.raw == "true";
      if (keyIt != value.extras.end()) {
        const int key = std::stoi(keyIt->second.raw);
        if (key == Qt::Key_P && pressed) {
          player::togglePause(input);
          return;
        }
        std::string action;
        if (key == Qt::Key_A || key == Qt::Key_Left) {
          action = "left";
        }
        if (key == Qt::Key_D || key == Qt::Key_Right) {
          action = "right";
        }
        if (key == Qt::Key_W || key == Qt::Key_Up) {
          action = "forward";
        }
        if (key == Qt::Key_S || key == Qt::Key_Down) {
          action = "backward";
        }
        if (key == Qt::Key_Space) {
          action = "jump";
        }
        std::vector<std::string> actions;
        if (!action.empty()) {
          actions.push_back(action);
        }
        const auto name = QKeySequence(key)
                              .toString(QKeySequence::PortableText)
                              .toStdString();
        for (const auto &binding : inputActions) {
          for (const auto &physical : binding.bindings) {
            if (physical == name || physical == "Key" + name) {
              actions.push_back(binding.id);
              break;
            }
          }
        }
        player::setPhysicalActions(input, actions, pressed);
      } else if (mouseIt != value.extras.end()) {
        const auto mouseName = unquoteExtra(mouseIt->second.raw);
        std::vector<std::string> actions;
        for (const auto &binding : inputActions) {
          for (const auto &physical : binding.bindings) {
            if (physical == mouseName) {
              actions.push_back(binding.id);
              break;
            }
          }
        }
        player::setPhysicalActions(input, actions, pressed);
      } else if (value.look.has_value()) {
        player::addLookTyped(input, value.look->x, value.look->y);
      } else if (!value.actions.empty()) {
        player::setActionValuesTyped(input, value.actions);
      }
    });
    QObject::connect(&window, &QQuickWindow::widthChanged, &item,
                     [&]() { item.setWidth(window.width()); });
    QObject::connect(&window, &QQuickWindow::heightChanged, &item,
                     [&]() { item.setHeight(window.height()); });
    QTimer timer;
    QObject::connect(&timer, &QTimer::timeout, &item, [&]() {
      item.update();
      const auto latestFrame = mailbox->latestTyped();
      if (parser.isSet("quit-after") &&
          item.reportTyped().vertices.has_value() && latestFrame &&
          frameTick(*latestFrame) >=
              parser.value("quit-after").toULongLong()) {
        app.quit();
      }
      if (!item.renderError().isEmpty()) {
        std::cerr << item.renderError().toStdString() << '\n';
        app.exit(1);
      }
    });
    timer.start(16);
    window.show();
    const int result = app.exec();
    simulation.request_stop();
    simulation.join();
    // Boundary egress: serialize final report and recorded inputs to JSON.
    auto finalReport = boundary::renderReportToBoundaryJson(item.reportTyped());
    finalReport["audio"] =
        serializeAudioReport(typedAudioReport, typedSaveReport);
    const auto committed = mailbox->latestTyped();
    finalReport["committedTick"] = committed ? frameTick(*committed) : 0ULL;
    finalReport["entityTransforms"] = Json::object();
    if (committed) {
      if (const auto *f3 = std::get_if<schema::NativeFrame3D>(committed.get())) {
        for (const auto &entity : f3->entities) {
          finalReport["entityTransforms"][entity.id] =
              schema::toJson(entity.transform);
        }
      } else if (const auto *f2 =
                     std::get_if<schema::NativeFrame2D>(committed.get())) {
        for (const auto &entity : f2->entities) {
          finalReport["entityTransforms"][entity.id] =
              schema::toJson(entity.transform);
        }
      }
    }
    if (!simulationFailure.empty()) {
      finalReport.update(simulationFailure);
    }
    writeJson(parser.value("report"), finalReport);
    if (!parser.value("record-inputs").isEmpty()) {
      Json recordedJson = Json::array();
      for (const auto &entry : input.recordedTyped) {
        auto frameJson = boundary::tickInputToJson(entry);
        if (!frameJson.contains("actions")) {
          frameJson["actions"] = Json::object();
        }
        recordedJson.push_back(std::move(frameJson));
      }
      writeJson(parser.value("record-inputs"), recordedJson);
    }
    item.setParentItem(nullptr);
    return result;
  } catch (const Error &error) {
    try {
      writeJson(parser.value("report"), {{"status", "error"},
                                         {"engine", "native-cpp-1"},
                                         {"code", error.code},
                                         {"message", error.what()}});
    } catch (...) {
    }
    std::cerr << Json({{"code", error.code},
                       {"message", error.what()},
                       {"graphicsBackend",
                        qgetenv("QSG_RHI_BACKEND").toStdString()}})
                     .dump()
              << '\n';
    return 1;
  } catch (const std::exception &error) {
    try {
      writeJson(parser.value("report"), {{"status", "error"},
                                         {"engine", "native-cpp-1"},
                                         {"code", "player"},
                                         {"message", error.what()}});
    } catch (...) {
    }
    std::cerr << Json({{"code", "player"}, {"message", error.what()}}).dump()
              << '\n';
    return 1;
  }
}
