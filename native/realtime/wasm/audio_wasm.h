#ifndef NT_REALTIME_WASM_AUDIO_H
#define NT_REALTIME_WASM_AUDIO_H
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Opaque browser audio engine handle. Single-threaded ownership: prepare calls
// run outside quantum processing; quantum calls allocate nothing (RT-N2, 10.5).
typedef struct nt_rt_audio_engine nt_rt_audio_engine;

nt_rt_audio_engine* nt_rt_audio_create(void);
void nt_rt_audio_destroy(nt_rt_audio_engine* engine);

// Staging prepared planar float32 PCM buffer slots for the next load_plan call.
void nt_rt_audio_clear_slots(nt_rt_audio_engine* engine);
uint32_t nt_rt_audio_stage_slot(
    nt_rt_audio_engine* engine,
    const char* id,
    uint32_t id_len,
    uint32_t sample_rate,
    uint32_t channels,
    const float* planar_pcm,
    uint32_t sample_count);

// Parses, validates, and activates the audio + audio-control projection of a
// plan IR JSON document. Rejections leave any active plan unchanged.
uint32_t nt_rt_audio_load_plan(
    nt_rt_audio_engine* engine,
    const char* plan_json,
    uint32_t json_len);

const char* nt_rt_audio_last_error(const nt_rt_audio_engine* engine);
void nt_rt_audio_reset(nt_rt_audio_engine* engine);
void nt_rt_audio_set_tempo(nt_rt_audio_engine* engine, double beats_per_second);

// Active plan metadata.
uint32_t nt_rt_audio_has_plan(const nt_rt_audio_engine* engine);
uint32_t nt_rt_audio_sample_rate(const nt_rt_audio_engine* engine);
uint32_t nt_rt_audio_quantum(const nt_rt_audio_engine* engine);
uint32_t nt_rt_audio_channels(const nt_rt_audio_engine* engine);
uint32_t nt_rt_audio_sink_count(const nt_rt_audio_engine* engine);
// Index of the first sink with kind == "device", or -1 when the plan has no
// device playback sink (e.g. tap-only analysis plans; A8/S8).
int32_t nt_rt_audio_playback_sink_index(const nt_rt_audio_engine* engine);
uint32_t nt_rt_audio_sink_is_device(const nt_rt_audio_engine* engine, uint32_t sink_index);
uint32_t nt_rt_audio_node_count(const nt_rt_audio_engine* engine);
uint32_t nt_rt_audio_param_count(const nt_rt_audio_engine* engine);
const uint32_t* nt_rt_audio_param_slot_ids(const nt_rt_audio_engine* engine);
float* nt_rt_audio_param_buffer(nt_rt_audio_engine* engine);

// Zero-allocation quantum hot path.
uint32_t nt_rt_audio_set_param_by_index(nt_rt_audio_engine* engine, uint32_t index, float value);
uint32_t nt_rt_audio_set_param_by_slot(nt_rt_audio_engine* engine, uint32_t slot_id, float value);
uint32_t nt_rt_audio_push_event(
    nt_rt_audio_engine* engine,
    uint32_t node,
    uint32_t type,
    double stream_frame,
    double value);
uint32_t nt_rt_audio_process_quantum(nt_rt_audio_engine* engine, uint32_t valid_snapshot);

// Borrowed planar float32 output of length channels * quantum inside linear memory.
const float* nt_rt_audio_sink_ptr(const nt_rt_audio_engine* engine, uint32_t sink_index);
float nt_rt_audio_meter_peak(const nt_rt_audio_engine* engine, uint32_t node_index, uint32_t channel);
float nt_rt_audio_meter_rms(const nt_rt_audio_engine* engine, uint32_t node_index, uint32_t channel);
double nt_rt_audio_stream_frame(const nt_rt_audio_engine* engine);
uint32_t nt_rt_audio_non_finite_count(const nt_rt_audio_engine* engine);
uint32_t nt_rt_audio_late_event_count(const nt_rt_audio_engine* engine);
uint32_t nt_rt_audio_dropped_event_count(const nt_rt_audio_engine* engine);
uint32_t nt_rt_audio_linked_states(const nt_rt_audio_engine* engine);

#ifdef __cplusplus
}
#endif
#endif
