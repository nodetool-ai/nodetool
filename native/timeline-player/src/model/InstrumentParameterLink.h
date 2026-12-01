#pragma once

#include <mutex>

namespace nt {

// A processor that accepts normalized parameter values from one GUI producer.
class ParameterSink {
public:
    virtual ~ParameterSink() = default;
    [[nodiscard]] virtual bool enqueueParameter(int index, float normalized) noexcept = 0;
protected:
    ParameterSink() = default;
    ParameterSink(const ParameterSink&) = default;
    ParameterSink& operator=(const ParameterSink&) = default;
};

// Connects a track's instrument editor to the processor of the active mix plan.
// Thread-safe: mutex_ guards sink_. The control thread publishes and retracts the
// sink. The GUI thread is the only caller of send, so the sink keeps one SPSC
// producer. The sink retracts itself before its destruction, so send never
// extends or ends a processor lifetime.
class InstrumentParameterLink {
public:
    void publish(ParameterSink& sink) {
        const std::scoped_lock lock(mutex_);
        sink_ = &sink;
    }
    void retract(const ParameterSink& sink) {
        const std::scoped_lock lock(mutex_);
        if (sink_ == &sink) { sink_ = nullptr; }
    }
    [[nodiscard]] bool send(int index, float normalized) {
        const std::scoped_lock lock(mutex_);
        return sink_ != nullptr && sink_->enqueueParameter(index, normalized);
    }
    [[nodiscard]] bool connected() {
        const std::scoped_lock lock(mutex_);
        return sink_ != nullptr;
    }
private:
    std::mutex mutex_;
    ParameterSink* sink_ = nullptr;  // Non-owning. Guarded by mutex_.
};

} // namespace nt
