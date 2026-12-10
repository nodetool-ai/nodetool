# tst_timeline_mcp_proxy: the provider tools that the MCP server forwards to
# the host's MCP endpoint, against the scripted Providers of app-host
# (services_fake.h), and the remote path to a loopback HTTP stub. No daemon
# and no sidecar.
function(nt_timeline_mcp_proxy_tests)
    if(NOT TARGET nodetool_mcp OR NOT TARGET nodetool_app_host_services_fake)
        return()
    endif()
    qt_add_executable(tst_timeline_mcp_proxy src/mcp/tests/tst_timeline_mcp_proxy.cpp
        src/mcp/TimelineMcpProxy.h src/mcp/TimelineMcpProxy.cpp)
    set_target_properties(tst_timeline_mcp_proxy PROPERTIES MACOSX_BUNDLE FALSE)
    target_compile_options(tst_timeline_mcp_proxy PRIVATE ${NT_WARNINGS})
    target_include_directories(tst_timeline_mcp_proxy PRIVATE src)
    target_link_libraries(tst_timeline_mcp_proxy PRIVATE nodetool_mcp nodetool_app_host_services_fake nodetool_qt_bridge Qt6::Core Qt6::Network Qt6::Test)
    add_test(NAME tst_timeline_mcp_proxy COMMAND tst_timeline_mcp_proxy)
    set_tests_properties(tst_timeline_mcp_proxy PROPERTIES TIMEOUT 60 ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
endfunction()
nt_tests(nt_timeline_mcp_proxy_tests)
