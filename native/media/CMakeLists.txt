if(NOT TARGET nodetool_ui_primitives)
    add_subdirectory(../ui_primitives ${CMAKE_CURRENT_BINARY_DIR}/ui_primitives)
endif()
qt_add_library(nodetool_media STATIC)
qt_add_qml_module(nodetool_media
    URI NodeTool.Media
    RESOURCE_PREFIX /qt/qml
    OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/NodeTool/Media
    QML_FILES qml/SwipePager.qml qml/AssetGallery.qml qml/AssetGrid.qml qml/AssetItem.qml qml/AssetContext.js qml/GridReflow.qml qml/GridGlide.qml qml/StableImage.qml qml/LibraryPanel.qml
    SOURCES src/AssetListModel.h src/AssetListModel.cpp)
target_link_libraries(nodetool_media PUBLIC nodetool_ui_primitives)
target_include_directories(nodetool_media PUBLIC src)
target_link_libraries(nodetool_media PUBLIC Qt6::Core Qt6::Qml Qt6::Quick Qt6::QuickControls2)
if(BUILD_TESTING)
    qt_add_executable(media-tests tests/tst_media.cpp)
    target_link_libraries(media-tests PRIVATE nodetool_media nodetool_mediaplugin Qt6::Test Qt6::Quick)
    nodetool_use_ui_primitives(media-tests)
    add_test(NAME media-tests COMMAND media-tests)
    set_tests_properties(media-tests PROPERTIES
        ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
endif()

# AssetLibrary, the library panel's model over Rows with an injected server
# call (P4 of docs/plans/native-apps/node-editor-panel-packages.md). It needs
# the row foundations, so it is a second target that only a host with them
# builds, and nodetool_media stays free of them. LibraryPanel.qml is in
# NodeTool.Media and takes it as `library`.
add_library(nodetool_media_library STATIC EXCLUDE_FROM_ALL src/AssetLibrary.h src/AssetLibrary.cpp)
set_target_properties(nodetool_media_library PROPERTIES AUTOMOC ON)
target_link_libraries(nodetool_media_library PUBLIC nodetool_media nodetool_rows nodetool_qt_bridge Qt6::Core)
# A host that registers AssetLibrary with QML_FOREIGN reads it from the metatypes.
qt_extract_metatypes(nodetool_media_library)
# tests/tst_media_library.cpp drives it over the scripted row backend. The node
# editor registers it as media-library-tests, because it adds the row targets
# after this directory.
