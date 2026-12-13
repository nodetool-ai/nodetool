#include "NativeGameJsonCodec.h"
#include "boundary/RuntimeJsonCodec.h"
#include "core/PlayerInput.h"
#include "core/Session.h"
#include "document/Document.h"
#include "multiplayer/MultiplayerClient.h"
#include "network/WebSocketTransport.h"
#include "player/BlacksiteCup.h"
#include "player/JsonSaveHost.h"
#include "player/PlayerAudio.h"
#include "player/QtPlayerInput.h"
#include "render/GameViewport.h"
#include "render/RenderProfile.h"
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
#include <string_view>
#include <thread>
#include <unordered_map>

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
bool presentationMatches(const schema::NativeFrame &a, const schema::NativeFrame &b) {
  if (a.index() != b.index()) {
    return false;
  }
  if (const auto *a3 = std::get_if<schema::NativeFrame3D>(&a)) {
    const auto &b3 = std::get<schema::NativeFrame3D>(b);
    return a3->tick == b3.tick && a3->entities == b3.entities && a3->camera == b3.camera;
  }
  if (const auto *a2 = std::get_if<schema::NativeFrame2D>(&a)) {
    const auto &b2 = std::get<schema::NativeFrame2D>(b);
    return a2->tick == b2.tick && a2->entities == b2.entities && a2->camera == b2.camera;
  }
  return a == b;
}
Json serializeAudioReport(const PlayerAudioReport &audio, const JsonSaveHostReport &saves) {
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

struct ParsedWsEndpoint {
  std::string host;
  std::uint16_t port = 0;
  std::string path = "/";
};

ParsedWsEndpoint parseWsEndpoint(std::string_view rawUrl) {
  if (rawUrl.rfind("wss://", 0) == 0) {
    throw Error("argument",
                "Direct TLS WebSocket (wss://) is not supported by game-player; use ws://");
  }
  if (rawUrl.rfind("ws://", 0) != 0) {
    throw Error("argument", "Server URL must begin with ws://");
  }
  std::string_view rest = rawUrl.substr(5);
  std::string_view path = "/";
  if (const std::size_t slash = rest.find('/'); slash != std::string_view::npos) {
    path = rest.substr(slash);
    rest = rest.substr(0, slash);
  }
  if (rest.empty()) {
    throw Error("argument", "Server URL is missing host");
  }
  const std::size_t colon = rest.rfind(':');
  if (colon == std::string_view::npos || colon == 0 || colon + 1 >= rest.size()) {
    throw Error("argument", "Server URL must specify ws://host:port");
  }
  const std::string host(rest.substr(0, colon));
  const std::string portStr(rest.substr(colon + 1));
  std::uint32_t portVal = 0;
  for (const char ch : portStr) {
    if (ch < '0' || ch > '9') {
      throw Error("argument", "Server URL port must be numeric");
    }
    portVal = portVal * 10u + static_cast<std::uint32_t>(ch - '0');
    if (portVal > 65535u) {
      throw Error("argument", "Server URL port out of range");
    }
  }
  if (portVal == 0u) {
    throw Error("argument", "Server URL port must be 1..65535");
  }
  return ParsedWsEndpoint{host, static_cast<std::uint16_t>(portVal), std::string(path)};
}

std::string sha256OfString(std::string_view text) {
  std::vector<std::uint8_t> bytes(text.begin(), text.end());
  return assetDigest(bytes);
}

std::string computeAssetManifestDigestFromDoc(const schema::NativeGameDocument &doc) {
  return std::visit(
      [](const auto &typed) -> std::string {
        using T = std::decay_t<decltype(typed)>;
        if constexpr (std::is_same_v<T, schema::NativeGame3dDocument> ||
                      std::is_same_v<T, schema::NativeGame2dDocument>) {
          if (typed.assets.empty()) {
            return sha256OfString("[]");
          }
          std::vector<std::string> lines;
          lines.reserve(typed.assets.size());
          for (const auto &asset : typed.assets) {
            std::string entry = asset.id;
            entry.push_back('|');
            entry.append(asset.path);
            entry.push_back('|');
            entry.append(asset.digest);
            entry.push_back('|');
            entry.append(std::to_string(asset.size));
            lines.push_back(std::move(entry));
          }
          std::sort(lines.begin(), lines.end());
          std::string canonical;
          for (const auto &line : lines) {
            canonical.append(line);
            canonical.push_back('\n');
          }
          return sha256OfString(canonical);
        }
        return sha256OfString("[]");
      },
      doc);
}

const schema::NativeGameScene *findScene3D(const schema::NativeGame3dDocument &doc,
                                           const std::string &sceneId) {
  for (const auto &scene : doc.scenes) {
    if (scene.id == sceneId) {
      return &scene;
    }
  }
  for (const auto &scene : doc.scenes) {
    if (scene.id == doc.initialSceneId) {
      return &scene;
    }
  }
  return doc.scenes.empty() ? nullptr : &doc.scenes.front();
}

struct MultiplayerEnrichCache {
  struct Scene3DEntry {
    const schema::NativeGameScene *scene = nullptr;
    std::unordered_map<std::string_view, const schema::NativeGameEntity *> entitiesById;
  };
  struct Scene2DEntry {
    const schema::NativeGame2dScene *scene = nullptr;
    std::unordered_map<std::string_view, const schema::NativeGame2dEntity *> entitiesById;
  };

  std::unordered_map<std::string_view, Scene3DEntry> scenes3d;
  const Scene3DEntry *fallbackScene3d = nullptr;
  std::unordered_map<std::string_view, Scene2DEntry> scenes2d;
  const Scene2DEntry *fallbackScene2d = nullptr;

  explicit MultiplayerEnrichCache(const schema::NativeGameDocument &doc) {
    if (const auto *d3 = std::get_if<schema::NativeGame3dDocument>(&doc)) {
      scenes3d.reserve(d3->scenes.size());
      for (const auto &scene : d3->scenes) {
        Scene3DEntry entry;
        entry.scene = &scene;
        entry.entitiesById.reserve(scene.entities.size());
        for (const auto &ent : scene.entities) {
          entry.entitiesById.emplace(ent.id, &ent);
        }
        auto [it, inserted] = scenes3d.emplace(scene.id, std::move(entry));
        if (scene.id == d3->initialSceneId) {
          fallbackScene3d = &it->second;
        }
      }
      if (!fallbackScene3d && !d3->scenes.empty()) {
        if (const auto it = scenes3d.find(d3->scenes.front().id); it != scenes3d.end()) {
          fallbackScene3d = &it->second;
        }
      }
    } else if (const auto *d2 = std::get_if<schema::NativeGame2dDocument>(&doc)) {
      scenes2d.reserve(d2->scenes.size());
      for (const auto &scene : d2->scenes) {
        Scene2DEntry entry;
        entry.scene = &scene;
        entry.entitiesById.reserve(scene.entities.size());
        for (const auto &ent : scene.entities) {
          entry.entitiesById.emplace(ent.id, &ent);
        }
        auto [it, inserted] = scenes2d.emplace(scene.id, std::move(entry));
        if (scene.id == d2->initialSceneId) {
          fallbackScene2d = &it->second;
        }
      }
      if (!fallbackScene2d && !d2->scenes.empty()) {
        if (const auto it = scenes2d.find(d2->scenes.front().id); it != scenes2d.end()) {
          fallbackScene2d = &it->second;
        }
      }
    }
  }

  [[nodiscard]] const Scene3DEntry *find3D(std::string_view sceneId) const noexcept {
    if (const auto it = scenes3d.find(sceneId); it != scenes3d.end()) {
      return &it->second;
    }
    return fallbackScene3d;
  }

  [[nodiscard]] const Scene2DEntry *find2D(std::string_view sceneId) const noexcept {
    if (const auto it = scenes2d.find(sceneId); it != scenes2d.end()) {
      return &it->second;
    }
    return fallbackScene2d;
  }
};

schema::NativeFrame enrichNetworkFrameForPresentation(schema::NativeFrame frame,
                                                      const schema::NativeGameDocument &doc,
                                                      const MultiplayerEnrichCache &enrichCache,
                                                      const std::string &controlledEntityId,
                                                      double cameraYaw, double cameraPitch) {
  if (auto *f3 = std::get_if<schema::NativeFrame3D>(&frame)) {
    const auto *d3 = std::get_if<schema::NativeGame3dDocument>(&doc);
    if (!d3) {
      return frame;
    }
    const auto *sceneEntry = enrichCache.find3D(f3->sceneId);
    if (sceneEntry != nullptr && sceneEntry->scene != nullptr) {
      const auto *scene = sceneEntry->scene;
      if (scene->environment.has_value() && !f3->environment.has_value()) {
        f3->environment = scene->environment;
      }
      const auto &authoredById = sceneEntry->entitiesById;
      for (auto &fe : f3->entities) {
        const auto it = authoredById.find(fe.id);
        if (it == authoredById.end()) {
          continue;
        }
        const auto &authored = *it->second;
        if (!fe.visual.has_value() && authored.visual.has_value()) {
          if (const auto *prim =
                  std::get_if<schema::NativeGameVisualPrimitive>(&*authored.visual)) {
            fe.visual = *prim;
          } else if (const auto *vm =
                         std::get_if<schema::NativeGameVisualModel>(&*authored.visual)) {
            schema::NativeFrameEntity3DVisualModel fm;
            fm.kind = "model";
            fm.assetId = vm->assetId;
            fm.castShadow = vm->castShadow;
            fm.receiveShadow = vm->receiveShadow;
            fm.cameraRelative = vm->cameraRelative;
            fe.visual = std::move(fm);
          }
        }
        if (!fe.light3d.has_value() && authored.light3d.has_value()) {
          fe.light3d = authored.light3d;
        }
        if (!fe.decal3d.has_value() && authored.decal3d.has_value()) {
          fe.decal3d = authored.decal3d;
        }
      }
    }
    if (d3->camera.has_value()) {
      if (const auto *fp = std::get_if<schema::NativeGameFirstPersonCamera>(&*d3->camera)) {
        std::array<double, 3> targetPos{0.0, 1.1, 0.0};
        for (const auto &fe : f3->entities) {
          if (fe.id == controlledEntityId) {
            targetPos = fe.transform.position;
            break;
          }
        }
        schema::NativeGameFixedCamera cam;
        cam.position = {targetPos[0] + fp->offset[0], targetPos[1] + fp->offset[1],
                        targetPos[2] + fp->offset[2]};
        const double cosPitch = std::cos(cameraPitch);
        const double dirX = std::sin(cameraYaw) * cosPitch;
        const double dirY = std::sin(cameraPitch);
        const double dirZ = -std::cos(cameraYaw) * cosPitch;
        cam.target = {cam.position[0] + dirX, cam.position[1] + dirY, cam.position[2] + dirZ};
        cam.up = std::array<double, 3>{0.0, 1.0, 0.0};
        cam.fov = fp->fov;
        cam.near = fp->near;
        cam.far = fp->far;
        cam.omittedFields_.reset();
        f3->camera = cam;
      } else if (const auto *fc = std::get_if<schema::NativeGameFixedCamera>(&*d3->camera)) {
        f3->camera = *fc;
      }
    }
  } else if (auto *f2 = std::get_if<schema::NativeFrame2D>(&frame)) {
    const auto *sceneEntry = enrichCache.find2D(f2->sceneId);
    if (sceneEntry != nullptr) {
      const auto &authoredById = sceneEntry->entitiesById;
      for (auto &fe : f2->entities) {
        const auto it = authoredById.find(fe.id);
        if (it == authoredById.end()) {
          continue;
        }
        if (!fe.sprite.has_value() && it->second->sprite.has_value()) {
          fe.sprite = it->second->sprite;
        }
      }
    }
  }
  return frame;
}
int capture(GameViewport &item, QQuickRenderControl &control, QQuickWindow &window, QSize size,
            const QString &path, std::size_t benchmarkFrames, Json &captureTimings) {
  item.setParentItem(window.contentItem());
  item.setSize(size);
  window.resize(size);
  if (!control.initialize()) {
    throw Error("render", "QQuickRenderControl could not initialize the "
                          "requested graphics backend");
  }
  auto *rhi = control.rhi();
  std::unique_ptr<QRhiTexture> texture(rhi->newTexture(
      QRhiTexture::RGBA8, size, 1, QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
  std::unique_ptr<QRhiRenderBuffer> depth(
      rhi->newRenderBuffer(QRhiRenderBuffer::DepthStencil, size));
  if (!texture->create() || !depth->create()) {
    throw Error("render", "Capture target allocation failed");
  }
  QRhiTextureRenderTargetDescription description{QRhiColorAttachment(texture.get())};
  description.setDepthStencilBuffer(depth.get());
  std::unique_ptr<QRhiTextureRenderTarget> target(rhi->newTextureRenderTarget(description));
  std::unique_ptr<QRhiRenderPassDescriptor> pass(target->newCompatibleRenderPassDescriptor());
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
        frameTimes.push_back(
            std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - started)
                .count());
      }
    }
    if (!item.renderError().isEmpty() && (!item.isRetryingRenderError() || frame + 1 == count)) {
      throw Error("render", item.renderError().toStdString());
    }
  }
  rhi->finish();
  if (!frameTimes.empty()) {
    std::sort(frameTimes.begin(), frameTimes.end());
    captureTimings = {
        {"samples", frameTimes.size()},
        {"warmup", 30},
        {"p95Ms", frameTimes.at(static_cast<std::size_t>(std::ceil(frameTimes.size() * .95)) - 1)},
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
      QImage(reinterpret_cast<const uchar *>(readback.data.constData()), readback.pixelSize.width(),
             readback.pixelSize.height(), QImage::Format_RGBA8888)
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
                       {"multiplayerDirectJoin", true},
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
      {{{"c", "capture"}, "Capture an exact committed tick without a window", "path"},
       {"tick", "Tick to capture", "tick", "0"},
       {"verify-restore", "Verify same-session snapshot restoration before capturing"},
       {"quit-after", "Exit interactive playback after this committed tick", "tick"},
       {"width", "Viewport width", "pixels", "640"},
       {"height", "Viewport height", "pixels", "480"},
       {"inputs", "Recorded input frames JSON array", "path"},
       {"replay-saves", "Replay recorded JSON load results without storage IO"},
       {"report", "Write structured render report", "path"},
       {"record-inputs", "Write interactive input frames on exit", "path"},
       {"assets-dir", "Root of the prepared asset manifest", "path"},
       {"audio-capture", "Write offline stereo WAV while capturing", "path"},
       {"benchmark-frames", "Measure synchronized render frames after 30 warmup frames", "count",
        "0"},
       {"server", "Connect to an authoritative multiplayer match server (ws://host:port[/path])",
        "url"},
       {"render-profile",
        "Scalable rendering quality preset (desktop-high, desktop-medium, mobile-baseline, "
        "mobile-low)",
        "preset"}});
  parser.process(app);
  try {
    if (parser.positionalArguments().size() != 1) {
      throw Error("argument", "Provide one native game document");
    }
    bool validWidth = false, validHeight = false, validTick = false;
    const int width = parser.value("width").toInt(&validWidth),
              height = parser.value("height").toInt(&validHeight);
    const auto ticks = parser.value("tick").toULongLong(&validTick);
    if (!validWidth || !validHeight || !validTick || width < 64 || height < 64 || width > 4096 ||
        height > 4096 || ticks > 1'000'000) {
      throw Error("argument", "Viewport must be 64..4096 pixels and tick 0..1000000");
    }
    bool validBenchmark = false;
    const auto benchmarkFrames = parser.value("benchmark-frames").toULongLong(&validBenchmark);
    if (!validBenchmark || benchmarkFrames > 10000 ||
        (benchmarkFrames && !parser.isSet("capture"))) {
      throw Error("argument", "Benchmark requires capture and 1..10000 measured frames");
    }
    if (parser.isSet("verify-restore") && !parser.isSet("capture")) {
      throw Error("argument", "Restore verification requires capture");
    }
    RenderProfile renderProfile = makeRenderProfile(RenderProfilePreset::DesktopHigh);
    if (parser.isSet("render-profile")) {
      const auto parsedPreset =
          parseRenderProfilePreset(parser.value("render-profile").toStdString());
      if (!parsedPreset.has_value()) {
        throw Error("argument", "Invalid render profile preset; expected desktop-high, "
                                "desktop-medium, mobile-baseline, or mobile-low");
      }
      renderProfile = makeRenderProfile(*parsedPreset);
    }
    const std::optional<ParsedWsEndpoint> serverEndpoint =
        parser.isSet("server")
            ? std::optional<ParsedWsEndpoint>(parseWsEndpoint(parser.value("server").toStdString()))
            : std::nullopt;
    if (serverEndpoint.has_value() && parser.isSet("verify-restore")) {
      throw Error("argument", "Restore verification is only supported in local offline mode");
    }
    const auto assetStarted = std::chrono::steady_clock::now();
    // Boundary ingress: decode immutable document once and share across threads (R3-1).
    const auto typedDocPtr = std::make_shared<const schema::NativeGameDocument>(
        validateDocumentTyped(readJson(parser.positionalArguments().front())));
    const auto &typedDoc = *typedDocPtr;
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
    const std::string gameTitle = doc3d ? doc3d->title : (doc2d ? doc2d->title : "NodeTool game");
    const std::vector<schema::NativeGameInputAction> emptyInputActions;
    const auto &inputActions =
        doc3d ? doc3d->inputActions : (doc2d ? doc2d->inputActions : emptyInputActions);
    const auto root =
        parser.isSet("assets-dir")
            ? std::filesystem::path(parser.value("assets-dir").toStdString())
            : std::filesystem::path(parser.positionalArguments().front().toStdString())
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
          settings.maxVertices = static_cast<std::size_t>(asset.importSettings->maxVertices);
        }
        if (!asset.importSettings->omittedFields_.test(
                schema::NativeGameAssetImportSettings::kOmitted_maxIndices) &&
            asset.importSettings->maxIndices >= 0) {
          settings.maxIndices = static_cast<std::size_t>(asset.importSettings->maxIndices);
        }
        if (!asset.importSettings->omittedFields_.test(
                schema::NativeGameAssetImportSettings::kOmitted_maxNodes) &&
            asset.importSettings->maxNodes >= 0) {
          settings.maxNodes = static_cast<std::size_t>(asset.importSettings->maxNodes);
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
          if (const auto *vm = std::get_if<schema::NativeGameVisualModel>(&*e3d->authored.visual)) {
            (*renderModels)[vm->assetId] = assets.model(vm->assetId);
          }
        }
      }
    });
    assetLoad.get();
    if (doc3d) {
      renderImages = std::make_shared<RenderImages>(prepareImagesTyped(assets, doc3d->assets));
    } else if (doc2d) {
      renderImages = std::make_shared<RenderImages>(prepareImagesTyped(assets, doc2d->assets));
    } else {
      renderImages = std::make_shared<RenderImages>();
    }
    const auto renderFonts = doc3d ? prepareHudFonts3DTyped(assets, doc3d->assets)
                                   : std::make_shared<const RenderFonts>();
    const auto assetPrepareMs =
        std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - assetStarted)
            .count();
    PlayerAudioReport typedAudioReport;
    JsonSaveHostReport typedSaveReport;
    Json simulationFailure = Json::object();
    std::vector<float> audioCapture;
    const auto captureAudio = [&](const std::vector<float> &pcm) {
      if (parser.isSet("audio-capture")) {
        if (audioCapture.size() + pcm.size() > std::size_t{48'000} * 2 * 300) {
          throw Error("resource_limit", "Audio capture exceeds five minutes");
        }
        audioCapture.insert(audioCapture.end(), pcm.begin(), pcm.end());
      }
    };
    const auto mailbox = std::make_shared<FrameMailbox>();
    InputState input;
    input.recording = parser.isSet("record-inputs");
    input.lookEnabled = GameViewport::acceptsCameraLookTyped(typedDoc);
    std::promise<void> prepared;
    auto ready = prepared.get_future();
    const bool offscreen = parser.isSet("capture");
    std::jthread simulation([&](std::stop_token stop) {
      try {
        if (serverEndpoint.has_value()) {
          const auto nowMs = []() -> std::uint64_t {
            return static_cast<std::uint64_t>(
                std::chrono::duration_cast<std::chrono::milliseconds>(
                    std::chrono::steady_clock::now().time_since_epoch())
                    .count());
          };
          net::WebSocketClientTransport transport;
          const std::uint64_t connectStartMs = nowMs();
          if (!transport.connect(serverEndpoint->host, serverEndpoint->port, serverEndpoint->path,
                                 connectStartMs)) {
            throw Error("network", "Failed to connect to match server: " + transport.lastError());
          }
          multiplayer::MultiplayerClientConfig mpConfig;
          mpConfig.buildIdentity = std::string(Session::buildIdentity());
          mpConfig.documentDigest = sha256OfString(documentText(typedDoc, -1));
          mpConfig.assetManifestDigest = computeAssetManifestDigestFromDoc(typedDoc);

          std::optional<player::BlacksiteCup> cup;
          if (doc3d && doc3d->id == "blacksite-cup") {
            cup.emplace(*doc3d, mpConfig.predictor);
          }
          multiplayer::MultiplayerClient client(mpConfig, transport,
                                                transport.serverConnectionId());
          bool joinSent = false;
          const std::uint64_t joinDeadlineMs = connectStartMs + 10'000ULL;
          while (!stop.stop_requested()) {
            const std::uint64_t tMs = nowMs();
            transport.poll(tMs);
            if (!joinSent && transport.isConnected(transport.serverConnectionId())) {
              joinSent = client.beginJoin(tMs);
            }
            if (joinSent) {
              client.poll(tMs, 1.0F / 60.0F);
              if (client.connectionState() == multiplayer::ClientConnectionState::Rejected) {
                throw Error("network", "Match server rejected join: " + client.lastErrorMessage());
              }
              if (client.isJoined() && client.presentation().valid) {
                break;
              }
            }
            if (tMs >= joinDeadlineMs) {
              throw Error("network", "Timed out waiting for match server baseline");
            }
            (void)transport.waitForActivity(10);
          }
          if (stop.stop_requested()) {
            throw Error("cancelled", "Multiplayer player preparation cancelled");
          }

          double cameraYaw = 0.0;
          double cameraPitch = -0.1;
          double cameraSensitivity = 0.0025;
          double minPitch = -1.3;
          double maxPitch = 1.3;
          if (doc3d && doc3d->camera.has_value()) {
            if (const auto *fp =
                    std::get_if<schema::NativeGameFirstPersonCamera>(&*doc3d->camera)) {
              cameraYaw = fp->yaw;
              cameraPitch = fp->pitch;
              cameraSensitivity = fp->sensitivity;
              minPitch = fp->minPitch;
              maxPitch = fp->maxPitch;
            }
          }

          std::string syncedSceneId;
          std::uint32_t syncedEpoch = client.matchEpoch();
          const auto syncStaticCollidersForScene = [&](const std::string &sceneId) {
            if (!doc3d || sceneId == syncedSceneId) {
              return;
            }
            syncedSceneId = sceneId;
            if (const auto *scene = findScene3D(*doc3d, sceneId)) {
              client.mutablePredictor().setStaticColliders(
                  multiplayer::MultiplayerClient::extractStaticColliders(*scene));
            }
          };
          syncStaticCollidersForScene(client.presentation().sceneId);

          const MultiplayerEnrichCache enrichCache(typedDoc);
          PlayerAudio audio(assets, typedDoc, offscreen);
          const auto present = [&] {
            auto frame = enrichNetworkFrameForPresentation(
                client.buildNativeFrame(), typedDoc, enrichCache, client.controlledEntityId(),
                cameraYaw, cameraPitch);
            if (cup) {
              cup->present(frame, client.presentation());
            }
            return frame;
          };
          auto initialFrame = present();
          audio.consumeFrameTyped(initialFrame);

          if (offscreen) {
            // Complete the entire multiplayer offscreen step loop and final audio
            // report BEFORE signaling prepared so capture never races with simulation (R3-21).
            schema::NativeFrame finalFrame = std::move(initialFrame);
            for (std::uint64_t step = 0; step < ticks && !stop.stop_requested(); ++step) {
              const std::uint64_t tMs = nowMs();
              const TickInput scripted =
                  step < typedInputs.size() ? typedInputs[step] : TickInput{};
              std::array<float, 3> move{0.0F, 0.0F, 0.0F};
              if (scripted.move.has_value()) {
                if (const auto *v3 = std::get_if<Vec3>(&*scripted.move)) {
                  move = {static_cast<float>((*v3)[0]), static_cast<float>((*v3)[1]),
                          static_cast<float>((*v3)[2])};
                } else if (const auto *v2 =
                               std::get_if<schema::NativeGame2dVector>(&*scripted.move)) {
                  move = {static_cast<float>(v2->x), static_cast<float>(v2->y), 0.0F};
                }
              }
              std::array<float, 2> look{0.0F, 0.0F};
              if (scripted.look.has_value()) {
                look = {static_cast<float>(scripted.look->x), static_cast<float>(scripted.look->y)};
                cameraYaw += scripted.look->x * cameraSensitivity;
                cameraPitch = std::clamp(cameraPitch - scripted.look->y * cameraSensitivity,
                                         minPitch, maxPitch);
              }
              std::vector<net::ActionInput> netActions;
              netActions.reserve(scripted.actions.size());
              for (const auto &[k, v] : scripted.actions) {
                netActions.push_back(net::ActionInput{k, v});
              }
              if (cup) {
                const auto scores = std::ranges::find(netActions, "scores", &net::ActionInput::name);
                cup->input(move, cameraYaw, scores != netActions.end() && scores->pressed);
              }
              (void)client.submitLocalInput(move, look, scripted.jump, netActions, tMs);
              (void)transport.waitForActivity(16);
              client.poll(nowMs(), 1.0F / 60.0F);
              syncStaticCollidersForScene(client.presentation().sceneId);
              auto frame = present();
              audio.consumeFrameTyped(frame);
              captureAudio(audio.mixTick(PlayerAudio::Clock::Client));
              finalFrame = std::move(frame);
            }
            transport.disconnect(transport.serverConnectionId(),
                                 net::DisconnectReason::ClientRequested, "capture_done");
            transport.poll(nowMs());
            mailbox->publishTyped(std::move(finalFrame));
            typedAudioReport = audio.reportTyped();
            prepared.set_value();
            return;
          }

          mailbox->publishTyped(std::move(initialFrame));
          typedAudioReport = audio.reportTyped();
          prepared.set_value();

          auto deadline = std::chrono::steady_clock::now();
          while (!stop.stop_requested()) {
            deadline += std::chrono::microseconds(16667);
            const std::uint64_t tMs = nowMs();
            if (!input.paused.load()) {
              auto value = player::consumeInputTyped(input);
              const auto lookOpt = value.look;
              value = movementInputTyped(value.actions, is2D);
              std::array<float, 3> move{0.0F, 0.0F, 0.0F};
              if (value.move.has_value()) {
                if (const auto *v3 = std::get_if<Vec3>(&*value.move)) {
                  move = {static_cast<float>((*v3)[0]), static_cast<float>((*v3)[1]),
                          static_cast<float>((*v3)[2])};
                } else if (const auto *v2 =
                               std::get_if<schema::NativeGame2dVector>(&*value.move)) {
                  move = {static_cast<float>(v2->x), static_cast<float>(v2->y), 0.0F};
                }
              }
              std::array<float, 2> look{0.0F, 0.0F};
              if (lookOpt.has_value()) {
                look = {static_cast<float>(lookOpt->x), static_cast<float>(lookOpt->y)};
                cameraYaw += lookOpt->x * cameraSensitivity;
                cameraPitch = std::clamp(cameraPitch - lookOpt->y * cameraSensitivity, minPitch,
                                         maxPitch);
              }
              std::vector<net::ActionInput> netActions;
              netActions.reserve(value.actions.size());
              for (const auto &[k, v] : value.actions) {
                netActions.push_back(net::ActionInput{k, v});
              }
              if (cup) {
                const auto scores = std::ranges::find(netActions, "scores", &net::ActionInput::name);
                cup->input(move, cameraYaw, scores != netActions.end() && scores->pressed);
              }
              (void)client.submitLocalInput(move, look, value.jump, netActions, tMs);
            }
            client.poll(tMs, 1.0F / 60.0F);
            if (client.matchEpoch() != syncedEpoch) {
              syncedEpoch = client.matchEpoch();
              player::clearInput(input);
            }
            syncStaticCollidersForScene(client.presentation().sceneId);
            if (client.presentation().valid) {
              auto frame = present();
              audio.consumeFrameTyped(frame);
              mailbox->publishTyped(std::move(frame));
            }
            audio.mixTick(PlayerAudio::Clock::Client);
            std::this_thread::sleep_until(deadline);
            if (std::chrono::steady_clock::now() - deadline > std::chrono::milliseconds(250)) {
              deadline = std::chrono::steady_clock::now();
            }
          }
          transport.disconnect(transport.serverConnectionId(),
                               net::DisconnectReason::ClientRequested, "player_exit");
          transport.poll(nowMs());
          typedAudioReport = audio.reportTyped();
          return;
        }
        Session session(typedDoc);
        JsonSaveHost jsonSaves(gameId, true, parser.isSet("replay-saves"));
        PlayerAudio audio(assets, typedDoc, offscreen);
        // Reuse committed frame from initial/final step instead of rebuilding frameTyped() (R3-4).
        schema::NativeFrame currentFrame = session.frameTyped();
        audio.consumeFrameTyped(currentFrame);
        for (std::uint64_t tick = 0; tick < ticks; ++tick) {
          if (stop.stop_requested()) {
            throw Error("cancelled", "Player preparation cancelled");
          }
          currentFrame = jsonSaves.stepTyped(
              session, tick < typedInputs.size() ? typedInputs[tick] : TickInput{});
          audio.consumeFrameTyped(currentFrame);
          captureAudio(audio.mixTick());
        }
        if (parser.isSet("verify-restore")) {
          const auto checkpoint = session.snapshotTyped();
          session.stepTyped({});
          session.restoreTyped(checkpoint);
          auto restored = session.frameTyped();
          if (!presentationMatches(restored, currentFrame)) {
            throw Error("snapshot_error", "Restored committed presentation differs");
          }
          currentFrame = std::move(restored);
        }
        mailbox->publishTyped(std::move(currentFrame));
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
          if (std::chrono::steady_clock::now() - deadline > std::chrono::milliseconds(250)) {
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
          simulationFailure = {
              {"status", "error"}, {"code", "simulation"}, {"message", error.what()}};
        } catch (...) {
          simulationFailure = {
              {"status", "error"}, {"code", "simulation"}, {"message", "Player simulation failed"}};
        }
        try {
          prepared.set_exception(failure);
        } catch (const std::future_error &) {
          std::cerr << simulationFailure.dump() << '\n';
          QMetaObject::invokeMethod(&app, [&app]() { app.exit(1); }, Qt::QueuedConnection);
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
      vulkan.setApiVersion(QVersionNumber(1, 1));
      if (!vulkan.create()) {
        throw Error("render",
                    "Vulkan instance creation failed: " + std::to_string(vulkan.errorCode()));
      }
    }
#else
    if (useVulkan) {
      throw Error("render", "Vulkan was requested, but this Qt build has no Vulkan support");
    }
#endif
    if (offscreen) {
      // Join the completed simulation preparation worker before capture and
      // report serialization so mailbox and audio/save reports are fully synchronized (R3-21).
      if (simulation.joinable()) {
        simulation.join();
      }
      QQuickRenderControl control;
      QQuickWindow window(&control);
#if QT_CONFIG(vulkan)
      if (useVulkan) {
        window.setVulkanInstance(&vulkan);
      }
#endif
      GameViewport item;
      item.setRenderProfile(renderProfile);
      item.setDocumentTyped(typedDocPtr);
      item.setModels(renderModels);
      item.setImages(renderImages);
      item.setFonts(renderFonts);
      item.setMailbox(mailbox);
      Json captureTimings = Json::object();
      const int result = capture(item, control, window, {width, height}, parser.value("capture"),
                                 benchmarkFrames, captureTimings);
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
        std::ofstream file(parser.value("audio-capture").toStdString(), std::ios::binary);
        file.write(reinterpret_cast<const char *>(bytes.data()), std::streamsize(bytes.size()));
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
    window.setTitle(
        QString::fromStdString(gameTitle.empty() ? std::string("NodeTool game") : gameTitle));
    window.resize(width, height);
    GameViewport item;
    item.setRenderProfile(renderProfile);
    item.setParentItem(window.contentItem());
    item.setSize({double(width), double(height)});
    item.setDocumentTyped(typedDocPtr);
    item.setModels(renderModels);
    item.setImages(renderImages);
    item.setFonts(renderFonts);
    item.setMailbox(mailbox);
    item.setInputHandlerTyped([&](const TickInput &value) {
      player::applyViewportInput(input, value, inputActions, true);
    });
    QObject::connect(&window, &QQuickWindow::widthChanged, &item,
                     [&]() { item.setWidth(window.width()); });
    QObject::connect(&window, &QQuickWindow::heightChanged, &item,
                     [&]() { item.setHeight(window.height()); });
    // Gate interactive redraws on mailbox publication serial so paused local playback
    // stops requesting redundant 62.5 Hz renders while multiplayer/resumed updates
    // redraw immediately (R3-6). Keep quit-after and terminal render error checks independent (R3-17).
    std::uint64_t lastScheduledSerial = mailbox->publicationSerial();
    QTimer timer;
    QObject::connect(&timer, &QTimer::timeout, &item, [&]() {
      const std::uint64_t serial = mailbox->publicationSerial();
      if (serial != lastScheduledSerial) {
        lastScheduledSerial = serial;
        item.update();
      }
      const auto latestFrame = mailbox->latestTyped();
      if (parser.isSet("quit-after") && item.reportTyped().vertices.has_value() && latestFrame &&
          frameTick(*latestFrame) >= parser.value("quit-after").toULongLong()) {
        app.quit();
      }
      if (!item.renderError().isEmpty() && !item.isRetryingRenderError()) {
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
    finalReport["audio"] = serializeAudioReport(typedAudioReport, typedSaveReport);
    const auto committed = mailbox->latestTyped();
    finalReport["committedTick"] = committed ? frameTick(*committed) : 0ULL;
    finalReport["entityTransforms"] = Json::object();
    if (committed) {
      if (const auto *f3 = std::get_if<schema::NativeFrame3D>(committed.get())) {
        for (const auto &entity : f3->entities) {
          finalReport["entityTransforms"][entity.id] = schema::toJson(entity.transform);
        }
      } else if (const auto *f2 = std::get_if<schema::NativeFrame2D>(committed.get())) {
        for (const auto &entity : f2->entities) {
          finalReport["entityTransforms"][entity.id] = schema::toJson(entity.transform);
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
                       {"graphicsBackend", qgetenv("QSG_RHI_BACKEND").toStdString()}})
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
    std::cerr << Json({{"code", "player"}, {"message", error.what()}}).dump() << '\n';
    return 1;
  }
}
