#include "aiassist/SharedTools.h"

#include <QJsonArray>
#include <QJsonDocument>
#include <QSet>
#include <array>
#include <string_view>

namespace nt::aiassist::sharedtools {
namespace {
#include "aiassist/SharedTimelineTools.inc"

const QLatin1StringView kPrefix{"ui_timeline_"};

QJsonObject parseContracts() {
    QByteArray json;
    for (const auto piece : kSharedTimelineToolPieces) { json.append(piece.data(), static_cast<qsizetype>(piece.size())); }
    return QJsonDocument::fromJson(json).object();
}

const QJsonObject& contracts() {
    static const QJsonObject parsed = parseContracts();
    return parsed;
}
}  // namespace

const QStringList& remoteNames() {
    static const QStringList names{
        QStringLiteral("ui_timeline_add_group"),
        QStringLiteral("ui_timeline_add_media_clip"),
        QStringLiteral("ui_timeline_add_midi_clip"),
        QStringLiteral("ui_timeline_add_model3d_clip"),
        QStringLiteral("ui_timeline_add_reframe_keyframe"),
        QStringLiteral("ui_timeline_add_shape_clip"),
        QStringLiteral("ui_timeline_add_text_clip"),
        QStringLiteral("ui_timeline_add_track"),
        QStringLiteral("ui_timeline_animate_clip"),
        QStringLiteral("ui_timeline_apply_model3d_camera_move"),
        QStringLiteral("ui_timeline_apply_progression"),
        QStringLiteral("ui_timeline_bake_model3d_clip"),
        QStringLiteral("ui_timeline_clear_animations"),
        QStringLiteral("ui_timeline_clear_chords"),
        QStringLiteral("ui_timeline_clear_reframe"),
        QStringLiteral("ui_timeline_close_gap"),
        QStringLiteral("ui_timeline_cut_transcript"),
        QStringLiteral("ui_timeline_delete_time"),
        QStringLiteral("ui_timeline_delete_track"),
        QStringLiteral("ui_timeline_detect_chords"),
        QStringLiteral("ui_timeline_duplicate_clip"),
        QStringLiteral("ui_timeline_duplicate_range"),
        QStringLiteral("ui_timeline_fit_notes_to_chords"),
        QStringLiteral("ui_timeline_get_clip_frames"),
        QStringLiteral("ui_timeline_insert_time"),
        QStringLiteral("ui_timeline_join_clips"),
        QStringLiteral("ui_timeline_list_animation_presets"),
        QStringLiteral("ui_timeline_list_harmony_presets"),
        QStringLiteral("ui_timeline_list_instruments"),
        QStringLiteral("ui_timeline_list_progressions"),
        QStringLiteral("ui_timeline_loop_clip"),
        QStringLiteral("ui_timeline_move_track"),
        QStringLiteral("ui_timeline_paste_range"),
        QStringLiteral("ui_timeline_quantize_notes"),
        QStringLiteral("ui_timeline_render_model3d_reference"),
        QStringLiteral("ui_timeline_retarget_format"),
        QStringLiteral("ui_timeline_ripple_delete"),
        QStringLiteral("ui_timeline_scale_velocity"),
        QStringLiteral("ui_timeline_select_clip"),
        QStringLiteral("ui_timeline_set_chords"),
        QStringLiteral("ui_timeline_set_clip_harmony"),
        QStringLiteral("ui_timeline_set_clip_params"),
        QStringLiteral("ui_timeline_set_effects"),
        QStringLiteral("ui_timeline_set_markers_from_beats"),
        QStringLiteral("ui_timeline_set_mask"),
        QStringLiteral("ui_timeline_set_matte"),
        QStringLiteral("ui_timeline_set_model3d_style"),
        QStringLiteral("ui_timeline_set_notes"),
        QStringLiteral("ui_timeline_set_parent"),
        QStringLiteral("ui_timeline_set_reframe_subject"),
        QStringLiteral("ui_timeline_set_tempo"),
        QStringLiteral("ui_timeline_set_time_remap"),
        QStringLiteral("ui_timeline_set_track"),
        QStringLiteral("ui_timeline_set_track_instrument"),
        QStringLiteral("ui_timeline_set_transition"),
        QStringLiteral("ui_timeline_snap_to_beats"),
        QStringLiteral("ui_timeline_stagger_animations"),
        QStringLiteral("ui_timeline_transpose_chords"),
        QStringLiteral("ui_timeline_transpose_clip"),
        QStringLiteral("ui_timeline_trim_clip")};
    return names;
}

bool isRemote(const QString& name) {
    static const QSet<QString> set(remoteNames().cbegin(), remoteNames().cend());
    return set.contains(name);
}

QVariantList toolDescriptions() {
    QVariantList out;
    for (const auto& name : remoteNames()) {
        const auto contract = contracts().value(name).toObject();
        auto parameters = contract.value(u"parameters").toObject();
        auto properties = parameters.value(u"properties").toObject();
        properties.insert(u"timeline_id", QJsonObject{{"type", "string"}});
        parameters.insert(u"properties", properties);
        auto required = parameters.value(u"required").toArray();
        required.prepend(QStringLiteral("timeline_id"));
        parameters.insert(u"required", required);
        out.append(QVariantMap{{"name", name},
                               {"description", contract.value(u"description").toString()},
                               {"parameters", parameters.toVariantMap()}});
    }
    return out;
}

QJsonObject opOf(const QString& name, const QJsonObject& args) {
    auto op = args;
    op.remove(u"timeline_id");
    op.insert(u"op", name.startsWith(kPrefix) ? name.mid(kPrefix.size()) : name);
    return op;
}
}  // namespace nt::aiassist::sharedtools
