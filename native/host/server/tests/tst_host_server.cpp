#include "server_fixture.h"
int main(int argc, char** argv) {
    QCoreApplication application(argc, argv);
    try { CHECK(argc == 2); run(argv[1]); std::cout << "PASS host_server_" << argv[1] << '\n'; return 0; }
    catch (const std::exception& error) { std::cerr << "FAIL " << (argc > 1 ? argv[1] : "") << ": " << error.what() << '\n'; return 1; }
}
