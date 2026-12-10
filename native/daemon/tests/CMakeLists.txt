# The S1 suites of daemon.md section 12. Each runs headless against the real
# nodetool-daemon executable through the client library.
set(_daemon_test_defs
    NODETOOL_DAEMON_BIN="$<TARGET_FILE:nodetool-daemon>"
    NODETOOL_DAEMON_NODE="${NODETOOL_DATASTORE_NODE}"
    NODETOOL_DAEMON_FIXTURE_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/make-daemon-fixture.mjs"
    NODETOOL_DAEMON_LOCK_READER_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/read-lock-holder.mjs")

function(daemon_test name)
    add_executable(tst_daemon_${name} tst_daemon_${name}.cpp)
    add_dependencies(tst_daemon_${name} nodetool-daemon)
    target_compile_definitions(tst_daemon_${name} PRIVATE ${_daemon_test_defs})
    target_link_libraries(tst_daemon_${name}
        PRIVATE nodetool_daemon_server nodetool_daemon_client gr_sqlite nlohmann_json::nlohmann_json Threads::Threads ${ARGN})
    if(NOT MSVC)
        target_compile_options(tst_daemon_${name} PRIVATE -Wall -Wextra)
    endif()
    add_test(NAME daemon_${name} COMMAND tst_daemon_${name})
    set_tests_properties(daemon_${name} PROPERTIES TIMEOUT 600)
endfunction()

# settings::module over the pass-through moduleCall (7.3).
if(NOT TARGET nodetool_settings)
    set(_daemon_tests_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../../settings ${CMAKE_CURRENT_BINARY_DIR}/settings EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_daemon_tests_saved_build_testing}")
endif()

daemon_test(roots)
daemon_test(loopback nodetool_settings)
daemon_test(refusals)
daemon_test(order)
daemon_test(feed)
daemon_test(backpressure)
daemon_test(lifecycle)
# The migration helper (section 8): the real nodetool-migrate, and two stand-ins
# that fail and hang, which a case names with `--migrate-helper`.
foreach(_fake fail hang)
    add_executable(daemon_fake_migrate_${_fake} fake_migrate.cpp)
    target_compile_definitions(daemon_fake_migrate_${_fake} PRIVATE NODETOOL_FAKE_MIGRATE_$<UPPER_CASE:${_fake}>=1)
    add_dependencies(tst_daemon_lifecycle daemon_fake_migrate_${_fake})
endforeach()
target_compile_definitions(tst_daemon_lifecycle PRIVATE
    NODETOOL_DAEMON_MIGRATE_BIN="$<TARGET_FILE:nodetool-migrate>"
    NODETOOL_DAEMON_FAKE_MIGRATE_FAIL="$<TARGET_FILE:daemon_fake_migrate_fail>"
    NODETOOL_DAEMON_FAKE_MIGRATE_HANG="$<TARGET_FILE:daemon_fake_migrate_hang>")
daemon_test(crash)
daemon_test(client)
# S2: the named pipe, both detached start paths and the record rules on Windows.
if(WIN32)
    daemon_test(pipe_win)
endif()
# S4: the grants of section 5. The audit reads the method catalogue of the plan
# and the method names in the server sources.
daemon_test(grants)
target_compile_definitions(tst_daemon_grants PRIVATE
    NODETOOL_DAEMON_GRANTS_FIXTURE_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/make-grants-fixture.mjs"
    NODETOOL_DAEMON_PLAN="${CMAKE_CURRENT_LIST_DIR}/../../../docs/plans/native-apps/daemon.md"
    NODETOOL_DAEMON_SERVER_SOURCES="${CMAKE_CURRENT_LIST_DIR}/../server")
# rows.write.v1 and the project writes (7.6). The golden file comes from document-services and project-services.
daemon_test(rows_write)
target_compile_definitions(tst_daemon_rows_write PRIVATE
    NODETOOL_ROW_WRITES_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/make-row-writes-fixtures.mjs"
    NODETOOL_ROW_WRITES_FILE="${CMAKE_CURRENT_LIST_DIR}/fixtures/native-store/row-writes.json")
# rows.generic.v1: the generic row operations over the generation tables (sidecar.md 4.2, gap C14).
daemon_test(rows_generic)
# The row descriptors of rows.generic.v1 are generated from the Drizzle schema
# of the generation tables: a header that differs from it fails.
add_test(NAME daemon_row_descriptors
    COMMAND "${NODETOOL_DATASTORE_NODE}" "${CMAKE_CURRENT_LIST_DIR}/../../../scripts/generate-daemon-rows.mjs" --check
    WORKING_DIRECTORY "${CMAKE_CURRENT_LIST_DIR}/../../..")
# S3: secrets.v1. The parity script runs the real security-core and models packages.
daemon_test(secrets nodetool_secret_crypto)
target_compile_definitions(tst_daemon_secrets PRIVATE
    NODETOOL_DAEMON_SECRETS_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/secrets-parity.mjs")
daemon_test(model_call)
# S5: the gap operations, the import handoff of 4.8 and the reconnect classes of 4.10.
daemon_test(gaps)
target_compile_definitions(tst_daemon_gaps PRIVATE
    NODETOOL_DAEMON_GAPS_ORACLE_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/gaps-oracle.mjs"
    NODETOOL_DAEMON_REPO_ROOT="${CMAKE_CURRENT_LIST_DIR}/../../..")

# Q25: the C++ save. The golden file comes from document-services, and the
# interop script runs document-services on a folder the daemon wrote.
daemon_test(native_save nodetool_protocol)
target_compile_definitions(tst_daemon_native_save PRIVATE
    NODETOOL_NATIVE_STORE_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/make-native-store-fixtures.mjs"
    NODETOOL_NATIVE_STORE_SAVES="${CMAKE_CURRENT_LIST_DIR}/fixtures/native-store/saves.json"
    NODETOOL_NATIVE_STORE_INTEROP_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/native-store-interop.mjs")

# The versions of Markdown documents (7.8). The golden file comes from asset-services,
# and the script runs asset-services on a folder the daemon wrote.
daemon_test(text_versions nodetool_protocol)
target_compile_definitions(tst_daemon_text_versions PRIVATE
    NODETOOL_TEXT_VERSIONS_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/make-text-versions-fixtures.mjs"
    NODETOOL_TEXT_VERSIONS_FILE="${CMAKE_CURRENT_LIST_DIR}/fixtures/native-store/text-versions.json")

# One version of a document (7.1, gap C4). The golden file comes from the routers of the server.
daemon_test(document_versions nodetool_protocol)
target_compile_definitions(tst_daemon_document_versions PRIVATE
    NODETOOL_DOCUMENT_VERSIONS_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/make-document-versions-fixtures.mjs"
    NODETOOL_DOCUMENT_VERSIONS_FILE="${CMAKE_CURRENT_LIST_DIR}/fixtures/native-store/document-versions.json")

# settings.v1 (7.3). The golden file comes from settings-module.ts of document-services.
daemon_test(settings)
target_compile_definitions(tst_daemon_settings PRIVATE
    NODETOOL_SETTINGS_FILE="${CMAKE_CURRENT_LIST_DIR}/fixtures/native-store/settings.json")

# Q25: the C++ reads and the C++ create and remove, on the same golden folder and scripts.
daemon_test(native_reads nodetool_protocol)
target_compile_definitions(tst_daemon_native_reads PRIVATE
    NODETOOL_NATIVE_STORE_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/make-native-store-fixtures.mjs"
    NODETOOL_NATIVE_STORE_READS="${CMAKE_CURRENT_LIST_DIR}/fixtures/native-store/reads-lifecycle.json"
    NODETOOL_NATIVE_STORE_INTEROP_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/native-store-interop.mjs")

# Q25: the sketch project file, an OpenRaster zip. The interop script runs
# sketch-file.ts of project-services on a file the daemon wrote, and back.
daemon_test(sketch_file nodetool_protocol)
target_compile_definitions(tst_daemon_sketch_file PRIVATE
    NODETOOL_NATIVE_STORE_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/make-native-store-fixtures.mjs"
    NODETOOL_SKETCH_INTEROP_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/native-store-interop.mjs")

# triggers.v1: cron/tz, registration sync, scheduler/file-watch/dispatcher, and idle-exit inhibit.
daemon_test(triggers)

# tst_daemon_two_editors, the S1 acceptance test, runs the real editor
# executables, which this project does not build. Each cache entry names one.
# The default is the editor in its own build folder, when that exists at
# configure time. Without both the test is not registered, and the configure
# step says so.
set(_daemon_default_timeline "${CMAKE_CURRENT_LIST_DIR}/../../timeline/build/nodetool-timeline")
set(_daemon_default_preview "${CMAKE_CURRENT_LIST_DIR}/../../document-editor/build/nodetool-document-editor-preview")
foreach(_editor timeline preview)
    if(NOT EXISTS "${_daemon_default_${_editor}}")
        set(_daemon_default_${_editor} "")
    endif()
endforeach()
set(NODETOOL_DAEMON_TIMELINE_BIN "${_daemon_default_timeline}" CACHE FILEPATH
    "nodetool-timeline executable for tst_daemon_two_editors")
set(NODETOOL_DAEMON_DOCUMENT_EDITOR_BIN "${_daemon_default_preview}" CACHE FILEPATH
    "nodetool-document-editor-preview executable for tst_daemon_two_editors")
# The suite starts and signals the editors with POSIX calls.
if(NODETOOL_DAEMON_TIMELINE_BIN AND NODETOOL_DAEMON_DOCUMENT_EDITOR_BIN AND NOT WIN32)
    daemon_test(two_editors)
    target_compile_definitions(tst_daemon_two_editors PRIVATE
        NODETOOL_TWO_EDITORS_TIMELINE_BIN="${NODETOOL_DAEMON_TIMELINE_BIN}"
        NODETOOL_TWO_EDITORS_PREVIEW_BIN="${NODETOOL_DAEMON_DOCUMENT_EDITOR_BIN}"
        NODETOOL_TWO_EDITORS_FIXTURE_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/make-two-editors-fixture.mjs"
        NODETOOL_TWO_EDITORS_ORACLE_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/expected-project-file.mjs")
    set_tests_properties(daemon_two_editors PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
else()
    message(STATUS "tst_daemon_two_editors is not registered: set NODETOOL_DAEMON_TIMELINE_BIN and NODETOOL_DAEMON_DOCUMENT_EDITOR_BIN")
endif()
