#pragma once

#include <chrono>
#include <condition_variable>
#include <mutex>

namespace nodetool {

// TimedLockable mutex built on std::mutex and std::condition_variable so
// try_lock_until(steady_clock::time_point) never calls pthread_mutex_clocklock,
// which TSan does not intercept on glibc/libstdc++.
class DeadlineMutex {
public:
    void lock() {
        std::unique_lock lock(m_mutex);
        m_cv.wait(lock, [this] { return !m_locked; });
        m_locked = true;
    }

    bool try_lock() {
        std::lock_guard lock(m_mutex);
        if (m_locked) {
            return false;
        }
        m_locked = true;
        return true;
    }

    template <class Clock, class Duration>
    bool try_lock_until(const std::chrono::time_point<Clock, Duration>& deadline) {
        std::unique_lock lock(m_mutex);
        if (!m_cv.wait_until(lock, deadline, [this] { return !m_locked; })) {
            return false;
        }
        m_locked = true;
        return true;
    }

    void unlock() {
        {
            std::lock_guard lock(m_mutex);
            m_locked = false;
        }
        m_cv.notify_one();
    }

private:
    std::mutex m_mutex;
    std::condition_variable m_cv;
    bool m_locked = false;  // guarded by m_mutex
};

} // namespace nodetool
