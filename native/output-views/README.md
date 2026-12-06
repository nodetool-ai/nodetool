# NodeTool.OutputViews (`native/output-views`)

`NodeTool.OutputViews` holds the views that show run outputs and media: images, image comparisons, galleries, audio and video previews, PCM streams, 3D models, charts, tables, text, documents, sketches and timelines. [`native/node-editor`](../node-editor/README.md) uses them in the run output panel, on canvas cards and in the property editors.

The package owns no network access. The host passes a `MediaSource` that resolves media values to local files. The package links [`nodetool_ui_primitives`](../ui_primitives/README.md), [`nodetool_code_editor`](../code-editor/README.md) and Qt Core, Gui, Qml, Quick and Multimedia.

## Targets

[CMakeLists.txt](CMakeLists.txt) works as a subproject for `add_subdirectory` and as a project of its own. It adds `../ui_primitives` and `../code-editor` when their targets are not defined.

| Target | Kind | Contents |
|---|---|---|
| `nodetool_output_values` | `STATIC` library | [src/OutputValues.h](src/OutputValues.h): the typed run output values (`OutputLocator`, `OutputModel3D`, `OutputDocument`, `OutputSketch`, `OutputTimeline`, `OutputChart`). It links Qt Core and Gui only, so a model can fill the values without Qt Quick |
| `nodetool_output_views` | `STATIC` library and QML module `NodeTool.OutputViews` | The QML components in [qml/](qml/), the registered items `AudioWaveform`, `VideoFrameView`, `ImageThumbnail`, `Model3DView`, `ChartView`, `LiveAudioVisualizer`, `MediaGalleryModel`, `MediaViewerHost`, `MediaClipboard`, the `OutputStyle` singleton and the PCM player ([src/PcmStream.h](src/PcmStream.h)) |
| `nodetool_output_viewsplugin` | Static QML plugin | Import it with `Q_IMPORT_QML_PLUGIN(NodeTool_OutputViewsPlugin)` |
| `output-views-pcm-tests`, `output-views-gallery-tests` | Test executables (`BUILD_TESTING`) | [tests/tst_pcm_stream.cpp](tests/tst_pcm_stream.cpp), [tests/tst_media_gallery_model.cpp](tests/tst_media_gallery_model.cpp) |

## Interface

The components load as `qrc:/qt/qml/NodeTool/OutputViews/<Name>.qml` or through `import NodeTool.OutputViews`. Every component that shows media takes `property MediaSource resolver`.

`nodetool::outputviews::MediaSource` ([src/MediaSource.h](src/MediaSource.h)) is an abstract `QObject`, registered as an uncreatable QML type. The views call `resolve(key, value)`, `cancel`, `release`, `resolvedText`, `resolvedBytes`, `suggestedFilename`, `saveResolved`, `saveToAssets`, `saveText` and `saveTextToAssets`, and listen to `resolved`, `failed`, `cleared`, `saved`, `saveFailed`, `assetSaved` and `assetSaveFailed`. The node editor implements it in `MediaResolver` ([src/media/MediaResolver.h](../node-editor/src/media/MediaResolver.h)).

`PcmStream` plays the audio chunks of a run output. The host decodes each wire chunk with `PcmChunk::fromJson` and passes it to `PcmStream::append`. `PcmQueue` plays one stream at a time. The node editor's `RunOutputModel` owns the streams.

## Ownership and threading

The host owns the `MediaSource` and keeps it alive while a view uses it. The views and items run on the UI thread. `AudioWaveform` reads a local WAV file on a worker `std::jthread` that it owns and stops in its destructor. `PcmStream` owns its sink and timers by value. A `PcmQueue` holds `QPointer`s to its streams, so a destroyed stream leaves the queue.

## Tests

```bash
ctest --test-dir <build> -R '^output-views-' --output-on-failure
```

The package tests drive `PcmBuffer`, `PcmStream` and `MediaGalleryModel` offscreen with a recording sink. The node editor keeps the tests that need its window or `RunOutputModel`: `node_editor_pcm`, `node_editor_live_audio_visualizer`, `node_editor_media_ui`, `node_editor_output_renderers`, `node_editor_image_comparison` and the media card tests.
