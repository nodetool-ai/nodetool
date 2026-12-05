#pragma once

// Worker-thread RAII bridge forwarding QThread::isInterruptionRequested(), an
// optional external std::stop_token, and an optional cancellation predicate
// into a single std::stop_source.
//
// Thread affinity: construct and destroy on the owning worker QThread.

#include <QPointer>
#include <QThread>

#include <chrono>
#include <condition_variable>
#include <functional>
#include <mutex>
#include <stop_token>
#include <thread>
#include <utility>

namespace nt::server {

class WorkerStopBridge final {
public:
    explicit WorkerStopBridge(std::stop_token external = {}, std::function<bool()> cancelled = {})
        : m_cancelled(std::move(cancelled)),
          m_externalCallback(std::move(external), [this] { m_stop.request_stop(); }) {
        const QPointer<QThread> caller(QThread::currentThread());
        if (m_stop.stop_requested() || (caller && caller->isInterruptionRequested()) ||
            (m_cancelled && m_cancelled())) {
            m_stop.request_stop();
            return;
        }
        m_monitor = std::jthread([this, caller](std::stop_token monitorStop) {
            std::mutex mutex;
            std::condition_variable_any wake;
            std::unique_lock lock(mutex);
            while (!monitorStop.stop_requested() && !m_stop.stop_requested()) {
                if ((caller && caller->isInterruptionRequested()) || (m_cancelled && m_cancelled())) {
                    m_stop.request_stop();
                    break;
                }
                (void)wake.wait_for(lock, monitorStop, std::chrono::milliseconds(10), [] { return false; });
            }
        });
    }

    ~WorkerStopBridge() { m_monitor.request_stop(); }
    WorkerStopBridge(const WorkerStopBridge&) = delete;
    WorkerStopBridge& operator=(const WorkerStopBridge&) = delete;

    std::stop_token token() const noexcept { return m_stop.get_token(); }
    void requestStop() noexcept { m_stop.request_stop(); }

private:
    std::stop_source m_stop;
    std::function<bool()> m_cancelled;
    std::stop_callback<std::function<void()>> m_externalCallback;
    std::jthread m_monitor;
};

}  // namespace nt::server
