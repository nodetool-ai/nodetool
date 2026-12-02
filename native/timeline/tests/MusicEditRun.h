#pragma once

// Runs a typed music edit on a JSON test document. Test fixtures are written
// as JSON; the edit itself reads and writes the typed document.
//
// Thread affinity: a free function. Any thread can run it.

#include "app/EditRegistry.h"
#include "edit/MusicClipEdits.h"
#include "edit/MusicMoveClip.h"
#include "edit/MusicSectionEdits.h"
#include "edit/TimingEdits.h"

#include <QJsonObject>
#include <QString>

#include <stdexcept>

inline QJsonObject runMusicEdit(QJsonObject raw, const QString& operation, const QJsonObject& payload) {
    namespace e = nt::edit;
    const auto typed = [&](const nt::schema::Root& root) -> nt::app::EditResult {
        if (operation == u"set_clip_params") { return e::setClipParamsEdit(root, payload); }
        if (operation == u"join_clips") { return e::joinClipsEdit(root, payload); }
        if (operation == u"duplicate_clip") { return e::duplicateClipEdit(root, payload); }
        if (operation == u"split_clip") { return e::splitClipEdit(root, payload); }
        if (operation == u"loop_clip") { return e::loopClipEdit(root, payload); }
        if (operation == u"set_tempo") { return e::setTempoEdit(root, payload); }
        if (operation == u"music.setAutoCrossfade") { return e::setAutoCrossfadeEdit(root, payload); }
        if (operation == u"trim_clip") { return {e::timing::trimMusicClip(root, payload), {}}; }
        if (operation == u"move_clip") { return {e::applyMusicMoveClip(root, payload), {}}; }
        if (operation == u"insert_time") { return e::section::insertTimeEdit(root, payload); }
        if (operation == u"delete_time") { return e::section::deleteTimeEdit(root, payload); }
        if (operation == u"duplicate_range") { return e::section::duplicateRangeEdit(root, payload); }
        if (operation == u"paste_range") { return e::section::pasteRangeEdit(root, payload); }
        throw std::logic_error("runMusicEdit: unknown operation " + operation.toStdString());
    };
    return nt::app::applyTypedToRaw(std::move(raw), typed);
}
