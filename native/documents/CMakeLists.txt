cmake_minimum_required(VERSION 3.28)
project(NodeToolDocuments LANGUAGES C CXX)
if(PROJECT_IS_TOP_LEVEL)
    include(CTest)
endif()
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC OFF)
set(CMAKE_AUTOUIC OFF)
set(CMAKE_AUTORCC OFF)

option(NODETOOL_DOCUMENTS_BUILD_LOCAL "Build local QuickJS guest backend for nodetool_documents" ON)
option(NODETOOL_DOCUMENTS_BUILD_SERVER "Build server tRPC backend for nodetool_documents" ON)

if(NOT TARGET nodetool_core)
    add_subdirectory(../core core)
endif()
if(NOT TARGET nodetool_protocol_common)
    set(_documents_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    add_subdirectory(../protocol protocol EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_documents_saved_build_testing}")
endif()
find_package(Threads REQUIRED)

# Core abstract Documents interface, domain types, strict timeline validation, and refsOf scanning. Qt-free, QuickJS-free.
if(NOT TARGET nodetool_documents)
    add_library(nodetool_documents STATIC
        src/document_writer.cpp
        src/documents.cpp
        src/script_writer.cpp
        src/validation.cpp)
    target_include_directories(nodetool_documents PUBLIC include PRIVATE src)
    target_compile_features(nodetool_documents PUBLIC cxx_std_20)
    target_link_libraries(nodetool_documents
        PUBLIC nodetool_core
        PRIVATE nodetool_protocol_common nodetool_protocol_timeline nodetool_protocol_workflows
                nodetool_protocol_scripts nodetool_protocol_storyboards nodetool_protocol_sketch
                nodetool_protocol_jsscript nodetool_protocol_application)
    find_package(PkgConfig QUIET)
    if(PkgConfig_FOUND)
        pkg_check_modules(NODETOOL_DOCUMENTS_VIPS QUIET IMPORTED_TARGET vips>=8.18.7)
    endif()
    find_package(ZLIB QUIET)
    if(NODETOOL_DOCUMENTS_VIPS_FOUND AND ZLIB_FOUND)
        target_sources(nodetool_documents PRIVATE
            src/sketch_file.cpp
            src/sketch_json.cpp
            src/sketch_render.cpp
            src/sketch_zip.cpp)
        target_link_libraries(nodetool_documents PRIVATE PkgConfig::NODETOOL_DOCUMENTS_VIPS ZLIB::ZLIB)
    else()
        target_sources(nodetool_documents PRIVATE src/sketch_file_stub.cpp)
    endif()
    if(NOT MSVC)
        target_compile_options(nodetool_documents PRIVATE -Wall -Wextra)
    endif()
endif()

# Fake scripted implementation. Qt-free, QuickJS-free, JSON-free.
if(NOT TARGET nodetool_documents_fake)
    add_library(nodetool_documents_fake STATIC src/fake.cpp)
    target_include_directories(nodetool_documents_fake PUBLIC include)
    target_link_libraries(nodetool_documents_fake PUBLIC nodetool_documents)
    if(NOT MSVC)
        target_compile_options(nodetool_documents_fake PRIVATE -Wall -Wextra)
    endif()
endif()

# Ensure datastore (which supplies graph-runner, sqlite, and nlohmann_json) is configured first.
if(NODETOOL_DOCUMENTS_BUILD_LOCAL)
    if(NOT TARGET nodetool_datastore)
        set(_documents_saved_build_testing "${BUILD_TESTING}")
        set(BUILD_TESTING OFF)
        add_subdirectory(../datastore datastore EXCLUDE_FROM_ALL)
        set(BUILD_TESTING "${_documents_saved_build_testing}")
    endif()
endif()

# Server tRPC implementation backed by nodetool_server_session and nlohmann::json. Qt-free.
if(NODETOOL_DOCUMENTS_BUILD_SERVER AND NOT TARGET nodetool_documents_server)
    if(NOT TARGET nodetool_server_session)
        set(_documents_saved_build_testing "${BUILD_TESTING}")
        set(BUILD_TESTING OFF)
        add_subdirectory(../server-session server-session EXCLUDE_FROM_ALL)
        set(BUILD_TESTING "${_documents_saved_build_testing}")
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
    if(NOT TARGET nodetool_document_cores_common)
        set(_documents_saved_build_testing "${BUILD_TESTING}")
        set(BUILD_TESTING OFF)
        add_subdirectory(../document-cores document_cores EXCLUDE_FROM_ALL)
        set(BUILD_TESTING "${_documents_saved_build_testing}")
    endif()
    add_library(nodetool_documents_server STATIC src/server.cpp)
    target_include_directories(nodetool_documents_server PUBLIC include PRIVATE src)
    target_link_libraries(nodetool_documents_server
        PUBLIC nodetool_documents nodetool_server_session
        PRIVATE nodetool_protocol_common nodetool_protocol_timeline nodetool_document_cores_common Threads::Threads)
    if(NOT MSVC)
        target_compile_options(nodetool_documents_server PRIVATE -Wall -Wextra)
    endif()
endif()

# Local QuickJS guest + exclusive writer.lock implementation via nodetool_datastore. Qt-free, network-free.
if(NODETOOL_DOCUMENTS_BUILD_LOCAL AND NOT TARGET nodetool_documents_local)
    add_library(nodetool_documents_local STATIC
        src/local.cpp)
    target_include_directories(nodetool_documents_local PUBLIC include PRIVATE src)
    target_link_libraries(nodetool_documents_local
        PUBLIC nodetool_documents nodetool_datastore
        PRIVATE nodetool_protocol_common nodetool_protocol_timeline nlohmann_json::nlohmann_json Threads::Threads)
    if(NOT MSVC)
        target_compile_options(nodetool_documents_local PRIVATE -Wall -Wextra)
    endif()

    find_program(NODETOOL_DOCUMENTS_NODE node REQUIRED)
    set(NODETOOL_DOCUMENTS_MODULE_DIR "${CMAKE_CURRENT_BINARY_DIR}/modules")
    set_target_properties(nodetool_documents_local PROPERTIES
        NODETOOL_DOCUMENTS_MODULE_DIR "${NODETOOL_DOCUMENTS_MODULE_DIR}")
    file(GLOB_RECURSE DOCUMENTS_MODULE_INPUTS CONFIGURE_DEPENDS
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
    add_executable(documents_compile_module tests/compile_module.cpp)
    target_link_libraries(documents_compile_module PRIVATE nodetool_graph_runner)
    add_custom_command(
        OUTPUT "${NODETOOL_DOCUMENTS_MODULE_DIR}/documents.bin" "${NODETOOL_DOCUMENTS_MODULE_DIR}/documents.manifest.json"
        COMMAND "${NODETOOL_DOCUMENTS_NODE}" "${CMAKE_CURRENT_LIST_DIR}/../graph-runner/guest/modules/documents/build.mjs"
                "${NODETOOL_DOCUMENTS_MODULE_DIR}" "$<TARGET_FILE:documents_compile_module>"
        DEPENDS ${DOCUMENTS_MODULE_INPUTS} documents_compile_module
        VERBATIM)
    add_custom_target(documents_write_module_bundle DEPENDS "${NODETOOL_DOCUMENTS_MODULE_DIR}/documents.bin")
endif()

if(BUILD_TESTING)
    if(NOT TARGET tst_documents_protocol)
        add_executable(tst_documents_protocol tests/tst_documents_protocol.cpp)
        target_link_libraries(tst_documents_protocol PRIVATE nodetool_documents)
        if(NOT MSVC)
            target_compile_options(tst_documents_protocol PRIVATE -Wall -Wextra)
        endif()
        foreach(case IN ITEMS unknown_fields valid_and_invalid refs_of app_kinds)
            add_test(NAME documents_protocol_${case} COMMAND tst_documents_protocol ${case})
            set_tests_properties(documents_protocol_${case} PROPERTIES TIMEOUT 20)
        endforeach()
    endif()

    if(NOT TARGET tst_documents_fake)
        add_executable(tst_documents_fake tests/tst_documents_fake.cpp)
        target_link_libraries(tst_documents_fake PRIVATE nodetool_documents_fake)
        foreach(case IN ITEMS replay conflict invalid shutdown crud codec watch grants autosave versions kinds)
            add_test(NAME documents_fake_${case} COMMAND tst_documents_fake ${case})
            set_tests_properties(documents_fake_${case} PROPERTIES TIMEOUT 20)
        endforeach()
    endif()

    if(NOT TARGET tst_documents_writer)
        add_executable(tst_documents_writer tests/tst_documents_writer.cpp)
        target_include_directories(tst_documents_writer PRIVATE src)
        target_link_libraries(tst_documents_writer PRIVATE nodetool_documents nodetool_protocol_common)
        if(NODETOOL_DOCUMENTS_VIPS_FOUND AND ZLIB_FOUND)
            target_compile_definitions(tst_documents_writer PRIVATE NODETOOL_DOCUMENTS_HAS_SKETCH_CODEC=1)
        endif()
        if(NOT MSVC)
            target_compile_options(tst_documents_writer PRIVATE -Wall -Wextra)
        endif()
        foreach(case IN ITEMS document_merge_insert_order script_merge_insert_order sketch_encode_limits sketch_zip_crc)
            add_test(NAME documents_writer_${case} COMMAND tst_documents_writer ${case})
            set_tests_properties(documents_writer_${case} PROPERTIES TIMEOUT 60)
        endforeach()
    endif()

    if(NODETOOL_DOCUMENTS_BUILD_LOCAL AND NOT TARGET tst_writer_lock)
        get_target_property(_documents_module_dir nodetool_documents_local NODETOOL_DOCUMENTS_MODULE_DIR)
        if(NOT _documents_module_dir)
            set(_documents_module_dir "${CMAKE_CURRENT_BINARY_DIR}/modules")
        endif()
        if(NOT NODETOOL_DOCUMENTS_NODE)
            find_program(NODETOOL_DOCUMENTS_NODE node REQUIRED)
        endif()
        add_executable(tst_writer_lock tests/tst_writer_lock.cpp)
        target_link_libraries(tst_writer_lock PRIVATE nodetool_documents_local nlohmann_json::nlohmann_json)
        if(WIN32)
            target_link_libraries(tst_writer_lock PRIVATE ws2_32)
        endif()
        if(NOT MSVC)
            target_compile_options(tst_writer_lock PRIVATE -Wall -Wextra)
        endif()
        foreach(case IN ITEMS basic move contention cross_process crash_recovery symlink_refusal)
            add_test(NAME documents_writer_lock_${case} COMMAND tst_writer_lock ${case})
            set_tests_properties(documents_writer_lock_${case} PROPERTIES TIMEOUT 30)
        endforeach()

        add_executable(tst_documents_local tests/tst_documents_local.cpp)
        add_dependencies(tst_documents_local documents_write_module_bundle tst_writer_lock)
        target_include_directories(tst_documents_local PRIVATE src)
        target_compile_definitions(tst_documents_local PRIVATE
            NODETOOL_DOCUMENTS_MODULE_DIR="${_documents_module_dir}"
            NODETOOL_WRITE_FIXTURE_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/tests/make-write-fixture.mjs"
            NODETOOL_NODE_EXECUTABLE="${NODETOOL_DOCUMENTS_NODE}"
            NODETOOL_WRITER_LOCK_HELPER="$<TARGET_FILE:tst_writer_lock>")
        target_link_libraries(tst_documents_local
            PRIVATE nodetool_documents_local nodetool_graph_runner gr_sqlite nlohmann_json::nlohmann_json Threads::Threads)
        if(WIN32)
            target_link_libraries(tst_documents_local PRIVATE ws2_32)
        endif()
        if(NOT MSVC)
            target_compile_options(tst_documents_local PRIVATE -Wall -Wextra)
        endif()
        foreach(case IN ITEMS save schema settings create lock watch validate autosave workflow versions history)
            add_test(NAME documents_local_${case} COMMAND tst_documents_local ${case})
            set_tests_properties(documents_local_${case} PROPERTIES TIMEOUT 180)
        endforeach()
    endif()

    if(NODETOOL_DOCUMENTS_BUILD_SERVER AND NOT TARGET tst_documents_server_loopback)
        add_executable(tst_documents_server_loopback tests/tst_documents_server_loopback.cpp)
        target_include_directories(tst_documents_server_loopback PRIVATE src)
        target_link_libraries(tst_documents_server_loopback
            PRIVATE nodetool_documents_server nlohmann_json::nlohmann_json Threads::Threads)
        if(WIN32)
            target_link_libraries(tst_documents_server_loopback PRIVATE ws2_32)
        endif()
        if(NOT MSVC)
            target_compile_options(tst_documents_server_loopback PRIVATE -Wall -Wextra)
        endif()
        foreach(case IN ITEMS autosave versions drop conflict notfound replayed unknownfields forward-compat wire crud codec grants identity identity-wrong identity-close transport transport-reentrant transport-watcher watch pin-conflict app-kinds live-ops)
            add_test(NAME documents_server_loopback_${case} COMMAND tst_documents_server_loopback ${case})
            set_tests_properties(documents_server_loopback_${case} PROPERTIES LABELS loopback TIMEOUT 30)
        endforeach()
        if(CMAKE_CXX_FLAGS MATCHES "fsanitize=thread")
            set_tests_properties(documents_server_loopback_watch
                PROPERTIES ENVIRONMENT "TSAN_OPTIONS=ignore_noninstrumented_modules=0")
        endif()
    endif()
endif()
