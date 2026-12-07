# The MCP server of a native app: the protocol core, the execute_code runner
# on gr_js, and the local endpoint with its stdio relay. Qt-free. A host app
# adds this directory after the graph runner's base libraries and the daemon
# client, so gr_js, nlohmann_json and nodetool_daemon_client are targets.
if(TARGET nodetool_mcp)
    return()
endif()
find_package(Threads REQUIRED)
if(NOT TARGET gr_js OR NOT TARGET nlohmann_json::nlohmann_json)
    include(${CMAKE_CURRENT_LIST_DIR}/../graph-runner/cmake/base-libs.cmake)
endif()

# JSON-RPC sessions, tools/list, tools/call, resources, and the command catalog.
add_library(nodetool_mcp STATIC src/server.cpp src/commands.cpp)
target_include_directories(nodetool_mcp PUBLIC include)
target_compile_features(nodetool_mcp PUBLIC cxx_std_20)
target_link_libraries(nodetool_mcp PUBLIC nlohmann_json::nlohmann_json)

# execute_code: a fresh QuickJS context for each call on a worker thread.
add_library(nodetool_mcp_code STATIC src/code.cpp)
target_link_libraries(nodetool_mcp_code PUBLIC nodetool_mcp PRIVATE gr_js Threads::Threads)

# The same-user endpoints, the app records and the stdio relay, on the
# daemon's transport, and nodetool-mcp-relay, the helper an MCP client starts.
if(TARGET nodetool_daemon_client)
    set(_mcp_local_sources src/local.cpp src/relay.cpp)
    if(TARGET nodetool_net)
        list(APPEND _mcp_local_sources src/sidecar.cpp)
    endif()
    add_library(nodetool_mcp_local STATIC ${_mcp_local_sources})
    target_link_libraries(nodetool_mcp_local PUBLIC nodetool_mcp nodetool_daemon_client PRIVATE Threads::Threads)
    if(TARGET nodetool_net)
        target_link_libraries(nodetool_mcp_local PRIVATE nodetool_net)
        target_compile_definitions(nodetool_mcp_local PUBLIC NODETOOL_MCP_HAS_SIDECAR=1)
        if(WIN32)
            target_link_libraries(nodetool_mcp_local PRIVATE ws2_32 bcrypt)
        endif()
    endif()
    add_executable(nodetool-mcp-relay src/relay_main.cpp)
    target_link_libraries(nodetool-mcp-relay PRIVATE nodetool_mcp_local)
    target_compile_definitions(nodetool-mcp-relay PRIVATE NODETOOL_MCP_VERSION="${PROJECT_VERSION}")
    set_target_properties(nodetool-mcp-relay PROPERTIES MACOSX_BUNDLE FALSE)
endif()

# Builds nodetool-mcp-relay with `target` and puts it beside that executable.
# The macOS package copies it into Contents/Helpers, as it does the daemon.
function(nodetool_mcp_ship_relay target)
    if(NOT TARGET nodetool-mcp-relay)
        return()
    endif()
    get_target_property(_ship_dir ${target} RUNTIME_OUTPUT_DIRECTORY)
    if(NOT _ship_dir)
        get_target_property(_ship_dir ${target} BINARY_DIR)
    endif()
    set_target_properties(nodetool-mcp-relay PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${_ship_dir}")
    add_dependencies(${target} nodetool-mcp-relay)
endfunction()

if(NOT MSVC)
    foreach(_mcp_target nodetool_mcp nodetool_mcp_code nodetool_mcp_local nodetool-mcp-relay)
        if(TARGET ${_mcp_target})
            target_compile_options(${_mcp_target} PRIVATE -Wall -Wextra)
        endif()
    endforeach()
endif()

if(BUILD_TESTING)
    add_executable(tst_mcp_core tests/tst_mcp_core.cpp)
    target_link_libraries(tst_mcp_core PRIVATE nodetool_mcp)
    add_test(NAME tst_mcp_core COMMAND tst_mcp_core)

    add_executable(tst_mcp_code tests/tst_mcp_code.cpp)
    target_link_libraries(tst_mcp_code PRIVATE nodetool_mcp_code Threads::Threads)
    add_test(NAME tst_mcp_code COMMAND tst_mcp_code)

    if(TARGET nodetool_mcp_local)
        add_executable(tst_mcp_relay tests/tst_mcp_relay.cpp)
        target_link_libraries(tst_mcp_relay PRIVATE nodetool_mcp_code nodetool_mcp_local Threads::Threads)
        add_test(NAME tst_mcp_relay COMMAND tst_mcp_relay)
    endif()
endif()
