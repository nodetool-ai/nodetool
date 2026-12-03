#include "nodetool/qt/receiver.h"

#include <QPointer>
#include <QThread>

#include <deque>
#include <mutex>
#include <utility>

namespace nodetool::qt {

namespace {

// Owning-thread only (QObject affinity, parented to the target QObject).
// Receives queued string-invoked QMetaObject::invokeMethod("drain") calls from
// worker threads and drains callbacks on the target's owning thread.
class ReceiverRelay final : public QObject {
    Q_OBJECT
public:
    ReceiverRelay(QObject* parent, std::function<void()> drainFn)
        : QObject(parent), m_drain(std::move(drainFn)) {}

    Q_INVOKABLE void drain() {
        // Copy the callable locally: running a callback may destroy the parent
        // QObject, which destroys this ReceiverRelay synchronously.
        auto drainFn = m_drain;
        drainFn();
    }

private:
    // Written once on the owning thread before Receiver is shared; read only on owning thread.
    std::function<void()> m_drain;
};

} // namespace

// Thread-safe shared delivery gate. mutex guards alive, target, relay,
// drainScheduled, and pending.
struct Receiver::State {
    mutable std::mutex mutex;
    QPointer<QObject> target;
    QPointer<ReceiverRelay> relay;
    std::deque<std::function<void()>> pending;
    bool alive = false;
    bool drainScheduled = false;

    static void drain(const std::weak_ptr<State>& weakState) {
        auto state = weakState.lock();
        if (!state) {
            return;
        }
        for (;;) {
            std::function<void()> fn;
            std::deque<std::function<void()>> dropped;
            {
                std::lock_guard lock(state->mutex);
                if (!state->alive || state->target.isNull()) {
                    state->drainScheduled = false;
                    dropped.swap(state->pending);
                    return;
                }
                if (state->pending.empty()) {
                    state->drainScheduled = false;
                    return;
                }
                fn = std::move(state->pending.front());
                state->pending.pop_front();
            }
            fn();
        }
    }
};

Receiver::Receiver(QObject* target)
    : m_state(std::make_shared<State>()) {
    if (target == nullptr) {
        return;
    }
    Q_ASSERT(QThread::currentThread() == target->thread());
    std::weak_ptr<State> weakState = m_state;
    // Parented to target so Qt destroys ReceiverRelay with target on target's owning thread.
    auto* relay = new ReceiverRelay( // NOLINT(cppcoreguidelines-owning-memory): parented to target
        target,
        [weakState]() { State::drain(weakState); });
    {
        std::lock_guard lock(m_state->mutex);
        m_state->target = target;
        m_state->relay = relay;
        m_state->alive = true;
    }
    m_destroyedConnection = QObject::connect(
        target,
        &QObject::destroyed,
        target,
        [weakState = std::move(weakState)]() {
            std::deque<std::function<void()>> dropped;
            if (auto state = weakState.lock()) {
                std::lock_guard lock(state->mutex);
                state->alive = false;
                state->target = nullptr;
                state->relay = nullptr;
                state->drainScheduled = false;
                dropped.swap(state->pending);
            }
        },
        Qt::DirectConnection);
}

Receiver::~Receiver() {
    QPointer<ReceiverRelay> relayToDelete;
    std::deque<std::function<void()>> dropped;
    {
        std::lock_guard lock(m_state->mutex);
        m_state->alive = false;
        m_state->target = nullptr;
        relayToDelete = m_state->relay;
        m_state->relay = nullptr;
        m_state->drainScheduled = false;
        dropped.swap(m_state->pending);
    }
    // Only touch Qt objects/connections if destruction runs on the target's owning thread.
    // Otherwise target owns relay and will destroy it when target dies.
    if (isCurrentThread()) {
        if (m_destroyedConnection) {
            QObject::disconnect(m_destroyedConnection);
        }
        if (!relayToDelete.isNull()) {
            relayToDelete->deleteLater();
        }
    }
}

std::shared_ptr<Receiver> Receiver::create(QObject* target) {
    return std::make_shared<Receiver>(target);
}

void Receiver::post(std::function<void()> fn) {
    if (!fn) {
        return;
    }
    std::lock_guard lock(m_state->mutex);
    if (!m_state->alive || m_state->target.isNull() || m_state->relay.isNull()) {
        return;
    }
    m_state->pending.push_back(std::move(fn));
    if (!m_state->drainScheduled) {
        m_state->drainScheduled = true;
        QMetaObject::invokeMethod(m_state->relay.data(), "drain", Qt::QueuedConnection);
    }
}

bool Receiver::isAlive() const noexcept {
    std::lock_guard lock(m_state->mutex);
    return m_state->alive && !m_state->target.isNull();
}

} // namespace nodetool::qt

#include "receiver.moc"
