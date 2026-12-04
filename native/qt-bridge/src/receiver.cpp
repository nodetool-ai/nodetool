#include "nodetool/qt/receiver.h"

#include <QEvent>
#include <QPointer>
#include <QThread>

#include <deque>
#include <mutex>
#include <thread>
#include <utility>

namespace nodetool::qt {

namespace {

// Owning-thread only (QObject affinity, parented to the target QObject).
// Receives queued string-invoked QMetaObject::invokeMethod("drain") calls from
// worker threads and drains callbacks on the target's owning thread.
class ReceiverRelay final : public QObject {
    Q_OBJECT
public:
    ReceiverRelay(
        QObject* parent,
        std::function<void()> drainFn,
        std::function<void()> threadChangeFn)
        : QObject(parent)
        , m_drain(std::move(drainFn))
        , m_onThreadChange(std::move(threadChangeFn)) {}

    Q_INVOKABLE void drain() {
        // Copy the callable locally: running a callback may destroy the parent
        // QObject, which destroys this ReceiverRelay synchronously.
        auto drainFn = m_drain;
        drainFn();
    }

protected:
    bool event(QEvent* event) override {
        if (event != nullptr && event->type() == QEvent::ThreadChange && m_onThreadChange) {
            auto onChange = m_onThreadChange;
            onChange();
        }
        return QObject::event(event);
    }

private:
    // Written once on the owning thread before Receiver is shared; read only on owning thread.
    std::function<void()> m_drain;
    std::function<void()> m_onThreadChange;
};

} // namespace

// Thread-safe shared delivery gate. mutex guards alive, target, relay,
// drainQueued, ownerThreadId, threadChanging, and pending.
struct Receiver::State {
    mutable std::mutex mutex;
    QPointer<QObject> target;
    QPointer<ReceiverRelay> relay;
    std::deque<std::function<void()>> pending;
    std::thread::id ownerThreadId;
    bool alive = false;
    bool drainQueued = false;
    bool threadChanging = false;

    static void drain(const std::weak_ptr<State>& weakState) {
        auto state = weakState.lock();
        if (!state) {
            return;
        }
        // This queued drain invocation has been dequeued from Qt's event loop.
        {
            std::lock_guard lock(state->mutex);
            state->drainQueued = false;
        }
        for (;;) {
            std::function<void()> fn;
            std::deque<std::function<void()>> dropped;
            {
                std::lock_guard lock(state->mutex);
                if (!state->alive || state->target.isNull() || state->relay.isNull()) {
                    state->drainQueued = false;
                    dropped.swap(state->pending);
                    return;
                }
                // If target moved to another QThread (including mid-drain inside a callback),
                // do not run remaining callbacks on the old thread: repost to relay's new thread.
                if (QThread::currentThread() != state->relay->thread()) {
                    if (!state->pending.empty() && !state->drainQueued) {
                        state->drainQueued = true;
                        QMetaObject::invokeMethod(state->relay.data(), "drain", Qt::QueuedConnection);
                    }
                    return;
                }
                state->ownerThreadId = std::this_thread::get_id();
                state->threadChanging = false;
                if (state->pending.empty()) {
                    return;
                }
                fn = std::move(state->pending.front());
                state->pending.pop_front();
                // Keep a queued continuation posted while more callbacks remain so a
                // nested QEventLoop entered inside fn() still drains queued work, while
                // leaving drainQueued=false when pending is empty so newly posted work
                // schedules immediately.
                if (!state->pending.empty() && !state->drainQueued) {
                    state->drainQueued = true;
                    QMetaObject::invokeMethod(state->relay.data(), "drain", Qt::QueuedConnection);
                }
            }
            fn();
        }
    }
};

Receiver::Receiver(QObject* target)
    : m_state(std::make_shared<State>()) {
    if (target == nullptr) {
        std::lock_guard lock(m_state->mutex);
        m_state->ownerThreadId = std::this_thread::get_id();
        return;
    }
    Q_ASSERT(QThread::currentThread() == target->thread());
    std::weak_ptr<State> weakState = m_state;
    // Parented to target so Qt destroys ReceiverRelay with target on target's owning thread.
    auto* relay = new ReceiverRelay( // NOLINT(cppcoreguidelines-owning-memory): parented to target
        target,
        [weakState]() { State::drain(weakState); },
        [weakState]() {
            if (auto state = weakState.lock()) {
                std::lock_guard lock(state->mutex);
                state->threadChanging = true;
                state->ownerThreadId = {};
            }
        });
    {
        std::lock_guard lock(m_state->mutex);
        m_state->target = target;
        m_state->relay = relay;
        m_state->ownerThreadId = std::this_thread::get_id();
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
                state->drainQueued = false;
                dropped.swap(state->pending);
            }
        },
        Qt::DirectConnection);
}

Receiver::~Receiver() {
    QPointer<ReceiverRelay> relayToDelete;
    std::deque<std::function<void()>> dropped;
    bool onOwningThread = false;
    {
        std::lock_guard lock(m_state->mutex);
        if (!m_state->threadChanging) {
            onOwningThread = (m_state->ownerThreadId == std::this_thread::get_id());
        } else if (!m_state->relay.isNull()) {
            onOwningThread = (QThread::currentThread() == m_state->relay->thread());
        }
        m_state->alive = false;
        m_state->target = nullptr;
        relayToDelete = m_state->relay;
        m_state->relay = nullptr;
        m_state->drainQueued = false;
        dropped.swap(m_state->pending);
    }
    // Only touch Qt objects/connections if destruction runs on the target's owning thread.
    // Otherwise target owns relay and will destroy it when target dies.
    if (onOwningThread) {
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
    if (!m_state->drainQueued) {
        m_state->drainQueued = true;
        QMetaObject::invokeMethod(m_state->relay.data(), "drain", Qt::QueuedConnection);
    }
}

std::thread::id Receiver::callbackThread() const noexcept {
    std::lock_guard lock(m_state->mutex);
    if (m_state->threadChanging && m_state->alive && !m_state->relay.isNull()) {
        if (QThread::currentThread() == m_state->relay->thread()) {
            m_state->ownerThreadId = std::this_thread::get_id();
            m_state->threadChanging = false;
        }
    }
    return m_state->ownerThreadId;
}

bool Receiver::isAlive() const noexcept {
    std::lock_guard lock(m_state->mutex);
    return m_state->alive && !m_state->target.isNull();
}

} // namespace nodetool::qt

#include "receiver.moc"
