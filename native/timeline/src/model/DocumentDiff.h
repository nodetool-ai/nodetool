#pragma once

#include "model/ChangeSet.h"
#include "model/generated/TimelineSchema.h"

#include <immer/algorithm.hpp>

#include <algorithm>
#include <cstddef>
#include <type_traits>
#include <vector>

namespace nt::app {

struct DiffStats {
    std::size_t innerNodesVisited = 0;
    // The bytes of the visited inner nodes at the full size for their container's B bits (D27).
    std::size_t innerNodeBytes = 0;
    std::size_t chunksVisited = 0;
    std::size_t leavesCompared = 0;
    std::size_t rowsCompared = 0;
    std::size_t notesCompared = 0;
};

namespace detail {

// Single wrapper around immer::flex_vector::impl() (pinned to immer v0.9.1, D24).
// Walks two equal-size flex_vectors and invokes `onChangedSpan(offset, ptrA, ptrB, count)`
// only for differing leaf spans, pruning shared inner RRB nodes and shared leaves by pointer.
// Falls back to chunk-pointer comparison via `immer::for_each_chunk` when relaxed layouts differ.
template <typename FlexVec, typename SpanFn>
void walkEqualSizeFlexVectorDiff(const FlexVec& a,
                                 const FlexVec& b,
                                 SpanFn&& onChangedSpan,
                                 DiffStats* stats = nullptr) {
    if (a.identity() == b.identity() || a.empty()) { return; }

    const auto& implA = a.impl();
    const auto& implB = b.impl();
    const std::size_t tailOffA = implA.tail_offset();
    const std::size_t tailOffB = implB.tail_offset();

    auto walkInner = [&](auto&& self,
                         auto* nodeA,
                         auto* nodeB,
                         immer::detail::rbts::shift_t shift,
                         std::size_t baseOffset,
                         std::size_t size) -> bool {
        constexpr auto B = FlexVec::bits;
        constexpr auto BL = FlexVec::bits_leaf;

        if (nodeA == nodeB || size == 0) { return true; }
        if (stats) {
            ++stats->innerNodesVisited;
            stats->innerNodeBytes += std::remove_cvref_t<decltype(implA)>::node_t::max_sizeof_inner;
        }

        auto* relA = nodeA->relaxed();
        auto* relB = nodeB->relaxed();
        auto* childrenA = nodeA->inner();
        auto* childrenB = nodeB->inner();

        if (!relA && !relB) {
            const std::size_t childCap = std::size_t{1} << shift;
            const std::size_t numChildren = (size + childCap - 1) >> shift;
            std::size_t offset = baseOffset;
            std::size_t remaining = size;
            for (std::size_t i = 0; i < numChildren; ++i) {
                const std::size_t childSize = std::min(childCap, remaining);
                auto* cA = childrenA[i];
                auto* cB = childrenB[i];
                if (cA != cB) {
                    if (shift == BL) {
                        if (stats) { ++stats->chunksVisited; ++stats->leavesCompared; }
                        onChangedSpan(offset, cA->leaf(), cB->leaf(), childSize);
                    } else if (!self(self, cA, cB, shift - B, offset, childSize)) {
                        return false;
                    }
                }
                offset += childSize;
                remaining -= childSize;
            }
            return true;
        }

        if (relA && relB && relA->d.count == relB->d.count) {
            const auto count = relA->d.count;
            for (immer::detail::rbts::count_t i = 0; i < count; ++i) {
                if (relA->d.sizes[i] != relB->d.sizes[i]) { return false; }
            }
            std::size_t prev = 0;
            for (immer::detail::rbts::count_t i = 0; i < count; ++i) {
                const std::size_t childSize = relA->d.sizes[i] - prev;
                auto* cA = childrenA[i];
                auto* cB = childrenB[i];
                if (cA != cB) {
                    if (shift == BL) {
                        if (stats) { ++stats->chunksVisited; ++stats->leavesCompared; }
                        onChangedSpan(baseOffset + prev, cA->leaf(), cB->leaf(), childSize);
                    } else if (!self(self, cA, cB, shift - B, baseOffset + prev, childSize)) {
                        return false;
                    }
                }
                prev = relA->d.sizes[i];
            }
            return true;
        }

        return false;
    };

    if (implA.shift == implB.shift && tailOffA == tailOffB) {
        bool fastOk = true;
        if (tailOffA > 0 && implA.root != implB.root) {
            fastOk = walkInner(walkInner, implA.root, implB.root, implA.shift, 0, tailOffA);
        }
        if (fastOk) {
            const std::size_t tailSize = implA.size - tailOffA;
            if (tailSize > 0 && implA.tail != implB.tail) {
                if (stats) { ++stats->chunksVisited; ++stats->leavesCompared; }
                onChangedSpan(tailOffA, implA.tail->leaf(), implB.tail->leaf(), tailSize);
            }
            return;
        }
    }

    // Fallback via immer::for_each_chunk: skip identical leaf chunks at identical offsets.
    using T = typename FlexVec::value_type;
    struct ChunkSpan { const T* first; const T* last; std::size_t offset; };
    auto collect = [](const FlexVec& vec) {
        std::vector<ChunkSpan> chunks;
        std::size_t offset = 0;
        immer::for_each_chunk(vec, [&](const T* first, const T* last) {
            const auto len = static_cast<std::size_t>(last - first);
            if (len > 0) {
                chunks.push_back({first, last, offset});
                offset += len;
            }
        });
        return chunks;
    };
    const auto chunksA = collect(a);
    const auto chunksB = collect(b);
    std::size_t ia = 0, ib = 0;
    std::size_t posA = 0, posB = 0;
    while (ia < chunksA.size() && ib < chunksB.size()) {
        const auto& ca = chunksA[ia];
        const auto& cb = chunksB[ib];
        const std::size_t lenA = static_cast<std::size_t>(ca.last - ca.first);
        const std::size_t lenB = static_cast<std::size_t>(cb.last - cb.first);
        if (posA == 0 && posB == 0 && ca.first == cb.first && lenA == lenB) {
            if (stats) { ++stats->chunksVisited; }
            ++ia;
            ++ib;
            continue;
        }
        const std::size_t step = std::min(lenA - posA, lenB - posB);
        if (stats) { ++stats->chunksVisited; ++stats->leavesCompared; }
        onChangedSpan(ca.offset + posA, ca.first + posA, cb.first + posB, step);
        posA += step;
        posB += step;
        if (posA == lenA) { ++ia; posA = 0; }
        if (posB == lenB) { ++ib; posB = 0; }
    }
}

}  // namespace detail

// D5 parallel tree walk between two immutable document roots.
// Stops at equal container identities, shared inner RRB nodes, equal leaf addresses,
// and equal Box<T> row addresses.
ChangeSet diff(const schema::Root& before, const schema::Root& after, DiffStats* stats = nullptr);

// Inclusive index ranges in [0, max(before.size(), after.size()) - 1] for a note list change.
QList<QPair<qsizetype, qsizetype>> diffNoteRanges(const schema::List<schema::MidiNote>& before,
                                                  const schema::List<schema::MidiNote>& after,
                                                  DiffStats* stats = nullptr);

// Field-level diffs for individual entities (also used by diff() and tests).
QSet<QString> diffClipFields(const schema::TimelineClip& before, const schema::TimelineClip& after);
QSet<QString> diffTrackFields(const schema::TimelineTrack& before, const schema::TimelineTrack& after);
QSet<QString> diffMarkerFields(const schema::TimelineMarker& before, const schema::TimelineMarker& after);

}  // namespace nt::app
