#!/bin/sh
# Compiles host_r1.cpp against a built graph runner, and the bundles.
#   build.sh <graph-runner source dir> <graph-runner build dir> <out dir>
# The build dir is read only. Its archives must match the sources.
set -eu
SRC=$1 BUILD=$2 OUT=$3
HERE=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$OUT"
clang++ -O3 -DNDEBUG -std=gnu++20 -arch arm64 -I"$SRC/src" -I"$SRC/include" -I"$SRC/../jobs/include" \
  -I"$BUILD/_deps/nlohmann_json-src/include" -I"$BUILD/_deps/quickjs-src" -c "$HERE/host_r1.cpp" -o "$OUT/host_r1.o"
# The link line of gr_models_tests, with this object and absolute paths.
LINK=$(sed -e "s#CMakeFiles/gr_models_tests.dir/unittests/models.cpp.o#$OUT/host_r1.o#" -e "s#-o gr_models_tests#-o $OUT/host-r1#" "$BUILD/CMakeFiles/gr_models_tests.dir/link.txt")
(cd "$BUILD" && sh -c "$LINK")
