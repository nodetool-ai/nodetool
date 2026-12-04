cmake_minimum_required(VERSION 3.28)
project(NodeToolRows LANGUAGES C CXX)
if(PROJECT_IS_TOP_LEVEL)
    include(CTest)
endif()
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC OFF)
set(CMAKE_AUTOUIC OFF)
set(CMAKE_AUTORCC OFF)

option(NODETOOL_ROWS_BUILD_LOCAL "Build local QuickJS guest backend for nodetool_rows" ON)
option(NODETOOL_ROWS_BUILD_SERVER "Build server tRPC backend for nodetool_rows" ON)

if(NOT TARGET nodetool_core)
    add_subdirectory(../core core)
endif()
find_package(Threads REQUIRED)

# Core abstract Rows interface and domain types. Qt-free, QuickJS-free, JSON-free.
add_library(nodetool_rows STATIC src/rows.cpp)
target_include_directories(nodetool_rows PUBLIC include)
target_compile_features(nodetool_rows PUBLIC cxx_std_20)
target_link_libraries(nodetool_rows PUBLIC nodetool_core)
if(NOT MSVC)
    target_compile_options(nodetool_rows PRIVATE -Wall -Wextra)
endif()

# Fake scripted implementation. Qt-free, QuickJS-free, JSON-free.
add_library(nodetool_rows_fake STATIC src/fake.cpp)
target_include_directories(nodetool_rows_fake PUBLIC include)
target_link_libraries(nodetool_rows_fake PUBLIC nodetool_rows)
if(NOT MSVC)
    target_compile_options(nodetool_rows_fake PRIVATE -Wall -Wextra)
endif()

# Local QuickJS guest implementation. Qt-free.
if(NODETOOL_ROWS_BUILD_LOCAL)
    if(NOT TARGET nodetool_graph_runner)
        add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../graph-runner
            ${CMAKE_CURRENT_BINARY_DIR}/graph-runner EXCLUDE_FROM_ALL)
    endif()
    add_library(nodetool_rows_local STATIC src/local.cpp)
    target_include_directories(nodetool_rows_local PUBLIC include PRIVATE src)
    target_link_libraries(nodetool_rows_local
        PUBLIC nodetool_rows
        PRIVATE nodetool_graph_runner gr_sqlite nlohmann_json::nlohmann_json Threads::Threads)
    if(NOT MSVC)
        target_compile_options(nodetool_rows_local PRIVATE -Wall -Wextra)
    endif()

    find_program(NODETOOL_ROWS_NODE node REQUIRED)
    set(NODETOOL_ROWS_MODULE_DIR "${CMAKE_CURRENT_BINARY_DIR}/modules")
    file(GLOB_RECURSE ROWS_MODULE_INPUTS CONFIGURE_DEPENDS
        ${CMAKE_CURRENT_LIST_DIR}/../../packages/document-services/dist/reads/*.js
        ${CMAKE_CURRENT_LIST_DIR}/../../packages/models/dist/*.js
        ${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/module-build.mjs
        ${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/host-modules.mjs
        ${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/module-contract.mjs
        ${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/module-contract-build.mjs
        ${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/contract-analysis.mjs
        ${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/text-encoding-banner.mjs
        ${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/host/*.mjs
        ${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/host/*.cjs
        ${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/shims/*.mjs
        ${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/shims/*.cjs
        ${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/modules/*.mjs
        ${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/modules/*.json)
    add_executable(rows_compile_module tests/compile_module.cpp)
    target_link_libraries(rows_compile_module PRIVATE nodetool_graph_runner)
    add_custom_command(
        OUTPUT "${NODETOOL_ROWS_MODULE_DIR}/reads.bin" "${NODETOOL_ROWS_MODULE_DIR}/reads.manifest.json"
        COMMAND "${NODETOOL_ROWS_NODE}" "${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/modules/reads/build.mjs"
                "${NODETOOL_ROWS_MODULE_DIR}" "$<TARGET_FILE:rows_compile_module>"
        DEPENDS ${ROWS_MODULE_INPUTS} rows_compile_module
        VERBATIM)
    add_custom_target(rows_read_module_bundle DEPENDS "${NODETOOL_ROWS_MODULE_DIR}/reads.bin")
endif()

# Server tRPC implementation backed by nodetool_net and nlohmann::json. Qt-free.
if(NODETOOL_ROWS_BUILD_SERVER)
    if(NOT TARGET nodetool_net)
        set(_rows_saved_build_testing "${BUILD_TESTING}")
        set(BUILD_TESTING OFF)
        add_subdirectory(../net net EXCLUDE_FROM_ALL)
        set(BUILD_TESTING "${_rows_saved_build_testing}")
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
    add_library(nodetool_rows_server STATIC src/server.cpp src/transport.cpp)
    target_include_directories(nodetool_rows_server PUBLIC include PRIVATE src)
    target_link_libraries(nodetool_rows_server
        PUBLIC nodetool_rows
        PRIVATE nodetool_net nlohmann_json::nlohmann_json Threads::Threads)
    if(NOT MSVC)
        target_compile_options(nodetool_rows_server PRIVATE -Wall -Wextra)
    endif()
endif()

if(BUILD_TESTING)
    add_executable(tst_rows_fake tests/tst_rows_fake.cpp)
    target_link_libraries(tst_rows_fake PRIVATE nodetool_rows_fake)
    foreach(case IN ITEMS get getmany list listpage document grants watch shutdown)
        add_test(NAME rows_fake_${case} COMMAND tst_rows_fake ${case})
        set_tests_properties(rows_fake_${case} PROPERTIES TIMEOUT 20)
    endforeach()

    if(NODETOOL_ROWS_BUILD_LOCAL)
        add_executable(tst_rows_local tests/tst_rows_local.cpp)
        add_dependencies(tst_rows_local rows_read_module_bundle)
        target_compile_definitions(tst_rows_local PRIVATE
            NODETOOL_ROWS_MODULE_DIR="${NODETOOL_ROWS_MODULE_DIR}"
            NODETOOL_READ_FIXTURE_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/tests/make-read-fixture.mjs"
            NODETOOL_NODE_EXECUTABLE="${NODETOOL_ROWS_NODE}")
        target_link_libraries(tst_rows_local
            PRIVATE nodetool_rows_local nodetool_graph_runner gr_sqlite nlohmann_json::nlohmann_json)
        foreach(case IN ITEMS loose listpage cancel shutdown grants)
            add_test(NAME rows_local_${case} COMMAND tst_rows_local ${case})
            set_tests_properties(rows_local_${case} PROPERTIES TIMEOUT 120)
        endforeach()
    endif()

    if(NODETOOL_ROWS_BUILD_SERVER)
        add_executable(tst_rows_server_loopback tests/tst_rows_server_loopback.cpp)
        target_link_libraries(tst_rows_server_loopback
            PRIVATE nodetool_rows_server nlohmann_json::nlohmann_json Threads::Threads)
        if(WIN32)
            target_link_libraries(tst_rows_server_loopback PRIVATE ws2_32)
        endif()
        if(NOT MSVC)
            target_compile_options(tst_rows_server_loopback PRIVATE -Wall -Wextra)
        endif()
        foreach(case IN ITEMS get getmany list listpage document grants errors transport shutdown)
            add_test(NAME rows_server_loopback_${case} COMMAND tst_rows_server_loopback ${case})
            set_tests_properties(rows_server_loopback_${case} PROPERTIES LABELS loopback TIMEOUT 30)
        endforeach()
    endif()
endif()
