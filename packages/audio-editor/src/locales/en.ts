export default {
  "audio": {
    "saved": "Saved edits to audio.",
    "saveFailed": "Could not save audio",
    "saveConflict": "This audio changed elsewhere. Your edits are still here, and the newer file is unchanged.",
    "versionMissing": "The original audio version is unavailable. Your edits are still here, and the original file is unchanged.",
    "retry": "Retry",
    "transformStale": "The audio changed. Run the workflow again on the current audio.",
    "couldNotOpen": "Could not open audio editor",
    "decodeFailed": "Audio could not be decoded.",
    "done": "Done",
    "noUrl": "This audio asset has no URL to load.",
    "fetchFailed": "Failed to fetch audio (HTTP {{status}})",
    "dragHint": "Drag to select, click to seek",
    "selection": "Selection {{start}} – {{end}} · {{duration}}",
    "effectFailed": "Audio editor effect failed",
    "webAudioUnavailable": "Web Audio API is not available"
  },
  "toolbar": {
    "audioEdits": "Audio edits",
    "history": "History",
    "selectionEdits": "Selection edits",
    "levelEdits": "Level edits",
    "undo": "Undo",
    "redo": "Redo",
    "trim": "Trim to selection",
    "delete": "Delete selection",
    "silence": "Silence selection",
    "fadeIn": "Fade in selection",
    "fadeOut": "Fade out selection",
    "normalize": "Normalize {{scope}}",
    "amplify": "Amplify {{scope}}",
    "quieten": "Quieten {{scope}}",
    "reverse": "Reverse {{scope}}",
    "normalizeLabel": "Normalize",
    "amplifyLabel": "Amplify",
    "quietenLabel": "Quieten",
    "reverseLabel": "Reverse",
    "effects": "Effects",
    "done": "Done",
    "save": "Save",
    "saving": "Saving…",
    "saveUnavailable": "Available once the audio has loaded",
    "transform": "Transform with workflow…"
  },
  "transport": {
    "playbackPosition": "Playback position",
    "transport": "Transport",
    "stop": "Stop",
    "pause": "Pause",
    "play": "Play",
    "loop": "Loop",
    "loopOn": "Loop on",
    "loopOff": "Loop off",
    "zoom": "Zoom",
    "zoomOut": "Zoom out",
    "waveformZoom": "Waveform zoom",
    "zoomIn": "Zoom in",
    "fit": "Fit to window"
  },
  "effectDialog": {
    "selectionScope": "Applies to the selection.",
    "clipScope": "Applies to the whole clip.",
    "failureSummary": "Audio editor effect \"{{effect}}\" failed",
    "stopPreview": "Stop preview",
    "preview": "Preview",
    "reset": "Reset",
    "cancel": "Cancel",
    "applying": "Applying…",
    "apply": "Apply",
    "previewLimit_one": "Preview plays up to the first {{count}} second.",
    "previewLimit_other": "Preview plays up to the first {{count}} seconds."
  },
  "effects": {
    "params": {
      "mix": "Mix",
      "low": "Low (80 Hz)",
      "lowMid": "Low mid (250 Hz)",
      "mid": "Mid (1 kHz)",
      "highMid": "High mid (4 kHz)",
      "high": "High (12 kHz)",
      "frequency": "Frequency",
      "thresholdDb": "Threshold",
      "ratio": "Ratio",
      "kneeDb": "Knee",
      "attackMs": "Attack",
      "releaseMs": "Release",
      "makeupDb": "Makeup gain",
      "inputDb": "Input gain",
      "ceilingDb": "Ceiling",
      "reductionDb": "Reduction",
      "holdMs": "Hold",
      "decay": "Decay",
      "preDelayMs": "Pre-delay",
      "tone": "Tone",
      "delayMs": "Delay",
      "feedback": "Feedback",
      "rateHz": "Rate",
      "depthMs": "Depth",
      "driveDb": "Drive",
      "outputDb": "Output",
      "bits": "Bit depth",
      "downsample": "Downsample",
      "depth": "Depth",
      "rate": "Speed"
    },
    "equalizer": {
      "label": "Equalizer",
      "description": "Boost or cut five frequency bands."
    },
    "low-cut": {
      "label": "Low cut",
      "description": "Remove rumble and hum below a frequency (high-pass filter)."
    },
    "high-cut": {
      "label": "High cut",
      "description": "Remove hiss and harshness above a frequency (low-pass filter)."
    },
    "compressor": {
      "label": "Compressor",
      "description": "Even out loud and quiet parts."
    },
    "limiter": {
      "label": "Limiter",
      "description": "Stop peaks from going above a ceiling without clipping."
    },
    "noise-gate": {
      "label": "Noise gate",
      "description": "Turn down background noise in the gaps between sounds."
    },
    "reverb": {
      "label": "Reverb",
      "description": "Place the sound in a room. The tail rings past the selection."
    },
    "echo": {
      "label": "Echo",
      "description": "Repeat the sound with fading copies. Echoes ring past the selection."
    },
    "chorus": {
      "label": "Chorus",
      "description": "Thicken the sound with a slowly moving copy of itself."
    },
    "distortion": {
      "label": "Distortion",
      "description": "Saturate and clip the signal for grit and warmth."
    },
    "bitcrusher": {
      "label": "Bitcrusher",
      "description": "Lo-fi digital grit from fewer bits and a lower sample rate."
    },
    "tremolo": {
      "label": "Tremolo",
      "description": "Pulse the volume up and down."
    },
    "change-speed": {
      "label": "Change speed",
      "description": "Speed up or slow down. Pitch moves with speed, like tape."
    },
    "invert": {
      "label": "Invert",
      "description": "Flip the waveform's polarity."
    },
    "remove-dc-offset": {
      "label": "Remove DC offset",
      "description": "Centre a waveform that sits above or below zero."
    },
    "groups": {
      "Tone": "Tone",
      "Dynamics": "Dynamics",
      "Space": "Space",
      "Character": "Character",
      "Time": "Time"
    }
  }
};
