#include "edit/tracks/TrackEdits.h"
#include "edit/StructureEdits.h"
#include <QHash>
#include <QJsonArray>
#include <QJsonDocument>
#include <QSet>
#include <QVector>
#include <algorithm>
#include <cmath>

namespace nt::tracks {
namespace {
// ClipOps newId: a random id, or the test generator when one is set.
QString freshId() {
    return nt::edit::newId();
}
QJsonObject defaultInstrument() {
    // The fully expanded wt1-prime-lead preset from midi/presets.ts.
    return QJsonDocument::fromJson(/* json-boundary: the default instrument literal */ R"({"type":"wavetable",
        "oscA":{"table":"prime","position":0.55,"semitones":0,"fine":0,"level":0.8,"unison":3,"detune":0.18},
        "oscB":{"table":"pulse","position":0.4,"semitones":-12,"fine":0,"level":0.5,"unison":1,"detune":0.2},
        "subLevel":0,"subOctave":-1,"noiseLevel":0,"filterType":"lp24","cutoffHz":3200,"resonance":0.4,
        "drive":0.15,"filterEnvAmount":1.2,"keyTrack":0.3,
        "ampEnv":{"attackMs":4,"decayMs":180,"sustain":0.75,"releaseMs":220},
        "modEnv":{"attackMs":2,"decayMs":320,"sustain":0,"releaseMs":200},"gainDb":-8})").object();
}
}

QJsonObject patchTrackJson(QJsonObject doc, const QJsonObject& payload, const QString& field) {
    auto tracks = doc.value("tracks").toArray();
    for (qsizetype i = 0; i < tracks.size(); ++i) {
        auto track = tracks[i].toObject();
        if (track.value("id") == payload.value("trackId")) {
            if (track.value(field) == payload.value(field)) {
                return doc;
            }
            track.insert(field, payload.value(field));
            tracks.replace(i, track);
        }
    }
    doc.insert("tracks", tracks);
    return doc;
}
namespace {
// The JSON value of a required field: the typed value, or the key in `extras`
// when the input had no such key or a wrong JSON type (D2).
using TrackField = nt::schema::TimelineTrack::Field;

QJsonValue requiredValue(const QJsonValue& typed, const nt::schema::TimelineTrack& track, TrackField bit,
                         const QString& key) {
    return track.has(bit) ? typed : track.extras.value(key);
}

// Writes `value` to a typed field as `fromJson(toJson() + {key: value})` would.
// `accept` converts a value of the field's JSON type. False: wrong type.
template <typename T, typename Accept>
void writeRequired(nt::schema::TimelineTrack& track, T& field, TrackField bit, const QString& key,
                   const QJsonValue& value, Accept accept) {
    track.extras.remove(key);
    if (accept(value, field)) {
        track.setOmitted(bit, false);
        return;
    }
    field = T{};
    track.setOmitted(bit);
    if (!value.isUndefined()) { track.extras.insert(key, value); }
}

template <typename T, typename Accept>
void writeOptional(std::optional<T>& field, QJsonObject& extras, const QString& key, const QJsonValue& value,
                   Accept accept) {
    extras.remove(key);
    T converted{};
    if (accept(value, converted)) {
        field = converted;
        return;
    }
    field.reset();
    if (!value.isUndefined()) { extras.insert(key, value); }
}

template <typename T>
QJsonValue optionalValue(const std::optional<T>& field, const QJsonObject& extras, const QString& key) {
    return field ? QJsonValue(*field) : extras.value(key);
}

bool acceptString(const QJsonValue& value, QString& out) {
    if (!value.isString()) { return false; }
    out = value.toString();
    return true;
}
bool acceptBool(const QJsonValue& value, bool& out) {
    if (!value.isBool()) { return false; }
    out = value.toBool();
    return true;
}
bool acceptDouble(const QJsonValue& value, double& out) {
    if (!value.isDouble()) { return false; }
    out = value.toDouble();
    return true;
}

// The current JSON value of a patchable field.
QJsonValue trackFieldValue(const nt::schema::TimelineTrack& track, const QString& field) {
    if (field == u"name") { return requiredValue(track.name, track, TrackField::Name, field); }
    if (field == u"visible") { return requiredValue(track.visible, track, TrackField::Visible, field); }
    if (field == u"locked") { return requiredValue(track.locked, track, TrackField::Locked, field); }
    if (field == u"muted") { return optionalValue(track.muted, track.extras, field); }
    if (field == u"solo") { return optionalValue(track.solo, track.extras, field); }
    if (field == u"heightPx") { return optionalValue(track.heightPx, track.extras, field); }
    return track.extras.value(field);
}

nt::schema::TimelineTrack writeTrackField(nt::schema::TimelineTrack track, const QString& field,
                                          const QJsonValue& value) {
    if (field == u"name") {
        writeRequired(track, track.name, TrackField::Name, field, value, acceptString);
    } else if (field == u"visible") {
        writeRequired(track, track.visible, TrackField::Visible, field, value, acceptBool);
    } else if (field == u"locked") {
        writeRequired(track, track.locked, TrackField::Locked, field, value, acceptBool);
    } else if (field == u"muted") {
        writeOptional(track.muted, track.extras, field, value, acceptBool);
    } else if (field == u"solo") {
        writeOptional(track.solo, track.extras, field, value, acceptBool);
    } else if (field == u"heightPx") {
        writeOptional(track.heightPx, track.extras, field, value, acceptDouble);
    } else if (value.isUndefined()) {
        track.extras.remove(field);
    } else {
        track.extras.insert(field, value);
    }
    return track;
}
}  // namespace

nt::app::EditResult patchTrack(const nt::schema::Root& root, const QJsonObject& payload, const QString& field) {
    if (!root) { return {}; }
    const QJsonValue trackId = payload.value(u"trackId");
    const QJsonValue value = payload.value(field);
    nt::schema::Root next = root;
    for (std::size_t i = 0; i < root->tracks.size(); ++i) {
        const auto& track = root->tracks[i].get();
        const QJsonValue id = requiredValue(track.id, track, TrackField::Id, QStringLiteral("id"));
        if (id != trackId) { continue; }
        // The JSON edit returns the document unchanged at the first equal value.
        if (trackFieldValue(track, field) == value) { return {}; }
        next = nt::app::updateTrackAt(next, i, [&](nt::schema::TimelineTrack copy) {
            return writeTrackField(std::move(copy), field, value);
        });
    }
    if (next == root) { return {}; }
    return {next, {}};
}

}

namespace nt::tracks {
namespace {
namespace st = nt::edit::structural;
using nt::schema::TimelineTrack;
using TrackRows = nt::schema::Rows<TimelineTrack>;

using TrackField = TimelineTrack::Field;

// makeTrack on typed rows: each absent required field takes its default. A field that the track holds wins.
void fillTrackDefaults(TimelineTrack& track) {
    const auto absent = [&](TrackField field, const char* key) { return !track.has(field) && !track.extras.contains(QLatin1String(key)); };
    if (absent(TrackField::Id, "id")) { track = track.withId(freshId()); }
    if (absent(TrackField::Name, "name")) { track = track.withName({}); }
    if (absent(TrackField::Type, "type")) { track = track.withType(nt::schema::TimelineTrackType::Video); }
    if (absent(TrackField::Index, "index")) { track = track.withIndex(0); }
    if (absent(TrackField::Visible, "visible")) { track = track.withVisible(true); }
    if (absent(TrackField::Locked, "locked")) { track = track.withLocked(false); }
}

// A fresh track of `type` named `name`. A type or a name that the schema does not accept stays in `extras`, as JSON kept it.
TimelineTrack newTrack(const QString& type, const QJsonValue& name) {
    TimelineTrack track;
    for (std::size_t f = 0; f <= static_cast<std::size_t>(TrackField::Locked); ++f) { track.setOmitted(static_cast<TrackField>(f)); }
    if (const auto kind = nt::schema::fromJsonString_TimelineTrackType(type)) {
        track = track.withType(*kind);
    } else {
        track.extras.insert(QStringLiteral("type"), type);
    }
    if (name.isString()) {
        track = track.withName(name.toString());
    } else {
        track.extras.insert(QStringLiteral("name"), name);
    }
    fillTrackDefaults(track);
    return track;
}

// The JSON preset of defaultInstrument as a typed instrument. It is constant data, not the document.
nt::schema::Box<nt::schema::MidiInstrument> defaultMidiInstrument() {
    return nt::schema::Box<nt::schema::MidiInstrument>(nt::schema::MidiInstrument(nt::schema::MidiInstrumentWavetable::fromJson(defaultInstrument())));  // json-boundary: the default instrument literal
}

// cloneClips of a track duplicate on typed rows: fresh ids on `trackId`, parents and link groups remapped.
std::vector<st::Clip> cloneTrackClips(const std::vector<st::Clip>& clips, const QString& trackId, QHash<QString, QString>& ids) {
    QHash<QString, int> linkCounts;
    std::vector<st::Clip> copies;
    copies.reserve(clips.size());
    for (const auto& source : clips) {
        auto clip = source;
        st::fillClipDefaults(clip);
        const auto id = freshId();
        ids.insert(clip.idOr(), id);
        clip = clip.withId(id).withTrackId(trackId);
        if (st::hasLinkKey(clip)) { ++linkCounts[clip.linkIdOr()]; }
        copies.push_back(std::move(clip));
    }
    QHash<QString, QString> links;
    for (auto& clip : copies) {
        if (clip.parentId().has_value() || clip.extras.contains(u"parentId")) {
            const auto parent = ids.constFind(clip.parentIdOr());
            clip = parent == ids.cend() ? st::withoutParentId(std::move(clip)) : st::withParentId(std::move(clip), *parent);
        }
        const auto link = clip.linkIdOr();
        if (st::hasLinkKey(clip) && linkCounts.value(link) >= 2) {
            if (!links.contains(link)) { links.insert(link, freshId()); }
            clip = st::withLinkId(std::move(clip), links.value(link));
        } else {
            clip = st::withoutLinkId(std::move(clip));
        }
    }
    return copies;
}

// A fresh id for each effect of a duplicated track.
void freshEffectIds(TimelineTrack& track) {
    if (!track.effects) { return; }
    nt::schema::List<nt::schema::TrackEffect> effects;
    for (auto effect : *track.effects) {
        std::visit([](auto& e) {
            using E = std::decay_t<decltype(e)>;
            if constexpr (std::is_same_v<E, QJsonValue>) {
                // An effect that the schema does not know stays its raw JSON value.
                if (e.isObject()) {
                    auto object = e.toObject();
                    object.insert(QStringLiteral("id"), freshId());
                    e = object;
                }
            } else {
                e = e.withId(freshId());
            }
        }, effect);
        effects = std::move(effects).push_back(std::move(effect));
    }
    track.effects = std::move(effects);
}

nt::schema::Root withTrackRows(const nt::schema::Root& root, const std::vector<nt::schema::Box<TimelineTrack>>& rows) {
    TrackRows list;
    for (const auto& row : rows) { list = std::move(list).push_back(row); }
    return std::make_shared<const nt::schema::Document>(root->withTracks(std::move(list)));
}

// renumber: each track takes its position as `index`. An equal track keeps its box.
void renumberRows(std::vector<nt::schema::Box<TimelineTrack>>& rows) {
    for (std::size_t i = 0; i < rows.size(); ++i) {
        const auto next = rows[i]->withIndex(static_cast<int64_t>(i));
        if (!(next == rows[i].get())) { rows[i] = nt::schema::Box<TimelineTrack>(next); }
    }
}

std::vector<nt::schema::Box<TimelineTrack>> trackRowsOf(const nt::schema::Root& root) {
    return {root->tracks.begin(), root->tracks.end()};
}

// A root with the rows. Null when they equal the tracks of `root`.
nt::schema::Root changedTracks(const nt::schema::Root& root, const std::vector<nt::schema::Box<TimelineTrack>>& rows) {
    bool same = rows.size() == root->tracks.size();
    for (std::size_t i = 0; same && i < rows.size(); ++i) { same = rows[i].get() == root->tracks[i].get(); }
    return same ? nt::schema::Root{} : withTrackRows(root, rows);
}

std::size_t insertionPoint(std::size_t size, double index) {
    return static_cast<std::size_t>(std::clamp(std::trunc(index), 0.0, static_cast<double>(size)));
}

nt::app::EditResult insertTrackAt(const nt::schema::Root& root, const QJsonObject& payload, double atIndex) {
    if (!root) { return {}; }
    const auto type = payload.value("type").toString();
    const auto name = payload.value("name");
    const auto rows = trackRowsOf(root);
    auto track = newTrack(type, name.isUndefined() || name.isNull() ? QJsonValue(type + " " + QString::number(rows.size() + 1)) : name);
    if (type == "midi") { track.instrument = defaultMidiInstrument(); }
    auto next = rows;
    next.insert(next.begin() + static_cast<std::ptrdiff_t>(insertionPoint(rows.size(), atIndex)),
                nt::schema::Box<TimelineTrack>(std::move(track)));
    renumberRows(next);
    auto doc = *withTrackRows(root, next);
    if (type == "midi" && !root->tempo() && !root->extras.contains(u"tempo")) {
        const auto tempo = nt::schema::TimelineTempo{}.withBpm(120).withOffsetMs(0).withTimeSignature(
            nt::schema::TimelineTempoTimeSignature{}.withBeatsPerBar(4).withBeatUnit(4));
        doc.editCold([&](auto& cold) { cold.tempo = nt::schema::Box<nt::schema::TimelineTempo>(tempo); });
        nt::schema::dropExtrasKey(doc.extras, QStringLiteral("tempo"));
    }
    return {std::make_shared<const nt::schema::Document>(std::move(doc)), {}};
}

// The clips that removeTrack cannot delete: a locked clip, a clip on a locked track,
// and the units that hold one. A lock spreads to each clip of its link, and from a
// child to its group, but not from a group to its children.
QSet<QString> blockedClips(const nt::schema::Document& doc) {
    QSet<QString> lockedTracks;
    for (const auto& track : doc.tracks) {
        if (track->lockedOr()) { lockedTracks.insert(track->idOr()); }
    }
    QHash<QString, const nt::schema::TimelineClip*> byId;
    QHash<QString, QVector<QString>> byLink;
    QSet<QString> blocked;
    QVector<QString> pending;
    for (const auto& box : doc.clips) {
        const auto& clip = box.get();
        byId.insert(clip.id, &clip);
        if (st::hasLinkKey(clip)) { byLink[clip.linkIdOr()].append(clip.id); }
        if (clip.lockedOr() || lockedTracks.contains(clip.trackIdOr())) {
            blocked.insert(clip.id);
            pending.append(clip.id);
        }
    }
    QSet<QString> visitedLinks;
    const auto enqueue = [&](const QString& id) {
        if (!blocked.contains(id)) {
            blocked.insert(id);
            pending.append(id);
        }
    };
    while (!pending.empty()) {
        const auto* clip = byId.value(pending.takeLast());
        if (!clip) { continue; }
        if (st::hasLinkKey(*clip)) {
            const auto link = clip->linkIdOr();
            if (!visitedLinks.contains(link)) {
                visitedLinks.insert(link);
                for (const auto& id : byLink.value(link)) { enqueue(id); }
            }
        }
        if (clip->parentId().has_value() || clip->extras.contains(u"parentId")) {
            const auto parentId = clip->parentIdOr();
            const auto* parent = byId.value(parentId);
            if (parent && nt::edit::isGroupClip(*parent)) { enqueue(parentId); }
        }
    }
    return blocked;
}

nt::schema::List<nt::schema::MediaTrack> mediaList(const std::vector<nt::schema::MediaTrack>& media) {
    nt::schema::List<nt::schema::MediaTrack> list;
    for (const auto& track : media) { list = std::move(list).push_back(track); }
    return list;
}

nt::schema::Root withMediaTracks(const nt::schema::Root& root, const std::vector<nt::schema::MediaTrack>& media) {
    auto doc = *root;
    doc.editCold([&](auto& cold) { cold.mediaTracks = mediaList(media); });
    nt::schema::dropExtrasKey(doc.extras, QStringLiteral("mediaTracks"));
    return std::make_shared<const nt::schema::Document>(std::move(doc));
}

std::vector<nt::schema::MediaTrack> mediaTracksOf(const nt::schema::Document& doc) {
    if (!doc.mediaTracks()) { return {}; }
    return {doc.mediaTracks()->begin(), doc.mediaTracks()->end()};
}
}  // namespace

nt::app::EditResult insertTrackEdit(const nt::schema::Root& root, const QJsonObject& payload) {
    return insertTrackAt(root, payload, payload.value("atIndex").toDouble());
}

nt::app::EditResult addTrackEdit(const nt::schema::Root& root, const QJsonObject& payload) {
    if (!root) { return {}; }
    return insertTrackAt(root, payload, static_cast<double>(root->tracks.size()));
}

nt::app::EditResult duplicateTrackEdit(const nt::schema::Root& root, const QJsonObject& payload) {
    if (!root) { return {}; }
    const auto trackId = payload.value("trackId").toString();
    const auto rows = trackRowsOf(root);
    for (std::size_t i = 0; i < rows.size(); ++i) {
        if (rows[i]->idOr() != trackId) { continue; }
        auto copy = rows[i].get();
        fillTrackDefaults(copy);
        const auto copyName = copy.has(TrackField::Name) ? copy.name : copy.extras.value(u"name").toString();
        copy = copy.withId(freshId()).withName(copyName + " copy");
        freshEffectIds(copy);
        std::vector<st::Clip> source;
        for (const auto& box : root->clips) {
            if (box->trackIdOr() == trackId) { source.push_back(box.get()); }
        }
        QHash<QString, QString> clipIds;
        const auto duplicated = cloneTrackClips(source, copy.id, clipIds);
        auto media = mediaTracksOf(*root);
        const auto originalMedia = media;
        QHash<QString, QString> mediaIds;
        for (const auto& track : originalMedia) {
            const auto owner = clipIds.constFind(track.clipId);
            if (owner == clipIds.cend()) { continue; }
            const auto id = freshId();
            mediaIds.insert(track.id, id);
            media.push_back(track.withId(id).withClipId(*owner));
        }
        auto work = st::workOf(root);
        for (auto clip : duplicated) {
            // A binding to a duplicated media track follows the copy.
            if (clip.reframe()) {
                const auto mediaId = mediaIds.constFind(clip.reframe()->get().trackIdOr());
                if (mediaId != mediaIds.cend()) {
                    auto reframe = clip.reframe()->get();
                    reframe.trackId = *mediaId;
                    clip.editCold([&](auto& cold) { cold.reframe = nt::schema::Box<nt::schema::ClipReframe>(std::move(reframe)); });
                }
            }
            if (clip.trackBinding()) {
                const auto mediaId = mediaIds.constFind(clip.trackBinding()->get().trackId);
                if (mediaId != mediaIds.cend()) {
                    auto binding = clip.trackBinding()->get().withTrackId(*mediaId);
                    clip.editCold([&](auto& cold) { cold.trackBinding = nt::schema::Box<nt::schema::TrackBinding>(std::move(binding)); });
                }
            }
            work.emplace_back(std::move(clip));
        }
        auto next = rows;
        next.insert(next.begin() + static_cast<std::ptrdiff_t>(insertionPoint(rows.size(), static_cast<double>(i + 1))),
                    nt::schema::Box<TimelineTrack>(std::move(copy)));
        renumberRows(next);
        auto result = st::materialize(withTrackRows(root, next), work);
        if (!mediaIds.empty()) { result = withMediaTracks(result, media); }
        return {result, {}};
    }
    return {};
}

nt::app::EditResult removeTrackEdit(const nt::schema::Root& root, const QJsonObject& payload) {
    if (!root) { return {}; }
    const auto trackId = payload.value("trackId").toString();
    std::vector<nt::schema::Box<TimelineTrack>> remaining;
    bool found = false;
    for (const auto& track : root->tracks) {
        if (track->idOr() == trackId) {
            if (track->lockedOr()) { return {}; }
            found = true;
        } else {
            remaining.push_back(track);
        }
    }
    if (!found) { return {}; }
    const auto blocked = blockedClips(*root);
    QSet<QString> removed;
    QSet<QString> groups;
    QSet<QString> affectedLinks;
    for (const auto& box : root->clips) {
        const auto& clip = box.get();
        if (clip.trackIdOr() != trackId) { continue; }
        if (blocked.contains(clip.id)) { return {}; }
        removed.insert(clip.id);
        if (nt::edit::isGroupClip(clip)) { groups.insert(clip.id); }
        if (st::hasLinkKey(clip)) { affectedLinks.insert(clip.linkIdOr()); }
    }
    QSet<QString> droppedMedia;
    std::vector<nt::schema::MediaTrack> media;
    for (const auto& track : mediaTracksOf(*root)) {
        if (removed.contains(track.clipId)) {
            droppedMedia.insert(track.id);
        } else {
            media.push_back(track);
        }
    }
    QHash<QString, int> linkCounts;
    for (const auto& box : root->clips) {
        if (!removed.contains(box->id) && st::hasLinkKey(box.get())) { ++linkCounts[box->linkIdOr()]; }
    }
    st::Work survivors;
    for (const auto& box : root->clips) {
        if (removed.contains(box->id)) { continue; }
        auto clip = box.get();
        if (groups.contains(clip.parentIdOr())) { clip = st::withoutParentId(std::move(clip)); }
        const auto link = clip.linkIdOr();
        if (affectedLinks.contains(link) && linkCounts.value(link) == 1) { clip = st::withoutLinkId(std::move(clip)); }
        const auto bindingTrack = clip.trackBinding() ? clip.trackBinding()->get().trackId : QString();
        if (droppedMedia.contains(bindingTrack)) {
            clip.editCold([](auto& cold) { cold.trackBinding.reset(); });
            nt::schema::dropExtrasKey(clip.extras, QStringLiteral("trackBinding"));
        }
        survivors.emplace_back(clip == box.get() ? box : st::ClipBox(std::move(clip)));
    }
    renumberRows(remaining);
    auto result = st::materialize(withTrackRows(root, remaining), survivors);
    // The JSON edit always writes `mediaTracks`.
    return {withMediaTracks(result, media), {}};
}

nt::app::EditResult reorderTracksEdit(const nt::schema::Root& root, const QJsonObject& payload) {
    if (!root) { return {}; }
    QHash<QString, nt::schema::Box<TimelineTrack>> byId;
    for (const auto& track : root->tracks) { byId.insert(track->idOr(), track); }
    QSet<QString> ordered;
    std::vector<nt::schema::Box<TimelineTrack>> result;
    for (const auto& value : payload.value("orderedIds").toArray()) {
        // Unknown and repeated ids are skipped, so each track appears once and the indices stay 0..n-1.
        const auto id = value.toString();
        if (!byId.contains(id) || ordered.contains(id)) { continue; }
        ordered.insert(id);
        result.push_back(byId.value(id));
    }
    for (const auto& track : root->tracks) {
        if (!ordered.contains(track->idOr())) { result.push_back(track); }
    }
    renumberRows(result);
    return {changedTracks(root, result), {}};
}

nt::app::EditResult addTextOnTopEdit(const nt::schema::Root& root, const QJsonObject& payload) {
    if (!root) { return {}; }
    const double at = payload.value("atMs").toDouble(-1);
    const double duration = payload.value("durationMs").toDouble(3000);
    const auto text = payload.value("text").toString(QStringLiteral("Text"));
    if (!std::isfinite(at) || at < 0 || !std::isfinite(duration) || duration <= 0 || text.isEmpty()) { return {}; }
    QString trackId;
    if (!root->tracks.empty()) {
        // The top row has the lowest `index`, wherever it sits in the array.
        std::size_t topAt = 0;
        for (std::size_t i = 1; i < root->tracks.size(); ++i) {
            if (root->tracks[i]->indexOr(static_cast<int64_t>(i)) < root->tracks[topAt]->indexOr(static_cast<int64_t>(topAt))) { topAt = i; }
        }
        const auto& top = root->tracks[topAt].get();
        const auto type = top.typeOr();
        bool free = !top.lockedOr() && (type == "video" || type == "overlay");
        for (const auto& box : root->clips) {
            if (!free) { break; }
            if (box->trackIdOr() != top.idOr()) { continue; }
            const double start = box->startMsOr();
            free = start >= at + duration || start + box->durationMsOr() <= at;
        }
        if (free) { trackId = top.idOr(); }
    }
    nt::schema::Root base = root;
    if (trackId.isEmpty()) {
        base = insertTrackAt(root, {{"type", "overlay"}, {"name", "Titles"}, {"atIndex", 0}}, 0).root;
        trackId = base->tracks[0]->idOr();
    }
    auto id = payload.value("clipId").toString();
    for (const auto& box : root->clips) {
        if (!id.isEmpty() && box->idOr() == id) { id.clear(); }
    }
    nt::schema::ClipTextStyle style;
    style.text = text;
    style.fontSizePx = 96;
    style.color = QStringLiteral("#FFFFFF");
    auto title = st::newClip(id.isEmpty() ? freshId() : id)
                     .withTrackId(trackId)
                     .withName(text)
                     .withStartMs(at)
                     .withDurationMs(duration)
                     .withMediaType(nt::schema::TimelineClipMediaType::Text)
                     .withSourceType(nt::schema::TimelineClipSourceType::Imported)
                     .withStatus(nt::schema::TimelineClipStatus::Generated);
    title.editCold([&](auto& cold) { cold.textStyle = nt::schema::Box<nt::schema::ClipTextStyle>(std::move(style)); });
    auto work = st::workOf(base);
    work.emplace_back(std::move(title));
    return {st::materialize(base, work), {}};
}
}  // namespace nt::tracks
