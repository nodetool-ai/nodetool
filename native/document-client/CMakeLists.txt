if(NOT TARGET nodetool_document_service_client)
    add_library(nodetool_document_service_client STATIC
        "${CMAKE_CURRENT_LIST_DIR}/documentservice/DocumentServiceClient.cpp"
        "${CMAKE_CURRENT_LIST_DIR}/documentservice/DocumentServiceClient.h")
    set_target_properties(nodetool_document_service_client PROPERTIES AUTOMOC ON)
    target_compile_features(nodetool_document_service_client PUBLIC cxx_std_20)
    target_include_directories(nodetool_document_service_client PUBLIC "${CMAKE_CURRENT_LIST_DIR}/")
    target_link_libraries(nodetool_document_service_client PUBLIC Qt6::Core Qt6::Network)
endif()
