// The bytecode step of module-build.mjs for this build tree:
//   datastore_compile_module compile --bundle <x.js> --out <x.bin>
#include "nodetool/graph_runner.h"

#include <cstdio>
#include <exception>
#include <fstream>
#include <iterator>
#include <string>

int main(int argc, char** argv) try {
    if (argc != 6 || std::string(argv[1]) != "compile") {
        std::fprintf(stderr, "usage: datastore_compile_module compile --bundle <x.js> --out <x.bin>\n");
        return 2;
    }
    std::ifstream in(argv[3], std::ios::binary);
    const std::string source{std::istreambuf_iterator<char>(in), {}};
    if (!in.good() && !in.eof()) return 1;
    const auto bytecode = gr::compileBundle(source, argv[3]);
    std::ofstream out(argv[5], std::ios::binary);
    out.write(reinterpret_cast<const char*>(bytecode.data()), static_cast<std::streamsize>(bytecode.size()));  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): binary bytecode write
    return out.good() ? 0 : 1;
} catch (const std::exception& e) {
    std::fprintf(stderr, "datastore_compile_module: %s\n", e.what());
    return 1;
} catch (...) {
    std::fprintf(stderr, "datastore_compile_module: unknown exception\n");
    return 1;
}
