# Pure C++20 CPU glTF/GLB loader, meshopt decoder, pose evaluator, and camera math
# live in native/timeline-player (nodetool_timeline_scene, Qt6::Core only).
# The QRhi 3D renderer, async cache, Model3dSource, and hook registrations live in
# nodetool_timeline_decode with startup registrar nodetool_timeline_render3d_registrar.
set(NT_RENDER3D_REGISTRAR $<TARGET_OBJECTS:nodetool_timeline_render3d_registrar>)
nt_sources(app ${NT_RENDER3D_REGISTRAR})

function(nt_render3d_tests)
    nt_qt_test(tst_render3d_cpu
        SOURCES src/render3d/tst_render3d_cpu.cpp
        LIBS nodetool_timeline_scene Qt6::Test)
    set_tests_properties(tst_render3d_cpu PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")

    qt_add_executable(tst_render3d_gpu src/render3d/tst_render3d_gpu.cpp ${NT_RENDER3D_REGISTRAR})
    set_target_properties(tst_render3d_gpu PROPERTIES MACOSX_BUNDLE FALSE AUTOMOC ON)
    target_link_libraries(tst_render3d_gpu PRIVATE timeline_decode nodetool_timeline_hooks
        Qt6::Gui Qt6::GuiPrivate Qt6::Test)
    add_test(NAME tst_render3d_gpu COMMAND tst_render3d_gpu)
    set_tests_properties(tst_render3d_gpu PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
endfunction()
nt_tests(nt_render3d_tests)
