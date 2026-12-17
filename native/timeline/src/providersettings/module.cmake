nt_qml_sources(src/providersettings/TimelineProviderSource.h src/providersettings/TimelineProviderSource.cpp)
function(nt_providersettings_tests)
    qt_add_executable(tst_providersettings src/providersettings/tst_providersettings.cpp
        src/providersettings/TimelineProviderSource.h src/providersettings/TimelineProviderSource.cpp)
    target_link_libraries(tst_providersettings PRIVATE timeline_core timeline_server nodetool_provider_settings Qt6::Qml Qt6::Test)
    add_test(NAME tst_providersettings COMMAND tst_providersettings)
    set_tests_properties(tst_providersettings PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
endfunction()
nt_tests(nt_providersettings_tests)
