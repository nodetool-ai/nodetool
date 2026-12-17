# The libraries of the graph runner that a program links without the kernel:
# QuickJS (qjs) and its engine wrapper gr_js, SQLite (gr_sqlite) and the image
# adapter gr_host_image on libvips. Included from CMakeLists.txt. A project that
# needs only these, such as native/datastore for nodetool-migrate and the
# daemon, includes this file on its own, and then configures no kernel, GPU,
# media, ICU or Wasmtime dependency.
#
# The file can be included more than once in one build. Each target is defined
# by the first include. The package lookups run at every include, because
# their variables and imported targets belong to the including directory.
set(_gr_base_root ${CMAKE_CURRENT_LIST_DIR}/..)

include(FetchContent)

# QuickJS-ng v0.18.0, pinned by commit. Always a static library, so a host
# that enables BUILD_SHARED_LIBS still ships without a separate libqjs.
set(BUILD_SHARED_LIBS OFF)
# QuickJS-ng's option(BUILD_SHARED_LIBS) keeps that normal variable only
# under CMP0077 NEW, and warns under the old policy.
set(CMAKE_POLICY_DEFAULT_CMP0077 NEW)
set(QJS_ENABLE_INSTALL OFF CACHE BOOL "" FORCE)
set(QJS_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
FetchContent_Declare(quickjs
  GIT_REPOSITORY https://github.com/quickjs-ng/quickjs.git
  GIT_TAG d7215b0ad3fc2c562e8317fd9bca058fd4863804
  EXCLUDE_FROM_ALL)

FetchContent_Declare(nlohmann_json
  URL https://github.com/nlohmann/json/releases/download/v3.11.3/json.tar.xz
  URL_HASH SHA256=d6c65aca6b1ed68e7a182f4757257b107ae403032760ed6ef121c9d55e81757d
  EXCLUDE_FROM_ALL)

# SQLite 3.53.2, the version better-sqlite3 12.11.1 bundles, and the
# sqlite-vec 0.1.9 extension, the version the sqlite-vec npm package ships.
# Both compile into the runner (src/host/sqlite.cpp), so node code that uses
# better-sqlite3 and sqlite-vec runs on the same engine as on the server.
FetchContent_Declare(sqlite_amalgamation
  URL https://www.sqlite.org/2026/sqlite-amalgamation-3530200.zip
  URL_HASH SHA256=8a310d0a16c7a90cacd4c884e70faa51c902afed2a89f63aaa0126ab83558a32
  EXCLUDE_FROM_ALL)
FetchContent_Declare(sqlite_vec
  URL https://github.com/asg017/sqlite-vec/releases/download/v0.1.9/sqlite-vec-0.1.9-amalgamation.tar.gz
  URL_HASH SHA256=3acd67cb4aff080c7050926fd3cf8227905fe5b7ee3829d8ee5024ab1283cf61
  EXCLUDE_FROM_ALL)

# stb_image and stb_image_write decode and encode images on the host. They
# are pinned by commit and checksum.
FetchContent_Declare(stb
  URL https://github.com/nothings/stb/archive/d14d46f6b44456eb88beac58cba833a4135d4c89.tar.gz
  URL_HASH SHA256=1b59a668a789a28a8fd4e01ff1413eec7eaeb28688bafdc66ec7068f4e7095e1
  EXCLUDE_FROM_ALL)

# A parent project that already declared the JSON library shares its target.
if(TARGET nlohmann_json::nlohmann_json)
  FetchContent_MakeAvailable(quickjs sqlite_amalgamation sqlite_vec stb)
else()
  FetchContent_MakeAvailable(quickjs nlohmann_json sqlite_amalgamation sqlite_vec stb)
endif()

if(NOT TARGET gr_sqlite)
  # QuickJS-ng casts js_realloc to DynBufReallocFunc*. The cast is safe on every
  # supported ABI, but Clang's -fsanitize=function aborts on the call. The check
  # stays on for the project's own code.
  if(CMAKE_C_COMPILER_ID MATCHES "Clang")
    target_compile_options(qjs PRIVATE -fno-sanitize=function)
  endif()

  # SQLite with better-sqlite3's compile options (deps/defines.gypi), so
  # queries behave as on the server, minus its SQLITE_OMIT_* options, which the
  # amalgamation does not support. Extension loading is compiled out: the only
  # extension a guest can load is the built-in sqlite-vec.
  add_library(gr_sqlite STATIC
    ${sqlite_amalgamation_SOURCE_DIR}/sqlite3.c
    ${sqlite_vec_SOURCE_DIR}/sqlite-vec.c)
  target_include_directories(gr_sqlite PUBLIC
    ${sqlite_amalgamation_SOURCE_DIR} ${sqlite_vec_SOURCE_DIR})
  target_compile_definitions(gr_sqlite PUBLIC SQLITE_CORE SQLITE_VEC_STATIC)
  target_compile_definitions(gr_sqlite PRIVATE
    HAVE_USLEEP=1
    SQLITE_DEFAULT_CACHE_SIZE=-16000
    SQLITE_DEFAULT_FOREIGN_KEYS=1
    SQLITE_DEFAULT_MEMSTATUS=0
    SQLITE_DEFAULT_WAL_SYNCHRONOUS=1
    SQLITE_DQS=0
    SQLITE_ENABLE_COLUMN_METADATA
    SQLITE_ENABLE_DBSTAT_VTAB
    SQLITE_ENABLE_FTS3
    SQLITE_ENABLE_FTS3_PARENTHESIS
    SQLITE_ENABLE_FTS4
    SQLITE_ENABLE_FTS5
    SQLITE_ENABLE_GEOPOLY
    SQLITE_ENABLE_MATH_FUNCTIONS
    SQLITE_ENABLE_PERCENTILE
    SQLITE_ENABLE_RTREE
    SQLITE_ENABLE_STAT4
    SQLITE_ENABLE_UPDATE_DELETE_LIMIT
    SQLITE_LIKE_DOESNT_MATCH_BLOBS
    SQLITE_OMIT_LOAD_EXTENSION
    SQLITE_SOUNDEX
    SQLITE_THREADSAFE=2
    SQLITE_TRACE_SIZE_LIMIT=32
    SQLITE_USE_URI=0)
  set_target_properties(gr_sqlite PROPERTIES POSITION_INDEPENDENT_CODE ON)
  if(NOT MSVC)
    # Third-party C: keep its warnings out of the runner's build output.
    target_compile_options(gr_sqlite PRIVATE -w)
  endif()
endif()

# Engine-neutral interface plus the QuickJS backend. Only this target sees
# QuickJS headers.
if(NOT TARGET gr_js)
  add_library(gr_js STATIC ${_gr_base_root}/src/js/quickjs_engine.cpp)
  target_include_directories(gr_js PUBLIC ${_gr_base_root}/src)
  target_link_libraries(gr_js PRIVATE qjs)
endif()

# The image host capability (src/host/image.cpp) on stb, and the libvips
# adapter (cmake/host-image-vips.cmake). An includer that links no image
# library, such as native/datastore for the daemon and nodetool-migrate, sets
# GR_BASE_LIBS_NO_IMAGE so its configure needs no libvips or libwebp. The
# target is then not defined, and the next include that wants it defines it
# with the libvips adapter.
if(GR_BASE_LIBS_NO_IMAGE)
  return()
endif()
find_package(ZLIB QUIET)
if(NOT TARGET gr_host_image)
  add_library(gr_host_image STATIC ${_gr_base_root}/src/host/image.cpp)
  target_include_directories(gr_host_image PUBLIC ${_gr_base_root}/src ${_gr_base_root}/include)
  target_include_directories(gr_host_image SYSTEM PRIVATE ${stb_SOURCE_DIR})
  target_link_libraries(gr_host_image PUBLIC nlohmann_json::nlohmann_json)
  if(ZLIB_FOUND)
    target_compile_definitions(gr_host_image PRIVATE GR_HAVE_ZLIB)
    target_link_libraries(gr_host_image PRIVATE ZLIB::ZLIB)
  endif()
  set(_gr_host_image_new ON)
else()
  set(_gr_host_image_new OFF)
endif()
include(${CMAKE_CURRENT_LIST_DIR}/host-image-vips.cmake)
