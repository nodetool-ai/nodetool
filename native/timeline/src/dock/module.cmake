# The timeline's dock policy and store on NodeTool.Dock (native/dock).
nt_qml_sources(src/dock/TimelineDockPolicy.h src/dock/TimelineDockPolicy.cpp
    src/dock/TimelineDockStore.h src/dock/TimelineDockStore.cpp src/dock/DockKeyActions.cpp)

function(nt_dock_tests)
    qt_add_executable(tst_dockmodel src/dock/tst_dockmodel.cpp src/dock/TimelineDockPolicy.h src/dock/TimelineDockPolicy.cpp)
    set_target_properties(tst_dockmodel PROPERTIES MACOSX_BUNDLE FALSE)
    target_link_libraries(tst_dockmodel PRIVATE nodetool_dock_conformance Qt6::Core)
    add_test(NAME dock_conformance COMMAND node ${CMAKE_CURRENT_SOURCE_DIR}/src/dock/dock-conformance.mjs $<TARGET_FILE:tst_dockmodel>)
endfunction()
nt_tests(nt_dock_tests)

function(nt_dock_store_tests)
    qt_add_executable(tst_dockstore src/dock/tst_dockstore.cpp
        src/dock/TimelineDockPolicy.h src/dock/TimelineDockPolicy.cpp src/dock/TimelineDockStore.h src/dock/TimelineDockStore.cpp)
    set_target_properties(tst_dockstore PROPERTIES MACOSX_BUNDLE FALSE)
    target_include_directories(tst_dockstore PRIVATE src)
    target_link_libraries(tst_dockstore PRIVATE timeline_core nodetool_dock Qt6::Qml Qt6::Test)
    add_test(NAME tst_dockstore COMMAND tst_dockstore)
endfunction()
nt_tests(nt_dock_store_tests)

function(nt_dock_ui_tests)
    qt_add_executable(tst_dockui src/dock/tst_dockui.cpp ${NT_app})
    set_target_properties(tst_dockui PROPERTIES MACOSX_BUNDLE FALSE)
    target_link_libraries(tst_dockui PRIVATE timeline_core timeline_decode timeline_audio timeline_server
        Qt6::Gui Qt6::GuiPrivate Qt6::Qml Qt6::Quick Qt6::QuickControls2 Qt6::Test PkgConfig::FFMPEG ${NT_APP_PLATFORM_LIBS})
    nt_add_timeline_qml(tst_dockui OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/tst_dockui_qml/NodeTool/Timeline)
    qt_add_resources(tst_dockui dock_sync_banner PREFIX /nodetool/sync BASE src/server/sync
        FILES src/server/sync/ExternalConflictsBanner.qml)
    add_test(NAME tst_dockui COMMAND tst_dockui)
    set_tests_properties(tst_dockui PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
endfunction()
nt_tests(nt_dock_ui_tests)
