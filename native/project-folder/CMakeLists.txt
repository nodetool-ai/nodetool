# NodeTool.ProjectFolder: the project folder notice and the document file
# banner that the node editor and the timeline show (P6 of
# docs/plans/native-apps/node-editor-panel-packages.md). The QML takes plain
# properties and signals and depends on the UI primitives only.
if(NOT TARGET nodetool_ui_primitives)
    add_subdirectory(../ui_primitives ${CMAKE_CURRENT_BINARY_DIR}/ui_primitives)
endif()
set(project_folder_qml qml/ProjectFolderNotice.qml qml/DocumentFileBanner.qml)
foreach(file ${project_folder_qml})
    get_filename_component(name ${file} NAME)
    set_source_files_properties(${file} PROPERTIES QT_RESOURCE_ALIAS ${name})
endforeach()
qt_add_library(nodetool_project_folder STATIC)
qt_add_qml_module(nodetool_project_folder
    URI NodeTool.ProjectFolder
    RESOURCE_PREFIX /qt/qml
    OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/NodeTool/ProjectFolder
    QML_FILES ${project_folder_qml})
target_link_libraries(nodetool_project_folder PUBLIC nodetool_ui_primitives Qt6::Core Qt6::Gui Qt6::Qml Qt6::Quick Qt6::QuickControls2)

# ProjectFolder, the folder model over Rows with an injected tRPC call. It needs
# the row and account foundations, so it is a second target that only a host
# with those targets builds. The timeline keeps its own ProjectFolderState.
add_library(nodetool_project_folder_host STATIC EXCLUDE_FROM_ALL src/ProjectFolder.h src/ProjectFolder.cpp)
set_target_properties(nodetool_project_folder_host PROPERTIES AUTOMOC ON)
target_include_directories(nodetool_project_folder_host PUBLIC src)
target_link_libraries(nodetool_project_folder_host PUBLIC nodetool_rows nodetool_qt_bridge nodetool_account_qt Qt6::Core Qt6::Gui)
# A host that registers ProjectFolder with QML_FOREIGN reads it from the metatypes.
qt_extract_metatypes(nodetool_project_folder_host)

if(BUILD_TESTING)
    qt_add_executable(project-folder-tests tests/tst_project_folder.cpp)
    target_link_libraries(project-folder-tests PRIVATE nodetool_project_folder nodetool_project_folderplugin Qt6::Quick Qt6::Test)
    nodetool_use_ui_primitives(project-folder-tests)
    add_test(NAME project-folder-tests COMMAND project-folder-tests)
    set_tests_properties(project-folder-tests PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
endif()
# The model over the scripted row backend, when the host has added it.
if(BUILD_TESTING AND TARGET nodetool_rows_fake AND TARGET nodetool_qt_bridge AND TARGET nodetool_account_qt)
    qt_add_executable(project-folder-rows-tests tests/tst_project_folder_rows.cpp)
    target_link_libraries(project-folder-rows-tests PRIVATE nodetool_project_folder_host nodetool_rows_fake Qt6::Test)
    add_test(NAME project-folder-rows-tests COMMAND project-folder-rows-tests)
    set_tests_properties(project-folder-rows-tests PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
endif()
