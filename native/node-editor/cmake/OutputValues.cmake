include_guard(GLOBAL)
# The typed run output values that RunOutputModel fills, MediaResolver reads and
# the output QML takes as value types.
if(NOT TARGET node_editor_output_values)
    find_package(Qt6 REQUIRED COMPONENTS Core Gui)
    add_library(node_editor_output_values STATIC
        ${CMAKE_CURRENT_LIST_DIR}/../src/run/OutputValues.cpp
        ${CMAKE_CURRENT_LIST_DIR}/../src/run/OutputValues.h)
    set_target_properties(node_editor_output_values PROPERTIES AUTOMOC ON)
    target_compile_features(node_editor_output_values PUBLIC cxx_std_20)
    target_include_directories(node_editor_output_values PUBLIC ${CMAKE_CURRENT_LIST_DIR}/../src)
    target_link_libraries(node_editor_output_values PUBLIC Qt6::Core Qt6::Gui)
endif()
