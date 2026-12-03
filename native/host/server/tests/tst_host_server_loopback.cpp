#include "server_fixture.h"
int main(int argc, char** argv) {
    QCoreApplication application(argc, argv);
    try { CHECK(argc == 2); run(argv[1], true); std::cout << "PASS host_server_loopback_" << argv[1] << "\n"; return 0; }
    catch (const std::exception& error) { std::cerr << "FAIL loopback: " << error.what() << "\n"; return 1; }
}
