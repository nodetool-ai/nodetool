#ifndef NT_JUCE_HARFBUZZ_CPP_LINKAGE_H
#define NT_JUCE_HARFBUZZ_CPP_LINKAGE_H

// Isolate JUCE's bundled HarfBuzz from system harfbuzz::harfbuzz (linked by
// timeline-player/render2d). Leaving HB_BEGIN_DECLS and HB_END_DECLS empty
// gives JUCE's bundled hb_* functions C++ name mangling instead of C linkage,
// preventing duplicate-symbol errors against harfbuzz.dll under lld-link on
// Windows and ODR collisions with libharfbuzz on Linux and macOS.
#ifdef __cplusplus
#  ifndef HB_BEGIN_DECLS
#    define HB_BEGIN_DECLS
#    define HB_END_DECLS
#  endif
#endif

#endif
