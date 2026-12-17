# NodeTool.OutputViews: the run output and media views (P3 of
# docs/plans/native-apps/node-editor-panel-packages.md). The host passes a
# MediaSource that resolves media values. The package does no network access.
cmake_minimum_required(VERSION 3.22)
if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
    project(NodeToolOutputViews LANGUAGES CXX)
    set(CMAKE_CXX_STANDARD 20)
    set(CMAKE_CXX_STANDARD_REQUIRED ON)
    include(CTest)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Core Gui Qml Quick QuickControls2 Svg Multimedia Test)
    qt_standard_project_setup(REQUIRES 6.12)
endif()
find_package(Qt6 6.12 REQUIRED COMPONENTS Core Gui Qml Quick Multimedia)
if(NOT TARGET nodetool_ui_primitives)
    add_subdirectory(../ui_primitives ${CMAKE_CURRENT_BINARY_DIR}/ui_primitives EXCLUDE_FROM_ALL)
endif()
if(NOT TARGET nodetool_code_editor)
    add_subdirectory(../code-editor ${CMAKE_CURRENT_BINARY_DIR}/code-editor EXCLUDE_FROM_ALL)
endif()

# The typed run output values. A host links them without Qt Quick.
add_library(nodetool_output_values STATIC src/OutputValues.cpp src/OutputValues.h)
set_target_properties(nodetool_output_values PROPERTIES AUTOMOC ON)
target_compile_features(nodetool_output_values PUBLIC cxx_std_20)
target_include_directories(nodetool_output_values PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_link_libraries(nodetool_output_values PUBLIC Qt6::Core Qt6::Gui)
qt_extract_metatypes(nodetool_output_values)

set(output_views_qml
    qml/ChartOutput.qml qml/DataframeOutput.qml qml/DocumentOutput.qml qml/ImageComparisonOutput.qml
    qml/ImageViewer.qml qml/MediaGallery.qml qml/MediaPreview.qml qml/Model3DOutput.qml
    qml/ObjectOutput.qml qml/RichOutput.qml qml/SketchOutput.qml qml/TextOutput.qml qml/TimelineOutput.qml)
foreach(file ${output_views_qml})
    get_filename_component(name ${file} NAME)
    set_source_files_properties(${file} PROPERTIES QT_RESOURCE_ALIAS ${name})
endforeach()
qt_add_library(nodetool_output_views STATIC)
qt_add_qml_module(nodetool_output_views
    URI NodeTool.OutputViews
    CLASS_NAME NodeTool_OutputViewsPlugin
    RESOURCE_PREFIX /qt/qml
    OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/NodeTool/OutputViews
    QML_FILES ${output_views_qml}
    SOURCES
        src/OutputViewsQmlTypes.h src/MediaSource.h src/MediaHelpers.h
        src/OutputStyle.cpp src/OutputStyle.h
        src/AudioWaveform.cpp src/AudioWaveform.h
        src/VideoFrameView.cpp src/VideoFrameView.h
        src/Model3DView.cpp src/Model3DView.h
        src/ChartView.cpp src/ChartView.h src/RasterItem.h
        src/PcmStream.cpp src/PcmStream.h src/AudioVisualAnalysis.h
        src/LiveAudioVisualizer.cpp src/LiveAudioVisualizer.h
        src/MediaGalleryModel.cpp src/MediaGalleryModel.h)
target_include_directories(nodetool_output_views PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_link_libraries(nodetool_output_views PUBLIC nodetool_output_values nodetool_ui_primitives nodetool_code_editor nodetool_code_editorplugin
    Qt6::Core Qt6::Gui Qt6::Qml Qt6::Quick Qt6::Multimedia)

if(BUILD_TESTING)
    qt_add_executable(output-views-pcm-tests tests/tst_pcm_stream.cpp)
    target_link_libraries(output-views-pcm-tests PRIVATE nodetool_output_views Qt6::Test)
    add_test(NAME output-views-pcm-tests COMMAND output-views-pcm-tests)
    qt_add_executable(output-views-gallery-tests tests/tst_media_gallery_model.cpp)
    target_link_libraries(output-views-gallery-tests PRIVATE nodetool_output_views Qt6::Test)
    add_test(NAME output-views-gallery-tests COMMAND output-views-gallery-tests)
    set_tests_properties(output-views-pcm-tests output-views-gallery-tests PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
endif()
