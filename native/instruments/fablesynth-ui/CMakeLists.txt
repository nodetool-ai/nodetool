# Device editors copied from FableSynth (juce/source/ui, bass/, drum/), cut to
# the parameters that the native timeline instruments implement. No DSP.
add_library(nt_fablesynth_ui STATIC
    Parameter.h Parameter.cpp
    ParameterSource.h ParameterSource.cpp
    Theme.h Format.h LookAndFeel.h
    Controls.h Controls.cpp
    DeviceEditors.h DeviceEditors.cpp)
target_include_directories(nt_fablesynth_ui PUBLIC ${CMAKE_CURRENT_SOURCE_DIR})
target_link_libraries(nt_fablesynth_ui PUBLIC nt_instruments_juce)
