# tst_timeline_mcp_store: the store namespaces and the direct tools of the MCP
# server against a real nodetool-daemon on a temporary data folder. The test
# compiles the store with the frame and story helpers it calls, so it needs no
# QML module.
function(nt_mcp_store_tests)
    if(NOT TARGET nodetool_mcp)
        return()
    endif()
    set(story_src ${CMAKE_CURRENT_SOURCE_DIR}/../storyboard/src)
    qt_add_executable(tst_timeline_mcp_store src/mcp/tests/tst_timeline_mcp_store.cpp
        src/mcp/TimelineMcpStore.h src/mcp/TimelineMcpStore.cpp
        src/mcp/TimelineMcpModels.h src/mcp/TimelineMcpModels.cpp
        src/ui/MediaPreviews.h src/ui/MediaPreviews.cpp src/ui/ThumbnailDiskCache.cpp
        src/ui/TimelineViewState.h src/ui/TimelineViewState.cpp
        ${story_src}/StoryDrafts.h ${story_src}/StoryDrafts.cpp)
    set_target_properties(tst_timeline_mcp_store PROPERTIES MACOSX_BUNDLE FALSE)
    target_compile_options(tst_timeline_mcp_store PRIVATE ${NT_WARNINGS})
    target_include_directories(tst_timeline_mcp_store PRIVATE ${story_src})
    target_link_libraries(tst_timeline_mcp_store PRIVATE nodetool_mcp timeline_core timeline_decode timeline_server
        nodetool_media_store nodetool_app_host_services_fake Qt6::Gui Qt6::GuiPrivate Qt6::Qml Qt6::Quick Qt6::Test PkgConfig::FFMPEG)
    set(store_env "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
    if(TARGET nodetool-daemon)
        add_dependencies(tst_timeline_mcp_store nodetool-daemon)
        list(APPEND store_env "NODETOOL_DAEMON_PATH=$<TARGET_FILE:nodetool-daemon>")
    endif()
    add_test(NAME tst_timeline_mcp_store COMMAND tst_timeline_mcp_store)
    set_tests_properties(tst_timeline_mcp_store PROPERTIES LABELS loopback TIMEOUT 180 ENVIRONMENT "${store_env}")
endfunction()
nt_tests(nt_mcp_store_tests)
