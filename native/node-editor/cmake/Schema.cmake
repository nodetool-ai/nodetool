include_guard(GLOBAL)
include(${CMAKE_CURRENT_LIST_DIR}/../../cmake/Immer.cmake)
if(NOT TARGET node_editor_schema)
    add_library(node_editor_schema STATIC
        ${CMAKE_CURRENT_LIST_DIR}/../src/model/generated/NodeEditorSchema.cpp
        ${CMAKE_CURRENT_LIST_DIR}/../src/model/generated/NodeEditorSchema.h)
    target_compile_features(node_editor_schema PUBLIC cxx_std_20)
    target_include_directories(node_editor_schema PUBLIC ${CMAKE_CURRENT_LIST_DIR}/../src)
    target_link_libraries(node_editor_schema PUBLIC Qt6::Core immer)
endif()
