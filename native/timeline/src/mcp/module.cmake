# The app's MCP server: execute_code over the editor's commands, the store
# namespaces, the paid generation tools, the provider tools it forwards to the
# host's MCP endpoint and the local endpoint that nodetool-mcp-relay reaches. Only nodetool-timeline compiles these sources
# (CMakeLists.txt adds the `mcp` group and the MCP libraries), so the tests
# that compile ${NT_app} need no MCP library.
nt_sources(mcp src/mcp/TimelineMcpHost.h src/mcp/TimelineMcpHost.cpp
    src/mcp/TimelineMcpRoutes.h src/mcp/TimelineMcpRoutes.cpp src/mcp/TimelineMcpJson.h
    src/mcp/TimelineMcpStore.h src/mcp/TimelineMcpStore.cpp
    src/mcp/TimelineMcpProxy.h src/mcp/TimelineMcpProxy.cpp
    src/mcp/TimelineMcpGenerate.h src/mcp/TimelineMcpGenerate.cpp
    src/mcp/TimelineMcpUi.h src/mcp/TimelineMcpUi.cpp)
function(nt_timeline_mcp_tests)
    # An MCP client speaks to the built relay, and the relay to the host in
    # this process, over its endpoint.
    qt_add_executable(tst_timeline_mcp src/mcp/tst_timeline_mcp.cpp ${NT_mcp} ${NT_app})
    set_target_properties(tst_timeline_mcp PROPERTIES MACOSX_BUNDLE FALSE)
    target_compile_options(tst_timeline_mcp PRIVATE ${NT_WARNINGS})
    target_compile_definitions(tst_timeline_mcp PRIVATE NT_MCP_RELAY="$<TARGET_FILE:nodetool-mcp-relay>")
    target_link_libraries(tst_timeline_mcp PRIVATE nodetool_mcp_code nodetool_mcp_local nodetool_app_host_services_fake timeline_core timeline_decode timeline_audio
        timeline_server nt_juce_bridge Qt6::Gui Qt6::GuiPrivate Qt6::Qml Qt6::Quick Qt6::QuickControls2 Qt6::Test PkgConfig::FFMPEG
        ${NT_APP_PLATFORM_LIBS})
    nt_add_timeline_qml(tst_timeline_mcp OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/tst_timeline_mcp_qml/NodeTool/Timeline)
    add_dependencies(tst_timeline_mcp nodetool-mcp-relay)
    add_test(NAME tst_timeline_mcp COMMAND tst_timeline_mcp)
    set_tests_properties(tst_timeline_mcp PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software" TIMEOUT 120)
endfunction()
nt_tests(nt_timeline_mcp_tests)
# The store namespaces, the provider tool proxy and the generation tools keep their tests in files of their own.
include(${CMAKE_CURRENT_LIST_DIR}/store_tests.cmake OPTIONAL)
include(${CMAKE_CURRENT_LIST_DIR}/proxy_tests.cmake OPTIONAL)
include(${CMAKE_CURRENT_LIST_DIR}/generate_tests.cmake OPTIONAL)
include(${CMAKE_CURRENT_LIST_DIR}/ui_tests.cmake OPTIONAL)
