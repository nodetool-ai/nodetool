cmake_minimum_required(VERSION 3.28)
project(NodeToolProviders LANGUAGES C CXX)
if(PROJECT_IS_TOP_LEVEL)
    include(CTest)
endif()
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC OFF)

set(providers_saved_build_testing ${BUILD_TESTING})
set(BUILD_TESTING OFF)
if(NOT TARGET nodetool_core)
    add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../core
        ${CMAKE_CURRENT_BINARY_DIR}/nodetool_core EXCLUDE_FROM_ALL)
endif()
if(NOT TARGET nodetool_media_store)
    add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../media-store
        ${CMAKE_CURRENT_BINARY_DIR}/nodetool_media_store EXCLUDE_FROM_ALL)
endif()
if(NOT TARGET nodetool_net)
    add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../net
        ${CMAKE_CURRENT_BINARY_DIR}/nodetool_net EXCLUDE_FROM_ALL)
endif()
# QuickJS-ng and nlohmann_json come from the graph runner, pinned there.
if(NOT TARGET gr_kernel)
    add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../graph-runner
        ${CMAKE_CURRENT_BINARY_DIR}/graph-runner EXCLUDE_FROM_ALL)
endif()
set(BUILD_TESTING ${providers_saved_build_testing})
find_package(Threads REQUIRED)

# The Web APIs (src/web) come from experiments/quickjs-providers/host. They
# move into native/graph-runner as one library in a later M9 step.
add_library(nodetool_providers STATIC
    src/providers.cpp
    src/web/web_abort.cpp
    src/web/web_crypto.cpp
    src/web/web_fetch.cpp
    src/web/web_streams.cpp
    src/web/web_text_encoding.cpp
    src/web/web_url.cpp)
target_include_directories(nodetool_providers PUBLIC include PRIVATE src)
target_link_libraries(nodetool_providers
    PUBLIC nodetool_core nodetool_media_store
    PRIVATE nodetool_net qjs gr_kernel gr_js nlohmann_json::nlohmann_json Threads::Threads)
if(NOT MSVC)
    target_compile_options(nodetool_providers PRIVATE -Wall -Wextra)
endif()

find_program(PROVIDERS_NODE node REQUIRED)
set(NODETOOL_PROVIDER_GUEST_BUNDLE "${CMAKE_CURRENT_BINARY_DIR}/provider-guest.js")
set_target_properties(nodetool_providers PROPERTIES
    NODETOOL_PROVIDER_GUEST_BUNDLE "${NODETOOL_PROVIDER_GUEST_BUNDLE}")
file(GLOB_RECURSE PROVIDER_GUEST_INPUTS CONFIGURE_DEPENDS
    ${CMAKE_CURRENT_LIST_DIR}/../../packages/runtime/src/*.ts
    ${CMAKE_CURRENT_LIST_DIR}/../../packages/chat/src/*.ts
    ${CMAKE_CURRENT_LIST_DIR}/../../packages/agents/src/*.ts
    ${CMAKE_CURRENT_LIST_DIR}/guest/*.mjs)
add_custom_command(
    OUTPUT "${NODETOOL_PROVIDER_GUEST_BUNDLE}"
    COMMAND "${PROVIDERS_NODE}" "${CMAKE_CURRENT_LIST_DIR}/guest/build.mjs" "${NODETOOL_PROVIDER_GUEST_BUNDLE}"
    DEPENDS ${PROVIDER_GUEST_INPUTS}
    WORKING_DIRECTORY "${CMAKE_CURRENT_LIST_DIR}"
    VERBATIM)
add_custom_target(provider_guest_bundle DEPENDS "${NODETOOL_PROVIDER_GUEST_BUNDLE}")

if(BUILD_TESTING)
    add_executable(tst_providers tests/tst_providers.cpp)
    add_dependencies(tst_providers provider_guest_bundle)
    target_compile_definitions(tst_providers PRIVATE
        NODETOOL_PROVIDER_GUEST_BUNDLE="${NODETOOL_PROVIDER_GUEST_BUNDLE}")
    target_include_directories(tst_providers PRIVATE src)
    target_link_libraries(tst_providers PRIVATE nodetool_providers nodetool_net qjs)
    if(WIN32)
        target_link_libraries(tst_providers PRIVATE ws2_32)
    endif()
    foreach(case IN ITEMS stream tool cancel heap redirect refused models grants then agent_code agent_tool_error agent_cancel
            agent_approve agent_deny agent_approval_clock agent_approval_cancel responses web_fetch_no_key
            agent_cancel_no_call agent_cancel_sleep destroy_during_action then_destroy stats_any_thread
            concurrent_hosts net_cancel_queued check_key web_fetch_backpressure fetch_abandoned_body
            fetch_abandoned_clone stream_gc)
        add_test(NAME providers_${case} COMMAND tst_providers ${case})
        set_tests_properties(providers_${case} PROPERTIES
            TIMEOUT 60 ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    endforeach()
endif()
