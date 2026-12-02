cmake_minimum_required(VERSION 3.28)
project(NodeToolHost LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC ON)

include(CTest)

find_package(Qt6 6.12 REQUIRED COMPONENTS Core Qml Quick Network WebSockets)
if(BUILD_TESTING)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Test)
endif()
qt_standard_project_setup(REQUIRES 6.12)

if(NOT TARGET nodetool_graph_runner)
    add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../graph-runner
        ${CMAKE_CURRENT_BINARY_DIR}/graph-runner EXCLUDE_FROM_ALL)
endif()

qt_add_library(nodetool_host STATIC)
qt_add_qml_module(nodetool_host
    URI NodeTool.Host
    RESOURCE_PREFIX /qt/qml
    OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/NodeTool/Host
    SOURCES
        include/nodetool/host.h
        src/HostApi.cpp
        src/HostCallResult.h src/HostCallResult.cpp
        src/HostClient.h src/HostClient.cpp
        src/HostDbModel.h src/HostDbModel.cpp
        src/HostQmlSingleton.h src/HostQmlSingleton.cpp
        src/RemoteHostTransport.h src/RemoteHostTransport.cpp)

target_include_directories(nodetool_host PUBLIC include src)
target_link_libraries(nodetool_host
    PUBLIC nodetool_graph_runner Qt6::Core Qt6::Qml Qt6::Quick Qt6::Network Qt6::WebSockets
    PRIVATE gr_sqlite nlohmann_json::nlohmann_json)

if(MSVC)
    target_compile_options(nodetool_host PRIVATE /W4)
else()
    target_compile_options(nodetool_host PRIVATE -Wall -Wextra)
endif()

if(BUILD_TESTING)
    find_program(HOST_NODE_EXECUTABLE node REQUIRED)
    set(NODETOOL_HOST_GUEST_BUNDLE "${CMAKE_CURRENT_BINARY_DIR}/guest-core.js"
        CACHE FILEPATH "Guest bundle the NodeTool.Host tests load")

    if(NODETOOL_HOST_GUEST_BUNDLE STREQUAL "${CMAKE_CURRENT_BINARY_DIR}/guest-core.js")
        add_custom_command(
            OUTPUT "${NODETOOL_HOST_GUEST_BUNDLE}"
            COMMAND "${HOST_NODE_EXECUTABLE}"
                    "${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/build.mjs"
                    "${NODETOOL_HOST_GUEST_BUNDLE}"
                    --profile core
            DEPENDS
                    "${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/entry.mjs"
                    "${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/host/context.mjs"
                    "${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/host/models.mjs"
                    "${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/host/output.mjs"
            VERBATIM)
        add_custom_target(host_guest_bundle DEPENDS "${NODETOOL_HOST_GUEST_BUNDLE}")
    endif()

    set(NODETOOL_HOST_SERVER_ENTRY "${CMAKE_CURRENT_LIST_DIR}/../../packages/websocket/dist/server.js"
        CACHE FILEPATH "NodeTool Fastify server entry point for remote Host tests")

    qt_add_executable(host-tests tests/tst_host.cpp)
    if(TARGET host_guest_bundle)
        add_dependencies(host-tests host_guest_bundle)
    endif()
    target_compile_definitions(host-tests PRIVATE
        NODETOOL_HOST_GUEST_BUNDLE="${NODETOOL_HOST_GUEST_BUNDLE}"
        NODETOOL_HOST_SERVER_ENTRY="${NODETOOL_HOST_SERVER_ENTRY}"
        NODETOOL_HOST_NODE_EXECUTABLE="${HOST_NODE_EXECUTABLE}")
    target_link_libraries(host-tests PRIVATE
        nodetool_host nodetool_hostplugin nodetool_graph_runner gr_sqlite
        Qt6::Test Qt6::Quick Qt6::Qml Qt6::Network Qt6::WebSockets)
    nodetool_stage_graph_runner_runtime(host-tests)

    add_test(NAME host-tests COMMAND host-tests)
    set_tests_properties(host-tests PROPERTIES
        ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software"
        TIMEOUT 180)
endif()
