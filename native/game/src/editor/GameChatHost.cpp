#include "GameChatHost.h"

#include "AddableComponentModel.h"
#include "AnimationGraphModel.h"
#include "AssetBrowserModel.h"
#include "ConsoleTarget.h"
#include "EditorController.h"
#include "EntityTreeModel.h"
#include "GameCommands.h"
#include "InspectorModel.h"
#include "ParticleEmitterModel.h"
#include "ProfilerSampleModel.h"
#include "SceneListModel.h"
#include "ScriptListModel.h"
#include "render/EditorOverlayState.h"
#include "render/GameViewport.h"

#include <QBuffer>
#include <QImage>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QMetaObject>
#include <QPointer>
#include <QQuickItem>
#include <QQuickWindow>
#include <QRegularExpression>
#include <QTimer>
#include <QVector3D>
#include <algorithm>
#include <cmath>
#include <unordered_set>

namespace nodetool::game {
namespace {

constexpr int kMinCaptureWidth = 160;
constexpr int kMaxCaptureWidth = 1920;
constexpr int kDefaultCaptureWidth = 960;
constexpr int kMaxCaptureHeight = 1440;
constexpr int kCaptureJpegQuality = 88;
constexpr int kMaxStepTicks = 600;
constexpr int kMaxHistorySteps = 50;
constexpr int kMaxConsoleRead = 500;
constexpr int kMaxProfilerRead = 600;

QVariantMap failure(const QString &error) {
  return {{QStringLiteral("ok"), false}, {QStringLiteral("error"), error}};
}

bool isString(const QVariant &v) { return v.metaType().id() == QMetaType::QString; }

bool isBool(const QVariant &v) { return v.metaType().id() == QMetaType::Bool; }

bool isNumber(const QVariant &v) {
  const int id = v.metaType().id();
  return id == QMetaType::Double || id == QMetaType::Int || id == QMetaType::LongLong ||
         id == QMetaType::UInt || id == QMetaType::ULongLong || id == QMetaType::Float;
}

bool isFiniteNumber(const QVariant &v, double &out) {
  if (!isNumber(v)) {
    return false;
  }
  const double d = v.toDouble();
  if (!std::isfinite(d)) {
    return false;
  }
  out = d;
  return true;
}

bool isIntInRange(const QVariant &v, int minVal, int maxVal, int &out) {
  double d = 0.0;
  if (!isFiniteNumber(v, d)) {
    return false;
  }
  const double rounded = std::trunc(d);
  if (rounded != d || rounded < static_cast<double>(minVal) ||
      rounded > static_cast<double>(maxVal)) {
    return false;
  }
  out = static_cast<int>(rounded);
  return true;
}

QVariantMap prop(const QString &type, const QString &description = {}) {
  QVariantMap out{{QStringLiteral("type"), type}};
  if (!description.isEmpty()) {
    out.insert(QStringLiteral("description"), description);
  }
  return out;
}

QVariantMap enumProp(const QStringList &values, const QString &description = {}) {
  QVariantMap out{{QStringLiteral("type"), QStringLiteral("string")},
                  {QStringLiteral("enum"), QVariant(values)}};
  if (!description.isEmpty()) {
    out.insert(QStringLiteral("description"), description);
  }
  return out;
}

QVariantMap stringArrayProp(const QString &description = {}) {
  QVariantMap out{{QStringLiteral("type"), QStringLiteral("array")},
                  {QStringLiteral("items"), prop(QStringLiteral("string"))}};
  if (!description.isEmpty()) {
    out.insert(QStringLiteral("description"), description);
  }
  return out;
}

QVariantMap objectArrayProp(const QString &description = {}) {
  QVariantMap out{{QStringLiteral("type"), QStringLiteral("array")},
                  {QStringLiteral("items"), prop(QStringLiteral("object"))}};
  if (!description.isEmpty()) {
    out.insert(QStringLiteral("description"), description);
  }
  return out;
}

QVariantMap anyProp(const QString &description = {}) {
  QVariantMap out;
  if (!description.isEmpty()) {
    out.insert(QStringLiteral("description"), description);
  }
  return out;
}

QVariantMap makeTool(const QString &name, const QString &description, QVariantMap properties,
                     QStringList required = {}) {
  properties.insert(
      QStringLiteral("game_id"),
      prop(QStringLiteral("string"),
           QStringLiteral("Open game id (full id, 12-char hex prefix, or native-local id).")));
  required.prepend(QStringLiteral("game_id"));
  return {{QStringLiteral("name"), name},
          {QStringLiteral("description"), description},
          {QStringLiteral("parameters"),
           QVariantMap{{QStringLiteral("type"), QStringLiteral("object")},
                       {QStringLiteral("properties"), properties},
                       {QStringLiteral("required"), required},
                       {QStringLiteral("additionalProperties"), false}}}};
}

QString compactJsonString(const QVariant &value) {
  if (value.metaType().id() == QMetaType::QVariantMap) {
    return QString::fromUtf8(
        QJsonDocument(QJsonObject::fromVariantMap(value.toMap())).toJson(QJsonDocument::Compact));
  }
  if (value.metaType().id() == QMetaType::QVariantList) {
    return QString::fromUtf8(
        QJsonDocument(QJsonArray::fromVariantList(value.toList())).toJson(QJsonDocument::Compact));
  }
  return {};
}

QVariant parseJsonVariant(const QString &jsonText, QString *errorOut = nullptr) {
  if (jsonText.isEmpty()) {
    return {};
  }
  QJsonParseError err;
  const QJsonDocument doc = QJsonDocument::fromJson(jsonText.toUtf8(), &err);
  if (err.error != QJsonParseError::NoError) {
    if (errorOut) {
      *errorOut = err.errorString();
    }
    return {};
  }
  if (doc.isObject()) {
    return doc.object().toVariantMap();
  }
  if (doc.isArray()) {
    return doc.array().toVariantList();
  }
  return {};
}

const std::unordered_set<QString> &knownToolNames() {
  static const std::unordered_set<QString> kNames = {
      QStringLiteral("ui_game_get_state"),
      QStringLiteral("ui_game_get_document"),
      QStringLiteral("ui_game_document_io"),
      QStringLiteral("ui_game_history"),
      QStringLiteral("ui_game_transact"),
      QStringLiteral("ui_game_settings"),
      QStringLiteral("ui_game_scene"),
      QStringLiteral("ui_game_hierarchy"),
      QStringLiteral("ui_game_select"),
      QStringLiteral("ui_game_inspect_entity"),
      QStringLiteral("ui_game_edit_entity"),
      QStringLiteral("ui_game_edit_component"),
      QStringLiteral("ui_game_particles"),
      QStringLiteral("ui_game_animation_graph"),
      QStringLiteral("ui_game_script"),
      QStringLiteral("ui_game_script_diagnostic"),
      QStringLiteral("ui_game_assets"),
      QStringLiteral("ui_game_play"),
      QStringLiteral("ui_game_viewport"),
      QStringLiteral("ui_game_capture_viewport"),
      QStringLiteral("ui_game_console"),
      QStringLiteral("ui_game_profiler"),
      QStringLiteral("ui_game_layout"),
      QStringLiteral("ui_game_list_commands"),
      QStringLiteral("ui_game_run_command"),
      QStringLiteral("ui_game_shortcuts"),
  };
  return kNames;
}

} // namespace

GameChatHost::GameChatHost(EditorController &controller, QObject *parent)
    : QObject(parent), controller_(controller) {
  connect(&controller_, &EditorController::documentChanged, this, &GameChatHost::contextChanged);
  connect(&controller_, &EditorController::activeSceneChanged, this, &GameChatHost::contextChanged);
  connect(&controller_, &EditorController::selectionChanged, this, &GameChatHost::contextChanged);
  connect(&controller_, &EditorController::playbackChanged, this, &GameChatHost::contextChanged);
  connect(&controller_, &EditorController::saveStateChanged, this, &GameChatHost::contextChanged);
  connect(&controller_, &EditorController::serverConfigChanged, this,
          &GameChatHost::contextChanged);
  connect(&controller_, &EditorController::pickCompleted, this, &GameChatHost::handlePickCompleted);
  connect(&controller_, &EditorController::scriptDiagnosticChanged, this,
          &GameChatHost::handleScriptDiagnosticChanged);
}

GameChatHost::~GameChatHost() {
  failPendingAsyncCalls(QStringLiteral("Game editor closed before request completed."));
}

QString GameChatHost::gameId() const {
  if (!controller_.cloudGameId().isEmpty()) {
    return controller_.cloudGameId();
  }
  if (!controller_.documentId().isEmpty()) {
    return controller_.documentId();
  }
  return QStringLiteral("native-local:%1").arg(controller_.documentGeneration());
}

bool GameChatHost::resourceIdMatches(const QString &full, const QString &input) {
  if (full.isEmpty() || input.isEmpty()) {
    return false;
  }
  if (full == input) {
    return true;
  }
  static const QRegularExpression fullHex(QStringLiteral("^[a-f0-9]{32}$"));
  static const QRegularExpression shortHex(QStringLiteral("^[a-f0-9]{12}$"));
  return fullHex.match(full).hasMatch() && shortHex.match(input).hasMatch() &&
         full.startsWith(input);
}

bool GameChatHost::handles(const QString &name) { return knownToolNames().contains(name); }

QVariantList GameChatHost::tools() {
  return {
      makeTool(
          QStringLiteral("ui_game_get_state"),
          QStringLiteral(
              "Read the live native game editor state: metadata, active scene, selection, "
              "playback, undo/redo, scenes, entities, scripts, viewport settings, console "
              "counts, profiler stats, and optional assets/layout."),
          {{QStringLiteral("include"),
            stringArrayProp(
                QStringLiteral("Optional sections: scenes, entities, scripts, assets, viewport, "
                               "console_summary, profiler_summary, layout."))}},
          {}),

      makeTool(
          QStringLiteral("ui_game_get_document"),
          QStringLiteral("Read the authored game document as an outline, one scene, or full JSON."),
          {{QStringLiteral("view"),
            enumProp({QStringLiteral("outline"), QStringLiteral("scene"), QStringLiteral("full")},
                     QStringLiteral("Defaults to outline."))},
           {QStringLiteral("scene_id"),
            prop(QStringLiteral("string"), QStringLiteral("Scene id for view='scene'."))}},
          {}),

      makeTool(
          QStringLiteral("ui_game_document_io"),
          QStringLiteral("Save the open game, save to a new path, discard the recovery draft, "
                         "or open another local game document."),
          {{QStringLiteral("action"),
            enumProp({QStringLiteral("save"), QStringLiteral("discard_draft"),
                      QStringLiteral("open")})},
           {QStringLiteral("path"),
            prop(QStringLiteral("string"), QStringLiteral("Optional file path for save or open."))},
           {QStringLiteral("recover"),
            prop(QStringLiteral("boolean"),
                 QStringLiteral("Whether open recovers an unsaved draft (default true)."))}},
          {QStringLiteral("action")}),

      makeTool(QStringLiteral("ui_game_history"),
               QStringLiteral("Undo or redo one or more committed editor edits."),
               {{QStringLiteral("action"), enumProp({QStringLiteral("undo"), QStringLiteral("redo")})},
                {QStringLiteral("steps"),
                 prop(QStringLiteral("integer"), QStringLiteral("Number of steps (1-50, default 1)."))}},
               {QStringLiteral("action")}),

      makeTool(
          QStringLiteral("ui_game_transact"),
          QStringLiteral(
              "Apply or classify an atomic list of native game document operations (addScene, "
              "removeScene, addEntity, updateEntity, removeEntity, cloneEntity, addPrefab, "
              "removePrefab, setScript, removeScript, setAsset, removeAsset, setInputActions, "
              "setTitle, replaceDocument)."),
          {{QStringLiteral("operations"),
            objectArrayProp(QStringLiteral("Array of typed NativeGameOperation objects."))},
           {QStringLiteral("expected_revision"),
            prop(QStringLiteral("integer"),
                 QStringLiteral("Expected document revision (defaults to current revision)."))},
           {QStringLiteral("dry_run"),
            prop(QStringLiteral("boolean"),
                 QStringLiteral("When true, classifies edit impact (live/restart/none) without mutating."))}},
          {QStringLiteral("operations")}),

      makeTool(
          QStringLiteral("ui_game_settings"),
          QStringLiteral(
              "Read or edit game-wide settings (title, seed, tickRate, width, height), "
              "collision layer matrix bits, or authored inputActions."),
          {{QStringLiteral("action"),
            enumProp({QStringLiteral("get"), QStringLiteral("set_document"),
                      QStringLiteral("set_collision_bit"), QStringLiteral("set_input_actions")})},
           {QStringLiteral("title"), prop(QStringLiteral("string"))},
           {QStringLiteral("seed"), prop(QStringLiteral("integer"))},
           {QStringLiteral("tick_rate"), prop(QStringLiteral("number"))},
           {QStringLiteral("width"), prop(QStringLiteral("integer"))},
           {QStringLiteral("height"), prop(QStringLiteral("integer"))},
           {QStringLiteral("layer_a"), prop(QStringLiteral("integer"))},
           {QStringLiteral("layer_b"), prop(QStringLiteral("integer"))},
           {QStringLiteral("enabled"), prop(QStringLiteral("boolean"))},
           {QStringLiteral("input_actions"),
            objectArrayProp(QStringLiteral("Full replacement array of authored input action specs."))}},
          {QStringLiteral("action")}),

      makeTool(
          QStringLiteral("ui_game_scene"),
          QStringLiteral(
              "List, select, add, or remove scenes, edit active scene settings (name, "
              "backgroundColor, gravity, ambient lighting, 3D fog), or apply an environment preset."),
          {{QStringLiteral("action"),
            enumProp({QStringLiteral("list"), QStringLiteral("select"), QStringLiteral("add"),
                      QStringLiteral("remove"), QStringLiteral("update_settings"),
                      QStringLiteral("apply_environment_preset")})},
           {QStringLiteral("scene_id"), prop(QStringLiteral("string"))},
           {QStringLiteral("scene"), prop(QStringLiteral("object"),
                                          QStringLiteral("Full scene object for action='add'."))},
           {QStringLiteral("settings"),
            prop(QStringLiteral("object"),
                 QStringLiteral("Key/value map: name, backgroundColor, gravityX, gravityY, "
                                "gravityZ, ambientColor, ambientIntensity, fogEnabled, fogColor, "
                                "fogNear, fogFar."))},
           {QStringLiteral("preset"),
            enumProp({QStringLiteral("day"), QStringLiteral("sunset"), QStringLiteral("night"),
                      QStringLiteral("studio"), QStringLiteral("overcast")})}},
          {QStringLiteral("action")}),

      makeTool(
          QStringLiteral("ui_game_hierarchy"),
          QStringLiteral(
              "List the scene entity hierarchy tree, spawn presets, add/clone/reparent entities, "
              "run clipboard copy/paste/duplicate/delete, or control hierarchy filter and expand state."),
          {{QStringLiteral("action"),
            enumProp({QStringLiteral("list"), QStringLiteral("add_preset"),
                      QStringLiteral("add_entity"), QStringLiteral("clone_entity"),
                      QStringLiteral("reparent"), QStringLiteral("copy"), QStringLiteral("paste"),
                      QStringLiteral("duplicate"), QStringLiteral("delete"),
                      QStringLiteral("set_view")})},
           {QStringLiteral("preset"),
            prop(QStringLiteral("string"),
                 QStringLiteral("3D: box, sphere, light, camera, character, empty. "
                                "2D: sprite, wall, collectible, trigger, camera, empty."))},
           {QStringLiteral("entity"), prop(QStringLiteral("object"))},
           {QStringLiteral("entity_id"), prop(QStringLiteral("string"))},
           {QStringLiteral("new_id"), prop(QStringLiteral("string"))},
           {QStringLiteral("new_parent_id"),
            prop(QStringLiteral("string"), QStringLiteral("Empty string moves entity to scene root."))},
           {QStringLiteral("scene_id"), prop(QStringLiteral("string"))},
           {QStringLiteral("filter_text"), prop(QStringLiteral("string"))},
           {QStringLiteral("toggle_expanded_id"), prop(QStringLiteral("string"))},
           {QStringLiteral("expand_all"), prop(QStringLiteral("boolean"))},
           {QStringLiteral("collapse_all"), prop(QStringLiteral("boolean"))}},
          {QStringLiteral("action")}),

      makeTool(
          QStringLiteral("ui_game_select"),
          QStringLiteral("Replace selection, add to selection, select all, clear selection, or jump "
                         "to an entity across scenes."),
          {{QStringLiteral("mode"),
            enumProp({QStringLiteral("replace"), QStringLiteral("add"), QStringLiteral("all"),
                      QStringLiteral("clear"), QStringLiteral("jump")})},
           {QStringLiteral("entity_id"), prop(QStringLiteral("string"))},
           {QStringLiteral("entity_ids"), stringArrayProp()},
           {QStringLiteral("scene_id"), prop(QStringLiteral("string"))}},
          {QStringLiteral("mode")}),

      makeTool(
          QStringLiteral("ui_game_inspect_entity"),
          QStringLiteral(
              "Inspect an entity's full JSON, flat inspector rows, attached components, attached "
              "behavior scripts, and addable component catalog with variants."),
          {{QStringLiteral("entity_id"),
            prop(QStringLiteral("string"), QStringLiteral("Defaults to primary selection."))},
           {QStringLiteral("toggle_section"),
            prop(QStringLiteral("string"),
                 QStringLiteral("Optional component key whose inspector section to expand/collapse."))}},
          {}),

      makeTool(
          QStringLiteral("ui_game_edit_entity"),
          QStringLiteral(
              "Edit an entity field by path, replace full entity JSON, set 3D Euler rotation "
              "(degrees), or align selected entities to ground."),
          {{QStringLiteral("action"),
            enumProp({QStringLiteral("set_field"), QStringLiteral("replace"),
                      QStringLiteral("set_rotation_euler"), QStringLiteral("align_ground")})},
           {QStringLiteral("entity_id"), prop(QStringLiteral("string"))},
           {QStringLiteral("path"), prop(QStringLiteral("string"))},
           {QStringLiteral("value"), anyProp(QStringLiteral("Field value for set_field."))},
           {QStringLiteral("entity"), prop(QStringLiteral("object"))},
           {QStringLiteral("pitch"), prop(QStringLiteral("number"))},
           {QStringLiteral("yaw"), prop(QStringLiteral("number"))},
           {QStringLiteral("roll"), prop(QStringLiteral("number"))}},
          {QStringLiteral("action")}),

      makeTool(
          QStringLiteral("ui_game_edit_component"),
          QStringLiteral("Add, remove, or edit a field on any component of an entity."),
          {{QStringLiteral("action"),
            enumProp({QStringLiteral("add"), QStringLiteral("remove"),
                      QStringLiteral("set_field")})},
           {QStringLiteral("entity_id"), prop(QStringLiteral("string"))},
           {QStringLiteral("component_key"), prop(QStringLiteral("string"))},
           {QStringLiteral("variant_option"), prop(QStringLiteral("string"))},
           {QStringLiteral("init_params"), prop(QStringLiteral("object"))},
           {QStringLiteral("field_path"), prop(QStringLiteral("string"))},
           {QStringLiteral("value"), anyProp(QStringLiteral("New component field value."))}},
          {QStringLiteral("action"), QStringLiteral("component_key")}),

      makeTool(
          QStringLiteral("ui_game_particles"),
          QStringLiteral(
              "Inspect, add, remove, preset, or edit particle emitters on an entity."),
          {{QStringLiteral("action"),
            enumProp({QStringLiteral("get"), QStringLiteral("add_emitter"),
                      QStringLiteral("remove_emitter"), QStringLiteral("apply_preset"),
                      QStringLiteral("set_field")})},
           {QStringLiteral("entity_id"), prop(QStringLiteral("string"))},
           {QStringLiteral("emitter_id"), prop(QStringLiteral("string"))},
           {QStringLiteral("preset"),
            enumProp({QStringLiteral("sparks"), QStringLiteral("smoke"), QStringLiteral("fire"),
                      QStringLiteral("rain"), QStringLiteral("magic")})},
           {QStringLiteral("field"), prop(QStringLiteral("string"))},
           {QStringLiteral("value"), anyProp(QStringLiteral("Emitter field value."))}},
          {QStringLiteral("action")}),

      makeTool(
          QStringLiteral("ui_game_animation_graph"),
          QStringLiteral(
              "Inspect or edit a 3D entity's animator3d component, state-to-clip mappings, initial "
              "clip, playback rate, and loop flag."),
          {{QStringLiteral("action"),
            enumProp({QStringLiteral("get"), QStringLiteral("ensure"),
                      QStringLiteral("add_state"), QStringLiteral("update_state"),
                      QStringLiteral("remove_state"), QStringLiteral("set_settings")})},
           {QStringLiteral("entity_id"), prop(QStringLiteral("string"))},
           {QStringLiteral("state_name"), prop(QStringLiteral("string"))},
           {QStringLiteral("new_state_name"), prop(QStringLiteral("string"))},
           {QStringLiteral("gltf_clip_name"), prop(QStringLiteral("string"))},
           {QStringLiteral("initial_clip"), prop(QStringLiteral("string"))},
           {QStringLiteral("playback_rate"), prop(QStringLiteral("number"))},
           {QStringLiteral("loop"), prop(QStringLiteral("boolean"))}},
          {QStringLiteral("action")}),

      makeTool(
          QStringLiteral("ui_game_script"),
          QStringLiteral(
              "List, read, create, edit, or delete Luau scripts, attach/detach/reorder entity "
              "behavior scripts, or open a script in the Scripts panel."),
          {{QStringLiteral("action"),
            enumProp({QStringLiteral("list"), QStringLiteral("get"), QStringLiteral("create"),
                      QStringLiteral("edit"), QStringLiteral("delete"), QStringLiteral("attach"),
                      QStringLiteral("detach"), QStringLiteral("reorder"),
                      QStringLiteral("open_in_panel")})},
           {QStringLiteral("script_id"), prop(QStringLiteral("string"))},
           {QStringLiteral("source"), prop(QStringLiteral("string"))},
           {QStringLiteral("language"),
            enumProp({QStringLiteral("luau")}, QStringLiteral("Always 'luau' for native scripts."))},
           {QStringLiteral("entity_id"), prop(QStringLiteral("string"))},
           {QStringLiteral("from_index"), prop(QStringLiteral("integer"))},
           {QStringLiteral("to_index"), prop(QStringLiteral("integer"))},
           {QStringLiteral("include_source"), prop(QStringLiteral("boolean"))}},
          {QStringLiteral("action")}),

      makeTool(
          QStringLiteral("ui_game_script_diagnostic"),
          QStringLiteral(
              "Run, check status of, or cancel the isolated Luau script diagnostic soak runner "
              "(up to 30 seconds of simulated ticks without disturbing the live viewport)."),
          {{QStringLiteral("action"),
            enumProp({QStringLiteral("run"), QStringLiteral("status"), QStringLiteral("cancel")})},
           {QStringLiteral("seconds"),
            prop(QStringLiteral("integer"), QStringLiteral("Duration in seconds (1-30, default 10)."))},
           {QStringLiteral("wait"),
            prop(QStringLiteral("boolean"),
                 QStringLiteral("When true, waits asynchronously for completion before returning."))}},
          {QStringLiteral("action")}),

      makeTool(
          QStringLiteral("ui_game_assets"),
          QStringLiteral(
              "List assets, prefabs, and scenes with resolved paths and entity usages, update "
              "Assets panel filters, or upsert/remove document asset manifest entries."),
          {{QStringLiteral("action"),
            enumProp({QStringLiteral("list"), QStringLiteral("set_filter"),
                      QStringLiteral("upsert"), QStringLiteral("remove")})},
           {QStringLiteral("tab"),
            enumProp({QStringLiteral("assets"), QStringLiteral("prefabs"),
                      QStringLiteral("scenes")})},
           {QStringLiteral("kind_filter"), prop(QStringLiteral("string"))},
           {QStringLiteral("search_text"), prop(QStringLiteral("string"))},
           {QStringLiteral("asset_id"), prop(QStringLiteral("string"))},
           {QStringLiteral("asset"), prop(QStringLiteral("object"))}},
          {QStringLiteral("action")}),

      makeTool(
          QStringLiteral("ui_game_play"),
          QStringLiteral(
              "Control playback (start, stop, pause, resume, toggle, restart, deterministic "
              "multi-tick step), inject live input actions, save/load play state snapshots, "
              "apply live simulation back to the authored document, or launch external player."),
          {{QStringLiteral("action"),
            enumProp({QStringLiteral("status"), QStringLiteral("start"), QStringLiteral("stop"),
                      QStringLiteral("pause"), QStringLiteral("resume"), QStringLiteral("toggle"),
                      QStringLiteral("restart"), QStringLiteral("step"),
                      QStringLiteral("set_action"), QStringLiteral("clear_inputs"),
                      QStringLiteral("save_state"), QStringLiteral("load_state"),
                      QStringLiteral("apply_simulation"),
                      QStringLiteral("launch_external_player")})},
           {QStringLiteral("ticks"),
            prop(QStringLiteral("integer"), QStringLiteral("Number of ticks for step (1-600, default 1)."))},
           {QStringLiteral("input_action"), prop(QStringLiteral("string"))},
           {QStringLiteral("active"), prop(QStringLiteral("boolean"))},
           {QStringLiteral("held_actions"),
            stringArrayProp(QStringLiteral("Input actions to hold during step, then release."))}},
          {QStringLiteral("action")}),

      makeTool(
          QStringLiteral("ui_game_viewport"),
          QStringLiteral(
              "Inspect or configure viewport transform tool, coordinate space, snapping, "
              "orthographic/fly camera, GPU overlays, camera presets, pan/zoom/navigate, "
              "coordinate picking, gizmo hit-test, or cancel an active drag."),
          {{QStringLiteral("action"),
            enumProp({QStringLiteral("get"), QStringLiteral("set_settings"),
                      QStringLiteral("set_overlays"), QStringLiteral("frame_selection"),
                      QStringLiteral("camera_preset"), QStringLiteral("navigate"),
                      QStringLiteral("pan"), QStringLiteral("zoom"), QStringLiteral("pick"),
                      QStringLiteral("hit_test_gizmo"), QStringLiteral("cancel_drag")})},
           {QStringLiteral("transform_tool"),
            enumProp({QStringLiteral("translate"), QStringLiteral("rotate"),
                      QStringLiteral("scale")})},
           {QStringLiteral("coordinate_space"),
            enumProp({QStringLiteral("world"), QStringLiteral("local")})},
           {QStringLiteral("snap_enabled"), prop(QStringLiteral("boolean"))},
           {QStringLiteral("snap_move"), prop(QStringLiteral("number"))},
           {QStringLiteral("snap_rotate"), prop(QStringLiteral("number"))},
           {QStringLiteral("snap_scale"), prop(QStringLiteral("number"))},
           {QStringLiteral("pivot_mode"), prop(QStringLiteral("string"))},
           {QStringLiteral("fly_camera"), prop(QStringLiteral("boolean"))},
           {QStringLiteral("orthographic"), prop(QStringLiteral("boolean"))},
           {QStringLiteral("mask"), prop(QStringLiteral("integer"))},
           {QStringLiteral("grid"), prop(QStringLiteral("boolean"))},
           {QStringLiteral("colliders"), prop(QStringLiteral("boolean"))},
           {QStringLiteral("lights"), prop(QStringLiteral("boolean"))},
           {QStringLiteral("cameras"), prop(QStringLiteral("boolean"))},
           {QStringLiteral("selection"), prop(QStringLiteral("boolean"))},
           {QStringLiteral("gizmo"), prop(QStringLiteral("boolean"))},
           {QStringLiteral("preset"),
            enumProp({QStringLiteral("front"), QStringLiteral("back"), QStringLiteral("right"),
                      QStringLiteral("left"), QStringLiteral("top"), QStringLiteral("bottom")})},
           {QStringLiteral("x"), prop(QStringLiteral("number"))},
           {QStringLiteral("y"), prop(QStringLiteral("number"))},
           {QStringLiteral("z"), prop(QStringLiteral("number"))},
           {QStringLiteral("dx"), prop(QStringLiteral("number"))},
           {QStringLiteral("dy"), prop(QStringLiteral("number"))},
           {QStringLiteral("zoom_delta"), prop(QStringLiteral("number"))},
           {QStringLiteral("additive"), prop(QStringLiteral("boolean"))}},
          {QStringLiteral("action")}),

      makeTool(
          QStringLiteral("ui_game_capture_viewport"),
          QStringLiteral(
              "Capture the live 2D/3D GPU viewport (or full editor window) as an image asset "
              "so you can visually verify edits with view_image."),
          {{QStringLiteral("target"),
            enumProp({QStringLiteral("viewport"), QStringLiteral("window")},
                     QStringLiteral("Defaults to 'viewport'."))},
           {QStringLiteral("width"),
            prop(QStringLiteral("integer"),
                 QStringLiteral("Max image width in pixels (160-1920, default 960)."))},
           {QStringLiteral("hide_overlays"),
            prop(QStringLiteral("boolean"),
                 QStringLiteral("Temporarily hides grid/gizmo overlays during capture."))},
           {QStringLiteral("camera_preset"),
            enumProp({QStringLiteral("front"), QStringLiteral("back"), QStringLiteral("right"),
                      QStringLiteral("left"), QStringLiteral("top"), QStringLiteral("bottom")})},
           {QStringLiteral("step_ticks"),
            prop(QStringLiteral("integer"),
                 QStringLiteral("Optional play-mode ticks to step before capturing (1-600)."))}},
          {}),

      makeTool(
          QStringLiteral("ui_game_console"),
          QStringLiteral(
              "Read runtime logs and validation diagnostics, update Console panel filters, "
              "append a diagnostic entry, or clear logs."),
          {{QStringLiteral("action"),
            enumProp({QStringLiteral("read"), QStringLiteral("set_filter"),
                      QStringLiteral("append"), QStringLiteral("clear")})},
           {QStringLiteral("limit"), prop(QStringLiteral("integer"))},
           {QStringLiteral("include_validation"), prop(QStringLiteral("boolean"))},
           {QStringLiteral("search_text"), prop(QStringLiteral("string"))},
           {QStringLiteral("show_errors"), prop(QStringLiteral("boolean"))},
           {QStringLiteral("show_warnings"), prop(QStringLiteral("boolean"))},
           {QStringLiteral("show_logs"), prop(QStringLiteral("boolean"))},
           {QStringLiteral("level"),
            enumProp({QStringLiteral("error"), QStringLiteral("warning"), QStringLiteral("log")})},
           {QStringLiteral("source"), prop(QStringLiteral("string"))},
           {QStringLiteral("message"), prop(QStringLiteral("string"))},
           {QStringLiteral("scene_id"), prop(QStringLiteral("string"))},
           {QStringLiteral("entity_id"), prop(QStringLiteral("string"))},
           {QStringLiteral("entity_name"), prop(QStringLiteral("string"))},
           {QStringLiteral("tick"), prop(QStringLiteral("integer"))},
           {QStringLiteral("clear_validation"), prop(QStringLiteral("boolean"))}},
          {QStringLiteral("action")}),

      makeTool(
          QStringLiteral("ui_game_profiler"),
          QStringLiteral(
              "Read live or captured frame/sim/script/physics/render/GPU timings and draw call "
              "counts, start/stop capture recording, clear samples, or export profiler JSON."),
          {{QStringLiteral("action"),
            enumProp({QStringLiteral("read"), QStringLiteral("start_recording"),
                      QStringLiteral("stop_recording"), QStringLiteral("show_live"),
                      QStringLiteral("clear"), QStringLiteral("export_json")})},
           {QStringLiteral("max_samples"), prop(QStringLiteral("integer"))}},
          {QStringLiteral("action")}),

      makeTool(
          QStringLiteral("ui_game_layout"),
          QStringLiteral(
              "Inspect or modify the editor dock layout (reveal, activate, hide, toggle, move, "
              "split, resize, workspace presets, maximize/restore) and switch Dark/Light/System theme."),
          {{QStringLiteral("action"),
            enumProp({QStringLiteral("get"), QStringLiteral("reveal_panel"),
                      QStringLiteral("activate_panel"), QStringLiteral("hide_panel"),
                      QStringLiteral("toggle_panel"), QStringLiteral("move_panel"),
                      QStringLiteral("move_panel_tab"), QStringLiteral("split_panel"),
                      QStringLiteral("resize_region"), QStringLiteral("resize_group_pair"),
                      QStringLiteral("switch_workspace"), QStringLiteral("reset_workspace"),
                      QStringLiteral("toggle_maximize"), QStringLiteral("set_theme")})},
           {QStringLiteral("panel_id"),
            prop(QStringLiteral("string"),
                 QStringLiteral("viewport, hierarchy, inspector, scripts, assets, console, "
                                "profiler, animation-graph, assistant"))},
           {QStringLiteral("region"), prop(QStringLiteral("string"))},
           {QStringLiteral("group_id"), prop(QStringLiteral("string"))},
           {QStringLiteral("index"), prop(QStringLiteral("integer"))},
           {QStringLiteral("zone"), prop(QStringLiteral("string"))},
           {QStringLiteral("size"), prop(QStringLiteral("number"))},
           {QStringLiteral("first_id"), prop(QStringLiteral("string"))},
           {QStringLiteral("first_weight"), prop(QStringLiteral("number"))},
           {QStringLiteral("second_id"), prop(QStringLiteral("string"))},
           {QStringLiteral("second_weight"), prop(QStringLiteral("number"))},
           {QStringLiteral("workspace"),
            prop(QStringLiteral("string"), QStringLiteral("Workspace preset name or numeric index."))},
           {QStringLiteral("theme"),
            enumProp({QStringLiteral("dark"), QStringLiteral("light"), QStringLiteral("system")})}},
          {QStringLiteral("action")}),

      makeTool(
          QStringLiteral("ui_game_list_commands"),
          QStringLiteral("List registered game editor commands available to ui_game_run_command."),
          {{QStringLiteral("filter"), prop(QStringLiteral("string"))},
           {QStringLiteral("enabled_only"), prop(QStringLiteral("boolean"))}},
          {}),

      makeTool(
          QStringLiteral("ui_game_run_command"),
          QStringLiteral("Execute a registered editor command from ui_game_list_commands by command_id."),
          {{QStringLiteral("command_id"), prop(QStringLiteral("string"))}},
          {QStringLiteral("command_id")}),

      makeTool(
          QStringLiteral("ui_game_shortcuts"),
          QStringLiteral(
              "List, rebind, conflict-check, or reset keyboard shortcuts in the game command registry."),
          {{QStringLiteral("action"),
            enumProp({QStringLiteral("list"), QStringLiteral("set"), QStringLiteral("reset"),
                      QStringLiteral("reset_all"), QStringLiteral("find_conflict")})},
           {QStringLiteral("command_id"), prop(QStringLiteral("string"))},
           {QStringLiteral("sequence"), prop(QStringLiteral("string"))}},
          {QStringLiteral("action")}),
  };
}

QVariantMap GameChatHost::hostContext() const {
  const QString id = gameId();
  const QString dimension = controller_.is2D() ? QStringLiteral("2d") : QStringLiteral("3d");
  const QString title = controller_.documentTitle();

  const QVariantMap focused{
      {QStringLiteral("type"), QStringLiteral("game")},
      {QStringLiteral("id"), id},
      {QStringLiteral("title"), title},
  };
  QVariantMap selection;
  if (!controller_.selectedIds().isEmpty()) {
    selection.insert(QStringLiteral("entity_ids"), controller_.selectedIds());
  }
  QVariantMap uiContext{
      {QStringLiteral("source"), QStringLiteral("game_assistant")},
      {QStringLiteral("focused"), focused},
      {QStringLiteral("open"), QVariantList{focused}},
  };
  if (!selection.isEmpty()) {
    uiContext.insert(QStringLiteral("selection"), selection);
  }

  const QString systemPrompt =
      QStringLiteral(
          "You are running inside the native Qt Quick Game Editor with live `ui_game_*` host "
          "tools bound to game_id `%1` (dimension: %2, activeSceneId: `%3`, path: `%4`, "
          "scriptLanguage: `luau`). Pass `game_id: \"%1\"` to every `ui_game_*` tool. "
          "Use `ui_game_get_state` / `ui_game_get_document` / `ui_game_inspect_entity` to read, "
          "`ui_game_edit_entity` / `ui_game_edit_component` / `ui_game_hierarchy` / "
          "`ui_game_scene` / `ui_game_particles` / `ui_game_animation_graph` / `ui_game_script` / "
          "`ui_game_transact` to edit with full undo history, `ui_game_script_diagnostic` to soak "
          "test Luau scripts, `ui_game_play` + `ui_game_console` + `ui_game_profiler` to playtest "
          "and diagnose, and `ui_game_capture_viewport` + `view_image` to visually verify edits. "
          "Use `ui_game_layout` and `ui_game_list_commands` / `ui_game_run_command` for editor "
          "panels, theme, and shell commands. Do not call cloud `get_native_game` / "
          "`edit_native_game` tools for this local open editor document.")
          .arg(id, dimension, controller_.activeSceneId(), controller_.path());

  return {
      {QStringLiteral("workflow_id"), QString()},
      {QStringLiteral("ui_context"), uiContext},
      {QStringLiteral("system_prompt"), systemPrompt},
  };
}

QVariantMap GameChatHost::mutationMeta() const {
  return {
      {QStringLiteral("game_id"), gameId()},
      {QStringLiteral("revision"), controller_.revision()},
      {QStringLiteral("dirty"), controller_.dirty()},
      {QStringLiteral("canUndo"), controller_.canUndo()},
      {QStringLiteral("canRedo"), controller_.canRedo()},
      {QStringLiteral("editEffect"), controller_.editEffect()},
      {QStringLiteral("needsPlayRestart"), controller_.needsPlayRestart()},
      {QStringLiteral("activeSceneId"), controller_.activeSceneId()},
      {QStringLiteral("selectedIds"), controller_.selectedIds()},
  };
}

QVariantMap GameChatHost::guardWritable(bool allowWhilePlaying) const {
  if (!controller_.hasDocument()) {
    return failure(QStringLiteral("No game document is open in the editor."));
  }
  if (controller_.isDragging()) {
    return failure(
        QStringLiteral("A viewport transform drag is in progress. Finish or cancel the drag first."));
  }
  if (!allowWhilePlaying && controller_.playing() && !controller_.paused()) {
    return failure(QStringLiteral("Pause or stop playback before running this edit."));
  }
  return {};
}

QString GameChatHost::resolveTargetEntityId(const QVariantMap &args, QString &error,
                                            bool requireSelectionIfOmitted) const {
  if (args.contains(QStringLiteral("entity_id")) &&
      !args.value(QStringLiteral("entity_id")).isNull()) {
    if (!isString(args.value(QStringLiteral("entity_id")))) {
      error = QStringLiteral("entity_id must be a string.");
      return {};
    }
    const QString id = args.value(QStringLiteral("entity_id")).toString().trimmed();
    if (!id.isEmpty()) {
      return id;
    }
  }
  if (!controller_.selectedId().isEmpty()) {
    return controller_.selectedId();
  }
  if (requireSelectionIfOmitted) {
    error = QStringLiteral("Specify entity_id or select an entity first.");
  }
  return {};
}

bool GameChatHost::ensureEntitySelected(const QString &entityId, QString &error) {
  if (entityId.isEmpty()) {
    error = QStringLiteral("entity_id must not be empty.");
    return false;
  }
  if (controller_.selectedId() == entityId) {
    return true;
  }
  QString entitySceneId;
  for (const QVariant &entry : controller_.entities()) {
    const QVariantMap row = entry.toMap();
    if (row.value(QStringLiteral("id")).toString() == entityId) {
      entitySceneId = row.value(QStringLiteral("sceneId")).toString();
      break;
    }
  }
  if (entitySceneId.isEmpty()) {
    error = QStringLiteral("Entity not found: %1").arg(entityId);
    return false;
  }
  if (entitySceneId != controller_.activeSceneId()) {
    controller_.jumpToEntity(entitySceneId, entityId);
  } else {
    controller_.select(entityId);
  }
  if (controller_.selectedId() != entityId) {
    error = QStringLiteral("Failed to select entity: %1").arg(entityId);
    return false;
  }
  return true;
}

QVariantList GameChatHost::serializeScenes() const {
  QVariantList out;
  auto *model = controller_.sceneModel();
  const int rows = model->rowCount();
  out.reserve(rows);
  for (int i = 0; i < rows; ++i) {
    const QModelIndex idx = model->index(i, 0);
    out.append(QVariantMap{
        {QStringLiteral("sceneId"), model->data(idx, SceneListModel::SceneIdRole).toString()},
        {QStringLiteral("name"), model->data(idx, SceneListModel::NameRole).toString()},
        {QStringLiteral("entityCount"), model->data(idx, SceneListModel::EntityCountRole).toInt()},
        {QStringLiteral("isEntry"), model->data(idx, SceneListModel::IsEntryRole).toBool()},
        {QStringLiteral("isActive"), model->data(idx, SceneListModel::IsActiveRole).toBool()},
    });
  }
  return out;
}

QVariantList GameChatHost::serializeHierarchyRows() const {
  QVariantList out;
  auto *model = controller_.entityTreeModel();
  const int rows = model->rowCount();
  out.reserve(rows);
  for (int i = 0; i < rows; ++i) {
    const QModelIndex idx = model->index(i, 0);
    out.append(QVariantMap{
        {QStringLiteral("entityId"), model->data(idx, EntityTreeModel::EntityIdRole).toString()},
        {QStringLiteral("name"), model->data(idx, EntityTreeModel::NameRole).toString()},
        {QStringLiteral("parentId"), model->data(idx, EntityTreeModel::ParentIdRole).toString()},
        {QStringLiteral("depth"), model->data(idx, EntityTreeModel::DepthRole).toInt()},
        {QStringLiteral("hasChildren"),
         model->data(idx, EntityTreeModel::HasChildrenRole).toBool()},
        {QStringLiteral("expanded"), model->data(idx, EntityTreeModel::ExpandedRole).toBool()},
        {QStringLiteral("selected"), model->data(idx, EntityTreeModel::SelectedRole).toBool()},
        {QStringLiteral("isPrefab"), model->data(idx, EntityTreeModel::IsPrefabRole).toBool()},
        {QStringLiteral("kindCaption"),
         model->data(idx, EntityTreeModel::KindCaptionRole).toString()},
        {QStringLiteral("hasError"), model->data(idx, EntityTreeModel::HasErrorRole).toBool()},
        {QStringLiteral("isGroupHeader"),
         model->data(idx, EntityTreeModel::IsGroupHeaderRole).toBool()},
    });
  }
  return out;
}

QVariantList GameChatHost::serializeScripts(bool includeSource) const {
  QVariantList out;
  auto *model = controller_.scriptListModel();
  const int rows = model->rowCount();
  out.reserve(rows);
  for (int i = 0; i < rows; ++i) {
    const QModelIndex idx = model->index(i, 0);
    QVariantMap row{
        {QStringLiteral("scriptId"), model->data(idx, ScriptListModel::ScriptIdRole).toString()},
        {QStringLiteral("language"), model->data(idx, ScriptListModel::LanguageRole).toString()},
        {QStringLiteral("stateVersion"),
         model->data(idx, ScriptListModel::StateVersionRole).toInt()},
        {QStringLiteral("lineCount"), model->data(idx, ScriptListModel::LineCountRole).toInt()},
        {QStringLiteral("byteSize"), model->data(idx, ScriptListModel::ByteSizeRole).toInt()},
        {QStringLiteral("usedByCount"), model->data(idx, ScriptListModel::UsedByCountRole).toInt()},
        {QStringLiteral("usedBySummary"),
         model->data(idx, ScriptListModel::UsedBySummaryRole).toString()},
    };
    if (includeSource) {
      row.insert(QStringLiteral("source"),
                 model->data(idx, ScriptListModel::SourceRole).toString());
    }
    out.append(row);
  }
  return out;
}

QVariantList GameChatHost::serializeAssets(const QString &tabFilter, const QString &kindFilter,
                                           const QString &searchText) const {
  auto *model = controller_.assetBrowserModel();
  const QString prevTab = model->activeTab();
  const QString prevKind = model->kindFilter();
  const QString prevSearch = model->searchText();

  if (!tabFilter.isEmpty()) {
    model->setActiveTab(tabFilter);
  }
  if (!kindFilter.isNull()) {
    model->setKindFilter(kindFilter);
  }
  if (!searchText.isNull()) {
    model->setSearchText(searchText);
  }

  QVariantList out;
  const int rows = model->rowCount();
  out.reserve(rows);
  for (int i = 0; i < rows; ++i) {
    const QModelIndex idx = model->index(i, 0);
    out.append(QVariantMap{
        {QStringLiteral("itemId"), model->data(idx, AssetBrowserModel::ItemIdRole).toString()},
        {QStringLiteral("name"), model->data(idx, AssetBrowserModel::NameRole).toString()},
        {QStringLiteral("kind"), model->data(idx, AssetBrowserModel::KindRole).toString()},
        {QStringLiteral("path"), model->data(idx, AssetBrowserModel::PathRole).toString()},
        {QStringLiteral("fileUrl"),
         model->data(idx, AssetBrowserModel::FileUrlRole).toUrl().toString()},
        {QStringLiteral("digest12"), model->data(idx, AssetBrowserModel::Digest12Role).toString()},
        {QStringLiteral("sizeBytes"),
         model->data(idx, AssetBrowserModel::SizeBytesRole).toLongLong()},
        {QStringLiteral("usageCount"), model->data(idx, AssetBrowserModel::UsageCountRole).toInt()},
        {QStringLiteral("usedByIds"),
         model->data(idx, AssetBrowserModel::UsedByIdsRole).toStringList()},
        {QStringLiteral("usedBySummary"),
         model->data(idx, AssetBrowserModel::UsedBySummaryRole).toString()},
        {QStringLiteral("tab"), model->data(idx, AssetBrowserModel::RowTabRole).toString()},
    });
  }

  model->setActiveTab(prevTab);
  model->setKindFilter(prevKind);
  model->setSearchText(prevSearch);
  return out;
}

QVariantMap GameChatHost::serializeViewportState() const {
  const int mask = controller_.overlaysMask();
  QVariantMap overlays{
      {QStringLiteral("mask"), mask},
      {QStringLiteral("grid"), (mask & static_cast<int>(OverlayGrid)) != 0},
      {QStringLiteral("colliders"), (mask & static_cast<int>(OverlayColliders)) != 0},
      {QStringLiteral("lights"), (mask & static_cast<int>(OverlayLights)) != 0},
      {QStringLiteral("cameras"), (mask & static_cast<int>(OverlayCameras)) != 0},
      {QStringLiteral("selection"), (mask & static_cast<int>(OverlaySelection)) != 0},
      {QStringLiteral("gizmo"), (mask & static_cast<int>(OverlayGizmo)) != 0},
  };
  QVariantMap state{
      {QStringLiteral("transformTool"), controller_.transformTool()},
      {QStringLiteral("coordinateSpace"), controller_.coordinateSpace()},
      {QStringLiteral("snapEnabled"), controller_.snapEnabled()},
      {QStringLiteral("snapMove"), controller_.snapMove()},
      {QStringLiteral("snapRotate"), controller_.snapRotate()},
      {QStringLiteral("snapScale"), controller_.snapScale()},
      {QStringLiteral("pivotMode"), controller_.pivotMode()},
      {QStringLiteral("flyCamera"), controller_.flyCamera()},
      {QStringLiteral("orthographic"), controller_.orthographic()},
      {QStringLiteral("overlays"), overlays},
      {QStringLiteral("hoveredGizmoAxis"), controller_.hoveredGizmoAxis()},
      {QStringLiteral("activeDragAxis"), controller_.activeDragAxis()},
      {QStringLiteral("dragging"), controller_.isDragging()},
      {QStringLiteral("viewportAttached"), controller_.viewport() != nullptr},
  };
  if (auto *vp = controller_.viewport()) {
    state.insert(QStringLiteral("width"), vp->width());
    state.insert(QStringLiteral("height"), vp->height());
    const QVector3D r = vp->cameraRightAxis();
    const QVector3D u = vp->cameraUpAxis();
    const QVector3D f = vp->cameraForwardAxis();
    state.insert(QStringLiteral("cameraBasis"),
                 QVariantMap{{QStringLiteral("right"), QVariantList{r.x(), r.y(), r.z()}},
                             {QStringLiteral("up"), QVariantList{u.x(), u.y(), u.z()}},
                             {QStringLiteral("forward"), QVariantList{f.x(), f.y(), f.z()}}});
  }
  return state;
}

QVariantMap GameChatHost::serializeConsole(int limit, bool includeValidation) const {
  auto *model = controller_.consoleLogModel();
  QVariantList entries;
  const int rows = model->rowCount();
  const int cap = std::clamp(limit, 1, kMaxConsoleRead);
  for (int i = 0; i < rows && entries.size() < cap; ++i) {
    const QModelIndex idx = model->index(i, 0);
    const bool isVal = model->data(idx, logpanel::LogModel::IsValidationRole).toBool();
    if (!includeValidation && isVal) {
      continue;
    }
    const ConsoleTarget target =
        ConsoleTarget::decode(model->data(idx, logpanel::LogModel::TargetIdRole).toString());
    entries.append(QVariantMap{
        {QStringLiteral("entryId"), model->data(idx, logpanel::LogModel::EntryIdRole).toInt()},
        {QStringLiteral("level"), model->data(idx, logpanel::LogModel::LevelRole).toString()},
        {QStringLiteral("source"), model->data(idx, logpanel::LogModel::SourceRole).toString()},
        {QStringLiteral("message"), model->data(idx, logpanel::LogModel::MessageRole).toString()},
        {QStringLiteral("sceneId"), target.sceneId},
        {QStringLiteral("entityId"), target.entityId},
        {QStringLiteral("entityName"),
         model->data(idx, logpanel::LogModel::TargetNameRole).toString()},
        {QStringLiteral("firstTick"),
         model->data(idx, logpanel::LogModel::FirstSequenceRole).toLongLong()},
        {QStringLiteral("lastTick"), model->data(idx, logpanel::LogModel::LastSequenceRole).toLongLong()},
        {QStringLiteral("repeatCount"), model->data(idx, logpanel::LogModel::RepeatCountRole).toInt()},
        {QStringLiteral("isValidation"), isVal},
    });
  }
  return {
      {QStringLiteral("errorCount"), model->errorCount()},
      {QStringLiteral("warningCount"), model->warningCount()},
      {QStringLiteral("logCount"), model->logCount()},
      {QStringLiteral("totalCount"), model->totalCount()},
      {QStringLiteral("filters"),
       QVariantMap{{QStringLiteral("searchText"), model->searchText()},
                   {QStringLiteral("showErrors"), model->showErrors()},
                   {QStringLiteral("showWarnings"), model->showWarnings()},
                   {QStringLiteral("showLogs"), model->showLogs()}}},
      {QStringLiteral("entries"), entries},
  };
}

QVariantMap GameChatHost::serializeProfiler(int maxSamples) const {
  auto *model = controller_.profilerSampleModel();
  QVariantList samples;
  const int rows = model->rowCount();
  const int cap = std::clamp(maxSamples, 0, kMaxProfilerRead);
  const int start = std::max(0, rows - cap);
  for (int i = start; i < rows; ++i) {
    const QModelIndex idx = model->index(i, 0);
    QVariantMap s{
        {QStringLiteral("tick"), model->data(idx, ProfilerSampleModel::TickRole).toULongLong()},
        {QStringLiteral("frameMs"), model->data(idx, ProfilerSampleModel::FrameMsRole).toDouble()},
        {QStringLiteral("simMs"), model->data(idx, ProfilerSampleModel::SimMsRole).toDouble()},
        {QStringLiteral("scriptsMs"),
         model->data(idx, ProfilerSampleModel::ScriptsMsRole).toDouble()},
        {QStringLiteral("physicsMs"),
         model->data(idx, ProfilerSampleModel::PhysicsMsRole).toDouble()},
        {QStringLiteral("presentationMs"),
         model->data(idx, ProfilerSampleModel::PresentationMsRole).toDouble()},
        {QStringLiteral("renderCpuMs"),
         model->data(idx, ProfilerSampleModel::RenderCpuMsRole).toDouble()},
        {QStringLiteral("drawCalls"), model->data(idx, ProfilerSampleModel::DrawCallsRole).toInt()},
        {QStringLiteral("triangles"), model->data(idx, ProfilerSampleModel::TrianglesRole).toInt()},
        {QStringLiteral("entities"), model->data(idx, ProfilerSampleModel::EntitiesRole).toInt()},
    };
    if (model->data(idx, ProfilerSampleModel::HasGpuMsRole).toBool()) {
      s.insert(QStringLiteral("gpuFrameMs"),
               model->data(idx, ProfilerSampleModel::GpuFrameMsRole).toDouble());
    }
    samples.append(s);
  }
  return {
      {QStringLiteral("recording"), model->recording()},
      {QStringLiteral("viewingCapture"), model->viewingCapture()},
      {QStringLiteral("tickRate"), model->tickRate()},
      {QStringLiteral("budgetMs"), model->budgetMs()},
      {QStringLiteral("sampleCount"), model->sampleCount()},
      {QStringLiteral("avgFrameMs"), model->avgFrameMs()},
      {QStringLiteral("p95FrameMs"), model->p95FrameMs()},
      {QStringLiteral("maxFrameMs"), model->maxFrameMs()},
      {QStringLiteral("latestSimMs"), model->latestSimMs()},
      {QStringLiteral("latestRenderCpuMs"), model->latestRenderCpuMs()},
      {QStringLiteral("hasGpuFrameMs"), model->hasGpuFrameMs()},
      {QStringLiteral("latestGpuFrameMs"), model->latestGpuFrameMs()},
      {QStringLiteral("latestDrawCalls"), model->latestDrawCalls()},
      {QStringLiteral("latestTriangles"), model->latestTriangles()},
      {QStringLiteral("latestEntities"), model->latestEntities()},
      {QStringLiteral("samples"), samples},
  };
}

QVariantMap GameChatHost::serializeLayoutState() const {
  QObject *dock = controller_.dockStore();
  QObject *shell = controller_.shellRoot();
  if (!dock) {
    return {{QStringLiteral("attached"), false}};
  }
  QStringList visiblePanels;
  QMetaObject::invokeMethod(dock, "visiblePanels", Qt::DirectConnection,
                            Q_RETURN_ARG(QStringList, visiblePanels), Q_ARG(QString, QString()));
  QString layoutJson;
  QMetaObject::invokeMethod(dock, "exportLayoutJson", Qt::DirectConnection,
                            Q_RETURN_ARG(QString, layoutJson));
  QString themeMode = QStringLiteral("system");
  QString maximizedGroup;
  if (shell) {
    QMetaObject::invokeMethod(shell, "themeMode", Qt::DirectConnection,
                              Q_RETURN_ARG(QString, themeMode));
    QMetaObject::invokeMethod(shell, "maximizedGroupId", Qt::DirectConnection,
                              Q_RETURN_ARG(QString, maximizedGroup));
  }
  return {
      {QStringLiteral("attached"), true},
      {QStringLiteral("workspace"), dock->property("workspace").toString()},
      {QStringLiteral("workspaces"), dock->property("workspaces").toStringList()},
      {QStringLiteral("visiblePanels"), visiblePanels},
      {QStringLiteral("maximizedGroup"), maximizedGroup},
      {QStringLiteral("theme"), themeMode},
      {QStringLiteral("sizes"),
       QVariantMap{{QStringLiteral("left"), dock->property("requestedLeft").toDouble()},
                   {QStringLiteral("right"), dock->property("requestedRight").toDouble()},
                   {QStringLiteral("bottom"), dock->property("requestedBottom").toDouble()}}},
      {QStringLiteral("layout"), parseJsonVariant(layoutJson)},
  };
}

QVariantList GameChatHost::serializeCommands(const QString &filter, bool enabledOnly) const {
  auto *reg = controller_.commandRegistry();
  // Agents get a substring match in table order, so results stay predictable.
  // The palette keeps its fuzzy ranking.
  const QString prevFilter = reg->filterText();
  reg->setFilterText({});
  const QString query = filter.trimmed();
  QVariantList out;
  const int rows = reg->rowCount();
  out.reserve(rows);
  for (int i = 0; i < rows; ++i) {
    const QModelIndex idx = reg->index(i, 0);
    const bool enabled = reg->data(idx, commands::CommandRegistry::EnabledRole).toBool();
    if (enabledOnly && !enabled) {
      continue;
    }
    if (!query.isEmpty()) {
      const bool matches = std::ranges::any_of(
          std::initializer_list<int>{commands::CommandRegistry::LabelRole,
                                     commands::CommandRegistry::CategoryRole,
                                     commands::CommandRegistry::CommandIdRole,
                                     commands::CommandRegistry::ShortcutRole,
                                     commands::CommandRegistry::ShortcutDisplayRole},
          [&](int role) {
            return reg->data(idx, role).toString().contains(query, Qt::CaseInsensitive);
          });
      if (!matches) {
        continue;
      }
    }
    out.append(QVariantMap{
        {QStringLiteral("commandId"),
         reg->data(idx, commands::CommandRegistry::CommandIdRole).toString()},
        {QStringLiteral("label"), reg->data(idx, commands::CommandRegistry::LabelRole).toString()},
        {QStringLiteral("category"), reg->data(idx, commands::CommandRegistry::CategoryRole).toString()},
        {QStringLiteral("scope"), reg->data(idx, commands::CommandRegistry::ScopeRole).toString()},
        {QStringLiteral("shortcut"), reg->data(idx, commands::CommandRegistry::ShortcutRole).toString()},
        {QStringLiteral("shortcutDisplay"),
         reg->data(idx, commands::CommandRegistry::ShortcutDisplayRole).toString()},
        {QStringLiteral("defaultShortcut"),
         reg->data(idx, commands::CommandRegistry::DefaultShortcutRole).toString()},
        {QStringLiteral("isCustomized"),
         reg->data(idx, commands::CommandRegistry::IsCustomizedRole).toBool()},
        {QStringLiteral("whilePlaying"),
         !reg->data(idx, commands::CommandRegistry::WhenNotRole)
              .toStringList()
              .contains(QString::fromLatin1(kGameContextPlaying))},
        {QStringLiteral("supports2D"), !reg->data(idx, commands::CommandRegistry::WhenRole)
                                            .toStringList()
                                            .contains(QString::fromLatin1(kGameContext3D))},
        {QStringLiteral("supports3D"), !reg->data(idx, commands::CommandRegistry::WhenNotRole)
                                            .toStringList()
                                            .contains(QString::fromLatin1(kGameContext3D))},
        {QStringLiteral("enabled"), enabled},
    });
  }
  reg->setFilterText(prevFilter);
  return out;
}

QVariantMap GameChatHost::execute(const QString &name, const QVariantMap &args,
                                  const QString &callId) {
  if (!handles(name)) {
    return failure(QStringLiteral("Unknown native game editor tool: %1").arg(name));
  }
  const QVariant rawGameId = args.value(QStringLiteral("game_id"));
  if (!isString(rawGameId) || !resourceIdMatches(gameId(), rawGameId.toString().trimmed())) {
    return failure(QStringLiteral("Requested game_id does not match the open game editor (%1).")
                       .arg(gameId()));
  }

  if (name == QStringLiteral("ui_game_get_state")) {
    return execGetState(args);
  }
  if (name == QStringLiteral("ui_game_get_document")) {
    return execGetDocument(args);
  }
  if (name == QStringLiteral("ui_game_document_io")) {
    return execDocumentIo(args, callId);
  }
  if (name == QStringLiteral("ui_game_history")) {
    return execHistory(args);
  }
  if (name == QStringLiteral("ui_game_transact")) {
    return execTransact(args);
  }
  if (name == QStringLiteral("ui_game_settings")) {
    return execSettings(args);
  }
  if (name == QStringLiteral("ui_game_scene")) {
    return execScene(args);
  }
  if (name == QStringLiteral("ui_game_hierarchy")) {
    return execHierarchy(args);
  }
  if (name == QStringLiteral("ui_game_select")) {
    return execSelect(args);
  }
  if (name == QStringLiteral("ui_game_inspect_entity")) {
    return execInspectEntity(args);
  }
  if (name == QStringLiteral("ui_game_edit_entity")) {
    return execEditEntity(args);
  }
  if (name == QStringLiteral("ui_game_edit_component")) {
    return execEditComponent(args);
  }
  if (name == QStringLiteral("ui_game_particles")) {
    return execParticles(args);
  }
  if (name == QStringLiteral("ui_game_animation_graph")) {
    return execAnimationGraph(args);
  }
  if (name == QStringLiteral("ui_game_script")) {
    return execScript(args);
  }
  if (name == QStringLiteral("ui_game_script_diagnostic")) {
    return execScriptDiagnostic(args, callId);
  }
  if (name == QStringLiteral("ui_game_assets")) {
    return execAssets(args);
  }
  if (name == QStringLiteral("ui_game_play")) {
    return execPlay(args);
  }
  if (name == QStringLiteral("ui_game_viewport")) {
    return execViewport(args, callId);
  }
  if (name == QStringLiteral("ui_game_capture_viewport")) {
    return execCaptureViewport(args, callId);
  }
  if (name == QStringLiteral("ui_game_console")) {
    return execConsole(args);
  }
  if (name == QStringLiteral("ui_game_profiler")) {
    return execProfiler(args);
  }
  if (name == QStringLiteral("ui_game_layout")) {
    return execLayout(args);
  }
  if (name == QStringLiteral("ui_game_list_commands")) {
    return execListCommands(args);
  }
  if (name == QStringLiteral("ui_game_run_command")) {
    return execRunCommand(args, callId);
  }
  if (name == QStringLiteral("ui_game_shortcuts")) {
    return execShortcuts(args);
  }
  return failure(QStringLiteral("Unhandled native game editor tool: %1").arg(name));
}

QVariantMap GameChatHost::execGetState(const QVariantMap &args) {
  std::unordered_set<QString> includeSet;
  if (args.contains(QStringLiteral("include")) &&
      args.value(QStringLiteral("include")).metaType().id() == QMetaType::QVariantList) {
    for (const QVariant &v : args.value(QStringLiteral("include")).toList()) {
      includeSet.insert(v.toString().trimmed());
    }
  } else {
    includeSet = {QStringLiteral("scenes"),          QStringLiteral("entities"),
                  QStringLiteral("scripts"),         QStringLiteral("viewport"),
                  QStringLiteral("console_summary"), QStringLiteral("profiler_summary")};
  }

  QVariantMap out{
      {QStringLiteral("ok"), true},
      {QStringLiteral("game_id"), gameId()},
      {QStringLiteral("hasDocument"), controller_.hasDocument()},
      {QStringLiteral("title"), controller_.documentTitle()},
      {QStringLiteral("dimension"),
       controller_.is2D() ? QStringLiteral("2d") : QStringLiteral("3d")},
      {QStringLiteral("path"), controller_.path()},
      {QStringLiteral("saveState"), controller_.saveState()},
      {QStringLiteral("dirty"), controller_.dirty()},
      {QStringLiteral("revision"), controller_.revision()},
      {QStringLiteral("activeSceneId"), controller_.activeSceneId()},
      {QStringLiteral("activeSceneName"), controller_.activeSceneName()},
      {QStringLiteral("selectedId"), controller_.selectedId()},
      {QStringLiteral("selectedIds"), controller_.selectedIds()},
      {QStringLiteral("entityCount"), controller_.entityCount()},
      {QStringLiteral("playing"), controller_.playing()},
      {QStringLiteral("paused"), controller_.paused()},
      {QStringLiteral("currentTick"), controller_.currentTick()},
      {QStringLiteral("currentScore"), controller_.currentScore()},
      {QStringLiteral("canUndo"), controller_.canUndo()},
      {QStringLiteral("canRedo"), controller_.canRedo()},
      {QStringLiteral("editEffect"), controller_.editEffect()},
      {QStringLiteral("needsPlayRestart"), controller_.needsPlayRestart()},
      {QStringLiteral("diagnostic"), controller_.diagnostic()},
      {QStringLiteral("renderBackend"), controller_.renderBackend()},
      {QStringLiteral("renderCpuMs"), controller_.renderCpuMs()},
      {QStringLiteral("gpuFrameMs"), controller_.gpuFrameMs()},
      {QStringLiteral("gpuTimestampsSupported"), controller_.gpuTimestampsSupported()},
      {QStringLiteral("externalPlayerAvailable"), controller_.externalPlayerAvailable()},
      {QStringLiteral("scriptDiagnosticRunning"), controller_.scriptDiagnosticRunning()},
  };

  if (includeSet.contains(QStringLiteral("scenes"))) {
    out.insert(QStringLiteral("scenes"), serializeScenes());
  }
  if (includeSet.contains(QStringLiteral("entities"))) {
    out.insert(QStringLiteral("entities"), controller_.entities());
  }
  if (includeSet.contains(QStringLiteral("scripts"))) {
    out.insert(QStringLiteral("scripts"), serializeScripts(false));
  }
  if (includeSet.contains(QStringLiteral("assets"))) {
    out.insert(QStringLiteral("assets"),
               serializeAssets(QStringLiteral("assets"), QString(), QString()));
  }
  if (includeSet.contains(QStringLiteral("viewport"))) {
    out.insert(QStringLiteral("viewport"), serializeViewportState());
  }
  if (includeSet.contains(QStringLiteral("console_summary"))) {
    auto *c = controller_.consoleLogModel();
    out.insert(QStringLiteral("consoleSummary"),
               QVariantMap{{QStringLiteral("errorCount"), c->errorCount()},
                           {QStringLiteral("warningCount"), c->warningCount()},
                           {QStringLiteral("logCount"), c->logCount()},
                           {QStringLiteral("totalCount"), c->totalCount()}});
  }
  if (includeSet.contains(QStringLiteral("profiler_summary"))) {
    auto *p = controller_.profilerSampleModel();
    out.insert(QStringLiteral("profilerSummary"),
               QVariantMap{{QStringLiteral("recording"), p->recording()},
                           {QStringLiteral("sampleCount"), p->sampleCount()},
                           {QStringLiteral("avgFrameMs"), p->avgFrameMs()},
                           {QStringLiteral("p95FrameMs"), p->p95FrameMs()},
                           {QStringLiteral("latestDrawCalls"), p->latestDrawCalls()},
                           {QStringLiteral("latestTriangles"), p->latestTriangles()}});
  }
  if (includeSet.contains(QStringLiteral("layout"))) {
    out.insert(QStringLiteral("layout"), serializeLayoutState());
  }
  return out;
}

QVariantMap GameChatHost::execGetDocument(const QVariantMap &args) {
  if (!controller_.hasDocument()) {
    return failure(QStringLiteral("No game document is open."));
  }
  const QString view = args.contains(QStringLiteral("view"))
                           ? args.value(QStringLiteral("view")).toString().trimmed()
                           : QStringLiteral("outline");
  QString parseErr;
  const QVariant parsed = parseJsonVariant(controller_.documentJson(), &parseErr);
  if (!parseErr.isEmpty() || parsed.metaType().id() != QMetaType::QVariantMap) {
    return failure(QStringLiteral("Failed to serialize document: %1").arg(parseErr));
  }
  const QVariantMap docMap = parsed.toMap();

  if (view == QStringLiteral("full")) {
    return {
        {QStringLiteral("ok"), true},
        {QStringLiteral("game_id"), gameId()},
        {QStringLiteral("revision"), controller_.revision()},
        {QStringLiteral("document"), docMap},
    };
  }
  if (view == QStringLiteral("scene")) {
    const QString requestedScene = args.value(QStringLiteral("scene_id")).toString().trimmed();
    const QString targetScene =
        requestedScene.isEmpty() ? controller_.activeSceneId() : requestedScene;
    for (const QVariant &entry : docMap.value(QStringLiteral("scenes")).toList()) {
      const QVariantMap sceneMap = entry.toMap();
      if (sceneMap.value(QStringLiteral("id")).toString() == targetScene) {
        return {
            {QStringLiteral("ok"), true},
            {QStringLiteral("game_id"), gameId()},
            {QStringLiteral("revision"), controller_.revision()},
            {QStringLiteral("scene"), sceneMap},
        };
      }
    }
    return failure(QStringLiteral("Scene not found: %1").arg(targetScene));
  }
  if (view == QStringLiteral("outline")) {
    return {
        {QStringLiteral("ok"), true},
        {QStringLiteral("game_id"), gameId()},
        {QStringLiteral("revision"), controller_.revision()},
        {QStringLiteral("title"), controller_.documentTitle()},
        {QStringLiteral("dimension"),
         controller_.is2D() ? QStringLiteral("2d") : QStringLiteral("3d")},
        {QStringLiteral("initialSceneId"), docMap.value(QStringLiteral("initialSceneId"))},
        {QStringLiteral("activeSceneId"), controller_.activeSceneId()},
        {QStringLiteral("scenes"), serializeScenes()},
        {QStringLiteral("scripts"), serializeScripts(false)},
        {QStringLiteral("assets"), serializeAssets(QStringLiteral("assets"), QString(), QString())},
        {QStringLiteral("prefabs"),
         serializeAssets(QStringLiteral("prefabs"), QString(), QString())},
        {QStringLiteral("inputActions"), docMap.value(QStringLiteral("inputActions"))},
    };
  }
  return failure(QStringLiteral("Unknown view '%1'. Expected outline, scene, or full.").arg(view));
}

QVariantMap GameChatHost::execDocumentIo(const QVariantMap &args, const QString &callId) {
  const QString action = args.value(QStringLiteral("action")).toString().trimmed();
  if (action != QStringLiteral("save") && action != QStringLiteral("discard_draft") &&
      action != QStringLiteral("open")) {
    return failure(QStringLiteral("Unknown document_io action: %1").arg(action));
  }
  // The store completes these later (game-editor-migration D9). The result
  // arrives through toolCompleted, so a call ID is required.
  if (callId.isEmpty()) {
    return failure(QStringLiteral("document_io '%1' needs a call ID to report completion.")
                       .arg(action));
  }
  QPointer<GameChatHost> self(this);
  const auto complete = [self, callId](const QVariantMap &result) {
    if (!self) {
      return;
    }
    const QString err = result.value(QStringLiteral("ok")).toBool()
                            ? QString()
                            : result.value(QStringLiteral("error")).toString();
    emit self->toolCompleted(callId, result, err);
  };
  const auto failed = [self](const QString &fallback) {
    const QString diagnostic = self ? self->controller_.diagnostic() : QString();
    return failure(diagnostic.isEmpty() ? fallback : diagnostic);
  };
  if (action == QStringLiteral("save")) {
    if (!controller_.hasDocument()) {
      return failure(QStringLiteral("No game document is open to save."));
    }
    const QString targetPath = args.value(QStringLiteral("path")).toString().trimmed();
    if (targetPath.isEmpty() && controller_.path().isEmpty()) {
      return failure(QStringLiteral("Choose a save path"));
    }
    controller_.save(targetPath, [self, complete, failed](bool ok) {
      if (!self) {
        return;
      }
      if (!ok) {
        complete(failed(QStringLiteral("Failed to save document.")));
        return;
      }
      QVariantMap out = self->mutationMeta();
      out.insert(QStringLiteral("ok"), true);
      out.insert(QStringLiteral("path"), self->controller_.path());
      out.insert(QStringLiteral("saveState"), self->controller_.saveState());
      complete(out);
    });
    return {{QStringLiteral("ok"), true}, {QStringLiteral("deferred"), true}};
  }
  if (action == QStringLiteral("discard_draft")) {
    if (controller_.path().isEmpty()) {
      QVariantMap out = mutationMeta();
      out.insert(QStringLiteral("ok"), true);
      out.insert(QStringLiteral("discarded"), false);
      return out;
    }
    controller_.discardDraft([self, complete](bool ok) {
      if (!self) {
        return;
      }
      QVariantMap out = self->mutationMeta();
      out.insert(QStringLiteral("ok"), true);
      out.insert(QStringLiteral("discarded"), ok);
      complete(out);
    });
    return {{QStringLiteral("ok"), true}, {QStringLiteral("deferred"), true}};
  }
  const QString path = args.value(QStringLiteral("path")).toString().trimmed();
  if (path.isEmpty()) {
    return failure(QStringLiteral("path is required for action='open'."));
  }
  const bool recover = args.contains(QStringLiteral("recover"))
                           ? args.value(QStringLiteral("recover")).toBool()
                           : true;
  controller_.open(path, recover, [self, complete, failed, path](bool ok) {
    if (!self) {
      return;
    }
    if (!ok) {
      complete(failed(QStringLiteral("Failed to open document: %1").arg(path)));
      return;
    }
    QVariantMap out = self->mutationMeta();
    out.insert(QStringLiteral("ok"), true);
    out.insert(QStringLiteral("path"), self->controller_.path());
    out.insert(QStringLiteral("title"), self->controller_.documentTitle());
    out.insert(QStringLiteral("dimension"),
               self->controller_.is2D() ? QStringLiteral("2d") : QStringLiteral("3d"));
    complete(out);
  });
  return {{QStringLiteral("ok"), true}, {QStringLiteral("deferred"), true}};
}

QVariantMap GameChatHost::execHistory(const QVariantMap &args) {
  if (const QVariantMap err = guardWritable(); !err.isEmpty()) {
    return err;
  }
  const QString action = args.value(QStringLiteral("action")).toString().trimmed();
  int steps = 1;
  if (args.contains(QStringLiteral("steps")) &&
      !isIntInRange(args.value(QStringLiteral("steps")), 1, kMaxHistorySteps, steps)) {
    return failure(QStringLiteral("steps must be an integer between 1 and 50."));
  }
  int applied = 0;
  if (action == QStringLiteral("undo")) {
    for (int i = 0; i < steps && controller_.canUndo(); ++i) {
      if (!controller_.undo()) {
        break;
      }
      ++applied;
    }
  } else if (action == QStringLiteral("redo")) {
    for (int i = 0; i < steps && controller_.canRedo(); ++i) {
      if (!controller_.redo()) {
        break;
      }
      ++applied;
    }
  } else {
    return failure(QStringLiteral("Unknown history action: %1").arg(action));
  }
  if (applied == 0) {
    return failure(QStringLiteral("Nothing to %1.").arg(action));
  }
  QVariantMap out = mutationMeta();
  out.insert(QStringLiteral("ok"), true);
  out.insert(QStringLiteral("appliedSteps"), applied);
  return out;
}

QVariantMap GameChatHost::execTransact(const QVariantMap &args) {
  if (!controller_.hasDocument()) {
    return failure(QStringLiteral("No game document is open."));
  }
  const QVariant opsVar = args.value(QStringLiteral("operations"));
  if (opsVar.metaType().id() != QMetaType::QVariantList) {
    return failure(QStringLiteral("operations must be an array of operation objects."));
  }
  const QString opsJson = compactJsonString(opsVar);
  const bool dryRun = args.value(QStringLiteral("dry_run")).toBool();
  if (dryRun) {
    const QString effect = controller_.classify(opsJson);
    return {
        {QStringLiteral("ok"), true},
        {QStringLiteral("game_id"), gameId()},
        {QStringLiteral("revision"), controller_.revision()},
        {QStringLiteral("editEffect"), effect},
        {QStringLiteral("dryRun"), true},
    };
  }
  if (const QVariantMap err = guardWritable(); !err.isEmpty()) {
    return err;
  }
  qulonglong expectedRev = controller_.revision();
  if (args.contains(QStringLiteral("expected_revision"))) {
    double d = 0.0;
    if (!isFiniteNumber(args.value(QStringLiteral("expected_revision")), d) || d < 0.0) {
      return failure(QStringLiteral("expected_revision must be a non-negative integer."));
    }
    expectedRev = static_cast<qulonglong>(std::trunc(d));
  }
  if (!controller_.transact(opsJson, expectedRev)) {
    return failure(controller_.diagnostic().isEmpty() ? QStringLiteral("Transaction failed.")
                                                      : controller_.diagnostic());
  }
  QVariantMap out = mutationMeta();
  out.insert(QStringLiteral("ok"), true);
  return out;
}

QVariantMap GameChatHost::execSettings(const QVariantMap &args) {
  if (!controller_.hasDocument()) {
    return failure(QStringLiteral("No game document is open."));
  }
  const QString action = args.value(QStringLiteral("action")).toString().trimmed();
  auto buildSettingsSnapshot = [this]() -> QVariantMap {
    const QStringList layers = controller_.collisionLayerNames();
    QVariantList matrix;
    const int n = static_cast<int>(layers.size());
    for (int a = 0; a < n; ++a) {
      QVariantList row;
      for (int b = 0; b < n; ++b) {
        row.append(controller_.collisionMaskBit(a, b));
      }
      matrix.append(QVariant(row));
    }
    const QVariantMap docMap = parseJsonVariant(controller_.documentJson()).toMap();
    return {
        {QStringLiteral("title"), controller_.documentTitle()},
        {QStringLiteral("seed"), controller_.documentSeed()},
        {QStringLiteral("tickRate"), controller_.documentTickRate()},
        {QStringLiteral("width"), controller_.documentWidth()},
        {QStringLiteral("height"), controller_.documentHeight()},
        {QStringLiteral("collisionLayerNames"), layers},
        {QStringLiteral("collisionMatrix"), matrix},
        {QStringLiteral("inputActions"), docMap.value(QStringLiteral("inputActions"))},
    };
  };

  if (action == QStringLiteral("get")) {
    QVariantMap out = buildSettingsSnapshot();
    out.insert(QStringLiteral("ok"), true);
    out.insert(QStringLiteral("game_id"), gameId());
    out.insert(QStringLiteral("revision"), controller_.revision());
    return out;
  }
  if (const QVariantMap err = guardWritable(); !err.isEmpty()) {
    return err;
  }
  if (action == QStringLiteral("set_document")) {
    bool any = false;
    auto applyKey = [&](const QString &argName, const QString &settingKey) -> QString {
      if (!args.contains(argName) || args.value(argName).isNull()) {
        return {};
      }
      any = true;
      if (!controller_.editDocumentSetting(settingKey, args.value(argName))) {
        return controller_.diagnostic().isEmpty()
                   ? QStringLiteral("Failed to update setting: %1").arg(settingKey)
                   : controller_.diagnostic();
      }
      return {};
    };
    for (const auto &[argKey, settingKey] : std::vector<std::pair<QString, QString>>{
             {QStringLiteral("title"), QStringLiteral("title")},
             {QStringLiteral("seed"), QStringLiteral("seed")},
             {QStringLiteral("tick_rate"), QStringLiteral("tickRate")},
             {QStringLiteral("width"), QStringLiteral("width")},
             {QStringLiteral("height"), QStringLiteral("height")},
         }) {
      if (const QString err = applyKey(argKey, settingKey); !err.isEmpty()) {
        return failure(err);
      }
    }
    if (!any) {
      return failure(QStringLiteral(
          "Provide at least one setting: title, seed, tick_rate, width, or height."));
    }
    QVariantMap out = mutationMeta();
    out.insert(QStringLiteral("ok"), true);
    out.insert(QStringLiteral("settings"), buildSettingsSnapshot());
    return out;
  }
  if (action == QStringLiteral("set_collision_bit")) {
    int layerA = -1;
    int layerB = -1;
    if (!isIntInRange(args.value(QStringLiteral("layer_a")), 0, 15, layerA) ||
        !isIntInRange(args.value(QStringLiteral("layer_b")), 0, 15, layerB) ||
        !isBool(args.value(QStringLiteral("enabled")))) {
      return failure(
          QStringLiteral("layer_a (0-15), layer_b (0-15), and enabled (boolean) are required."));
    }
    if (!controller_.setCollisionMaskBit(layerA, layerB,
                                         args.value(QStringLiteral("enabled")).toBool())) {
      return failure(controller_.diagnostic().isEmpty()
                         ? QStringLiteral("Failed to set collision matrix bit.")
                         : controller_.diagnostic());
    }
    QVariantMap out = mutationMeta();
    out.insert(QStringLiteral("ok"), true);
    out.insert(QStringLiteral("layerA"), layerA);
    out.insert(QStringLiteral("layerB"), layerB);
    out.insert(QStringLiteral("enabled"), controller_.collisionMaskBit(layerA, layerB));
    return out;
  }
  if (action == QStringLiteral("set_input_actions")) {
    const QVariant raw = args.value(QStringLiteral("input_actions"));
    if (raw.metaType().id() != QMetaType::QVariantList) {
      return failure(QStringLiteral("input_actions must be an array."));
    }
    const QVariantList ops{QVariantMap{{QStringLiteral("kind"), QStringLiteral("setInputActions")},
                                       {QStringLiteral("inputActions"), raw}}};
    if (!controller_.transact(compactJsonString(ops), controller_.revision())) {
      return failure(controller_.diagnostic().isEmpty()
                         ? QStringLiteral("Failed to update inputActions.")
                         : controller_.diagnostic());
    }
    QVariantMap out = mutationMeta();
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  return failure(QStringLiteral("Unknown settings action: %1").arg(action));
}

QVariantMap GameChatHost::execScene(const QVariantMap &args) {
  if (!controller_.hasDocument()) {
    return failure(QStringLiteral("No game document is open."));
  }
  const QString action = args.value(QStringLiteral("action")).toString().trimmed();
  auto sceneSettingsMap = [this]() -> QVariantMap {
    QVariantMap m{
        {QStringLiteral("sceneId"), controller_.activeSceneId()},
        {QStringLiteral("name"), controller_.activeSceneName()},
        {QStringLiteral("backgroundColor"), controller_.activeSceneBackgroundColor()},
        {QStringLiteral("gravityX"), controller_.activeSceneGravityX()},
        {QStringLiteral("gravityY"), controller_.activeSceneGravityY()},
        {QStringLiteral("gravityZ"), controller_.activeSceneGravityZ()},
        {QStringLiteral("environmentPreset"), controller_.activeSceneEnvironmentPreset()},
        {QStringLiteral("ambientColor"), controller_.activeSceneAmbientColor()},
        {QStringLiteral("ambientIntensity"), controller_.activeSceneAmbientIntensity()},
        {QStringLiteral("fogEnabled"), controller_.activeSceneFogEnabled()},
        {QStringLiteral("fogColor"), controller_.activeSceneFogColor()},
        {QStringLiteral("fogNear"), controller_.activeSceneFogNear()},
        {QStringLiteral("fogFar"), controller_.activeSceneFogFar()},
    };
    return m;
  };

  if (action == QStringLiteral("list")) {
    return {
        {QStringLiteral("ok"), true},
        {QStringLiteral("game_id"), gameId()},
        {QStringLiteral("activeSceneId"), controller_.activeSceneId()},
        {QStringLiteral("activeSceneSettings"), sceneSettingsMap()},
        {QStringLiteral("scenes"), serializeScenes()},
    };
  }
  if (action == QStringLiteral("select")) {
    const QString sceneId = args.value(QStringLiteral("scene_id")).toString().trimmed();
    if (sceneId.isEmpty()) {
      return failure(QStringLiteral("scene_id is required for action='select'."));
    }
    controller_.selectScene(sceneId);
    if (controller_.activeSceneId() != sceneId) {
      return failure(QStringLiteral("Scene not found: %1").arg(sceneId));
    }
    return {
        {QStringLiteral("ok"), true},
        {QStringLiteral("game_id"), gameId()},
        {QStringLiteral("activeSceneId"), controller_.activeSceneId()},
        {QStringLiteral("activeSceneSettings"), sceneSettingsMap()},
    };
  }
  if (const QVariantMap err = guardWritable(); !err.isEmpty()) {
    return err;
  }
  if (action == QStringLiteral("add")) {
    const QVariant sceneVar = args.value(QStringLiteral("scene"));
    if (sceneVar.metaType().id() != QMetaType::QVariantMap) {
      return failure(QStringLiteral("scene object is required for action='add'."));
    }
    const QVariantList ops{QVariantMap{{QStringLiteral("kind"), QStringLiteral("addScene")},
                                       {QStringLiteral("scene"), sceneVar}}};
    if (!controller_.transact(compactJsonString(ops), controller_.revision())) {
      return failure(controller_.diagnostic().isEmpty() ? QStringLiteral("Failed to add scene.")
                                                        : controller_.diagnostic());
    }
    QVariantMap out = mutationMeta();
    out.insert(QStringLiteral("ok"), true);
    out.insert(QStringLiteral("scenes"), serializeScenes());
    return out;
  }
  if (action == QStringLiteral("remove")) {
    const QString sceneId = args.value(QStringLiteral("scene_id")).toString().trimmed();
    if (sceneId.isEmpty()) {
      return failure(QStringLiteral("scene_id is required for action='remove'."));
    }
    const QVariantList ops{QVariantMap{{QStringLiteral("kind"), QStringLiteral("removeScene")},
                                       {QStringLiteral("sceneId"), sceneId}}};
    if (!controller_.transact(compactJsonString(ops), controller_.revision())) {
      return failure(controller_.diagnostic().isEmpty() ? QStringLiteral("Failed to remove scene.")
                                                        : controller_.diagnostic());
    }
    QVariantMap out = mutationMeta();
    out.insert(QStringLiteral("ok"), true);
    out.insert(QStringLiteral("scenes"), serializeScenes());
    return out;
  }
  if (action == QStringLiteral("update_settings")) {
    if (args.contains(QStringLiteral("scene_id"))) {
      const QString sid = args.value(QStringLiteral("scene_id")).toString().trimmed();
      if (!sid.isEmpty() && sid != controller_.activeSceneId()) {
        controller_.selectScene(sid);
        if (controller_.activeSceneId() != sid) {
          return failure(QStringLiteral("Scene not found: %1").arg(sid));
        }
      }
    }
    const QVariant settingsVar = args.value(QStringLiteral("settings"));
    if (settingsVar.metaType().id() != QMetaType::QVariantMap || settingsVar.toMap().isEmpty()) {
      return failure(QStringLiteral("settings object must be non-empty."));
    }
    const QVariantMap settings = settingsVar.toMap();
    for (auto it = settings.constBegin(); it != settings.constEnd(); ++it) {
      if (!controller_.editSceneSetting(it.key(), it.value())) {
        return failure(controller_.diagnostic().isEmpty()
                           ? QStringLiteral("Failed to edit scene setting: %1").arg(it.key())
                           : controller_.diagnostic());
      }
    }
    QVariantMap out = mutationMeta();
    out.insert(QStringLiteral("ok"), true);
    out.insert(QStringLiteral("activeSceneSettings"), sceneSettingsMap());
    return out;
  }
  if (action == QStringLiteral("apply_environment_preset")) {
    const QString preset = args.value(QStringLiteral("preset")).toString().trimmed();
    if (preset.isEmpty()) {
      return failure(QStringLiteral("preset is required for action='apply_environment_preset'."));
    }
    if (!controller_.applyEnvironmentPreset(preset)) {
      return failure(controller_.diagnostic().isEmpty()
                         ? QStringLiteral("Failed to apply environment preset: %1").arg(preset)
                         : controller_.diagnostic());
    }
    QVariantMap out = mutationMeta();
    out.insert(QStringLiteral("ok"), true);
    out.insert(QStringLiteral("activeSceneSettings"), sceneSettingsMap());
    return out;
  }
  return failure(QStringLiteral("Unknown scene action: %1").arg(action));
}

QVariantMap GameChatHost::execHierarchy(const QVariantMap &args) {
  if (!controller_.hasDocument()) {
    return failure(QStringLiteral("No game document is open."));
  }
  const QString action = args.value(QStringLiteral("action")).toString().trimmed();
  if (action == QStringLiteral("list")) {
    return {
        {QStringLiteral("ok"), true},
        {QStringLiteral("game_id"), gameId()},
        {QStringLiteral("activeSceneId"), controller_.activeSceneId()},
        {QStringLiteral("filterText"), controller_.entityTreeModel()->filterText()},
        {QStringLiteral("rows"), serializeHierarchyRows()},
    };
  }
  if (action == QStringLiteral("set_view")) {
    auto *tree = controller_.entityTreeModel();
    if (args.contains(QStringLiteral("filter_text"))) {
      tree->setFilterText(args.value(QStringLiteral("filter_text")).toString());
    }
    if (args.value(QStringLiteral("expand_all")).toBool()) {
      tree->expandAll();
    }
    if (args.value(QStringLiteral("collapse_all")).toBool()) {
      tree->collapseAll();
    }
    if (args.contains(QStringLiteral("toggle_expanded_id"))) {
      const QString id = args.value(QStringLiteral("toggle_expanded_id")).toString().trimmed();
      if (!id.isEmpty()) {
        tree->toggleExpanded(id);
      }
    }
    return {
        {QStringLiteral("ok"), true},
        {QStringLiteral("filterText"), tree->filterText()},
        {QStringLiteral("rows"), serializeHierarchyRows()},
    };
  }
  if (action == QStringLiteral("copy")) {
    if (args.contains(QStringLiteral("entity_id"))) {
      QString err;
      if (!ensureEntitySelected(args.value(QStringLiteral("entity_id")).toString().trimmed(),
                                err)) {
        return failure(err);
      }
    }
    if (!controller_.copySelection()) {
      return failure(QStringLiteral("Nothing selected to copy."));
    }
    return {{QStringLiteral("ok"), true}, {QStringLiteral("copiedIds"), controller_.selectedIds()}};
  }
  if (const QVariantMap err = guardWritable(); !err.isEmpty()) {
    return err;
  }
  if (action == QStringLiteral("add_preset")) {
    const QString preset = args.value(QStringLiteral("preset")).toString().trimmed();
    if (preset.isEmpty()) {
      return failure(QStringLiteral("preset is required for action='add_preset'."));
    }
    const QString createdId = controller_.addEntityPreset(preset);
    if (createdId.isEmpty()) {
      return failure(controller_.diagnostic().isEmpty()
                         ? QStringLiteral("Failed to create entity preset: %1").arg(preset)
                         : controller_.diagnostic());
    }
    QVariantMap out = mutationMeta();
    out.insert(QStringLiteral("ok"), true);
    out.insert(QStringLiteral("entityId"), createdId);
    return out;
  }
  if (action == QStringLiteral("add_entity")) {
    const QVariant entityVar = args.value(QStringLiteral("entity"));
    if (entityVar.metaType().id() != QMetaType::QVariantMap) {
      return failure(QStringLiteral("entity object is required for action='add_entity'."));
    }
    const QString sid = args.value(QStringLiteral("scene_id")).toString().trimmed().isEmpty()
                            ? controller_.activeSceneId()
                            : args.value(QStringLiteral("scene_id")).toString().trimmed();
    const QVariantList ops{QVariantMap{{QStringLiteral("kind"), QStringLiteral("addEntity")},
                                       {QStringLiteral("sceneId"), sid},
                                       {QStringLiteral("entity"), entityVar}}};
    if (!controller_.transact(compactJsonString(ops), controller_.revision())) {
      return failure(controller_.diagnostic().isEmpty() ? QStringLiteral("Failed to add entity.")
                                                        : controller_.diagnostic());
    }
    const QString id = entityVar.toMap().value(QStringLiteral("id")).toString();
    if (!id.isEmpty() && sid == controller_.activeSceneId()) {
      controller_.select(id);
    }
    QVariantMap out = mutationMeta();
    out.insert(QStringLiteral("ok"), true);
    out.insert(QStringLiteral("entityId"), id);
    return out;
  }
  if (action == QStringLiteral("clone_entity")) {
    QString err;
    const QString entityId = resolveTargetEntityId(args, err);
    if (!err.isEmpty()) {
      return failure(err);
    }
    const QString newId = args.value(QStringLiteral("new_id")).toString().trimmed();
    if (newId.isEmpty()) {
      return failure(QStringLiteral("new_id is required for action='clone_entity'."));
    }
    const QString sid = args.value(QStringLiteral("scene_id")).toString().trimmed().isEmpty()
                            ? controller_.activeSceneId()
                            : args.value(QStringLiteral("scene_id")).toString().trimmed();
    const QVariantList ops{QVariantMap{{QStringLiteral("kind"), QStringLiteral("cloneEntity")},
                                       {QStringLiteral("sceneId"), sid},
                                       {QStringLiteral("entityId"), entityId},
                                       {QStringLiteral("newId"), newId}}};
    if (!controller_.transact(compactJsonString(ops), controller_.revision())) {
      return failure(controller_.diagnostic().isEmpty() ? QStringLiteral("Failed to clone entity.")
                                                        : controller_.diagnostic());
    }
    QVariantMap out = mutationMeta();
    out.insert(QStringLiteral("ok"), true);
    out.insert(QStringLiteral("entityId"), newId);
    return out;
  }
  if (action == QStringLiteral("reparent")) {
    QString err;
    const QString entityId = resolveTargetEntityId(args, err);
    if (!err.isEmpty()) {
      return failure(err);
    }
    const QString newParentId = args.value(QStringLiteral("new_parent_id")).toString().trimmed();
    if (!controller_.reparentEntity(entityId, newParentId)) {
      return failure(controller_.diagnostic().isEmpty()
                         ? QStringLiteral("Failed to reparent entity.")
                         : controller_.diagnostic());
    }
    QVariantMap out = mutationMeta();
    out.insert(QStringLiteral("ok"), true);
    out.insert(QStringLiteral("entityId"), entityId);
    out.insert(QStringLiteral("newParentId"), newParentId);
    return out;
  }
  if (action == QStringLiteral("paste")) {
    if (!controller_.pasteSelection()) {
      return failure(controller_.diagnostic().isEmpty() ? QStringLiteral("Clipboard is empty.")
                                                        : controller_.diagnostic());
    }
    QVariantMap out = mutationMeta();
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  if (action == QStringLiteral("duplicate")) {
    if (args.contains(QStringLiteral("entity_id"))) {
      QString err;
      if (!ensureEntitySelected(args.value(QStringLiteral("entity_id")).toString().trimmed(),
                                err)) {
        return failure(err);
      }
    }
    if (!controller_.duplicateSelection()) {
      return failure(controller_.diagnostic().isEmpty()
                         ? QStringLiteral("Failed to duplicate selection.")
                         : controller_.diagnostic());
    }
    QVariantMap out = mutationMeta();
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  if (action == QStringLiteral("delete")) {
    if (args.contains(QStringLiteral("entity_id"))) {
      QString err;
      if (!ensureEntitySelected(args.value(QStringLiteral("entity_id")).toString().trimmed(),
                                err)) {
        return failure(err);
      }
    }
    if (!controller_.deleteSelection()) {
      return failure(controller_.diagnostic().isEmpty()
                         ? QStringLiteral("Nothing selected to delete.")
                         : controller_.diagnostic());
    }
    QVariantMap out = mutationMeta();
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  return failure(QStringLiteral("Unknown hierarchy action: %1").arg(action));
}

QVariantMap GameChatHost::execSelect(const QVariantMap &args) {
  if (!controller_.hasDocument()) {
    return failure(QStringLiteral("No game document is open."));
  }
  const QString mode = args.value(QStringLiteral("mode")).toString().trimmed();
  if (mode == QStringLiteral("clear")) {
    controller_.clearSelection();
  } else if (mode == QStringLiteral("all")) {
    controller_.selectAll();
  } else if (mode == QStringLiteral("jump")) {
    const QString entityId = args.value(QStringLiteral("entity_id")).toString().trimmed();
    QString sceneId = args.value(QStringLiteral("scene_id")).toString().trimmed();
    if (entityId.isEmpty()) {
      return failure(QStringLiteral("entity_id is required for mode='jump'."));
    }
    if (sceneId.isEmpty()) {
      for (const QVariant &entry : controller_.entities()) {
        const QVariantMap row = entry.toMap();
        if (row.value(QStringLiteral("id")).toString() == entityId) {
          sceneId = row.value(QStringLiteral("sceneId")).toString();
          break;
        }
      }
    }
    if (sceneId.isEmpty()) {
      return failure(QStringLiteral("Entity not found: %1").arg(entityId));
    }
    controller_.jumpToEntity(sceneId, entityId);
  } else if (mode == QStringLiteral("replace") || mode == QStringLiteral("add")) {
    QStringList ids;
    if (args.contains(QStringLiteral("entity_ids")) &&
        args.value(QStringLiteral("entity_ids")).metaType().id() == QMetaType::QVariantList) {
      for (const QVariant &v : args.value(QStringLiteral("entity_ids")).toList()) {
        const QString s = v.toString().trimmed();
        if (!s.isEmpty()) {
          ids.append(s);
        }
      }
    }
    if (ids.isEmpty() && args.contains(QStringLiteral("entity_id"))) {
      const QString s = args.value(QStringLiteral("entity_id")).toString().trimmed();
      if (!s.isEmpty()) {
        ids.append(s);
      }
    }
    if (ids.isEmpty()) {
      return failure(QStringLiteral("Provide entity_id or entity_ids for mode='%1'.").arg(mode));
    }
    if (mode == QStringLiteral("replace")) {
      QString err;
      if (!ensureEntitySelected(ids.first(), err)) {
        return failure(err);
      }
      for (int i = 1; i < ids.size(); ++i) {
        controller_.selectAdditive(ids[i]);
      }
    } else {
      for (const QString &id : ids) {
        controller_.selectAdditive(id);
      }
    }
  } else {
    return failure(QStringLiteral("Unknown select mode: %1").arg(mode));
  }
  return {
      {QStringLiteral("ok"), true},
      {QStringLiteral("game_id"), gameId()},
      {QStringLiteral("activeSceneId"), controller_.activeSceneId()},
      {QStringLiteral("selectedId"), controller_.selectedId()},
      {QStringLiteral("selectedIds"), controller_.selectedIds()},
  };
}

QVariantMap GameChatHost::execInspectEntity(const QVariantMap &args) {
  if (!controller_.hasDocument()) {
    return failure(QStringLiteral("No game document is open."));
  }
  QString err;
  const QString entityId = resolveTargetEntityId(args, err);
  if (!err.isEmpty()) {
    return failure(err);
  }
  if (!ensureEntitySelected(entityId, err)) {
    return failure(err);
  }
  if (args.contains(QStringLiteral("toggle_section"))) {
    const QString section = args.value(QStringLiteral("toggle_section")).toString().trimmed();
    if (!section.isEmpty()) {
      controller_.inspectorModel()->toggleComponentExpanded(section);
    }
  }

  QVariantList inspectorRows;
  auto *insp = controller_.inspectorModel();
  for (int i = 0; i < insp->rowCount(); ++i) {
    const QModelIndex idx = insp->index(i, 0);
    inspectorRows.append(QVariantMap{
        {QStringLiteral("rowKind"), insp->data(idx, InspectorModel::RowKindRole).toInt()},
        {QStringLiteral("componentKey"),
         insp->data(idx, InspectorModel::ComponentKeyRole).toString()},
        {QStringLiteral("displayName"),
         insp->data(idx, InspectorModel::DisplayNameRole).toString()},
        {QStringLiteral("fieldPath"), insp->data(idx, InspectorModel::FieldPathRole).toString()},
        {QStringLiteral("label"), insp->data(idx, InspectorModel::LabelRole).toString()},
        {QStringLiteral("valueKind"), insp->data(idx, InspectorModel::ValueKindRole).toString()},
        {QStringLiteral("expanded"), insp->data(idx, InspectorModel::ExpandedRole).toBool()},
        {QStringLiteral("removable"), insp->data(idx, InspectorModel::RemovableRole).toBool()},
        {QStringLiteral("activeVariant"),
         insp->data(idx, InspectorModel::ActiveVariantRole).toString()},
        {QStringLiteral("variantOptions"),
         insp->data(idx, InspectorModel::VariantOptionsRole).toStringList()},
        {QStringLiteral("enumOptions"),
         insp->data(idx, InspectorModel::EnumOptionsRole).toStringList()},
        {QStringLiteral("readOnly"), insp->data(idx, InspectorModel::ReadOnlyRole).toBool()},
    });
  }

  return {
      {QStringLiteral("ok"), true},
      {QStringLiteral("game_id"), gameId()},
      {QStringLiteral("entityId"), controller_.selectedId()},
      {QStringLiteral("name"), controller_.selectedName()},
      {QStringLiteral("parentId"), controller_.selectedParentId()},
      {QStringLiteral("entity"), parseJsonVariant(controller_.selectedJson())},
      {QStringLiteral("scripts"), controller_.selectedEntityScripts()},
      {QStringLiteral("selectedComponents"), controller_.selectedComponents()},
      {QStringLiteral("addableComponents"), controller_.addableComponents()},
      {QStringLiteral("inspectorRows"), inspectorRows},
  };
}

QVariantMap GameChatHost::execEditEntity(const QVariantMap &args) {
  if (const QVariantMap err = guardWritable(); !err.isEmpty()) {
    return err;
  }
  const QString action = args.value(QStringLiteral("action")).toString().trimmed();
  QString err;
  const QString entityId = resolveTargetEntityId(args, err);
  if (!err.isEmpty()) {
    return failure(err);
  }
  if (!ensureEntitySelected(entityId, err)) {
    return failure(err);
  }

  if (action == QStringLiteral("set_field")) {
    const QString path = args.value(QStringLiteral("path")).toString().trimmed();
    if (path.isEmpty() || !args.contains(QStringLiteral("value"))) {
      return failure(QStringLiteral("path and value are required for action='set_field'."));
    }
    if (!controller_.editEntityField(path, args.value(QStringLiteral("value")))) {
      return failure(controller_.diagnostic().isEmpty()
                         ? QStringLiteral("Failed to edit entity field: %1").arg(path)
                         : controller_.diagnostic());
    }
  } else if (action == QStringLiteral("replace")) {
    const QVariant entityVar = args.value(QStringLiteral("entity"));
    if (entityVar.metaType().id() != QMetaType::QVariantMap) {
      return failure(QStringLiteral("entity object is required for action='replace'."));
    }
    if (!controller_.editEntity(compactJsonString(entityVar))) {
      return failure(controller_.diagnostic().isEmpty() ? QStringLiteral("Failed to replace entity.")
                                                        : controller_.diagnostic());
    }
  } else if (action == QStringLiteral("set_rotation_euler")) {
    double pitch = 0.0;
    double yaw = 0.0;
    double roll = 0.0;
    if (!isFiniteNumber(args.value(QStringLiteral("pitch")), pitch) ||
        !isFiniteNumber(args.value(QStringLiteral("yaw")), yaw) ||
        !isFiniteNumber(args.value(QStringLiteral("roll")), roll)) {
      return failure(QStringLiteral("pitch, yaw, and roll must be finite numbers in degrees."));
    }
    if (!controller_.setEntityRotationEuler(pitch, yaw, roll)) {
      return failure(controller_.diagnostic().isEmpty()
                         ? QStringLiteral("Failed to set Euler rotation.")
                         : controller_.diagnostic());
    }
  } else if (action == QStringLiteral("align_ground")) {
    controller_.alignSelectionToGround();
  } else {
    return failure(QStringLiteral("Unknown edit_entity action: %1").arg(action));
  }

  QVariantMap out = mutationMeta();
  out.insert(QStringLiteral("ok"), true);
  out.insert(QStringLiteral("entity"), parseJsonVariant(controller_.selectedJson()));
  return out;
}

QVariantMap GameChatHost::execEditComponent(const QVariantMap &args) {
  if (const QVariantMap err = guardWritable(); !err.isEmpty()) {
    return err;
  }
  const QString action = args.value(QStringLiteral("action")).toString().trimmed();
  const QString componentKey = args.value(QStringLiteral("component_key")).toString().trimmed();
  if (componentKey.isEmpty()) {
    return failure(QStringLiteral("component_key is required."));
  }
  QString err;
  const QString entityId = resolveTargetEntityId(args, err);
  if (!err.isEmpty()) {
    return failure(err);
  }
  if (!ensureEntitySelected(entityId, err)) {
    return failure(err);
  }

  bool ok = false;
  if (action == QStringLiteral("add")) {
    const QString variant = args.value(QStringLiteral("variant_option")).toString().trimmed();
    const QVariantMap initParams = args.value(QStringLiteral("init_params")).toMap();
    ok = controller_.addComponent(componentKey, variant, initParams);
  } else if (action == QStringLiteral("remove")) {
    ok = controller_.removeComponent(componentKey);
  } else if (action == QStringLiteral("set_field")) {
    const QString fieldPath = args.value(QStringLiteral("field_path")).toString().trimmed();
    if (fieldPath.isEmpty() || !args.contains(QStringLiteral("value"))) {
      return failure(QStringLiteral("field_path and value are required for action='set_field'."));
    }
    ok = controller_.editComponentField(componentKey, fieldPath,
                                        args.value(QStringLiteral("value")));
  } else {
    return failure(QStringLiteral("Unknown edit_component action: %1").arg(action));
  }

  if (!ok) {
    return failure(controller_.diagnostic().isEmpty()
                       ? QStringLiteral("Component operation '%1' failed on '%2'.")
                             .arg(action, componentKey)
                       : controller_.diagnostic());
  }
  QVariantMap out = mutationMeta();
  out.insert(QStringLiteral("ok"), true);
  out.insert(QStringLiteral("entity"), parseJsonVariant(controller_.selectedJson()));
  return out;
}

QVariantMap GameChatHost::execParticles(const QVariantMap &args) {
  if (!controller_.hasDocument()) {
    return failure(QStringLiteral("No game document is open."));
  }
  const QString action = args.value(QStringLiteral("action")).toString().trimmed();
  QString err;
  const QString entityId = resolveTargetEntityId(args, err);
  if (!err.isEmpty()) {
    return failure(err);
  }
  if (!ensureEntitySelected(entityId, err)) {
    return failure(err);
  }

  auto serializeEmitters = [this]() -> QVariantMap {
    auto *m = controller_.particleEmitterModel();
    QVariantList rows;
    for (int i = 0; i < m->rowCount(); ++i) {
      const QModelIndex idx = m->index(i, 0);
      rows.append(QVariantMap{
          {QStringLiteral("emitterId"),
           m->data(idx, ParticleEmitterModel::EmitterIdRole).toString()},
          {QStringLiteral("playOnStart"),
           m->data(idx, ParticleEmitterModel::PlayOnStartRole).toBool()},
          {QStringLiteral("duration"), m->data(idx, ParticleEmitterModel::DurationRole).toDouble()},
          {QStringLiteral("loop"), m->data(idx, ParticleEmitterModel::LoopRole).toBool()},
          {QStringLiteral("rate"), m->data(idx, ParticleEmitterModel::RateRole).toDouble()},
          {QStringLiteral("maxParticles"),
           m->data(idx, ParticleEmitterModel::MaxParticlesRole).toInt()},
          {QStringLiteral("shapeKind"),
           m->data(idx, ParticleEmitterModel::ShapeKindRole).toString()},
          {QStringLiteral("space"), m->data(idx, ParticleEmitterModel::SpaceRole).toString()},
          {QStringLiteral("lifetimeMin"),
           m->data(idx, ParticleEmitterModel::LifetimeMinRole).toDouble()},
          {QStringLiteral("lifetimeMax"),
           m->data(idx, ParticleEmitterModel::LifetimeMaxRole).toDouble()},
          {QStringLiteral("speedMin"), m->data(idx, ParticleEmitterModel::SpeedMinRole).toDouble()},
          {QStringLiteral("speedMax"), m->data(idx, ParticleEmitterModel::SpeedMaxRole).toDouble()},
          {QStringLiteral("sizeMin"), m->data(idx, ParticleEmitterModel::SizeMinRole).toDouble()},
          {QStringLiteral("sizeMax"), m->data(idx, ParticleEmitterModel::SizeMaxRole).toDouble()},
          {QStringLiteral("color"), m->data(idx, ParticleEmitterModel::ColorRole).toString()},
          {QStringLiteral("opacity"), m->data(idx, ParticleEmitterModel::OpacityRole).toDouble()},
          {QStringLiteral("gravityX"), m->data(idx, ParticleEmitterModel::GravityXRole).toDouble()},
          {QStringLiteral("gravityY"), m->data(idx, ParticleEmitterModel::GravityYRole).toDouble()},
          {QStringLiteral("gravityZ"), m->data(idx, ParticleEmitterModel::GravityZRole).toDouble()},
          {QStringLiteral("drag"), m->data(idx, ParticleEmitterModel::DragRole).toDouble()},
          {QStringLiteral("blend"), m->data(idx, ParticleEmitterModel::BlendRole).toString()},
          {QStringLiteral("unlit"), m->data(idx, ParticleEmitterModel::UnlitRole).toBool()},
      });
    }
    return {
        {QStringLiteral("entityId"), controller_.selectedId()},
        {QStringLiteral("hasParticlesComponent"), m->hasParticlesComponent()},
        {QStringLiteral("emitters"), rows},
    };
  };

  if (action == QStringLiteral("get")) {
    QVariantMap out = serializeEmitters();
    out.insert(QStringLiteral("ok"), true);
    out.insert(QStringLiteral("game_id"), gameId());
    return out;
  }
  if (const QVariantMap wErr = guardWritable(); !wErr.isEmpty()) {
    return wErr;
  }
  bool ok = false;
  if (action == QStringLiteral("add_emitter")) {
    const QString preset = args.value(QStringLiteral("preset")).toString().trimmed();
    ok = controller_.addParticleEmitter(preset.isEmpty() ? QStringLiteral("sparks") : preset);
  } else if (action == QStringLiteral("remove_emitter")) {
    const QString emitterId = args.value(QStringLiteral("emitter_id")).toString().trimmed();
    if (emitterId.isEmpty()) {
      return failure(QStringLiteral("emitter_id is required for action='remove_emitter'."));
    }
    ok = controller_.removeParticleEmitter(emitterId);
  } else if (action == QStringLiteral("apply_preset")) {
    const QString emitterId = args.value(QStringLiteral("emitter_id")).toString().trimmed();
    const QString preset = args.value(QStringLiteral("preset")).toString().trimmed();
    if (emitterId.isEmpty() || preset.isEmpty()) {
      return failure(
          QStringLiteral("emitter_id and preset are required for action='apply_preset'."));
    }
    ok = controller_.applyParticlePreset(emitterId, preset);
  } else if (action == QStringLiteral("set_field")) {
    const QString emitterId = args.value(QStringLiteral("emitter_id")).toString().trimmed();
    const QString field = args.value(QStringLiteral("field")).toString().trimmed();
    if (emitterId.isEmpty() || field.isEmpty() || !args.contains(QStringLiteral("value"))) {
      return failure(
          QStringLiteral("emitter_id, field, and value are required for action='set_field'."));
    }
    ok = controller_.editParticleEmitterField(emitterId, field,
                                              args.value(QStringLiteral("value")));
  } else {
    return failure(QStringLiteral("Unknown particles action: %1").arg(action));
  }
  if (!ok) {
    return failure(controller_.diagnostic().isEmpty()
                       ? QStringLiteral("Particle operation '%1' failed.").arg(action)
                       : controller_.diagnostic());
  }
  QVariantMap out = mutationMeta();
  out.insert(QStringLiteral("ok"), true);
  out.insert(QStringLiteral("particles"), serializeEmitters());
  return out;
}

QVariantMap GameChatHost::execAnimationGraph(const QVariantMap &args) {
  if (!controller_.hasDocument()) {
    return failure(QStringLiteral("No game document is open."));
  }
  const QString action = args.value(QStringLiteral("action")).toString().trimmed();
  QString err;
  const QString entityId =
      resolveTargetEntityId(args, err, /*requireSelectionIfOmitted=*/action != QStringLiteral("get"));
  if (!err.isEmpty()) {
    return failure(err);
  }
  if (!entityId.isEmpty() && !ensureEntitySelected(entityId, err)) {
    return failure(err);
  }

  auto serializeGraph = [this]() -> QVariantMap {
    auto *m = controller_.animationGraphModel();
    QVariantList states;
    for (int i = 0; i < m->rowCount(); ++i) {
      const QModelIndex idx = m->index(i, 0);
      states.append(QVariantMap{
          {QStringLiteral("stateName"),
           m->data(idx, AnimationGraphModel::StateNameRole).toString()},
          {QStringLiteral("clipName"), m->data(idx, AnimationGraphModel::ClipNameRole).toString()},
          {QStringLiteral("isInitial"), m->data(idx, AnimationGraphModel::IsInitialRole).toBool()},
          {QStringLiteral("isLiveActive"),
           m->data(idx, AnimationGraphModel::IsLiveActiveRole).toBool()},
          {QStringLiteral("nodeX"), m->data(idx, AnimationGraphModel::NodeXRole).toDouble()},
          {QStringLiteral("nodeY"), m->data(idx, AnimationGraphModel::NodeYRole).toDouble()},
      });
    }
    return {
        {QStringLiteral("hasAnimator3D"), m->hasAnimator3D()},
        {QStringLiteral("targetEntityId"), m->targetEntityId()},
        {QStringLiteral("initialClip"), m->initialClip()},
        {QStringLiteral("playbackRate"), m->playbackRate()},
        {QStringLiteral("loop"), m->loop()},
        {QStringLiteral("liveClipName"), m->liveClipName()},
        {QStringLiteral("animatedEntityIds"), m->animatedEntityIds()},
        {QStringLiteral("states"), states},
    };
  };

  if (action == QStringLiteral("get")) {
    QVariantMap out = serializeGraph();
    out.insert(QStringLiteral("ok"), true);
    out.insert(QStringLiteral("game_id"), gameId());
    return out;
  }
  if (const QVariantMap wErr = guardWritable(); !wErr.isEmpty()) {
    return wErr;
  }
  bool ok = false;
  if (action == QStringLiteral("ensure")) {
    ok = controller_.ensureAnimator3D(entityId);
  } else if (action == QStringLiteral("add_state")) {
    const QString stateName = args.value(QStringLiteral("state_name")).toString().trimmed();
    const QString clipName = args.value(QStringLiteral("gltf_clip_name")).toString().trimmed();
    if (stateName.isEmpty() || clipName.isEmpty()) {
      return failure(QStringLiteral("state_name and gltf_clip_name are required."));
    }
    ok = controller_.addAnimationState(stateName, clipName);
  } else if (action == QStringLiteral("update_state")) {
    const QString stateName = args.value(QStringLiteral("state_name")).toString().trimmed();
    const QString newStateName =
        args.value(QStringLiteral("new_state_name")).toString().trimmed().isEmpty()
            ? stateName
            : args.value(QStringLiteral("new_state_name")).toString().trimmed();
    const QString clipName = args.value(QStringLiteral("gltf_clip_name")).toString().trimmed();
    if (stateName.isEmpty() || clipName.isEmpty()) {
      return failure(QStringLiteral("state_name and gltf_clip_name are required."));
    }
    ok = controller_.updateAnimationState(stateName, newStateName, clipName);
  } else if (action == QStringLiteral("remove_state")) {
    const QString stateName = args.value(QStringLiteral("state_name")).toString().trimmed();
    if (stateName.isEmpty()) {
      return failure(QStringLiteral("state_name is required."));
    }
    ok = controller_.removeAnimationState(stateName);
  } else if (action == QStringLiteral("set_settings")) {
    bool any = false;
    ok = true;
    if (args.contains(QStringLiteral("initial_clip"))) {
      any = true;
      ok = ok && controller_.setAnimatorInitialClip(
                     args.value(QStringLiteral("initial_clip")).toString().trimmed());
    }
    if (args.contains(QStringLiteral("playback_rate"))) {
      double rate = 1.0;
      if (!isFiniteNumber(args.value(QStringLiteral("playback_rate")), rate)) {
        return failure(QStringLiteral("playback_rate must be a finite number."));
      }
      any = true;
      ok = ok && controller_.setAnimatorPlaybackRate(rate);
    }
    if (args.contains(QStringLiteral("loop"))) {
      if (!isBool(args.value(QStringLiteral("loop")))) {
        return failure(QStringLiteral("loop must be a boolean."));
      }
      any = true;
      ok = ok && controller_.setAnimatorLoop(args.value(QStringLiteral("loop")).toBool());
    }
    if (!any) {
      return failure(QStringLiteral("Provide initial_clip, playback_rate, or loop."));
    }
  } else {
    return failure(QStringLiteral("Unknown animation_graph action: %1").arg(action));
  }
  if (!ok) {
    return failure(controller_.diagnostic().isEmpty()
                       ? QStringLiteral("Animation graph operation '%1' failed.").arg(action)
                       : controller_.diagnostic());
  }
  QVariantMap out = mutationMeta();
  out.insert(QStringLiteral("ok"), true);
  out.insert(QStringLiteral("animationGraph"), serializeGraph());
  return out;
}

QVariantMap GameChatHost::execScript(const QVariantMap &args) {
  if (!controller_.hasDocument()) {
    return failure(QStringLiteral("No game document is open."));
  }
  const QString action = args.value(QStringLiteral("action")).toString().trimmed();
  if (action == QStringLiteral("list")) {
    return {
        {QStringLiteral("ok"), true},
        {QStringLiteral("game_id"), gameId()},
        {QStringLiteral("scripts"),
         serializeScripts(args.value(QStringLiteral("include_source")).toBool())},
    };
  }
  if (action == QStringLiteral("get")) {
    const QString scriptId = args.value(QStringLiteral("script_id")).toString().trimmed();
    if (scriptId.isEmpty()) {
      return failure(QStringLiteral("script_id is required for action='get'."));
    }
    const int row = controller_.scriptListModel()->rowForScript(scriptId);
    if (row < 0) {
      return failure(QStringLiteral("Script not found: %1").arg(scriptId));
    }
    return {
        {QStringLiteral("ok"), true},
        {QStringLiteral("game_id"), gameId()},
        {QStringLiteral("scriptId"), scriptId},
        {QStringLiteral("language"), controller_.scriptListModel()->languageForScript(scriptId)},
        {QStringLiteral("source"), controller_.source(scriptId)},
    };
  }
  if (action == QStringLiteral("open_in_panel")) {
    const QString scriptId = args.value(QStringLiteral("script_id")).toString().trimmed();
    if (scriptId.isEmpty()) {
      return failure(QStringLiteral("script_id is required for action='open_in_panel'."));
    }
    QObject *shell = controller_.shellRoot();
    if (!shell) {
      return failure(QStringLiteral("Editor shell UI is not attached."));
    }
    QMetaObject::invokeMethod(shell, "openScriptInPanel", Qt::DirectConnection,
                              Q_ARG(QString, scriptId));
    return {{QStringLiteral("ok"), true}, {QStringLiteral("scriptId"), scriptId}};
  }
  if (const QVariantMap wErr = guardWritable(); !wErr.isEmpty()) {
    return wErr;
  }
  const QString scriptId = args.value(QStringLiteral("script_id")).toString().trimmed();
  const QString lang = args.value(QStringLiteral("language")).toString().trimmed().isEmpty()
                           ? QStringLiteral("luau")
                           : args.value(QStringLiteral("language")).toString().trimmed();

  bool ok = false;
  if (action == QStringLiteral("create")) {
    if (scriptId.isEmpty()) {
      return failure(QStringLiteral("script_id is required for action='create'."));
    }
    const QString src = args.value(QStringLiteral("source")).toString();
    ok = controller_.createScript(scriptId, src, lang);
  } else if (action == QStringLiteral("edit")) {
    if (scriptId.isEmpty() || !isString(args.value(QStringLiteral("source")))) {
      return failure(QStringLiteral("script_id and source are required for action='edit'."));
    }
    ok = controller_.editScript(scriptId, args.value(QStringLiteral("source")).toString(), lang);
  } else if (action == QStringLiteral("delete")) {
    if (scriptId.isEmpty()) {
      return failure(QStringLiteral("script_id is required for action='delete'."));
    }
    ok = controller_.deleteScript(scriptId);
  } else if (action == QStringLiteral("attach") || action == QStringLiteral("detach")) {
    QString err;
    const QString entityId = resolveTargetEntityId(args, err);
    if (!err.isEmpty()) {
      return failure(err);
    }
    if (scriptId.isEmpty()) {
      return failure(QStringLiteral("script_id is required for action='%1'.").arg(action));
    }
    ok = action == QStringLiteral("attach") ? controller_.addBehaviorScript(entityId, scriptId)
                                            : controller_.removeBehaviorScript(entityId, scriptId);
  } else if (action == QStringLiteral("reorder")) {
    QString err;
    const QString entityId = resolveTargetEntityId(args, err);
    if (!err.isEmpty()) {
      return failure(err);
    }
    int fromIdx = -1;
    int toIdx = -1;
    if (!isIntInRange(args.value(QStringLiteral("from_index")), 0, 1024, fromIdx) ||
        !isIntInRange(args.value(QStringLiteral("to_index")), 0, 1024, toIdx)) {
      return failure(QStringLiteral("from_index and to_index must be non-negative integers."));
    }
    ok = controller_.moveBehaviorScript(entityId, fromIdx, toIdx);
  } else {
    return failure(QStringLiteral("Unknown script action: %1").arg(action));
  }

  if (!ok) {
    return failure(controller_.diagnostic().isEmpty()
                       ? QStringLiteral("Script operation '%1' failed.").arg(action)
                       : controller_.diagnostic());
  }
  QVariantMap out = mutationMeta();
  out.insert(QStringLiteral("ok"), true);
  if (!scriptId.isEmpty()) {
    out.insert(QStringLiteral("scriptId"), scriptId);
  }
  out.insert(QStringLiteral("selectedEntityScripts"), controller_.selectedEntityScripts());
  return out;
}

QVariantMap GameChatHost::execScriptDiagnostic(const QVariantMap &args, const QString &callId) {
  if (!controller_.hasDocument()) {
    return failure(QStringLiteral("No game document is open."));
  }
  const QString action = args.value(QStringLiteral("action")).toString().trimmed();
  auto statusMap = [this]() -> QVariantMap {
    return {
        {QStringLiteral("ok"), true},
        {QStringLiteral("game_id"), gameId()},
        {QStringLiteral("running"), controller_.scriptDiagnosticRunning()},
        {QStringLiteral("summary"), controller_.scriptDiagnosticSummary()},
        {QStringLiteral("error"), controller_.scriptDiagnosticError()},
    };
  };
  if (action == QStringLiteral("status")) {
    return statusMap();
  }
  if (action == QStringLiteral("cancel")) {
    controller_.cancelScriptDiagnostic();
    return statusMap();
  }
  if (action == QStringLiteral("run")) {
    int seconds = 10;
    if (args.contains(QStringLiteral("seconds")) &&
        !isIntInRange(args.value(QStringLiteral("seconds")), 1, 30, seconds)) {
      return failure(QStringLiteral("seconds must be an integer between 1 and 30."));
    }
    if (!controller_.runScriptDiagnostic(seconds)) {
      return failure(controller_.diagnostic().isEmpty()
                         ? QStringLiteral("Failed to launch isolated script diagnostic.")
                         : controller_.diagnostic());
    }
    const bool wait = args.value(QStringLiteral("wait")).toBool();
    if (wait && !callId.isEmpty() && controller_.scriptDiagnosticRunning()) {
      pendingDiagnostics_.push_back(PendingDiagnosticWait{
          .callId = callId,
          .generation = controller_.documentGeneration(),
      });
      return {{QStringLiteral("ok"), true}, {QStringLiteral("deferred"), true}};
    }
    return statusMap();
  }
  return failure(QStringLiteral("Unknown script_diagnostic action: %1").arg(action));
}

QVariantMap GameChatHost::execAssets(const QVariantMap &args) {
  if (!controller_.hasDocument()) {
    return failure(QStringLiteral("No game document is open."));
  }
  const QString action = args.value(QStringLiteral("action")).toString().trimmed();
  if (action == QStringLiteral("list")) {
    const QString tab = args.contains(QStringLiteral("tab"))
                            ? args.value(QStringLiteral("tab")).toString().trimmed()
                            : QStringLiteral("assets");
    const QString kindFilter = args.contains(QStringLiteral("kind_filter"))
                                   ? args.value(QStringLiteral("kind_filter")).toString()
                                   : QString();
    const QString searchText = args.contains(QStringLiteral("search_text"))
                                   ? args.value(QStringLiteral("search_text")).toString()
                                   : QString();
    auto *m = controller_.assetBrowserModel();
    return {
        {QStringLiteral("ok"), true},
        {QStringLiteral("game_id"), gameId()},
        {QStringLiteral("tab"), tab},
        {QStringLiteral("assetsCount"), m->assetsCount()},
        {QStringLiteral("prefabsCount"), m->prefabsCount()},
        {QStringLiteral("scenesCount"), m->scenesCount()},
        {QStringLiteral("items"), serializeAssets(tab, kindFilter, searchText)},
    };
  }
  if (action == QStringLiteral("set_filter")) {
    auto *m = controller_.assetBrowserModel();
    if (args.contains(QStringLiteral("tab"))) {
      m->setActiveTab(args.value(QStringLiteral("tab")).toString().trimmed());
    }
    if (args.contains(QStringLiteral("kind_filter"))) {
      m->setKindFilter(args.value(QStringLiteral("kind_filter")).toString());
    }
    if (args.contains(QStringLiteral("search_text"))) {
      m->setSearchText(args.value(QStringLiteral("search_text")).toString());
    }
    return {
        {QStringLiteral("ok"), true},
        {QStringLiteral("activeTab"), m->activeTab()},
        {QStringLiteral("kindFilter"), m->kindFilter()},
        {QStringLiteral("searchText"), m->searchText()},
        {QStringLiteral("count"), m->count()},
    };
  }
  if (const QVariantMap wErr = guardWritable(); !wErr.isEmpty()) {
    return wErr;
  }
  if (action == QStringLiteral("upsert")) {
    const QVariant assetVar = args.value(QStringLiteral("asset"));
    if (assetVar.metaType().id() != QMetaType::QVariantMap) {
      return failure(QStringLiteral("asset object is required for action='upsert'."));
    }
    const QVariantList ops{QVariantMap{{QStringLiteral("kind"), QStringLiteral("setAsset")},
                                       {QStringLiteral("asset"), assetVar}}};
    if (!controller_.transact(compactJsonString(ops), controller_.revision())) {
      return failure(controller_.diagnostic().isEmpty() ? QStringLiteral("Failed to upsert asset.")
                                                        : controller_.diagnostic());
    }
    QVariantMap out = mutationMeta();
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  if (action == QStringLiteral("remove")) {
    const QString assetId = args.value(QStringLiteral("asset_id")).toString().trimmed();
    if (assetId.isEmpty()) {
      return failure(QStringLiteral("asset_id is required for action='remove'."));
    }
    const QVariantList ops{QVariantMap{{QStringLiteral("kind"), QStringLiteral("removeAsset")},
                                       {QStringLiteral("assetId"), assetId}}};
    if (!controller_.transact(compactJsonString(ops), controller_.revision())) {
      return failure(controller_.diagnostic().isEmpty() ? QStringLiteral("Failed to remove asset.")
                                                        : controller_.diagnostic());
    }
    QVariantMap out = mutationMeta();
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  return failure(QStringLiteral("Unknown assets action: %1").arg(action));
}

QVariantMap GameChatHost::execPlay(const QVariantMap &args) {
  if (!controller_.hasDocument()) {
    return failure(QStringLiteral("No game document is open."));
  }
  const QString action = args.value(QStringLiteral("action")).toString().trimmed();
  auto statusMap = [this]() -> QVariantMap {
    return {
        {QStringLiteral("ok"), true},
        {QStringLiteral("game_id"), gameId()},
        {QStringLiteral("playing"), controller_.playing()},
        {QStringLiteral("paused"), controller_.paused()},
        {QStringLiteral("currentTick"), controller_.currentTick()},
        {QStringLiteral("currentScore"), controller_.currentScore()},
        {QStringLiteral("pausedRuntimeSummary"), controller_.pausedRuntimeSummary()},
        {QStringLiteral("needsPlayRestart"), controller_.needsPlayRestart()},
        {QStringLiteral("renderBackend"), controller_.renderBackend()},
        {QStringLiteral("renderCpuMs"), controller_.renderCpuMs()},
        {QStringLiteral("gpuFrameMs"), controller_.gpuFrameMs()},
        {QStringLiteral("externalPlayerAvailable"), controller_.externalPlayerAvailable()},
    };
  };

  if (action == QStringLiteral("status")) {
    return statusMap();
  }
  if (action == QStringLiteral("start")) {
    if (!controller_.start()) {
      return failure(controller_.diagnostic().isEmpty() ? QStringLiteral("Failed to start play.")
                                                        : controller_.diagnostic());
    }
    return statusMap();
  }
  if (action == QStringLiteral("stop")) {
    controller_.stop();
    return statusMap();
  }
  if (action == QStringLiteral("pause")) {
    controller_.pause();
    return statusMap();
  }
  if (action == QStringLiteral("resume")) {
    if (!controller_.resumePlay()) {
      return failure(controller_.diagnostic().isEmpty() ? QStringLiteral("Failed to resume play.")
                                                        : controller_.diagnostic());
    }
    return statusMap();
  }
  if (action == QStringLiteral("toggle")) {
    if (!controller_.togglePlayPause()) {
      return failure(controller_.diagnostic().isEmpty()
                         ? QStringLiteral("Failed to toggle play/pause.")
                         : controller_.diagnostic());
    }
    return statusMap();
  }
  if (action == QStringLiteral("restart")) {
    if (!controller_.restartPlay()) {
      return failure(controller_.diagnostic().isEmpty() ? QStringLiteral("Failed to restart play.")
                                                        : controller_.diagnostic());
    }
    return statusMap();
  }
  if (action == QStringLiteral("step")) {
    int ticks = 1;
    if (args.contains(QStringLiteral("ticks")) &&
        !isIntInRange(args.value(QStringLiteral("ticks")), 1, kMaxStepTicks, ticks)) {
      return failure(QStringLiteral("ticks must be an integer between 1 and 600."));
    }
    if (!controller_.playing()) {
      if (!controller_.start()) {
        return failure(controller_.diagnostic().isEmpty()
                           ? QStringLiteral("Failed to start play session for step.")
                           : controller_.diagnostic());
      }
      controller_.pause();
    }
    QStringList held;
    if (args.contains(QStringLiteral("held_actions")) &&
        args.value(QStringLiteral("held_actions")).metaType().id() == QMetaType::QVariantList) {
      for (const QVariant &v : args.value(QStringLiteral("held_actions")).toList()) {
        const QString act = v.toString().trimmed();
        if (!act.isEmpty()) {
          held.append(act);
          controller_.setAction(act, true);
        }
      }
    }
    int stepped = 0;
    for (int i = 0; i < ticks; ++i) {
      if (!controller_.step()) {
        for (const QString &act : held) {
          controller_.setAction(act, false);
        }
        return failure(controller_.diagnostic().isEmpty() ? QStringLiteral("Step failed.")
                                                          : controller_.diagnostic());
      }
      ++stepped;
    }
    for (const QString &act : held) {
      controller_.setAction(act, false);
    }
    QVariantMap out = statusMap();
    out.insert(QStringLiteral("steppedTicks"), stepped);
    return out;
  }
  if (action == QStringLiteral("set_action")) {
    const QString inputAction = args.value(QStringLiteral("input_action")).toString().trimmed();
    if (inputAction.isEmpty() || !isBool(args.value(QStringLiteral("active")))) {
      return failure(QStringLiteral("input_action and active (boolean) are required."));
    }
    controller_.setAction(inputAction, args.value(QStringLiteral("active")).toBool());
    return statusMap();
  }
  if (action == QStringLiteral("clear_inputs")) {
    controller_.clearPlayInputs();
    return statusMap();
  }
  if (action == QStringLiteral("save_state")) {
    if (!controller_.savePlayState()) {
      return failure(controller_.diagnostic().isEmpty()
                         ? QStringLiteral("Failed to save play state.")
                         : controller_.diagnostic());
    }
    return statusMap();
  }
  if (action == QStringLiteral("load_state")) {
    if (!controller_.loadPlayState()) {
      return failure(controller_.diagnostic().isEmpty()
                         ? QStringLiteral("Failed to load play state.")
                         : controller_.diagnostic());
    }
    return statusMap();
  }
  if (action == QStringLiteral("apply_simulation")) {
    if (!controller_.applySimulation()) {
      return failure(controller_.diagnostic().isEmpty()
                         ? QStringLiteral("Failed to apply simulation state.")
                         : controller_.diagnostic());
    }
    QVariantMap out = mutationMeta();
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  if (action == QStringLiteral("launch_external_player")) {
    if (!controller_.launchExternalPlayer()) {
      return failure(controller_.diagnostic().isEmpty()
                         ? QStringLiteral("Failed to launch external game player.")
                         : controller_.diagnostic());
    }
    return statusMap();
  }
  return failure(QStringLiteral("Unknown play action: %1").arg(action));
}

QVariantMap GameChatHost::execViewport(const QVariantMap &args, const QString &callId) {
  if (!controller_.hasDocument()) {
    return failure(QStringLiteral("No game document is open."));
  }
  const QString action = args.value(QStringLiteral("action")).toString().trimmed();
  if (action == QStringLiteral("get")) {
    QVariantMap out = serializeViewportState();
    out.insert(QStringLiteral("ok"), true);
    out.insert(QStringLiteral("game_id"), gameId());
    return out;
  }
  if (action == QStringLiteral("set_settings")) {
    if (args.contains(QStringLiteral("transform_tool"))) {
      controller_.setTransformTool(args.value(QStringLiteral("transform_tool")).toString());
    }
    if (args.contains(QStringLiteral("coordinate_space"))) {
      controller_.setCoordinateSpace(args.value(QStringLiteral("coordinate_space")).toString());
    }
    if (args.contains(QStringLiteral("snap_enabled"))) {
      controller_.setSnapEnabled(args.value(QStringLiteral("snap_enabled")).toBool());
    }
    if (args.contains(QStringLiteral("snap_move"))) {
      double v = 0.0;
      if (!isFiniteNumber(args.value(QStringLiteral("snap_move")), v)) {
        return failure(QStringLiteral("snap_move must be a finite number."));
      }
      controller_.setSnapMove(v);
    }
    if (args.contains(QStringLiteral("snap_rotate"))) {
      double v = 0.0;
      if (!isFiniteNumber(args.value(QStringLiteral("snap_rotate")), v)) {
        return failure(QStringLiteral("snap_rotate must be a finite number."));
      }
      controller_.setSnapRotate(v);
    }
    if (args.contains(QStringLiteral("snap_scale"))) {
      double v = 0.0;
      if (!isFiniteNumber(args.value(QStringLiteral("snap_scale")), v)) {
        return failure(QStringLiteral("snap_scale must be a finite number."));
      }
      controller_.setSnapScale(v);
    }
    if (args.contains(QStringLiteral("pivot_mode"))) {
      controller_.setPivotMode(args.value(QStringLiteral("pivot_mode")).toString());
    }
    if (args.contains(QStringLiteral("fly_camera"))) {
      controller_.setFlyCamera(args.value(QStringLiteral("fly_camera")).toBool());
    }
    if (args.contains(QStringLiteral("orthographic"))) {
      controller_.setOrthographic(args.value(QStringLiteral("orthographic")).toBool());
    }
    QVariantMap out = serializeViewportState();
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  if (action == QStringLiteral("set_overlays")) {
    int mask = controller_.overlaysMask();
    if (args.contains(QStringLiteral("mask"))) {
      int m = 0;
      if (!isIntInRange(args.value(QStringLiteral("mask")), 0, 63, m)) {
        return failure(QStringLiteral("mask must be an integer between 0 and 63."));
      }
      mask = m;
    }
    auto setBit = [&](const QString &key, EditorOverlayBits bit) {
      if (args.contains(key)) {
        if (args.value(key).toBool()) {
          mask |= static_cast<int>(bit);
        } else {
          mask &= ~static_cast<int>(bit);
        }
      }
    };
    setBit(QStringLiteral("grid"), OverlayGrid);
    setBit(QStringLiteral("colliders"), OverlayColliders);
    setBit(QStringLiteral("lights"), OverlayLights);
    setBit(QStringLiteral("cameras"), OverlayCameras);
    setBit(QStringLiteral("selection"), OverlaySelection);
    setBit(QStringLiteral("gizmo"), OverlayGizmo);
    controller_.setOverlaysMask(mask);
    QVariantMap out = serializeViewportState();
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  if (action == QStringLiteral("frame_selection")) {
    controller_.frameSelection();
    QVariantMap out = serializeViewportState();
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  if (action == QStringLiteral("camera_preset")) {
    const QString preset = args.value(QStringLiteral("preset")).toString().trimmed();
    if (preset.isEmpty()) {
      return failure(QStringLiteral("preset is required for action='camera_preset'."));
    }
    controller_.setCameraPreset(preset);
    QVariantMap out = serializeViewportState();
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  if (action == QStringLiteral("navigate")) {
    double x = 0.0;
    double y = 0.0;
    double z = 0.0;
    if (args.contains(QStringLiteral("x")) &&
        !isFiniteNumber(args.value(QStringLiteral("x")), x)) {
      return failure(QStringLiteral("x must be finite."));
    }
    if (args.contains(QStringLiteral("y")) &&
        !isFiniteNumber(args.value(QStringLiteral("y")), y)) {
      return failure(QStringLiteral("y must be finite."));
    }
    if (args.contains(QStringLiteral("z")) &&
        !isFiniteNumber(args.value(QStringLiteral("z")), z)) {
      return failure(QStringLiteral("z must be finite."));
    }
    controller_.navigateCamera(x, y, z);
    QVariantMap out = serializeViewportState();
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  if (action == QStringLiteral("pan")) {
    double dx = 0.0;
    double dy = 0.0;
    if (!isFiniteNumber(args.value(QStringLiteral("dx")), dx) ||
        !isFiniteNumber(args.value(QStringLiteral("dy")), dy)) {
      return failure(QStringLiteral("dx and dy must be finite numbers."));
    }
    const double w =
        (controller_.viewport() && controller_.viewport()->width() > 0.0)
            ? controller_.viewport()->width()
            : static_cast<double>(std::max(1, controller_.documentWidth()));
    const double h =
        (controller_.viewport() && controller_.viewport()->height() > 0.0)
            ? controller_.viewport()->height()
            : static_cast<double>(std::max(1, controller_.documentHeight()));
    controller_.panViewport(dx, dy, w, h);
    QVariantMap out = serializeViewportState();
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  if (action == QStringLiteral("zoom")) {
    double delta = 0.0;
    if (!isFiniteNumber(args.value(QStringLiteral("zoom_delta")), delta)) {
      return failure(QStringLiteral("zoom_delta must be a finite number."));
    }
    controller_.zoomViewport(delta);
    QVariantMap out = serializeViewportState();
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  if (action == QStringLiteral("pick")) {
    double x = 0.0;
    double y = 0.0;
    if (!isFiniteNumber(args.value(QStringLiteral("x")), x) ||
        !isFiniteNumber(args.value(QStringLiteral("y")), y)) {
      return failure(QStringLiteral("x and y must be finite numbers."));
    }
    const bool additive = args.value(QStringLiteral("additive")).toBool();
    const quint64 reqId = controller_.pickViewportAsync(x, y, additive);
    if (reqId != 0 && !callId.isEmpty()) {
      pendingPicks_.emplace(reqId, PendingPickWait{
                                       .callId = callId,
                                       .generation = controller_.documentGeneration(),
                                   });
      return {{QStringLiteral("ok"), true}, {QStringLiteral("deferred"), true}};
    }
    return {
        {QStringLiteral("ok"), true},
        {QStringLiteral("selectedId"), controller_.selectedId()},
        {QStringLiteral("selectedIds"), controller_.selectedIds()},
    };
  }
  if (action == QStringLiteral("hit_test_gizmo")) {
    double x = 0.0;
    double y = 0.0;
    if (!isFiniteNumber(args.value(QStringLiteral("x")), x) ||
        !isFiniteNumber(args.value(QStringLiteral("y")), y)) {
      return failure(QStringLiteral("x and y must be finite numbers."));
    }
    auto *vp = controller_.viewport();
    if (!vp) {
      return failure(QStringLiteral("Viewport is not attached."));
    }
    const int axis = vp->hitTestGizmoAxis(static_cast<float>(x), static_cast<float>(y));
    return {{QStringLiteral("ok"), true}, {QStringLiteral("axis"), axis}};
  }
  if (action == QStringLiteral("cancel_drag")) {
    if (QObject *shell = controller_.shellRoot()) {
      QMetaObject::invokeMethod(shell, "cancelActiveViewportDrag", Qt::DirectConnection);
    } else {
      controller_.cancelDrag();
      controller_.setActiveDragAxis(0);
    }
    QVariantMap out = serializeViewportState();
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  return failure(QStringLiteral("Unknown viewport action: %1").arg(action));
}

QVariantMap GameChatHost::captureViewportNow(const QString &target, int width,
                                             bool restoreOverlays, int savedOverlaysMask) {
  const QImage fullImage = controller_.grabEditorWindowImage();
  if (restoreOverlays) {
    controller_.setOverlaysMask(savedOverlaysMask);
  }
  if (fullImage.isNull()) {
    return failure(QStringLiteral(
        "Viewport capture failed: no active render window or offscreen grabber is attached."));
  }

  QImage captured = fullImage;
  if (target == QStringLiteral("viewport")) {
    if (auto *vp = controller_.viewport(); vp && vp->window() && vp->width() > 0.0 &&
                                           vp->height() > 0.0 && vp->window()->width() > 0 &&
                                           vp->window()->height() > 0) {
      const QPointF topLeft = vp->mapToScene(QPointF(0.0, 0.0));
      const QPointF bottomRight = vp->mapToScene(QPointF(vp->width(), vp->height()));
      const double scaleX =
          static_cast<double>(fullImage.width()) / static_cast<double>(vp->window()->width());
      const double scaleY =
          static_cast<double>(fullImage.height()) / static_cast<double>(vp->window()->height());
      const QRect rawRect(static_cast<int>(std::floor(topLeft.x() * scaleX)),
                          static_cast<int>(std::floor(topLeft.y() * scaleY)),
                          static_cast<int>(std::ceil((bottomRight.x() - topLeft.x()) * scaleX)),
                          static_cast<int>(std::ceil((bottomRight.y() - topLeft.y()) * scaleY)));
      const QRect bounded = rawRect.intersected(fullImage.rect());
      if (bounded.width() > 0 && bounded.height() > 0) {
        captured = fullImage.copy(bounded);
      }
    }
  }

  const QSize targetBox(std::min(width, captured.width()), kMaxCaptureHeight);
  const QImage scaled =
      captured.scaled(targetBox, Qt::KeepAspectRatio, Qt::SmoothTransformation)
          .convertToFormat(QImage::Format_RGB888);

  QByteArray bytes;
  QBuffer buffer(&bytes);
  buffer.open(QIODevice::WriteOnly);
  if (!scaled.save(&buffer, "JPEG", kCaptureJpegQuality) || bytes.isEmpty()) {
    return failure(QStringLiteral("Failed to encode viewport image."));
  }

  const QString dataUrl =
      QStringLiteral("data:image/jpeg;base64,") + QString::fromLatin1(bytes.toBase64());
  return {
      {QStringLiteral("ok"), true},
      {QStringLiteral("game_id"), gameId()},
      {QStringLiteral("target"), target},
      {QStringLiteral("width"), scaled.width()},
      {QStringLiteral("height"), scaled.height()},
      {QStringLiteral("activeSceneId"), controller_.activeSceneId()},
      {QStringLiteral("playing"), controller_.playing()},
      {QStringLiteral("currentTick"), controller_.currentTick()},
      {QStringLiteral("image_content"),
       QVariantMap{{QStringLiteral("uri"), dataUrl},
                   {QStringLiteral("mimeType"), QStringLiteral("image/jpeg")}}},
      {QStringLiteral("note"),
       QStringLiteral("Captured %1 (%2x%3) for scene '%4'.")
           .arg(target)
           .arg(scaled.width())
           .arg(scaled.height())
           .arg(controller_.activeSceneId())},
  };
}

QVariantMap GameChatHost::execCaptureViewport(const QVariantMap &args, const QString &callId) {
  if (!controller_.hasDocument()) {
    return failure(QStringLiteral("No game document is open."));
  }
  const QString target = args.contains(QStringLiteral("target"))
                             ? args.value(QStringLiteral("target")).toString().trimmed()
                             : QStringLiteral("viewport");
  if (target != QStringLiteral("viewport") && target != QStringLiteral("window")) {
    return failure(QStringLiteral("target must be 'viewport' or 'window'."));
  }
  int width = kDefaultCaptureWidth;
  if (args.contains(QStringLiteral("width")) &&
      !isIntInRange(args.value(QStringLiteral("width")), kMinCaptureWidth, kMaxCaptureWidth,
                    width)) {
    return failure(QStringLiteral("width must be an integer between %1 and %2.")
                       .arg(kMinCaptureWidth)
                       .arg(kMaxCaptureWidth));
  }

  bool needsRepaint = false;
  if (args.contains(QStringLiteral("camera_preset"))) {
    const QString preset = args.value(QStringLiteral("camera_preset")).toString().trimmed();
    if (!preset.isEmpty()) {
      controller_.setCameraPreset(preset);
      needsRepaint = true;
    }
  }
  if (args.contains(QStringLiteral("step_ticks"))) {
    int stepTicks = 0;
    if (!isIntInRange(args.value(QStringLiteral("step_ticks")), 1, kMaxStepTicks, stepTicks)) {
      return failure(QStringLiteral("step_ticks must be an integer between 1 and 600."));
    }
    if (!controller_.playing()) {
      if (!controller_.start()) {
        return failure(controller_.diagnostic().isEmpty()
                           ? QStringLiteral("Failed to start play for capture.")
                           : controller_.diagnostic());
      }
      controller_.pause();
    }
    for (int i = 0; i < stepTicks; ++i) {
      if (!controller_.step()) {
        return failure(controller_.diagnostic().isEmpty()
                           ? QStringLiteral("Step failed before capture.")
                           : controller_.diagnostic());
      }
    }
    needsRepaint = true;
  }

  const bool hideOverlays = args.value(QStringLiteral("hide_overlays")).toBool();
  const int savedMask = controller_.overlaysMask();
  if (hideOverlays && savedMask != 0) {
    controller_.setOverlaysMask(0);
    needsRepaint = true;
  }

  if (needsRepaint && !callId.isEmpty()) {
    const quint64 gen = controller_.documentGeneration();
    QPointer<GameChatHost> self(this);
    QTimer::singleShot(16, this, [self, callId, gen, target, width, hideOverlays, savedMask] {
      if (!self) {
        return;
      }
      if (self->controller_.documentGeneration() != gen) {
        if (hideOverlays) {
          self->controller_.setOverlaysMask(savedMask);
        }
        emit self->toolCompleted(
            callId, failure(QStringLiteral("The open game changed during viewport capture.")),
            QStringLiteral("The open game changed during viewport capture."));
        return;
      }
      const QVariantMap result = self->captureViewportNow(target, width, hideOverlays, savedMask);
      const QString err = result.value(QStringLiteral("ok")).toBool()
                              ? QString()
                              : result.value(QStringLiteral("error")).toString();
      emit self->toolCompleted(callId, result, err);
    });
    return {{QStringLiteral("ok"), true}, {QStringLiteral("deferred"), true}};
  }

  return captureViewportNow(target, width, hideOverlays, savedMask);
}

QVariantMap GameChatHost::execConsole(const QVariantMap &args) {
  const QString action = args.value(QStringLiteral("action")).toString().trimmed();
  auto *model = controller_.consoleLogModel();
  if (action == QStringLiteral("read")) {
    int limit = 100;
    if (args.contains(QStringLiteral("limit")) &&
        !isIntInRange(args.value(QStringLiteral("limit")), 1, kMaxConsoleRead, limit)) {
      return failure(QStringLiteral("limit must be an integer between 1 and 500."));
    }
    const bool includeValidation = args.contains(QStringLiteral("include_validation"))
                                       ? args.value(QStringLiteral("include_validation")).toBool()
                                       : true;
    QVariantMap out = serializeConsole(limit, includeValidation);
    out.insert(QStringLiteral("ok"), true);
    out.insert(QStringLiteral("game_id"), gameId());
    return out;
  }
  if (action == QStringLiteral("set_filter")) {
    if (args.contains(QStringLiteral("search_text"))) {
      model->setSearchText(args.value(QStringLiteral("search_text")).toString());
    }
    if (args.contains(QStringLiteral("show_errors"))) {
      model->setShowErrors(args.value(QStringLiteral("show_errors")).toBool());
    }
    if (args.contains(QStringLiteral("show_warnings"))) {
      model->setShowWarnings(args.value(QStringLiteral("show_warnings")).toBool());
    }
    if (args.contains(QStringLiteral("show_logs"))) {
      model->setShowLogs(args.value(QStringLiteral("show_logs")).toBool());
    }
    QVariantMap out = serializeConsole(100, true);
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  if (action == QStringLiteral("append")) {
    const QString level = args.contains(QStringLiteral("level"))
                              ? args.value(QStringLiteral("level")).toString().trimmed()
                              : QStringLiteral("log");
    const QString source = args.contains(QStringLiteral("source"))
                               ? args.value(QStringLiteral("source")).toString().trimmed()
                               : QStringLiteral("assistant");
    const QString message = args.value(QStringLiteral("message")).toString();
    if (message.isEmpty()) {
      return failure(QStringLiteral("message is required for action='append'."));
    }
    const qint64 tick = args.contains(QStringLiteral("tick"))
                            ? args.value(QStringLiteral("tick")).toLongLong()
                            : -1;
    const QString entityId = args.value(QStringLiteral("entity_id")).toString();
    const QString entityName = args.value(QStringLiteral("entity_name")).toString();
    model->appendEntry(
        level, source, message,
        ConsoleTarget::encodeId(args.value(QStringLiteral("scene_id")).toString(), entityId),
        ConsoleTarget::label(entityId, entityName), tick, entityName);
    QVariantMap out = serializeConsole(20, true);
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  if (action == QStringLiteral("clear")) {
    if (args.value(QStringLiteral("clear_validation")).toBool()) {
      model->clearAll();
    } else {
      model->clearStored();
    }
    QVariantMap out = serializeConsole(20, true);
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  return failure(QStringLiteral("Unknown console action: %1").arg(action));
}

QVariantMap GameChatHost::execProfiler(const QVariantMap &args) {
  const QString action = args.value(QStringLiteral("action")).toString().trimmed();
  auto *model = controller_.profilerSampleModel();
  if (action == QStringLiteral("read")) {
    int maxSamples = 60;
    if (args.contains(QStringLiteral("max_samples")) &&
        !isIntInRange(args.value(QStringLiteral("max_samples")), 0, kMaxProfilerRead, maxSamples)) {
      return failure(QStringLiteral("max_samples must be an integer between 0 and 600."));
    }
    QVariantMap out = serializeProfiler(maxSamples);
    out.insert(QStringLiteral("ok"), true);
    out.insert(QStringLiteral("game_id"), gameId());
    return out;
  }
  if (action == QStringLiteral("start_recording")) {
    model->startRecording();
    QVariantMap out = serializeProfiler(0);
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  if (action == QStringLiteral("stop_recording")) {
    model->stopRecording();
    QVariantMap out = serializeProfiler(60);
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  if (action == QStringLiteral("show_live")) {
    model->showLive();
    QVariantMap out = serializeProfiler(60);
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  if (action == QStringLiteral("clear")) {
    model->clear();
    QVariantMap out = serializeProfiler(0);
    out.insert(QStringLiteral("ok"), true);
    return out;
  }
  if (action == QStringLiteral("export_json")) {
    const QString exported = model->exportJson();
    return {
        {QStringLiteral("ok"), true},
        {QStringLiteral("game_id"), gameId()},
        {QStringLiteral("profile"), parseJsonVariant(exported)},
        {QStringLiteral("jsonBytes"), exported.size()},
    };
  }
  return failure(QStringLiteral("Unknown profiler action: %1").arg(action));
}

QVariantMap GameChatHost::execLayout(const QVariantMap &args) {
  const QString action = args.value(QStringLiteral("action")).toString().trimmed();
  if (action == QStringLiteral("get")) {
    QVariantMap out = serializeLayoutState();
    out.insert(QStringLiteral("ok"), true);
    out.insert(QStringLiteral("game_id"), gameId());
    return out;
  }
  QObject *dock = controller_.dockStore();
  QObject *shell = controller_.shellRoot();
  if (!dock || !shell) {
    return failure(QStringLiteral("Editor dock shell is not attached."));
  }

  const QString panelId = args.value(QStringLiteral("panel_id")).toString().trimmed();
  bool ok = true;

  if (action == QStringLiteral("reveal_panel")) {
    if (panelId.isEmpty()) {
      return failure(QStringLiteral("panel_id is required."));
    }
    QMetaObject::invokeMethod(shell, "revealPanelInDock", Qt::DirectConnection,
                              Q_ARG(QString, panelId));
  } else if (action == QStringLiteral("activate_panel")) {
    if (panelId.isEmpty()) {
      return failure(QStringLiteral("panel_id is required."));
    }
    QMetaObject::invokeMethod(dock, "activatePanel", Qt::DirectConnection, Q_RETURN_ARG(bool, ok),
                              Q_ARG(QString, panelId));
  } else if (action == QStringLiteral("hide_panel")) {
    if (panelId.isEmpty()) {
      return failure(QStringLiteral("panel_id is required."));
    }
    QMetaObject::invokeMethod(dock, "hidePanel", Qt::DirectConnection, Q_RETURN_ARG(bool, ok),
                              Q_ARG(QString, panelId));
  } else if (action == QStringLiteral("toggle_panel")) {
    if (panelId.isEmpty()) {
      return failure(QStringLiteral("panel_id is required."));
    }
    QMetaObject::invokeMethod(shell, "togglePanel", Qt::DirectConnection, Q_ARG(QString, panelId));
  } else if (action == QStringLiteral("move_panel")) {
    const QString region = args.value(QStringLiteral("region")).toString().trimmed();
    if (panelId.isEmpty() || region.isEmpty()) {
      return failure(QStringLiteral("panel_id and region are required."));
    }
    QMetaObject::invokeMethod(dock, "movePanelToRegion", Qt::DirectConnection,
                              Q_RETURN_ARG(bool, ok), Q_ARG(QString, panelId),
                              Q_ARG(QString, region));
  } else if (action == QStringLiteral("move_panel_tab")) {
    const QString region = args.value(QStringLiteral("region")).toString().trimmed();
    const QString groupId = args.value(QStringLiteral("group_id")).toString().trimmed();
    int index = 0;
    if (panelId.isEmpty() || region.isEmpty() || groupId.isEmpty() ||
        !isIntInRange(args.value(QStringLiteral("index")), 0, 128, index)) {
      return failure(QStringLiteral("panel_id, region, group_id, and index are required."));
    }
    QMetaObject::invokeMethod(dock, "movePanelTab", Qt::DirectConnection, Q_RETURN_ARG(bool, ok),
                              Q_ARG(QString, panelId), Q_ARG(QString, region),
                              Q_ARG(QString, groupId), Q_ARG(int, index));
  } else if (action == QStringLiteral("split_panel")) {
    const QString region = args.value(QStringLiteral("region")).toString().trimmed();
    const QString groupId = args.value(QStringLiteral("group_id")).toString().trimmed();
    const QString zone = args.value(QStringLiteral("zone")).toString().trimmed();
    if (panelId.isEmpty() || region.isEmpty() || groupId.isEmpty() || zone.isEmpty()) {
      return failure(QStringLiteral("panel_id, region, group_id, and zone are required."));
    }
    QMetaObject::invokeMethod(dock, "splitPanelZone", Qt::DirectConnection, Q_RETURN_ARG(bool, ok),
                              Q_ARG(QString, panelId), Q_ARG(QString, region),
                              Q_ARG(QString, groupId), Q_ARG(QString, zone));
  } else if (action == QStringLiteral("resize_region")) {
    const QString region = args.value(QStringLiteral("region")).toString().trimmed();
    double size = 0.0;
    if (region.isEmpty() || !isFiniteNumber(args.value(QStringLiteral("size")), size) ||
        size <= 0.0) {
      return failure(QStringLiteral("region and positive size are required."));
    }
    const auto *shellItem = qobject_cast<const QQuickItem *>(shell);
    const double w = shellItem && shellItem->width() > 0.0 ? shellItem->width() : 1280.0;
    const double h = shellItem && shellItem->height() > 0.0 ? shellItem->height() : 800.0;
    QMetaObject::invokeMethod(dock, "resizeRegion", Qt::DirectConnection, Q_ARG(QString, region),
                              Q_ARG(double, size), Q_ARG(double, w), Q_ARG(double, h));
  } else if (action == QStringLiteral("resize_group_pair")) {
    const QString region = args.value(QStringLiteral("region")).toString().trimmed();
    const QString firstId = args.value(QStringLiteral("first_id")).toString().trimmed();
    const QString secondId = args.value(QStringLiteral("second_id")).toString().trimmed();
    double w1 = 0.0;
    double w2 = 0.0;
    if (region.isEmpty() || firstId.isEmpty() || secondId.isEmpty() ||
        !isFiniteNumber(args.value(QStringLiteral("first_weight")), w1) ||
        !isFiniteNumber(args.value(QStringLiteral("second_weight")), w2)) {
      return failure(
          QStringLiteral("region, first_id, first_weight, second_id, and second_weight are required."));
    }
    QMetaObject::invokeMethod(dock, "resizeGroupPair", Qt::DirectConnection, Q_ARG(QString, region),
                              Q_ARG(QString, firstId), Q_ARG(double, w1), Q_ARG(QString, secondId),
                              Q_ARG(double, w2));
  } else if (action == QStringLiteral("switch_workspace")) {
    const QString wsArg = args.value(QStringLiteral("workspace")).toString().trimmed();
    const QStringList workspaces = dock->property("workspaces").toStringList();
    int wsIndex = -1;
    bool parsedInt = false;
    const int numeric = wsArg.toInt(&parsedInt);
    if (parsedInt && numeric >= 0 && numeric < workspaces.size()) {
      wsIndex = numeric;
    } else {
      for (int i = 0; i < workspaces.size(); ++i) {
        if (workspaces[i].compare(wsArg, Qt::CaseInsensitive) == 0) {
          wsIndex = i;
          break;
        }
      }
    }
    if (wsIndex < 0) {
      return failure(QStringLiteral("Unknown workspace '%1'. Available: %2")
                         .arg(wsArg, workspaces.join(QStringLiteral(", "))));
    }
    QMetaObject::invokeMethod(dock, "switchWorkspace", Qt::DirectConnection, Q_ARG(int, wsIndex));
  } else if (action == QStringLiteral("reset_workspace")) {
    QMetaObject::invokeMethod(dock, "resetWorkspace", Qt::DirectConnection);
  } else if (action == QStringLiteral("toggle_maximize")) {
    QMetaObject::invokeMethod(shell, "toggleMaximizeFocusedGroup", Qt::DirectConnection);
  } else if (action == QStringLiteral("set_theme")) {
    const QString theme = args.value(QStringLiteral("theme")).toString().trimmed().toLower();
    QMetaObject::invokeMethod(shell, "setThemeMode", Qt::DirectConnection, Q_RETURN_ARG(bool, ok),
                              Q_ARG(QString, theme));
  } else {
    return failure(QStringLiteral("Unknown layout action: %1").arg(action));
  }

  if (!ok) {
    return failure(QStringLiteral("Layout action '%1' could not be applied.").arg(action));
  }
  QVariantMap out = serializeLayoutState();
  out.insert(QStringLiteral("ok"), true);
  return out;
}

QVariantMap GameChatHost::execListCommands(const QVariantMap &args) {
  const QString filter = args.value(QStringLiteral("filter")).toString();
  const bool enabledOnly = args.value(QStringLiteral("enabled_only")).toBool();
  return {
      {QStringLiteral("ok"), true},
      {QStringLiteral("game_id"), gameId()},
      {QStringLiteral("commands"), serializeCommands(filter, enabledOnly)},
  };
}

QVariantMap GameChatHost::execRunCommand(const QVariantMap &args, const QString &callId) {
  const QString commandId = args.value(QStringLiteral("command_id")).toString().trimmed();
  if (commandId.isEmpty()) {
    return failure(QStringLiteral("command_id is required."));
  }
  bool exists = false;
  for (const QVariant &entry : serializeCommands(QString(), false)) {
    if (entry.toMap().value(QStringLiteral("commandId")).toString() == commandId) {
      exists = true;
      break;
    }
  }
  if (!exists) {
    return failure(QStringLiteral("Command is not available in the current editor mode: %1")
                       .arg(commandId));
  }

  // editor.save answers when the write lands (game-editor-migration D9),
  // also through the shell's command.
  if (commandId == QStringLiteral("editor.save")) {
    return execDocumentIo({{QStringLiteral("action"), QStringLiteral("save")}}, callId);
  }

  if (QObject *shell = controller_.shellRoot()) {
    QMetaObject::invokeMethod(shell, "executeCommand", Qt::DirectConnection,
                              Q_ARG(QString, commandId));
  } else {
    // Headless C++ fallback for non-shell commands.
    if (commandId == QStringLiteral("editor.save")) {
      controller_.save();
    } else if (commandId == QStringLiteral("editor.undo")) {
      controller_.undo();
    } else if (commandId == QStringLiteral("editor.redo")) {
      controller_.redo();
    } else if (commandId == QStringLiteral("play.toggle")) {
      controller_.togglePlayPause();
    } else if (commandId == QStringLiteral("play.step")) {
      controller_.step();
    } else if (commandId == QStringLiteral("play.stop")) {
      controller_.stop();
    } else if (commandId == QStringLiteral("play.restart")) {
      controller_.restartPlay();
    } else if (commandId == QStringLiteral("play.external")) {
      controller_.launchExternalPlayer();
    } else if (commandId == QStringLiteral("play.saveState")) {
      controller_.savePlayState();
    } else if (commandId == QStringLiteral("play.loadState")) {
      controller_.loadPlayState();
    } else if (commandId == QStringLiteral("edit.copy")) {
      controller_.copySelection();
    } else if (commandId == QStringLiteral("edit.paste")) {
      controller_.pasteSelection();
    } else if (commandId == QStringLiteral("edit.duplicate")) {
      controller_.duplicateSelection();
    } else if (commandId == QStringLiteral("edit.delete")) {
      controller_.deleteSelection();
    } else if (commandId == QStringLiteral("edit.selectAll")) {
      controller_.selectAll();
    } else if (commandId == QStringLiteral("tool.move")) {
      controller_.setTransformTool(QStringLiteral("translate"));
    } else if (commandId == QStringLiteral("tool.rotate")) {
      controller_.setTransformTool(QStringLiteral("rotate"));
    } else if (commandId == QStringLiteral("tool.scale")) {
      controller_.setTransformTool(QStringLiteral("scale"));
    } else if (commandId == QStringLiteral("tool.toggleSpace")) {
      controller_.setCoordinateSpace(controller_.coordinateSpace() == QStringLiteral("world")
                                         ? QStringLiteral("local")
                                         : QStringLiteral("world"));
    } else if (commandId == QStringLiteral("tool.toggleSnap")) {
      controller_.setSnapEnabled(!controller_.snapEnabled());
    } else if (commandId == QStringLiteral("tool.alignGround")) {
      controller_.alignSelectionToGround();
    } else if (commandId == QStringLiteral("view.frameSelection")) {
      controller_.frameSelection();
    } else if (commandId == QStringLiteral("view.front")) {
      controller_.setCameraPreset(QStringLiteral("front"));
    } else if (commandId == QStringLiteral("view.back")) {
      controller_.setCameraPreset(QStringLiteral("back"));
    } else if (commandId == QStringLiteral("view.right")) {
      controller_.setCameraPreset(QStringLiteral("right"));
    } else if (commandId == QStringLiteral("view.left")) {
      controller_.setCameraPreset(QStringLiteral("left"));
    } else if (commandId == QStringLiteral("view.top")) {
      controller_.setCameraPreset(QStringLiteral("top"));
    } else if (commandId == QStringLiteral("view.bottom")) {
      controller_.setCameraPreset(QStringLiteral("bottom"));
    } else if (commandId == QStringLiteral("view.toggleOrtho")) {
      controller_.setOrthographic(!controller_.orthographic());
    } else {
      return failure(QStringLiteral("Shell UI is required to run command: %1").arg(commandId));
    }
  }

  QVariantMap out = mutationMeta();
  out.insert(QStringLiteral("ok"), true);
  out.insert(QStringLiteral("commandId"), commandId);
  return out;
}

QVariantMap GameChatHost::execShortcuts(const QVariantMap &args) {
  const QString action = args.value(QStringLiteral("action")).toString().trimmed();
  auto *reg = controller_.commandRegistry();
  if (action == QStringLiteral("list")) {
    return {
        {QStringLiteral("ok"), true},
        {QStringLiteral("game_id"), gameId()},
        {QStringLiteral("shortcuts"), serializeCommands(QString(), false)},
    };
  }
  const QString commandId = args.value(QStringLiteral("command_id")).toString().trimmed();
  if (action == QStringLiteral("set")) {
    const QString sequence = args.value(QStringLiteral("sequence")).toString();
    if (commandId.isEmpty()) {
      return failure(QStringLiteral("command_id is required for action='set'."));
    }
    if (!reg->setShortcut(commandId, sequence)) {
      return failure(QStringLiteral("Unknown command_id: %1").arg(commandId));
    }
    const QString seq = reg->shortcutForCommand(commandId);
    return {
        {QStringLiteral("ok"), true},
        {QStringLiteral("commandId"), commandId},
        {QStringLiteral("shortcut"), seq},
        {QStringLiteral("shortcutDisplay"), reg->formatSequence(seq)},
    };
  }
  if (action == QStringLiteral("reset")) {
    if (commandId.isEmpty()) {
      return failure(QStringLiteral("command_id is required for action='reset'."));
    }
    reg->resetShortcut(commandId);
    const QString seq = reg->shortcutForCommand(commandId);
    return {
        {QStringLiteral("ok"), true},
        {QStringLiteral("commandId"), commandId},
        {QStringLiteral("shortcut"), seq},
        {QStringLiteral("shortcutDisplay"), reg->formatSequence(seq)},
    };
  }
  if (action == QStringLiteral("reset_all")) {
    reg->resetAllShortcuts();
    return {{QStringLiteral("ok"), true}};
  }
  if (action == QStringLiteral("find_conflict")) {
    const QString sequence = args.value(QStringLiteral("sequence")).toString();
    if (commandId.isEmpty()) {
      return failure(QStringLiteral("command_id is required for action='find_conflict'."));
    }
    return {
        {QStringLiteral("ok"), true},
        {QStringLiteral("commandId"), commandId},
        {QStringLiteral("conflictCommandId"), reg->shortcutConflict(commandId, sequence)},
    };
  }
  return failure(QStringLiteral("Unknown shortcuts action: %1").arg(action));
}

void GameChatHost::handlePickCompleted(quint64 requestId, const QString &entityId) {
  const auto it = pendingPicks_.find(requestId);
  if (it == pendingPicks_.end()) {
    return;
  }
  const PendingPickWait wait = it->second;
  pendingPicks_.erase(it);
  if (controller_.documentGeneration() != wait.generation) {
    emit toolCompleted(wait.callId,
                       failure(QStringLiteral("The open game changed during viewport pick.")),
                       QStringLiteral("The open game changed during viewport pick."));
    return;
  }
  emit toolCompleted(wait.callId,
                     {{QStringLiteral("ok"), true},
                      {QStringLiteral("pickedEntityId"), entityId},
                      {QStringLiteral("selectedId"), controller_.selectedId()},
                      {QStringLiteral("selectedIds"), controller_.selectedIds()}},
                     {});
}

void GameChatHost::handleScriptDiagnosticChanged() {
  if (controller_.scriptDiagnosticRunning() || pendingDiagnostics_.empty()) {
    return;
  }
  auto waiters = std::move(pendingDiagnostics_);
  pendingDiagnostics_.clear();
  for (const auto &wait : waiters) {
    if (controller_.documentGeneration() != wait.generation) {
      emit toolCompleted(wait.callId,
                         failure(QStringLiteral("The open game changed during script diagnostic.")),
                         QStringLiteral("The open game changed during script diagnostic."));
      continue;
    }
    const QString diagErr = controller_.scriptDiagnosticError();
    emit toolCompleted(wait.callId,
                       {{QStringLiteral("ok"), diagErr.isEmpty()},
                        {QStringLiteral("game_id"), gameId()},
                        {QStringLiteral("running"), false},
                        {QStringLiteral("summary"), controller_.scriptDiagnosticSummary()},
                        {QStringLiteral("error"), diagErr}},
                       diagErr);
  }
}

void GameChatHost::failPendingAsyncCalls(const QString &reason) {
  auto picks = std::move(pendingPicks_);
  pendingPicks_.clear();
  for (const auto &[_, wait] : picks) {
    emit toolCompleted(wait.callId, failure(reason), reason);
  }
  auto diags = std::move(pendingDiagnostics_);
  pendingDiagnostics_.clear();
  for (const auto &wait : diags) {
    emit toolCompleted(wait.callId, failure(reason), reason);
  }
}

} // namespace nodetool::game
