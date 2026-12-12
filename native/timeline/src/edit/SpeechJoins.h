#pragma once

// Short fades where a transcript cut joins speech (issue #8145). A cut on the words of a recording
// leaves the clip that keeps the earlier words ending, and the clip that keeps the later words
// starting, at the cut. Their edges lie on measured quiet (transcript/SpeechEdges.h), but a sample
// that is not exactly zero still clicks, so each edge gets a short equal-power fade.
//
// Thread affinity: free functions on values. No shared state.

#include "model/generated/TimelineSchema.h"

#include <QJsonObject>
#include <QSet>
#include <QString>

namespace nt::edit {

// Each side of a speech join fades this long: 10 ms across the join.
inline constexpr double kSpeechJoinFadeMs = 5;

struct JoinFade {
    double ms = 0;            // the length of each fade; 0 adds none
    QSet<QString> trackIds;   // only audio clips on these tracks are faded
    bool active() const { return ms > 0 && !trackIds.isEmpty(); }
};

// `joinFadeMs` and `joinFadeTrackIds` of an edit payload. Inactive when either is missing.
JoinFade joinFadeOf(const QJsonObject& payload);
// The payload keys for `fade`.
void insertJoinFade(QJsonObject& payload, const JoinFade& fade);

// Fades out the audio clips on the fade's tracks that end at `headEndMs`, and fades in those that start at
// `tailStartMs`, each by the fade's length or half the clip, whichever is shorter. A clip that is locked or
// already has a fade on that edge keeps it.
schema::Document fadeSpeechJoins(schema::Document doc, const JoinFade& fade, double headEndMs, double tailStartMs);

}  // namespace nt::edit
