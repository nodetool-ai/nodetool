export default {
  "common": {
    "save": "Save",
    "cancel": "Cancel"
  },
  "batch2_25": {
    "common": {
      "apply": "Apply"
    },
    "audioGain": {
      "title": "Audio gain",
      "change": "Change",
      "setGainTo": "Set gain to",
      "adjustGainBy": "Adjust gain by",
      "gain": "Gain",
      "rangeError": "Enter a value from {{min}} to {{max}} dB.",
      "noAudio": "None of the selected clips has sound.",
      "appliesToOne": "Applies to the selected clip.",
      "appliesToMany_one": "Applies to {{count}} clip with sound.",
      "appliesToMany_other": "Applies to {{count}} clips with sound."
    },
    "pasteAttributes": {
      "title": "Paste attributes",
      "confirm": "Paste",
      "from": "From \"{{name}}\"",
      "empty": "The copied clip has nothing these clips can take.",
      "groups": {
        "motion": "Motion (position, scale, rotation, crop, corners)",
        "opacity": "Opacity and blend mode",
        "effects": "Video effects",
        "animations": "Animations and keyframes",
        "speed": "Speed",
        "volume": "Volume",
        "audioEffects": "Audio effects"
      }
    },
    "speedDuration": {
      "title": "Clip speed / duration",
      "speed": "Speed",
      "duration": "Duration",
      "rangeError": "{{min}}–{{max}}%",
      "ripple": "Ripple edit, shifting trailing clips",
      "multipleClips_one": "All {{count}} clip takes this speed. Duration follows the clip's own length.",
      "multipleClips_other": "All {{count}} clips take this speed. Duration follows each clip's own length."
    }
  },
  "batch2_26": {
    "daw": {
      "dock": {
        "noClipOpen": "No clip open",
        "noClipOpenDescription": "Double-click a MIDI clip to edit its notes here.",
        "editSelectedClip": "Edit the selected clip",
        "mixer": "Mixer",
        "devices": "Devices",
        "pianoRoll": "Piano roll",
        "harmony": "Harmony",
        "ariaLabel": "DAW dock",
        "dock": "Dock"
      },
      "mixer": {
        "title": "Mixer",
        "channels": "Channels",
        "emptyTitle": "No audio or MIDI tracks",
        "emptyDescription": "Add an audio or MIDI track to mix it here.",
        "levelEdit": "{{channel}} level {{level}}, edit",
        "levelDb": "{{channel}} level in dB",
        "channelAriaLabel": "{{channel}} channel",
        "openInstrument": "Open {{instrument}}",
        "openTrackInstrument": "Open {{channel}} instrument, {{instrument}}",
        "stereoOut": "Stereo out",
        "pan": "{{channel}} pan",
        "unmuteChannel": "Unmute {{channel}}",
        "muteChannel": "Mute {{channel}}",
        "unsolo": "Unsolo",
        "solo": "Solo",
        "unsoloChannel": "Unsolo {{channel}}",
        "soloChannel": "Solo {{channel}}"
      },
      "transport": {
        "masterLevel": "Master level",
        "toolbar": "Transport",
        "returnToStart": "Return to start",
        "pause": "Pause",
        "play": "Play",
        "stopAndReturn": "Stop and return to start",
        "stop": "Stop",
        "loopOn": "Loop on: plays the in to out range",
        "loopOff": "Loop the selection or the bars on screen",
        "loop": "Loop",
        "metronomeOn": "Metronome on",
        "metronomeOff": "Metronome off",
        "metronome": "Metronome",
        "position": "Position",
        "barsBeatsTicks": "Bars, beats and ticks",
        "timecode": "Timecode",
        "tempoBpm": "Tempo in BPM",
        "timeSignature": "Time signature",
        "unmute": "Unmute",
        "mute": "Mute",
        "volume": "Volume",
        "master": "Master"
      },
      "effects": {
        "noEditor": "This effect has no editor yet.",
        "add": "Add an effect"
      },
      "devices": {
        "loading": "Loading {{label}}",
        "channel": "Channel",
        "audio": "Audio",
        "noChannelSelected": "No channel selected",
        "noChannelSelectedDescription": "Select an audio or MIDI track, or the master, to see its devices.",
        "deviceChain": "Device chain"
      }
    }
  },
  "batch2_27": {
    "panels": {
      "daw": "DAW",
      "program": "Program",
      "source": "Source",
      "timeline": "Timeline",
      "script": "Script",
      "inspector": "Inspector",
      "shot": "Shot",
      "instruments": "Instruments",
      "assistant": "Assistant",
      "history": "History",
      "code": "Code",
      "storyboard": "Storyboard",
      "effectControls": "Effect controls",
      "motion": "Motion",
      "color": "Color",
      "ai": "AI"
    },
    "unavailable": {
      "tracks": "DAW mode has its own track view. Turn it off (Alt+M) to open the Timeline panel.",
      "source": "Select an asset in Assets to open it in Source.",
      "shot": "Select a shot clip to open its Shot panel.",
      "instruments": "Add a MIDI track to use Instruments.",
      "code": "This timeline has no code.",
      "transcript": "This timeline has no script.",
      "generic": "The {{panel}} panel has nothing to show yet."
    }
  },
  "i18n-cont-inspector-02": {
    "keyframes": {
      "properties": {
        "opacity": "Opacity",
        "position": "Position",
        "scale": "Scale",
        "rotation": "Rotation",
        "orbit": "Orbit",
        "fieldOfView": "Field of view",
        "zoom": "Zoom",
        "cameraPosition": "Position",
        "cameraTarget": "Target",
        "cameraLens": "Lens",
        "cameraRoll": "Roll"
      },
      "inputs": {
        "opacity": "Opacity",
        "positionX": "Position X",
        "positionY": "Position Y",
        "scaleX": "Scale X",
        "scaleY": "Scale Y",
        "rotationDegrees": "Rotation in degrees",
        "cameraAzimuth": "Camera azimuth",
        "cameraElevation": "Camera elevation",
        "cameraFieldOfView": "Camera field of view",
        "cameraZoom": "Camera zoom",
        "cameraPositionX": "Camera position X",
        "cameraPositionY": "Camera position Y",
        "cameraPositionZ": "Camera position Z",
        "cameraTargetX": "Camera target X",
        "cameraTargetY": "Camera target Y",
        "cameraTargetZ": "Camera target Z",
        "cameraLens": "Camera lens in millimeters",
        "cameraRoll": "Camera roll in degrees"
      },
      "easing": {
        "linear": "Linear",
        "easeIn": "Ease in",
        "easeOut": "Ease out",
        "easeInOut": "Ease in and out",
        "hold": "Hold"
      },
      "laneLabel": "{{property}} keyframes",
      "keyframeAt": "{{property}} keyframe at {{time}}",
      "keyframeTooltip": "Drag to retime. Right-click for easing or deletion.",
      "keyframeMenuLabel": "{{property}} keyframe options",
      "deleteKeyframe": "Delete keyframe",
      "movePlayheadToAnimate": "Move the playhead over the clip to animate",
      "stopAnimatingTooltip": "Stop animating {{property}}",
      "animateTooltip": "Animate {{property}}",
      "stopAnimatingLabel": "Stop animating {{property}}",
      "animateLabel": "Animate {{property}}",
      "previousKeyframe": "Previous keyframe",
      "deleteAtPlayhead": "Delete keyframe at playhead",
      "addAtPlayhead": "Add keyframe at playhead",
      "deletePropertyKeyframe": "Delete {{property}} keyframe",
      "addPropertyKeyframe": "Add {{property}} keyframe",
      "nextKeyframe": "Next keyframe"
    }
  },
  "i18n-cont-music-09": {
    "effects": {
      "labels": {
        "gain": "Gain",
        "eq3": "3-Band EQ",
        "filter": "Filter",
        "compressor": "Compressor",
        "colorCorrection": "Color",
        "videoBlur": "Blur",
        "sharpen": "Sharpen",
        "vignette": "Vignette",
        "chromaKey": "Chroma key",
        "eq": "EQ",
        "ott": "OTT",
        "comp": "Compressor",
        "drive": "Drive",
        "lab": "Lab",
        "chorus": "Chorus",
        "echo": "Tape echo",
        "reverb": "Reverb",
        "limiter": "Limiter"
      },
      "parameters": {
        "gainDb": "Gain",
        "frequency": "Frequency",
        "q": "Q",
        "attackMs": "Attack",
        "releaseMs": "Release",
        "kneeDb": "Knee",
        "brightness": "Brightness",
        "contrast": "Contrast",
        "saturation": "Saturation",
        "hue": "Hue",
        "temperature": "Temperature",
        "tint": "Tint",
        "shadows": "Shadows",
        "highlights": "Highlights",
        "radius": "Radius",
        "amount": "Amount",
        "threshold": "Threshold",
        "intensity": "Intensity",
        "softness": "Softness",
        "tolerance": "Tolerance",
        "spill": "Spill",
        "thresholdDb": "Threshold"
      },
      "mode": "Mode",
      "filter": {
        "lowPass": "Low-pass",
        "highPass": "High-pass",
        "bandPass": "Band-pass"
      },
      "eq": {
        "band": "{{band}} band",
        "bands": {
          "low": "Low",
          "mid": "Mid",
          "high": "High"
        },
        "lowShelf": "Low shelf",
        "midPeak": "Mid peak",
        "highShelf": "High shelf",
        "curveHelp": "Drag handles to set frequency & gain. Scroll on the mid handle to change Q.",
        "curveHint": "Drag bands · scroll mid for Q"
      },
      "frequencyShort": "Freq",
      "q": "Q",
      "compressor": {
        "ratio": "Ratio",
        "curveHelp": "Drag T to set threshold, R to set ratio. Scroll on T to change knee width.",
        "curveHint": "Drag T = threshold · R = ratio · scroll T = knee"
      },
      "chromaKeyColor": "Key color",
      "reorderHelp": "Drag to reorder, or use Alt + arrow keys",
      "reorder": "Reorder {{label}} effect",
      "removeHelp": "Remove effect",
      "remove": "Remove {{label}} effect",
      "fxChain": "FX chain",
      "dspChain": "DSP chain",
      "add": "Add",
      "emptyPrefix": "No effects. Click",
      "emptySuffix": "to insert one."
    }
  },
  "i18n-next3": {
    "timeline": {
      "projectSettings": {
        "title": "Project settings",
        "apply": "Apply",
        "canvasSize": "Canvas size",
        "canvasPreset": "Canvas preset",
        "width": "Width",
        "height": "Height",
        "frameRate": "Frame rate",
        "frameRatePreset": "Frame rate preset",
        "tempo": "Tempo",
        "beatsPerBar": "Beats per bar",
        "beatUnit": "Beat unit",
        "beatOneAt": "Beat one at",
        "zeroOrMore": "0 or more",
        "custom": "Custom…",
        "resolutions": {
          "1920x1080": "1080p — 1920 × 1080 (16:9)",
          "1280x720": "720p — 1280 × 720 (16:9)",
          "3840x2160": "4K UHD — 3840 × 2160 (16:9)",
          "1080x1920": "Vertical — 1080 × 1920 (9:16)",
          "1080x1080": "Square — 1080 × 1080 (1:1)",
          "1080x1350": "Portrait — 1080 × 1350 (4:5)"
        },
        "parts_one": "Your {{count}} part keeps the same notes and plays at the new speed. The clip stretches around beat one. Picture and audio clips stay where they are.",
        "parts_other": "Your {{count}} parts keep the same notes and play at the new speed. The clips stretch around beat one. Picture and audio clips stay where they are.",
        "clips_one": "clip",
        "clips_other": "clips",
        "midiNote_one": "Your {{count}} part keeps the same notes and plays at the new speed — the clip stretches around beat one. Picture and audio clips stay where they are.",
        "midiNote_other": "Your {{count}} parts keep the same notes and play at the new speed — the clips stretch around beat one. Picture and audio clips stay where they are.",
        "canvasHelp": "Applies to the preview and the exported video. Existing clips keep their own source resolution and are scaled to fit the canvas."
      },
      "adaptFormat": {
        "trackUnavailable": "Track a subject first to use “Follow selected object.”",
        "smartUnavailable": "Smart reframe needs a current subject track or authored framing for every visual clip. Use Center until those signals exist.",
        "title": "Adapt format",
        "createPlural_one": "Create adaptation",
        "createPlural_other": "Create adaptations",
        "createSingular": "Create adaptation",
        "original": "Original",
        "targetFormats": "Target formats",
        "strategy": "Strategy",
        "center": "Center",
        "smartReframe": "Smart reframe",
        "followObject": "Follow selected object",
        "reframeSubject": "Reframe subject",
        "safeMargin": "Safe margin",
        "note": "New sequences share the source media. The original edit is not resized or changed."
      },
      "history": {
        "saveTypes": {
          "manual": "Manual",
          "autosave": "Auto",
          "restore": "Restore"
        },
        "restoreVersionLabel": "Restore version {{version}}",
        "deleteVersionLabel": "Delete version {{version}}",
        "restore": "Restore",
        "delete": "Delete",
        "saveAction": "save a version",
        "restoreAction": "restore that version",
        "deleteAction": "delete that version",
        "saving": "Saving…",
        "saveVersion": "Save version",
        "title": "History",
        "loading": "Loading versions",
        "loadError": "Could not load versions",
        "loadErrorSummary": "Timeline versions failed to load",
        "emptyTitle": "No versions yet",
        "emptyDescription": "Save a version to snapshot the sequence you can come back to.",
        "saveDialogTitle": "Save a version",
        "nameLabel": "Name (optional)",
        "snapshotHelp": "Snapshots the sequence as it is right now.",
        "restoreQuestion": "Restore?",
        "restoreVersionQuestion": "Restore v{{version}}?",
        "restoreDescription": "This replaces the current tracks, clips, and markers with that snapshot.",
        "restoreHelp": "A snapshot of the current state is saved first, so you can undo the restore from this list.",
        "deleteQuestion": "Delete?",
        "deleteVersionQuestion": "Delete v{{version}}?",
        "deleteWarning": "This action cannot be undone."
      },
      "tools": {
        "select": "Select",
        "cut": "Cut",
        "ripple": {
          "label": "Ripple edit",
          "description": "Drag an edge. Later clips follow so no gap opens"
        },
        "rippleDescription": "Trims and deletes close the gap",
        "dropMode": "Drop mode",
        "overwrite": "Overwrite",
        "overwriteDescription": "A drop replaces what it covers",
        "insert": "Insert",
        "insertDescription": "A drop pushes later clips right (or Ctrl+drag in any mode)",
        "overlap": "Overlap",
        "overlapDescription": "A drop stacks and cross-fades",
        "snap": "Snap",
        "snapDescription": "Hold Alt while dragging to bypass",
        "bars": "Bars",
        "barsDescription": "The ruler counts bars and beats, not seconds",
        "gridDivision": "Grid division",
        "linked": "Linked",
        "linkedDescription": "Video and its audio move together",
        "follow": "Follow",
        "followDescription": "The tracks scroll to keep the playhead in view during playback",
        "trackSelect": {
          "label": "Track select",
          "description": "Click to select every clip from there on. Shift: that track only"
        },
        "trackSelectBackward": {
          "label": "Track select backward",
          "description": "Click to select every clip up to there. Shift: that track only"
        },
        "roll": {
          "label": "Rolling edit",
          "description": "Drag a cut. The clip across it gives up what this one gains"
        },
        "rateStretch": {
          "label": "Rate stretch",
          "description": "Drag an edge. The clip's speed changes to fill the new length"
        },
        "slip": {
          "label": "Slip",
          "description": "Drag a clip to change which part of its source plays"
        },
        "slide": {
          "label": "Slide",
          "description": "Drag a clip along its track. The clips on either side trim to follow"
        },
        "hand": {
          "label": "Hand",
          "description": "Drag to scroll the timeline"
        },
        "zoom": {
          "label": "Zoom",
          "description": "Click to zoom in at that point. Alt-click zooms out"
        }
      }
    }
  },
  "i18n-next6": {
    "common": {
      "back": "Back",
      "cancel": "Cancel",
      "delete": "Delete",
      "save": "Save",
      "search": "Search"
    },
    "preview": {
      "autoQuality": "Auto ({{quality}})",
      "exitFullscreen": "Exit fullscreen",
      "framesPerSecond_one": "{{count}} fps",
      "framesPerSecond_other": "{{count}} fps",
      "full": "Full",
      "fullscreen": "Fullscreen",
      "half": "Half",
      "goToStart": "Go to start",
      "goToEnd": "Go to end",
      "loop": "Loop",
      "loopOnDescription": "Loop on: playback repeats the in to out range",
      "loopPlayback": "Loop playback",
      "mute": "Mute",
      "nextClipBoundary": "Next clip boundary",
      "pause": "Pause",
      "play": "Play",
      "previewArea": "Preview area",
      "previewQuality": "Preview quality",
      "previousClipBoundary": "Previous clip boundary",
      "quarter": "Quarter",
      "scrubTimeline": "Scrub timeline",
      "showMatte": "Show matte",
      "showSubjectMatte": "Show the selected clip's subject matte instead of the frame",
      "stepBackOneFrame": "Step back one frame",
      "stepForwardOneFrame": "Step forward one frame",
      "stop": "Stop",
      "stopAndReturnToStart": "Stop and return to start",
      "transport": "Transport",
      "unmute": "Unmute",
      "volume": "Volume"
    },
    "trackHeader": {
      "clickToRename": "Click to rename",
      "deleteTrack": "Delete track",
      "deleteTrackQuestion": "Delete track?",
      "dragToReorder": "Drag to reorder track",
      "duplicateTrack": "Duplicate track",
      "editInstrument": "Edit instrument",
      "effectsChainEmpty": "Effects chain (empty)",
      "effectsChain_one": "Effects chain ({{count}} effect)",
      "effectsChain_other": "Effects chain ({{count}} effects)",
      "hideEffectsChain": "Hide effects chain",
      "hideTrack": "Hide track",
      "insertTrackAbove": "Insert {{type}} track above",
      "insertTrackBelow": "Insert {{type}} track below",
      "instrumentFor": "Instrument for {{name}}",
      "presetFor": "Preset for {{name}}",
      "lockTrack": "Lock track",
      "moveToFolder": "Move to {{name}}",
      "mute": "Mute",
      "newFolderWithTrack": "New folder with this track",
      "notTargetedDescription": "Not targeted: edits at the playhead and paste skip this track. Click to target.",
      "removeFromFolder": "Remove from folder",
      "rename": "Rename",
      "reorderTrack": "Reorder {{name}}",
      "resizeTrackHeight": "Resize track height",
      "showEffectsChain": "Show effects chain",
      "showTrack": "Show track",
      "solo": "Solo",
      "syncLockOffDescription": "Sync lock off: ripples on other tracks leave this one in place. Click to turn on.",
      "syncLockOnDescription": "Sync lock on: ripples on other tracks move this one. Click to turn off.",
      "targetTrack": "Target {{type}} track {{index}}",
      "targetedDescription": "Targeted: edits at the playhead, source edits and paste use this track. Click to untarget.",
      "trackAndClipsDeleted": "Track \"{{name}}\" and all its clips are deleted.",
      "trackName": "Track name: {{name}}",
      "trackTypeIndex": "{{type}} track {{index}}",
      "turnSyncLockOff": "Turn sync lock off",
      "turnSyncLockOn": "Turn sync lock on",
      "typeIndex": "{{type}} {{index}}",
      "unlockToDelete": "Unlock track \"{{name}}\" and its clips to delete it",
      "unlockTrack": "Unlock track",
      "unmute": "Unmute",
      "unsolo": "Unsolo"
    }
  },
  "i18n-next15": {
    "wavetable": {
      "decoding": "Decoding…",
      "decodeFailed": "Decode failed: {{error}}",
      "audioMetadata": "{{duration}} s · {{sampleRate}} Hz · {{samples}} samples",
      "maxFrames_one": "Maximum {{count}} frame",
      "maxFrames_other": "Maximum {{count}} frames",
      "close": "Close",
      "drawTab": "Draw",
      "importAudio": "Import audio",
      "name": "Name",
      "readOnlyHint": "Read-only (factory). Duplicate to edit.",
      "drawHint": "Drag to draw the selected frame. POS morphs through frames on play.",
      "seed": "Seed",
      "sine": "Sine",
      "saw": "Saw",
      "square": "Square",
      "triangle": "Triangle",
      "pen": "Pen",
      "smooth": "Smooth",
      "snap": "Snap",
      "clear": "Clear",
      "updateTable": "Update table",
      "createTable": "Create table",
      "file": "File",
      "singleCycle": "Single cycle",
      "autoDetect": "Auto-detect",
      "fixedLength": "Fixed length",
      "cycle": "Cycle",
      "samplesPerFrame": "samples / frame",
      "loadAudioToBegin": "Load an audio file to begin",
      "audioModeHelp": "Single cycle: whole clip = 1 frame. Auto-detect: estimate pitch, slice per cycle. Fixed length: slice every N samples. Up to {{count}} frames.",
      "loadFrames": "Load frames →",
      "previousPreset": "Previous preset",
      "presetName": "Preset name",
      "preset": "Preset",
      "custom": "Custom",
      "factory": "Factory",
      "user": "User",
      "unsavedChanges": "Unsaved changes",
      "nextPreset": "Next preset",
      "browse": "Browse",
      "save": "Save",
      "scope": "Scope",
      "spectrum": "Spectrum",
      "midi": "MIDI",
      "voices_one": "Voice",
      "voices_other": "Voices",
      "eqLabel": "Four-band parametric equalizer",
      "fourBand": "4 band",
      "bypass": "Bypass",
      "autoEqTitle": "Auto-EQ: match the spectrum to a reference",
      "selectEqBand": "Select EQ band",
      "selectEqBandNumber": "Select EQ band {{count}}",
      "eqResponseLabel": "EQ response. Drag nodes to set frequency and gain.",
      "eqCorrectionTitle": "Correction that would match the reference exactly",
      "bypassedSuffix": ", bypassed",
      "eqBandDetails": "EQ band {{count}}, {{frequency}}, {{gain}}, Q {{q}}{{state}}",
      "eqBandInstructions": "Band {{count}}: drag frequency / gain · scroll Q · Shift for fine · double-click to reset",
      "enableEqBand": "Enable EQ band {{count}}",
      "bandNumber": "Band {{count}}",
      "lowShelf": "Low shelf",
      "bell": "Bell",
      "highShelf": "High shelf",
      "resetSelectedBand": "Reset selected band",
      "reset": "Reset"
    },
    "progressionBrowser": {
      "label": "Chord progression browser",
      "title": "Chord progressions",
      "inKey": "in {{key}}",
      "keyLabel": "Key",
      "searchLabel": "Search chord progressions",
      "searchPlaceholder": "Search mood, numerals or chord",
      "random": "Random",
      "done": "Done",
      "familyLabel": "Progression family",
      "all": "All",
      "listLabel": "Chord progressions",
      "barCount_one": "{{count}} bar",
      "barCount_other": "{{count}} bars",
      "chordCount_one": "{{count}} chord",
      "chordCount_other": "{{count}} chords",
      "noMatches": "No progression matches.",
      "footer": "Click to load · ↑ ↓ step through the list · Loading replaces {{target}} · Enter / Esc closes"
    }
  },
  "i18n-next20": {
    "chordEditor": {
      "selected": "SELECTED",
      "root": "ROOT",
      "type": "TYPE",
      "previousInversion": "Previous inversion",
      "inversion_one": "INV {{count}}",
      "inversion_other": "INV {{count}}",
      "nextInversion": "Next inversion",
      "delete": "DELETE"
    },
    "bassPatchBrowser": {
      "title": "BL-1 patches",
      "glyphLegend": "wave · filter · env · lfo",
      "timelineAuditionHint": "The timeline plays the patch.",
      "shortAuditionHint": "A short bass line plays on select.",
      "keysAuditionHint": "Play the keys to hear patches.",
      "wave": "Wave",
      "filter": "Filter",
      "env": "ENV",
      "lfo": "LFO",
      "reso": "Reso",
      "sustain": "Sustain",
      "lfoDepth": "LFO depth",
      "off": "off",
      "envelope": "A / D / R"
    },
    "kitMixPanel": {
      "label": "Kit auto-mix",
      "title": "KIT MIX",
      "listening": "LISTENING {{percent}}%",
      "error": "ERROR {{before}} → {{after}} dB",
      "needsTwoPads": "NEEDS TWO SOUNDING PADS",
      "playThenLearn": "PLAY THE KIT, THEN LEARN",
      "reference": "Kit mix reference",
      "amountTitle": "How much of the fitted level moves to use",
      "amount": "Kit mix amount",
      "stop": "STOP",
      "relearn": "RELEARN",
      "learn": "LEARN",
      "apply": "APPLY",
      "undo": "UNDO",
      "spectrumLabel": "Kit spectrum against the reference",
      "padMovesLabel": "Pad level moves",
      "kitEnergy": "{{percent}}% of the kit energy",
      "hold": "HOLD"
    }
  },
  "i18n-next24": {
    "presetBrowser": {
      "mode": {
        "kept": "KEPT",
        "audition": "AUDITION",
        "variant": "VARIANT",
        "bKept": "B · KEPT"
      },
      "dialogLabel": "Preset browser",
      "search": "Search",
      "searchPresets": "Search presets",
      "role": "Role",
      "character": "Character",
      "collection": "Collection",
      "favorites": "favorites",
      "user": "user",
      "itemCount": "{{visible}} of {{total}}",
      "noMatches": "Nothing matches these filters. Clear a chip to see more.",
      "removeFavorite": "Remove {{name}} from favorites",
      "addFavorite": "Add {{name}} to favorites",
      "untagged": "untagged",
      "keep": "KEEP",
      "revert": "REVERT",
      "vary": "VARY",
      "phrase": "phrase",
      "close": "CLOSE",
      "trackDeviceStarting": "The track device is starting.",
      "auditionPhraseOnSelect": "A short phrase plays on select.",
      "playKeysToHear": "Play the keys to hear presets.",
      "wave": "Wave",
      "filter": "Filter",
      "off": "off",
      "resonance": "Reso",
      "sustain": "Sustain",
      "lfoDepth": "LFO depth"
    },
    "wavetable": {
      "library": "LIBRARY",
      "tableCount_one": "{{count}} TABLE",
      "tableCount_other": "{{count}} TABLES",
      "new": "NEW",
      "searchTables": "search tables",
      "factory": "FACTORY",
      "user": "USER",
      "duplicate": "duplicate",
      "rename": "rename",
      "delete": "delete"
    },
    "reverb": {
      "return": "{{source}} RETURN",
      "liveTail": "LIVE TAIL",
      "stereoLevel": "STEREO LEVEL",
      "history": "3 s HISTORY",
      "stereoCorrelationStatus": "Stereo correlation {{status}}",
      "unavailableInSilence": "unavailable in silence",
      "visualDescription": "{{source}} {{state}}. Left return {{left}}, right return {{right}}. Stereo correlation {{correlation}}.",
      "active": "active",
      "off": "off",
      "bypassed": "bypassed",
      "visualStereoReverb": "Visual stereo reverb{{context}}",
      "contextSuffix": ", {{context}}",
      "title": "REVERB",
      "padSend": "PAD SEND",
      "sendOff": "SEND OFF",
      "stereo": "STEREO",
      "bypass": "BYPASS",
      "stereoReverbTail": "Stereo reverb tail",
      "leftReturn": "L RETURN",
      "rightReturn": "R RETURN",
      "stereoCorrelation": "Stereo correlation",
      "correlationTooltip": "Wet L/R correlation: +1 is mono, 0 is decorrelated, −1 is opposite polarity",
      "correlation": "CORRELATION",
      "sharedBusNote": "SHARED BUS RETURN · CONTROLS APPLY TO THIS PAD"
    }
  },
  "timeline": {
    "timecode": {
      "currentTime": "Current time",
      "editAria": "{{label}}. Click to type a time or an offset",
      "editTitle": "Click to type a timecode, or +/- frames to move"
    }
  },
  "i18n-next44-fablesynth-controls": {
    "controlMenu": {
      "actions": "Control actions",
      "setModulationSource": "Set modulation source",
      "routePolarity": "Route polarity",
      "bipolar": "bipolar",
      "remove": "Remove {{route}}"
    },
    "deviceTabs": {
      "pages": "{{device}} pages",
      "edit": "EDIT",
      "fx": "FX CHAIN",
      "lab": "LAB",
      "padFx": "PAD FX",
      "groupFx": "GROUP FX"
    },
    "knob": {
      "control": "{{label}} control"
    },
    "modSourceChip": {
      "dragToControl": "Drag {{source}} onto a control"
    },
    "powerButton": {
      "power": "Power"
    },
    "stepper": {
      "previous": "Previous",
      "next": "Next"
    },
    "vSlider": {
      "wavetablePosition": "Wavetable position",
      "position": "POS"
    },
    "dynamics": {
      "low": "LOW",
      "mid": "MID",
      "high": "HIGH",
      "active": "active",
      "bypassed": "bypassed",
      "ottAria": "OTT {{state}}. Low, mid, high wet gain: {{gains}} dB.",
      "compressorAria": "Compressor {{state}}. Input {{input}}, output {{output}} dBFS. Gain reduction {{reduction}} dB.",
      "audioActivity": "{{kind}} audio activity",
      "input": "IN",
      "output": "OUT",
      "auto": "AUTO",
      "autoCompensation": "Measured automatic level compensation",
      "gainReduction": "Gain reduction before automatic compensation"
    },
    "autoComp": {
      "listening": "LISTENING {{percent}}%",
      "fitStatus": "{{threshold}} dB · {{ratio}}:1 · {{attack}}/{{release}} ms · ≈{{gainReduction}} dB GR{{bpm}}{{estimate}}{{tooQuiet}}",
      "estimate": "EST",
      "tooQuiet": "TOO QUIET FOR THIS STYLE",
      "playThenLearn": "PLAY, THEN LEARN",
      "style": "Auto-comp style",
      "depthHelp": "Scales the style's gain reduction",
      "depth": "Auto-comp depth",
      "histogram": "Input level histogram, threshold {{threshold}} dB",
      "stop": "STOP",
      "relearn": "RELEARN",
      "learn": "LEARN",
      "apply": "APPLY",
      "undo": "UNDO",
      "styles": {
        "glue": "GLUE",
        "glueHint": "Gentle bus cohesion, transients pass",
        "punch": "PUNCH",
        "punchHint": "Slow attack lets the hit through, fast recovery",
        "level": "LEVEL",
        "levelHint": "Even out a part that jumps between loud and quiet",
        "peaks": "PEAKS",
        "peaksHint": "Only catch the loudest hits",
        "squash": "SQUASH",
        "squashHint": "Dense, obvious pumping"
      }
    },
    "autoEq": {
      "noSignalTap": "NO SIGNAL TAP",
      "listening": "LISTENING {{percent}}%",
      "moves": "{{change}} dB OF MOVES",
      "playThenLearn": "PLAY, THEN LEARN",
      "reference": "Auto-EQ reference",
      "amountHelp": "How much of the measured difference to correct",
      "amount": "Auto-EQ amount",
      "stop": "STOP",
      "relearn": "RELEARN",
      "learn": "LEARN",
      "apply": "APPLY",
      "undo": "UNDO",
      "references": {
        "mix": "MIX · MODERN",
        "mixHint": "Balanced club/electronic master tilt",
        "warm": "MIX · WARM",
        "warmHint": "Darker top, fuller low end",
        "bright": "MIX · BRIGHT",
        "brightHint": "Forward presence and air",
        "dub": "MIX · DUB",
        "dubHint": "Deep sub, soft and dark top",
        "pink": "FLAT · PINK",
        "pinkHint": "Equal energy per octave",
        "drums": "PART · DRUMS",
        "drumsHint": "Kick weight, tight mids, open top",
        "bass": "PART · BASS",
        "bassHint": "Solid low end, little top",
        "lead": "PART · LEAD",
        "leadHint": "Mid focus, clear of the bass",
        "pad": "PART · PAD",
        "padHint": "Soft and wide, low end thinned"
      }
    },
    "chorus": {
      "title": "Chorus",
      "stereo": "STEREO",
      "dry": "DRY",
      "bypass": "BYPASS",
      "active": "active",
      "bypassed": "bypassed",
      "aria": "Chorus {{state}}. Modulation preview over two seconds, not a live meter. Rate {{rate}} Hz. Left delay 12 plus or minus {{left}} milliseconds; right delay 17 plus or minus {{right}} milliseconds. Mix {{mix}} percent.",
      "modulation": "MODULATION",
      "delay": "DELAY"
    }
  },
  "i18n-next45-fablesynth-effects": {
    "common": {
      "active": "active",
      "bright": "bright",
      "bypass": "BYPASS",
      "bypassed": "bypassed",
      "dark": "dark",
      "neutral": "neutral",
      "remove": "remove"
    },
    "drive": {
      "ariaLabel": "Drive",
      "chartAriaLabel": "{{type}} saturation {{state}}, amount {{amount}} percent, mix {{mix}} percent. Tone {{tone}}. Transfer curve and wet tone response.",
      "hardClipping": "Hard clipping",
      "saturation": "4× SATURATION",
      "saturationType": "Saturation type",
      "smoothClipping": "Smooth soft clipping",
      "tapeSaturation": "Rounded tape-style saturation",
      "transferMix": "TRANSFER / MIX",
      "wetTone": "WET TONE"
    },
    "dynamics": {
      "autoCompTitle": "Auto-comp: learn the input level and set the compressor",
      "autoGainFootnote": "AUTO GAIN · GR BEFORE AUTO · ~3 s HISTORY",
      "compressorAriaLabel": "Compressor",
      "input": "IN",
      "keyedFootnote": "KEYED · NO AUTO GAIN · GR FROM KEY",
      "levelGain": "LEVEL / ± GAIN",
      "ottAriaLabel": "OTT multiband dynamics",
      "ottFootnote": "120 Hz / 2.5 kHz · WET GAIN BEFORE AUTO · ±24 dB VIEW",
      "output": "OUT",
      "sidechainOffline": "SQ-4 ONLY — NO KEY HERE",
      "sidechain": "SIDECHAIN",
      "sidechainSource": "Compressor side-chain source",
      "softKnee": "SOFT KNEE",
      "threeBand": "3 BAND"
    },
    "envelope": {
      "pages": "{{title}} pages"
    },
    "filter": {
      "controls": "Filter controls",
      "power": "{{filter}} power",
      "title": "FILTERS"
    },
    "keyboard": {
      "legato": "legato",
      "legatoTitle": "LEGATO: a mono note change keeps the envelopes running; off retriggers them",
      "monoMode": "mono mode",
      "octaveDown": "octave down",
      "octaveUp": "octave up"
    },
    "lab": {
      "ariaLabel": "Lab effects",
      "chartAriaLabel": "{{name}} parameter picture, not a live meter",
      "tagline": {
        "crush": "BIT + RATE DECIMATOR, JITTERED CLOCK",
        "reso": "FOUR COMBS RING AT A CHORD",
        "shift": "FREQUENCY SHIFT, SPIRALLING 1/16 ECHOES",
        "spray": "PITCHED GRAIN CLOUD, SCATTERED + REVERSED",
        "glitch": "TEMPO-SYNCED BEAT REPEAT WITH TAPE DRIFT"
      }
    },
    "lfo": {
      "show": "show LFO {{number}}",
      "slot": "LFO slot {{slot}}"
    },
    "matrix": {
      "addRoute": "ADD ROUTE",
      "empty": "No modulation routes yet.",
      "macros": "Macros",
      "polarityTitle": "UNI pushes one way, BI swings both ways",
      "removeRoute": "Remove route {{route}}",
      "routeAmount": "Route {{route}} amount",
      "routeAuxSource": "Route {{route}} aux source",
      "routeDestination": "Route {{route}} destination",
      "routePolarity": "Route {{route}} polarity",
      "routeSource": "Route {{route}} source",
      "routes": "Modulation routes",
      "sources": "Modulation sources",
      "title": "MOD MATRIX"
    },
    "osc": {
      "editWavetable": "edit wavetable",
      "importDrawWavetable": "import / draw wavetable"
    },
    "echo": {
      "beatDivision": "Echo beat division",
      "chartAriaDelayLabel": "{{effect}} {{state}}. Time {{time}}. Left return {{left}}, right return {{right}}.",
      "chartAriaTapeLabel": "{{effect}} {{state}}. Time {{time}}. Left return {{left}}, right return {{right}}. Tape drift {{drift}}.",
      "delay": "Delay",
      "driftTitle": "Actual delay-head modulation from wow and flutter",
      "drift": "DRIFT",
      "history": "~3 s HISTORY",
      "levelDrift": "LEVEL / DRIFT",
      "liveReturn": "LIVE RETURN",
      "pingPongReturn": "PING-PONG RETURN",
      "returnAndDrift": "Stereo tape echo return and drift",
      "routing": "Echo routing",
      "pingPong": "PING PONG",
      "stereo": "STEREO",
      "stereoTapeEcho": "Stereo tape echo",
      "sync": "SYNC",
      "syncedTimeTitle": "Time follows the selected beat division",
      "tapeEcho": "Tape echo",
      "time": "TIME",
      "visualizerAriaLabel": "{{name}} visualizer"
    },
    "wavetable": {
      "frames": "Frames",
      "deleteFrame": "Delete frame",
      "addFrame": "Add frame"
    },
    "limiter": {
      "ariaLabel": "Limiter",
      "caption": "Ceiling {{ceiling}} dB",
      "displayAria": "Limiter: input peak {{input}} dB, output peak {{output}} dB, gain reduction {{reduction}} dB"
    }
  },
  "i18n-next48": {
    "common": {
      "audio": "AUDIO",
      "browse": "BROWSE",
      "off": "OFF",
      "output": "OUTPUT",
      "save": "SAVE",
      "scope": "SCOPE",
      "unsavedChanges": "unsaved changes"
    },
    "knob": {
      "control": "{{label}} control"
    },
    "stepper": {
      "next": "Next",
      "previous": "Previous"
    },
    "slider": {
      "wavetablePosition": "Wavetable position"
    },
    "filter": {
      "power": "Filter power",
      "title": "FILTER"
    },
    "modulation": {
      "destination": "Mod {{route}} destination",
      "envDecay": "MOD ENV DEC {{value}}",
      "routeHint": "ROUTE A SOURCE TO ANY PAD PARAM",
      "source": "Mod {{route}} source",
      "title": "MOD"
    },
    "pads": {
      "hint": "CLICK TO HEAR · DOUBLE-CLICK NAME TO RENAME",
      "rename": "Rename pad {{number}}",
      "selectedOutput": "Selected pad output",
      "title": "PADS"
    },
    "patch": {
      "label": "PATCH",
      "name": "Patch name",
      "next": "Next patch",
      "padPatch": "PAD PATCH",
      "previous": "Previous patch",
      "selection": "Patch selection"
    },
    "kit": {
      "label": "KIT",
      "name": "Kit name",
      "next": "Next kit",
      "previous": "Previous kit",
      "selection": "Kit selection"
    },
    "fx": {
      "delay": "DELAY",
      "group": "GROUP FX",
      "groupChannelStrip": "DR-1 drum group channel strip",
      "groupChannelStripTitle": "DRUM GROUP CHANNEL STRIP",
      "pad": "PAD FX",
      "padInsert": "PAD FX INSERT",
      "pingPong": "PING-PONG",
      "postMix": "POST MIX",
      "power": "{{label}} power",
      "scope": "FX scope",
      "selectedPadEffects": "DR-1 selected pad effects",
      "useGroupToLearn": "USE GROUP FX TO LEARN"
    },
    "bass": {
      "voiceMode": "MONO · LAST-NOTE\nSLIDES RIDE THE ENVS"
    },
    "keys": {
      "key": "Key {{number}}",
      "playingHint": "LEGATO = SLIDE · SHIFT = ACCENT",
      "startHint": "PLAY A KEY TO START THE DEVICE",
      "title": "KEYS"
    }
  },
  "i18n-next59": {
    "tracks": {
      "addTrack": "Add track",
      "track": "Track",
      "newTrackFolder": "New track folder",
      "types": {
        "video": "Video",
        "audio": "Audio",
        "overlay": "Overlay",
        "subtitle": "Subtitle",
        "midi": "MIDI",
        "chord": "Chord track"
      }
    },
    "rangeMenu": {
      "cut": "Cut section",
      "copy": "Copy section",
      "paste": "Paste section at playhead",
      "delete": "Delete section",
      "insertSilence": "Insert silence",
      "duplicate": "Duplicate section",
      "clear": "Clear range",
      "overlay": "Selected range across all tracks",
      "splitAtEdges": "Split clips at range edges",
      "setLocators": "Set in and out points to range"
    },
    "clipMenu": {
      "insertSilence": "Insert silence before selection",
      "deleteSection": "Delete section across tracks",
      "duplicateSection": "Duplicate section across tracks",
      "splitAtPlayhead": "Split at playhead",
      "editNotes": "Edit notes",
      "editVideo": "Edit video…",
      "duplicate": "Duplicate",
      "splitKeepNotes": "Split, continue crossing notes",
      "repeat": "Repeat…",
      "repeatTitle": "Repeat clip",
      "repeatConfirm": "Repeat",
      "renameConfirm": "Rename",
      "copies": "Copies",
      "rename": "Rename…",
      "renameTitle": "Rename clip",
      "name": "Name",
      "color": "Color…",
      "colorTitle": "Clip color",
      "noColor": "No color",
      "removeTransition": "Remove transition",
      "crossFadeIn": "Cross-fade in",
      "removeFades": "Remove fades",
      "fadeInOut": "Fade in and out",
      "detectBeats": "Detect beats",
      "regenerateClip": "Regenerate as new clip",
      "unlock": "Unlock",
      "lock": "Lock",
      "enable": "Enable",
      "disable": "Disable",
      "replaceClip": "Replace clip…",
      "sendToWorkflow": "Send to workflow…",
      "sendClipsToWorkflow_one": "Send {{count}} clip to workflow…",
      "sendClipsToWorkflow_other": "Send {{count}} clips to workflow…",
      "openNodeEditor": "Open in node editor",
      "unlink": "Unlink",
      "delete": "Delete"
    },
    "fadeShapes": {
      "fadeIn": "Fade-in shape",
      "fadeOut": "Fade-out shape",
      "labels": {
        "linear": "Linear",
        "sCurve": "S-curve",
        "plus3dB": "+3 dB",
        "minus3dB": "-3 dB"
      },
      "hints": {
        "linear": "A straight ramp in level.",
        "sCurve": "Eased at both ends, straight through the middle.",
        "plus3dB": "Louder through the middle — holds the level across a crossing fade.",
        "minus3dB": "Quieter through the middle — the soft part of the fade lasts longer."
      }
    },
    "script": {
      "add": "Add script",
      "remove": "Remove script"
    },
    "controls": {
      "timelineView": "Timeline view",
      "timelineZoom": "Timeline zoom",
      "zoomOut": "Zoom out timeline",
      "horizontalZoom": "Horizontal zoom",
      "zoomIn": "Zoom in timeline",
      "zoomToFit": "Zoom to fit",
      "trackHeight": "Track height",
      "decreaseTrackHeight": "Decrease track height",
      "verticalZoom": "Vertical zoom",
      "increaseTrackHeight": "Increase track height"
    },
    "folder": {
      "expand": "Expand folder {{name}}",
      "collapse": "Collapse folder {{name}}",
      "name": "Folder name: {{name}}",
      "renameHint": "Double-click to rename folder",
      "trackCount_one": "{{count}} track",
      "trackCount_other": "{{count}} tracks",
      "options": "Folder options for {{name}}",
      "rename": "Rename folder",
      "ungroup": "Ungroup tracks"
    },
    "vst": {
      "desktopOnly": "VST instruments play in the NodeTool desktop app. In the browser this track is silent.",
      "checking": "Looking for the VST host",
      "hostMissing": "The VST host is not installed.",
      "plugin": "VST instrument",
      "choose": "Choose a plug-in",
      "missingPlugin": "{{name}} (not installed here)",
      "scanning": "Scanning plug-in folders",
      "none": "No VST3 instruments were found in the standard plug-in folders.",
      "openWindow": "Open plug-in window",
      "closeWindow": "Close plug-in window",
      "rescan": "Rescan",
      "hint": "Sound changes made in the plug-in window are saved with the timeline. Clips render through the plug-in when they play."
    }
  },
  "i18n-next73": {
    "keyframe": {
      "at": "Keyframe at {{time}}",
      "dragToMove": "Drag to move this keyframe"
    },
    "playhead": {
      "label": "Playhead"
    },
    "scrollbar": {
      "horizontal": "Scroll timeline horizontally"
    },
    "ruler": {
      "marker": "Marker",
      "markerSeekHint": "{{label}} — click to seek",
      "markerAt": "{{label}} at {{time}}",
      "deleteMarker": "Delete marker {{label}}",
      "barsHint": "Bars ruler — click or drag to set playhead",
      "timeHint": "Time ruler — click or drag to set playhead",
      "rangeStart": "Range start",
      "rangeEnd": "Range end"
    },
    "clip": {
      "fallbackName": "Clip {{id}}",
      "label": "{{name}}{{disabled}}",
      "disabled": "(disabled)",
      "fadeIn": "Fade in {{seconds}} seconds",
      "fadeOut": "Fade out {{seconds}} seconds",
      "transitionLength": "Transition length",
      "openEntranceAnimation": "Open entrance animation controls",
      "openExitAnimation": "Open exit animation controls",
      "openLoopAnimation": "Open loop and emphasis animation controls",
      "loopHandle": "Drag to loop the clip",
      "trimStart": "Trim clip start",
      "trimEnd": "Trim clip end",
      "locked": "Clip locked"
    },
    "trackLane": {
      "locked": "This track is locked.",
      "singleAsset": "Drop one asset at a time onto a track.",
      "unsupportedMedia": "Cannot import \"{{name}}\": unsupported media type.",
      "audio": "an audio",
      "videoOrOverlay": "a video or overlay",
      "incompatibleMedia": "Cannot drop {{mediaType}} asset onto this {{trackType}} track — use {{expected}} track.",
      "textClipName": "Text",
      "textClipContent": "Text",
      "label": "Track: {{name}}"
    },
    "tracks": {
      "region": "Tracks region",
      "undo": "Undo ({{shortcut}})",
      "undoLabel": "Undo",
      "redo": "Redo ({{shortcut}})",
      "redoLabel": "Redo",
      "generate": "Generate",
      "keyboardShortcuts": "Keyboard shortcuts (?)",
      "resizeHeaders": "Resize track headers",
      "title": "Tracks",
      "count": "{{count}} tracks"
    }
  },
  "i18n-next79": {
    "clipTransform": {
      "transform": "Transform",
      "reset": "Reset",
      "rotate180": "Rotate 180°",
      "rotate90CW": "Rotate 90° CW",
      "rotate90CCW": "Rotate 90° CCW",
      "flipHorizontal": "Flip horizontal",
      "flipVertical": "Flip vertical"
    },
    "reframeFocus": {
      "focusPoint": "Reframe focus point"
    },
    "tracking": {
      "selectSubject": "Select tracking subject",
      "trackedSubject": "Tracked subject",
      "instructions": "Drag around a subject. Enter creates a box. Arrow keys move it. Alt and arrow keys resize it. Shift uses larger steps. Delete clears it. Escape stops selection."
    },
    "transformGizmo": {
      "handlesLabel": "Transform handles: arrow keys move the clip (Shift for 10 px), period resets"
    }
  },
  "i18n-next77": {
    "bl1": {
      "ariaLabel": "BL-1 bass synth"
    },
    "wt1": {
      "ariaLabel": "WT-1 wavetable synth",
      "notPlaying": "This track does not play WT-1."
    },
    "wt1Body": {
      "pagesLabel": "WT-1 pages",
      "tabs": {
        "edit": "EDIT",
        "fx": "FX CHAIN",
        "lab": "LAB"
      },
      "panels": {
        "oscA": "OSC A",
        "oscB": "OSC B",
        "ampEnv": "AMP ENV",
        "modEnv": "MOD ENV"
      }
    },
    "fxDevice": {
      "ariaLabel": "{{name}} device"
    },
    "fxControls": {
      "power": "{{label}} power",
      "previous": "Previous",
      "next": "Next"
    },
    "harmony": {
      "chordLane": {
        "ariaLabel": "Chord track {{track}}: click an empty spot to add a chord",
        "chordAriaLabel": "{{chord}} chord",
        "empty": "CLICK TO ADD A CHORD · OR LOAD A PROGRESSION",
        "progression": "PROGRESSION",
        "snap": "Chord snap",
        "bar": "BAR",
        "beat": "BEAT",
        "target": "THE CHORDS IN THE VISIBLE BARS"
      },
      "scaleStrip": {
        "title": "SCALE",
        "modeLabel": "Scale mode",
        "modes": {
          "off": "OFF",
          "key": "KEY",
          "chords": "CHORDS"
        },
        "keyField": "KEY",
        "keyAriaLabel": "Scale key",
        "homeField": "HOME",
        "scaleField": "SCALE",
        "typeAriaLabel": "Scale type",
        "autoOption": "AUTO",
        "keyHint": "WRITTEN NOTES SNAP AT PLAYBACK",
        "chordsHint": "EACH CHORD SETS THE SCALE · GAPS USE HOME"
      },
      "chordRows": {
        "showNumerals": "Show as Roman Numerals",
        "preview": "Preview",
        "tabHint": "Tab: next chord, Shift-Tab: previous",
        "signature": "Signature",
        "chord": "Chord",
        "menu": "Chord actions",
        "applyProgression": "Apply progression…",
        "detect": "Detect Chords from Selection",
        "transpose": "Transpose chords…",
        "clear": "Clear Chords",
        "empty": "No chords yet. Ask the assistant for a progression, or pick one.",
        "selectClip": "Select a MIDI or audio clip first.",
        "noTimeline": "No timeline is open.",
        "pickerMode": "Chord set",
        "triads": "Triads",
        "sevenths": "Seventh chords",
        "symbol": "Chord symbol",
        "semitones": "Semitones",
        "transposeApply": "Transpose",
        "target": "THE CHORD TRACK"
      }
    }
  },
  "i18n-next98": {
    "envelope": {
      "title": "ENV",
      "note": "FILTER AD · AMP ADSR",
      "filter": "FILTER",
      "accent": "ACCENT",
      "amp": "AMP"
    },
    "filter": {
      "title": "FILTER",
      "responseLabel": "LFO + ENV → CUT"
    },
    "oscillator": {
      "title": "OSC"
    },
    "sub": {
      "title": "SUB",
      "shape": "SHAPE",
      "octave": "OCT"
    }
  },
  "i18n-next107": {
    "drum": {
      "ampEnv": {
        "title": "AMP ENV",
        "note": "AHD · ONE-SHOT"
      },
      "devicePages": "DR-1 pages",
      "tabs": {
        "edit": "EDIT",
        "padFx": "PAD FX",
        "groupFx": "GROUP FX"
      },
      "noise": {
        "title": "NOISE/RING"
      },
      "oscillator": {
        "title": "OSC"
      },
      "pad": {
        "title": "PAD"
      },
      "pitchEnv": {
        "title": "PITCH ENV"
      },
      "position": "POS",
      "sample": {
        "title": "SAMPLE"
      },
      "fx": {
        "allPads": "ALL 16 PADS"
      },
      "kitBrowser": {
        "title": "DR-1 kits",
        "glyphLegend": "kick · snare · hat · toms",
        "audioOff": "Start the timeline audio to hear kits.",
        "timelinePlaying": "The timeline plays the kit.",
        "auditionPlaying": "A one-bar groove plays on select.",
        "playPads": "Play the pads to hear kits.",
        "kick": "KICK",
        "snare": "SNARE",
        "hat": "HAT",
        "toms": "TOMS",
        "kickDecay": "Kick decay",
        "snareDecay": "Snare decay",
        "hatDecay": "Hat decay",
        "tempo": "Tempo"
      },
      "padPatchBrowser": {
        "title": "DR-1 pad patches",
        "glyphLegend": "pitch · amp · filter · source",
        "audioOff": "Start the timeline audio to hear patches.",
        "timelinePlaying": "The timeline plays the pad.",
        "auditionPlaying": "Three hits of the selected pad play on select.",
        "playPad": "Play the pad to hear patches.",
        "pitch": "PITCH",
        "amp": "AMP",
        "filter": "FILTER",
        "source": "SOURCE",
        "pitchEnv": "Pitch env",
        "ampDecay": "Amp decay",
        "oscSample": "Osc / sample",
        "noiseRing": "Noise / ring",
        "off": "off"
      }
    }
  },
  "i18n-next112-timeline": {
    "tracks": {
      "emptyHint": "Drag media here from the Library, or add a track to start."
    },
    "preview": {
      "failureSummary": "Timeline preview failed",
      "retry": "Retry preview",
      "automaticRecoveryFailed": "Automatic recovery failed. Your timeline is unchanged.",
      "restarting": "Restarting preview…",
      "videoFailure": "The video preview stopped decoding. Check that the source video is available and playable.",
      "mediaFailure": "Preview media could not be loaded. Check your connection and the source asset.",
      "rendererFailure": "The preview renderer stopped working. Retry the preview or reload this tab.",
      "stale": "stale",
      "bakeUnplayable": "bake unplayable — live 3D",
      "generating": "generating…",
      "renderingUnavailable": "Preview rendering unavailable",
      "noMediaAt": "No media at {{seconds}}s"
    }
  },
  "i18n-next116": {
    "fableSynth": {
      "tabs": {
        "edit": "EDIT",
        "fxChain": "FX CHAIN"
      },
      "pages": "{{device}} pages",
      "controls": {
        "noise": "Noise"
      },
      "wavetableEditor": {
        "title": "WAVETABLE → {{oscillator}}"
      },
      "bass": {
        "lfo": "LFO",
        "lfoNote": "→ CUTOFF · BAR-LOCKED",
        "accentSlide": "ACCENT · SLIDE",
        "accentHint": "VELOCITY ≥ ACC VEL = ACCENT · OVERLAP = SLIDE"
      },
      "effects": {
        "drive": "Drive",
        "chorus": "Chorus"
      },
      "actions": {
        "ok": "OK"
      },
      "presetBrowser": {
        "title": "WT-1 presets"
      }
    }
  },
  "i18n-next119": {
    "trackLane": {
      "addText": "Add text",
      "addMidiClip": "Add MIDI clip",
      "addGeneratedClipHere": "Add generated clip here…",
      "closeGap": "Close gap",
      "addBlockoutSet": "Add blockout set",
      "addBlockoutSetFailed": "Could not add the blockout set: {{error}}"
    }
  },
  "transformWithWorkflow": {
    "open": "Transform with workflow…"
  },
  "timelineAutomation": {
    "groups": {
      "mixer": "Mixer",
      "clips": "Clips on this track"
    },
    "params": {
      "volume": "Volume",
      "pan": "Pan",
      "opacity": "Opacity",
      "scale": "Scale",
      "positionX": "Position X",
      "positionY": "Position Y",
      "rotation": "Rotation",
      "brightness": "Brightness",
      "contrast": "Contrast",
      "saturation": "Saturation",
      "hue": "Hue",
      "blur": "Blur"
    },
    "showLanes": "Show automation lanes",
    "hideLanes": "Hide automation lanes",
    "addLane": "Automate a parameter",
    "turnOff": "Turn lane off",
    "turnOn": "Turn lane on",
    "removeLane": "Remove lane",
    "missingTarget": "Removed device",
    "laneLabel": "Automation lane: {{name}}",
    "deletePoint": "Delete point",
    "showAutomation": "Show automation",
    "mode": "Automation mode",
    "parameter": "Automation parameter",
    "modes": {
      "off": "Off",
      "read": "Read",
      "touch": "Touch",
      "latch": "Latch",
      "write": "Write"
    }
  },
  "stepSequencer": {
    "cmd": {
      "cut": "Cut",
      "copy": "Copy",
      "paste": "Paste",
      "pasteSteps": "Paste Steps",
      "repeatStep": "Repeat Step",
      "clearStep": "Clear Step",
      "toggleStep": "Toggle Step",
      "copyRow": "Copy Row",
      "pasteRow": "Paste Row",
      "pasteNewRow": "Paste to New Row",
      "pasteRowSettings": "Paste Row Settings",
      "duplicateRow": "Duplicate Row with Next Assignment",
      "deleteRow": "Delete Row",
      "deleteUnusedRows": "Delete Unused Rows",
      "clearRow": "Clear Row",
      "clearModeRow": "Clear Current Mode for Row",
      "renameRow": "Rename Row",
      "soloRow": "Solo Row",
      "muteRow": "Mute Row",
      "clearPattern": "Clear Pattern",
      "clearModeAll": "Clear Current Mode for All Rows",
      "clearModeNoteRows": "Clear Current Edit Mode for Note Rows",
      "clearModeAutomationRows": "Clear Current Edit Mode for Automation Rows",
      "transposeUp": "Transpose +1 Semitone",
      "transposeDown": "Transpose -1 Semitone",
      "transposeOctaveUp": "Transpose +1 Octave",
      "transposeOctaveDown": "Transpose -1 Octave",
      "rotatePatternLeft": "Rotate Pattern Left",
      "rotatePatternRight": "Rotate Pattern Right",
      "rotateRowLeft": "Rotate Row Left",
      "rotateRowRight": "Rotate Row Right",
      "rotateModeLeft": "Rotate Current Mode Values Left",
      "rotateModeRight": "Rotate Current Mode Values Right",
      "randomizeRows": "Randomize Selected Rows",
      "randomizeAll": "Randomize All Rows",
      "randomizeSteps": "Randomize Selected Steps",
      "patternRateUp": "Increase Pattern Step Rate",
      "patternRateDown": "Decrease Pattern Step Rate",
      "rowRateUp": "Increase Row Step Rate",
      "rowRateDown": "Decrease Row Step Rate",
      "loopStartUp": "Move Loop Start Right",
      "loopStartDown": "Move Loop Start Left",
      "loopEndUp": "Move Loop End Right",
      "loopEndDown": "Move Loop End Left",
      "mono": "Mono Mode",
      "savePattern": "Save Pattern",
      "saveTemplate": "Save Template",
      "storeDefaultTemplate": "Store as Default Pattern Template",
      "revertDefaultTemplate": "Revert to Default Pattern Template",
      "liveRecord": "Live Pattern Recording",
      "learnAdd": "Learn (Add)",
      "nextMode": "Next Edit Mode",
      "previousMode": "Previous Edit Mode",
      "showSubrows": "Show Subrows",
      "hideSubrows": "Hide Subrows",
      "showAllSubrows": "Show Subrows for All Rows",
      "hideAllSubrows": "Hide Subrows for All Rows",
      "browser": "Show Pattern Browser",
      "inspector": "Show Local Inspector",
      "nextPage": "Next Page",
      "moveLeft": "Select Previous Step",
      "moveRight": "Select Next Step",
      "moveUp": "Select Step Above",
      "moveDown": "Select Step Below",
      "extendLeft": "Extend Selection Left",
      "extendRight": "Extend Selection Right",
      "mode": {
        "onOff": "On/Off",
        "velocity": "Velocity / Value",
        "gate": "Gate",
        "tie": "Tie",
        "note": "Note",
        "octave": "Octave",
        "repeat": "Repeat",
        "chance": "Chance",
        "offset": "Offset",
        "stepRate": "Step Rate",
        "skip": "Skip",
        "loop": "Loop"
      },
      "patternPlayback": {
        "forward": "Pattern Playback: Forward",
        "backward": "Pattern Playback: Backward",
        "pingPong": "Pattern Playback: Ping-Pong",
        "pendulum": "Pattern Playback: Pendulum",
        "wander": "Pattern Playback: Wander",
        "shuffle": "Pattern Playback: Shuffle",
        "random": "Pattern Playback: Random"
      },
      "rowPlayback": {
        "forward": "Row Playback: Forward",
        "backward": "Row Playback: Backward",
        "pingPong": "Row Playback: Ping-Pong",
        "pendulum": "Row Playback: Pendulum",
        "wander": "Row Playback: Wander",
        "shuffle": "Row Playback: Shuffle",
        "random": "Row Playback: Random"
      },
      "extendUp": "Extend Selection Up",
      "extendDown": "Extend Selection Down"
    },
    "browser": {
      "patterns": "Patterns",
      "templates": "Templates",
      "factory": "Factory",
      "user": "User",
      "empty": "Nothing here yet.",
      "search": "Search patterns",
      "actions": "Pattern actions",
      "untitled": "Untitled Pattern",
      "useProjectKey": "Use Project Key",
      "newFolder": "New Folder",
      "renameFolder": "Rename Folder",
      "deleteFolder": "Delete Folder",
      "folderName": "Folder name",
      "folderActions": "Folder actions"
    }
  },
  "timelineRedesign": {
    "preview": {
      "moreOptions": "Preview options",
      "stepFrameHint": "←/→ step frame",
      "volume": "Volume"
    },
    "toolbar": {
      "moreTools": "More tools",
      "view": "View",
      "barsRuler": "Bars ruler",
      "trackHeight": "Track height"
    },
    "trackHeader": {
      "moreActions": "Track actions",
      "targetTrack": "Target track",
      "syncLock": "Sync lock",
      "effectsChain": "Effects chain",
      "automation": "Automation"
    }
  }
};
