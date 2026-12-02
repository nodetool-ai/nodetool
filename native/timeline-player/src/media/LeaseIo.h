#pragma once

#include <nodetool/host/media.h>
#include <optional>

struct AVIOContext;
struct AVFormatContext;

namespace nt {

// Worker-owned input. A clone keeps the demuxer hint when a decoder reopens.
struct LeasedInput {
    nodetool::host::MediaLease lease;
    std::string extension;
    LeasedInput(nodetool::host::MediaLease value, std::string suffix = {})
        : lease(std::move(value)), extension(std::move(suffix)) {}
    LeasedInput clone() const { return {lease.clone(), extension}; }
};
using MediaInput = std::variant<std::string, LeasedInput>;

// Convert a local path once on the decode worker. Existing FFmpeg protocol
// inputs retain their interruptible protocol handler and have no local revision
// for the frame cache. A local lease requires a regular file. Streams use an
// explicit protocol (such as pipe:) instead of a FIFO path.
std::optional<nodetool::host::Error> acquireLocalInput(MediaInput& input, std::stop_token stop = {});

// Demuxer thread only. The format context borrows pb until it closes.
class LeaseIo {
public:
    LeaseIo(std::unique_ptr<nodetool::host::ByteReader> reader, std::stop_token stop);
    LeaseIo(const LeaseIo&) = delete;
    LeaseIo& operator=(const LeaseIo&) = delete;
    static int openInput(AVFormatContext** format, const MediaInput& input, std::stop_token stop,
                         std::unique_ptr<LeaseIo>& io);
    AVIOContext* context() const { return m_context.get(); }

private:
    static int read(void*, uint8_t*, int);
    static int64_t seek(void*, int64_t, int);
    std::unique_ptr<nodetool::host::ByteReader> m_reader;
    std::stop_token m_stop;
    int (*m_interrupt)(void*) = nullptr;
    void* m_interruptContext = nullptr;
    int64_t m_offset = 0;
    struct AvioCloser { void operator()(AVIOContext* context) const; };
    std::unique_ptr<AVIOContext, AvioCloser> m_context;
};

} // namespace nt
