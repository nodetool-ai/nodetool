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
    NODETOOL_DAEMON_FAKE_MIGRATE_HANG="$<TARGET_FILE:daemon_fake_migrate_hang>"
    NODETOOL_DAEMON_DESCRIPTORS_JSON="${CMAKE_CURRENT_LIST_DIR}/../server/descriptors.json")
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

# triggers.v1 (T7): cron/tz, registration sync, standalone nodetool-scheduler, forwarding, restart & crash recovery.
daemon_test(triggers nodetool_scheduler_core)
if(TARGET nodetool-scheduler)
    add_dependencies(tst_daemon_triggers nodetool-scheduler)
    target_compile_definitions(tst_daemon_triggers PRIVATE
        NODETOOL_SCHEDULER_BIN="$<TARGET_FILE:nodetool-scheduler>")
endif()

# T1: runtime descriptors.json loading, schema check parity, reserved table/cascade refusal, allowlist checks.
daemon_test(descriptors)
target_compile_definitions(tst_daemon_descriptors PRIVATE
    NODETOOL_DAEMON_DESCRIPTORS_JSON="${CMAKE_CURRENT_LIST_DIR}/../server/descriptors.json"
    NODETOOL_DAEMON_MIGRATIONS_MODULE="${CMAKE_CURRENT_LIST_DIR}/../../../packages/models/dist/migrations.js")

# T8: guarded sql.v1 capability (query, exec, batch, tx.*, authorizer, timeouts, disconnect, autocommit rollback).
daemon_test(sql)
target_compile_definitions(tst_daemon_sql PRIVATE
    NODETOOL_DAEMON_GRANTS_FIXTURE_SCRIPT="${CMAKE_CURRENT_LIST_DIR}/make-grants-fixture.mjs")

# T2 + T3: rows.write generic write engine, staged file batches, durable journal, crash recovery, and sql file parity.
daemon_test(generic_write)
target_compile_definitions(tst_daemon_generic_write PRIVATE
    NODETOOL_DAEMON_DESCRIPTORS_JSON="${CMAKE_CURRENT_LIST_DIR}/../server/descriptors.json")

# Phase 1 Wave 2A: documents.live.v1 RPCs, Feed 16 MiB cap, grants alignment, syncWorkflowTriggers, drain & startup recovery.
daemon_test(documents_live)

# Regression suite covering all 10 stress-test findings (D-LOCK-1..5, D-PERF-1..5)
# and Astra R2 daemon findings (ASTRA-R2-SVC-1, 4, 13, 17, 18, 19).
daemon_test(stress_fixes nodetool_secret_crypto)
target_compile_definitions(tst_daemon_stress_fixes PRIVATE
    NODETOOL_DAEMON_DESCRIPTORS_JSON="${CMAKE_CURRENT_LIST_DIR}/../server/descriptors.json")

# Regression suite covering all 16 nodetool-scheduler stress findings (SCH-LOCK-1..10, SCH-PERF-1..6).
daemon_test(scheduler_stress nodetool_scheduler_core)
if(TARGET nodetool-scheduler)
    add_dependencies(tst_daemon_scheduler_stress nodetool-scheduler)
    target_compile_definitions(tst_daemon_scheduler_stress PRIVATE
        NODETOOL_SCHEDULER_BIN="$<TARGET_FILE:nodetool-scheduler>")
endif()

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

add_executable(tst_daemon_asset_references tst_daemon_asset_references.cpp)
target_compile_definitions(tst_daemon_asset_references PRIVATE
    NODETOOL_DAEMON_ASSET_REFERENCE_DESCRIPTORS="${CMAKE_CURRENT_LIST_DIR}/../server/descriptors.json")
target_link_libraries(tst_daemon_asset_references PRIVATE nodetool_daemon_server gr_sqlite nlohmann_json::nlohmann_json)
add_test(NAME daemon_asset_references COMMAND tst_daemon_asset_references)
# Optional host integration check. Native-only builds remain independent of Node.
find_program(NT_ASSET_TEST_NODE node)
if(NT_ASSET_TEST_NODE AND EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/../../../packages/service-runtime/asset-check.mjs")
    execute_process(COMMAND "${NT_ASSET_TEST_NODE}" -p "process.versions.node.split('.')[0]"
        OUTPUT_VARIABLE NT_ASSET_TEST_NODE_MAJOR OUTPUT_STRIP_TRAILING_WHITESPACE)
    if(NT_ASSET_TEST_NODE_MAJOR GREATER_EQUAL 24)
        add_test(NAME daemon_asset_typescript
            COMMAND "${NT_ASSET_TEST_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/../../../packages/service-runtime/asset-check.mjs"
                $<TARGET_FILE:tst_daemon_asset_references>)
        set_tests_properties(daemon_asset_typescript PROPERTIES TIMEOUT 30)
    endif()
endif()
