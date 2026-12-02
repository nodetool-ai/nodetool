#include "transcript/TranscriptDocument.h"

#include "edit/TypedEdits.h"
#include "edit/clipboard/RawDocument.h"

#include <QHash>
#include <QSet>
#include <algorithm>
#include <cmath>
#include <functional>

namespace nt::transcript {
namespace {
constexpr double FRAME_SNAP_TOLERANCE = 1e-6;
constexpr double DEFAULT_ADDED_CUE_MS = 2000;

bool readableTiming(const QJsonObject& clip) {
    return clip.value("enabled").toBool(true) && !clip.value("reverse").toBool() && !clip.contains("timeRemap");
}
QJsonArray captionWords(const QJsonObject& clip) { return clip.value("caption").toObject().value("words").toArray(); }
// Audio tracks read first, each kind in track order.
QHash<QString, int> trackRanks(const QJsonObject& document) {
    struct Entry { QString id; bool audio; double index; };
    std::vector<Entry> entries;
    for (const auto& value : document.value("tracks").toArray()) {
        const auto track = value.toObject();
        entries.push_back({track.value("id").toString(), track.value("type").toString() == "audio", track.value("index").toDouble()});
    }
    std::stable_sort(entries.begin(), entries.end(), [](const Entry& a, const Entry& b) {
        return a.audio != b.audio ? a.audio : a.index < b.index;
    });
    QHash<QString, int> ranks;
    for (int i = 0; i < static_cast<int>(entries.size()); ++i) { ranks.insert(entries[static_cast<size_t>(i)].id, i); }
    return ranks;
}
QStringList tokens(const QString& text) { return text.simplified().split(' ', Qt::SkipEmptyParts); }
QString cueText(const QJsonArray& words, const std::vector<int>& cue) {
    QStringList parts;
    for (const int index : cue) {
        const auto text = words.at(index).toObject().value("word").toString().trimmed();
        if (!text.isEmpty()) { parts << text; }
    }
    return parts.join(' ');
}
QSet<QString> lockedClips(const QJsonObject& document) {
    const auto locked = nt::edit::lockedUserTargetIds(nt::edit::structure::editDocument(document));
    QSet<QString> ids;
    for (const auto& id : locked) { ids.insert(id); }
    return ids;
}
}  // namespace

QString normalizedWord(const QString& text) {
    const auto keep = [](QChar c) { return c.isLetterOrNumber() || c.isMark() || c.isSurrogate(); };
    qsizetype from = 0;
    qsizetype to = text.size();
    while (from < to && !keep(text.at(from))) { ++from; }
    while (to > from && !keep(text.at(to - 1))) { --to; }
    return text.sliced(from, to - from).toLower();
}

std::vector<Word> sequenceWords(const QJsonObject& document) {
    const auto ranks = trackRanks(document);
    struct Candidate { Word word; int rank; };
    std::vector<Candidate> candidates;
    for (const auto& value : document.value("clips").toArray()) {
        const auto clip = value.toObject();
        if (!clip.contains("caption") || !readableTiming(clip)) { continue; }
        const double start = clip.value("startMs").toDouble();
        const double end = start + clip.value("durationMs").toDouble();
        const auto id = clip.value("id").toString();
        const auto speaker = clip.value("speaker").toString();
        const auto paragraph = clip.value("paragraphId").toString(id);
        const int rank = ranks.value(clip.value("trackId").toString(), static_cast<int>(ranks.size()));
        const auto words = captionWords(clip);
        for (qsizetype i = 0; i < words.size(); ++i) {
            const auto word = words.at(i).toObject();
            const auto text = word.value("word").toString().trimmed();
            if (text.isEmpty() || word.value("kind").toString() == "pause") { continue; }
            const double a = start + word.value("startMs").toDouble();
            const double b = std::max(a, start + word.value("endMs").toDouble());
            const double middle = (a + b) / 2;
            if (middle < start || middle >= end) { continue; }
            candidates.push_back({{text, std::max(a, start), std::min(b, end), id, static_cast<int>(i), speaker, paragraph}, rank});
        }
    }
    std::stable_sort(candidates.begin(), candidates.end(), [](const Candidate& a, const Candidate& b) {
        return a.word.startMs != b.word.startMs ? a.word.startMs < b.word.startMs : a.rank < b.rank;
    });
    // Kept words overlapping the next candidate are few, so this stays linear on real documents.
    std::vector<Word> kept;
    std::vector<QString> normalized;
    size_t window = 0;
    for (auto& candidate : candidates) {
        while (window < kept.size() && kept[window].endMs < candidate.word.startMs) { ++window; }
        const auto text = normalizedWord(candidate.word.text);
        const double middle = (candidate.word.startMs + candidate.word.endMs) / 2;
        bool repeated = false;
        for (size_t i = window; i < kept.size() && !repeated; ++i) {
            repeated = kept[i].clipId != candidate.word.clipId && normalized[i] == text && middle >= kept[i].startMs && middle <= kept[i].endMs;
        }
        if (!repeated) {
            kept.push_back(std::move(candidate.word));
            normalized.push_back(text);
        }
    }
    return kept;
}

int hiddenWordCount(const QJsonObject& document) {
    int count = 0;
    for (const auto& value : document.value("clips").toArray()) {
        const auto clip = value.toObject();
        if (!readableTiming(clip)) { count += static_cast<int>(captionWords(clip).size()); }
    }
    return count;
}

std::vector<Paragraph> paragraphs(const std::vector<Word>& words, double gapMs, int softWords, int hardWords) {
    std::vector<Paragraph> out;
    int first = 0;
    const int total = static_cast<int>(words.size());
    for (int i = 1; i <= total; ++i) {
        bool end = i == total;
        if (!end) {
            const auto& previous = words[static_cast<size_t>(i - 1)];
            const auto& word = words[static_cast<size_t>(i)];
            const int count = i - first;
            const auto last = previous.text.back();
            end = word.speaker != previous.speaker || word.paragraphKey != previous.paragraphKey
                  || word.startMs - previous.endMs >= gapMs || count >= hardWords
                  || (count >= softWords && (last == u'.' || last == u'!' || last == u'?'));
        }
        if (end) {
            const auto& head = words[static_cast<size_t>(first)];
            out.push_back({first, i - first, head.speaker, head.startMs});
            first = i;
        }
    }
    return out;
}

int paragraphOfWord(const std::vector<Paragraph>& list, int word) {
    const auto it = std::partition_point(list.begin(), list.end(), [word](const Paragraph& p) { return p.first + p.count <= word; });
    return it != list.end() && word >= it->first ? static_cast<int>(it - list.begin()) : -1;
}

int wordAt(const std::vector<Word>& words, double timeMs) {
    const auto it = std::partition_point(words.begin(), words.end(), [timeMs](const Word& w) { return w.startMs <= timeMs; });
    if (it == words.begin()) { return -1; }
    const auto at = it - 1;
    return timeMs < at->endMs ? static_cast<int>(at - words.begin()) : -1;
}

std::vector<WordRange> search(const std::vector<Word>& words, const QString& query) {
    QStringList wanted;
    for (const auto& part : tokens(query)) {
        const auto normal = normalizedWord(part);
        if (!normal.isEmpty()) { wanted << normal; }
    }
    if (wanted.isEmpty()) { return {}; }
    std::vector<QString> normal;
    normal.reserve(words.size());
    for (const auto& word : words) { normal.push_back(normalizedWord(word.text)); }
    std::vector<WordRange> out;
    const auto size = static_cast<qsizetype>(wanted.size());
    for (qsizetype i = 0; i + size <= static_cast<qsizetype>(normal.size()); ++i) {
        bool match = true;
        for (qsizetype k = 0; k < size && match; ++k) {
            const auto& have = normal[static_cast<size_t>(i + k)];
            match = k + 1 == size ? have.startsWith(wanted.at(k)) : have == wanted.at(k);
        }
        if (match) { out.push_back({static_cast<int>(i), static_cast<int>(size)}); }
    }
    return out;
}

std::optional<TimeSpan> wordSpan(const std::vector<Word>& words, int first, int last, double fps) {
    const int low = std::min(first, last);
    const int high = std::max(first, last);
    if (low < 0 || high >= static_cast<int>(words.size())) { return std::nullopt; }
    const double start = words[static_cast<size_t>(low)].startMs;
    const double end = words[static_cast<size_t>(high)].endMs;
    if (fps <= 0) { return TimeSpan{start, std::max(end, start)}; }
    const double from = std::floor(start * fps / 1000 + FRAME_SNAP_TOLERANCE);
    const double to = std::max(from + 1, std::ceil(end * fps / 1000 - FRAME_SNAP_TOLERANCE));
    return TimeSpan{from * 1000 / fps, to * 1000 / fps};
}

std::vector<Cue> sequenceCues(const QJsonObject& document) {
    const auto locked = lockedClips(document);
    std::vector<QJsonObject> clips;
    for (const auto& value : document.value("clips").toArray()) {
        const auto clip = value.toObject();
        if (!captionWords(clip).isEmpty()) { clips.push_back(clip); }
    }
    std::stable_sort(clips.begin(), clips.end(), [](const QJsonObject& a, const QJsonObject& b) {
        const double x = a.value("startMs").toDouble();
        const double y = b.value("startMs").toDouble();
        return x != y ? x < y : a.value("id").toString() < b.value("id").toString();
    });
    std::vector<Cue> out;
    for (const auto& clip : clips) {
        const auto id = clip.value("id").toString();
        const double start = clip.value("startMs").toDouble();
        const double duration = clip.value("durationMs").toDouble();
        const auto words = captionWords(clip);
        const auto groups = captionCues(words, duration);
        for (size_t row = 0; row < groups.size(); ++row) {
            const auto& group = groups[row];
            const double from = words.at(group.front()).toObject().value("startMs").toDouble();
            const double to = words.at(group.back()).toObject().value("endMs").toDouble();
            out.push_back({id, group.front(), static_cast<int>(group.size()), cueText(words, group),
                           start + std::max(0.0, from), start + std::min(duration, to), group.size() > 1, row + 1 < groups.size(), locked.contains(id)});
        }
    }
    return out;
}

// ── The typed caption edits ──
//
// The edits work on `schema::ClipCaption` words. A
// cue is a run of words. An edit rewrites the words of one clip and returns a
// root that shares every other clip with the old root.
namespace {
using schema::CaptionWord;
using Words = std::vector<CaptionWord>;

// readableTiming on a typed clip. The disabled and reverse flags are not schema fields.
bool readableTimingTyped(const schema::TimelineClip& clip) {
    return clip.extras.value(u"enabled").toBool(true) && !clip.extras.value(u"reverse").toBool()
           && !clip.timeRemap().has_value() && !clip.extras.contains(u"timeRemap");
}

Words wordsOf(const schema::TimelineClip& clip) {
    if (!clip.caption()) { return {}; }
    const auto& list = clip.caption()->get().words;
    return Words(list.begin(), list.end());
}

// captionCues (CaptionCues.cpp) on typed words: the raw index of each word of each cue.
std::vector<std::vector<int>> cueGroups(const Words& words, double durationMs) {
    std::vector<std::vector<int>> cues;
    std::vector<int> current;
    double previousEnd = 0;
    for (std::size_t i = 0; i < words.size(); ++i) {
        const double start = words[i].startMsOr();
        const double end = words[i].endMsOr();
        if (end <= 0 || start >= durationMs) { continue; }
        if (!current.empty()) {
            const auto mark = words[i].cueOr();
            const bool natural = static_cast<int>(current.size()) >= CUE_MAX_WORDS || start - previousEnd >= CUE_GAP_MS;
            if (mark == u"start" || (mark != u"continue" && natural)) {
                cues.push_back(std::move(current));
                current.clear();
            }
        }
        current.push_back(static_cast<int>(i));
        previousEnd = end;
    }
    if (!current.empty()) { cues.push_back(std::move(current)); }
    return cues;
}

// A new word with the three keys and nothing else.
CaptionWord newWord(const QString& text, double startMs, double endMs) {
    CaptionWord word;
    word.word = text;
    word.startMs = startMs;
    word.endMs = endMs;
    return word;
}

Words timedWordsTyped(const QStringList& parts, double startMs, double endMs) {
    double total = 0;
    for (const auto& part : parts) { total += part.size() + 1; }
    Words words;
    double used = 0;
    for (qsizetype i = 0; i < parts.size(); ++i) {
        const double from = startMs + (endMs - startMs) * used / total;
        used += parts.at(i).size() + 1;
        const double to = i + 1 == parts.size() ? endMs : startMs + (endMs - startMs) * used / total;
        words.push_back(newWord(parts.at(i), from, to));
    }
    return words;
}

// One clip's words as the typed caption edits see them (the typed twin of ClipCaption above).
struct CueEdit {
    std::size_t clipAt = 0;
    double duration = 0;
    double clipStart = 0;
    Words before;
    std::vector<Words> cues;
    std::vector<int> firstRaw;
    Words after;

    static CueEdit of(const schema::TimelineClip& clip, std::size_t at) {
        CueEdit result;
        result.clipAt = at;
        result.duration = clip.durationMsOr();
        result.clipStart = clip.startMsOr();
        const Words words = wordsOf(clip);
        const auto groups = cueGroups(words, result.duration);
        std::vector<bool> shown(words.size());
        for (const auto& group : groups) {
            Words cue;
            for (const int index : group) {
                cue.push_back(words[static_cast<std::size_t>(index)]);
                shown[static_cast<std::size_t>(index)] = true;
            }
            result.cues.push_back(std::move(cue));
            result.firstRaw.push_back(group.front());
        }
        const int first = groups.empty() ? static_cast<int>(words.size()) : groups.front().front();
        for (std::size_t i = 0; i < words.size(); ++i) {
            if (!shown[i]) { (static_cast<int>(i) < first ? result.before : result.after).push_back(words[i]); }
        }
        return result;
    }
    int rowOf(int firstWord, int wordCount) const {
        for (int row = 0; row < static_cast<int>(cues.size()); ++row) {
            if (firstRaw[static_cast<std::size_t>(row)] == firstWord
                && static_cast<int>(cues[static_cast<std::size_t>(row)].size()) == wordCount) { return row; }
        }
        return -1;
    }
    void writeMarks() {
        bool started = false;
        std::size_t previousSize = 0;
        double previousEnd = 0;
        for (auto& cue : cues) {
            for (std::size_t i = 0; i < cue.size(); ++i) {
                auto& word = cue[i];
                const double gap = word.startMsOr() - previousEnd;
                word.cue.reset();
                schema::dropExtrasKey(word.extras, QStringLiteral("cue"));
                if (started) {
                    const bool natural = static_cast<int>(i == 0 ? previousSize : i) >= CUE_MAX_WORDS || gap >= CUE_GAP_MS;
                    if (i == 0 && !natural) { word.cue = schema::CaptionWordCue::Start; }
                    if (i > 0 && natural) { word.cue = schema::CaptionWordCue::Continue; }
                }
                started = true;
                previousEnd = word.endMsOr();
            }
            previousSize = cue.size();
        }
    }
    // The root with the clip's words written back, or a null root when they did not change.
    app::EditResult commit(const edit::DocIndex& index) {
        writeMarks();
        Words words = before;
        for (const auto& cue : cues) { words.insert(words.end(), cue.begin(), cue.end()); }
        words.insert(words.end(), after.begin(), after.end());
        const auto& clip = index.clipAt(clipAt);
        schema::ClipCaption caption = clip.caption() ? clip.caption()->get() : schema::ClipCaption{};
        if (clip.caption() && Words(caption.words.begin(), caption.words.end()) == words) { return {}; }
        caption = caption.withWords(schema::List<CaptionWord>(words.begin(), words.end()));
        edit::ClipChanges changes(index);
        auto next = clip;
        edit::setClipCaption(next, std::move(caption));
        changes.set(clipAt, std::move(next));
        return {changes.commit(), {}};
    }
};

// Runs an edit on the cue a payload names, or returns no change when the cue is gone or locked.
app::EditResult editCueTyped(const schema::Root& root, const QJsonObject& payload,
                             const std::function<bool(CueEdit&, int)>& edit) {
    const edit::DocIndex index(root);
    const auto id = payload.value("clipId").toString();
    const auto at = index.clipIndex(id);
    if (!at) { return {}; }
    if (!index.editable(id, true, true)) { return {}; }
    auto caption = CueEdit::of(index.clipAt(*at), *at);
    const int row = caption.rowOf(payload.value("firstWord").toInt(-1), payload.value("wordCount").toInt(-1));
    if (row < 0 || !edit(caption, row)) { return {}; }
    return caption.commit(index);
}
}  // namespace

app::EditResult setCueText(const schema::Root& root, const QJsonObject& payload) {
    const auto parts = tokens(payload.value("text").toString());
    if (parts.isEmpty()) { return {}; }
    return editCueTyped(root, payload, [&parts](CueEdit& caption, int row) {
        auto& cue = caption.cues[static_cast<std::size_t>(row)];
        // A correction keeps every word's timing. Only a change in the word count retimes.
        if (cue.size() == static_cast<std::size_t>(parts.size())) {
            for (std::size_t i = 0; i < cue.size(); ++i) { cue[i] = cue[i].withWord(parts.at(static_cast<qsizetype>(i))); }
            return true;
        }
        cue = timedWordsTyped(parts, cue.front().startMsOr(), cue.back().endMsOr());
        return true;
    });
}

app::EditResult setCueTimes(const schema::Root& root, const QJsonObject& payload) {
    const double fps = root ? root->fpsOr(30) : 30;
    const double frameMs = fps > 0 ? 1000 / fps : 1000.0 / 30;
    return editCueTyped(root, payload, [&payload, frameMs](CueEdit& caption, int row) {
        const double clipStart = caption.clipStart;
        const auto index = static_cast<std::size_t>(row);
        const double lower = row > 0 ? caption.cues[index - 1].back().endMsOr() : 0.0;
        const double upper = index + 1 < caption.cues.size() ? caption.cues[index + 1].front().startMsOr() : caption.duration;
        const double wantedStart = payload.value("startMs").toDouble() - clipStart;
        const double wantedEnd = payload.value("endMs").toDouble() - clipStart;
        if (!std::isfinite(wantedStart) || !std::isfinite(wantedEnd) || wantedEnd <= wantedStart) { return false; }
        const double start = std::max(lower, wantedStart);
        const double end = std::min(upper, wantedEnd);
        if (end - start < frameMs) { return false; }
        auto& cue = caption.cues[index];
        const double oldStart = cue.front().startMsOr();
        const double oldEnd = cue.back().endMsOr();
        const double scale = oldEnd > oldStart ? (end - start) / (oldEnd - oldStart) : 0.0;
        for (std::size_t i = 0; i < cue.size(); ++i) {
            const double wordStart = cue[i].startMsOr();
            const double wordEnd = cue[i].endMsOr();
            cue[i] = cue[i].withStartMs(start + (wordStart - oldStart) * scale)
                         .withEndMs(i + 1 == cue.size() ? end : start + (wordEnd - oldStart) * scale);
        }
        return true;
    });
}

app::EditResult splitCue(const schema::Root& root, const QJsonObject& payload) {
    const int atWord = payload.value("atWord").toInt(-1);
    return editCueTyped(root, payload, [atWord](CueEdit& caption, int row) {
        const auto index = static_cast<std::size_t>(row);
        const int offset = atWord - caption.firstRaw[index];
        const auto cue = caption.cues[index];
        if (offset <= 0 || offset >= static_cast<int>(cue.size())) { return false; }
        caption.cues[index] = Words(cue.begin(), cue.begin() + offset);
        caption.cues.insert(caption.cues.begin() + row + 1, Words(cue.begin() + offset, cue.end()));
        return true;
    });
}

app::EditResult mergeCue(const schema::Root& root, const QJsonObject& payload) {
    return editCueTyped(root, payload, [](CueEdit& caption, int row) {
        const auto index = static_cast<std::size_t>(row);
        if (index + 1 >= caption.cues.size()) { return false; }
        auto& head = caption.cues[index];
        head.insert(head.end(), caption.cues[index + 1].begin(), caption.cues[index + 1].end());
        caption.cues.erase(caption.cues.begin() + row + 1);
        return true;
    });
}

app::EditResult deleteCue(const schema::Root& root, const QJsonObject& payload) {
    return editCueTyped(root, payload, [](CueEdit& caption, int row) {
        caption.cues.erase(caption.cues.begin() + row);
        return true;
    });
}

app::EditResult addCue(const schema::Root& root, const QJsonObject& payload) {
    const auto parts = tokens(payload.value("text").toString());
    const double atMs = payload.value("atMs").toDouble(-1);
    if (parts.isEmpty() || !std::isfinite(atMs) || atMs < 0) { return {}; }
    const edit::DocIndex index(root);
    // Audio tracks read first, each kind in track order (like trackRanks).
    struct Entry { QString id; bool audio; double order; };
    std::vector<Entry> entries;
    for (const auto& track : root->tracks) {
        entries.push_back({track->idOr(), track->typeOr() == u"audio", static_cast<double>(track->indexOr())});
    }
    std::stable_sort(entries.begin(), entries.end(), [](const Entry& a, const Entry& b) {
        return a.audio != b.audio ? a.audio : a.order < b.order;
    });
    QHash<QString, int> ranks;
    for (int i = 0; i < static_cast<int>(entries.size()); ++i) { ranks.insert(entries[static_cast<std::size_t>(i)].id, i); }
    // A clip with a caption first, then the first track in reading order.
    std::optional<std::size_t> target;
    std::pair<bool, int> best{true, 0};
    for (std::size_t at = 0; at < index.clipCount(); ++at) {
        const auto& clip = index.clipAt(at);
        const auto type = clip.mediaTypeOr();
        const double start = clip.startMsOr();
        if ((type != u"audio" && type != u"video") || atMs < start || atMs >= start + clip.durationMsOr()
            || !readableTimingTyped(clip) || !index.editable(clip.id, true, true)) { continue; }
        const std::pair<bool, int> key{!clip.caption().has_value(), ranks.value(clip.trackIdOr(), static_cast<int>(ranks.size()))};
        if (!target || key < best) {
            target = at;
            best = key;
        }
    }
    if (!target) { return {}; }
    const auto& clip = index.clipAt(*target);
    auto caption = CueEdit::of(clip, *target);
    const double local = atMs - clip.startMsOr();
    double limit = caption.duration;
    int row = 0;
    std::optional<std::pair<int, std::size_t>> partAt;
    for (int c = 0; c < static_cast<int>(caption.cues.size()); ++c) {
        const auto& cue = caption.cues[static_cast<std::size_t>(c)];
        for (std::size_t i = 0; i < cue.size(); ++i) {
            const double start = cue[i].startMsOr();
            const double end = cue[i].endMsOr();
            if (local >= start && local < end) { return {}; }
            if (end <= local) {
                row = c + 1;
                if (i + 1 < cue.size()) { partAt = {c, i + 1}; } else { partAt.reset(); }
            } else if (start >= local) {
                limit = std::min(limit, start);
            }
        }
    }
    const double end = std::min(limit, local + payload.value("durationMs").toDouble(DEFAULT_ADDED_CUE_MS));
    const double fps = root->fpsOr(30);
    if (end - local < (fps > 0 ? 1000 / fps : 1000.0 / 30)) { return {}; }
    if (partAt) {
        const auto [cueRow, offset] = *partAt;
        const auto cue = caption.cues[static_cast<std::size_t>(cueRow)];
        caption.cues[static_cast<std::size_t>(cueRow)] = Words(cue.begin(), cue.begin() + static_cast<std::ptrdiff_t>(offset));
        caption.cues.insert(caption.cues.begin() + cueRow + 1, Words(cue.begin() + static_cast<std::ptrdiff_t>(offset), cue.end()));
        row = cueRow + 1;
    }
    caption.cues.insert(caption.cues.begin() + row, timedWordsTyped(parts, local, end));
    return caption.commit(index);
}

}  // namespace nt::transcript
