# tst_timeline_mcp_generate: the paid generation tools of the MCP server on the
# timeline's real generation path. A local host with nodetool-daemon, the
# bundled provider sidecar (packages/sidecar/dist/sidecar.mjs) and a fake fal
# queue on a loopback port, which the sidecar reaches through
# NODETOOL_SIDECAR_FAL_ORIGIN. No request leaves the computer and none is paid.
# The test compiles the generation tools with the command table they drive, so
# it needs no QML module.
function(nt_timeline_mcp_generate_tests)
    if(NOT TARGET nodetool_mcp_code)
        return()
    endif()
    qt_add_executable(tst_timeline_mcp_generate src/mcp/tests/tst_timeline_mcp_generate.cpp
        src/mcp/TimelineMcpGenerate.h src/mcp/TimelineMcpGenerate.cpp
        src/ai/GenerationController.h src/ai/GenerationController.cpp
        src/aiassist/AssistantSession.h src/aiassist/AssistantSession.cpp
        src/model/TimelineModel.h src/model/TimelineModel.cpp
        src/audio/automation/AutomationRecorder.h src/audio/automation/AutomationRecorder.cpp
        src/model/TrackListModel.h src/model/TrackListModel.cpp)
    set_target_properties(tst_timeline_mcp_generate PROPERTIES MACOSX_BUNDLE FALSE)
    target_compile_options(tst_timeline_mcp_generate PRIVATE ${NT_WARNINGS})
    target_include_directories(tst_timeline_mcp_generate PRIVATE tests)
    get_filename_component(nt_generate_repo "${CMAKE_CURRENT_SOURCE_DIR}/../.." ABSOLUTE)
    target_compile_definitions(tst_timeline_mcp_generate PRIVATE
        NT_SIDECAR_BUNDLE="${nt_generate_repo}/packages/sidecar/dist/sidecar.mjs"
        NT_MEDIA_FIXTURE="${CMAKE_CURRENT_SOURCE_DIR}/fixtures/media/colorbars-bt709-full.mp4")
    target_link_libraries(tst_timeline_mcp_generate PRIVATE nodetool_mcp_code nodetool_timeline_player timeline_core
        timeline_decode timeline_server timeline_audio Qt6::Gui Qt6::GuiPrivate Qt6::Qml Qt6::Network Qt6::WebSockets
        Qt6::Test PkgConfig::FFMPEG ${NT_APP_PLATFORM_LIBS})
    set(generate_env "QT_QPA_PLATFORM=offscreen")
    if(TARGET nodetool-daemon)
        add_dependencies(tst_timeline_mcp_generate nodetool-daemon)
        list(APPEND generate_env "NODETOOL_DAEMON_PATH=$<TARGET_FILE:nodetool-daemon>")
    endif()
    add_test(NAME tst_timeline_mcp_generate COMMAND tst_timeline_mcp_generate)
    set_tests_properties(tst_timeline_mcp_generate PROPERTIES LABELS loopback TIMEOUT 300 RESOURCE_LOCK nt_sidecar
        ENVIRONMENT "${generate_env}")
endfunction()
nt_tests(nt_timeline_mcp_generate_tests)
