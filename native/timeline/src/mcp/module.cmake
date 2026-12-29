# Internal dev/CI UI remote-control server (NT_UI_CONTROL=1): only
# nodetool-timeline compiles these sources (CMakeLists.txt adds the `mcp`
# group and nodetool_mcp_local), so tests compiling ${NT_app} need no MCP library.
nt_sources(mcp src/mcp/TimelineMcpUi.h src/mcp/TimelineMcpUi.cpp)
include(${CMAKE_CURRENT_LIST_DIR}/ui_tests.cmake OPTIONAL)
