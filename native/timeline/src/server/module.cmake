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
    src/server/TimelineHost.h
    src/server/TimelineHost.cpp
    src/server/TimelineHostContext.h
    src/server/TimelineMediaHost.h
    src/server/TimelineMediaHost.cpp
    src/server/WorkerStopBridge.h
    src/server/GenerationTarget.h
    src/server/GenerationTarget.cpp
    src/server/OpenGenerationCheck.h
    src/server/OpenGenerationCheck.cpp
)

function(nt_server_tests)
    add_test(NAME host_readers COMMAND python3 ${CMAKE_CURRENT_SOURCE_DIR}/tests/check_host_readers.py)
    nt_qt_test(tst_colorspaceversion LIBS timeline_server Qt6::Test)
    target_compile_definitions(tst_colorspaceversion PRIVATE
        NT_TIMELINE_BINARY="$<TARGET_FILE:nodetool-timeline>"
        NT_COLOR_VERSION_FIXTURES="${CMAKE_CURRENT_SOURCE_DIR}/../../packages/timeline/tests/fixtures/working-color-space-versions.json")
    add_dependencies(tst_colorspaceversion nodetool-timeline)

    # Autosave test against an in-process HTTP server (no NodeTool server).
    foreach(test_name tst_autosave)
        nt_qt_test(${test_name} LIBS timeline_server Qt6::Test)
        set_tests_properties(${test_name} PROPERTIES LABELS loopback ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    endforeach()
    nt_qt_test(tst_autosavehost LIBS timeline_server nodetool_documents_fake Qt6::Test)
    set_tests_properties(tst_autosavehost PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    # T6 timing: the 0.2 ms p99 budget, outside the default run (ctest -L benchmark).
    nt_qt_test(bench_autosavehost LIBS timeline_server nodetool_documents_fake Qt6::Test
        SOURCES tests/tst_autosavehost.cpp DEFINES NT_AUTOSAVE_BENCH)
    set_tests_properties(bench_autosavehost PROPERTIES LABELS benchmark RUN_SERIAL TRUE ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    nt_qt_test(tst_timelinemedia LIBS nodetool_timeline_player_server Qt6::Test)
    nt_qt_test(tst_generationtarget LIBS timeline_server Qt6::Test)
    nt_qt_test(tst_servertimelineloader LIBS nodetool_timeline_player_server Qt6::Test)
    set_tests_properties(tst_servertimelineloader PROPERTIES LABELS loopback ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    nt_qt_test(tst_timeline_host SOURCES src/server/tst_timeline_host.cpp
        INCLUDES tests
        LIBS timeline_server gr_sqlite Qt6::Qml Qt6::WebSockets Qt6::Test)
    set_tests_properties(tst_timeline_host PROPERTIES LABELS loopback ENVIRONMENT "QT_QPA_PLATFORM=offscreen")

    # T6: the provider sidecar of a local timeline, with tests/sidecar_stub.mjs
    # (contract D) in its place and the real daemon as the local owner.
    qt_add_executable(tst_sidecar tests/tst_sidecar.cpp
        src/ai/GenerationController.h src/ai/GenerationController.cpp
        src/aiassist/AssistantSession.h src/aiassist/AssistantSession.cpp
        src/aiassist/ProductionReview.h src/aiassist/ProductionReview.cpp
        src/music/MusicSetup.h src/music/MusicSetup.cpp
        src/model/TimelineModel.h src/model/TimelineModel.cpp
        src/audio/automation/AutomationRecorder.h src/audio/automation/AutomationRecorder.cpp
        src/model/TrackListModel.h src/model/TrackListModel.cpp)
    set_target_properties(tst_sidecar PROPERTIES MACOSX_BUNDLE FALSE)
    target_compile_options(tst_sidecar PRIVATE ${NT_WARNINGS})
    target_include_directories(tst_sidecar PRIVATE tests)
    target_compile_definitions(tst_sidecar PRIVATE NT_SIDECAR_STUB="${CMAKE_CURRENT_SOURCE_DIR}/tests/sidecar_stub.mjs")
    target_link_libraries(tst_sidecar PRIVATE nodetool_timeline_player timeline_core timeline_decode timeline_server timeline_audio
        Qt6::Gui Qt6::GuiPrivate Qt6::Qml Qt6::WebSockets Qt6::Test PkgConfig::FFMPEG ${NT_APP_PLATFORM_LIBS})
    set(sidecar_env "QT_QPA_PLATFORM=offscreen")
    if(TARGET nodetool-daemon)
        add_dependencies(tst_sidecar nodetool-daemon)
        list(APPEND sidecar_env "NODETOOL_DAEMON_PATH=$<TARGET_FILE:nodetool-daemon>")
    endif()
    add_test(NAME tst_sidecar_start COMMAND tst_sidecar startPassesPortTokenAndDataDir)
    add_test(NAME tst_sidecar_lazy COMMAND tst_sidecar nothingStartsBeforeFirstCall)
    add_test(NAME tst_sidecar_failure COMMAND tst_sidecar startFailureReachesFeature)
    add_test(NAME tst_sidecar_generate COMMAND tst_sidecar localGenerationSendsBearer takeSwitchReachesSidecar)
    add_test(NAME tst_sidecar_refusals COMMAND tst_sidecar keptRefusalsStillRefuse inProcessOwnerRefuses)
    add_test(NAME tst_sidecar_replace COMMAND tst_sidecar exitedSidecarIsReplaced)
    add_test(NAME tst_sidecar_mcp COMMAND tst_sidecar mcpReachesTheSidecar)
    add_test(NAME tst_sidecar_app_exit COMMAND tst_sidecar sidecarEndsWithApp)
    add_test(NAME tst_sidecar_recovery COMMAND tst_sidecar openAttemptStartsSidecar finishedAttemptsStartNothing
        unpolledAttemptsStartNothing dueOutputStartsSidecar serverProjectStartsNothing)
    set_tests_properties(tst_sidecar_start tst_sidecar_lazy tst_sidecar_failure tst_sidecar_generate tst_sidecar_refusals
        tst_sidecar_replace tst_sidecar_mcp tst_sidecar_app_exit tst_sidecar_recovery
        PROPERTIES LABELS loopback TIMEOUT 120 RESOURCE_LOCK nt_sidecar ENVIRONMENT "${sidecar_env}")
endfunction()
nt_tests(nt_server_tests)
