#include <nodetool/datastore/change_bus.h>

#include <atomic>
#include <cstdint>
#include <mutex>
#include <utility>
#include <vector>

namespace nodetool::datastore {

namespace {

// Thread-safe callback record: every field is immutable after construction except
// `alive`, which is an atomic flag cleared on unsubscribe. Delivery invokes `onEvent`
// strictly on `receiver`'s callback thread.
struct SubscriberEntry {
    SubscriberEntry(std::uint64_t entryId, std::weak_ptr<Receiver> rx, std::function<void(ChangeEvent)> callback)
        : id(entryId), receiver(std::move(rx)), onEvent(std::move(callback)) {}

    const std::uint64_t id;
    const std::weak_ptr<Receiver> receiver;
    const std::function<void(ChangeEvent)> onEvent;
    std::atomic<bool> alive{true};
};

} // namespace

// Thread-safe: `mutex` guards `nextId` and `entries`.
struct ChangeBus::State {
    // Guarded by ChangeBus::State::mutex.
    struct Slot {
        std::uint64_t id = 0;
        std::weak_ptr<SubscriberEntry> entry;
    };

    // One owning thread (the Subscription's receiver callback thread). Destruction
    // atomically silences delivery and removes the slot from ChangeBus::State under
    // State::mutex, dropping SubscriberEntry outside the lock.
    class SubscriptionLifetime {
    public:
        SubscriptionLifetime(std::shared_ptr<SubscriberEntry> entry, std::weak_ptr<State> busState)
            : m_entry(std::move(entry)), m_busState(std::move(busState)) {}
        ~SubscriptionLifetime() {
            if (m_entry) {
                m_entry->alive.store(false, std::memory_order_release);
                const std::uint64_t entryId = m_entry->id;
                if (auto state = m_busState.lock()) {
                    std::lock_guard lock(state->mutex);
                    std::erase_if(state->entries, [entryId](const Slot& slot) {
                        return slot.id == entryId || slot.entry.expired();
                    });
                }
            }
            // m_entry drops here, strictly outside state->mutex.
        }
        SubscriptionLifetime(const SubscriptionLifetime&) = delete;
        SubscriptionLifetime& operator=(const SubscriptionLifetime&) = delete;

    private:
        // Shared transiently with publish() snapshots and active callback invocations.
        std::shared_ptr<SubscriberEntry> m_entry;
        std::weak_ptr<State> m_busState;
    };

    mutable std::mutex mutex;
    std::uint64_t nextId = 1;  // guarded by mutex
    std::vector<Slot> entries; // guarded by mutex
};

ChangeBus::ChangeBus() : m_state(std::make_shared<State>()) {}
ChangeBus::~ChangeBus() = default;

Subscription ChangeBus::subscribe(std::shared_ptr<Receiver> receiver, std::function<void(ChangeEvent)> onEvent) {
    if (!receiver || !onEvent) return {};

    std::shared_ptr<SubscriberEntry> entry;
    {
        std::lock_guard lock(m_state->mutex);
        std::erase_if(m_state->entries, [](const State::Slot& slot) { return slot.entry.expired(); });
        const std::uint64_t id = m_state->nextId++;
        entry = std::make_shared<SubscriberEntry>(id, std::weak_ptr<Receiver>(receiver), std::move(onEvent));
        m_state->entries.push_back(State::Slot{id, entry});
    }
    auto lifetime = std::make_shared<State::SubscriptionLifetime>(std::move(entry), m_state);
    return Subscription(std::move(lifetime));
}

void ChangeBus::publish(ChangeEvent event) {
    // Calling thread only; holds transient strong refs while posting outside m_state->mutex.
    struct Target {
        // Strong references keep receiver and entry alive only while posting outside m_state->mutex.
        std::shared_ptr<Receiver> receiver;
        std::shared_ptr<SubscriberEntry> entry;
    };

    std::vector<Target> targets;
    {
        std::lock_guard lock(m_state->mutex);
        std::erase_if(m_state->entries, [](const State::Slot& slot) { return slot.entry.expired(); });
        targets.reserve(m_state->entries.size());
        for (const auto& slot : m_state->entries) {
            auto entry = slot.entry.lock();
            if (!entry || !entry->alive.load(std::memory_order_acquire)) continue;
            auto rx = entry->receiver.lock();
            if (!rx) continue;
            targets.push_back(Target{std::move(rx), std::move(entry)});
        }
    }

    for (const auto& target : targets) {
        if (!target.entry->alive.load(std::memory_order_acquire)) continue;
        std::weak_ptr<SubscriberEntry> weakEntry = target.entry;
        target.receiver->post([weak = std::move(weakEntry), payload = event]() mutable {
            auto live = weak.lock();
            if (!live || !live->alive.load(std::memory_order_acquire) || live->receiver.expired()) {
                return;
            }
            live->onEvent(std::move(payload));
        });
    }
}

std::size_t ChangeBus::subscriberCount() const {
    std::lock_guard lock(m_state->mutex);
    std::size_t count = 0;
    for (const auto& slot : m_state->entries) {
        if (auto entry = slot.entry.lock()) {
            if (entry->alive.load(std::memory_order_acquire) && !entry->receiver.expired()) {
                ++count;
            }
        }
    }
    return count;
}

} // namespace nodetool::datastore
