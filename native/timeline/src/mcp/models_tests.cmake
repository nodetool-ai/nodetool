# tst_timeline_mcp_models: list_providers, find_model and list_models of the
# MCP server against the scripted Providers of app-host (services_fake.h). No
# daemon, no sidecar and no network.
function(nt_timeline_mcp_models_tests)
    if(NOT TARGET nodetool_mcp OR NOT TARGET nodetool_app_host_services_fake)
        return()
    endif()
    qt_add_executable(tst_timeline_mcp_models src/mcp/tests/tst_timeline_mcp_models.cpp
        src/mcp/TimelineMcpModels.h src/mcp/TimelineMcpModels.cpp)
    set_target_properties(tst_timeline_mcp_models PROPERTIES MACOSX_BUNDLE FALSE)
    target_compile_options(tst_timeline_mcp_models PRIVATE ${NT_WARNINGS})
    target_include_directories(tst_timeline_mcp_models PRIVATE src)
    target_link_libraries(tst_timeline_mcp_models PRIVATE nodetool_mcp nodetool_app_host_services_fake nodetool_qt_bridge Qt6::Core Qt6::Test)
    add_test(NAME tst_timeline_mcp_models COMMAND tst_timeline_mcp_models)
    set_tests_properties(tst_timeline_mcp_models PROPERTIES TIMEOUT 60 ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
endfunction()
nt_tests(nt_timeline_mcp_models_tests)
