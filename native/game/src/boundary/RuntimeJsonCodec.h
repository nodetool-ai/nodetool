#pragma once
#include "NativeGameJsonCodec.h"
#include "core/RuntimeTypes.h"
#include <nlohmann/json.hpp>
#include <map>
#include <string>
#include <vector>

namespace nodetool::game::boundary {

using Json = nlohmann::json;

TickInput tickInputFromJson(const Json &value);
Json tickInputToJson(const TickInput &input);

MovementIntent movementIntentFromJson(const Json &value, bool is2D);
Json movementIntentToJson(const MovementIntent &intent);
Json movementIntentsToJson(const std::map<std::string, MovementIntent> &intents);

RuntimeEntity3D runtimeEntity3DFromJson(const Json &value);
Json runtimeEntity3DToJson(const RuntimeEntity3D &entity);
RuntimeEntity2D runtimeEntity2DFromJson(const Json &value);
Json runtimeEntity2DToJson(const RuntimeEntity2D &entity);
RuntimeEntity runtimeEntityFromJson(const Json &value, bool is2D);
Json runtimeEntityToJson(const RuntimeEntity &entity);

SpatialEntityState spatialEntityStateFromJson(const Json &value, bool is2D);
Json spatialEntityStateToJson(const SpatialEntityState &state);

ContactEvent contactEventFromJson(const Json &value);
Json contactEventToJson(const ContactEvent &event);

SpatialQuery spatialQueryFromJson(const Json &value, bool is2D);
Json spatialQueryToJson(const SpatialQuery &query);

SpatialQueryResult spatialQueryResultFromJson(const Json &value, bool is2D);
Json spatialQueryResultToJson(const SpatialQueryResult &result);

PhysicsCommand physicsCommandFromJson(const Json &value, bool is2D);
Json physicsCommandToJson(const PhysicsCommand &command);

PhysicsSnapshot physicsSnapshotFromJson(const Json &value);
Json physicsSnapshotToJson(const PhysicsSnapshot &snapshot);

ParticleSnapshot3D particleSnapshot3DFromJson(const Json &value);
Json particleSnapshot3DToJson(const ParticleSnapshot3D &snapshot);

AudioEvent audioEventFromJson(const Json &value);
Json audioEventToJson(const AudioEvent &event);

MusicVoiceState musicVoiceStateFromJson(const Json &value);
Json musicVoiceStateToJson(const MusicVoiceState &voice);

AudioDeviceDiagnostic audioDeviceDiagnosticFromJson(const Json &value);
Json audioDeviceDiagnosticToJson(const AudioDeviceDiagnostic &diag);

PlayerAudioReport playerAudioReportFromJson(const Json &value);
Json playerAudioReportToJson(const PlayerAudioReport &report);

TimerEntry timerEntryFromJson(const Json &value);
Json timerEntryToJson(const TimerEntry &timer);

SkyReport3D skyReportFromJson(const Json &value);
Json skyReportToJson(const SkyReport3D &report);

PostFXReport3D postfxReportFromJson(const Json &value);
Json postfxReportToJson(const PostFXReport3D &report);

HudLayout3D hudLayoutFromJson(const Json &value);
Json hudLayoutToJson(const HudLayout3D &layout);

RenderReport renderReportFromJson(const Json &value);
Json renderReportToJson(const RenderReport &report);
Json renderReportToBoundaryJson(const RenderReport &report);

Json tickTimingsToJson(const TickTimings &timings);

UiWidgetOverride uiWidgetOverrideFromJson(const Json &value);
Json uiWidgetOverrideToJson(const UiWidgetOverride &overrideValue);

PlayerInputFrame playerInputFrameFromJson(const Json &value);
Json playerInputFrameToJson(const PlayerInputFrame &frame);
MultiplayerTickInput multiplayerTickInputFromJson(const Json &value);
Json multiplayerTickInputToJson(const MultiplayerTickInput &input);
PlayerLifecycleEvent playerLifecycleEventFromJson(const Json &value);
Json playerLifecycleEventToJson(const PlayerLifecycleEvent &event);
PlayerRosterEntry playerRosterEntryFromJson(const Json &value);
Json playerRosterEntryToJson(const PlayerRosterEntry &entry);

Json sessionInspectionToJson(const SessionInspection &inspection);

} // namespace nodetool::game::boundary
