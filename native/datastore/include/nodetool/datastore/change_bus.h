#pragma once

#include <nodetool/core/result.h>

#include <cstddef>
#include <functional>
#include <memory>
#include <optional>
#include <string>

namespace nodetool::datastore {

// Immutable value, safe to hand across threads.
struct ChangeEvent {
    std::string kind;                    // e.g. "timeline", "workflow", "sketch", "script", "storyboard", "project", "asset", "setting"
    std::string id;                      // resource ID, or empty for a kind-wide resync
    std::string projectId;               // owning project ID when known
    std::string change;                  // "created", "updated", "deleted" (or "resync")
    std::optional<std::string> revision; // updatedAt revision string, empty on delete
    std::string writerInstanceId;        // Datastore instanceId that produced the mutation
    int schemaVersion = 0;               // optional document schema version
    std::string ownerId;                 // authorized owner (userId) that produced the mutation
};

// Thread-safe in-process change notification bus owned by Datastore.
// Synchronization: m_state->mutex guards the subscriber list. publish() copies live
// targets under the mutex and posts through each subscriber's Receiver outside the
// mutex, so callbacks never run while ChangeBus holds any lock.
class ChangeBus {
public:
    ChangeBus();
    ~ChangeBus();
    ChangeBus(const ChangeBus&) = delete;
    ChangeBus& operator=(const ChangeBus&) = delete;

    // Registers a subscriber delivered asynchronously on `receiver`.
    // Destroying the returned Subscription or destroying `receiver` stops delivery
    // cleanly. Returns an empty Subscription when `receiver` or `onEvent` is empty.
    Subscription subscribe(std::shared_ptr<Receiver> receiver, std::function<void(ChangeEvent)> onEvent);

    // Delivers `event` asynchronously to every live subscriber via Receiver::post().
    void publish(ChangeEvent event);

    // Returns the number of currently active subscribers.
    std::size_t subscriberCount() const;

private:
    struct State;
    // Shared only via weak_ptr with Subscription lifetimes so subscriptions that
    // outlive ChangeBus unregister safely without touching a destroyed bus.
    std::shared_ptr<State> m_state;
};

} // namespace nodetool::datastore
