nt_sources(core src/assets/AssetClip.h src/assets/AssetClip.cpp)
nt_sources(core src/assets/AssetWav.h src/assets/AssetWav.cpp)
nt_sources(core src/assets/AssetDrop.h src/assets/AssetDrop.cpp)
nt_qml_sources(src/assets/AssetRegistration.cpp)
nt_sources(app src/assets/AssetPanels.cpp)
nt_qml_sources(src/assets/AssetBrowser.h src/assets/AssetBrowser.cpp
    src/assets/ClipMediaResolver.h src/assets/ClipMediaResolver.cpp)
cmake_language(DEFER CALL target_link_libraries timeline_server PUBLIC timeline_audio)
nt_sources(server src/assets/AssetAudio.h src/assets/AssetAudio.cpp)
nt_sources(server src/assets/AssetMedia.h src/assets/AssetMedia.cpp)
nt_sources(server src/assets/AssetImport.h src/assets/AssetImport.cpp
    src/assets/AssetDuration.h src/assets/AssetDuration.cpp)

function(nt_assets_tests)
    qt_add_executable(nt_assets_oracle src/assets/AssetOracle.cpp src/assets/AssetRegistration.cpp)
    set_target_properties(nt_assets_oracle PROPERTIES MACOSX_BUNDLE FALSE)
    target_link_libraries(nt_assets_oracle PRIVATE timeline_core)
    qt_add_executable(tst_assets src/assets/tst_assets.cpp src/assets/AssetRegistration.cpp
        src/model/TimelineModel.h src/model/TimelineModel.cpp
        src/audio/automation/AutomationRecorder.h
        src/audio/automation/AutomationRecorder.cpp
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.h
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.cpp
        src/model/TrackListModel.h src/model/TrackListModel.cpp)
    target_link_libraries(tst_assets PRIVATE timeline_audio timeline_core Qt6::Gui Qt6::Qml Qt6::Test)
    add_test(NAME tst_assets COMMAND tst_assets)
    set_tests_properties(tst_assets PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    qt_add_executable(nt_assets_import src/assets/AssetImportCli.cpp)
    target_link_libraries(nt_assets_import PRIVATE timeline_server)
    add_test(NAME assets_import_server COMMAND node ${CMAKE_CURRENT_SOURCE_DIR}/src/assets/import-server.test.mjs $<TARGET_FILE:nt_assets_import> $<TARGET_FILE:tst_assetbrowser>)
    set_tests_properties(assets_import_server PROPERTIES SKIP_RETURN_CODE 77 ENVIRONMENT "QT_QPA_PLATFORM=offscreen" TIMEOUT 360)
    qt_add_executable(tst_assetbrowser src/assets/tst_assetbrowser.cpp src/assets/AssetPanels.cpp)
    set_target_properties(tst_assetbrowser PROPERTIES MACOSX_BUNDLE FALSE)
    target_link_libraries(tst_assetbrowser PRIVATE timeline_core timeline_decode timeline_server gr_sqlite
        Qt6::Gui Qt6::GuiPrivate Qt6::Qml Qt6::Quick Qt6::QuickControls2 Qt6::Test PkgConfig::FFMPEG ${NT_APP_PLATFORM_LIBS})
    nt_add_timeline_qml(tst_assetbrowser OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/tst_assetbrowser_qml/NodeTool/Timeline)
    set(assetbrowser_env "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
    if(TARGET nodetool-daemon)
        add_dependencies(tst_assetbrowser nodetool-daemon)
        list(APPEND assetbrowser_env "NODETOOL_DAEMON_PATH=$<TARGET_FILE:nodetool-daemon>")
    endif()
    add_test(NAME tst_assetbrowser COMMAND tst_assetbrowser)
    set_tests_properties(tst_assetbrowser PROPERTIES ENVIRONMENT "${assetbrowser_env}")
    # The asset write group of the host (nodetool/app_host/assets.h), with a
    # real daemon when one is built here.
    qt_add_executable(tst_assetwrites src/assets/tst_assetwrites.cpp)
    set_target_properties(tst_assetwrites PROPERTIES MACOSX_BUNDLE FALSE AUTOMOC ON)
    target_link_libraries(tst_assetwrites PRIVATE nodetool_app_host Qt6::Network Qt6::Test)
    set(assetwrites_env "QT_QPA_PLATFORM=offscreen")
    if(TARGET nodetool-daemon)
        add_dependencies(tst_assetwrites nodetool-daemon)
        list(APPEND assetwrites_env "NODETOOL_DAEMON_PATH=$<TARGET_FILE:nodetool-daemon>")
    endif()
    add_test(NAME tst_assetwrites COMMAND tst_assetwrites)
    set_tests_properties(tst_assetwrites PROPERTIES ENVIRONMENT "${assetwrites_env}" TIMEOUT 120)
endfunction()
nt_tests(nt_assets_tests)
