cmake_minimum_required(VERSION 3.24)
project(NodeToolServerSession LANGUAGES CXX)

if(PROJECT_IS_TOP_LEVEL)
    include(CTest)
endif()

set(CMAKE_AUTOMOC OFF)
set(CMAKE_AUTOUIC OFF)
set(CMAKE_AUTORCC OFF)

if(NOT TARGET nodetool_core)
    set(_session_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    add_subdirectory("${CMAKE_CURRENT_LIST_DIR}/../core" "${CMAKE_CURRENT_BINARY_DIR}/nodetool_core" EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_session_saved_build_testing}")
endif()

if(NOT TARGET nodetool_net)
    set(_session_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    add_subdirectory("${CMAKE_CURRENT_LIST_DIR}/../net" "${CMAKE_CURRENT_BINARY_DIR}/nodetool_net" EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_session_saved_build_testing}")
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

find_package(Threads REQUIRED)

# Qt-free shared server session library: HTTP transport, pinned instance proof,
# WebSocket resource_change feed, and shared tRPC helpers.
add_library(nodetool_server_session STATIC
    src/transport.cpp
    src/identity.cpp
    src/change_feed.cpp
    src/session.cpp)

target_include_directories(nodetool_server_session PUBLIC include)
target_compile_features(nodetool_server_session PUBLIC cxx_std_20)
target_link_libraries(nodetool_server_session
    PUBLIC nodetool_core nodetool_net
    PRIVATE nlohmann_json::nlohmann_json Threads::Threads)

if(WIN32)
    target_compile_definitions(nodetool_server_session PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN)
    target_link_libraries(nodetool_server_session PRIVATE ws2_32)
endif()

if(MSVC)
    target_compile_options(nodetool_server_session PRIVATE /W4)
else()
    target_compile_options(nodetool_server_session PRIVATE -Wall -Wextra -Wpedantic)
endif()

if(BUILD_TESTING)
    add_executable(tst_server_session tests/tst_server_session.cpp)
    target_link_libraries(tst_server_session
        PRIVATE nodetool_server_session nlohmann_json::nlohmann_json Threads::Threads)
    if(WIN32)
        target_link_libraries(tst_server_session PRIVATE ws2_32)
    endif()
    if(MSVC)
        target_compile_options(tst_server_session PRIVATE /W4)
    else()
        target_compile_options(tst_server_session PRIVATE -Wall -Wextra -Wpedantic)
    endif()
    foreach(case IN ITEMS
            transport_buffered_stream
            transport_backpressure_cancel
            transport_shutdown_watcher
            transport_drain_and_size_cap
            identity_happy_wrong_drop
            identity_hardening
            feed_text_msgpack_ping
            feed_resync_reconnect
            feed_open_project
            feed_external_source
            feed_unsubscribe_shutdown
            feed_hardening
            session_shared_trpc
            session_origin_credentials
            session_extra_headers
            session_auth_revocation_cancel
            session_a4r2_loopback_and_shutdown
            session_a4r2_auth_coordinator
            transport_a4r2_sink_and_reaper
            feed_a4r2_hardening
            session_a4r3_egress_and_probe
            session_a4r3_concurrency_and_lifetime
            transport_and_feed_a4r3_hardening
            feed_ws_connect_exception_recovery
            feed_open_project_reconnect_race)
        add_test(NAME server_session_${case} COMMAND tst_server_session ${case})
        set_tests_properties(server_session_${case} PROPERTIES TIMEOUT 30)
    endforeach()
    if(CMAKE_CXX_FLAGS MATCHES "fsanitize=thread")
        set_tests_properties(
            server_session_transport_shutdown_watcher
            server_session_transport_drain_and_size_cap
            server_session_feed_text_msgpack_ping
            server_session_feed_resync_reconnect
            server_session_feed_open_project
            server_session_feed_external_source
            server_session_feed_unsubscribe_shutdown
            server_session_feed_hardening
            server_session_session_auth_revocation_cancel
            server_session_session_a4r2_loopback_and_shutdown
            server_session_session_a4r2_auth_coordinator
            server_session_transport_a4r2_sink_and_reaper
            server_session_feed_a4r2_hardening
            server_session_session_a4r3_egress_and_probe
            server_session_session_a4r3_concurrency_and_lifetime
            server_session_transport_and_feed_a4r3_hardening
            PROPERTIES
            ENVIRONMENT "TSAN_OPTIONS=ignore_noninstrumented_modules=0")
    endif()
endif()
