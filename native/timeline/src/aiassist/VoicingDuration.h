#pragma once
#include "server/SessionRpc.h"
namespace nt::server { class TargetClient; }
namespace nt::aiassist {
// Metadata first, then a headless probe of the original audio. Never plays sound.
double voicingDurationMs(nt::server::SessionRpcClient& client, const QJsonObject& asset);
// The same for the open timeline's target: the server, or the local media store.
double voicingDurationMs(nt::server::TargetClient& client, const QJsonObject& asset);
}
