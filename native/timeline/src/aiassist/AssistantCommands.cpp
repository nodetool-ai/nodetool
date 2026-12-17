#include "audio/vst/PluginAssistant.h"
#include "midi/PatternOps.h"
#include "aiassist/AssistantCommands.h"
#include "aiassist/AssistantReview.h"
#include "midi/JuceInstrumentEdits.h"
#include "aiassist/AssistDocument.h"
#include "aiassist/StoryEdits.h"
#include "aiassist/SharedTools.h"
#include "aiassist/AssistantCommandTable.h"
#include "app/EditRegistry.h"
#include "app/MenuRegistry.h"
#include "assets/AssetClip.h"
#include "assets/ClipMediaResolver.h"
#include "assets/librarypreview/PreviewDuration.h"
#include "color/ScopeNumbers.h"
#include "colorpanel/ScopesController.h"
#include "edit/ClipGestureController.h"
#include "edit/audioroles/AudioRoles.h"
#include "edit/clipboard/RawDocument.h"
#include "edit/trim/TrimMode.h"
#include "export/FrameCapture.h"
#include "music/MusicAssistant.h"
#include "music/MusicJobs.h"
#include "server/TimelineHost.h"
#include "server/TimelineHostContext.h"
#include "takes/TakeSwitcher.h"
#include "model/DocumentEdit.h"
#include <nodetool/session/session.h>
#include <QJsonDocument>
#include "ui/TimelineViewState.h"
#include "wiring/KeyActions.h"
#include "wiring/SourceDurations.h"
#include "wiring/w/SceneItems.h"
#include <QBuffer>
#include <QJsonArray>
#include <QSet>
#include <QRegularExpression>
#include <QTimer>
#include <QUndoStack>
#include <QVariantList>
#include <algorithm>
#include <cmath>
#include <exception>
#include <functional>
#include <optional>

namespace nt::aiassist {
namespace {
using commands::Command;
using commands::Param;
using commands::ParamKind;
using commands::Runs;

constexpr int DEFAULT_FRAME_WIDTH = 640;
constexpr int MIN_FRAME_WIDTH = 16;
constexpr int MAX_FRAME_WIDTH = 1920;
constexpr int MAX_FRAME_HEIGHT = 1920;
constexpr int FRAME_JPEG_QUALITY = 85;

// One undo entry for a command that pushed several.
[[maybe_unused]] const bool foldedRegistered = app::registerEdit("assistant.foldedCommand", typed::foldedCommand);

QJsonObject failure(const QString& error) { return {{"ok", false}, {"error", error}}; }
QString stripped(QString label) {
    label.remove(u'…');
    return label;
}
const Command* findAllowed(const QString& id) {
    const auto& table = commands::allowedCommands();
    const auto found = std::find_if(table.begin(), table.end(), [&](const Command& command) { return command.id == id; });
    return found == table.end() ? nullptr : &*found;
}
const app::ShellMenuEntry* shellEntry(const QString& id) {
    for (const auto& entry : app::shellMenuEntries()) {
        if (entry.action == id) { return &entry; }
    }
    return nullptr;
}
QString labelOf(const Command& command) {
    if (!command.label.isEmpty()) { return command.label; }
    if (const auto* entry = shellEntry(command.id)) {
        // A submenu item's label ("Green") means little without its submenu.
        if (entry->submenu.isEmpty()) { return stripped(entry->label); }
    }
    for (const auto& action : wiring::keyActions()) {
        if (action.name == command.id) { return action.label; }
    }
    if (const auto* entry = shellEntry(command.id)) { return entry->submenu + " > " + stripped(entry->label); }
    return command.id;
}
QVariantMap menuContext(ClipGestureController& gestures) {
    return {{"kind", "shell"},
            {"gestures", QVariant::fromValue<QObject*>(&gestures)},
            {"timeline", QVariant::fromValue<QObject*>(gestures.timeline())}};
}
// The reason a command can't run now, or empty. The command's own need goes first, then what its
// menu bar entry asks of a person.
QString blockedReason(const Command& command, ClipGestureController& gestures, const QVariantMap& context) {
    if (command.need) {
        if (const auto reason = command.need(gestures); !reason.isEmpty()) { return reason; }
    }
    if (command.runs == Runs::Action) {
        if (const auto* entry = shellEntry(command.id); entry && entry->enabled && !entry->enabled(context)) {
            return entry->disabledReason.isEmpty() ? QStringLiteral("It can't run in the current state.") : entry->disabledReason;
        }
    }
    return {};
}
QJsonObject parameterSchema(const Param& param) {
    QJsonObject schema;
    const auto strings = QJsonObject{{"type", "array"}, {"items", QJsonObject{{"type", "string"}}}};
    switch (param.kind) {
    case ParamKind::Selection:
    case ParamKind::ClipIds:
    case ParamKind::TrackIds:
    case ParamKind::MarkerIds:
        schema = strings;
        break;
    case ParamKind::Playhead:
    case ParamKind::RangeIn:
    case ParamKind::RangeOut:
    case ParamKind::GapTime:
    case ParamKind::ContextTime:
    case ParamKind::Number:
        schema = {{"type", "number"}};
        if (std::isfinite(param.min)) { schema.insert("minimum", param.min); }
        if (std::isfinite(param.max)) { schema.insert("maximum", param.max); }
        break;
    case ParamKind::NullableNumber:
        schema = {{"type", QJsonArray{QStringLiteral("number"), QStringLiteral("null")}}};
        if (std::isfinite(param.min)) { schema.insert("minimum", param.min); }
        if (std::isfinite(param.max)) { schema.insert("maximum", param.max); }
        break;
    case ParamKind::NullableObject:
        schema = {{"type", QJsonArray{"object", "null"}}};
        break;
    case ParamKind::NullableText:
        schema = {{"type", QJsonArray{"string", "null"}}};
        break;
    case ParamKind::Array:
        schema = {{"type", "array"}, {"items", QJsonObject{{"type", "object"}}}};
        break;
    case ParamKind::Object:
        schema = {{"type", "object"}};
        break;
    case ParamKind::Boolean:
        schema = {{"type", "boolean"}};
        break;
    case ParamKind::Patch:
        schema = {{"type", "object"}};
        if (!param.choices.isEmpty()) { schema.insert("fields", QJsonArray::fromStringList(param.choices)); }
        break;
    default:
        schema = {{"type", "string"}};
        if (!param.choices.isEmpty()) { schema.insert("enum", QJsonArray::fromStringList(param.choices)); }
        break;
    }
    if (!param.description.isEmpty()) { schema.insert("description", param.description); }
    return schema;
}
QJsonObject notePatchSchema(const QString& edit, const QString& parameter) {
    const QJsonObject id{{"type", "string"}, {"minLength", 1}};
    QJsonObject item = id;
    if (parameter == "notes" || parameter == "addedNotes") {
        const auto integer = [](double minimum, double maximum) {
            return QJsonObject{{"type", "integer"}, {"minimum", minimum}, {"maximum", maximum}};
        };
        const bool complete = edit == "midi.addNotes" || edit == "midi.patchNotes";
        QJsonObject properties{{"id", id}};
        QJsonArray required{"id"};
        if (complete || edit == "midi.moveNotes") {
            properties.insert("startTick", integer(0, 9007199254740991.0));
            properties.insert("pitch", integer(0, 127));
        }
        if (complete || edit == "midi.resizeNotes") { properties.insert("durationTick", integer(1, 9007199254740991.0)); }
        if (complete || edit == "midi.setNoteVelocities") { properties.insert("velocity", integer(1, 127)); }
        if (edit == "midi.resizeNotes") { required.append("durationTick"); }
        if (edit == "midi.setNoteVelocities") { required.append("velocity"); }
        if (complete) {
            for (const auto* field : {"pitch", "velocity", "startTick", "durationTick"}) { required.append(field); }
            properties.insert("muted", QJsonObject{{"type", "boolean"}});
            properties.insert("channel", integer(0, 15));
            properties.insert("releaseVelocity", integer(0, 127));
            QJsonObject curves;
            for (const auto* kind : {"pitch", "volume", "pan", "brightness"}) {
                const QString key(kind);
                const double low = key == "pitch" ? -48 : key == "pan" ? -1 : 0;
                const double high = key == "pitch" ? 48 : key == "volume" ? 4 : 1;
                const QJsonObject pointProperties{{"tick", integer(0, 9007199254740991.0)},
                    {"value", QJsonObject{{"type", "number"}, {"minimum", low}, {"maximum", high}}}};
                const QJsonObject point{{"type", "object"}, {"additionalProperties", false},
                    {"required", QJsonArray{"tick", "value"}}, {"properties", pointProperties}};
                curves.insert(key, QJsonObject{{"type", "array"}, {"maxItems", 256}, {"items", point}});
            }
            properties.insert("expression", QJsonObject{{"type", "object"}, {"additionalProperties", false}, {"properties", curves}});
        }
        item = {{"type", "object"}, {"additionalProperties", false}, {"properties", properties}, {"required", required}};
    }
    return {{"type", "array"}, {"maxItems", 4096}, {"items", item}};
}
QJsonObject commandEntry(const Command& command, ClipGestureController& gestures, bool compact = false) {
    QJsonObject entry{{"id", command.id}, {"label", labelOf(command)}};
    const auto reason = blockedReason(command, gestures, menuContext(gestures));
    entry.insert("enabled", reason.isEmpty());
    if (!reason.isEmpty()) { entry.insert("disabledReason", reason); }
    if (!command.params.isEmpty()) {
        QJsonObject properties;
        QJsonArray required;
        for (const auto& param : command.params) {
            if (compact) {
                const auto full = parameterSchema(param);
                properties.insert(param.name, full.value("type").toString(QStringLiteral("any")));
            } else {
                auto schema = parameterSchema(param);
                const QSet<QString> noteEdits{"midi.moveNotes", "midi.resizeNotes", "midi.setNoteVelocities", "midi.addNotes", "midi.patchNotes", "midi.removeNotes"};
                if (noteEdits.contains(command.id) && (param.name == "notes" || param.name == "addedNotes" || param.name == "noteIds")) {
                    schema = notePatchSchema(command.id, param.name);
                }
                properties.insert(param.name, schema);
            }
            if (param.required) { required.append(param.name); }
        }
        QJsonObject parameters{{"properties", properties}};
        if (!required.isEmpty()) { parameters.insert("required", required); }
        entry.insert("parameters", parameters);
    }
    return entry;
}

// Resolves an id the model passed against the ids in the document: exact, or a unique 12-character
// short id. The message says what to do about a miss.
struct Resolved {
    QString id;
    QString error;
};
Resolved resolveResource(const QString& input, const QStringList& ids, const QString& noun) {
    if (const auto match = resolveId(input, ids)) { return {*match, {}}; }
    static const QRegularExpression shortId(QStringLiteral("^[0-9a-f]{12}$"));
    if (shortId.match(input).hasMatch() && std::ranges::count_if(ids, [&](const QString& id) { return id.startsWith(input); }) > 1) {
        return {{}, QStringLiteral("%1 %2 matches more than one %3. Pass the full id.").arg(noun, input, noun.toLower())};
    }
    return {{}, QStringLiteral("%1 %2 is not on this timeline. Read ui_timeline_get_state and pass its id.").arg(noun, input)};
}
QStringList idsIn(const QJsonArray& rows) {
    QStringList ids;
    ids.reserve(rows.size());
    for (const auto& row : rows) { ids.append(row.toObject().value("id").toString()); }
    return ids;
}
// A value that names a file or a URL, directly or in a nested object. Patches may not carry one, so
// they can't point a clip at something the Assistant shouldn't read. A text style's words are text.
bool namesLocation(const QJsonValue& value) {
    if (value.isString()) {
        const auto text = value.toString().trimmed();
        return text.contains(u"://") || text.startsWith(u'/') || text.startsWith(u'\\') || text.startsWith(u"file:", Qt::CaseInsensitive) ||
            text.startsWith(u"data:", Qt::CaseInsensitive) || text.startsWith(u"asset:", Qt::CaseInsensitive) || (text.size() > 2 && text[1] == u':' && text[0].isLetter());
    }
    if (value.isArray()) {
        const auto items = value.toArray();
        return std::any_of(items.begin(), items.end(), namesLocation);
    }
    if (value.isObject()) {
        const auto object = value.toObject();
        static const QRegularExpression field(QStringLiteral("(url|uri|path|src|file|asset)"), QRegularExpression::CaseInsensitiveOption);
        for (auto it = object.begin(); it != object.end(); ++it) {
            if (it.key() != u"text" && (field.match(it.key()).hasMatch() || namesLocation(it.value()))) { return true; }
        }
    }
    return false;
}

// A patched field must fit the shared document schema, or the server refuses the document on save.
QString patchFieldError(const QString& field, const QJsonValue& value) {
    static const QStringList words{"name", "label", "note", "color"};
    static const QStringList clearableWords{"labelColor", "speaker"};
    static const QStringList flags{"hidden", "muted"};
    static const QStringList blends{"normal", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn", "hard-light", "soft-light",
                                    "difference", "exclusion", "add"};
    if (words.contains(field) && !value.isString()) { return QStringLiteral("must be text"); }
    if (clearableWords.contains(field) && !value.isString() && !value.isNull()) { return QStringLiteral("must be text, or null to clear it"); }
    if (flags.contains(field) && !value.isBool()) { return QStringLiteral("must be true or false"); }
    if (field == u"blendMode" && !blends.contains(value.toString())) { return QStringLiteral("must be one of %1").arg(blends.join(", ")); }
    if (field == u"opacity" && (!value.isDouble() || value.toDouble() < 0 || value.toDouble() > 1)) { return QStringLiteral("must be a number from 0 to 1"); }
    if ((field == u"timeMs" || field == u"durationMs") && (!value.isDouble() || value.toDouble() < 0)) {
        return QStringLiteral("must be a number of at least 0");
    }
    if (field == u"borderRadius" && (!value.isDouble() || value.toDouble() < 0 || value.toDouble() > 10000)) {
        return QStringLiteral("must be a number from 0 to 10000");
    }
    return {};
}
QString textStyleError(const QJsonObject& style) {
    static const QStringList words{"text", "fontFamily", "color"};
    // The size decides how much memory a rendered title needs.
    static const QHash<QString, std::pair<double, double>> numbers{
        {"fontSizePx", {1, 2000}}, {"fontWeight", {1, 1000}}, {"lineHeight", {0.1, 10}}, {"letterSpacingPx", {-1000, 1000}}};
    static const QStringList aligns{"left", "center", "right"};
    for (auto it = style.begin(); it != style.end(); ++it) {
        if (const auto range = numbers.constFind(it.key()); range != numbers.constEnd()) {
            if (!it.value().isDouble() || it.value().toDouble() < range->first || it.value().toDouble() > range->second) {
                return QStringLiteral("textStyle.%1 must be a number from %2 to %3.").arg(it.key()).arg(range->first).arg(range->second);
            }
            continue;
        }
        if (words.contains(it.key()) ? !it.value().isString() : it.key() != u"align") {
            return QStringLiteral("textStyle.%1 is not a field it can set, or has the wrong type. It can set %2.").arg(it.key(), (words + numbers.keys() + QStringList{"align"}).join(", "));
        }
        if (it.key() == u"align" && !aligns.contains(it.value().toString())) { return QStringLiteral("textStyle.align must be one of %1.").arg(aligns.join(", ")); }
    }
    return namesLocation(style) ? QStringLiteral("textStyle can't name a file or URL.") : QString{};
}
// The effects an effect id can name: of the track or clip the payload names, else the master's.
QJsonArray effectsIn(const QJsonObject& raw, const QJsonObject& payload) {
    const auto rowEffects = [](const QJsonArray& rows, const QString& id, const char* field) {
        for (const auto& row : rows) {
            if (row.toObject().value("id").toString() == id) { return row.toObject().value(QLatin1String(field)).toArray(); }
        }
        return QJsonArray{};
    };
    if (payload.contains("trackId")) { return rowEffects(raw.value("tracks").toArray(), payload.value("trackId").toString(), "effects"); }
    if (payload.contains("clipId")) { return rowEffects(raw.value("clips").toArray(), payload.value("clipId").toString(), "audioEffects"); }
    return raw.value("master").toObject().value("effects").toArray();
}

// lockedUserTargetIds (edit/EditActions.h) for the named clips only, on the typed rows. With
// Linked Selection on, a clip is locked when a clip of its link group, its group descendants
// included, is locked or is on a locked track. With it off, only the clip and its track count.
bool anyTargetLocked(const schema::Document& doc, const QStringList& ids, bool linked) {
    if (ids.isEmpty()) { return false; }
    QSet<QString> lockedTracks;
    for (const auto& track : doc.tracks) {
        if (track->lockedOr()) { lockedTracks.insert(track->idOr()); }
    }
    const auto blocked = [&lockedTracks](const schema::TimelineClip& clip) {
        return clip.lockedOr() || lockedTracks.contains(clip.trackIdOr());
    };
    if (!linked) {
        return std::ranges::any_of(doc.clips, [&](const auto& box) { return ids.contains(box->idOr()) && blocked(box.get()); });
    }
    // A clip with no link group and no children is its own unit, so no index is needed.
    std::vector<const schema::TimelineClip*> targets;
    for (const auto& box : doc.clips) {
        if (ids.contains(box->idOr())) { targets.push_back(&box.get()); }
    }
    if (std::ranges::none_of(targets, [](const auto* clip) { return !clip->linkIdOr().isEmpty() || clip->mediaTypeOr() == u"group"; })) {
        return std::ranges::any_of(targets, [&blocked](const auto* clip) { return blocked(*clip); });
    }
    QHash<QString, std::size_t> byId;
    QHash<QString, std::vector<std::size_t>> byLink;
    QHash<QString, std::vector<std::size_t>> childrenByParent;
    byId.reserve(static_cast<qsizetype>(doc.clips.size()));
    for (std::size_t i = 0; i < doc.clips.size(); ++i) {
        const auto& clip = doc.clips[i].get();
        byId.insert(clip.idOr(), i);
        if (const auto link = clip.linkIdOr(); !link.isEmpty()) { byLink[link].push_back(i); }
        if (const auto parent = clip.parentIdOr(); !parent.isEmpty()) { childrenByParent[parent].push_back(i); }
    }
    for (const auto& target : ids) {
        const auto found = byId.constFind(target);
        if (found == byId.cend()) { continue; }
        std::vector<std::size_t> pending{*found};
        QSet<QString> unit;
        while (!pending.empty()) {
            const auto& clip = doc.clips[pending.back()].get();
            pending.pop_back();
            const auto id = clip.idOr();
            if (unit.contains(id)) { continue; }
            unit.insert(id);
            if (blocked(clip)) { return true; }
            if (const auto link = clip.linkIdOr(); !link.isEmpty()) {
                for (const auto j : byLink.value(link)) { pending.push_back(j); }
            }
            if (clip.mediaTypeOr() == u"group") {
                for (const auto j : childrenByParent.value(id)) { pending.push_back(j); }
            }
        }
    }
    return false;
}

// The parameters of one call, checked before anything changes.
struct Prepared {
    std::optional<QStringList> selection;
    QString editClip;
    QString editEdge;
    std::optional<double> playhead;
    std::optional<double> rangeIn;
    std::optional<double> rangeOut;
    QString gapTrack;
    std::optional<double> gapTime;
    QVariantMap context;
    QJsonObject payload;
    QString error;
};
// Normalize unambiguous naming aliases (clip_id/clipId/target, time_ms/timeMs/atMs, track_id/trackId, marker_id/markerId)
// when the caller used a sibling name and the command declares exactly one canonical name in that group.
QJsonObject normalizeParamAliases(const Command& command, QJsonObject params) {
    static const QList<QStringList> groups{
        {QStringLiteral("clip_id"), QStringLiteral("clipId"), QStringLiteral("target")},
        {QStringLiteral("time_ms"), QStringLiteral("timeMs"), QStringLiteral("atMs"), QStringLiteral("at_ms")},
        {QStringLiteral("track_id"), QStringLiteral("trackId")},
        {QStringLiteral("marker_id"), QStringLiteral("markerId")},
    };
    const auto declared = [&](const QString& name) {
        return std::ranges::any_of(command.params, [&](const Param& p) { return p.name == name; });
    };
    for (const auto& group : groups) {
        QString canonical;
        int declaredCount = 0;
        for (const auto& name : group) {
            if (declared(name)) {
                canonical = name;
                ++declaredCount;
            }
        }
        if (declaredCount != 1 || params.contains(canonical)) { continue; }
        for (const auto& alias : group) {
            if (alias == canonical || !params.contains(alias)) { continue; }
            params.insert(canonical, params.take(alias));
            break;
        }
    }
    return params;
}

// `raw` encodes the document JSON on the first call. Only an effect id and a text style read it.
Prepared prepare(const Command& command, const QJsonObject& rawParams, const schema::Document& doc,
                 const std::function<const QJsonObject&()>& raw) {
    const QJsonObject params = normalizeParamAliases(command, rawParams);
    Prepared out;
    for (auto it = params.begin(); it != params.end(); ++it) {
        if (std::ranges::none_of(command.params, [&](const Param& param) { return param.name == it.key(); })) {
            QStringList names;
            for (const auto& param : command.params) { names.append(param.name); }
            out.error = QStringLiteral("%1 does not take %2. Its parameters: %3.").arg(command.id, it.key(), names.isEmpty() ? QStringLiteral("none") : names.join(", "));
            return out;
        }
    }
    // The id lists, built on the first parameter that names a resource of that kind.
    std::optional<QStringList> clipIdList, trackIdList, markerIdList;
    const auto clipIds = [&]() -> const QStringList& {
        if (!clipIdList) {
            clipIdList.emplace();
            clipIdList->reserve(static_cast<qsizetype>(doc.clips.size()));
            for (const auto& clip : doc.clips) { clipIdList->append(clip->idOr()); }
        }
        return *clipIdList;
    };
    const auto trackIds = [&]() -> const QStringList& {
        if (!trackIdList) {
            trackIdList.emplace();
            for (const auto& track : doc.tracks) { trackIdList->append(track->idOr()); }
        }
        return *trackIdList;
    };
    const auto markerIds = [&]() -> const QStringList& {
        if (!markerIdList) {
            markerIdList.emplace();
            for (const auto& marker : doc.markers) { markerIdList->append(marker.idOr()); }
        }
        return *markerIdList;
    };
    const auto oneId = [&out](const QJsonValue& value, const QStringList& ids, const QString& noun, const QString& name) -> QString {
        if (!value.isString()) {
            out.error = name + " must be a string id.";
            return {};
        }
        const auto resolved = resolveResource(value.toString(), ids, noun);
        out.error = resolved.error;
        return resolved.id;
    };
    const auto manyIds = [&out, &oneId](const QJsonValue& value, const QStringList& ids, const QString& noun, const QString& name) -> QStringList {
        if (!value.isArray() || value.toArray().isEmpty()) {
            out.error = name + " must be a non-empty list of ids.";
            return {};
        }
        QStringList result;
        for (const auto& item : value.toArray()) {
            result.append(oneId(item, ids, noun, name));
            if (!out.error.isEmpty()) { return {}; }
        }
        result.removeDuplicates();
        return result;
    };
    for (const auto& param : command.params) {
        const auto value = params.value(param.name);
        const auto key = param.key.isEmpty() ? param.name : param.key;
        if (!params.contains(param.name)) {
            if (param.required) {
                out.error = QStringLiteral("%1 needs %2.").arg(command.id, param.name);
                return out;
            }
            continue;
        }
        std::optional<double> number;
        switch (param.kind) {
        case ParamKind::NullableNumber:
            if (value.isNull()) { break; }
            [[fallthrough]];
        case ParamKind::Playhead:
        case ParamKind::RangeIn:
        case ParamKind::RangeOut:
        case ParamKind::GapTime:
        case ParamKind::ContextTime:
        case ParamKind::Number:
            if (!value.isDouble() || !std::isfinite(value.toDouble()) || value.toDouble() < param.min || value.toDouble() > param.max) {
                out.error = std::isfinite(param.max) ? QStringLiteral("%1 must be a number from %2 to %3.").arg(param.name).arg(param.min).arg(param.max)
                    : std::isfinite(param.min)       ? QStringLiteral("%1 must be a number of at least %2.").arg(param.name).arg(param.min)
                                                     : QStringLiteral("%1 must be a number.").arg(param.name);
                return out;
            }
            number = value.toDouble();
            break;
        default:
            break;
        }
        switch (param.kind) {
        case ParamKind::Selection: out.selection = manyIds(value, clipIds(), "Clip", param.name); break;
        case ParamKind::EditClip: out.editClip = oneId(value, clipIds(), "Clip", param.name); break;
        case ParamKind::GapTrack: out.gapTrack = oneId(value, trackIds(), "Track", param.name); break;
        case ParamKind::EditEdge:
            if (!param.choices.contains(value.toString())) { out.error = QStringLiteral("%1 must be one of %2.").arg(param.name, param.choices.join(", ")); }
            out.editEdge = value.toString();
            break;
        case ParamKind::Playhead: out.playhead = number; break;
        case ParamKind::RangeIn: out.rangeIn = number; break;
        case ParamKind::RangeOut: out.rangeOut = number; break;
        case ParamKind::GapTime: out.gapTime = number; break;
        case ParamKind::ContextClip: out.context.insert(key, oneId(value, clipIds(), "Clip", param.name)); break;
        case ParamKind::ContextTrack: out.context.insert(key, oneId(value, trackIds(), "Track", param.name)); break;
        case ParamKind::ContextTime: out.context.insert(key, *number); break;
        case ParamKind::ContextMarker: {
            const auto id = oneId(value, markerIds(), "Marker", param.name);
            if (!out.error.isEmpty()) { return out; }
            out.context.insert(key, id);
            for (const auto& marker : doc.markers) {
                if (marker.idOr() == id) { out.context.insert("timeMs", marker.timeMsOr()); }
            }
            break;
        }
        case ParamKind::ClipId: out.payload.insert(key, oneId(value, clipIds(), "Clip", param.name)); break;
        case ParamKind::ClipIds: out.payload.insert(key, QJsonArray::fromStringList(manyIds(value, clipIds(), "Clip", param.name))); break;
        case ParamKind::TrackId: out.payload.insert(key, oneId(value, trackIds(), "Track", param.name)); break;
        case ParamKind::TrackIds: out.payload.insert(key, QJsonArray::fromStringList(manyIds(value, trackIds(), "Track", param.name))); break;
        case ParamKind::MarkerIds: out.payload.insert(key, QJsonArray::fromStringList(manyIds(value, markerIds(), "Marker", param.name))); break;
        case ParamKind::Number: out.payload.insert(key, *number); break;
        case ParamKind::NullableNumber:
            out.payload.insert(key, value.isNull() ? QJsonValue(QJsonValue::Null) : QJsonValue(*number));
            break;
        case ParamKind::NullableObject:
            if (!value.isNull() && !value.isObject()) { out.error = param.name + " must be an object or null."; }
            out.payload.insert(key, value);
            break;
        case ParamKind::NullableText:
            if (!value.isNull() && !value.isString()) { out.error = param.name + " must be text or null."; }
            out.payload.insert(key, value);
            break;
        case ParamKind::Array:
            if (!value.isArray()) { out.error = param.name + " must be an array."; }
            out.payload.insert(key, value);
            break;
        case ParamKind::Object:
            if (!value.isObject()) { out.error = param.name + " must be an object."; }
            out.payload.insert(key, value);
            break;
        case ParamKind::Boolean:
            if (!value.isBool()) { out.error = param.name + " must be true or false."; }
            out.payload.insert(key, value);
            break;
        case ParamKind::Text:
            if (!value.isString()) { out.error = param.name + " must be text."; }
            out.payload.insert(key, value);
            break;
        case ParamKind::Choice:
            if (!param.choices.contains(value.toString())) { out.error = QStringLiteral("%1 must be one of %2.").arg(param.name, param.choices.join(", ")); }
            out.payload.insert(key, value);
            break;
        case ParamKind::EffectId: {
            const auto id = oneId(value, idsIn(effectsIn(raw(), out.payload)), "Effect", param.name);
            out.payload.insert(key, id);
            break;
        }
        case ParamKind::Patch: {
            auto patch = value.toObject();
            if (!value.isObject() || patch.isEmpty()) { out.error = param.name + " must be an object with fields to set."; }
            for (auto it = patch.begin(); it != patch.end() && out.error.isEmpty(); ++it) {
                if (!param.choices.contains(it.key())) {
                    out.error = QStringLiteral("%1 can't set %2. It can set %3.").arg(param.name, it.key(), param.choices.join(", "));
                } else if (const auto problem = patchFieldError(it.key(), it.value()); !problem.isEmpty()) {
                    out.error = QStringLiteral("%1.%2 %3.").arg(param.name, it.key(), problem);
                }
            }
            if (patch.contains("textStyle") && out.error.isEmpty()) {
                // The document needs a whole style, so a change keeps the fields it doesn't name.
                const auto changes = patch.value("textStyle").toObject();
                out.error = textStyleError(changes);
                QJsonObject style;
                for (const auto& row : raw().value("clips").toArray()) {
                    if (row.toObject().value("id") == out.payload.value("clipId")) { style = row.toObject().value("textStyle").toObject(); }
                }
                if (style.isEmpty() && out.error.isEmpty()) { out.error = "Only a text clip has a textStyle."; }
                for (auto it = changes.begin(); it != changes.end(); ++it) { style.insert(it.key(), it.value()); }
                patch.insert("textStyle", style);
            }
            out.payload.insert(key, patch);
            break;
        }
        }
        if (!out.error.isEmpty()) { return out; }
    }
    if (out.editClip.isEmpty() != out.editEdge.isEmpty()) { out.error = "clip_id and edge go together."; }
    if (out.gapTrack.isEmpty() != !out.gapTime) { out.error = "gap_track_id and gap_at_ms go together."; }
    if (out.rangeIn && out.rangeOut && *out.rangeOut <= *out.rangeIn) { out.error = "outMs must be after inMs."; }
    if (out.selection && !out.gapTrack.isEmpty()) { out.error = "Pass clip_ids or a gap, not both."; }
    return out;
}

// What a call set up before its action ran. A call that doesn't run puts it back.
class ViewSetup {
public:
    ViewSetup(ClipGestureController& gestures, PlaybackClock& clock)
        : m_gestures(gestures), m_clock(clock), m_selection(gestures.selection()), m_gap(gestures.selectedGap()), m_edit(gestures.selectedEdit()),
          m_playhead(clock.currentTimeMs()) {
        if (auto* view = gestures.viewState()) {
            m_in = view->rangeInMs();
            m_out = view->rangeOutMs();
        }
    }
    QString apply(const Prepared& prepared) {
        if (prepared.playhead) {
            m_seeked = true;
            m_clock.seek(*prepared.playhead);
        }
        if (prepared.rangeIn || prepared.rangeOut) {
            auto* view = m_gestures.viewState();
            if (!view) { return QStringLiteral("The timeline view is not ready."); }
            m_ranged = true;
            if (prepared.rangeIn && prepared.rangeOut) { view->clearRange(); }
            if (prepared.rangeIn) { view->setRangeIn(*prepared.rangeIn); }
            if (prepared.rangeOut) { view->setRangeOut(*prepared.rangeOut); }
        }
        if (prepared.selection) {
            m_selected = true;
            m_gestures.setSelection(*prepared.selection);
        }
        if (!prepared.editClip.isEmpty()) {
            m_selected = true;
            m_gestures.selectEdit(prepared.editClip, prepared.editEdge);
        }
        if (!prepared.gapTrack.isEmpty()) {
            m_selected = true;
            if (!m_gestures.selectGapAt(prepared.gapTrack, *prepared.gapTime)) {
                return QStringLiteral("There is no gap at %1 ms on that track, or the track is locked.").arg(*prepared.gapTime);
            }
        }
        return {};
    }
    // For a handler that changed the view itself before refusing.
    void restoreAll() {
        m_selected = m_ranged = m_seeked = true;
        restore();
    }
    void restore() {
        if (m_selected) {
            m_gestures.setSelection(m_selection);
            if (!m_gap.isEmpty()) { m_gestures.selectGapAt(m_gap.value("trackId").toString(), m_gap.value("startMs").toDouble()); }
            if (!m_edit.isEmpty()) { m_gestures.selectEdit(m_edit.value("clipId").toString(), m_edit.value("edge").toString()); }
        }
        if (m_ranged) {
            auto* view = m_gestures.viewState();
            view->clearRange();
            if (m_in >= 0) { view->setRangeIn(m_in); }
            if (m_out >= 0) { view->setRangeOut(m_out); }
        }
        if (m_seeked) { m_clock.seek(m_playhead); }
    }
private:
    ClipGestureController& m_gestures;
    PlaybackClock& m_clock;
    QStringList m_selection;
    QVariantMap m_gap;
    QVariantMap m_edit;
    double m_playhead = 0;
    double m_in = -1;
    double m_out = -1;
    bool m_seeked = false;
    bool m_ranged = false;
    bool m_selected = false;
};
bool runAction(const Command& command, ClipGestureController& gestures, const QVariantMap& context) {
    const auto* entry = shellEntry(command.id);
    return entry && entry->run ? entry->run(context) : gestures.runAction(command.id, context);
}
// The longest known source of each clip that has one, as the transition edits take it.
QJsonObject knownSourceLimits(TimelineModel& model) {
    QJsonObject limits;
    for (const auto& clip : model.timeline().clips) {
        if (clip.mediaType != nt::MediaType::Video && clip.mediaType != nt::MediaType::Audio) { continue; }
        const auto& path = clip.mediaType == nt::MediaType::Audio && !clip.audioPath.empty() ? clip.audioPath : clip.mediaPath;
        if (const auto limit = nt::wiring::knownSourceDuration(QString::fromStdString(path))) { limits.insert(QString::fromStdString(clip.id), *limit); }
    }
    return limits;
}
QJsonObject editPayload(const Command& command, const Prepared& prepared, ClipGestureController& gestures, TimelineModel& model) {
    auto payload = prepared.payload;
    for (auto it = command.fixed.begin(); it != command.fixed.end(); ++it) {
        if (!payload.contains(it.key())) { payload.insert(it.key(), it.value()); }
    }
    if (command.linked) { payload.insert("linked", gestures.linkedSelection()); }
    if (command.sourceLimit) {
        if (const double limit = gestures.sourceCapMs(payload.value("clipId").toString(payload.value("target").toString())); limit >= 0) { payload.insert("maxSourceDurationMs", limit); }
    }
    if (command.sourceLimits) { payload.insert("sourceCaps", knownSourceLimits(model)); }
    return payload;
}
} // namespace

QSet<QString> registeredCommandIds() {
    nt::midi::registerJuceInstrumentEdits();
    QSet<QString> ids = ClipGestureController::availableActions();
    for (const auto& entry : app::shellMenuEntries()) { ids.insert(entry.action); }
    for (const auto& item : app::menuItems()) { ids.insert(item.action); }
    for (const auto& edit : app::editRegistrations()) { ids.insert(edit.name); }
    for (const auto& command : commands::allowedCommands()) {
        if (command.runs == Runs::Query) { ids.insert(command.id); }
    }
    return ids;
}
CommandAudit auditCommands(const QSet<QString>& registered) {
    CommandAudit audit;
    const auto& denied = commands::deniedCommands();
    QSet<QString> allowed;
    for (const auto& command : commands::allowedCommands()) {
        allowed.insert(command.id);
        if (denied.contains(command.id)) { audit.conflicting.append(command.id); }
        if (!registered.contains(command.id)) { continue; }
        const bool runnable = command.runs == Runs::Query || (command.runs == Runs::Edit ? bool(app::findEdit(command.id))
                                                         : ClipGestureController::availableActions().contains(command.id) ||
                                                               (shellEntry(command.id) && shellEntry(command.id)->run));
        if (!runnable) { audit.unrunnable.append(command.id); }
    }
    for (const auto& id : registered) {
        if (!allowed.contains(id) && !denied.contains(id)) { audit.unlisted.append(id); }
    }
    for (const auto& id : allowed) {
        if (!registered.contains(id)) { audit.stale.append(id); }
    }
    for (auto it = denied.begin(); it != denied.end(); ++it) {
        if (!registered.contains(it.key())) { audit.stale.append(it.key()); }
    }
    audit.allowed = int(allowed.size());
    audit.denied = int(denied.size());
    for (auto* list : {&audit.unlisted, &audit.stale, &audit.conflicting, &audit.unrunnable}) { list->sort(); }
    return audit;
}
void foldUndoEntries(TimelineModel& model, int indexBefore, const QString& label) {
    auto* stack = model.undoStack();
    if (stack->index() - indexBefore <= 1) { return; }
    const auto after = model.documentObject();  // json-boundary: the applyEdit payload takes the whole document
    stack->setIndex(indexBefore);
    if (model.applyEdit(QStringLiteral("assistant.foldedCommand"), {{"document", after}})) {
        const_cast<QUndoCommand*>(stack->command(stack->index() - 1))->setText(label);
    }
}

AssistantCommands::AssistantCommands(TimelineModel& model, PlaybackClock& clock, QObject* parent)
    : QObject(parent), m_model(model), m_clock(clock), m_scopes(new ScopesController(this)),
      m_receiver(nodetool::qt::Receiver::create(this)) {
    m_encoder.setMaxThreadCount(1);
}
AssistantCommands::~AssistantCommands() {
    m_sharedTask.cancel();
    m_pluginStop.request_stop();
    m_encoder.waitForDone();
    QCoreApplication::removePostedEvents(this, QEvent::MetaCall);
}
void AssistantCommands::setEditor(QObject* editor) {
    m_editor = editor;
    // The first reply builds the summary of every clip and marker. Build them when the event
    // loop is idle after the editor opens, so the first Assistant edit costs no more than the next.
    QTimer::singleShot(0, this, [this] {
        if (auto* gestures = this->gestures()) { state(*gestures); }
    });
}
ClipGestureController* AssistantCommands::gestures() const {
    auto* root = qobject_cast<QQuickItem*>(m_editor);
    return root ? qobject_cast<ClipGestureController*>(nt::wiring::w::findItem(root, QStringLiteral("clipGestures"))) : nullptr;
}
FrameCapture* AssistantCommands::capture() const {
    return m_editor ? m_editor->property("frameCapture").value<FrameCapture*>() : nullptr;
}
QString AssistantCommands::timelineId() const {
    const auto id = m_model.timeline().document().idOr();
    return id.isEmpty() ? QStringLiteral("native-local:%1").arg(m_model.documentGeneration()) : id;
}
QString backgroundEditName(const QString& commandId) {
    if (commandId == u"assist.removeFillers") { return commandId; }
    if (commandId == u"matchLoudness") { return QStringLiteral("setClipsVolumeDb"); }
    if (commandId == u"duckMusic") { return QStringLiteral("applyDucking"); }
    return {};
}
QVariantList AssistantCommands::tools() {
    const auto tool = [](const QString& name, const QString& description, QVariantMap properties, QStringList required) {
        properties.insert("timeline_id", QVariantMap{{"type", "string"}});
        required.prepend("timeline_id");
        return QVariantMap{{"name", name},
                           {"description", description},
                           {"parameters", QVariantMap{{"type", "object"}, {"properties", properties}, {"required", required}, {"additionalProperties", false}}}};
    };
    const QVariantMap atMs{{"type", "number"}, {"description", "Timeline time in ms. Defaults to the playhead."}};
    QVariantList out{
        tool("ui_timeline_list_commands",
             "List the editor commands ui_timeline_run_command can run: ripple, trims, lift and extract, transitions, groups, speed, tracks, effects, "
             "captions, markers and view changes. Each has an id, label, parameters and whether it is enabled now. A command disabled for want of a "
             "selection can still run when you pass clip_ids. Use filter to keep the list short.",
             {{"filter", QVariantMap{{"type", "string"}, {"description", "Only ids or labels containing this text."}}},
              {"enabled_only", QVariantMap{{"type", "boolean"}, {"description", "Only commands that can run now."}}}},
             {}),
        tool("ui_timeline_run_command",
             "Run one editor command from ui_timeline_list_commands. One call is one undo entry, and the undo command reverses it. Returns whether the "
             "document changed, the undo entry and the new state. Ids are the ones ui_timeline_get_state returns, or their first 12 characters. A command "
             "that can't run returns an error and changes nothing. When the result says staged, the edit waits in the person's Assistant Review panel "
             "and the document does not change until they keep it. " + AssistantReview::checkSentence(AssistantReview::storedCheckLevel()),
             {{"command", QVariantMap{{"type", "string"}, {"description", "The command's id."}}},
              {"params", QVariantMap{{"type", "object"}, {"description", "The parameters the command lists."}}},
              {"needs_review", QVariantMap{{"type", "boolean"}, {"description", "Ask the person to look at this edit before keeping it."}}},
              {"review_reason", QVariantMap{{"type", "string"}, {"description", "Why it needs their look, in one short sentence."}}},
              {"summary", QVariantMap{{"type", "string"}, {"description", "What the edit does, in one short line for the review card."}}}},
             {"command"}),
        tool("ui_timeline_read_scopes",
             "Read scope numbers for the composited frame at a time: per-channel and luma levels in percent, plus waveform, parade, histogram and vectorscope "
             "data. Use it to check exposure and colour after an edit.",
             {{"atMs", atMs},
              {"scopes", QVariantMap{{"type", "array"}, {"items", QVariantMap{{"type", "string"}, {"enum", QVariantList{"waveform", "parade", "histogram", "vectorscope"}}}},
                                     {"description", "Which scopes. Defaults to all."}}},
              {"columns", QVariantMap{{"type", "number"}, {"description", "Waveform and parade columns, 1 to 512. Defaults to 8."}}},
              {"peaks", QVariantMap{{"type", "number"}, {"description", "Vectorscope peaks, 1 to 64. Defaults to 8."}}},
              {"bins", QVariantMap{{"type", "boolean"}, {"description", "Include all 256 histogram bins. Defaults to false."}}}},
             {}),
        tool("ui_timeline_capture_frame", "Capture the composited frame at a time as an image, to check the result of an edit.",
             {{"atMs", atMs},
              {"width", QVariantMap{{"type", "number"}, {"description", "Image width in pixels, up to 1920. Defaults to 640."}}}},
             {}),
    };
    out.append(nt::music::assistant::tools());
    out.append(sharedtools::toolDescriptions());
    return out;
}
bool AssistantCommands::handles(const QString& name) {
    return name == u"ui_timeline_list_commands" || name == u"ui_timeline_run_command" || name == u"ui_timeline_read_scopes" || name == u"ui_timeline_capture_frame" ||
           nt::music::assistant::handles(name) || sharedtools::isRemote(name);
}
QVariantMap AssistantCommands::execute(const QString& name, const QVariantMap& args, const QString& callId) {
    m_replyState.reset();
    const auto json = QJsonObject::fromVariantMap(args);
    if (!json.value("timeline_id").isString() || !resolveId(json.value("timeline_id").toString(), {timelineId()})) {
        return failure("This timeline is not open in the editor.").toVariantMap();
    }
    if (sharedtools::isRemote(name)) { return runSharedTool(name, json, callId).toVariantMap(); }
    if (nt::audio::vst::isPluginTool(name)) {
        auto* editor = gestures();
        if (nt::audio::vst::pluginToolMutates(name)) {
            if (!editor || !editor->gestureKind().isEmpty() || editor->trimMode()->active()) {
                return failure("Finish the current timeline gesture first.").toVariantMap();
            }
            if (m_model.readOnly()) { return failure("This timeline is read-only.").toVariantMap(); }
            if (auto* takes = TakeSwitcher::forTimeline(&m_model); takes && takes->recording()) {
                return failure("Stop take recording first.").toVariantMap();
            }
        }
        if (callId.isEmpty()) { return failure("Plugin tools require an asynchronous call id.").toVariantMap(); }
        // D21: the capture is the root pointer. The worker encodes it (D8).
        const auto captured = m_model.documentSnapshot();
        // Shared ownership keeps the process client alive until the worker finishes.
        const auto client = nt::audio::vst::sharedVstHostClient();
        const QPointer<AssistantCommands> self(this);
        m_encoder.start([self, client, captured, name, json, callId, stop = m_pluginStop.get_token()] {
            const QJsonObject snapshot = captured ? captured->toJson() : QJsonObject{};  // json-boundary: the plugin process reads the document
            auto outcome = nt::audio::vst::runPluginTool(name, json, snapshot, *client, stop);
            const bool changed = outcome.document != snapshot;
            if (stop.stop_requested() || !self) { return; }
            QMetaObject::invokeMethod(self, [self, captured, changed, outcome = std::move(outcome), callId]() mutable {
                if (!self) { return; }
                if (outcome.result.value("ok").toBool() && changed) {
                    auto* currentEditor = self->gestures();
                    auto* takes = TakeSwitcher::forTimeline(&self->m_model);
                    // A pointer comparison: an undo back to the captured root passes.
                    if (self->m_model.readOnly() || self->m_model.documentSnapshot() != captured || !currentEditor ||
                        !currentEditor->gestureKind().isEmpty() || currentEditor->trimMode()->active() || (takes && takes->recording())) {
                        outcome.result = failure("The timeline changed while the plugin request ran. Read its state and retry.");
                    } else if (self->m_model.applyEdit(QStringLiteral("Edit plugin"), {}, nt::app::Edit(
                        [next = outcome.document](const nt::schema::Root& root, const QJsonObject&) -> nt::app::EditResult {
                            // A typed edit outside the registry: decode the reply, keep every equal node.
                            const auto fresh = std::make_shared<const nt::schema::Document>(nt::schema::Document::fromJson(next));  // json-boundary: the plugin process reply
                            return {nt::app::reconcile(root, fresh), {}};
                        })) == 0) {
                        outcome.result = failure("Could not save the plugin edit.");
                    }
                }
                emit self->toolCompleted(callId, outcome.result.toVariantMap());
            }, Qt::QueuedConnection);
        });
        return {{"ok", true}, {"deferred", true}};
    }
    QJsonObject result;
    if (name == u"ui_timeline_list_commands") { result = listCommands(json); }
    else if (name == u"ui_timeline_run_command") {
        // When add_media_clip receives a video/audio asset with null/missing duration, probe the
        // underlying media off the UI thread so the clip gets its real duration instead of 4000ms.
        if (!callId.isEmpty() && json.value("command").toString() == u"add_media_clip") {
            const auto params = json.value("params").toObject();
            const auto asset = params.value("asset").toObject();
            const auto assetId = asset.value("id").toString();
            const auto mediaType = nt::assets::assetMediaType(asset);
            const auto dur = asset.value("duration");
            const auto metaDur = asset.value("metadata").toObject().value("duration");
            const bool hasDur = (dur.isDouble() && dur.toDouble() > 0) || (metaDur.isDouble() && metaDur.toDouble() > 0);
            if (!assetId.isEmpty() && (mediaType == u"video" || mediaType == u"audio") && !hasDur) {
                if (auto host = nt::server::activeTimelineHost(); host && host->media()) {
                    auto media = host->media();
                    const QPointer<AssistantCommands> self(this);
                    m_encoder.start([self, media = std::move(media), assetId = assetId.toStdString(), json, callId,
                                     stop = m_pluginStop.get_token()] {
                        double probedSec = 0.0;
                        const nodetool::MediaRef ref{nodetool::MediaRef::Kind::Asset, assetId};
                        auto acquired = media->acquire(ref, {nodetool::MediaUse::Picture, nodetool::Priority::Interactive}).wait(stop);
                        if (acquired) {
                            const auto facts = nt::assets::probePreviewMedia(acquired.value(), stop);
                            if (facts.durationMs > 0) { probedSec = facts.durationMs / 1000.0; }
                        }
                        if (stop.stop_requested() || !self) { return; }
                        QMetaObject::invokeMethod(self, [self, json, probedSec, callId]() {
                            if (!self) { return; }
                            QJsonObject next = json;
                            if (probedSec > 0) {
                                auto updatedParams = next.value("params").toObject();
                                auto updatedAsset = updatedParams.value("asset").toObject();
                                updatedAsset.insert("duration", probedSec);
                                updatedParams.insert("asset", updatedAsset);
                                next.insert("params", updatedParams);
                            }
                            self->m_replyState.reset();
                            auto reply = self->runCommand(next).toVariantMap();
                            if (self->m_replyState) {
                                reply.insert("state", *std::exchange(self->m_replyState, std::nullopt));
                            }
                            emit self->toolCompleted(callId, reply);
                        }, Qt::QueuedConnection);
                    });
                    return {{"ok", true}, {"deferred", true}};
                }
            }
        }
        result = runCommand(json);
    }
    else if (name == u"ui_timeline_read_scopes") { result = readScopes(json, callId); }
    else if (name == u"ui_timeline_capture_frame") { result = captureFrame(json, callId); }
    // The music panel's own submission, on the timeline's one job module (GN-8).
    else if (nt::music::assistant::handles(name)) {
        nt::music::assistant::EditState editState;
        if (nt::midi::isStepPatternTool(name) && nt::midi::canonicalStepPatternOp(name) != u"get_pattern") {
            auto* editor = gestures();
            if (!editor) return failure("The editor is still loading. Try again in a moment.").toVariantMap();
            editState.dragging = !editor->gestureKind().isEmpty();
            editState.trimming = editor->trimMode()->active();
            if (auto* takes = TakeSwitcher::forTimeline(&m_model)) editState.recordingTakes = takes->recording();
        }
        result = nt::music::assistant::run(name, json, m_model, *nt::music::MusicJobs::forTimeline(&m_model), editState);
    }
    else { result = failure("This native editor does not implement that capability."); }
    auto reply = result.toVariantMap();
    if (m_replyState) {
        reply.insert("state", *std::exchange(m_replyState, std::nullopt));
    }
    return reply;
}
QVariantMap AssistantCommands::state(ClipGestureController& gestures) const {
    const auto& doc = m_model.timeline().document();
    const auto sameNode = [](const auto& a, const auto& b) { return &a.get() == &b.get(); };
    if (!std::equal(m_summaryClipRows.begin(), m_summaryClipRows.end(), doc.clips.begin(), doc.clips.end(), sameNode)) {
        const auto summaryOf = [this](const nt::schema::Box<nt::schema::TimelineClip>& box) {
            const auto& clip = box.get();
            const auto id = clip.idOr();
            if (const auto cached = m_clipSummaries.constFind(id); cached != m_clipSummaries.cend() && &cached->node.get() == &clip) {
                return cached->value;
            }
            QJsonObject summary{{"id", id}, {"trackId", clip.trackIdOr()}, {"name", clip.nameOr()}, {"mediaType", clip.mediaTypeOr()},
                                {"startMs", clip.startMsOr()}, {"durationMs", clip.durationMsOr()}};
            if (clip.inPointMs) { summary.insert("inPointMs", *clip.inPointMs); }
            if (clip.outPointMs) { summary.insert("outPointMs", *clip.outPointMs); }
            if (clip.loopLengthMs()) { summary.insert("loopLengthMs", *clip.loopLengthMs()); }
            if (clip.transpose()) { summary.insert("transpose", static_cast<qint64>(*clip.transpose())); }
            if (clip.velocityOffset()) { summary.insert("velocityOffset", static_cast<qint64>(*clip.velocityOffset())); }
            if (clip.quantize()) { summary.insert("quantize", clip.quantize()->get().toJson()); }  // json-boundary: assistant reply payload
            if (clip.labelColor()) { summary.insert("labelColor", *clip.labelColor()); }
            QVariant value = summary.toVariantMap();
            m_clipSummaries.insert(id, {box, value});
            return value;
        };
        if (m_summaryClipRows.size() == doc.clips.size()) {
            // The same rows in the same order: replace only the rows whose node changed.
            auto old = m_summaryClipRows.begin();
            qsizetype index = 0;
            for (const auto& box : doc.clips) {
                if (!sameNode(*old, box)) { m_summaryClips[index] = summaryOf(box); }
                ++old;
                ++index;
            }
        } else {
            QVariantList clips;
            clips.reserve(static_cast<qsizetype>(doc.clips.size()));
            for (const auto& box : doc.clips) { clips.append(summaryOf(box)); }
            m_summaryClips = std::move(clips);
        }
        m_summaryClipRows = doc.clips;
        // Drop the summaries of removed clips once they outnumber the clips.
        if (m_clipSummaries.size() > 2 * static_cast<qsizetype>(doc.clips.size()) + 64) {
            QHash<QString, ClipSummary> kept;
            for (const auto& box : doc.clips) {
                if (const auto found = m_clipSummaries.constFind(box->idOr()); found != m_clipSummaries.cend()) { kept.insert(found.key(), *found); }
            }
            m_clipSummaries = std::move(kept);
        }
    }
    if (!m_summaryMarkerRows || !(*m_summaryMarkerRows == doc.markers)) {
        QHash<QString, std::pair<nt::schema::TimelineMarker, QVariant>> summaries;
        summaries.reserve(static_cast<qsizetype>(doc.markers.size()));
        QVariantList markers;
        markers.reserve(static_cast<qsizetype>(doc.markers.size()));
        for (const auto& marker : doc.markers) {
            const auto id = marker.idOr();
            QVariant value;
            if (const auto cached = m_markerSummaries.constFind(id); cached != m_markerSummaries.cend() && cached->first == marker) {
                value = cached->second;
            } else {
                value = marker.toJson().toVariantMap();  // json-boundary: assistant reply payload
            }
            summaries.insert(id, {marker, value});
            markers.append(value);
        }
        m_markerSummaries = std::move(summaries);
        m_summaryMarkers = std::move(markers);
        m_summaryMarkerRows = doc.markers;
    }
    QJsonArray tracks;
    for (const auto& box : doc.tracks) {
        const auto& track = box.get();
        tracks.append(QJsonObject{{"id", track.idOr()}, {"name", track.nameOr()}, {"type", track.typeOr()}});
    }
    QJsonObject out{{"timeline_id", timelineId()},
                    {"playheadMs", m_clock.currentTimeMs()},
                    {"durationMs", std::max(m_model.durationMs(), m_model.contentEndMs())},
                    {"selectedClipIds", QJsonArray::fromStringList(gestures.selection())},
                    {"tracks", tracks}};
    if (doc.tempo()) { out.insert("tempo", doc.tempo()->get().toJson()); }  // json-boundary: assistant reply payload
    if (doc.music()) {
        out.insert("music", doc.music()->get().toJson());  // json-boundary: assistant reply payload
    }
    out.insert("autoCrossfadeMs", doc.music() ? doc.music()->get().autoCrossfadeMsOr(10) : 0);
    // Nothing else shows the master effects' ids.
    if (doc.master) { out.insert("master", doc.master->get().toJson()); }  // json-boundary: assistant reply payload
    if (!gestures.selectedGap().isEmpty()) { out.insert("selectedGap", QJsonObject::fromVariantMap(gestures.selectedGap())); }
    if (!gestures.selectedEdit().isEmpty()) { out.insert("selectedEditPoint", QJsonObject::fromVariantMap(gestures.selectedEdit())); }
    if (auto* view = gestures.viewState()) {
        if (view->rangeInMs() >= 0) { out.insert("inMs", view->rangeInMs()); }
        if (view->rangeOutMs() >= 0) { out.insert("outMs", view->rangeOutMs()); }
    }
    auto map = out.toVariantMap();
    map.insert("clips", m_summaryClips);
    map.insert("markers", m_summaryMarkers);
    return map;
}
QJsonObject AssistantCommands::listCommands(const QJsonObject& args) {
    auto* editor = gestures();
    if (!editor) { return failure("The editor is still loading. Try again in a moment."); }
    if (args.contains("filter") && !args.value("filter").isString()) { return failure("filter must be text."); }
    const auto filter = args.value("filter").toString().trimmed();
    const bool enabledOnly = args.value("enabled_only").toBool();
    const bool compact = args.value("compact").toBool(false);
    QJsonArray entries;
    for (const auto& command : commands::allowedCommands()) {
        if (!filter.isEmpty() && !command.id.contains(filter, Qt::CaseInsensitive) && !labelOf(command).contains(filter, Qt::CaseInsensitive)) { continue; }
        const auto entry = commandEntry(command, *editor, compact);
        if (enabledOnly && !entry.value("enabled").toBool()) { continue; }
        entries.append(entry);
    }
    return {{"ok", true}, {"commands", entries}};
}
QJsonObject AssistantCommands::runSharedTool(const QString& name, const QJsonObject& args, const QString& callId) {
    auto* editor = gestures();
    if (!editor) { return failure("The editor is still loading. Try again in a moment."); }
    if (!editor->gestureKind().isEmpty() || editor->trimMode()->active()) { return failure("Finish the current timeline gesture first."); }
    if (m_model.readOnly()) { return failure("This timeline is read-only."); }
    if (callId.isEmpty()) { return failure("Shared timeline tools reply later and need an asynchronous call id."); }
    if (m_sharedBusy) { return failure("Another timeline tool is still running. Wait for its result."); }
    const auto host = nt::server::activeTimelineHost();
    if (!host || host->isLocal() || !host->session()) {
        return failure(name + QStringLiteral(" runs on a NodeTool server. Open this timeline from a server and try again."));
    }
    const auto before = m_model.documentSnapshot();
    const QJsonObject input{{"id", timelineId()},
                            {"document", QJsonDocument::fromJson(m_model.documentJson()).object()},  // json-boundary: the server's tRPC input
                            {"ops", QJsonArray{sharedtools::opOf(name, args)}}};
    m_sharedBusy = true;
    const QPointer<AssistantCommands> self(this);
    m_sharedTask = host->session()
                       ->callTrpc("timeline.applyTools", QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString(), true,  // json-boundary: tRPC request body
                                  nodetool::Priority::Interactive)
                       .then(m_receiver, [self, name, callId, before](nodetool::Result<std::string> answer) {
                           if (!self) { return; }
                           self->m_sharedBusy = false;
                           const auto reply = answer
                               ? self->finishSharedTool(name, before, QJsonDocument::fromJson(QByteArray::fromStdString(answer.value())).object())  // json-boundary: tRPC reply
                               : failure(QString::fromStdString(answer.error().message)).toVariantMap();
                           emit self->toolCompleted(callId, reply);
                       });
    return {{"ok", true}, {"deferred", true}};
}

QVariantMap AssistantCommands::finishSharedTool(const QString& name, const schema::Root& before, const QJsonObject& answer) {
    const auto record = answer.value(u"records").toArray().at(0).toObject();
    if (!record.value(u"ok").toBool()) {
        return failure(record.value(u"error").toString(QStringLiteral("The tool did not run."))).toVariantMap();
    }
    // The server's document has the fields its schema knows. The rest, such as the id, name and
    // size, stay as the editor holds them.
    const auto held = QJsonDocument::fromJson(m_model.documentJson()).object();  // json-boundary: the server's tRPC output
    auto merged = held;
    const auto edited = answer.value(u"document").toObject();
    for (auto it = edited.begin(); it != edited.end(); ++it) { merged.insert(it.key(), it.value()); }
    const auto next = std::make_shared<const schema::Document>(app::parseAndNormalizeDocument(merged));
    QString error;
    const app::Edit apply(app::TypedEdit([&before, &next, &error](const schema::Root& current, const QJsonObject&) -> app::EditResult {
        if (current != before) {
            error = QStringLiteral("The timeline changed while the tool ran, so nothing was applied. Run it again.");
            return {{}, {}};
        }
        return {next, {}};
    }));
    const bool changed = merged != held;
    if (changed && m_model.applyEdit(name.mid(QStringLiteral("ui_timeline_").size()).replace(u'_', u' '), {}, apply) == 0 && !error.isEmpty()) {
        return failure(error).toVariantMap();
    }
    if (!error.isEmpty()) { return failure(error).toVariantMap(); }
    auto* editor = gestures();
    const auto result = record.value(u"result").toObject();
    if (editor && name == u"ui_timeline_select_clip") {
        const auto selected = result.value(u"selected").toObject().value(u"id").toString();
        editor->setSelection(selected.isEmpty() ? QStringList{} : QStringList{selected});
    }
    auto reply = QJsonObject{{"ok", true}, {"changed", changed}, {"result", result}}.toVariantMap();
    if (editor) { reply.insert("state", state(*editor)); }
    return reply;
}

QJsonObject AssistantCommands::runCommand(const QJsonObject& args) {
    auto* editor = gestures();
    if (!editor) { return failure("The editor is still loading. Try again in a moment."); }
    const auto id = args.value("command").toString();
    if (!args.value("command").isString() || id.isEmpty()) { return failure("command must be a command id from ui_timeline_list_commands."); }
    if (const auto denied = commands::deniedCommands().constFind(id); denied != commands::deniedCommands().constEnd()) {
        return failure(QStringLiteral("%1 is not available to the Assistant: %2.").arg(id, *denied));
    }
    const auto* command = findAllowed(id);
    if (!command) { return failure(QStringLiteral("There is no command %1. Read ui_timeline_list_commands.").arg(id)); }
    if (args.contains("params") && !args.value("params").isObject()) { return failure("params must be an object."); }
    if (!editor->gestureKind().isEmpty()) { return failure("The person is dragging in the timeline. Try again when the drag ends."); }
    // A trim in progress would take the command as its own, and commit itself first.
    if (editor->trimMode()->active()) { return failure("The person is in trim mode. Try again when they leave it."); }
    // A recording pass amends one undo entry with every take switch.
    if (auto* takes = TakeSwitcher::forTimeline(&m_model); takes && takes->recording()) { return failure("The person is recording take switches. Try again when they stop."); }
    const auto beforeRoot = m_model.documentSnapshot();
    // The document JSON, for the parameter kinds and JUCE commands that read it.
    std::optional<QJsonObject> beforeJson;
    const auto before = [&]() -> const QJsonObject& {
        if (!beforeJson) { beforeJson = m_model.documentObject(); }  // json-boundary: effect ids, text styles and JUCE commands read JSON
        return *beforeJson;
    };
    auto params = args.value("params").toObject();
    if (id == u"join_clips" && !params.contains("clips")) { params.insert("clips", QJsonArray::fromStringList(editor->selection())); }
    const auto prepared = prepare(*command, params, *beforeRoot, before);
    if (!prepared.error.isEmpty()) { return failure(prepared.error); }
    if (command->runs == Runs::Query) {
        if (id == u"audio.getCpuStats") {
            m_clock.pollAudioCpu();
            return {{"ok", true},
                    {"command", id},
                    {"load", m_clock.audioCpuLoad()},
                    {"peak", m_clock.audioCpuPeak()},
                    {"dropouts", m_clock.audioDropouts()},
                    {"stopOnOverload", m_clock.stopOnAudioOverload()}};
        }
        return nt::midi::juceInstrumentQuery(id, before(), prepared.payload);
    }
    if (id == u"instrument.setJuce" || id == u"instrument.setJuceParameters" || id == u"instrument.setJuceState") {
        const auto error = nt::midi::validateJuceInstrumentEdit(id, before(), prepared.payload);
        if (!error.isEmpty()) { return failure(error); }
    }
    // A raw edit doesn't know about locks, and an action may check only the clip's. The panels and
    // menus check them before calling.
    const auto anyLocked = [&beforeRoot, editor](const QStringList& ids) {
        return anyTargetLocked(*beforeRoot, ids, editor->linkedSelection());
    };
    const QString lockedReason = QStringLiteral("That clip or its track is locked. Unlock it first.");
    auto statePatch = prepared.payload;
    statePatch.remove("clipId");
    statePatch.remove("target");
    const bool unlockOnly = id == u"set_clip_params" && statePatch.size() == 1 &&
        statePatch.value("locked") == QJsonValue(false);
    // The edit checks the owning track's lock even for a clip-only unlock.
    if (command->runs == Runs::Edit && id != u"duplicate_clip" && !unlockOnly) {
        QStringList targets;
        if (const auto clip = prepared.payload.value("clipId"); clip.isString()) { targets.append(clip.toString()); }
        if (const auto clip = prepared.payload.value("target"); clip.isString()) { targets.append(clip.toString()); }
        for (const auto* key : {"clipIds", "selectedIds", "clips"}) {
            for (const auto& clip : prepared.payload.value(QLatin1String(key)).toArray()) { targets.append(clip.toString()); }
        }
        if (anyLocked(targets)) {
            auto refused = failure(lockedReason);
            refused.insert("disabled", true);
            refused.insert("command", id);
            return refused;
        }
    }

    ViewSetup setup(*editor, m_clock);
    const auto disabled = [&](const QString& reason) {
        setup.restore();
        auto result = failure(reason);
        result.insert("disabled", true);
        result.insert("command", id);
        return result;
    };
    if (const auto problem = setup.apply(prepared); !problem.isEmpty()) { return disabled(problem); }
    auto context = menuContext(*editor);
    context.insert(prepared.context);
    if (const auto reason = blockedReason(*command, *editor, context); !reason.isEmpty()) { return disabled(reason); }
    if (command->editsSelection && anyLocked(editor->selection())) { return disabled(lockedReason); }

    auto* stack = m_model.undoStack();
    const int indexBefore = stack->index();
    const auto stagedBefore = m_model.stagedCommits();
    bool ran = false;
    if (command->runs == Runs::Edit) {
        QString editError;
        bool validNoop = false;
        const auto edit = app::findEdit(id);
        if (!edit) { return disabled("The edit is unavailable."); }
        // Keep the registry callable intact so typed edits reach the typed root path.
        const auto payload = editPayload(*command, prepared, *editor, m_model);
        const app::Edit checked(app::TypedEdit(
            [&editError, &validNoop, &edit, &id](const schema::Root& before, const QJsonObject& input) -> app::EditResult {
                try {
                    auto result = edit(before, input);
                    // A move that changes nothing is a failure, as it was in the JSON form of move_clip.
                    validNoop = (!result.root || result.root == before) && id != u"move_clip";
                    return result;
                } catch (const std::exception& error) {
                    editError = QString::fromUtf8(error.what());
                    throw;
                }
            }));
        ran = m_model.applyEdit(id, payload, checked) != 0;
        if (!editError.isEmpty()) { return disabled(editError); }
        ran = ran || (validNoop && !m_model.readOnly());
    } else {
        ran = runAction(*command, *editor, context);
    }
    if (id == u"saveDocument") {
        // Save may process events. Edits made there belong to the person and
        // must neither override the save result nor enter command folding.
        if (!ran) {
            const QString error = m_editor ? m_editor->property("manualSaveError").toString() : QString();
            return failure(error.isEmpty() ? QStringLiteral("Could not save the document.") : error);
        }
        m_replyState = state(*editor);
        return {{"ok", true}, {"command", id}, {"changed", false},
                {"undo", QJsonObject{{"added", false}, {"canUndo", stack->canUndo()},
                                     {"canRedo", stack->canRedo()}, {"undoCount", stack->index()}}}};
    }
    // A staged edit (AssistantReview) leaves the document as it was until the person keeps it.
    const bool changed = m_model.documentSnapshot() != beforeRoot || m_model.stagedCommits() != stagedBefore;
    if (id == u"join_clips" && changed) {
        QStringList joinedSelection;
        const auto targets = prepared.payload.value("clips").toArray();
        for (const auto& box : m_model.timeline().document().clips) {
            const QString clipId = box.get().idOr();
            if (targets.contains(QJsonValue(clipId))) { joinedSelection.append(clipId); }
        }
        editor->setSelection(joinedSelection);
    }
    if (stack->index() - indexBefore > 1) {
        // Stepping back through the entries drops the clips they made from the selection.
        const auto selection = editor->selection();
        foldUndoEntries(m_model, indexBefore, stack->text(indexBefore));
        editor->setSelection(selection);
    }
    const int added = stack->index() - indexBefore;
    if (command->background && !changed && added == 0) {
        // The handler returns true even when it found nothing to work on and started no job.
        auto* roles = AudioRoles::forTimeline(&m_model);
        if (!roles || !roles->busy()) {
            setup.restore();
            const QString nothing = QStringLiteral("%1 found nothing to do on these clips.").arg(id);
            // The job says why it did not start, such as captions without filler words.
            if (roles && roles->messageIsError() && !roles->message().isEmpty()) { return failure(nothing + u' ' + roles->message()); }
            return failure(nothing + QStringLiteral(" Check their audio roles."));
        }
    }
    if ((!ran || command->mustChange) && !changed && added == 0) {
        setup.restoreAll();
        return failure(command->runs == Runs::Edit || command->mustChange ? QStringLiteral("%1 changed nothing. Check clip locks, the ids and the values.").arg(id)
                                                   : QStringLiteral("%1 could not run on the current state. Check the selection, the playhead and clip locks.").arg(id));
    }
    QJsonObject undo{{"added", added > 0}, {"canUndo", stack->canUndo()}, {"canRedo", stack->canRedo()}, {"undoCount", stack->index()}};
    if (stack->canUndo()) { undo.insert("entry", stack->undoText()); }
    QJsonObject result{{"ok", true}, {"command", id}, {"changed", changed}, {"undo", undo}};
    m_replyState = state(*editor);
    if (id == u"join_clips") {
        const auto targets = prepared.payload.value("clips").toArray();
        QJsonArray converted;
        for (const auto& box : beforeRoot->clips) {
            const auto& c = box.get();
            if (targets.contains(QJsonValue(c.idOr())) && c.pattern()) { converted.append(c.idOr()); }
        }
        bool retainsPattern = false;
        for (const auto& box : m_model.timeline().document().clips) {
            const auto& c = box.get();
            retainsPattern = retainsPattern || (targets.contains(QJsonValue(c.idOr())) && c.pattern());
        }
        if (!converted.isEmpty() && !retainsPattern) {
            result.insert("convertedToMidi", true);
            result.insert("convertedPatternClipIds", converted);
        }
    }
    if (command->background) { result.insert("running", true); }
    return result;
}
QJsonObject AssistantCommands::readScopes(const QJsonObject& args, const QString& callId) {
    if (callId.isEmpty()) { return failure("This tool answers later and needs a call id."); }
    auto* frames = capture();
    if (!frames) { return failure("The editor is still loading. Try again in a moment."); }
    const double at = args.contains("atMs") ? args.value("atMs").toDouble(-1) : m_clock.currentTimeMs();
    if (!std::isfinite(at) || at < 0) { return failure("atMs must be a time at or after zero."); }
    if (at > m_model.contentEndMs()) { return failure(QStringLiteral("atMs is after the end of the timeline, at %1 ms.").arg(m_model.contentEndMs())); }
    nt::scopes::NumbersOptions options;
    options.bins = args.value("bins").toBool(false);
    options.columns = args.contains("columns") ? args.value("columns").toInt(options.columns) : options.columns;
    options.peaks = args.contains("peaks") ? args.value("peaks").toInt(options.peaks) : options.peaks;
    static const QStringList known{"waveform", "parade", "histogram", "vectorscope"};
    for (const auto& value : args.value("scopes").toArray()) {
        if (!known.contains(value.toString())) { return failure(QStringLiteral("scopes can be %1.").arg(known.join(", "))); }
        options.scopes.append(value.toString());
    }
    m_scopes->setCapture(frames);
    const auto generation = m_model.documentGeneration();
    // native-rules #12: lambda captures raw this and runs later when the scope reading finishes
    m_scopes->readNumbers(at, options, [this, callId, generation](const QJsonObject& numbers) {
        if (generation != m_model.documentGeneration()) {
            emit toolCompleted(callId, failure("The timeline changed during the reading.").toVariantMap());
            return;
        }
        if (numbers.contains("error")) {
            emit toolCompleted(callId, failure(numbers.value("error").toString()).toVariantMap());
            return;
        }
        auto result = numbers;
        result.insert("ok", true);
        emit toolCompleted(callId, result.toVariantMap());
    });
    return {{"ok", true}, {"deferred", true}};
}
QJsonObject AssistantCommands::captureFrame(const QJsonObject& args, const QString& callId) {
    if (callId.isEmpty()) { return failure("This tool answers later and needs a call id."); }
    auto* frames = capture();
    if (!frames) { return failure("The editor is still loading. Try again in a moment."); }
    const double at = args.contains("atMs") ? args.value("atMs").toDouble(-1) : m_clock.currentTimeMs();
    if (!std::isfinite(at) || at < 0) { return failure("atMs must be a time at or after zero."); }
    if (at > m_model.contentEndMs()) { return failure(QStringLiteral("atMs is after the end of the timeline, at %1 ms.").arg(m_model.contentEndMs())); }
    const double requested = args.contains("width") ? args.value("width").toDouble(-1) : DEFAULT_FRAME_WIDTH;
    if (!std::isfinite(requested) || requested < MIN_FRAME_WIDTH || requested > MAX_FRAME_WIDTH) {
        return failure(QStringLiteral("width must be from %1 to %2.").arg(MIN_FRAME_WIDTH).arg(MAX_FRAME_WIDTH));
    }
    const int width = int(requested);
    const auto generation = m_model.documentGeneration();
    const auto startCapture = [self = QPointer(this), callId, at, width, generation]() {
        if (!self) { return; }
        if (generation != self->m_model.documentGeneration()) {
            emit self->toolCompleted(callId, failure("The timeline changed during the capture.").toVariantMap());
            return;
        }
        auto* liveFrames = self->capture();
        if (!liveFrames) {
            emit self->toolCompleted(callId, failure("The editor is still loading. Try again in a moment.").toVariantMap());
            return;
        }
        liveFrames->captureSequence(at, [self, callId, width, generation](const FrameCaptureResult& frame) {
            if (!self) { return; }
            if (!frame.ok() || generation != self->m_model.documentGeneration()) {
                const auto message = frame.ok() ? QStringLiteral("The timeline changed during the capture.")
                    : frame.cancelled           ? QStringLiteral("The frame capture was cancelled.")
                                                : frame.error;
                emit self->toolCompleted(callId, failure(message).toVariantMap());
                return;
            }
            // Encoding a large frame would stall the interface.
            // native-rules #12: pool job captures a raw QObject pointer and posts to it from the pool thread
            self->m_encoder.start([owner = self.data(), callId, image = frame.image, timeMs = frame.timeMs, width] {
                // Never larger than the frame, and a very tall sequence stays small too.
                const QSize box(std::min(width, image.width()), MAX_FRAME_HEIGHT);
                const auto scaled = image.scaled(box, Qt::KeepAspectRatio, Qt::SmoothTransformation).convertToFormat(QImage::Format_RGB888);
                QByteArray bytes;
                QBuffer buffer(&bytes);
                buffer.open(QIODevice::WriteOnly);
                scaled.save(&buffer, "JPEG", FRAME_JPEG_QUALITY);
                const QJsonObject entry{{"timelineTimeMs", timeMs}, {"width", scaled.width()}, {"height", scaled.height()},
                                        {"dataUrl", QStringLiteral("data:image/jpeg;base64,") + QString::fromLatin1(bytes.toBase64())}};
                const QJsonObject result{{"ok", !bytes.isEmpty()}, {"frames", QJsonArray{entry}}};
                QMetaObject::invokeMethod(owner, [owner, callId, result] { emit owner->toolCompleted(callId, result.toVariantMap()); }, Qt::QueuedConnection);
            });
        });
    };
    if (auto* resolver = ClipMediaResolver::forTimeline(&m_model)) {
        resolver->resolvePending();
        if (resolver->hasPendingMedia()) {
            // Wait up to 10s for newly added clip media to finish resolving before capturing.
            // Shared across the mediaIdle connection and timeout guard on the UI thread only.
            auto fired = std::make_shared<bool>(false);
            auto conn = std::make_shared<QMetaObject::Connection>();
            const auto proceed = [fired, conn, startCapture]() {
                if (*fired) { return; }
                *fired = true;
                QObject::disconnect(*conn);
                startCapture();
            };
            *conn = connect(resolver, &ClipMediaResolver::mediaIdle, this, proceed);
            QTimer::singleShot(10000, this, proceed);
            return {{"ok", true}, {"deferred", true}};
        }
    }
    startCapture();
    return {{"ok", true}, {"deferred", true}};
}
}
