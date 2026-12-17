cmake_minimum_required(VERSION 3.24)
project(NodeToolMediaStore LANGUAGES CXX)
if(PROJECT_IS_TOP_LEVEL)
    include(CTest)
endif()
set(CMAKE_AUTOMOC OFF)
set(CMAKE_AUTOUIC OFF)
set(CMAKE_AUTORCC OFF)

if(NOT TARGET nodetool_core)
    set(_media_store_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    add_subdirectory("${CMAKE_CURRENT_LIST_DIR}/../core" "${CMAKE_CURRENT_BINARY_DIR}/nodetool_core" EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_media_store_saved_build_testing}")
endif()

if(NOT TARGET nodetool_server_session)
    set(_media_store_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    add_subdirectory("${CMAKE_CURRENT_LIST_DIR}/../server-session" "${CMAKE_CURRENT_BINARY_DIR}/nodetool_server_session" EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_media_store_saved_build_testing}")
endif()

if(NOT TARGET nlohmann_json::nlohmann_json)
    find_package(nlohmann_json QUIET)
    if(NOT nlohmann_json_FOUND)
        include(FetchContent)
        FetchContent_Declare(nlohmann_json
            URL https://github.com/nlohmann/json/releases/download/v3.11.3/json.tar.xz
            URL_HASH SHA256=d6c65aca6b1ed68e7a182f4757257b107ae403032760ed6ef121c9d55e81757d
            EXCLUDE_FROM_ALL)
        FetchContent_MakeAvailable(nlohmann_json)
    endif()
endif()

# Media-store library: 100% Qt-free.
# Owns MediaStore, MediaLease, ByteReader, MediaGrants, Cache, Partial, RangeScheduler,
# local-file store, fake store, transport-agnostic RangeFetcher, and the nodetool_server_session remote store.
add_library(nodetool_media_store STATIC
    src/media.cpp
    src/cache.cpp
    src/partial.cpp
    src/local.cpp
    src/fake.cpp
    src/range_fetcher.cpp
    src/remote_store.cpp
)
target_include_directories(nodetool_media_store PUBLIC include)
if(UNIX)
    target_compile_definitions(nodetool_media_store PRIVATE _FILE_OFFSET_BITS=64)
endif()
target_compile_features(nodetool_media_store PUBLIC cxx_std_20)
target_link_libraries(nodetool_media_store
    PUBLIC nodetool_core nodetool_server_session
    PRIVATE nlohmann_json::nlohmann_json
)
if(NOT MSVC)
    target_compile_options(nodetool_media_store PRIVATE -Wall -Wextra)
endif()

# Compatibility alias for callers that previously linked the split remote target.
add_library(nodetool_media_store_remote ALIAS nodetool_media_store)

if(BUILD_TESTING)
    add_executable(tst_media_store tests/tst_media_store.cpp)
    target_link_libraries(tst_media_store PRIVATE nodetool_media_store)
    add_test(NAME media_store COMMAND tst_media_store)
    foreach(operation IN ITEMS open read)
        add_test(NAME media_store_wrong_thread_${operation} COMMAND tst_media_store ${operation})
    endforeach()
    foreach(role IN ITEMS Ui Render Realtime HostLane)
        add_test(NAME media_store_fake_wrong_thread_${role} COMMAND tst_media_store fake-${role})
    endforeach()

    add_executable(tst_cache tests/tst_cache.cpp)
    target_link_libraries(tst_cache PRIVATE nodetool_media_store)
    foreach(case IN ITEMS layout cancel signout recovery cross-cache lru publish-lock failed-part evict-concurrent)
        add_test(NAME media_cache_${case} COMMAND tst_cache ${case})
        set_tests_properties(media_cache_${case} PROPERTIES TIMEOUT 20)
    endforeach()

    add_executable(tst_partial tests/tst_partial.cpp)
    target_link_libraries(tst_partial PRIVATE nodetool_media_store)
    foreach(case IN ITEMS replace no-validator weak-validator ignores-range short-body signed-same signed-changed signed-refused crash stop promote t5a-faststart t5a-trailing t5b t5c t11
        work-lane prefetch priority cache-ranged cache-stop cache-signout
        unknown-length-sequential promote-failure recovered-and-empty-complete cache-ranged-budget-pin)
        add_test(NAME media_partial_${case} COMMAND tst_partial ${case})
        set_tests_properties(media_partial_${case} PROPERTIES TIMEOUT 60)
    endforeach()

    add_executable(tst_remote_media_store tests/tst_remote_media_store.cpp)
    target_link_libraries(tst_remote_media_store PRIVATE nodetool_media_store nlohmann_json::nlohmann_json)
    if(WIN32)
        target_link_libraries(tst_remote_media_store PRIVATE ws2_32)
    endif()
    if(NOT MSVC)
        target_compile_options(tst_remote_media_store PRIVATE -Wall -Wextra)
    endif()
    foreach(case IN ITEMS grants file workspace-file file-alias file-missing grant-batch transient reprove shed disk-errors errors batch
        forwarded different forged replay project linked proxy symlink swapped truncated wrong-size failed dedup
        cancel shutdown request-stop-read wait shutdown-wait request-stop-wait refresh-background refresh variants
        signout retry progress net-closed net-watcher shared-lane refresh-single-worker range-refresh-revision-changed range-unframed-unknown metadata-size-cap
        loopback-transfer loopback-proxy loopback-cancel loopback-shutdown loopback-priority loopback-unframed loopback-chunked loopback-signout
        loopback-inactivity-timeout
        loopback-range-replace loopback-range-no-validator loopback-range-ignores-range loopback-range-short-body
        loopback-range-expired loopback-range-host loopback-range-stop loopback-range-signout)
        add_test(NAME media_remote_${case} COMMAND tst_remote_media_store ${case})
        set_tests_properties(media_remote_${case} PROPERTIES TIMEOUT 60)
    endforeach()
endif()
