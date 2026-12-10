#pragma once

#include <cstdint>
#include <filesystem>
#include <memory>
#include <mutex>
#include <utility>
#include <vector>

namespace nodetool {

// A set of project folders that the embedder can replace while its readers run
// (docs/plans/native-apps/daemon.md, D13). A reader takes a snapshot at every
// operation, so a replaced set takes effect at the next one. The graph
// runner names this class gr::FolderRoots.
//
// Thread-safe: mutex_ guards folders_ and generation_. The list behind a
// snapshot is immutable, so a reader keeps it without the mutex.
class FolderRoots {
public:
    // Shared: the set and every snapshot hold the same immutable list.
    using List = std::shared_ptr<const std::vector<std::filesystem::path>>;
    struct Snapshot {
        List folders;
        std::uint64_t generation = 0;
    };

    FolderRoots() : folders_(std::make_shared<const std::vector<std::filesystem::path>>()) {}
    explicit FolderRoots(std::vector<std::filesystem::path> folders)
        : folders_(std::make_shared<const std::vector<std::filesystem::path>>(std::move(folders))) {}
    FolderRoots(const FolderRoots&) = delete;
    FolderRoots& operator=(const FolderRoots&) = delete;
    ~FolderRoots() = default;

    // Swaps the list and raises the generation. Returns the new generation.
    std::uint64_t replace(std::vector<std::filesystem::path> folders) {
        auto next = std::make_shared<const std::vector<std::filesystem::path>>(std::move(folders));
        std::lock_guard lock(mutex_);
        folders_ = std::move(next);
        return ++generation_;
    }
    // The current list and its generation. `folders` is never null.
    Snapshot snapshot() const {
        std::lock_guard lock(mutex_);
        return {folders_, generation_};
    }
    std::uint64_t generation() const {
        std::lock_guard lock(mutex_);
        return generation_;
    }

private:
    mutable std::mutex mutex_;
    List folders_;
    std::uint64_t generation_ = 0;
};

} // namespace nodetool
