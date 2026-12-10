#include "model/StaticTimelineSource.h"

#include "model/TimelineTypes.h"

#include <utility>
#include <QPointer>

StaticTimelineSource::~StaticTimelineSource() = default;

void StaticTimelineSource::setTimeline(nt::Timeline timeline, std::shared_ptr<void> mediaLeases) {
    m_mediaBinding.reset();
    const auto pending = std::exchange(timeline.pendingMedia, {});
    timeline.revision = nt::nextTimelineRevision();
    timeline.indexClips();
    m_state = {std::make_shared<const nt::Timeline>(std::move(timeline)), m_state.generation + 1,
               std::move(mediaLeases)};
    if (pending) {
        const QPointer<StaticTimelineSource> self(this);
        m_mediaBinding = pending->bind(*this, [self](const nt::Clip& media) {
            if (!self || !self->m_state.snapshot) { return; }
            auto next = std::make_shared<nt::Timeline>(*self->m_state.snapshot);
            for (auto& clip : next->clips) {
                if (clip.id == media.id && clip.node == media.node) { clip = media; }
            }
            next->revision = nt::nextTimelineRevision();
            self->m_state.snapshot = std::move(next);
            emit self->sourceChanged();
        }, m_mediaPlayhead);
    }
    emit sourceChanged();
}

void StaticTimelineSource::clear() {
    m_mediaBinding.reset();
    if (!m_state.snapshot) {
        return;
    }
    m_state = {{}, m_state.generation + 1, {}};
    emit sourceChanged();
}

void StaticTimelineSource::setMediaPlayhead(double timeMs) {
    m_mediaPlayhead = timeMs;
    if (m_mediaBinding) { m_mediaBinding->setPlayhead(timeMs); }
}
