nt_qml_files(qml/DocumentBar.qml)
nt_qml_files(qml/UnsupportedColorVersion.qml)
nt_qml_files(qml/SaveStatus.qml)
nt_qml_files(qml/SaveBanners.qml)
nt_sources(app
    src/server/SaveCli.h
    src/server/SaveCli.cpp
)
nt_sources(server
    src/server/ServerTimelineProbe.h
    src/server/ServerTimelineProbe.cpp
    src/server/ServerSource.h
    src/server/ServerSource.cpp
    src/server/AutosaveController.h
    src/server/AutosaveController.cpp
    src/server/TimelineHostContext.h
    src/server/TimelineMediaHost.h
    src/server/TimelineMediaHost.cpp
)

function(nt_server_tests)
    add_test(NAME host_readers COMMAND python3 ${CMAKE_CURRENT_SOURCE_DIR}/tests/check_host_readers.py)
    nt_qt_test(tst_colorspaceversion LIBS timeline_server Qt6::Test)
    target_compile_definitions(tst_colorspaceversion PRIVATE
        NT_TIMELINE_BINARY="$<TARGET_FILE:nodetool-timeline>"
        NT_COLOR_VERSION_FIXTURES="${CMAKE_CURRENT_SOURCE_DIR}/../../packages/timeline/tests/fixtures/working-color-space-versions.json")
    add_dependencies(tst_colorspaceversion nodetool-timeline)

    # Cache and client tests against an in-process HTTP server (no NodeTool server).
    foreach(test_name tst_assetcache tst_serverclient tst_serveridentity tst_autosave)
        nt_qt_test(${test_name} LIBS timeline_server Qt6::Test)
        set_tests_properties(${test_name} PROPERTIES LABELS loopback ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    endforeach()
    find_program(NT_TIMELINE_NODE node REQUIRED)
    nt_qt_test(tst_autosavehost LIBS timeline_server nodetool_documents_fake gr_sqlite Qt6::Test
        DEFINES NODETOOL_WRITE_FIXTURE_SCRIPT="${CMAKE_CURRENT_SOURCE_DIR}/../documents/tests/make-write-fixture.mjs"
                NODETOOL_NODE_EXECUTABLE="${NT_TIMELINE_NODE}")
    if(TARGET documents_write_module_bundle)
        add_dependencies(tst_autosavehost documents_write_module_bundle)
    endif()
    set_tests_properties(tst_autosavehost PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    # T6 timing: the 0.2 ms p99 budget, outside the default run (ctest -L benchmark).
    nt_qt_test(bench_autosavehost LIBS timeline_server nodetool_documents_fake gr_sqlite Qt6::Test
        SOURCES tests/tst_autosavehost.cpp DEFINES NT_AUTOSAVE_BENCH
                NODETOOL_WRITE_FIXTURE_SCRIPT="${CMAKE_CURRENT_SOURCE_DIR}/../documents/tests/make-write-fixture.mjs"
                NODETOOL_NODE_EXECUTABLE="${NT_TIMELINE_NODE}")
    set_tests_properties(bench_autosavehost PROPERTIES LABELS benchmark ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    target_compile_definitions(tst_serverclient PRIVATE NT_TIMELINE_BINARY="$<TARGET_FILE:nodetool-timeline>")
    add_dependencies(tst_serverclient nodetool-timeline)
    nt_qt_test(tst_timelinemedia LIBS nodetool_timeline_player_server Qt6::Test)
    nt_qt_test(tst_servertimelineloader LIBS nodetool_timeline_player_server Qt6::Test)
    set_tests_properties(tst_servertimelineloader PROPERTIES LABELS loopback ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
endfunction()
nt_tests(nt_server_tests)
