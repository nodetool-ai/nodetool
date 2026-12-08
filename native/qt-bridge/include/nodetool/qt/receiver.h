#pragma once

#include "nodetool/core/result.h"

#include <QMetaObject>
#include <QObject>

#include <functional>
#include <memory>
#include <thread>

namespace nodetool::qt {

// Thread-safe nodetool::Receiver adapter for a QObject.
//
// Construct on the target QObject's owning thread. post() may be called from
// any thread (e.g. a nodetool::Lane worker); it queues delivery onto the
// target's owning Qt thread via QMetaObject::invokeMethod(..., Qt::QueuedConnection).
// If either the target QObject or this Receiver is destroyed before delivery,
// queued and subsequent callbacks are silently dropped.
//
// Synchronization: internal shared State is guarded by State::mutex so
// cross-thread post() calls synchronize with QObject::destroyed and ~Receiver().
class Receiver final : public nodetool::Receiver {
public:
    explicit Receiver(QObject* target);
    ~Receiver() override;

    Receiver(const Receiver&) = delete;
    Receiver& operator=(const Receiver&) = delete;

    [[nodiscard]] static std::shared_ptr<Receiver> create(QObject* target);

    void post(std::function<void()> fn) override;
    [[nodiscard]] std::thread::id callbackThread() const noexcept override;
    [[nodiscard]] bool isAlive() const noexcept;

private:
    struct State;

    // Shared between this Receiver, the QObject::destroyed connection (weak_ptr),
    // and in-flight queued invocations on the target's Qt event loop, because
    // each has an independent lifetime across threads.
    std::shared_ptr<State> m_state;
    // Accessed only on the constructing (target-owning) thread.
    QMetaObject::Connection m_destroyedConnection;
};

} // namespace nodetool::qt
