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
# OFF builds WriterLock, nodetool-migrate and migrate.bin alone, for a program
# that links no Datastore, such as the daemon. The graph runner is then not
# configured: only its QuickJS and SQLite libraries are
# (graph-runner/cmake/base-libs.cmake), so the build needs no libvips.
option(NODETOOL_DATASTORE_BUILD_STORE "Build nodetool_datastore, its service module bundles and its tests" ON)
if(NODETOOL_DATASTORE_BUILD_STORE)
    if(NOT TARGET nodetool_graph_runner)
        set(NODETOOL_GRAPH_RUNNER_ENABLE_HTTP OFF CACHE BOOL "" FORCE)
        add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../graph-runner
            ${CMAKE_CURRENT_BINARY_DIR}/graph-runner EXCLUDE_FROM_ALL)
    endif()
else()
    set(GR_BASE_LIBS_NO_IMAGE ON)
    include(${CMAKE_CURRENT_LIST_DIR}/../graph-runner/cmake/base-libs.cmake)
    unset(GR_BASE_LIBS_NO_IMAGE)
    # nodetool-migrate compiles the graph runner's sqlite capability, which
    # includes the job core's headers.
    if(NOT TARGET nodetool_jobs)
        add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../jobs ${CMAKE_CURRENT_BINARY_DIR}/jobs EXCLUDE_FROM_ALL)
    endif()
endif()
find_package(Threads REQUIRED)

# WriterLock alone, with no SQLite and no JavaScript engine, for a program
# that needs only the lock and its holder record, such as nodetool-migrate
# and the daemon.
if(NOT TARGET nodetool_writer_lock)
    add_library(nodetool_writer_lock STATIC src/writer_lock.cpp)
    target_include_directories(nodetool_writer_lock PUBLIC include)
    target_compile_features(nodetool_writer_lock PUBLIC cxx_std_20)
    target_link_libraries(nodetool_writer_lock
        PUBLIC nodetool_core
        PRIVATE nlohmann_json::nlohmann_json Threads::Threads)
    if(NOT MSVC)
        target_compile_options(nodetool_writer_lock PRIVATE -Wall -Wextra)
    endif()
endif()
# Shared local SQLite datastore foundation: WriterLock, ChangeBus, WriteLane, ReadLane, schema guard.
# Qt-free, network-free.
if(NODETOOL_DATASTORE_BUILD_STORE AND NOT TARGET nodetool_datastore)
    add_library(nodetool_datastore STATIC
        src/change_bus.cpp
        src/datastore.cpp)
    target_include_directories(nodetool_datastore PUBLIC include)
    target_compile_features(nodetool_datastore PUBLIC cxx_std_20)
    target_link_libraries(nodetool_datastore
        PUBLIC nodetool_core nodetool_writer_lock
        PRIVATE nodetool_graph_runner gr_sqlite nlohmann_json::nlohmann_json Threads::Threads)
    if(NOT MSVC)
        target_compile_options(nodetool_datastore PRIVATE -Wall -Wextra)
    endif()
endif()

# nodetool-migrate (docs/plans/native-apps/daemon.md, section 8): the database
# migrations in a process of their own. It links QuickJS, SQLite and the
# graph runner's sqlite capability, and not the graph runner's kernel with its
# GPU, media and ICU libraries. The owner of a data folder starts it under its
# own writer.lock. The target is not part of `all`: a host that ships it adds
# a dependency on nodetool-migrate and datastore_migrate_bundle, and reads
# migrate.bin from NODETOOL_DATASTORE_MIGRATE_DIR.
if(NOT TARGET nodetool-migrate)
    add_executable(nodetool-migrate
        migrate/main.cpp
        ${CMAKE_CURRENT_LIST_DIR}/../graph-runner/src/host/sqlite.cpp
        ${CMAKE_CURRENT_LIST_DIR}/../graph-runner/src/host/sqlite_schema_guard.cpp)
    target_include_directories(nodetool-migrate PRIVATE
        ${CMAKE_CURRENT_LIST_DIR}/../graph-runner/src
        ${CMAKE_CURRENT_LIST_DIR}/../graph-runner/include
        $<TARGET_PROPERTY:nodetool_jobs,INTERFACE_INCLUDE_DIRECTORIES>)
    target_compile_features(nodetool-migrate PRIVATE cxx_std_20)
    target_link_libraries(nodetool-migrate
        PRIVATE nodetool_writer_lock gr_js gr_sqlite nlohmann_json::nlohmann_json Threads::Threads)
    if(WIN32)
        target_compile_definitions(nodetool-migrate PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN)
    endif()
    # The engine's stack limit assumes the stack of js::kWorkerStackBytes. The
    # POSIX build starts a thread with it. Windows sets it for the process.
    if(MSVC)
        target_link_options(nodetool-migrate PRIVATE /STACK:33554432)
    elseif(WIN32)
        target_link_options(nodetool-migrate PRIVATE -Wl,--stack,33554432)
    elseif(UNIX AND NOT APPLE)
        set_target_properties(nodetool-migrate PROPERTIES
            BUILD_RPATH "$ORIGIN/lib"
            INSTALL_RPATH "$ORIGIN/lib"
            BUILD_WITH_INSTALL_RPATH ON)
    endif()
endif()

# The service module bundles (documents.bin, reads.bin and their manifests),
# for the tests here and for a host that ships them for the in-process store. The
# targets are not part of `all`: a consumer adds a dependency on
# datastore_write_module_bundle and datastore_read_module_bundle and reads the
# files from NODETOOL_DATASTORE_MODULE_DIR.
find_program(NODETOOL_DATASTORE_NODE node)
if(BUILD_TESTING AND NODETOOL_DATASTORE_BUILD_STORE AND NOT NODETOOL_DATASTORE_NODE)
    message(FATAL_ERROR "node is required to build the service modules for the datastore tests")
endif()
if(NODETOOL_DATASTORE_BUILD_STORE AND NODETOOL_DATASTORE_NODE AND NOT TARGET datastore_write_module_bundle)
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

# The migrate-only bundle of nodetool-migrate: migrate.bin, which the helper
# itself compiles, because the bytecode is valid only for its QuickJS build.
if(NODETOOL_DATASTORE_NODE AND NOT TARGET datastore_migrate_bundle)
    set(NODETOOL_DATASTORE_MIGRATE_DIR "${CMAKE_CURRENT_BINARY_DIR}/migrate"
        CACHE INTERNAL "Directory of the built migrate.bin of nodetool-migrate")
    file(GLOB_RECURSE DATASTORE_MIGRATE_INPUTS CONFIGURE_DEPENDS
        ${CMAKE_CURRENT_LIST_DIR}/migrate/*.mjs
        ${CMAKE_CURRENT_LIST_DIR}/../../packages/models/dist/migrations/*.js
        ${CMAKE_CURRENT_LIST_DIR}/../../packages/models-core/dist/*.js
        ${CMAKE_CURRENT_LIST_DIR}/../../packages/app-runtime/dist/*.js
        ${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/module-build.mjs
        ${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/text-encoding-banner.mjs
        ${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/host/sqlite.mjs
        ${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/host/crypto.mjs)
    add_custom_command(
        OUTPUT "${NODETOOL_DATASTORE_MIGRATE_DIR}/migrate.bin"
        COMMAND "${NODETOOL_DATASTORE_NODE}" "${CMAKE_CURRENT_LIST_DIR}/migrate/build.mjs"
                "${NODETOOL_DATASTORE_MIGRATE_DIR}" "$<TARGET_FILE:nodetool-migrate>"
        DEPENDS ${DATASTORE_MIGRATE_INPUTS} nodetool-migrate
        VERBATIM)
    add_custom_target(datastore_migrate_bundle DEPENDS "${NODETOOL_DATASTORE_MIGRATE_DIR}/migrate.bin")
endif()

if(BUILD_TESTING AND NODETOOL_DATASTORE_BUILD_STORE AND NOT TARGET tst_datastore)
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
