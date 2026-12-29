# tst_timeline_mcp_ui: the ui_* tools of the MCP server's UI remote control
# (TimelineMcpUi) on a small QML window, offscreen, through the built
# nodetool-mcp-relay. It compiles the UI tools alone, so it needs no
# timeline library and no QML module of the app.
function(nt_timeline_mcp_ui_tests)
    if(NOT TARGET nodetool_mcp_local OR NOT TARGET nodetool-mcp-relay)
        return()
    endif()
    qt_add_executable(tst_timeline_mcp_ui src/mcp/tests/tst_timeline_mcp_ui.cpp src/mcp/TimelineMcpUi.h src/mcp/TimelineMcpUi.cpp)
    set_target_properties(tst_timeline_mcp_ui PROPERTIES MACOSX_BUNDLE FALSE)
    target_compile_options(tst_timeline_mcp_ui PRIVATE ${NT_WARNINGS})
    target_include_directories(tst_timeline_mcp_ui PRIVATE src)
    target_compile_definitions(tst_timeline_mcp_ui PRIVATE NT_MCP_RELAY="$<TARGET_FILE:nodetool-mcp-relay>")
    target_link_libraries(tst_timeline_mcp_ui PRIVATE nodetool_mcp_local Qt6::Gui Qt6::GuiPrivate Qt6::Qml Qt6::Quick
        Qt6::QuickControls2 Qt6::Test)
    add_dependencies(tst_timeline_mcp_ui nodetool-mcp-relay)
    add_test(NAME tst_timeline_mcp_ui COMMAND tst_timeline_mcp_ui)
    set_tests_properties(tst_timeline_mcp_ui PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software" TIMEOUT 120)
endfunction()
nt_tests(nt_timeline_mcp_ui_tests)
