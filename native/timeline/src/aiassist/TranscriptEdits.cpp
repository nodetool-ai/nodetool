#include "aiassist/StoryEdits.h"

#include "aiassist/AssistDocument.h"
#include "edit/ClipOps.h"
#include "edit/SpeechJoins.h"
#include "edit/StructureEdits.h"
#include "edit/TypedEdits.h"

#include <QHash>
#include <QJsonArray>
#include <QRegularExpression>
#include <QSet>
#include <QUuid>

#include <algorithm>
#include <cmath>
#include <functional>
#include <limits>
#include <map>
#include <vector>

namespace nt::aiassist::typed {

using app::EditResult;
using schema::Box;
using schema::TimelineClip;
using Doc = schema::Document;

namespace {
QString freshId() { return QUuid::createUuid().toString(QUuid::Id128); }

schema::Root rootOf(const Doc& doc) { return std::make_shared<const Doc>(doc); }

QJsonValue promptValue(const TimelineClip& clip) {
    return clip.prompt() ? QJsonValue(*clip.prompt()) : clip.extras.value(u"prompt");
}

bool transcriptClip(const TimelineClip& clip) {
    return clip.caption() || clip.extras.contains(u"caption") || clip.bindingKindOr() == u"text-to-audio";
}

// The transcript clips in time order, then id order, as indices into `doc.clips`.
std::vector<std::size_t> timeOrder(const Doc& doc) {
    std::vector<std::size_t> result;
    for (std::size_t i = 0; i < doc.clips.size(); ++i) {
        if (transcriptClip(doc.clips[i].get())) { result.push_back(i); }
    }
    std::stable_sort(result.begin(), result.end(), [&](std::size_t a, std::size_t b) {
        const auto& x = doc.clips[a].get();
        const auto& y = doc.clips[b].get();
        return x.startMsOr() == y.startMsOr() ? x.idOr() < y.idOr() : x.startMsOr() < y.startMsOr();
    });
    return result;
}

// Resource prefixes resolve only against the clips of the document (TranscriptBeats.cpp ResourceIds).
class ResourceIds {
public:
    explicit ResourceIds(const Doc& doc) {
        static const QRegularExpression canonicalId(QStringLiteral("^[0-9a-f]{32}$"));
        for (const auto& box : doc.clips) {
            const auto full = box->idOr();
            exact.insert(full);
            if (full.size() == 32 && canonicalId.match(full).hasMatch()) {
                const auto prefix = full.left(12);
                if (prefixes.contains(prefix)) { ambiguous.insert(prefix); }
                else { prefixes.insert(prefix, full); }
            }
        }
    }
    QString resolve(const QString& input) const {
        if (exact.contains(input)) { return input; }
        static const QRegularExpression shortId(QStringLiteral("^[0-9a-f]{12}$"));
        return input.size() == 12 && shortId.match(input).hasMatch() && !ambiguous.contains(input) ? prefixes.value(input) : QString{};
    }
private:
    QSet<QString> exact;
    QHash<QString, QString> prefixes;
    QSet<QString> ambiguous;
};

struct Reflow {
    std::optional<QStringList> orderedClipIds;
    QHash<QString, double> previousDurations;
};

Doc reflow(const Doc& doc, const Reflow& options) {
    const ResourceIds resources(doc);
    const auto sorted = timeOrder(doc);
    QHash<QString, double> offsets;
    QHash<QString, std::size_t> byId;
    double previousEnd = 0;
    for (const auto i : sorted) {
        const auto& clip = doc.clips[i].get();
        const auto clipId = clip.idOr();
        const auto start = clip.startMsOr();
        offsets.insert(clipId, start - previousEnd);
        previousEnd = start + (options.previousDurations.contains(clipId) ? options.previousDurations.value(clipId) : clip.durationMsOr());
        byId.insert(clipId, i);
    }
    std::vector<std::size_t> ordered;
    QSet<QString> orderedIds;
    if (options.orderedClipIds) {
        for (const auto& input : *options.orderedClipIds) {
            const auto clipId = resources.resolve(input);
            if (byId.contains(clipId)) { ordered.push_back(byId.value(clipId)); }
            orderedIds.insert(clipId);
        }
        for (const auto i : sorted) {
            if (!orderedIds.contains(doc.clips[i]->idOr())) { ordered.push_back(i); }
        }
    } else {
        ordered = sorted;
    }
    QHash<QString, TimelineClip> patched;
    double cursor = 0, lastStart = 0;
    for (const auto i : ordered) {
        auto clip = doc.clips[i].get();
        const auto clipId = clip.idOr();
        const auto start = std::max({0.0, lastStart, cursor + offsets.value(clipId)});
        auto duration = clip.durationMsOr();
        if (clip.bindingKindOr() == u"text-to-audio" && duration <= 0) { duration = 3000; }
        if (clip.startMsOr() != start || clip.durationMsOr() != duration) {
            nt::edit::setClipStartMs(clip, start);
            nt::edit::setClipDurationMs(clip, duration);
            patched.insert(clipId, clip);
        }
        lastStart = start;
        cursor = start + duration;
    }
    double end = 0;
    auto clips = doc.clips;
    for (std::size_t i = 0; i < doc.clips.size(); ++i) {
        const auto& clip = doc.clips[i].get();
        const auto found = patched.constFind(clip.idOr());
        if (found != patched.cend()) { clips = clips.set(i, Box<TimelineClip>(*found)); end = std::max(end, found->startMsOr() + found->durationMsOr()); }
        else { end = std::max(end, clip.startMsOr() + clip.durationMsOr()); }
    }
    return doc.withClips(std::move(clips)).withDurationMs(end);
}

// The beat edits cannot change a locked unit or add a clip to a locked track (AssistEdits.cpp beatEdit).
EditResult guarded(const schema::Root& root, const Doc& result) {
    nt::edit::DocIndex index(root);
    QHash<QString, const TimelineClip*> before;
    for (const auto& box : root->clips) { before.insert(box->idOr(), &box.get()); }
    QHash<QString, const TimelineClip*> after;
    for (const auto& box : result.clips) {
        const auto& clip = box.get();
        after.insert(clip.idOr(), &clip);
        if (!before.contains(clip.idOr()) && index.lockedTrackIds().count(clip.trackIdOr())) { return {}; }
    }
    for (const auto& id : index.lockedTargetIds()) {
        const auto b = before.value(id, nullptr), a = after.value(id, nullptr);
        if ((b == nullptr) != (a == nullptr) || (b && !(*b == *a))) { return {}; }
    }
    return finish(root, result);
}

Doc addBeatDoc(const Doc& doc, const QJsonObject& payload, bool& duplicate) {
    duplicate = false;
    auto tracks = doc.tracks;
    QSet<QString> audioTracks, used;
    for (const auto& box : doc.clips) { used.insert(box->trackIdOr()); }
    QString firstAudio, namedVoice;
    for (const auto& box : doc.tracks) {
        const auto& track = box.get();
        if (track.typeOr() != u"audio") { continue; }
        const auto trackId = track.idOr();
        audioTracks.insert(trackId);
        if (firstAudio.isEmpty() && !used.contains(trackId)) { firstAudio = trackId; }
        if (namedVoice.isEmpty() && track.nameOr() == u"Voiceover") { namedVoice = trackId; }
    }
    QString trackId;
    double end = 0;
    for (const auto i : timeOrder(doc)) {
        const auto& clip = doc.clips[i].get();
        end = std::max(end, clip.startMsOr() + clip.durationMsOr());
        if (audioTracks.contains(clip.trackIdOr())) { trackId = clip.trackIdOr(); }
    }
    if (trackId.isEmpty()) { trackId = namedVoice.isEmpty() ? firstAudio : namedVoice; }
    if (trackId.isEmpty()) {
        trackId = payload.value("newTrackId").toString();
        if (trackId.isEmpty()) { trackId = freshId(); }
        tracks = tracks.push_back(newTrack({{"id", trackId}, {"name", "Voiceover"}, {"type", "audio"},
                                            {"index", static_cast<int>(tracks.size())}, {"visible", true}, {"locked", false}}));
    }
    const auto clipId = payload.value("id").toString().isEmpty() ? freshId() : payload.value("id").toString();
    for (const auto& box : doc.clips) {
        if (box->idOr() == clipId) { duplicate = true; return doc; }
    }
    const auto text = payload.value("text").toString();
    const auto name = text.left(30).trimmed();
    const QJsonObject clip{{"id", clipId}, {"paragraphId", clipId}, {"name", name.isEmpty() ? "Voiceover" : name}, {"trackId", trackId},
        {"startMs", end}, {"durationMs", 3000}, {"mediaType", "audio"}, {"sourceType", "generated"}, {"bindingKind", "text-to-audio"},
        {"prompt", text}, {"provider", payload.value("provider").toString("openai")}, {"model", payload.value("model").toString("tts-1")},
        {"voice", payload.value("voice").toString("alloy")}, {"status", "draft"}, {"locked", false}, {"versions", QJsonArray{}}};
    return doc.withTracks(std::move(tracks)).withClips(doc.clips.push_back(Box<TimelineClip>(newClip(clip))));
}

// The delete of one time range (AssistDocument.cpp deleteTranscriptRange).
Doc deleteRange(const Doc& doc, double start, double end) {
    if (!std::isfinite(start) || !std::isfinite(end) || start < 0 || end <= start) { return doc; }
    const auto root = rootOf(doc);
    nt::edit::DocIndex index(root);
    const auto locked = index.lockedTargetIds();
    for (const auto& box : doc.clips) {
        const auto& clip = box.get();
        if (!locked.count(clip.idOr()) || !clip.caption()) { continue; }
        for (const auto& word : clip.caption()->get().words) {
            const double offset = clip.startMsOr();
            if (offset + word.startMsOr() < end && offset + word.endMsOr() > start) { return doc; }
        }
    }
    QHash<QString, QString> heads, tails;
    const auto relink = [](TimelineClip clip, QHash<QString, QString>& groups) {
        const auto link = clip.linkIdOr();
        if (!link.isEmpty()) {
            if (!groups.contains(link)) { groups.insert(link, freshId()); }
            const auto mapped = groups.value(link);
            clip.editCold([&](auto& cold) { cold.linkId = mapped; });
            schema::dropExtrasKey(clip.extras, QStringLiteral("linkId"));
        }
        return clip;
    };
    const double span = end - start;
    const auto shifted = [start, end, span](double t) { return t <= start ? t : t >= end ? t - span : start; };
    // A track keeps every clip where it is when one of its clips cannot follow the cut: a locked clip at or
    // after it, or a time-remapped clip that overlaps it (splitClip refuses a remap).
    QSet<QString> heldTracks;
    for (const auto& box : doc.clips) {
        const auto& clip = box.get();
        const double a = clip.startMsOr();
        const double b = a + clip.durationMsOr();
        if (b <= start) { continue; }
        if (locked.count(clip.idOr()) || ((clip.timeRemap() || clip.extras.contains(u"timeRemap")) && a < end)) { heldTracks.insert(clip.trackIdOr()); }
    }
    std::vector<Box<TimelineClip>> next;
    QHash<QString, QString> removedGroups;
    double duration = 0;
    const auto append = [&](Box<TimelineClip> box) {
        duration = std::max(duration, box->startMsOr() + box->durationMsOr());
        next.push_back(std::move(box));
    };
    for (const auto& box : doc.clips) {
        const auto& clip = box.get();
        const double a = clip.startMsOr();
        const double b = a + clip.durationMsOr();
        if (b <= start || heldTracks.contains(clip.trackIdOr())) { append(box); continue; }
        if (a >= end) { auto moved = clip; nt::edit::setClipStartMs(moved, a - span); append(Box<TimelineClip>(std::move(moved))); continue; }
        if (nt::edit::isGroupClip(clip)) {
            // A group spans what is left of its window. A group inside the cut goes, and its children move to its parent.
            const double from = shifted(a), to = shifted(b);
            if (to > from) {
                auto kept = clip;
                nt::edit::setClipStartMs(kept, from);
                nt::edit::setClipDurationMs(kept, to - from);
                append(Box<TimelineClip>(std::move(kept)));
            } else {
                removedGroups.insert(clip.idOr(), clip.parentIdOr());
            }
            continue;
        }
        if (start > a) {
            auto head = nt::edit::structural::splitClip(clip, start).first;
            head.id = clip.id;
            head.setOmitted(TimelineClip::Field::Id, false);
            schema::dropExtrasKey(head.extras, QStringLiteral("id"));
            append(Box<TimelineClip>(relink(std::move(head), heads)));
        }
        if (end < b) {
            auto tail = nt::edit::structural::splitClip(clip, end).second;
            nt::edit::setClipStartMs(tail, start);
            append(Box<TimelineClip>(relink(std::move(tail), tails)));
        }
    }
    if (!removedGroups.isEmpty()) {
        for (auto& box : next) {
            auto parent = box->parentIdOr();
            if (!removedGroups.contains(parent)) { continue; }
            // Bounded: a parent cycle among removed groups must not loop.
            for (qsizetype step = 0; step <= removedGroups.size() && removedGroups.contains(parent); ++step) { parent = removedGroups.value(parent); }
            if (removedGroups.contains(parent)) { parent.clear(); }
            auto clip = box.get();
            clip.editCold([&](auto& cold) { if (parent.isEmpty()) { cold.parentId.reset(); } else { cold.parentId = parent; } });
            schema::dropExtrasKey(clip.extras, QStringLiteral("parentId"));
            box = Box<TimelineClip>(std::move(clip));
        }
    }
    schema::Rows<TimelineClip> rows(next.begin(), next.end());
    return doc.withClips(std::move(rows)).withDurationMs(duration);
}
}  // namespace

EditResult correctTranscript(const schema::Root& root, const QJsonObject& payload) {
    const auto id = resolveId(payload.value("clipId").toString(), clipIds(*root));
    if (!id || !payload.value("text").isString() || !payload.value("wordIndex").isDouble()) { return {}; }
    const double indexValue = payload.value("wordIndex").toDouble();
    if (!std::isfinite(indexValue) || indexValue < 0 || indexValue > std::numeric_limits<int>::max() || indexValue != static_cast<int>(indexValue)) { return {}; }
    const auto index = static_cast<std::size_t>(indexValue);
    nt::edit::DocIndex doc(root);
    const auto at = doc.clipIndex(*id);
    if (!at || doc.lockedTargetIds().count(*id)) { return {}; }
    auto clip = doc.clipAt(*at);
    // A clip parses every caption object: without a typed caption there is no word to correct.
    if (!clip.caption()) { return {}; }
    const schema::ClipCaption caption = clip.caption()->get();
    if (index >= caption.words.size()) { return {}; }
    nt::edit::setClipCaption(clip, caption.withWords(caption.words.set(index, caption.words[index].withWord(payload.value("text").toString()))));
    nt::edit::ClipChanges changes(doc);
    changes.set(*at, std::move(clip));
    return {changes.commit(), {}};
}

namespace {
// The delete of one range, with the short fades at the join that `joinFadeMs` asks for (edit/SpeechJoins.h).
Doc deleteRangeJoined(const Doc& doc, double start, double end, const nt::edit::JoinFade& fade) {
    auto next = deleteRange(doc, start, end);
    if (!fade.active() || next.clips == doc.clips) { return next; }
    return nt::edit::fadeSpeechJoins(std::move(next), fade, start, start);
}
}  // namespace

EditResult deleteTranscriptRange(const schema::Root& root, const QJsonObject& payload) {
    return finish(root, deleteRangeJoined(*root, payload.value("startMs").toDouble(-1), payload.value("endMs").toDouble(-1), nt::edit::joinFadeOf(payload)));
}

namespace {
bool isFiller(const schema::CaptionWord& word) {
    static const QSet<QString> fillers{"um", "umm", "uh", "uhh", "uhm", "erm", "er", "eh", "ah", "hmm", "mhm", "mm", "uh-huh", "mm-hmm"};
    static const QRegularExpression punctuation("[.,!?;:]+$");
    auto normalized = word.wordOr().toLower();
    normalized.remove(punctuation);
    const auto kind = word.kindOr();
    return kind == u"filler" || (kind.isEmpty() && fillers.contains(normalized.trimmed()));
}

// The finite, non-empty `ranges` of a payload, latest first.
std::vector<std::pair<double, double>> payloadRanges(const QJsonArray& values) {
    std::vector<std::pair<double, double>> ranges;
    for (const auto& value : values) {
        const auto range = value.toObject();
        const double start = range.value("startMs").toDouble(-1), end = range.value("endMs").toDouble(-1);
        if (std::isfinite(start) && std::isfinite(end) && start >= 0 && end > start) { ranges.emplace_back(start, end); }
    }
    return ranges;
}
}  // namespace

std::vector<FillerRun> fillerRuns(const schema::Document& doc) {
    std::vector<FillerRun> runs;
    for (const auto& box : doc.clips) {
        const auto& clip = box.get();
        const auto caption = clip.caption();
        if (!caption) { continue; }
        const double offset = clip.startMsOr(), length = clip.durationMsOr();
        std::vector<const schema::CaptionWord*> words;
        for (const auto& word : caption->get().words) {
            // A word belongs to the clip when its midpoint lies in it (TranscriptDocument.h).
            const double middle = (word.startMsOr() + word.endMsOr()) / 2;
            if (word.endMsOr() > word.startMsOr() && middle >= 0 && middle <= length) { words.push_back(&word); }
        }
        std::stable_sort(words.begin(), words.end(), [](const auto* a, const auto* b) { return a->startMsOr() < b->startMsOr(); });
        const auto spoken = [](const schema::CaptionWord& word) { return !isFiller(word) && word.kindOr() != u"pause"; };
        for (std::size_t i = 0; i < words.size(); ++i) {
            if (!isFiller(*words[i])) { continue; }
            std::size_t last = i;
            while (last + 1 < words.size() && isFiller(*words[last + 1])) { ++last; }
            FillerRun run;
            run.clipId = clip.idOr();
            run.clipSpan = {offset, offset + length};
            run.removed = {offset + words[i]->startMsOr(), offset + words[last]->endMsOr()};
            for (std::size_t k = i; k <= last; ++k) { run.text += (k > i ? QStringLiteral(" ") : QString()) + words[k]->wordOr(); }
            for (std::size_t k = i; k-- > 0;) {
                if (spoken(*words[k])) { run.before = transcript::Span{offset + words[k]->startMsOr(), offset + words[k]->endMsOr()}; break; }
            }
            for (std::size_t k = last + 1; k < words.size(); ++k) {
                if (spoken(*words[k])) { run.after = transcript::Span{offset + words[k]->startMsOr(), offset + words[k]->endMsOr()}; break; }
            }
            runs.push_back(std::move(run));
            i = last;
        }
    }
    return runs;
}

std::optional<WordCut> wordCut(const schema::Document& doc, double startMs, double endMs) {
    if (!std::isfinite(startMs) || !std::isfinite(endMs) || endMs <= startMs) { return std::nullopt; }
    WordCut cut;
    cut.removed = {startMs, endMs};
    double firstRemoved = std::numeric_limits<double>::infinity();
    double lastRemoved = -std::numeric_limits<double>::infinity();
    for (const auto& box : doc.clips) {
        const auto& clip = box.get();
        const auto caption = clip.caption();
        if (!caption) { continue; }
        const double offset = clip.startMsOr(), length = clip.durationMsOr();
        std::vector<const schema::CaptionWord*> words;
        for (const auto& word : caption->get().words) {
            // A word belongs to the clip when its midpoint lies in it (TranscriptDocument.h).
            const double middle = (word.startMsOr() + word.endMsOr()) / 2;
            if (word.endMsOr() > word.startMsOr() && middle >= 0 && middle <= length) { words.push_back(&word); }
        }
        std::stable_sort(words.begin(), words.end(), [](const auto* a, const auto* b) { return a->startMsOr() < b->startMsOr(); });
        const auto inside = [&](const schema::CaptionWord* word) {
            const double middle = offset + (word->startMsOr() + word->endMsOr()) / 2;
            return middle >= startMs && middle < endMs;
        };
        const auto first = std::find_if(words.begin(), words.end(), inside);
        if (first == words.end()) { continue; }
        auto last = first;
        for (auto it = first; it != words.end() && inside(*it); ++it) { last = it; }
        cut.clipIds.append(clip.idOr());
        cut.clipSpan = cut.clipIds.size() == 1 ? transcript::Span{offset, offset + length}
                                               : transcript::Span{std::min(cut.clipSpan.startMs, offset), std::max(cut.clipSpan.endMs, offset + length)};
        const auto spoken = [](const schema::CaptionWord* word) { return word->kindOr() != u"pause"; };
        // The words beside the cut are the clip's own: the speech whose sound the cut must not clip.
        if (offset + (*first)->startMsOr() < firstRemoved) {
            firstRemoved = offset + (*first)->startMsOr();
            cut.before.reset();
            for (auto it = first; it != words.begin();) {
                --it;
                if (spoken(*it)) { cut.before = transcript::Span{offset + (*it)->startMsOr(), offset + (*it)->endMsOr()}; break; }
            }
        }
        if (offset + (*last)->endMsOr() > lastRemoved) {
            lastRemoved = offset + (*last)->endMsOr();
            cut.after.reset();
            for (auto it = last + 1; it != words.end(); ++it) {
                if (spoken(*it)) { cut.after = transcript::Span{offset + (*it)->startMsOr(), offset + (*it)->endMsOr()}; break; }
            }
        }
        for (auto it = first; it <= last; ++it) { cut.text += (cut.text.isEmpty() ? QString() : QStringLiteral(" ")) + (*it)->wordOr(); }
    }
    if (cut.clipIds.isEmpty()) { return std::nullopt; }
    return cut;
}

std::vector<std::pair<double, double>> fillerWordRanges(const schema::Document& doc) {
    std::vector<std::pair<double, double>> ranges;
    for (const auto& box : doc.clips) {
        const auto& clip = box.get();
        const auto caption = clip.caption();
        if (!caption) { continue; }
        for (const auto& word : caption->get().words) {
            if (isFiller(word)) { ranges.emplace_back(clip.startMsOr() + word.startMsOr(), clip.startMsOr() + word.endMsOr()); }
        }
    }
    return ranges;
}

EditResult removeFillers(const schema::Root& root, const QJsonObject& payload) {
    // Ranges measured against the audio (AudioRoles::removeFillers). Without them, the word times.
    auto ranges = payload.contains("ranges") ? payloadRanges(payload.value("ranges").toArray()) : fillerWordRanges(*root);
    std::sort(ranges.begin(), ranges.end(), std::greater<>());
    const auto fade = nt::edit::joinFadeOf(payload);
    Doc doc = *root;
    for (const auto& [start, end] : ranges) { doc = deleteRangeJoined(doc, start, end, fade); }
    return finish(root, std::move(doc));
}

EditResult applyTranscription(const schema::Root& root, const QJsonObject& payload) {
    const auto id = payload.value("clipId").toString();
    nt::edit::DocIndex doc(root);
    if (doc.lockedTargetIds().count(id)) { return {}; }
    schema::List<schema::CaptionWord> words;
    for (const auto& value : payload.value("words").toArray()) {
        const auto word = value.toObject();
        if (!word.value("word").isString() || !word.value("startMs").isDouble() || !word.value("endMs").isDouble()) { continue; }
        if (!std::isfinite(word.value("startMs").toDouble()) || !std::isfinite(word.value("endMs").toDouble())) { continue; }
        words = words.push_back(schema::CaptionWord()
                                    .withWord(word.value("word").toString())
                                    .withStartMs(word.value("startMs").toDouble())
                                    .withEndMs(word.value("endMs").toDouble()));
    }
    const auto at = doc.clipIndex(id);
    if (!at) { return {}; }
    auto clip = doc.clipAt(*at);
    if (payload.contains(u"expectedClip") && clip.toJson() != payload.value(u"expectedClip").toObject()) {
        return {}; // json-boundary: compare the async request's observed clip.
    }
    nt::edit::setClipCaption(clip, schema::ClipCaption().withWords(std::move(words)));
    nt::edit::ClipChanges changes(doc);
    changes.set(*at, std::move(clip));
    return {changes.commit(), {}};
}

EditResult addBeat(const schema::Root& root, const QJsonObject& payload) {
    bool duplicate = false;
    auto doc = addBeatDoc(*root, payload, duplicate);
    if (duplicate) { return {}; }
    return guarded(root, reflow(doc, {}));
}

EditResult setBeatText(const schema::Root& root, const QJsonObject& payload) {
    if (!payload.value("text").isString()) { return {}; }
    const auto clipId = ResourceIds(*root).resolve(payload.value("clipId").toString());
    auto clips = root->clips;
    for (std::size_t i = 0; i < clips.size(); ++i) {
        auto clip = clips[i].get();
        if (clip.idOr() != clipId) { continue; }
        const auto text = payload.value("text").toString();
        clip.editCold([&](auto& cold) { cold.prompt = text; });
        schema::dropExtrasKey(clip.extras, QStringLiteral("prompt"));
        if (!clip.lastGeneratedHashOr().isEmpty() || !clip.currentAssetIdOr().isEmpty()) { clip = clip.withStatus(schema::TimelineClipStatus::Stale); }
        clips = clips.set(i, Box<TimelineClip>(std::move(clip)));
    }
    return guarded(root, root->withClips(std::move(clips)));
}

EditResult deleteBeat(const schema::Root& root, const QJsonObject& payload) {
    QSet<QString> selected;
    const ResourceIds resources(*root);
    for (const auto& value : payload.value("clipIds").toArray()) {
        const auto resolved = resources.resolve(value.toString());
        if (!resolved.isEmpty()) { selected.insert(resolved); }
    }
    double start = std::numeric_limits<double>::max(), end = -1;
    for (const auto& box : root->clips) {
        const auto& clip = box.get();
        if (!selected.contains(clip.idOr())) { continue; }
        start = std::min(start, clip.startMsOr());
        end = std::max(end, clip.startMsOr() + clip.durationMsOr());
    }
    if (end < 0) { return {}; }
    return guarded(root, deleteRange(*root, start, end));
}

EditResult reorderBeats(const schema::Root& root, const QJsonObject& payload) {
    Reflow options;
    const auto previous = payload.value("previousDurations").toObject();
    for (auto it = previous.begin(); it != previous.end(); ++it) { options.previousDurations.insert(it.key(), it.value().toDouble()); }
    if (payload.contains("orderedClipIds")) {
        QStringList ids;
        for (const auto& value : payload.value("orderedClipIds").toArray()) { ids.append(value.toString()); }
        options.orderedClipIds = ids;
    }
    return guarded(root, reflow(*root, options));
}

EditResult applyBeatTake(const schema::Root& root, const QJsonObject& payload) {
    const auto clipId = ResourceIds(*root).resolve(payload.value("clipId").toString());
    if (payload.value("assetId").toString().isEmpty() || payload.value("versionId").toString().isEmpty()) { return {}; }
    nt::edit::DocIndex doc(root);
    if (doc.lockedTargetIds().count(clipId)) { return {}; }
    for (std::size_t i = 0; i < root->clips.size(); ++i) {
        const auto& clip = root->clips[i].get();
        if (clip.idOr() != clipId || clip.bindingKindOr() != u"text-to-audio") { continue; }
        if (payload.contains("promptSnapshot") && promptValue(clip) != payload.value("promptSnapshot")) { return {}; }
        const double previous = clip.durationMsOr();
        TimelineClip next = clip;
        auto versions = clip.versions();
        const QString versionId = payload.value("versionId").toString();
        const bool exists = std::any_of(versions.begin(), versions.end(), [&](const auto& v) { return v.idOr() == versionId; });
        if (!exists) {
            schema::ClipVersion take;
            if (payload.value("createdAt").isString()) {
                take = take.withCreatedAt(payload.value("createdAt").toString()).withWorkflowUpdatedAt(payload.value("createdAt").toString());
            } else {
                take.setOmitted(schema::ClipVersion::Field::CreatedAt, true);
                take.setOmitted(schema::ClipVersion::Field::WorkflowUpdatedAt, true);
            }
            take = take.withId(versionId)
                       .withAssetId(payload.value("assetId").toString()).withJobId(QString()).withDependencyHash(QString())
                       .withParamOverridesSnapshot(QJsonObject{{"prompt", clip.promptOr().trimmed()}}).withStatus(schema::ClipVersionStatus::Success);
            versions = versions.push_back(std::move(take));
        }
        next = next.withVersions(std::move(versions)).withStatus(schema::TimelineClipStatus::Generated);
        next.editCold([&](auto& cold) {
            cold.activeTakeId = versionId;
            cold.currentAssetId = payload.value("assetId").toString();
        });
        schema::dropExtrasKey(next.extras, QStringLiteral("activeTakeId"));
        schema::dropExtrasKey(next.extras, QStringLiteral("currentAssetId"));
        const auto duration = payload.value("durationMs").toDouble();
        if (std::isfinite(duration) && duration > 0) { nt::edit::setClipDurationMs(next, duration); }
        schema::List<schema::CaptionWord> words;
        for (const auto& word : payload.value("words").toArray()) { words = words.push_back(schema::CaptionWord::fromJson(word.toObject())); }  // json-boundary: the payload words
        nt::edit::setClipCaption(next, schema::ClipCaption().withWords(std::move(words)));
        auto clips = root->clips.set(i, Box<TimelineClip>(std::move(next)));
        Reflow options;
        options.previousDurations.insert(clipId, previous);
        return finish(root, reflow(root->withClips(std::move(clips)), options));
    }
    return {};
}

}  // namespace nt::aiassist::typed
