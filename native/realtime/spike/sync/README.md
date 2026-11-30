# WP04 recording analyzer

Record a repeated click and flash with a camera that captures both sound and
picture. Keep the flash region unobscured and include dark/silent lead-in.
Use a fixed exposure, document the camera frame rate and speaker distance, and
record the camera's own A/V calibration separately. This analyzer does not
subtract acoustic propagation or camera skew.

Save a configuration such as:

```json
{
  "roi": [100, 100, 200, 200],
  "audioThreshold": 0.5,
  "flashThreshold": 0.7,
  "gapSec": 0.4,
  "maximumOffsetSec": 0.2
}
```

`roi` is `[x, y, width, height]` in the decoded, oriented video. Thresholds are
normalized amplitude and mean RGB brightness. The gap suppresses ringing.
Choose the pairing window below half the interval between clicks, then review
the detected onsets against the recording. Incorrect thresholds can identify
background sounds or exposure changes.

```sh
node native/realtime/spike/sync/analyze.mjs recording.mov config.json result.json
node --test native/realtime/spike/sync/analyze.test.mjs
```

The repository runtime decodes in process. Audio samples retain frame PTS and
video retains presentation timestamps, including differences between stream
start times. The analyzer rejects missing, ambiguous or unequal onset sequences.
It needs at least three pairs. Positive offsets mean picture follows sound at
the camera. The largest observed video-frame interval is reported as a sampling
limit, not as a calibrated uncertainty bound.

The synthetic test verifies a known stream offset through actual media encoding
and decoding. It is not a physical sync measurement.

## Combined WP01 + WP02 producer (macOS)

Build and run `realtime-wp04-sync-spike` to produce repeated synchronized audio
clicks and full-window white flashes on macOS (CoreAudio + Qt container window
with a wgpu-native Metal `Fifo` surface):

```sh
cmake -S native/realtime -B native/realtime/build -G Ninja \
  -DCMAKE_BUILD_TYPE=Release -DNT_REALTIME_OFFLINE_GPU=ON \
  -DNT_REALTIME_BUILD_MACOS_SURFACE_SPIKE=ON \
  -DCMAKE_PREFIX_PATH=/opt/homebrew/opt/qt
cmake --build native/realtime/build --target realtime-wp04-sync-spike
./native/realtime/build/realtime-wp04-sync-spike --seconds 12 --lead-in 1.5 --interval 1.0
```

Record the screen and speakers with a phone camera (fixed exposure, high frame
rate such as 120 or 240 fps) while the program runs, then analyze the recording
with `analyze.mjs` to measure the physical D7h sound-to-picture offset.
