nt_sources(core src/ai/catalog/ModelCatalog.h src/ai/catalog/ModelCatalog.cpp)
nt_qml_sources(src/ai/catalog/ModelCatalogController.h src/ai/catalog/ModelCatalogController.cpp)

function(nt_ai_catalog_tests)
    qt_add_executable(tst_ai_catalog src/ai/catalog/tst_catalog.cpp)
    target_link_libraries(tst_ai_catalog PRIVATE timeline_core Qt6::Test)
    add_test(NAME tst_ai_catalog COMMAND tst_ai_catalog)
    qt_add_executable(tst_ai_catalogserver src/ai/catalog/tst_catalogserver.cpp
        src/ai/catalog/ModelCatalogController.h src/ai/catalog/ModelCatalogController.cpp
        src/ai/catalog/EntityReferenceController.h src/ai/catalog/EntityReferenceController.cpp)
    target_include_directories(tst_ai_catalogserver PRIVATE tests)
    target_link_libraries(tst_ai_catalogserver PRIVATE timeline_server nodetool_model_picker nodetool_qt_bridge Qt6::Qml Qt6::Test)
    add_test(NAME tst_ai_catalogserver COMMAND tst_ai_catalogserver)
    # The picker against the scripted Providers group (services_fake.h).
    qt_add_executable(tst_ai_catalogfake src/ai/catalog/tst_catalogfake.cpp
        src/ai/catalog/ModelCatalogController.h src/ai/catalog/ModelCatalogController.cpp)
    target_link_libraries(tst_ai_catalogfake PRIVATE timeline_server nodetool_model_picker nodetool_qt_bridge
        nodetool_app_host_services_fake Qt6::Qml Qt6::Test)
    add_test(NAME tst_ai_catalogfake COMMAND tst_ai_catalogfake)
    # The picker of a local project on the provider sidecar (tests/sidecar_stub.mjs)
    # and the real daemon as the local owner.
    qt_add_executable(tst_ai_catalogsidecar src/ai/catalog/tst_catalogsidecar.cpp
        src/ai/catalog/ModelCatalogController.h src/ai/catalog/ModelCatalogController.cpp)
    set_target_properties(tst_ai_catalogsidecar PROPERTIES MACOSX_BUNDLE FALSE)
    target_compile_definitions(tst_ai_catalogsidecar PRIVATE NT_SIDECAR_STUB="${CMAKE_CURRENT_SOURCE_DIR}/tests/sidecar_stub.mjs")
    target_link_libraries(tst_ai_catalogsidecar PRIVATE timeline_server nodetool_model_picker nodetool_qt_bridge Qt6::Qml Qt6::Test)
    set(catalog_sidecar_env "QT_QPA_PLATFORM=offscreen")
    if(TARGET nodetool-daemon)
        add_dependencies(tst_ai_catalogsidecar nodetool-daemon)
        list(APPEND catalog_sidecar_env "NODETOOL_DAEMON_PATH=$<TARGET_FILE:nodetool-daemon>")
    endif()
    add_test(NAME tst_ai_catalogsidecar COMMAND tst_ai_catalogsidecar)
    set_tests_properties(tst_ai_catalogsidecar PROPERTIES
        LABELS loopback TIMEOUT 120 RESOURCE_LOCK nt_sidecar ENVIRONMENT "${catalog_sidecar_env}")
endfunction()
nt_tests(nt_ai_catalog_tests)
nt_qml_sources(src/ai/catalog/EntityReferenceController.h src/ai/catalog/EntityReferenceController.cpp)
