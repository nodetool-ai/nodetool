#include "daemon.h"

#include <iostream>
#include <string>
#include <vector>

// nodetool-daemon: serve, call, watch, status, stop (daemon.md sections 6 and 12).
int main(int argc, char** argv) try {
    using namespace nodetool::daemon::server;
    const std::vector<std::string> all(argv + (argc > 0 ? 1 : 0), argv + argc);
    if (all.empty()) {
        std::cerr << "usage: nodetool-daemon serve|call|watch|status|stop --database <path> [flags]\n";
        return 2;
    }
    const std::span<const std::string> rest(all.data() + 1, all.size() - 1);
    const std::string& command = all.front();
    if (command == "serve") {
        auto options = parseServeArgs(rest);
        if (!options) {
            std::cerr << "nodetool-daemon: " << options.error().message << '\n';
            return 2;
        }
        return serve(std::move(options).value());
    }
    if (command == "call") return runCall(rest);
    if (command == "watch") return runWatch(rest);
    if (command == "status") return runStatus(rest);
    if (command == "stop") return runStop(rest);
    std::cerr << "nodetool-daemon: unknown command " << command << '\n';
    return 2;
} catch (...) {
    return 70;
}
