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
# The JSON library the graph runner uses, at the same version. A parent
# project that already declared it shares its target.
if(NOT TARGET nlohmann_json::nlohmann_json)
    include(FetchContent)
    FetchContent_Declare(nlohmann_json
        URL https://github.com/nlohmann/json/releases/download/v3.11.3/json.tar.xz
        URL_HASH SHA256=d6c65aca6b1ed68e7a182f4757257b107ae403032760ed6ef121c9d55e81757d
        EXCLUDE_FROM_ALL)
    FetchContent_MakeAvailable(nlohmann_json)
endif()
set(BUILD_TESTING ${providers_saved_build_testing})
find_package(Threads REQUIRED)

# The client of the provider sidecar: a Node child process that runs
# native/providers/sidecar (docs/plans/native-apps/sidecar.md, O5).
add_library(nodetool_providers STATIC src/providers.cpp)
target_include_directories(nodetool_providers PUBLIC include PRIVATE src)
target_link_libraries(nodetool_providers
    PUBLIC nodetool_core nodetool_media_store
    PRIVATE nlohmann_json::nlohmann_json Threads::Threads)
if(NOT MSVC)
    target_compile_options(nodetool_providers PRIVATE -Wall -Wextra)
endif()

find_program(PROVIDERS_NODE node REQUIRED)
set(NODETOOL_PROVIDER_SIDECAR_SCRIPT "${CMAKE_CURRENT_BINARY_DIR}/provider-sidecar.mjs")
set_target_properties(nodetool_providers PROPERTIES
    NODETOOL_PROVIDER_SIDECAR_SCRIPT "${NODETOOL_PROVIDER_SIDECAR_SCRIPT}")
file(GLOB_RECURSE PROVIDER_SIDECAR_INPUTS CONFIGURE_DEPENDS
    ${CMAKE_CURRENT_LIST_DIR}/../../packages/runtime/src/*.ts
    ${CMAKE_CURRENT_LIST_DIR}/../../packages/runtime-core/src/*.ts
    ${CMAKE_CURRENT_LIST_DIR}/../../packages/chat/src/*.ts
    ${CMAKE_CURRENT_LIST_DIR}/../../packages/agents/src/*.ts
    ${CMAKE_CURRENT_LIST_DIR}/sidecar/*.mjs)
add_custom_command(
    OUTPUT "${NODETOOL_PROVIDER_SIDECAR_SCRIPT}"
    COMMAND "${PROVIDERS_NODE}" "${CMAKE_CURRENT_LIST_DIR}/sidecar/build.mjs" "${NODETOOL_PROVIDER_SIDECAR_SCRIPT}"
    DEPENDS ${PROVIDER_SIDECAR_INPUTS}
    WORKING_DIRECTORY "${CMAKE_CURRENT_LIST_DIR}"
    VERBATIM)
add_custom_target(provider_sidecar_bundle DEPENDS "${NODETOOL_PROVIDER_SIDECAR_SCRIPT}")

# A parent that adds this project with BUILD_TESTING off, as native/chat-local
# does, still registers the provider tests with this option.
option(NODETOOL_PROVIDERS_TESTS "Build tst_providers when BUILD_TESTING is off" OFF)
if(BUILD_TESTING OR NODETOOL_PROVIDERS_TESTS)
    add_executable(tst_providers tests/tst_providers.cpp)
    add_dependencies(tst_providers provider_sidecar_bundle)
    target_compile_definitions(tst_providers PRIVATE
        NODETOOL_PROVIDER_SIDECAR_SCRIPT="${NODETOOL_PROVIDER_SIDECAR_SCRIPT}")
    target_link_libraries(tst_providers PRIVATE nodetool_providers Threads::Threads)
    if(WIN32)
        target_link_libraries(tst_providers PRIVATE ws2_32)
    endif()
    foreach(case IN ITEMS stream tool cancel models grants then agent_tool_error agent_approve agent_deny
            agent_approval_cancel responses web_fetch_no_key then_destroy concurrent_hosts check_key no_sidecar
            sidecar_exits redirect_key key_redacted cancel_order stalled_child control_no_start
            control_write_fails list_models_throw malformed_lines invalid_utf8 then_destroy_host web_fetch_limit
            concurrent_usage stdout_closed inherit_fds secret_source_throw throwing_receiver_post)
        add_test(NAME providers_${case} COMMAND tst_providers ${case})
        set_tests_properties(providers_${case} PROPERTIES TIMEOUT 60)
    endforeach()
    # The sidecar modules with node:test: the web_fetch fetch from source, and
    # the raw line protocol of the built bundle.
    add_test(NAME providers_public_fetch
        COMMAND "${PROVIDERS_NODE}" --conditions=nodetool-dev --test "${CMAKE_CURRENT_LIST_DIR}/tests/public-fetch.test.mjs")
    add_test(NAME providers_sidecar_lines
        COMMAND "${PROVIDERS_NODE}" --test "${CMAKE_CURRENT_LIST_DIR}/tests/sidecar-lines.test.mjs")
    set_tests_properties(providers_public_fetch providers_sidecar_lines PROPERTIES TIMEOUT 60)
    set_tests_properties(providers_sidecar_lines PROPERTIES
        ENVIRONMENT "NODETOOL_PROVIDER_SIDECAR_SCRIPT=${NODETOOL_PROVIDER_SIDECAR_SCRIPT}")
endif()
