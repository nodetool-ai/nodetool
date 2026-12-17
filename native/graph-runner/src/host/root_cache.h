// The confined roots of the `files` and `folders` capabilities, with the
// folders an embedder replaces while the guest runs
// (docs/plans/native-apps/daemon.md, D13).
#pragma once

#include "host/paths.h"
#include "nodetool/module_runtime.h"

#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

namespace gr::host {

// Builds the canonical roots of a capability from its fixed directories plus
// the current dynamic folders, and builds them again when a dynamic set has a
// new generation. Without a dynamic set the roots never change and current()
// takes no lock.
//
// Thread-safe: mutex_ guards roots_, readGeneration_ and writeGeneration_.
// The list behind current() is immutable, so a caller keeps it for one
// operation without the mutex.
class RootCache {
public:
  // Shared: the cache and every operation that runs hold the same list.
  using Roots = std::shared_ptr<const std::vector<Root>>;
  // (directory, writable), as canonicalRoots takes them.
  using Dirs = std::vector<std::pair<std::string, bool>>;
  // Makes the roots for the fixed directories plus `dynamic`, and applies the
  // reserved-folder rules of the capability.
  using Build = std::function<std::vector<Root>(const Dirs& dynamic)>;

  RootCache(Build build, std::shared_ptr<FolderRoots> dynamicRead, std::shared_ptr<FolderRoots> dynamicWrite)
      : build_(std::move(build)), dynamicRead_(std::move(dynamicRead)), dynamicWrite_(std::move(dynamicWrite)) {
    roots_ = make(readGeneration_, writeGeneration_);
  }

  Roots current() const {
    if (!dynamicRead_ && !dynamicWrite_) return roots_;
    std::lock_guard lock(mutex_);
    const std::uint64_t read = dynamicRead_ ? dynamicRead_->generation() : 0;
    const std::uint64_t write = dynamicWrite_ ? dynamicWrite_->generation() : 0;
    if (read != readGeneration_ || write != writeGeneration_) roots_ = make(readGeneration_, writeGeneration_);
    return roots_;
  }

private:
  static std::string utf8(const std::filesystem::path& path) {
    const auto u8 = path.u8string();
    return {reinterpret_cast<const char*>(u8.data()), u8.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
  }

  // Reads both sets and records the generations it built from.
  Roots make(std::uint64_t& readGeneration, std::uint64_t& writeGeneration) const {
    Dirs dynamic;
    if (dynamicRead_) {
      const auto snapshot = dynamicRead_->snapshot();
      readGeneration = snapshot.generation;
      for (const auto& folder : *snapshot.folders) dynamic.emplace_back(utf8(folder), false);
    }
    if (dynamicWrite_) {
      const auto snapshot = dynamicWrite_->snapshot();
      writeGeneration = snapshot.generation;
      for (const auto& folder : *snapshot.folders) dynamic.emplace_back(utf8(folder), true);
    }
    return std::make_shared<const std::vector<Root>>(build_(dynamic));
  }

  const Build build_;
  // Shared with the embedder, which replaces the sets.
  const std::shared_ptr<FolderRoots> dynamicRead_;
  const std::shared_ptr<FolderRoots> dynamicWrite_;
  mutable std::mutex mutex_;
  mutable Roots roots_;                        // guarded by mutex_ when a set is dynamic
  mutable std::uint64_t readGeneration_ = 0;   // guarded by mutex_
  mutable std::uint64_t writeGeneration_ = 0;  // guarded by mutex_
};

}  // namespace gr::host
