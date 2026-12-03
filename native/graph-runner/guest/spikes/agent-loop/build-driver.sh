#!/bin/sh
# Compiles driver.cpp against a built graph runner, with the link line of
# gr_fake_providers_tests.   build-driver.sh <runner src> <runner build> <out dir>
set -eu
SRC=$1 BUILD=$2 OUT=$3
HERE=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$OUT"
clang++ -O2 -DNDEBUG -DNODETOOL_GRAPH_RUNNER_GPU=1 -std=gnu++20 -I"$SRC/src" -I"$SRC/include" -I"$SRC/../jobs/include" \
  -I"$BUILD/_deps/nlohmann_json-src/include" -I"$BUILD/_deps/quickjs-src" -c "$HERE/driver.cpp" -o "$OUT/driver.o"
LINK=$(sed -e "s#CMakeFiles/gr_fake_providers_tests.dir/unittests/fake_providers.cpp.o#$OUT/driver.o#" -e "s#-o gr_fake_providers_tests#-o $OUT/agent-loop-driver#" "$BUILD/CMakeFiles/gr_fake_providers_tests.dir/link.txt")
(cd "$BUILD" && sh -c "$LINK")
