# The S1 suites of daemon.md section 12. Each runs headless against the real
# nodetool-daemon executable through the client library.
set(_daemon_test_defs
    NODETOOL_DAEMON_BIN="$<TARGET_FILE:nodetool-daemon>"
    NODETOOL_DAEMON_NODE="${NODETOOL_DATASTORE_NODE}"
    NODETOOL_DAEMON_MODULE_DIR="${NODETOOL_DATASTORE_MODULE_DIR}"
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
daemon_test(crash)
daemon_test(client)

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
if(NODETOOL_DAEMON_TIMELINE_BIN AND NODETOOL_DAEMON_DOCUMENT_EDITOR_BIN)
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
