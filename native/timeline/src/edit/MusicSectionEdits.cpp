#include "edit/MusicSectionEdits.h"

#include "edit/MusicTypedClip.h"
#include "edit/TypedEdits.h"
#include "model/DocumentFields.h"
#include "scene/Animation.h"

#include <immer/flex_vector_transient.hpp>

#include <QHash>
#include <QJsonArray>
#include <QStringList>

#include <algorithm>
#include <cmath>
#include <map>
#include <optional>
#include <vector>

namespace nt::edit::section {

namespace {
using schema::TimelineClip;
using Clip = schema::TimelineClip;
using ClipBox = schema::Box<Clip>;
using TrackBox = schema::Box<schema::TimelineTrack>;
using Point = schema::AutomationLanePointsItem;
using Points = std::vector<Point>;
using mclip::SECTION_EPS;
using Tracks = std::optional<IdSet>;

template <typename T>
void assign(schema::Box<T>& box, T value) {
    if (!(value == box.get())) { box = schema::Box<T>(std::move(value)); }
}

template <typename T>
schema::List<T> listOf(const std::vector<T>& values) {
    auto out = schema::List<T>{}.transient();
    for (const auto& value : values) { out.push_back(value); }
    return out.persistent();
}

// ── Tempo ──

double signatureField(const schema::Document& doc, bool beatsPerBar) {
    const QString key = beatsPerBar ? QStringLiteral("beatsPerBar") : QStringLiteral("beatUnit");
    if (doc.tempo()) {
        const auto& tempo = doc.tempo()->get();
        if (tempo.has(schema::TimelineTempo::Field::TimeSignature)) {
            const auto& signature = tempo.timeSignature;
            using Field = schema::TimelineTempoTimeSignature::Field;
            if (signature.has(beatsPerBar ? Field::BeatsPerBar : Field::BeatUnit)) {
                return double(beatsPerBar ? signature.beatsPerBar : signature.beatUnit);
            }
            return signature.extras.value(key).toDouble(4);
        }
        return tempo.extras.value(u"timeSignature").toObject().value(key).toDouble(4);
    }
    return doc.extras.value(u"tempo").toObject().value(u"timeSignature").toObject().value(key).toDouble(4);
}

double beatMs(const schema::Document& doc) { return 60000.0 / nt::doc::tempoBpm(doc) * 4 / signatureField(doc, false); }

double sectionTime(const schema::Document& doc, const QJsonObject& p, const QString& barKey, const QString& msKey) {
    if (p.contains(barKey) && p.contains(msKey)) { throw OpError("Send bar or millisecond positions, not both"); }
    double value = 0;
    if (p.contains(barKey)) {
        value = barMs(doc, p.value(barKey).toDouble(-1));
        if (barKey == u"atBar") {
            const double beat = p.value(u"beat").toDouble(1);
            if (!std::isfinite(beat) || beat < 1) { throw OpError("beat must be 1 or more"); }
            value += (beat - 1) * beatMs(doc);
        }
    } else {
        if (barKey == u"atBar" && p.contains(u"beat")) { throw OpError("beat needs atBar"); }
        if (!p.value(msKey).isDouble()) { throw OpError("Send a bar or millisecond position"); }
        value = p.value(msKey).toDouble();
    }
    if (!std::isfinite(value) || value < 0) { throw OpError("Time must be finite and non-negative"); }
    return value;
}

std::pair<double, double> sectionRange(const schema::Document& doc, const QJsonObject& p) {
    const bool bars = p.contains(u"fromBar") || p.contains(u"toBar");
    const bool ms = p.contains(u"fromMs") || p.contains(u"toMs");
    if (bars && ms) { throw OpError("Send fromBar and toBar, or fromMs and toMs, not both"); }
    const double from = sectionTime(doc, p, QStringLiteral("fromBar"), QStringLiteral("fromMs"));
    const double to = sectionTime(doc, p, QStringLiteral("toBar"), QStringLiteral("toMs"));
    if (to <= from + SECTION_EPS) { throw OpError("The range must end after it starts"); }
    return {from, to};
}

Tracks sectionTracks(const schema::Document& doc, const QJsonObject& p) {
    if (!p.contains(u"trackIds")) { return std::nullopt; }
    if (!p.value(u"trackIds").isArray()) { throw OpError("trackIds must be an array"); }
    IdSet result;
    for (const auto& ref : p.value(u"trackIds").toArray()) { result.insert(resolveResourceId(doc.tracks, ref.toString(), "track")); }
    return result;
}

bool onTrack(const Clip& clip, const Tracks& tracks) { return !tracks || tracks->contains(clip.trackIdOr()); }

// ── Automation lane points (sectionLane* of the JSON edit) ──

Points sortedPoints(const schema::List<Point>& points) {
    Points sorted(points.begin(), points.end());
    std::stable_sort(sorted.begin(), sorted.end(), [](const Point& a, const Point& b) { return a.timeMsOr() < b.timeMsOr(); });
    return sorted;
}

Point freshPoint(double timeMs, double value) {
    Point point;
    point.timeMs = timeMs;
    point.value = value;
    return point;
}

QString easingOf(const Point& point) { return point.easing.value_or(point.extras.value(u"easing").toString(QStringLiteral("linear"))); }

double laneValue(const Points& points, double at) {
    if (points.empty()) { return 0; }
    const Point* previous = &points.front();
    for (const auto& point : points) {
        const double time = point.timeMsOr();
        if (time <= at) {
            previous = &point;
            continue;
        }
        const double from = previous->timeMsOr();
        if (at <= from) { return previous->valueOr(); }
        const double t = (at - from) / (time - from);
        return previous->valueOr() + (point.valueOr() - previous->valueOr()) * nt::scene::ease(easingOf(point).toStdString(), t);
    }
    return previous->valueOr();
}

Points lanePiece(const Points& points, double from, double to) {
    Points out{freshPoint(from, laneValue(points, from))};
    if (points.empty()) { return out; }
    const double firstTime = points.front().timeMsOr();
    if (firstTime > from + SECTION_EPS && firstTime <= to + SECTION_EPS) { out.push_back(freshPoint(firstTime, points.front().valueOr())); }
    for (std::size_t i = 0; i + 1 < points.size(); ++i) {
        const auto& a = points[i];
        const auto& b = points[i + 1];
        const double start = a.timeMsOr();
        const double span = b.timeMsOr() - start;
        if (span <= SECTION_EPS) { continue; }
        const double lo = std::max(start, from);
        const double hi = std::min(start + span, to);
        if (hi <= lo + SECTION_EPS) { continue; }
        const double u0 = (lo - start) / span;
        const double u1 = (hi - start) / span;
        const auto easing = easingOf(b);
        const bool whole = u0 <= SECTION_EPS && u1 >= 1 - SECTION_EPS;
        const bool keep = whole || easing == u"linear" || easing == u"hold" || (easing == u"easeIn" && u0 <= SECTION_EPS) ||
                          (easing == u"easeOut" && u1 >= 1 - SECTION_EPS);
        const auto at = [&](double u) {
            return u >= 1 - SECTION_EPS ? b.valueOr() : a.valueOr() + (b.valueOr() - a.valueOr()) * nt::scene::ease(easing.toStdString(), u);
        };
        if (!keep) {
            for (int k = 1; k < 16; ++k) {
                const double u = u0 + (u1 - u0) * k / 16;
                out.push_back(freshPoint(start + u * span, at(u)));
            }
        }
        auto end = freshPoint(hi, at(u1));
        if (keep && easing != u"linear" && (easing != u"hold" || u1 >= 1 - SECTION_EPS)) { end.easing = easing; }
        out.push_back(std::move(end));
    }
    if (out.back().timeMsOr() < to - SECTION_EPS) { out.push_back(freshPoint(to, laneValue(points, to))); }
    return out;
}

Points shiftPoints(const Points& points, double by) {
    Points result;
    result.reserve(points.size());
    for (const auto& point : points) { result.push_back(point.withTimeMs(std::max(0.0, point.timeMsOr() + by))); }
    return result;
}

void append(Points& to, const Points& from, std::size_t skip = 0) {
    for (std::size_t i = skip; i < from.size(); ++i) { to.push_back(from[i]); }
}

Points laneInsert(const schema::List<Point>& source, double at, double length) {
    const auto points = sortedPoints(source);
    bool before = false;
    bool after = false;
    Points shifted;
    for (const auto& point : points) {
        const double time = point.timeMsOr();
        before = before || time < at - SECTION_EPS;
        after = after || time >= at - SECTION_EPS;
        shifted.push_back(time >= at - SECTION_EPS ? point.withTimeMs(time + length) : point);
    }
    if (!before || !after) { return shifted; }
    auto result = lanePiece(points, points.front().timeMsOr(), at);
    append(result, shiftPoints(lanePiece(points, at, std::max(at, points.back().timeMsOr())), length));
    return result;
}

Points laneDelete(const schema::List<Point>& source, double from, double to) {
    const auto points = sortedPoints(source);
    if (points.empty()) { return points; }
    bool before = false;
    bool after = false;
    Points kept;
    for (const auto& point : points) {
        const double time = point.timeMsOr();
        before = before || time < to - SECTION_EPS;
        after = after || time >= from - SECTION_EPS;
        if (time < from - SECTION_EPS) {
            kept.push_back(point);
        } else if (time >= to - SECTION_EPS) {
            kept.push_back(point.withTimeMs(std::max(0.0, time - (to - from))));
        }
    }
    if (!before || !after) { return kept; }
    const double first = points.front().timeMsOr();
    const double last = points.back().timeMsOr();
    const double vFrom = laneValue(points, from);
    const double vTo = laneValue(points, to);
    auto left = from > first + SECTION_EPS ? lanePiece(points, first, from) : Points{freshPoint(from, vFrom)};
    const bool same = std::abs(vFrom - vTo) <= 1e-9;
    if (to <= last + SECTION_EPS) {
        append(left, shiftPoints(lanePiece(points, to, last), from - to), same ? 1 : 0);
    } else if (!same) {
        left.push_back(freshPoint(from, vTo));
    }
    return left;
}

Points lanePaste(const schema::List<Point>& source, double at, double length, const Points& window) {
    if (window.empty()) { return Points(source.begin(), source.end()); }
    const auto points = sortedPoints(source);
    Points left;
    Points right;
    if (!points.empty()) {
        const double first = points.front().timeMsOr();
        const double last = points.back().timeMsOr();
        left = first < at - SECTION_EPS ? lanePiece(points, first, at) : Points{freshPoint(at, laneValue(points, at))};
        right = last >= at + length - SECTION_EPS ? lanePiece(points, at + length, last)
                                                 : Points{freshPoint(at + length, laneValue(points, at + length))};
    }
    Points sortedWindow(window);
    std::stable_sort(sortedWindow.begin(), sortedWindow.end(), [](const Point& a, const Point& b) { return a.timeMsOr() < b.timeMsOr(); });
    const auto middle = shiftPoints(sortedWindow, at);
    const bool sameLeft = !left.empty() && std::abs(left.back().valueOr() - middle.front().valueOr()) <= 1e-9;
    append(left, middle, sameLeft ? 1 : 0);
    const bool sameRight = !right.empty() && std::abs(right.front().valueOr() - middle.back().valueOr()) <= 1e-9;
    append(left, right, sameRight ? 1 : 0);
    return left;
}

// ── The clipboard content of a section ──

struct ChordEntry {
    QString trackId;
    std::vector<schema::TimelineChord> chords;
};

struct LaneEntry {
    QString trackId;
    QJsonValue laneId;
    std::optional<schema::AutomationTarget> target;
    Points points;
    bool disabled = false;
};

struct Content {
    double lengthMs = 0;
    std::vector<Clip> clips;
    std::vector<schema::MediaTrack> media;
    std::vector<schema::TimelineMarker> markers;
    std::vector<ChordEntry> chords;
    std::vector<LaneEntry> automation;
};

QJsonValue laneIdValue(const schema::AutomationLane& lane) {
    return lane.has(schema::AutomationLane::Field::Id) ? QJsonValue(lane.id) : lane.extras.value(u"id");
}

std::optional<schema::AutomationTarget> laneTarget(const schema::AutomationLane& lane) {
    if (lane.has(schema::AutomationLane::Field::Target)) { return lane.target; }
    if (lane.extras.contains(u"target")) { return schema::AutomationTarget{lane.extras.value(u"target")}; }
    return std::nullopt;
}

bool isShortId(const QString& id) {
    return id.size() == 12 && std::all_of(id.begin(), id.end(), [](QChar c) { return (c >= u'0' && c <= u'9') || (c >= u'a' && c <= u'f'); });
}

// The `content` of a paste payload. A 12-character hex track id resolves against the tracks.
Content contentFromJson(const schema::Document& doc, const QJsonObject& json) {
    const auto trackOf = [&](const QJsonObject& item) {
        const auto id = item.value(u"trackId").toString();
        return isShortId(id) ? resolveResourceId(doc.tracks, id, "track") : id;
    };
    Content content;
    for (const auto& value : json.value(u"clips").toArray()) {
        const auto item = value.toObject();
        auto clip = Clip::fromJson(item);  // json-boundary: the paste payload
        if (const auto id = item.value(u"trackId").toString(); isShortId(id)) { setClipTrackId(clip, trackOf(item)); }
        content.clips.push_back(std::move(clip));
    }
    for (const auto& value : json.value(u"chords").toArray()) {
        const auto item = value.toObject();
        ChordEntry entry{trackOf(item), {}};
        for (const auto& chord : item.value(u"chords").toArray()) { entry.chords.push_back(schema::TimelineChord::fromJson(chord.toObject())); }  // json-boundary: the paste payload
        content.chords.push_back(std::move(entry));
    }
    for (const auto& value : json.value(u"automation").toArray()) {
        const auto item = value.toObject();
        std::optional<schema::AutomationTarget> target;
        if (item.contains(u"target")) { target = schema::fromJson_AutomationTarget(item.value(u"target")); }  // json-boundary: the paste payload
        LaneEntry entry{trackOf(item), item.value(u"laneId"), std::move(target), {}, item.value(u"enabled") == QJsonValue(false)};
        for (const auto& point : item.value(u"points").toArray()) { entry.points.push_back(Point::fromJson(point.toObject())); }  // json-boundary: the paste payload
        content.automation.push_back(std::move(entry));
    }
    for (const auto& value : json.value(u"mediaTracks").toArray()) { content.media.push_back(schema::MediaTrack::fromJson(value.toObject())); }  // json-boundary: the paste payload
    for (const auto& value : json.value(u"markers").toArray()) { content.markers.push_back(schema::TimelineMarker::fromJson(value.toObject())); }  // json-boundary: the paste payload
    content.lengthMs = json.value(u"lengthMs").toDouble();
    return content;
}

QJsonObject contentToJson(const Content& content) {
    QJsonArray clips;
    for (const auto& clip : content.clips) { clips.append(clip.toJson()); }  // json-boundary: the clipboard content
    QJsonArray media;
    for (const auto& track : content.media) { media.append(track.toJson()); }  // json-boundary: the clipboard content
    QJsonArray markers;
    for (const auto& marker : content.markers) { markers.append(marker.toJson()); }  // json-boundary: the clipboard content
    QJsonArray chords;
    for (const auto& entry : content.chords) {
        QJsonArray list;
        for (const auto& chord : entry.chords) { list.append(chord.toJson()); }  // json-boundary: the clipboard content
        chords.append(QJsonObject{{"trackId", entry.trackId}, {"chords", list}});
    }
    QJsonArray automation;
    for (const auto& entry : content.automation) {
        QJsonArray points;
        for (const auto& point : entry.points) { points.append(point.toJson()); }  // json-boundary: the clipboard content
        const QJsonValue target = entry.target ? schema::toJson_AutomationTarget(*entry.target) : QJsonValue(QJsonValue::Undefined);  // json-boundary: the clipboard content
        QJsonObject item{{"trackId", entry.trackId}, {"laneId", entry.laneId}, {"target", target}, {"points", points}};
        if (entry.disabled) { item.insert(QStringLiteral("enabled"), false); }
        automation.append(item);
    }
    return {{"lengthMs", content.lengthMs}, {"clips", clips}, {"mediaTracks", media}, {"markers", markers}, {"chords", chords}, {"automation", automation}};
}

// ── The working document of one section edit ──

class Work {
public:
    explicit Work(schema::Root root) : m_root(std::move(root)) {
        const auto& doc = *m_root;
        bpm = nt::doc::tempoBpm(doc);
        offset = nt::doc::tempoOffsetMs(doc);
        clips.assign(doc.clips.begin(), doc.clips.end());
        tracks.assign(doc.tracks.begin(), doc.tracks.end());
        markers.assign(doc.markers.begin(), doc.markers.end());
        if (doc.mediaTracks()) { media.emplace(doc.mediaTracks()->begin(), doc.mediaTracks()->end()); }
    }

    const schema::Document& base() const { return *m_root; }

    schema::Root commit() const {
        const auto& doc = *m_root;
        // A row that a shift moved away and back keeps the box of the root.
        const auto reuse = [](const auto& box, const auto& rows, std::size_t i) {
            if (i < rows.size() && &box.get() != &rows[i].get() && box->id == rows[i]->id && box.get() == rows[i].get()) { return rows[i]; }
            return box;
        };
        auto clipRows = schema::Rows<Clip>{}.transient();
        for (std::size_t i = 0; i < clips.size(); ++i) { clipRows.push_back(reuse(clips[i], doc.clips, i)); }
        auto trackRows = schema::Rows<schema::TimelineTrack>{}.transient();
        for (std::size_t i = 0; i < tracks.size(); ++i) { trackRows.push_back(reuse(tracks[i], doc.tracks, i)); }
        auto next = doc.withClips(clipRows.persistent()).withTracks(trackRows.persistent());
        if (const auto list = listOf(markers); !(list == doc.markers)) { next = next.withMarkers(list); }
        if (media) {
            const auto list = listOf(*media);
            if (!doc.mediaTracks() || !(list == *doc.mediaTracks())) { next.editCold([&](auto& cold) { cold.mediaTracks = list; }); }
        }
        if (offset != nt::doc::tempoOffsetMs(doc)) {
            if (doc.tempo()) {
                next.editCold([&](auto& cold) { cold.tempo = schema::Box<schema::TimelineTempo>(doc.tempo()->get().withOffsetMs(offset)); });
            } else {
                auto tempo = doc.extras.value(u"tempo").toObject();
                tempo.insert(QStringLiteral("offsetMs"), offset);
                next.extras.insert(QStringLiteral("tempo"), tempo);
            }
        }
        if (next == doc) { return {}; }
        return std::make_shared<const schema::Document>(std::move(next));
    }

    double bpm = 120;
    double offset = 0;
    std::vector<ClipBox> clips;
    std::vector<TrackBox> tracks;
    std::vector<schema::TimelineMarker> markers;
    std::optional<std::vector<schema::MediaTrack>> media;

private:
    schema::Root m_root;
};

bool lockedClip(const Work& work, const Clip& clip) { return sectionLocked(work.base(), clip); }

std::vector<ClipBox> pruneLinks(std::vector<ClipBox> clips, const IdSet& touched) {
    if (touched.empty()) { return clips; }
    QHash<QString, int> counts;
    for (const auto& box : clips) {
        if (const auto link = clipLinkId(*box); !link.isEmpty()) { ++counts[link]; }
    }
    for (auto& box : clips) {
        const auto link = clipLinkId(*box);
        if (touched.contains(link) && counts.value(link) < 2) {
            auto clip = box.get();
            mclip::removeKey(clip, u"linkId");
            assign(box, std::move(clip));
        }
    }
    return clips;
}

// sectionCut: each clip that crosses `at` unrolls its loop and splits there.
std::vector<ClipBox> cut(const std::vector<ClipBox>& clips, double at, const Tracks& tracks, double bpm,
                         std::vector<schema::MediaTrack>& media, double gridOffsetMs,
                         const QString& crossing = QStringLiteral("shorten")) {
    std::vector<ClipBox> result;
    result.reserve(clips.size());
    std::map<QString, QString> rightLinks;
    IdSet touched;
    for (const auto& box : clips) {
        const auto& original = *box;
        const bool crosses = onTrack(original, tracks) && !isGroupClip(original) && original.startMsOr() < at - SECTION_EPS &&
                             clipEndMs(original) > at + SECTION_EPS;
        if (!crosses) {
            result.push_back(box);
            continue;
        }
        for (auto& piece : mclip::unrollClip(original, bpm, gridOffsetMs)) {
            if (piece.startMsOr() < at - SECTION_EPS && clipEndMs(piece) > at + SECTION_EPS) {
                auto [left, right] = mclip::splitClip(piece, at, bpm, crossing, gridOffsetMs);
                if (const auto link = clipLinkId(piece); !link.isEmpty()) {
                    auto found = rightLinks.find(link);
                    if (found == rightLinks.end()) { found = rightLinks.emplace(link, newId()).first; }
                    mclip::setLinkId(right, found->second);
                    touched.insert(link);
                    touched.insert(found->second);
                }
                mclip::splitOwnedMediaTracks(media, piece.idOr(), left, right);
                result.emplace_back(std::move(left));
                result.emplace_back(std::move(right));
            } else if (piece == original) {
                result.push_back(box);
            } else {
                result.emplace_back(std::move(piece));
            }
        }
    }
    return pruneLinks(std::move(result), touched);
}

std::vector<ClipBox> cutWork(Work& work, double at, const Tracks& tracks, double gridOffsetMs) {
    auto media = work.media.value_or(std::vector<schema::MediaTrack>{});
    auto clips = cut(work.clips, at, tracks, work.bpm, media, gridOffsetMs);
    if (work.media) { work.media = std::move(media); }
    return clips;
}

double tickOf(const Work& work, double ms) { return std::floor((ms - work.offset) * work.bpm * 960 / 60000 + 0.5); }

void sectionInsert(Work& work, double at, double length, const Tracks& tracks) {
    for (const auto& box : work.clips) {
        const auto& clip = *box;
        if (onTrack(clip, tracks) && lockedClip(work, clip) && clip.startMsOr() < at - SECTION_EPS && clipEndMs(clip) > at + SECTION_EPS) {
            throw OpError(("The insertion cuts locked clip: " + clip.nameOr() + " (" + clip.idOr() + ")").toStdString());
        }
    }
    work.clips = cutWork(work, at, tracks, work.offset);
    for (auto& box : work.clips) {
        const auto& clip = *box;
        if (!onTrack(clip, tracks)) { continue; }
        if (clip.startMsOr() >= at - SECTION_EPS) {
            auto next = clip;
            setClipStartMs(next, clip.startMsOr() + length);
            assign(box, std::move(next));
        } else if (isGroupClip(clip) && clipEndMs(clip) > at + SECTION_EPS) {
            auto next = clip;
            setClipDurationMs(next, clip.durationMsOr() + length);
            assign(box, std::move(next));
        }
    }
    if (!tracks) {
        for (auto& marker : work.markers) {
            const double time = marker.timeMsOr();
            const double duration = marker.durationMsOr();
            if (time >= at - SECTION_EPS) {
                marker = marker.withTimeMs(time + length);
            } else if (duration > 0 && time + duration > at + SECTION_EPS) {
                marker.durationMs = duration + length;
                schema::dropExtrasKey(marker.extras, QStringLiteral("durationMs"));
            }
        }
    }
    const double atTick = tickOf(work, at);
    const double lenTick = std::max(1.0, std::floor(length * work.bpm * 960 / 60000 + 0.5));
    for (auto& box : work.tracks) {
        if (tracks && !tracks->contains(box->idOr())) { continue; }
        auto track = box.get();
        if (track.chords) {
            schema::List<schema::TimelineChord> chords;
            for (const auto& chord : *track.chords) {
                const double start = double(chord.startTick);
                const double end = start + double(chord.durationTick);
                if (start >= atTick) {
                    chords = chords.push_back(chord.withStartTick(static_cast<std::int64_t>(start + lenTick)));
                } else if (end > atTick) {
                    chords = chords.push_back(chord.withDurationTick(static_cast<std::int64_t>(atTick - start)));
                    chords = chords.push_back(chord.withId(newId())
                                                  .withStartTick(static_cast<std::int64_t>(atTick + lenTick))
                                                  .withDurationTick(static_cast<std::int64_t>(end - atTick)));
                } else {
                    chords = chords.push_back(chord);
                }
            }
            track.chords = chords;
        }
        if (track.automation) {
            schema::List<schema::AutomationLane> lanes;
            for (const auto& lane : *track.automation) { lanes = lanes.push_back(lane.withPoints(listOf(laneInsert(lane.points, at, length)))); }
            track.automation = lanes;
        }
        assign(box, std::move(track));
    }
}

void sectionDelete(Work& work, double from, double to, const Tracks& tracks) {
    const double length = to - from;
    QStringList locked;
    for (const auto& box : work.clips) {
        const auto& clip = *box;
        if (onTrack(clip, tracks) && lockedClip(work, clip) && clip.startMsOr() < to - SECTION_EPS && clipEndMs(clip) > from + SECTION_EPS) {
            locked.append(clip.nameOr() + " (" + clip.idOr() + ")");
        }
    }
    if (!locked.isEmpty()) { throw OpError(("The range cuts or removes locked clips: " + locked.join(", ")).toStdString()); }
    const double ticksPerMs = work.bpm * 960 / 60000;
    const double oldOrigin = work.offset;
    const double fromTick = std::floor((from - oldOrigin) * ticksPerMs + 0.5);
    const double lenTick = std::max(1.0, std::floor(length * ticksPerMs + 0.5));
    const double toTick = fromTick + lenTick;
    for (const auto& box : work.tracks) {
        const auto& track = *box;
        if (tracks && !tracks->contains(track.idOr())) { continue; }
        bool affected = false;
        for (const auto& chord : track.chords.value_or(schema::List<schema::TimelineChord>{})) {
            const double start = double(chord.startTick);
            const double end = start + double(chord.durationTick);
            affected |= start < toTick && end > fromTick;
            if (tracks && oldOrigin > from + SECTION_EPS && end > fromTick) {
                const double nextStart = start >= toTick ? start - lenTick : std::min(start, fromTick);
                const bool keeps = start >= toTick || (end > toTick ? end - lenTick : fromTick) > nextStart;
                if (keeps && nextStart < 0) { throw OpError("The range starts before beat one and would move chords before it"); }
            }
        }
        for (const auto& lane : track.automation.value_or(schema::List<schema::AutomationLane>{})) {
            bool before = false;
            bool after = false;
            for (const auto& point : lane.points) {
                const double at = point.timeMsOr();
                affected |= at >= from - SECTION_EPS && at < to - SECTION_EPS;
                before |= at < from - SECTION_EPS;
                after |= at >= to - SECTION_EPS;
            }
            affected |= before && after;
        }
        if (affected && track.lockedOr()) {
            throw OpError(("The range holds chords or automation on locked tracks: " + track.nameOr()).toStdString());
        }
    }
    double originShiftTicks = 0;
    if (!tracks && oldOrigin > from + SECTION_EPS) {
        const double origin = oldOrigin >= to - SECTION_EPS ? oldOrigin - length : from;
        originShiftTicks = std::floor((oldOrigin - origin) * ticksPerMs + 0.5);
        work.offset = origin;
    }
    auto media = work.media.value_or(std::vector<schema::MediaTrack>{});
    auto clips = cut(work.clips, from, tracks, work.bpm, media, oldOrigin);
    clips = cut(clips, to, tracks, work.bpm, media, oldOrigin);
    std::vector<ClipBox> kept;
    kept.reserve(clips.size());
    for (const auto& box : clips) {
        const auto& clip = *box;
        if (onTrack(clip, tracks) && clipEndMs(clip) > from + SECTION_EPS) {
            const double start = clip.startMsOr();
            const double end = clipEndMs(clip);
            if (start >= to - SECTION_EPS) {
                auto next = clip;
                setClipStartMs(next, std::max(0.0, start - length));
                auto moved = box;
                assign(moved, std::move(next));
                kept.push_back(std::move(moved));
                continue;
            }
            if (!isGroupClip(clip)) { continue; }
            const double nextStart = std::min(start, from);
            const double nextEnd = end > to ? end - length : from;
            if (nextEnd <= nextStart + SECTION_EPS) { continue; }
            auto next = clip;
            setClipStartMs(next, nextStart);
            setClipDurationMs(next, nextEnd - nextStart);
            auto moved = box;
            assign(moved, std::move(next));
            kept.push_back(std::move(moved));
            continue;
        }
        kept.push_back(box);
    }
    IdSet remaining;
    for (const auto& box : kept) { remaining.insert(box->idOr()); }
    IdSet removedMedia;
    std::vector<schema::MediaTrack> keptMedia;
    for (const auto& track : media) {
        if (remaining.contains(track.clipId)) {
            keptMedia.push_back(track);
        } else {
            removedMedia.insert(track.id);
        }
    }
    for (auto& box : kept) {
        const auto& binding = box->trackBinding();
        if (binding && removedMedia.contains(binding->get().trackId)) {
            auto clip = box.get();
            mclip::removeKey(clip, u"trackBinding");
            assign(box, std::move(clip));
        }
    }
    if (work.media) { work.media = std::move(keptMedia); }
    IdSet removedLinks;
    for (const auto& box : clips) {
        if (!remaining.contains(box->idOr()) && !clipLinkId(*box).isEmpty()) { removedLinks.insert(clipLinkId(*box)); }
    }
    work.clips = pruneLinks(std::move(kept), removedLinks);
    if (!tracks) {
        std::vector<schema::TimelineMarker> markers;
        for (auto marker : work.markers) {
            const double start = marker.timeMsOr();
            const double duration = marker.durationMsOr();
            const double end = start + duration;
            if (start >= to - SECTION_EPS) {
                marker = marker.withTimeMs(std::max(0.0, start - length));
            } else if (duration > 0 && end > from + SECTION_EPS) {
                const double nextStart = std::min(start, from);
                const double nextEnd = end > to ? end - length : from;
                if (nextEnd <= nextStart + SECTION_EPS) { continue; }
                marker = marker.withTimeMs(nextStart);
                marker.durationMs = nextEnd - nextStart;
                schema::dropExtrasKey(marker.extras, QStringLiteral("durationMs"));
            } else if (duration == 0 && start >= from - SECTION_EPS) {
                continue;
            }
            markers.push_back(std::move(marker));
        }
        work.markers = std::move(markers);
    }
    for (auto& box : work.tracks) {
        if (tracks && !tracks->contains(box->idOr())) { continue; }
        auto track = box.get();
        if (track.chords) {
            schema::List<schema::TimelineChord> chords;
            for (auto chord : *track.chords) {
                const double start = double(chord.startTick);
                const double end = start + double(chord.durationTick);
                if (end > fromTick) {
                    if (start >= toTick) {
                        chord = chord.withStartTick(static_cast<std::int64_t>(std::max(0.0, start - lenTick + originShiftTicks)));
                    } else {
                        const double nextStart = std::min(start, fromTick);
                        const double nextEnd = end > toTick ? end - lenTick : fromTick;
                        if (nextEnd <= nextStart) { continue; }
                        chord = chord.withStartTick(static_cast<std::int64_t>(std::max(0.0, nextStart + originShiftTicks)))
                                    .withDurationTick(static_cast<std::int64_t>(nextEnd - nextStart));
                    }
                }
                chords = chords.push_back(std::move(chord));
            }
            track.chords = chords;
        }
        if (track.automation) {
            schema::List<schema::AutomationLane> lanes;
            for (const auto& lane : *track.automation) { lanes = lanes.push_back(lane.withPoints(listOf(laneDelete(lane.points, from, to)))); }
            track.automation = lanes;
        }
        assign(box, std::move(track));
    }
}

Content sectionRead(const Work& work, double from, double to, const Tracks& tracks) {
    Content content;
    content.lengthMs = to - from;
    for (const auto& box : work.clips) {
        const auto& original = *box;
        if (!onTrack(original, tracks) || original.startMsOr() >= to - SECTION_EPS || clipEndMs(original) <= from + SECTION_EPS) { continue; }
        for (auto clip : mclip::unrollClip(original, work.bpm, work.offset)) {
            if (clip.startMsOr() >= to - SECTION_EPS || clipEndMs(clip) <= from + SECTION_EPS) { continue; }
            if (isGroupClip(clip)) {
                const double start = std::max(clip.startMsOr(), from);
                const double end = std::min(clipEndMs(clip), to);
                setClipStartMs(clip, start);
                setClipDurationMs(clip, end - start);
            } else {
                if (clip.startMsOr() < from - SECTION_EPS) { clip = mclip::splitClip(clip, from, work.bpm, QStringLiteral("shorten"), work.offset).second; }
                if (clipEndMs(clip) > to + SECTION_EPS) { clip = mclip::splitClip(clip, to, work.bpm, QStringLiteral("shorten"), work.offset).first; }
            }
            const auto reframeId = clip.reframe() ? clip.reframe()->get().trackId.value_or(QString()) : QString();
            for (const auto& resource : work.media.value_or(std::vector<schema::MediaTrack>{})) {
                if (resource.clipId != original.idOr()) { continue; }
                auto sliced = mclip::sliceMediaTrack(resource, clip);
                if (resource.id == reframeId) {
                    auto reframe = clip.reframe()->get();
                    reframe.trackId = sliced.id;
                    clip.editCold([&](auto& c) { c.reframe = schema::Box<schema::ClipReframe>(std::move(reframe)); });
                }
                content.media.push_back(std::move(sliced));
            }
            setClipStartMs(clip, clip.startMsOr() - from);
            mclip::setLocked(clip, false);
            content.clips.push_back(std::move(clip));
        }
    }
    if (!tracks) {
        for (auto marker : work.markers) {
            const double start = marker.timeMsOr();
            const double duration = marker.durationMsOr();
            if (duration > 0) {
                const double lo = std::max(start, from);
                const double hi = std::min(start + duration, to);
                if (hi <= lo + SECTION_EPS) { continue; }
                marker = marker.withTimeMs(lo - from);
                marker.durationMs = hi - lo;
                schema::dropExtrasKey(marker.extras, QStringLiteral("durationMs"));
            } else {
                if (start < from - SECTION_EPS || start >= to - SECTION_EPS) { continue; }
                marker = marker.withTimeMs(start - from);
            }
            content.markers.push_back(std::move(marker));
        }
    }
    const double fromTick = tickOf(work, from);
    const double toTick = fromTick + std::max(1.0, std::floor((to - from) * work.bpm * 960 / 60000 + 0.5));
    for (const auto& box : work.tracks) {
        const auto& track = *box;
        const auto id = track.idOr();
        if (tracks && !tracks->contains(id)) { continue; }
        ChordEntry entry{id, {}};
        for (const auto& chord : track.chords.value_or(schema::List<schema::TimelineChord>{})) {
            const double start = double(chord.startTick);
            const double lo = std::max(start, fromTick);
            const double hi = std::min(start + double(chord.durationTick), toTick);
            if (hi > lo) {
                entry.chords.push_back(chord.withStartTick(static_cast<std::int64_t>(lo - fromTick)).withDurationTick(static_cast<std::int64_t>(hi - lo)));
            }
        }
        if (!entry.chords.empty()) { content.chords.push_back(std::move(entry)); }
        for (const auto& lane : track.automation.value_or(schema::List<schema::AutomationLane>{})) {
            const auto points = sortedPoints(lane.points);
            if (points.empty() || points.front().timeMsOr() >= to - SECTION_EPS) { continue; }
            content.automation.push_back({id, laneIdValue(lane), laneTarget(lane), shiftPoints(lanePiece(points, from, to), -from),
                                          lane.enabled == std::optional<bool>(false) || lane.extras.value(u"enabled") == QJsonValue(false)});
        }
    }
    return content;
}

IdSet receivingTracks(const Content& content) {
    IdSet receiving;
    for (const auto& clip : content.clips) { receiving.insert(clip.trackIdOr()); }
    for (const auto& entry : content.chords) { receiving.insert(entry.trackId); }
    for (const auto& entry : content.automation) { receiving.insert(entry.trackId); }
    return receiving;
}

void assertReceivingWritable(const Work& work, const Content& content) {
    const auto receiving = receivingTracks(content);
    for (const auto& box : work.tracks) {
        if (receiving.contains(box->idOr()) && box->lockedOr()) {
            throw OpError(("The copy would write into locked track: " + box->nameOr() + " (" + box->idOr() + ")").toStdString());
        }
    }
}

void sectionPlace(Work& work, const Content& content, double at) {
    IdSet existing;
    for (const auto& box : work.tracks) { existing.insert(box->idOr()); }
    assertReceivingWritable(work, content);
    QHash<QString, QString> ids;
    QHash<QString, QString> links;
    QHash<QString, int> linkCounts;
    for (const auto& clip : content.clips) {
        if (existing.contains(clip.trackIdOr()) && !clipLinkId(clip).isEmpty()) { ++linkCounts[clipLinkId(clip)]; }
    }
    for (const auto& clip : content.clips) { ids.insert(clip.idOr(), newId()); }
    QHash<QString, QString> mediaIds;
    auto media = work.media.value_or(std::vector<schema::MediaTrack>{});
    for (const auto& track : content.media) {
        const auto owner = track.clipId;
        if (!ids.contains(owner)) { continue; }
        const auto id = newId();
        mediaIds.insert(track.id, id);
        media.push_back(track.withId(id).withClipId(ids.value(owner)));
    }
    if (!media.empty() || work.media) { work.media = std::move(media); }
    for (auto clip : content.clips) {
        if (!existing.contains(clip.trackIdOr())) { continue; }
        setClipStartMs(clip, at + clip.startMsOr());
        mclip::setId(clip, ids.value(clip.idOr()));
        mclip::setLocked(clip, false);
        if (mclip::hasKey(clip, u"parentId")) {
            const auto parent = clip.parentIdOr();
            if (ids.contains(parent)) {
                clip.editCold([&](auto& c) { c.parentId = ids.value(parent); });
                schema::dropExtrasKey(clip.extras, QStringLiteral("parentId"));
            } else {
                mclip::removeKey(clip, u"parentId");
            }
        }
        const auto link = clipLinkId(clip);
        if (!link.isEmpty() && linkCounts.value(link) >= 2) {
            if (!links.contains(link)) { links.insert(link, newId()); }
            mclip::setLinkId(clip, links.value(link));
        } else {
            mclip::removeKey(clip, u"linkId");
        }
        if (clip.reframe() && mediaIds.contains(clip.reframe()->get().trackId.value_or(QString()))) {
            auto reframe = clip.reframe()->get();
            reframe.trackId = mediaIds.value(*reframe.trackId);
            clip.editCold([&](auto& c) { c.reframe = schema::Box<schema::ClipReframe>(std::move(reframe)); });
        }
        if (clip.trackBinding() && mediaIds.contains(clip.trackBinding()->get().trackId)) {
            auto binding = clip.trackBinding()->get();
            binding.trackId = mediaIds.value(binding.trackId);
            clip.editCold([&](auto& c) { c.trackBinding = schema::Box<schema::TrackBinding>(std::move(binding)); });
        }
        if (clip.notes) {
            schema::List<schema::MidiNote> notes;
            for (const auto& note : *clip.notes) { notes = notes.push_back(note.withId(newId())); }
            clip.notes = notes;
        }
        work.clips.emplace_back(std::move(clip));
    }
    for (const auto& marker : content.markers) { work.markers.push_back(marker.withId(newId()).withTimeMs(at + marker.timeMsOr())); }
    const double atTick = tickOf(work, at);
    for (auto& box : work.tracks) {
        auto track = box.get();
        const auto id = track.idOr();
        std::vector<schema::TimelineChord> chords;
        if (track.chords) { chords.assign(track.chords->begin(), track.chords->end()); }
        for (const auto& entry : content.chords) {
            if (entry.trackId != id) { continue; }
            for (const auto& chord : entry.chords) {
                chords.push_back(chord.withId(newId()).withStartTick(static_cast<std::int64_t>(atTick + double(chord.startTick))));
            }
        }
        if (!chords.empty() || track.chords) { track.chords = listOf(chords); }
        std::vector<schema::AutomationLane> lanes;
        if (track.automation) { lanes.assign(track.automation->begin(), track.automation->end()); }
        for (const auto& entry : content.automation) {
            if (entry.trackId != id) { continue; }
            std::optional<std::size_t> index;
            for (std::size_t j = 0; j < lanes.size(); ++j) {
                if (laneIdValue(lanes[j]) == entry.laneId || laneTarget(lanes[j]) == entry.target) {
                    index = j;
                    break;
                }
            }
            schema::AutomationLane lane;
            if (index) {
                lane = lanes[*index];
            } else {
                lane.omittedFields_.set();
                lane = lane.withId(newId());
                if (entry.target) { lane = lane.withTarget(*entry.target); }
                if (entry.disabled) { lane.enabled = false; }
            }
            lane = lane.withPoints(listOf(lanePaste(lane.points, at, content.lengthMs, entry.points)));
            if (index) {
                lanes[*index] = std::move(lane);
            } else {
                lanes.push_back(std::move(lane));
            }
        }
        if (!lanes.empty() || track.automation) { track.automation = listOf(lanes); }
        assign(box, std::move(track));
    }
}

// encloseSectionGroups: a group that held its children grows to hold them again.
void encloseGroups(const schema::Document& before, Work& work) {
    QHash<QString, const Clip*> originals;
    QHash<QString, bool> eligible;
    for (const auto& box : before.clips) {
        originals.insert(box->idOr(), &box.get());
        if (isGroupClip(*box)) { eligible.insert(box->idOr(), true); }
    }
    for (const auto& box : before.clips) {
        const auto parentId = box->parentIdOr();
        if (!eligible.contains(parentId)) { continue; }
        const auto* parent = originals.value(parentId);
        if (box->startMsOr() < parent->startMsOr() - SECTION_EPS || clipEndMs(*box) > clipEndMs(*parent) + SECTION_EPS) {
            eligible[parentId] = false;
        }
    }
    auto& clips = work.clips;
    QHash<QString, std::size_t> indices;
    QHash<QString, int> pending;
    for (std::size_t i = 0; i < clips.size(); ++i) { indices.insert(clips[i]->idOr(), i); }
    for (const auto& box : clips) {
        if (const auto parent = box->parentIdOr(); indices.contains(parent)) { ++pending[parent]; }
    }
    std::vector<std::size_t> queue;
    for (std::size_t i = 0; i < clips.size(); ++i) {
        if (pending.value(clips[i]->idOr()) == 0) { queue.push_back(i); }
    }
    for (std::size_t q = 0; q < queue.size(); ++q) {
        const auto parentId = clips[queue[q]]->parentIdOr();
        if (!indices.contains(parentId)) { continue; }
        const auto i = indices.value(parentId);
        if (eligible.value(parentId)) {
            const auto& child = *clips[queue[q]];
            auto parent = clips[i].get();
            const double start = std::min(parent.startMsOr(), child.startMsOr());
            const double end = std::max(clipEndMs(parent), clipEndMs(child));
            setClipStartMs(parent, start);
            setClipDurationMs(parent, end - start);
            assign(clips[i], std::move(parent));
        }
        if (--pending[parentId] == 0) { queue.push_back(i); }
    }
}

app::EditResult finish(Work& work) {
    encloseGroups(work.base(), work);
    return {work.commit(), {}};
}

}  // namespace

std::vector<ClipBox> cutClips(const std::vector<ClipBox>& clips, double at, double bpm, std::vector<schema::MediaTrack>& media,
                              const QString& crossing, double gridOffsetMs) {
    return cut(clips, at, std::nullopt, bpm, media, gridOffsetMs, crossing);
}

app::EditResult placeClips(const schema::Root& root, const std::vector<Clip>& clips, double lengthMs, const std::vector<double>& ats) {
    if (!root) { return {}; }
    Content content;
    content.lengthMs = lengthMs;
    content.clips = clips;
    Work work(root);
    for (const double at : ats) { sectionPlace(work, content, at); }
    return {work.commit(), {}};
}

double barMs(const schema::Document& doc, double bar) {
    if (!std::isfinite(bar) || bar < 1 || std::floor(bar) != bar) { throw OpError("Bar must be a whole number from 1"); }
    return nt::doc::tempoOffsetMs(doc) + (bar - 1) * beatMs(doc) * signatureField(doc, true);
}

double musicTime(const schema::Document& doc, const QJsonObject& payload, const QString& msKey) {
    return sectionTime(doc, payload, QStringLiteral("atBar"), msKey);
}

app::EditResult insertTimeEdit(const schema::Root& root, const QJsonObject& p) {
    if (!root) { return {}; }
    const auto& doc = *root;
    const double at = sectionTime(doc, p, QStringLiteral("atBar"), QStringLiteral("atMs"));
    if (p.contains(u"bars") == p.contains(u"ms")) { throw OpError("Send bars or ms for the length"); }
    const double length = p.contains(u"ms") ? p.value(u"ms").toDouble() : p.value(u"bars").toDouble() * (barMs(doc, 2) - barMs(doc, 1));
    if (!std::isfinite(length) || length <= 0) { throw OpError("Inserted time must be longer than 0 ms"); }
    const auto tracks = sectionTracks(doc, p);
    Work work(root);
    sectionInsert(work, at, length, tracks);
    return finish(work);
}

app::EditResult deleteTimeEdit(const schema::Root& root, const QJsonObject& p) {
    if (!root) { return {}; }
    const auto [from, to] = sectionRange(*root, p);
    const auto tracks = sectionTracks(*root, p);
    Work work(root);
    sectionDelete(work, from, to, tracks);
    return finish(work);
}

app::EditResult duplicateRangeEdit(const schema::Root& root, const QJsonObject& p) {
    if (!root) { return {}; }
    const auto [from, to] = sectionRange(*root, p);
    const auto tracks = sectionTracks(*root, p);
    Work work(root);
    const auto content = sectionRead(work, from, to, tracks);
    sectionInsert(work, to, to - from, tracks);
    sectionPlace(work, content, to);
    return finish(work);
}

app::EditResult pasteRangeEdit(const schema::Root& root, const QJsonObject& p) {
    if (!root) { return {}; }
    const auto& doc = *root;
    const double at = sectionTime(doc, p, QStringLiteral("atBar"), QStringLiteral("atMs"));
    const auto content = contentFromJson(doc, p.value(u"content").toObject());
    const double length = content.lengthMs;
    if (!std::isfinite(length) || length <= 0) { throw OpError("The section must be longer than 0 ms"); }
    Work work(root);
    assertReceivingWritable(work, content);
    const auto mode = p.value(u"mode").toString(QStringLiteral("insert"));
    if (mode == u"insert") {
        sectionInsert(work, at, length, std::nullopt);
    } else if (mode == u"overwrite") {
        const auto receiving = receivingTracks(content);
        sectionDelete(work, at, at + length, receiving);
        sectionInsert(work, at, length, receiving);
    } else {
        throw OpError("Paste mode must be insert or overwrite");
    }
    sectionPlace(work, content, at);
    return finish(work);
}

QJsonObject readSectionContent(const schema::Document& doc, const QJsonObject& payload) {
    const auto [from, to] = sectionRange(doc, payload);
    const auto tracks = sectionTracks(doc, payload);
    const Work work(std::make_shared<const schema::Document>(doc));
    return contentToJson(sectionRead(work, from, to, tracks));
}

}  // namespace nt::edit::section
