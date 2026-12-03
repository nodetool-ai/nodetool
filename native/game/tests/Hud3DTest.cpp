#include "render/Hud3D.h"
#include "NativeGameJsonCodec.h"
#include "boundary/RuntimeJsonCodec.h"
#include <QGuiApplication>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>
using namespace nodetool::game;
using Json = nlohmann::json;
namespace {
void require(bool value, const char *message) {
  if (!value) {
    throw std::runtime_error(message);
  }
}
struct DecodedHudInputs {
  schema::NativeGame3dDocument document;
  schema::NativeFrame3D frame;
};
DecodedHudInputs decodeHudJson(const Json &document, const Json &frame) {
  DecodedHudInputs out;
  if (document.is_object()) {
    if (const auto it = document.find("presentation");
        it != document.end() && it->is_object()) {
      out.document.presentation = schema::fromJson_NativeGamePresentation(*it);
    }
    if (const auto it = document.find("ui");
        it != document.end() && it->is_object()) {
      out.document.ui = schema::fromJson_NativeGameUiTree(*it);
    }
  }
  if (frame.is_object()) {
    if (const auto it = frame.find("ui");
        it != frame.end() && it->is_object()) {
      out.frame.ui = schema::fromJson_NativeGameUiFrame(*it);
    }
  }
  if (!out.frame.ui.has_value() && document.is_object()) {
    if (const auto it = document.find("ui");
        it != document.end() && it->is_object() && it->contains("insets")) {
      out.frame.ui = schema::fromJson_NativeGameUiFrame(*it);
    }
  }
  return out;
}
const HudLayoutBox3D &typedBox(const HudLayout3D &layout,
                               const std::string &id) {
  for (const auto &entry : layout.nodes) {
    if (entry.id == id) {
      return entry;
    }
  }
  throw std::runtime_error("Missing typed HUD box: " + id);
}
bool approx(double a, double b) { return std::abs(a - b) < 1e-6; }
void runTypedTests() {
  schema::NativeGame3dDocument typedDoc;
  typedDoc.presentation = schema::NativeGamePresentation{16.0 / 9.0, 1280.0,
                                                         720.0};
  schema::NativeGameUiTree uiTree;
  schema::NativeGameUiTreeNodesItemPanel parentNode;
  parentNode.kind = "panel";
  parentNode.id = "parent";
  parentNode.anchor = schema::NativeGameUiTreeNodesItemPanelAnchor{1.0, 1.0};
  parentNode.offset =
      schema::NativeGameUiTreeNodesItemPanelOffset{-28.0, -26.0};
  parentNode.width = 260.0;
  parentNode.height = 74.0;
  parentNode.opacity = 0.5;
  parentNode.cornerRadius = 8.0;
  parentNode.color = "#1b1f2a";
  uiTree.nodes.push_back(parentNode);

  schema::NativeGameUiTreeNodesItemBar barNode;
  barNode.kind = "bar";
  barNode.id = "bar";
  barNode.parent = "parent";
  barNode.anchor = schema::NativeGameUiTreeNodesItemPanelAnchor{0.0, 0.0};
  barNode.offset = schema::NativeGameUiTreeNodesItemPanelOffset{16.0, 42.0};
  barNode.width = 110.0;
  barNode.height = 8.0;
  barNode.value = 9.0;
  barNode.max = 18.0;
  barNode.direction = schema::NativeGameUiTreeNodesItemBarDirection::RightToLeft;
  barNode.color = "#ffb04a";
  barNode.background = "#2a2216";
  uiTree.nodes.push_back(barNode);

  schema::NativeGameUiTreeNodesItemText labelNode;
  labelNode.kind = "text";
  labelNode.id = "label";
  labelNode.parent = "parent";
  labelNode.anchor = schema::NativeGameUiTreeNodesItemPanelAnchor{0.0, 0.0};
  labelNode.offset = schema::NativeGameUiTreeNodesItemPanelOffset{16.0, 10.0};
  labelNode.size = 20.0;
  labelNode.color = "#ffffff";
  labelNode.text = "AMMO 09";
  labelNode.align = schema::NativeGameUiTreeNodesItemTextAlign::Left;
  uiTree.nodes.push_back(labelNode);

  schema::NativeGameUiTreeNodesItemPanel hiddenPanel;
  hiddenPanel.kind = "panel";
  hiddenPanel.id = "hidden";
  hiddenPanel.visible = false;
  hiddenPanel.width = 100.0;
  hiddenPanel.height = 100.0;
  uiTree.nodes.push_back(hiddenPanel);

  schema::NativeGameUiTreeNodesItemText hiddenText;
  hiddenText.kind = "text";
  hiddenText.id = "hidden-text";
  hiddenText.parent = "hidden";
  hiddenText.text = "missing";
  uiTree.nodes.push_back(hiddenText);

  typedDoc.ui = uiTree;
  schema::NativeFrame3D emptyFrame;

  const auto typedLayout = layoutHud3DTyped(typedDoc, emptyFrame, {});
  require(approx(typedLayout.width, 1280.0) &&
              approx(typedLayout.height, 720.0),
          "Typed layout reports HUD canvas dimensions");
  require(typedLayout.nodes.size() == 3,
          "Typed layout omits hidden subtrees and retains visible widgets");
  const auto &tParent = typedBox(typedLayout, "parent");
  const auto &tBar = typedBox(typedLayout, "bar");
  const auto &tLabel = typedBox(typedLayout, "label");
  require(tParent.kind == "panel" && approx(tParent.x, 992.0) &&
              approx(tParent.y, 620.0) && approx(tParent.width, 260.0) &&
              approx(tParent.height, 74.0),
          "Typed root panel layout matches anchor/pivot/offset");
  require(tBar.kind == "bar" && approx(tBar.x, 1008.0) &&
              approx(tBar.y, 662.0) && approx(tBar.value, 9.0) &&
              approx(tBar.max, 18.0),
          "Typed child bar inherits parent placement and bar metrics");
  require(tLabel.kind == "text" && tLabel.text == "AMMO 09" &&
              approx(tLabel.x, 1008.0) && approx(tLabel.y, 630.0) &&
              tLabel.width > 0.0 && approx(tLabel.height, 25.0),
          "Typed text measures horizontal advance and default line height");

  // Exact layout and pixel round-trip parity across JSON boundary decode.
  const Json docJson = schema::toJson(typedDoc);
  const auto decodedFromJson = decodeHudJson(docJson, Json::object());
  const auto decodedLayout =
      layoutHud3DTyped(decodedFromJson.document, decodedFromJson.frame, {});
  require(decodedLayout == typedLayout,
          "Typed and JSON-decoded HUD layouts match exactly");
  const auto typedImage =
      paintHud3DTyped(typedDoc, emptyFrame, QSize(1280, 720), {});
  const auto decodedImage = paintHud3DTyped(
      decodedFromJson.document, decodedFromJson.frame, QSize(1280, 720), {});
  require(typedImage == decodedImage,
          "Typed and JSON-decoded HUD paint produce identical pixels");
  const auto typedScaled =
      paintHud3DTyped(typedDoc, emptyFrame, QSize(640, 360), {});
  const auto decodedScaled = paintHud3DTyped(
      decodedFromJson.document, decodedFromJson.frame, QSize(640, 360), {});
  require(typedScaled.size() == QSize(640, 360) && typedScaled == decodedScaled,
          "Typed and JSON-decoded scaled HUD paint produce identical pixels");

  // Safe-area insets, frame UI override, and vertical bar fill directions.
  schema::NativeFrame3D insetFrame;
  schema::NativeGameUiFrame frameUi;
  frameUi.safeArea = true;
  frameUi.insets = schema::NativeGameUiFrameInsets{20.0, 40.0, 30.0, 50.0};
  schema::NativeGameUiTreeNodesItemBar verticalBar;
  verticalBar.kind = "bar";
  verticalBar.id = "vbar";
  verticalBar.anchor = schema::NativeGameUiTreeNodesItemPanelAnchor{0.0, 0.0};
  verticalBar.pivot = schema::NativeGameUiTreeNodesItemPanelAnchor{0.0, 0.0};
  verticalBar.width = 20.0;
  verticalBar.height = 100.0;
  verticalBar.value = 50.0;
  verticalBar.max = 100.0;
  verticalBar.direction =
      schema::NativeGameUiTreeNodesItemBarDirection::BottomToTop;
  verticalBar.color = "#00ff00";
  verticalBar.background = "#101010";
  frameUi.nodes.push_back(verticalBar);

  schema::NativeGameUiTreeNodesItemPanel cornerPanel;
  cornerPanel.kind = "panel";
  cornerPanel.id = "corner";
  cornerPanel.anchor = schema::NativeGameUiTreeNodesItemPanelAnchor{1.0, 1.0};
  cornerPanel.width = 100.0;
  cornerPanel.height = 50.0;
  frameUi.nodes.push_back(cornerPanel);
  insetFrame.ui = frameUi;

  const auto insetLayout = layoutHud3DTyped(typedDoc, insetFrame, {});
  const auto &vbarBox = typedBox(insetLayout, "vbar");
  const auto &cornerBox = typedBox(insetLayout, "corner");
  require(approx(vbarBox.x, 50.0) && approx(vbarBox.y, 20.0),
          "Safe-area top-left inset shifts origin");
  require(approx(cornerBox.x, 1140.0) && approx(cornerBox.y, 640.0),
          "Safe-area right/bottom insets shrink root placement bounds");
  const auto insetImage =
      paintHud3DTyped(typedDoc, insetFrame, QSize(1280, 720), {});
  const auto topPixel = insetImage.pixelColor(60, 35);
  const auto bottomPixel = insetImage.pixelColor(60, 100);
  require(bottomPixel.green() > topPixel.green(),
          "Bottom-to-top bar fills from the bottom edge");
  const auto decodedInset = decodeHudJson(docJson, schema::toJson(insetFrame));
  const auto decodedInsetImage = paintHud3DTyped(
      decodedInset.document, decodedInset.frame, QSize(1280, 720), {});
  require(insetImage == decodedInsetImage,
          "Safe-area frame override round-trips through JSON identically");

  // Safe-area disabled ignores insets.
  insetFrame.ui->safeArea = false;
  const auto noInsetLayout = layoutHud3DTyped(typedDoc, insetFrame, {});
  const auto &noInsetVbar = typedBox(noInsetLayout, "vbar");
  require(approx(noInsetVbar.x, 0.0) && approx(noInsetVbar.y, 0.0),
          "Disabled safeArea ignores frame insets");

  // TopToBottom bar, LeftToRight bar, and Center/Right text alignment parity.
  {
    schema::NativeGame3dDocument alignDoc;
    alignDoc.presentation =
        schema::NativeGamePresentation{16.0 / 9.0, 320.0, 180.0};
    schema::NativeGameUiTree alignTree;
    schema::NativeGameUiTreeNodesItemBar topDownBar;
    topDownBar.kind = "bar";
    topDownBar.id = "td-bar";
    topDownBar.offset = schema::NativeGameUiTreeNodesItemPanelOffset{10.0, 10.0};
    topDownBar.width = 20.0;
    topDownBar.height = 80.0;
    topDownBar.value = 40.0;
    topDownBar.max = 80.0;
    topDownBar.direction =
        schema::NativeGameUiTreeNodesItemBarDirection::TopToBottom;
    topDownBar.color = "#0000ff";
    topDownBar.background = "#101010";
    alignTree.nodes.push_back(topDownBar);

    schema::NativeGameUiTreeNodesItemText centeredText;
    centeredText.kind = "text";
    centeredText.id = "centered";
    centeredText.offset =
        schema::NativeGameUiTreeNodesItemPanelOffset{40.0, 20.0};
    centeredText.width = 200.0;
    centeredText.size = 16.0;
    centeredText.text = "CENTER";
    centeredText.align = schema::NativeGameUiTreeNodesItemTextAlign::Center;
    alignTree.nodes.push_back(centeredText);

    schema::NativeGameUiTreeNodesItemText rightText;
    rightText.kind = "text";
    rightText.id = "right";
    rightText.offset =
        schema::NativeGameUiTreeNodesItemPanelOffset{40.0, 60.0};
    rightText.width = 200.0;
    rightText.size = 16.0;
    rightText.text = "RIGHT";
    rightText.align = schema::NativeGameUiTreeNodesItemTextAlign::Right;
    alignTree.nodes.push_back(rightText);

    alignDoc.ui = std::move(alignTree);
    const auto alignTyped =
        paintHud3DTyped(alignDoc, emptyFrame, QSize(320, 180), {});
    const auto alignDecoded =
        decodeHudJson(schema::toJson(alignDoc), Json::object());
    const auto alignRoundTrip = paintHud3DTyped(
        alignDecoded.document, alignDecoded.frame, QSize(320, 180), {});
    require(alignTyped == alignRoundTrip,
            "TopToBottom bar and Center/Right text align round-trip identically");
    require(alignTyped.pixelColor(20, 25).blue() >
                alignTyped.pixelColor(20, 75).blue(),
            "Top-to-bottom bar fills from the top edge");
  }

  // Missing prepared fontId rejected with asset error.
  {
    schema::NativeGame3dDocument missingFontDoc;
    schema::NativeGameUiTree tree;
    schema::NativeGameUiTreeNodesItemText t;
    t.kind = "text";
    t.id = "missing-font-text";
    t.fontId = "unprepared-font";
    t.text = "HELLO";
    tree.nodes.push_back(std::move(t));
    missingFontDoc.ui = std::move(tree);
    bool threw = false;
    try {
      (void)layoutHud3DTyped(missingFontDoc, emptyFrame, {});
    } catch (const Error &err) {
      threw = err.code == "asset";
    }
    require(threw, "Unprepared HUD fontId rejected with asset error");
  }

  // Document-level safe-area insets decoded into frame UI.
  {
    const Json docWithInsets = {
        {"presentation", {{"hudWidth", 400}, {"hudHeight", 200}}},
        {"ui",
         {{"safeArea", true},
          {"insets", {{"left", 15}, {"top", 10}, {"right", 25}, {"bottom", 20}}},
          {"nodes",
           Json::array({{{"kind", "panel"},
                         {"id", "inset-panel"},
                         {"anchor", {{"x", 0}, {"y", 0}}},
                         {"width", 50},
                         {"height", 30}}})}}}};
    const auto decoded = decodeHudJson(docWithInsets, Json::object());
    const auto insetLayoutDoc =
        layoutHud3DTyped(decoded.document, decoded.frame, {});
    require(insetLayoutDoc.nodes.size() == 1 &&
                approx(insetLayoutDoc.nodes.at(0).x, 15.0) &&
                approx(insetLayoutDoc.nodes.at(0).y, 10.0),
            "Document-level safeArea insets are preserved");
  }

  // Budget and unsupported widget checks.
  {
    schema::NativeGame3dDocument badCanvas;
    badCanvas.presentation = schema::NativeGamePresentation{1.0, 0.0, 720.0};
    bool threw = false;
    try {
      (void)layoutHud3DTyped(badCanvas, emptyFrame, {});
    } catch (const Error &err) {
      threw = err.code == "resource_limit";
    }
    require(threw, "Zero HUD canvas width rejected with resource_limit");
  }
  {
    schema::NativeGame3dDocument tooManyNodes;
    schema::NativeGameUiTree tree;
    for (int i = 0; i < 257; ++i) {
      schema::NativeGameUiTreeNodesItemPanel p;
      p.kind = "panel";
      p.id = "p" + std::to_string(i);
      tree.nodes.push_back(std::move(p));
    }
    tooManyNodes.ui = std::move(tree);
    bool threw = false;
    try {
      (void)layoutHud3DTyped(tooManyNodes, emptyFrame, {});
    } catch (const Error &err) {
      threw = err.code == "resource_limit";
    }
    require(threw, "More than 256 HUD nodes rejected with resource_limit");
  }
  {
    schema::NativeGame3dDocument unsupportedDoc;
    schema::NativeGameUiTree tree;
    tree.nodes.push_back(schema::OpaqueJson{R"({"kind":"button","id":"b"})"});
    unsupportedDoc.ui = std::move(tree);
    bool threw = false;
    try {
      (void)layoutHud3DTyped(unsupportedDoc, emptyFrame, {});
    } catch (const Error &err) {
      threw = err.code == "unsupported";
    }
    require(threw, "Unsupported HUD widget rejected with unsupported error");
  }

  // Typed font preparation: skips non-font assets and validates font bytes.
  {
    const auto tmpDir =
        std::filesystem::temp_directory_path() / "nodetool-hud3d-typed-test";
    std::filesystem::remove_all(tmpDir);
    std::filesystem::create_directories(tmpDir);
    const std::vector<std::uint8_t> badFontBytes{'N', 'O', 'T', 'F', 'O', 'N',
                                                 'T'};
    const auto badFontPath = tmpDir / "bad.ttf";
    {
      std::ofstream out(badFontPath, std::ios::binary);
      out.write(reinterpret_cast<const char *>(badFontBytes.data()),
                static_cast<std::streamsize>(badFontBytes.size()));
    }
    const std::string digest = assetDigest(badFontBytes);
    const std::vector<AssetManifestEntry> manifestEntries = {
        AssetManifestEntry{.id = "mesh-only",
                           .kind = "model",
                           .path = "unused.glb",
                           .digest = digest,
                           .size = 4},
        AssetManifestEntry{.id = "bad-font",
                           .kind = "font",
                           .path = "bad.ttf",
                           .digest = digest,
                           .size = badFontBytes.size()}};
    PreparedAssets assets(tmpDir, manifestEntries);

    std::vector<schema::NativeGameAsset> nonFontOnly;
    schema::NativeGameAsset meshAsset;
    meshAsset.id = "mesh-only";
    meshAsset.kind = schema::NativeGameAssetKind::Model;
    meshAsset.path = "unused.glb";
    meshAsset.size = 4;
    meshAsset.digest = digest;
    nonFontOnly.push_back(meshAsset);
    const auto emptyFonts = prepareHudFonts3DTyped(assets, nonFontOnly);
    require(emptyFonts && emptyFonts->families.empty(),
            "prepareHudFonts3DTyped ignores non-font manifest entries");

    std::vector<schema::NativeGameAsset> withBadFont = nonFontOnly;
    schema::NativeGameAsset fontAsset;
    fontAsset.id = "bad-font";
    fontAsset.kind = schema::NativeGameAssetKind::Font;
    fontAsset.path = "bad.ttf";
    fontAsset.size = static_cast<int64_t>(badFontBytes.size());
    fontAsset.digest = digest;
    withBadFont.push_back(fontAsset);
    bool decodeThrew = false;
    try {
      (void)prepareHudFonts3DTyped(assets, withBadFont);
    } catch (const Error &err) {
      decodeThrew = err.code == "asset";
    }
    require(decodeThrew,
            "prepareHudFonts3DTyped rejects invalid font bytes with asset error");
    std::filesystem::remove_all(tmpDir);
  }
}
} // namespace
int main(int argc, char **argv) {
  QGuiApplication app(argc, argv);
  try {
    runTypedTests();
    Json doc = {{"presentation", {{"hudWidth", 1280}, {"hudHeight", 720}}},
                {"ui",
                 {{"nodes", Json::array({{{"kind", "panel"},
                                          {"id", "parent"},
                                          {"anchor", {{"x", 1}, {"y", 1}}},
                                          {"offset", {{"x", -28}, {"y", -26}}},
                                          {"width", 260},
                                          {"height", 74},
                                          {"opacity", .5}},
                                         {{"kind", "bar"},
                                          {"id", "bar"},
                                          {"parent", "parent"},
                                          {"anchor", {{"x", 0}, {"y", 0}}},
                                          {"offset", {{"x", 16}, {"y", 42}}},
                                          {"width", 110},
                                          {"height", 8},
                                          {"value", 9},
                                          {"max", 18},
                                          {"direction", "rightToLeft"},
                                          {"color", "#ffb04a"},
                                          {"background", "#2a2216"}},
                                         {{"kind", "panel"},
                                          {"id", "hidden"},
                                          {"visible", false},
                                          {"width", 100},
                                          {"height", 100}},
                                         {{"kind", "text"},
                                          {"id", "hidden-text"},
                                          {"parent", "hidden"},
                                          {"text", "missing"}}})}}}};
    const auto decodedMain = decodeHudJson(doc, Json::object());
    const auto mainLayout =
        layoutHud3DTyped(decodedMain.document, decodedMain.frame, {});
    require(mainLayout.nodes.size() == 2, "Hidden subtrees omitted");
    const std::string parentId = "parent", barId = "bar";
    const auto &parent = typedBox(mainLayout, parentId),
               &bar = typedBox(mainLayout, barId);
    require(approx(parent.x, 992.0) && approx(parent.y, 620.0),
            "Root anchors use HUD dimensions");
    require(approx(bar.x, 1008.0) && approx(bar.y, 662.0),
            "Child offsets inherit panel placement");
    const auto image = paintHud3DTyped(decodedMain.document, decodedMain.frame,
                                       QSize(1280, 720), {});
    const auto left = image.pixelColor(1010, 665),
               right = image.pixelColor(1115, 665);
    require(right.red() > left.red(), "Right-to-left bar fills the right edge");
    require(right.alpha() > 0 && right.alpha() < 255,
            "Child bar inherits parent panel opacity");
    require(image.pixelColor(0, 0).alpha() == 0,
            "Empty HUD area remains transparent");
    require(paintHud3DTyped(decodedMain.document, decodedMain.frame,
                            QSize(640, 360), {})
                    .size() == QSize(640, 360),
            "HUD scales to output viewport");
    if (argc == 4) {
      std::ifstream input(argv[1]);
      Json original;
      input >> original;
      std::vector<AssetManifestEntry> manifest;
      std::vector<schema::NativeGameAsset> typedManifest;
      for (const auto &[id, binding] : original.at("assets").items()) {
        if (binding.at("mediaKind") != "font") {
          continue;
        }
        const auto path = binding.at("assetId").get<std::string>() + ".ttf";
        const auto file = std::filesystem::path(argv[2]) / path;
        const auto fileSize = std::filesystem::file_size(file);
        const auto digest = binding.at("digest").get<std::string>();
        const auto entry = Json{{"id", id},
                                {"kind", "font"},
                                {"path", path},
                                {"size", fileSize},
                                {"digest", digest}};
        manifest.push_back(AssetManifestEntry{.id = id,
                                              .kind = "font",
                                              .path = path,
                                              .digest = digest,
                                              .size = fileSize});
        typedManifest.push_back(schema::fromJson_NativeGameAsset(entry));
      }
      PreparedAssets assets(argv[2], manifest);
      const auto fonts = prepareHudFonts3DTyped(assets, typedManifest);
      require(fonts->families.size() == 2,
              "BLACKSITE fonts load from verified bytes");
      const auto output = std::filesystem::path(argv[3]);
      std::filesystem::create_directories(output);
      const auto decodedOriginal = decodeHudJson(original, Json::object());
      require(paintHud3DTyped(decodedOriginal.document, decodedOriginal.frame,
                              QSize(1280, 720), fonts)
                  .save(QString::fromStdString(
                      (output / "hud-native.png").string())),
              "HUD screenshot written");
      std::ofstream layout(output / "hud-native-layout.json");
      layout << boundary::hudLayoutToJson(
                    layoutHud3DTyped(decodedOriginal.document,
                                     decodedOriginal.frame, fonts))
                    .dump(2)
             << '\n';
      auto combat = original.at("ui");
      for (auto &node : combat.at("nodes")) {
        const auto id = node.at("id").get<std::string>();
        if (id == "ammo-value") {
          node["text"] = "07";
        } else if (id == "ammo-bar") {
          node["value"] = 7;
        } else if (id == "hp-value") {
          node["text"] = "70";
        } else if (id == "hp-bar") {
          node["value"] = 70;
        } else if (id == "damage" || id == "hitmarker") {
          node["visible"] = true;
        } else if (id == "warning") {
          node["visible"] = true;
          node["text"] = "INCOMING FIRE";
        } else if (id == "objective-count") {
          node["text"] = "2 / 5";
        } else if (id == "weapon") {
          node["text"] = "RELOADING";
        }
      }
      const auto decodedCombat = decodeHudJson(original, {{"ui", combat}});
      const auto combatImage = paintHud3DTyped(
          decodedCombat.document, decodedCombat.frame, QSize(1280, 720), fonts);
      require(combatImage.pixelColor(600, 200).alpha() > 0,
              "Damage overlay uses committed UI visibility");
      require(combatImage.save(QString::fromStdString(
                  (output / "hud-combat-native.png").string())),
              "Combat HUD screenshot written");
      std::ofstream combatState(output / "hud-combat-frame.json");
      combatState << Json{{"ui", combat}}.dump(2) << '\n';
      auto extraction = original.at("ui");
      for (auto &node : extraction.at("nodes")) {
        const auto id = node.at("id").get<std::string>();
        if (id == "banner") {
          node["visible"] = true;
        } else if (id == "banner-title") {
          node["text"] = "SECTOR CLEAR";
        } else if (id == "banner-sub") {
          node["text"] = "EXTRACTION COMPLETE";
        } else if (id == "objective") {
          node["text"] = "OPERATION COMPLETE";
        } else if (id == "objective-count") {
          node["text"] = "";
        } else if (id == "help") {
          node["visible"] = false;
        }
      }
      const auto decodedExtraction =
          decodeHudJson(original, {{"ui", extraction}});
      const auto extractionImage = paintHud3DTyped(
          decodedExtraction.document, decodedExtraction.frame, QSize(1280, 720),
          fonts);
      require(extractionImage.pixelColor(600, 250).alpha() > 0,
              "Extraction banner uses committed UI visibility");
      require(extractionImage.save(QString::fromStdString(
                  (output / "hud-extraction-native.png").string())),
              "Extraction HUD screenshot written");
      std::ofstream extractionState(output / "hud-extraction-frame.json");
      extractionState << Json{{"ui", extraction}}.dump(2) << '\n';
    }
    std::cout << "3D HUD hierarchy, inherited visibility/opacity, bars and "
                 "raster passed\n";
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
