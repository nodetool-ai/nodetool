#pragma once
#include <cstdint>
extern "C" {
// During dispatch, create returns 0, dispatch/step/frame/packet calls return -2,
// and destroy is ignored.
std::uint32_t ng_create();
int ng_dispatch(std::uint32_t context, const char *request, std::uint32_t requestBytes);
const char *ng_response_pointer(std::uint32_t context);
std::uint32_t ng_response_length(std::uint32_t context);
void ng_destroy(std::uint32_t context);

// Versioned little-endian binary simulation interface (NGBI v1 input, NGBF v1 frame).
// Returns 0 on success, 1 on domain/validation error, -1 on invalid handle, -2 on reentrancy.
int ng_step_binary(std::uint32_t context, const std::uint8_t *input, std::uint32_t inputBytes);
int ng_frame_binary(std::uint32_t context, const char *sessionId, std::uint32_t sessionIdBytes);
const std::uint8_t *ng_binary_frame_pointer(std::uint32_t context);
std::uint32_t ng_binary_frame_length(std::uint32_t context);
std::uint32_t ng_binary_frame_seq(std::uint32_t context);
const char *ng_binary_error_pointer(std::uint32_t context);
std::uint32_t ng_binary_error_length(std::uint32_t context);

// Bounded multiplayer packet ingest/egress hooks for browser worker integration (A5/A9).
// ng_push_packet: returns 0 on enqueue, 1 on bounds/queue-full error, -1 invalid handle, -2 reentrant.
// ng_pop_packet: returns 1 if an outbound packet was popped, 0 if empty, -1 invalid handle, -2 reentrant.
int ng_push_packet(std::uint32_t context, const std::uint8_t *packet, std::uint32_t packetBytes);
int ng_pop_packet(std::uint32_t context);
const std::uint8_t *ng_packet_pointer(std::uint32_t context);
std::uint32_t ng_packet_length(std::uint32_t context);
}
