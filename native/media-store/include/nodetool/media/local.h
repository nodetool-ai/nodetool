#pragma once

#include <nodetool/media/media.h>

#include <filesystem>
#include <functional>
#include <memory>
#include <string>

namespace nodetool::media::local {

// Immutable resolved file metadata returned by an optional local asset or package resolver.
struct ResolvedFile {
    std::filesystem::path path;
    MediaVariant variant = MediaVariant::Original;
    std::string contentType;
};

// Immutable options. Optional resolvers run on the work lane.
struct Options {
    // Optional external work lane. When null, the store creates one with workThreads.
    std::shared_ptr<Lane> work;
    // 0 uses Lane::workThreads().
    unsigned workThreads = 0;
    // Optional resolver mapping MediaRef::Kind::Asset to a local file on disk.
    // On the store's own lane (no `work`) it runs as a worker thread, so it may
    // wait on an Op, such as a rows or daemon read. On an external lane it may not.
    std::function<Result<ResolvedFile>(const MediaRef&, MediaUse, std::stop_token)> resolveAsset;
    // Optional resolver mapping MediaRef::Kind::Package to a local file on disk.
    std::function<Result<ResolvedFile>(const MediaRef&, std::stop_token)> resolvePackage;
};

// Opens a Qt-free read-only local MediaStore enforcing MediaGrants.
Result<std::unique_ptr<MediaStore>> open(Options options, MediaGrants grants);

} // namespace nodetool::media::local
