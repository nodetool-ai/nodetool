#include "model/DocumentDiff.h"
#include "model/TimelineJson.h"
#include "measure/StressDocument.h"

#include <QElapsedTimer>
#include <QTest>

#include <atomic>
#include <cstdlib>
#include <new>
#include <vector>

#ifdef __APPLE__
#include <malloc/malloc.h>
#endif

// Counting global operator new/delete for D7 allocation measurements.
// immer::cpp_heap routes every node allocation through ::operator new / ::operator delete.
namespace {

struct AllocTracker {
    std::atomic<std::int64_t> liveBytes{0};
    std::atomic<std::int64_t> allocCount{0};
    std::atomic<std::int64_t> totalAllocatedBytes{0};
    std::atomic<std::int64_t> peakLiveBytes{0};
};

AllocTracker& tracker() {
    static AllocTracker t;
    return t;
}

// Header storing the exact requested allocation size so unsized delete decrements accurately.
struct alignas(std::max_align_t) AllocHeader {
    std::size_t size;
};

void* trackedAlloc(std::size_t size) {
    const std::size_t total = sizeof(AllocHeader) + size;
    void* raw = std::malloc(total);
    if (!raw) { throw std::bad_alloc(); }
    auto* hdr = static_cast<AllocHeader*>(raw);
    hdr->size = size;
    auto& tr = tracker();
    const std::int64_t live = tr.liveBytes.fetch_add(static_cast<std::int64_t>(size), std::memory_order_relaxed) +
                              static_cast<std::int64_t>(size);
    std::int64_t peak = tr.peakLiveBytes.load(std::memory_order_relaxed);
    while (live > peak && !tr.peakLiveBytes.compare_exchange_weak(peak, live, std::memory_order_relaxed)) {}
    tr.allocCount.fetch_add(1, std::memory_order_relaxed);
    tr.totalAllocatedBytes.fetch_add(static_cast<std::int64_t>(size), std::memory_order_relaxed);
    return hdr + 1;
}

void trackedFree(void* ptr) noexcept {
    if (!ptr) { return; }
    auto* hdr = static_cast<AllocHeader*>(ptr) - 1;
    const std::size_t size = hdr->size;
    tracker().liveBytes.fetch_sub(static_cast<std::int64_t>(size), std::memory_order_relaxed);
    std::free(hdr);
}

std::size_t platformHeapBytes() {
#ifdef __APPLE__
    malloc_statistics_t stats{};
    malloc_zone_statistics(nullptr, &stats);
    return stats.size_in_use;
#else
    return static_cast<std::size_t>(std::max<std::int64_t>(0, tracker().liveBytes.load(std::memory_order_relaxed)));
#endif
}

}  // namespace

void* operator new(std::size_t size) { return trackedAlloc(size); }
void* operator new[](std::size_t size) { return trackedAlloc(size); }
void operator delete(void* ptr) noexcept { trackedFree(ptr); }
void operator delete[](void* ptr) noexcept { trackedFree(ptr); }
void operator delete(void* ptr, std::size_t) noexcept { trackedFree(ptr); }
void operator delete[](void* ptr, std::size_t) noexcept { trackedFree(ptr); }

namespace {

using namespace nt::schema;

MidiNote makeNote(int index, int pitch = 60) {
    MidiNote n;
    n = n.withId(QStringLiteral("n-%1").arg(index))
         .withPitch(pitch)
         .withVelocity(100)
         .withStartTick(static_cast<int64_t>(index) * 240)
         .withDurationTick(240);
    return n;
}

Root makeLargeRoot(int clipCount, int heroClipIndex, int noteCount) {
    Document doc;
    doc = doc.withId(QStringLiteral("doc-1"))
             .withProjectId(QStringLiteral("proj-1"))
             .withName(QStringLiteral("Prototype"))
             .withFps(30.0)
             .withWidth(1920.0)
             .withHeight(1080.0)
             .withDurationMs(180000.0)
             .withCreatedAt(QStringLiteral("2026-01-01T00:00:00Z"))
             .withUpdatedAt(QStringLiteral("2026-01-01T00:00:00Z"));

    std::vector<Box<TimelineTrack>> tracks;
    tracks.reserve(64);
    for (int t = 0; t < 64; ++t) {
        TimelineTrack tr;
        tr = tr.withId(QStringLiteral("t-%1").arg(t))
               .withName(QStringLiteral("Track %1").arg(t))
               .withType(t == 0 ? TimelineTrackType::Midi : TimelineTrackType::Video)
               .withIndex(t)
               .withVisible(true)
               .withLocked(false);
        tracks.emplace_back(std::move(tr));
    }
    doc = doc.withTracks(Rows<TimelineTrack>(tracks.begin(), tracks.end()));

    std::vector<Box<TimelineClip>> clips;
    clips.reserve(static_cast<std::size_t>(clipCount));
    for (int c = 0; c < clipCount; ++c) {
        TimelineClip cl;
        cl = cl.withId(QStringLiteral("c-%1").arg(c))
               .withTrackId(QStringLiteral("t-%1").arg(c == heroClipIndex ? 0 : (1 + (c % 63))))
               .withName(QStringLiteral("Clip %1").arg(c))
               .withStartMs(static_cast<double>(c) * 100.0)
               .withDurationMs(90.0)
               .withMediaType(c == heroClipIndex ? TimelineClipMediaType::Midi : TimelineClipMediaType::Video)
               .withSourceType(TimelineClipSourceType::Generated)
               .withStatus(TimelineClipStatus::Generated)
               .withLocked(false);
        if (c == heroClipIndex) {
            std::vector<MidiNote> notes;
            notes.reserve(static_cast<std::size_t>(noteCount));
            for (int n = 0; n < noteCount; ++n) {
                notes.push_back(makeNote(n, 48 + (n % 36)));
            }
            cl.notes = List<MidiNote>(notes.begin(), notes.end());
        }
        clips.emplace_back(std::move(cl));
    }
    doc = doc.withClips(Rows<TimelineClip>(clips.begin(), clips.end()));

    std::vector<TimelineMarker> markers;
    markers.reserve(500);
    for (int m = 0; m < 500; ++m) {
        TimelineMarker mk;
        mk = mk.withId(QStringLiteral("m-%1").arg(m))
               .withTimeMs(static_cast<double>(m) * 300.0)
               .withLabel(QStringLiteral("M%1").arg(m));
        markers.push_back(std::move(mk));
    }
    doc = doc.withMarkers(List<TimelineMarker>(markers.begin(), markers.end()));
    return std::make_shared<const Document>(std::move(doc));
}

Root editOneNote(const Root& root, std::size_t clipIdx, std::size_t noteIdx, int64_t newPitch) {
    Document next = *root;
    next.clips = next.clips.update(clipIdx, [&](const Box<TimelineClip>& box) {
        TimelineClip clip = box.get();
        clip.notes = clip.notes->update(noteIdx, [&](MidiNote note) {
            return note.withPitch(newPitch);
        });
        return Box<TimelineClip>(std::move(clip));
    });
    return std::make_shared<const Document>(std::move(next));
}

Root moveOneClip(const Root& root, std::size_t clipIdx, double newStartMs) {
    Document next = *root;
    next.clips = next.clips.update(clipIdx, [&](const Box<TimelineClip>& box) {
        return Box<TimelineClip>(box.get().withStartMs(newStartMs));
    });
    return std::make_shared<const Document>(std::move(next));
}

Root renameOneTrack(const Root& root, std::size_t trackIdx, const QString& newName) {
    Document next = *root;
    next.tracks = next.tracks.update(trackIdx, [&](const Box<TimelineTrack>& box) {
        return Box<TimelineTrack>(box.get().withName(newName));
    });
    return std::make_shared<const Document>(std::move(next));
}

QList<QPair<qsizetype, qsizetype>> referenceNoteRanges(const List<MidiNote>& a, const List<MidiNote>& b) {
    QList<QPair<qsizetype, qsizetype>> ranges;
    const std::size_t maxSize = std::max(a.size(), b.size());
    qsizetype first = -1;
    for (std::size_t i = 0; i < maxSize; ++i) {
        const bool different = i >= a.size() || i >= b.size() || a[i] != b[i];
        if (different && first < 0) { first = static_cast<qsizetype>(i); }
        else if (!different && first >= 0) {
            ranges.append({first, static_cast<qsizetype>(i - 1)});
            first = -1;
        }
    }
    if (first >= 0) { ranges.append({first, static_cast<qsizetype>(maxSize - 1)}); }
    return ranges;
}

template <immer::detail::rbts::bits_t BL, immer::detail::rbts::bits_t B = immer::default_bits>
void measureLeafSize(const char* label) {
    using NoteList = immer::flex_vector<MidiNote, Memory, B, BL>;
    std::vector<MidiNote> seed;
    seed.reserve(4096);
    for (int i = 0; i < 4096; ++i) { seed.push_back(makeNote(i, 48 + (i % 36))); }

    const auto baseLive = tracker().liveBytes.load(std::memory_order_relaxed);
    const auto baseAllocs = tracker().allocCount.load(std::memory_order_relaxed);
    NoteList list(seed.begin(), seed.end());
    const auto buildBytes = tracker().liveBytes.load(std::memory_order_relaxed) - baseLive;
    const auto buildAllocs = tracker().allocCount.load(std::memory_order_relaxed) - baseAllocs;

    const auto editStartLive = tracker().liveBytes.load(std::memory_order_relaxed);
    const auto editStartAllocs = tracker().allocCount.load(std::memory_order_relaxed);
    NoteList edited = list.update(2048, [](MidiNote n) { return n.withPitch(99); });
    const auto singleEditBytes = tracker().liveBytes.load(std::memory_order_relaxed) - editStartLive;
    const auto singleEditAllocs = tracker().allocCount.load(std::memory_order_relaxed) - editStartAllocs;

    std::vector<NoteList> history;
    history.reserve(100);
    const auto histStartLive = tracker().liveBytes.load(std::memory_order_relaxed);
    NoteList cur = edited;
    for (int i = 0; i < 100; ++i) {
        cur = cur.update(static_cast<std::size_t>((i * 37) % 4096), [i](MidiNote n) {
            return n.withPitch(40 + (i % 48));
        });
        history.push_back(cur);
    }
    const auto hist100Bytes = tracker().liveBytes.load(std::memory_order_relaxed) - histStartLive;

    qInfo("LEAF_BENCH %s (leaf=%zu): build=%lld B (%lld allocs), 1-edit=%lld B (%lld allocs), 100-edits=%lld B (avg %lld B/edit)",
          label, std::size_t{1} << BL,
          static_cast<long long>(buildBytes), static_cast<long long>(buildAllocs),
          static_cast<long long>(singleEditBytes), static_cast<long long>(singleEditAllocs),
          static_cast<long long>(hist100Bytes), static_cast<long long>(hist100Bytes / 100));
}

}  // namespace

class TestDocumentDiff : public QObject {
    Q_OBJECT

private slots:
    void pinnedImmerFlexVectorImplContract() {
        // Decision D24: pin immer v0.9.1 flex_vector::impl() API and rrbtree layout.
        // Any change to rrbtree fields, node accessors, or relaxed_t layout fails this test.
        using Vec = List<MidiNote>;
        using Impl = std::decay_t<decltype(std::declval<const Vec&>().impl())>;
        using Node = std::remove_pointer_t<decltype(std::declval<const Impl&>().root)>;
        using Relaxed = std::remove_pointer_t<decltype(std::declval<const Node*>()->relaxed())>;

        static_assert(std::is_same_v<decltype(std::declval<const Impl&>().size), immer::detail::rbts::size_t>);
        static_assert(std::is_same_v<decltype(std::declval<const Impl&>().shift), immer::detail::rbts::shift_t>);
        static_assert(std::is_same_v<decltype(std::declval<const Impl&>().root), Node*>);
        static_assert(std::is_same_v<decltype(std::declval<const Impl&>().tail), Node*>);
        static_assert(std::is_same_v<decltype(std::declval<const Impl&>().tail_offset()), immer::detail::rbts::size_t>);
        static_assert(std::is_same_v<decltype(std::declval<Node*>()->inner()), Node* const*> ||
                      std::is_same_v<decltype(std::declval<Node*>()->inner()), Node**>);
        static_assert(std::is_same_v<decltype(std::declval<Node*>()->leaf()), MidiNote*> ||
                      std::is_same_v<decltype(std::declval<Node*>()->leaf()), const MidiNote*>);
        static_assert(std::is_same_v<decltype(std::declval<const Relaxed*>()->d.count), immer::detail::rbts::count_t>);
        static_assert(sizeof(Impl) == 4 * sizeof(void*), "immer v0.9.1 rrbtree layout changed");

        // Regular (non-relaxed) tree contract
        std::vector<MidiNote> seed;
        seed.reserve(256);
        for (int i = 0; i < 256; ++i) { seed.push_back(makeNote(i, 60)); }
        const Vec regA(seed.begin(), seed.end());
        const Vec regB = regA.update(123, [](MidiNote n) { return n.withPitch(72); });
        QCOMPARE(regA.impl().size, std::size_t{256});
        QVERIFY(regA.impl().tail_offset() <= regA.impl().size);
        QVERIFY(regA.impl().root != nullptr);
        QVERIFY(regA.impl().tail != nullptr);
        QVERIFY(regA.impl().root->relaxed() == nullptr);

        // Relaxed tree (same shape) contract: insert creates relaxed root, update preserves shape.
        const Vec relBase = regA.insert(50, makeNote(999, 64));
        const Vec relEdited = relBase.update(200, [](MidiNote n) { return n.withPitch(80); });
        QVERIFY(relBase.impl().root->relaxed() != nullptr);
        const auto* rel = relBase.impl().root->relaxed();
        QVERIFY(rel->d.count > 0);
        QCOMPARE(rel->d.sizes[rel->d.count - 1], relBase.impl().tail_offset());
        nt::app::DiffStats relStats{};
        std::vector<std::size_t> changedOffsets;
        nt::app::detail::walkEqualSizeFlexVectorDiff(
            relBase, relEdited,
            [&](std::size_t off, const MidiNote* a, const MidiNote* b, std::size_t cnt) {
                for (std::size_t i = 0; i < cnt; ++i) {
                    if (a[i] != b[i]) { changedOffsets.push_back(off + i); }
                }
            },
            &relStats);
        QCOMPARE(changedOffsets, std::vector<std::size_t>{200});
        QCOMPARE(relStats.chunksVisited, std::size_t{1});

        // Mismatched relaxed shapes (same size, different insert offsets): chunk fallback matches reference.
        const Vec relOther = regA.insert(180, makeNote(998, 65));
        QCOMPARE(relBase.size(), relOther.size());
        const auto mismatchRanges = nt::app::diffNoteRanges(relBase, relOther);
        QCOMPARE(mismatchRanges, referenceNoteRanges(relBase, relOther));
    }

    void rowSharingAndDiffOn2000ClipsAnd4096Notes() {
        const std::size_t heroIdx = 500;
        const Root before = makeLargeRoot(2000, static_cast<int>(heroIdx), 4096);
        const auto allocBefore = tracker().allocCount.load(std::memory_order_relaxed);
        const auto liveBefore = tracker().liveBytes.load(std::memory_order_relaxed);
        const Root after = editOneNote(before, heroIdx, 2048, 88);
        const auto allocDelta = tracker().allocCount.load(std::memory_order_relaxed) - allocBefore;
        const auto liveDelta = tracker().liveBytes.load(std::memory_order_relaxed) - liveBefore;

        // Every other clip box and every track box keeps the exact same address.
        QCOMPARE(before->tracks.identity(), after->tracks.identity());
        QCOMPARE(before->markers.identity(), after->markers.identity());
        for (std::size_t i = 0; i < before->tracks.size(); ++i) {
            QCOMPARE(&before->tracks[i].get(), &after->tracks[i].get());
        }
        for (std::size_t i = 0; i < before->clips.size(); ++i) {
            if (i == heroIdx) {
                QVERIFY(&before->clips[i].get() != &after->clips[i].get());
            } else {
                QCOMPARE(&before->clips[i].get(), &after->clips[i].get());
            }
        }

        // Diff walk reports only the changed clip and exact note range [2048, 2048].
        nt::app::DiffStats stats{};
        const ChangeSet changes = nt::app::diff(before, after, &stats);
        QVERIFY(!changes.fullReplacement);
        QVERIFY(!changes.clipsStructural);
        QVERIFY(!changes.tracksStructural);
        QCOMPARE(changes.documentFields, QSet<QString>{QStringLiteral("clips")});
        QCOMPARE(changes.clips.size(), 1);
        QCOMPARE(changes.clips.value(QStringLiteral("c-500")), QSet<QString>{QStringLiteral("notes")});
        QCOMPARE(changes.noteClipIds, QSet<QString>{QStringLiteral("c-500")});
        const QList<QPair<qsizetype, qsizetype>> expectedRanges{{2048, 2048}};
        QCOMPARE(changes.noteRanges.value(QStringLiteral("c-500")), expectedRanges);

        // Chunks visited: 1 clip leaf + 1 note leaf = 2; rows compared = 1.
        QCOMPARE(stats.chunksVisited, std::size_t{2});
        QCOMPARE(stats.rowsCompared, std::size_t{1});
        QVERIFY2(stats.innerNodesVisited <= 6, qPrintable(QStringLiteral("innerNodesVisited=%1").arg(stats.innerNodesVisited)));
        // Allocation bound for one note edit (root + clip box + RRB path + 1 note leaf).
        QVERIFY2(allocDelta <= 16, qPrintable(QStringLiteral("allocDelta=%1").arg(allocDelta)));
        qInfo("SINGLE_NOTE_EDIT_4096: allocs=%lld, liveBytes=%lld, chunksVisited=%zu, innerNodes=%zu, notesCompared=%zu",
              static_cast<long long>(allocDelta), static_cast<long long>(liveDelta),
              stats.chunksVisited, stats.innerNodesVisited, stats.notesCompared);
    }

    void chunkCountIndependentOfNoteListLength() {
        const Root smallBefore = makeLargeRoot(10, 2, 100);
        const Root smallAfter = editOneNote(smallBefore, 2, 50, 77);
        nt::app::DiffStats smallStats{};
        const auto smallRanges = nt::app::diffNoteRanges(
            *smallBefore->clips[2].get().notes, *smallAfter->clips[2].get().notes, &smallStats);
        QCOMPARE(smallRanges, (QList<QPair<qsizetype, qsizetype>>{{50, 50}}));

        const Root bigBefore = makeLargeRoot(10, 2, 4096);
        const Root bigAfter = editOneNote(bigBefore, 2, 2048, 77);
        nt::app::DiffStats bigStats{};
        const auto bigRanges = nt::app::diffNoteRanges(
            *bigBefore->clips[2].get().notes, *bigAfter->clips[2].get().notes, &bigStats);
        QCOMPARE(bigRanges, (QList<QPair<qsizetype, qsizetype>>{{2048, 2048}}));

        // D7: chunk count for one note edit has the same upper limit for 100 notes and 4,096 notes.
        QCOMPARE(smallStats.chunksVisited, std::size_t{1});
        QCOMPARE(bigStats.chunksVisited, std::size_t{1});
        QVERIFY(smallStats.innerNodesVisited <= 3);
        QVERIFY(bigStats.innerNodesVisited <= 3);
        qInfo("D7_CHUNK_SCALING: 100-notes=(chunks=%zu, inner=%zu, cmp=%zu), 4096-notes=(chunks=%zu, inner=%zu, cmp=%zu)",
              smallStats.chunksVisited, smallStats.innerNodesVisited, smallStats.notesCompared,
              bigStats.chunksVisited, bigStats.innerNodesVisited, bigStats.notesCompared);
    }

    void noteRangesUpdateInsertErase() {
        std::vector<MidiNote> seed;
        seed.reserve(4096);
        for (int i = 0; i < 4096; ++i) { seed.push_back(makeNote(i, 48 + (i % 36))); }
        const List<MidiNote> base(seed.begin(), seed.end());

        // 1. Non-adjacent updates
        const List<MidiNote> updated = base
            .update(10, [](MidiNote n) { return n.withPitch(90); })
            .update(2048, [](MidiNote n) { return n.withVelocity(55); })
            .update(4095, [](MidiNote n) { return n.withDurationTick(480); });
        nt::app::DiffStats updStats{};
        const auto updRanges = nt::app::diffNoteRanges(base, updated, &updStats);
        QCOMPARE(updRanges, referenceNoteRanges(base, updated));
        QCOMPARE(updRanges, (QList<QPair<qsizetype, qsizetype>>{{10, 10}, {2048, 2048}, {4095, 4095}}));
        QCOMPARE(updStats.chunksVisited, std::size_t{3});

        // 2. Append at end
        const List<MidiNote> appended = base.push_back(makeNote(4096, 72));
        const auto appRanges = nt::app::diffNoteRanges(base, appended);
        QCOMPARE(appRanges, referenceNoteRanges(base, appended));
        QCOMPARE(appRanges, (QList<QPair<qsizetype, qsizetype>>{{4096, 4096}}));

        // 3. Insert in middle (R3)
        const List<MidiNote> inserted = base.insert(1000, makeNote(9999, 75));
        const auto insRanges = nt::app::diffNoteRanges(base, inserted);
        QCOMPARE(insRanges, referenceNoteRanges(base, inserted));
        QCOMPARE(insRanges, (QList<QPair<qsizetype, qsizetype>>{{1000, 4096}}));

        // 4. Erase at end
        const List<MidiNote> erasedEnd = base.erase(4095);
        const auto eraEndRanges = nt::app::diffNoteRanges(base, erasedEnd);
        QCOMPARE(eraEndRanges, referenceNoteRanges(base, erasedEnd));
        QCOMPARE(eraEndRanges, (QList<QPair<qsizetype, qsizetype>>{{4095, 4095}}));

        // 5. Erase in middle (R3)
        const List<MidiNote> erasedMid = base.erase(1000);
        const auto eraMidRanges = nt::app::diffNoteRanges(base, erasedMid);
        QCOMPARE(eraMidRanges, referenceNoteRanges(base, erasedMid));
        QCOMPARE(eraMidRanges, (QList<QPair<qsizetype, qsizetype>>{{1000, 4095}}));
    }

    void blobSharingAndTargetsD18() {
        // Build a root with a 16 MB (8,000,000 QChars) plugin state on track 0.
        Document baseDoc = *makeLargeRoot(200, 0, 1000);
        QString bigState(8'000'000, QLatin1Char('A'));
        JuceMidiInstrument inst;
        inst = inst.withDevice(JuceMidiInstrumentDevice::Prophetx)
                   .withState(std::move(bigState))
                   .withGainDb(0.0);
        baseDoc.tracks = baseDoc.tracks.update(0, [&](const Box<TimelineTrack>& box) {
            TimelineTrack tr = box.get();
            tr.instrument = Box<MidiInstrument>(MidiInstrument{std::move(inst)});
            return Box<TimelineTrack>(std::move(tr));
        });
        const Root root0 = std::make_shared<const Document>(std::move(baseDoc));
        const auto* statePtr0 = &std::get<JuceMidiInstrument>(root0->tracks[0].get().instrument->get()).state.get();

        // 100 note edits keep the exact same Box<QString> address.
        std::vector<Root> history;
        history.reserve(100);
        const auto liveBefore = tracker().liveBytes.load(std::memory_order_relaxed);
        const auto heapBefore = platformHeapBytes();
        Root cur = root0;
        for (int i = 0; i < 100; ++i) {
            cur = editOneNote(cur, 0, static_cast<std::size_t>(i % 1000), 50 + (i % 40));
            const auto* statePtr = &std::get<JuceMidiInstrument>(cur->tracks[0].get().instrument->get()).state.get();
            QCOMPARE(statePtr, statePtr0);
            history.push_back(cur);
        }
        const auto liveDelta = tracker().liveBytes.load(std::memory_order_relaxed) - liveBefore;
        const auto heapDelta = static_cast<std::int64_t>(platformHeapBytes()) - static_cast<std::int64_t>(heapBefore);
        qInfo("D18_100_NOTE_EDITS_WITH_16MB_BLOB: liveBytesDelta=%lld, platformHeapDelta=%lld (sizeof(Clip)=%zu, sizeof(Doc)=%zu, sizeof(Note)=%zu, sizeof(Track)=%zu)",
              static_cast<long long>(liveDelta), static_cast<long long>(heapDelta),
              sizeof(TimelineClip), sizeof(Document), sizeof(MidiNote), sizeof(TimelineTrack));

        // 10 edits each changing one full-size 16 MB plugin state stay below 256 MB (D18).
        history.clear();
        const auto blobStartHeap = platformHeapBytes();
        const auto blobStartLive = tracker().liveBytes.load(std::memory_order_relaxed);
        cur = root0;
        for (int i = 0; i < 10; ++i) {
            QString nextState(8'000'000, QLatin1Char(static_cast<char>('B' + i)));
            Document next = *cur;
            next.tracks = next.tracks.update(0, [&](const Box<TimelineTrack>& box) {
                TimelineTrack tr = box.get();
                auto ji = std::get<JuceMidiInstrument>(tr.instrument->get());
                tr.instrument = Box<MidiInstrument>(MidiInstrument{ji.withState(std::move(nextState))});
                return Box<TimelineTrack>(std::move(tr));
            });
            cur = std::make_shared<const Document>(std::move(next));
            history.push_back(cur);
        }
        const auto blobHeapDelta = static_cast<std::int64_t>(platformHeapBytes()) - static_cast<std::int64_t>(blobStartHeap);
        const auto blobLiveDelta = tracker().liveBytes.load(std::memory_order_relaxed) - blobStartLive;
        qInfo("D18_10_FULL_BLOB_EDITS: liveBytesDelta=%lld, platformHeapDelta=%lld (target < 268435456)",
              static_cast<long long>(blobLiveDelta), static_cast<long long>(blobHeapDelta));
        QVERIFY2(blobHeapDelta < 256LL * 1024 * 1024,
                 qPrintable(QStringLiteral("blobHeapDelta=%1 exceeds 256 MB").arg(blobHeapDelta)));
        // Spec test plan (line 1058) requires liveBytesDelta < 1 MB for 100 note edits.
        QVERIFY2(liveDelta < 1'000'000, qPrintable(QStringLiteral("liveDelta=%1 >= 1 MB (inline TimelineClip=%2 B)").arg(liveDelta).arg(sizeof(TimelineClip))));
    }

    void q10StressHistoryAndR9AndLeafSizes() {
        StressStats sstats{};
        const QByteArray stressBytes = QJsonDocument(buildStressDocument(sstats)).toJson(QJsonDocument::Compact);

        // R9: compare end-to-end load time & retained resident memory (from JSON bytes -> document,
        // dropping temporary QJsonDocument so legacy's retained `raw` is counted fairly).
        QElapsedTimer timer;
        const auto oldHeapStart = platformHeapBytes();
        const auto oldLiveStart = tracker().liveBytes.load(std::memory_order_relaxed);
        timer.start();
        auto legacyParsed = nt::parseTimeline(QJsonDocument::fromJson(stressBytes).object());
        const qint64 legacyMs = timer.elapsed();
        QVERIFY(legacyParsed.timeline.has_value());
        const auto legacyHeapDelta = static_cast<std::int64_t>(platformHeapBytes()) - static_cast<std::int64_t>(oldHeapStart);
        const auto legacyLiveDelta = tracker().liveBytes.load(std::memory_order_relaxed) - oldLiveStart;
        legacyParsed.timeline.reset();

        const auto newHeapStart = platformHeapBytes();
        const auto newLiveStart = tracker().liveBytes.load(std::memory_order_relaxed);
        tracker().peakLiveBytes.store(newLiveStart, std::memory_order_relaxed);
        timer.restart();
        Root stressRoot = std::make_shared<const Document>(Document::fromJson(QJsonDocument::fromJson(stressBytes).object()));
        const qint64 typedMs = timer.elapsed();
        const auto typedHeapDelta = static_cast<std::int64_t>(platformHeapBytes()) - static_cast<std::int64_t>(newHeapStart);
        const auto typedLiveDelta = tracker().liveBytes.load(std::memory_order_relaxed) - newLiveStart;
        const auto typedPeakDelta = tracker().peakLiveBytes.load(std::memory_order_relaxed) - newLiveStart;

        qInfo("R9_STRESS_LOAD: legacy=(%lld ms, live=%lld B, heap=%lld B) typed=(%lld ms, live=%lld B, heap=%lld B)",
              static_cast<long long>(legacyMs), static_cast<long long>(legacyLiveDelta), static_cast<long long>(legacyHeapDelta),
              static_cast<long long>(typedMs), static_cast<long long>(typedLiveDelta), static_cast<long long>(typedHeapDelta));
        qInfo("R9_STRESS_LOAD_PEAK: typed operator-new peak=%lld B", static_cast<long long>(typedPeakDelta));

        // Find hero MIDI and hero video clip indices.
        std::size_t heroMidiIdx = 0;
        std::size_t heroVideoIdx = 0;
        for (std::size_t i = 0; i < stressRoot->clips.size(); ++i) {
            const auto& id = stressRoot->clips[i].get().id;
            if (id == sstats.heroMidiClipId) { heroMidiIdx = i; }
            if (id == sstats.heroVideoClipId) { heroVideoIdx = i; }
        }
        QVERIFY(stressRoot->clips[heroMidiIdx].get().notes.has_value());
        QCOMPARE(stressRoot->clips[heroMidiIdx].get().notes->size(), std::size_t{2000});

        // Q10 stress history: 100 edits (40 note patches, 40 clip moves, 20 track renames).
        std::vector<std::pair<Root, Root>> undoHistory;
        undoHistory.reserve(100);
        const auto histLiveStart = tracker().liveBytes.load(std::memory_order_relaxed);
        const auto histHeapStart = platformHeapBytes();
        Root cur = stressRoot;
        for (int i = 0; i < 40; ++i) {
            Root next = editOneNote(cur, heroMidiIdx, static_cast<std::size_t>((i * 47) % 2000), 48 + (i % 36));
            undoHistory.emplace_back(cur, next);
            cur = next;
        }
        for (int i = 0; i < 40; ++i) {
            Root next = moveOneClip(cur, heroVideoIdx, 1000.0 + i * 50.0);
            undoHistory.emplace_back(cur, next);
            cur = next;
        }
        for (int i = 0; i < 20; ++i) {
            Root next = renameOneTrack(cur, static_cast<std::size_t>(i % 64), QStringLiteral("Renamed %1").arg(i));
            undoHistory.emplace_back(cur, next);
            cur = next;
        }
        const auto histLiveDelta = tracker().liveBytes.load(std::memory_order_relaxed) - histLiveStart;
        const auto histHeapDelta = static_cast<std::int64_t>(platformHeapBytes()) - static_cast<std::int64_t>(histHeapStart);
        qInfo("Q10_STRESS_HISTORY_100: liveBytesDelta=%lld (avg %lld B/step), platformHeapDelta=%lld",
              static_cast<long long>(histLiveDelta), static_cast<long long>(histLiveDelta / 100),
              static_cast<long long>(histHeapDelta));
        QVERIFY(histLiveDelta < 256LL * 1024 * 1024);

        // Edit time of one note in the 2,000-note hero clip, with the diff walk
        // that each edit runs.
        {
            constexpr int kEdits = 4000;
            Root edited = stressRoot;
            std::size_t changedClips = 0;
            QElapsedTimer editTimer;
            editTimer.start();
            for (int i = 0; i < kEdits; ++i) {
                Root next = editOneNote(edited, heroMidiIdx, static_cast<std::size_t>((i * 47) % 2000), 48 + (i % 36));
                changedClips += static_cast<std::size_t>(nt::app::diff(edited, next).noteClipIds.size());
                edited = std::move(next);
            }
            qInfo("NOTE_EDIT_2000_NOTES: %lld ns per edit and diff", static_cast<long long>(editTimer.nsecsElapsed() / kEdits));
            QVERIFY(changedClips > 0);
        }

        // Leaf size comparison for List<MidiNote> (default=1, 2, 4, 8, 16, 32).
        measureLeafSize<0>("BL=0(default)");
        measureLeafSize<1>("BL=1");
        measureLeafSize<2>("BL=2");
        measureLeafSize<3>("BL=3");
        measureLeafSize<4>("BL=4");
        measureLeafSize<5>("BL=5");
        // Branching comparison at two notes per leaf (D27).
        measureLeafSize<1, 4>("B=4 BL=1");
        measureLeafSize<1, 3>("B=3 BL=1");
        measureLeafSize<0, 4>("B=4 BL=0");
        measureLeafSize<0, 3>("B=3 BL=0");
    }
};

QTEST_APPLESS_MAIN(TestDocumentDiff)
#include "tst_document_diff.moc"
