cmake_minimum_required(VERSION 3.28)
project(NodeToolDatastore LANGUAGES C CXX)
if(PROJECT_IS_TOP_LEVEL)
    include(CTest)
endif()
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC OFF)
set(CMAKE_AUTOUIC OFF)
set(CMAKE_AUTORCC OFF)

if(NOT TARGET nodetool_core)
    set(_datastore_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    add_subdirectory(../core core EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_datastore_saved_build_testing}")
endif()
if(NOT TARGET nodetool_graph_runner)
    set(NODETOOL_GRAPH_RUNNER_ENABLE_HTTP OFF CACHE BOOL "" FORCE)
    add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../graph-runner
        ${CMAKE_CURRENT_BINARY_DIR}/graph-runner EXCLUDE_FROM_ALL)
endif()
find_package(Threads REQUIRED)

# Shared local SQLite datastore foundation: WriterLock, ChangeBus, WriteLane, ReadLane, schema guard.
# Qt-free, network-free.
if(NOT TARGET nodetool_datastore)
    add_library(nodetool_datastore STATIC
        src/writer_lock.cpp
        src/change_bus.cpp
        src/datastore.cpp)
    target_include_directories(nodetool_datastore PUBLIC include)
    target_compile_features(nodetool_datastore PUBLIC cxx_std_20)
    target_link_libraries(nodetool_datastore
        PUBLIC nodetool_core
        PRIVATE nodetool_graph_runner gr_sqlite nlohmann_json::nlohmann_json Threads::Threads)
    if(NOT MSVC)
        target_compile_options(nodetool_datastore PRIVATE -Wall -Wextra)
    endif()
endif()

# The service module bundles (documents.bin, reads.bin and their manifests),
# for the tests here and for a host that ships them, such as the daemon. The
# targets are not part of `all`: a consumer adds a dependency on
# datastore_write_module_bundle and datastore_read_module_bundle and reads the
# files from NODETOOL_DATASTORE_MODULE_DIR.
find_program(NODETOOL_DATASTORE_NODE node)
if(BUILD_TESTING AND NOT NODETOOL_DATASTORE_NODE)
    message(FATAL_ERROR "node is required to build the service modules for the datastore tests")
endif()
if(NODETOOL_DATASTORE_NODE AND NOT TARGET datastore_write_module_bundle)
    set(NODETOOL_DATASTORE_MODULE_DIR "${CMAKE_CURRENT_BINARY_DIR}/modules"
        CACHE INTERNAL "Directory of the built service module bundles")

    add_executable(datastore_compile_module tests/compile_module.cpp)
    target_link_libraries(datastore_compile_module PRIVATE nodetool_graph_runner)

    file(GLOB_RECURSE DATASTORE_WRITE_MODULE_INPUTS CONFIGURE_DEPENDS
        ${CMAKE_CURRENT_LIST_DIR}/../../packages/document-services/dist/*.js
        ${CMAKE_CURRENT_LIST_DIR}/../../packages/project-services/dist/*-file.js
        ${CMAKE_CURRENT_LIST_DIR}/../../packages/models/dist/*.js
        ${CMAKE_CURRENT_LIST_DIR}/../../packages/service-module/dist/*.js
        ${CMAKE_CURRENT_LIST_DIR}/../../packages/runtime/dist/workspace.js
        ${CMAKE_CURRENT_LIST_DIR}/../../packages/config/dist/*.js
        ${CMAKE_CURRENT_LIST_DIR}/../../packages/asset-services/dist/project-asset*.js
        ${CMAKE_CURRENT_LIST_DIR}/../../packages/asset-services/dist/folder-lock*.js
        ${CMAKE_CURRENT_LIST_DIR}/../../packages/storage/dist/storage-keys.js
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

    add_custom_command(
        OUTPUT "${NODETOOL_DATASTORE_MODULE_DIR}/documents.bin" "${NODETOOL_DATASTORE_MODULE_DIR}/documents.manifest.json"
        COMMAND "${NODETOOL_DATASTORE_NODE}" "${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/modules/documents/build.mjs"
                "${NODETOOL_DATASTORE_MODULE_DIR}" "$<TARGET_FILE:datastore_compile_module>"
        DEPENDS ${DATASTORE_WRITE_MODULE_INPUTS} datastore_compile_module
        VERBATIM)
    add_custom_target(datastore_write_module_bundle DEPENDS "${NODETOOL_DATASTORE_MODULE_DIR}/documents.bin")

    file(GLOB_RECURSE DATASTORE_READ_MODULE_INPUTS CONFIGURE_DEPENDS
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

    add_custom_command(
        OUTPUT "${NODETOOL_DATASTORE_MODULE_DIR}/reads.bin" "${NODETOOL_DATASTORE_MODULE_DIR}/reads.manifest.json"
        COMMAND "${NODETOOL_DATASTORE_NODE}" "${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/modules/reads/build.mjs"
                "${NODETOOL_DATASTORE_MODULE_DIR}" "$<TARGET_FILE:datastore_compile_module>"
        DEPENDS ${DATASTORE_READ_MODULE_INPUTS} datastore_compile_module
        VERBATIM)
    add_custom_target(datastore_read_module_bundle DEPENDS "${NODETOOL_DATASTORE_MODULE_DIR}/reads.bin")
endif()

if(BUILD_TESTING AND NOT TARGET tst_datastore)
    add_executable(tst_datastore tests/tst_datastore.cpp)
    add_dependencies(tst_datastore datastore_write_module_bundle datastore_read_module_bundle)
    target_compile_definitions(tst_datastore PRIVATE
        NODETOOL_DATASTORE_MODULE_DIR="${NODETOOL_DATASTORE_MODULE_DIR}"
        NODETOOL_DATASTORE_NODE="${NODETOOL_DATASTORE_NODE}"
        NODETOOL_DATASTORE_WRITE_FIXTURE="${CMAKE_CURRENT_LIST_DIR}/../documents/tests/make-write-fixture.mjs")
    # nodetool_graph_runner: gr::FolderRoots of nodetool/module_runtime.h.
    target_link_libraries(tst_datastore
        PRIVATE nodetool_datastore nodetool_graph_runner gr_sqlite nlohmann_json::nlohmann_json Threads::Threads)
    if(NOT MSVC)
        target_compile_options(tst_datastore PRIVATE -Wall -Wextra)
    endif()
    foreach(case IN ITEMS
            writer_lock_basic writer_lock_contention writer_lock_crash writer_lock_symlink
            change_bus_basic change_bus_concurrent
            writer_lock_record
            datastore_open datastore_schema datastore_cancel
            datastore_borrowed_lock datastore_settled datastore_dynamic_folders)
        add_test(NAME datastore_${case} COMMAND tst_datastore ${case})
        set_tests_properties(datastore_${case} PROPERTIES TIMEOUT 120)
    endforeach()
endif()
