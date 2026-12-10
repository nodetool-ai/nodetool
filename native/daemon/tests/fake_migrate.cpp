// A stand-in for nodetool-migrate in tst_daemon_lifecycle: one build fails at
// once, the other never ends. Neither opens the database.
#include <chrono>
#include <cstdio>
#include <thread>

int main() {
#if defined(NODETOOL_FAKE_MIGRATE_HANG)
    std::fprintf(stderr, "fake migrate: hanging\n");
    std::fflush(stderr);
    while (true) std::this_thread::sleep_for(std::chrono::seconds(60));
#else
    std::fprintf(stderr, "fake migrate: failing on purpose\n");
    return 1;
#endif
}
