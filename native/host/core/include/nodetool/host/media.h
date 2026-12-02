#pragma once

#include "result.h"

#include <filesystem>
#include <memory>
#include <span>
#include <stop_token>
#include <string_view>

namespace nodetool::host {

struct OpenFile;

// One reading thread. The caller may request stop from another thread.
class ByteReader {
public:
    ByteReader() = default;
    ByteReader(const ByteReader&) = delete;
    ByteReader& operator=(const ByteReader&) = delete;
    virtual ~ByteReader() = default;
    virtual std::uint64_t size() const noexcept = 0;
    virtual Result<std::size_t> read(std::uint64_t offset, std::span<std::byte> into,
                                     std::stop_token stop = {}) = 0;
};

// One owning thread per lease. Clones and readers independently pin the open descriptor.
class MediaLease {
public:
    static Result<MediaLease> openLocal(const std::filesystem::path& path, std::stop_token stop = {});
    ~MediaLease() = default;
    MediaLease(const MediaLease&) = delete;
    MediaLease& operator=(const MediaLease&) = delete;
    MediaLease(MediaLease&&) noexcept = default;
    MediaLease& operator=(MediaLease&&) noexcept = default;
    MediaLease clone() const { return MediaLease(m_file); }
    std::uint64_t size() const noexcept;
    std::string_view cacheKey() const noexcept;
    std::string filenameHint() const;
    std::unique_ptr<ByteReader> openReader() const;

private:
    explicit MediaLease(std::shared_ptr<const OpenFile> file) : m_file(std::move(file)) {}
    std::shared_ptr<const OpenFile> m_file;
};

} // namespace nodetool::host
