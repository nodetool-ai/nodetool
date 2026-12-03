cmake_minimum_required(VERSION 3.28)
project(NodeToolHostProviders LANGUAGES C CXX)
if(PROJECT_IS_TOP_LEVEL)
    include(CTest)
endif()
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC OFF)

if(NOT TARGET nodetool_host_core)
    add_subdirectory(../core core)
endif()
# QuickJS-ng, nlohmann_json and the safeFetch address table (gr::host in
# src/host/http.h) come from the graph runner, pinned there.
if(NOT TARGET gr_kernel)
    add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../../graph-runner
        ${CMAKE_CURRENT_BINARY_DIR}/graph-runner EXCLUDE_FROM_ALL)
endif()
find_package(CURL REQUIRED)
find_package(Threads REQUIRED)

# The Web APIs (src/web) come from experiments/quickjs-providers/host. They
# move into native/graph-runner as one library in a later M9 step.
add_library(nodetool_host_providers STATIC
    src/providers.cpp
    src/provider_net.cpp
    src/web/web_abort.cpp
    src/web/web_crypto.cpp
    src/web/web_fetch.cpp
    src/web/web_streams.cpp
    src/web/web_text_encoding.cpp
    src/web/web_url.cpp)
target_include_directories(nodetool_host_providers PUBLIC include PRIVATE src)
target_link_libraries(nodetool_host_providers
    PUBLIC nodetool_host_core
    PRIVATE qjs gr_kernel gr_js nlohmann_json::nlohmann_json CURL::libcurl Threads::Threads)
if(NOT MSVC)
    target_compile_options(nodetool_host_providers PRIVATE -Wall -Wextra)
endif()

find_program(HOST_PROVIDERS_NODE node REQUIRED)
set(NODETOOL_PROVIDER_GUEST_BUNDLE "${CMAKE_CURRENT_BINARY_DIR}/provider-guest.js")
file(GLOB_RECURSE PROVIDER_GUEST_INPUTS CONFIGURE_DEPENDS
    ${CMAKE_CURRENT_LIST_DIR}/../../../packages/runtime/src/*.ts
    ${CMAKE_CURRENT_LIST_DIR}/../../../packages/chat/src/*.ts
    ${CMAKE_CURRENT_LIST_DIR}/../../../packages/agents/src/*.ts
    ${CMAKE_CURRENT_LIST_DIR}/guest/*.mjs)
add_custom_command(
    OUTPUT "${NODETOOL_PROVIDER_GUEST_BUNDLE}"
    COMMAND "${HOST_PROVIDERS_NODE}" "${CMAKE_CURRENT_LIST_DIR}/guest/build.mjs" "${NODETOOL_PROVIDER_GUEST_BUNDLE}"
    DEPENDS ${PROVIDER_GUEST_INPUTS}
    WORKING_DIRECTORY "${CMAKE_CURRENT_LIST_DIR}"
    VERBATIM)
add_custom_target(provider_guest_bundle DEPENDS "${NODETOOL_PROVIDER_GUEST_BUNDLE}")

if(BUILD_TESTING)
    add_executable(tst_host_providers tests/tst_host_providers.cpp)
    add_dependencies(tst_host_providers provider_guest_bundle)
    target_compile_definitions(tst_host_providers PRIVATE
        NODETOOL_PROVIDER_GUEST_BUNDLE="${NODETOOL_PROVIDER_GUEST_BUNDLE}")
    target_link_libraries(tst_host_providers PRIVATE nodetool_host_providers)
    foreach(case IN ITEMS stream tool cancel heap redirect refused models grants then agent_code agent_tool_error agent_cancel
            agent_approve agent_deny agent_approval_clock agent_approval_cancel responses web_fetch_no_key
            agent_cancel_no_call agent_cancel_sleep destroy_during_action then_destroy stats_any_thread
            concurrent_hosts net_cancel_queued check_key)
        add_test(NAME host_providers_${case} COMMAND tst_host_providers ${case})
        set_tests_properties(host_providers_${case} PROPERTIES
            TIMEOUT 60 ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    endforeach()
endif()
