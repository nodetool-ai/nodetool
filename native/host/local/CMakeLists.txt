cmake_minimum_required(VERSION 3.28)
project(NodeToolHostLocal LANGUAGES C CXX)
if(PROJECT_IS_TOP_LEVEL)
    include(CTest)
endif()
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC OFF)

if(NOT TARGET nodetool_host_core)
    add_subdirectory(../core core)
endif()
if(NOT TARGET nodetool_graph_runner)
    add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../../graph-runner
        ${CMAKE_CURRENT_BINARY_DIR}/graph-runner EXCLUDE_FROM_ALL)
endif()
find_package(Threads REQUIRED)

# The local backend: the Read lane on the read instance of the service
# modules. src/generated comes from npm run generate:service-modules.
add_library(nodetool_host_local STATIC src/reads.cpp src/documents.cpp src/host.cpp)
target_include_directories(nodetool_host_local PUBLIC include PRIVATE src)
target_link_libraries(nodetool_host_local
    PUBLIC nodetool_host_core
    PRIVATE nodetool_graph_runner gr_sqlite nlohmann_json::nlohmann_json Threads::Threads)
if(NOT MSVC)
    target_compile_options(nodetool_host_local PRIVATE -Wall -Wextra)
endif()

find_program(HOST_LOCAL_NODE node REQUIRED)
set(NODETOOL_READ_MODULE_DIR "${CMAKE_CURRENT_BINARY_DIR}/modules")
file(GLOB_RECURSE READ_MODULE_INPUTS CONFIGURE_DEPENDS
    ${CMAKE_CURRENT_LIST_DIR}/../../../packages/document-services/dist/reads/*.js
    ${CMAKE_CURRENT_LIST_DIR}/../../graph-runner/guest/modules/*.mjs
    ${CMAKE_CURRENT_LIST_DIR}/../../graph-runner/guest/modules/*.json)
# The manifest names the bytecode's hash, which the loader checks.
add_executable(compile_module tests/compile_module.cpp)
target_link_libraries(compile_module PRIVATE nodetool_graph_runner)
add_custom_command(
    OUTPUT "${NODETOOL_READ_MODULE_DIR}/reads.bin" "${NODETOOL_READ_MODULE_DIR}/reads.manifest.json"
    COMMAND "${HOST_LOCAL_NODE}" "${CMAKE_CURRENT_LIST_DIR}/../../graph-runner/guest/modules/reads/build.mjs"
            "${NODETOOL_READ_MODULE_DIR}" "$<TARGET_FILE:compile_module>"
    DEPENDS ${READ_MODULE_INPUTS} compile_module
    VERBATIM)
add_custom_target(read_module_bundle DEPENDS "${NODETOOL_READ_MODULE_DIR}/reads.bin")
file(GLOB_RECURSE WRITE_MODULE_INPUTS CONFIGURE_DEPENDS
    ${CMAKE_CURRENT_LIST_DIR}/../../../packages/document-services/dist/*.js
    ${CMAKE_CURRENT_LIST_DIR}/../../../packages/project-services/dist/*-file.js
    ${CMAKE_CURRENT_LIST_DIR}/../../../packages/models/dist/*.js)
add_custom_command(
    OUTPUT "${NODETOOL_READ_MODULE_DIR}/documents.bin" "${NODETOOL_READ_MODULE_DIR}/documents.manifest.json"
    COMMAND "${HOST_LOCAL_NODE}" "${CMAKE_CURRENT_LIST_DIR}/../../graph-runner/guest/modules/documents/build.mjs"
            "${NODETOOL_READ_MODULE_DIR}" "$<TARGET_FILE:compile_module>"
    DEPENDS ${READ_MODULE_INPUTS} ${WRITE_MODULE_INPUTS} compile_module
    VERBATIM)
add_custom_target(write_module_bundle DEPENDS "${NODETOOL_READ_MODULE_DIR}/documents.bin")

if(BUILD_TESTING)
    add_executable(tst_host_rows tests/tst_host_rows.cpp)
    add_dependencies(tst_host_rows read_module_bundle)
    target_compile_definitions(tst_host_rows PRIVATE
        NODETOOL_READ_MODULE_DIR="${NODETOOL_READ_MODULE_DIR}"
        NODETOOL_READ_FIXTURE_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/tests/make-read-fixture.mjs"
        NODETOOL_NODE_EXECUTABLE="${HOST_LOCAL_NODE}")
    target_link_libraries(tst_host_rows PRIVATE nodetool_host_local nodetool_graph_runner gr_sqlite nlohmann_json::nlohmann_json)
    foreach(case IN ITEMS loose cancel shutdown host)
        add_test(NAME host_rows_${case} COMMAND tst_host_rows ${case})
        set_tests_properties(host_rows_${case} PROPERTIES TIMEOUT 120)
    endforeach()
    add_executable(tst_host_documents tests/tst_host_documents.cpp)
    add_dependencies(tst_host_documents read_module_bundle write_module_bundle)
    target_compile_definitions(tst_host_documents PRIVATE
        NODETOOL_READ_MODULE_DIR="${NODETOOL_READ_MODULE_DIR}"
        NODETOOL_WRITE_FIXTURE_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/tests/make-write-fixture.mjs"
        NODETOOL_NODE_EXECUTABLE="${HOST_LOCAL_NODE}")
    target_link_libraries(tst_host_documents PRIVATE nodetool_host_local nodetool_graph_runner gr_sqlite nlohmann_json::nlohmann_json)
    foreach(case IN ITEMS save probe schema settings create)
        add_test(NAME host_documents_${case} COMMAND tst_host_documents ${case})
        set_tests_properties(host_documents_${case} PROPERTIES TIMEOUT 180)
    endforeach()
endif()
