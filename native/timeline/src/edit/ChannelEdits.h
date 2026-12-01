#pragma once

// The typed edits of the mixer, the master channel, track effects, automation
// lanes and audio roles (typed-document.md D9). Each one reads and writes
// `schema::Root`, copies the rules and the error texts of the JSON edit that
// it replaced, and builds a new root that shares every track and clip it did
// not change.
//
// The payload stays a small `QJsonObject`, as for every typed edit. An effect
// patch merges its keys into the typed effect field by field.
//
// Thread affinity: free functions and value types with no shared state. A
// `TrackChanges` belongs to the thread of the one edit that made it.

#include "model/DocumentEdit.h"
#include "model/generated/TimelineSchema.h"

#include <QJsonArray>
#include <QJsonObject>
#include <QJsonValue>
#include <QString>
#include <QStringList>

#include <map>
#include <optional>

namespace nt::edit::channel {

// The tracks and the master channel that an edit replaces. `commit()` copies
// only the changed rows and shares every other box with the old root (D5).
// Other groups that edit a track can use it.
class TrackChanges {
public:
    explicit TrackChanges(schema::Root root) : m_root(std::move(root)) {}

    const schema::Root& root() const { return m_root; }
    // The current value of a track: the replacement, else the root's track.
    const schema::TimelineTrack& track(std::size_t index) const;
    void set(std::size_t index, schema::TimelineTrack track) { m_changed.insert_or_assign(index, std::move(track)); }
    // The master channel, or an empty channel (volumeDb omitted) when the document has none.
    schema::TimelineMasterChannel master() const;
    void setMaster(schema::TimelineMasterChannel master) { m_master = std::move(master); }
    // Null when no replaced value differs from the root.
    schema::Root commit() const;

private:
    schema::Root m_root;
    std::map<std::size_t, schema::TimelineTrack> m_changed;
    std::optional<schema::TimelineMasterChannel> m_master;
};

// The `id` of a track or an effect as the JSON form held it: Undefined when absent.
QJsonValue trackIdValue(const schema::TimelineTrack& track);
QJsonValue effectIdValue(const schema::TrackEffect& effect);

// addTrackEffect, updateTrackEffect, removeTrackEffect and moveTrackEffect.
// `reference` holds the `defaults` and `fableDefaults` of a new effect named by a string.
app::EditResult editTrackEffects(const QString& action, const schema::Root& root, const QJsonObject& payload,
                                 const QJsonObject& reference);
// The Fable effect of the first track with this id and the first effect with this id. Empty when that effect is not a Fable effect.
std::optional<schema::TrackFableEffect> findFableEffect(const schema::Root& root, const QJsonValue& trackId, const QJsonValue& effectId);

// The mixer, master and automation edits that `nt::automation::registerEdits` registers.
const QStringList& mixerEditNames();
app::EditResult editMixer(const QString& name, const schema::Root& root, const QJsonObject& payload);

// setClipsAudioRole, setClipsVolumeDb and applyDucking.
app::EditResult setClipsAudioRole(const schema::Root& root, const QJsonObject& payload);
app::EditResult setClipsVolumeDb(const schema::Root& root, const QJsonObject& payload);
app::EditResult applyDucking(const schema::Root& root, const QJsonObject& payload);

}  // namespace nt::edit::channel

namespace nt::automation {
// The range table of AutomationRanges.inc: type -> param -> [min, max].
const QJsonObject& automationRangeTable();
}  // namespace nt::automation
