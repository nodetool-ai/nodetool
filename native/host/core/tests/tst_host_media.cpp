#include "nodetool/host/media.h"

#include <array>
#include <barrier>
#include <chrono>
#include <fstream>
#include <future>
#include <iostream>
#include <random>
#include <stdexcept>
#include <thread>

#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#endif

using namespace nodetool::host;
using namespace std::chrono_literals;
namespace fs = std::filesystem;
namespace {
void require(bool ok, const char* message) {
    if (!ok) throw std::runtime_error(message);
}

struct Directory {
    fs::path path = fs::temp_directory_path() / ("host-media-" + std::to_string(std::random_device{}()));
    Directory() { require(fs::create_directory(path), "cannot create scratch folder"); }
    Directory(const Directory&) = delete;
    Directory& operator=(const Directory&) = delete;
    ~Directory() { std::error_code ec; fs::remove_all(path, ec); }
};

void replacement(const fs::path& path) {
    const auto fresh = path.parent_path() / "replacement";
    std::ofstream(path, std::ios::binary) << "old!";
    auto old = MediaLease::openLocal(path).value();
    auto reader = old.clone().openReader();
    std::ofstream(fresh, std::ios::binary) << "new!";
#ifdef _WIN32
    require(MoveFileExW(fresh.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING), "replace open file");
#else
    fs::rename(fresh, path);
#endif
    auto current = MediaLease::openLocal(path).value();
    require(current.cacheKey() != old.cacheKey(), "replacement reused cache key");
    auto currentReader = current.openReader();
    old = std::move(current);
    // The empty state is part of the moved-from lease contract.
    // NOLINTNEXTLINE(bugprone-use-after-move,clang-analyzer-cplusplus.Move)
    require(!current.openReader() && current.size() == 0 && current.cacheKey().empty(), "moved lease retained a file");
    std::array<char, 4> bytes{};
    auto into = std::as_writable_bytes(std::span(bytes));
    require(reader->read(0, into).value() == 4 && std::string_view(bytes.data(), 4) == "old!", "lost old descriptor");
    require(currentReader->read(0, into).value() == 4 && std::string_view(bytes.data(), 4) == "new!", "wrong replacement bytes");
    require(reader->read(1, into).value() == 3 && bytes[0] == 'l', "wrong positional read");
    require(reader->read(4, into).value() == 0, "missing EOF");
}

void independentReaders(const fs::path& path) {
    auto lease = MediaLease::openLocal(path).value();
    std::barrier start(2);
    auto checkByte = [&](std::unique_ptr<ByteReader> reader, std::uint64_t offset, char expected) {
        std::array<char, 1> byte{};
        std::stop_source stop;
        start.arrive_and_wait();
        for (int i = 0; i < 128; ++i) {
            auto n = reader->read(offset, std::as_writable_bytes(std::span(byte)), stop.get_token());
            if (!n || n.value() != 1 || byte[0] != expected) return false;
        }
        return true;
    };
    auto first = std::async(std::launch::async, checkByte, lease.openReader(), 0, 'n');
    require(checkByte(lease.openReader(), 2, 'w') && first.get(), "readers shared a file position");
}

void teardown(const fs::path& path, bool preStopped) {
    std::stop_source stop;
    std::promise<void> running;
    std::promise<bool> finished;
    std::promise<void> release;
    auto released = release.get_future();
    auto done = finished.get_future();
    auto ready = running.get_future();
    auto reader = MediaLease::openLocal(path, stop.get_token()).value().openReader();
    std::jthread worker([reader = std::move(reader), token = stop.get_token(), preStopped, &running, &finished, &released]() mutable {
        std::array<std::byte, 4> bytes{};
        bool first = true;
        const auto limit = std::chrono::steady_clock::now() + 2s;
        while (std::chrono::steady_clock::now() < limit) {
            auto result = reader->read(0, bytes, token);
            if (!result) {
                reader.reset();
                finished.set_value(result.error().code == Errc::Cancelled);
                return;
            }
            if (first) {
                first = false;
                running.set_value();
                if (preStopped) released.wait();
            }
        }
        finished.set_value(false);
    });
    const bool started = ready.wait_for(1s) == std::future_status::ready;
    if (preStopped) stop.request_stop();
    const auto start = std::chrono::steady_clock::now();
    if (!preStopped) stop.request_stop();
    release.set_value();
    require(started, "worker did not start");
    require(done.wait_until(start + 100ms) == std::future_status::ready, "reader exceeded stalled-decoder grace");
    require(done.get(), "stop did not cancel read");
    const auto elapsed = std::chrono::steady_clock::now() - start;
    require(elapsed < 100ms, "stop and destruction exceeded 100 ms");
    std::cout << (preStopped ? "stopped" : "active") << " reader teardown: "
              << std::chrono::duration_cast<std::chrono::microseconds>(elapsed).count() << " us\n";
}
} // namespace

int main() {
    try {
        Directory dir;
        const auto path = dir.path / "asset";
        require(!MediaLease::openLocal(path), "opened missing file");
        require(MediaLease::openLocal(dir.path).error().code == Errc::Invalid, "directory error");
        replacement(path);
        independentReaders(path);
        teardown(path, false);
        teardown(path, true);
        auto reader = MediaLease::openLocal(path).value().openReader();
        std::array<std::byte, 1> byte{};
        for (auto role : {ThreadRole::Ui, ThreadRole::Render, ThreadRole::Realtime, ThreadRole::HostLane}) {
            setThreadRole(role);
            auto open = MediaLease::openLocal(path);
            require(!open && open.error().code == Errc::WrongThread, "wrong thread opened file");
            const auto read = reader->read(0, byte);
            require(!read && read.error().code == Errc::WrongThread, "wrong thread accepted");
        }
        setThreadRole(ThreadRole::Worker);
        auto active = MediaLease::openLocal(path).value().openReader();
        fs::resize_file(path, 0);
        auto shortened = active->read(0, byte);
        require(!shortened && shortened.error().code == Errc::Conflict, "truncation reported clean EOF");
        std::cout << "PASS replacement, positional reads, lifetime, active and stopped teardown\n";
    } catch (const std::exception& e) {
        std::cerr << "FAIL " << e.what() << '\n';
        return 1;
    }
}
