export default {
  "common": {
    "save": "Speichern",
    "cancel": "Abbrechen"
  },
  "batch2_25": {
    "common": {
      "apply": "Anwenden"
    },
    "audioGain": {
      "title": "Audiolautstärke",
      "change": "Ändern",
      "setGainTo": "Lautstärke setzen auf",
      "adjustGainBy": "Lautstärke anpassen um",
      "gain": "Lautstärke",
      "rangeError": "Gib einen Wert zwischen {{min}} und {{max}} dB ein.",
      "noAudio": "Keiner der ausgewählten Clips enthält Ton.",
      "appliesToOne": "Wird auf den ausgewählten Clip angewendet.",
      "appliesToMany_one": "Wird auf {{count}} Clip mit Ton angewendet.",
      "appliesToMany_other": "Wird auf {{count}} Clips mit Ton angewendet."
    },
    "pasteAttributes": {
      "title": "Attribute einfügen",
      "confirm": "Einfügen",
      "from": "Aus „{{name}}“",
      "empty": "Der kopierte Clip enthält keine Attribute, die diese Clips übernehmen können.",
      "groups": {
        "motion": "Bewegung (Position, Skalierung, Drehung, Zuschnitt, Ecken)",
        "opacity": "Deckkraft und Mischmodus",
        "effects": "Videoeffekte",
        "animations": "Animationen und Keyframes",
        "speed": "Geschwindigkeit",
        "volume": "Lautstärke",
        "audioEffects": "Audioeffekte"
      }
    },
    "speedDuration": {
      "title": "Clipgeschwindigkeit / Dauer",
      "speed": "Geschwindigkeit",
      "duration": "Dauer",
      "rangeError": "{{min}}–{{max}} %",
      "ripple": "Ripple-Bearbeitung, nachfolgende Clips verschieben",
      "multipleClips_one": "Alle {{count}} Clips übernehmen diese Geschwindigkeit. Die Dauer richtet sich nach der Länge des jeweiligen Clips.",
      "multipleClips_other": "Alle {{count}} Clips übernehmen diese Geschwindigkeit. Die Dauer richtet sich nach der Länge des jeweiligen Clips."
    }
  },
  "batch2_26": {
    "daw": {
      "dock": {
        "noClipOpen": "Kein Clip geöffnet",
        "noClipOpenDescription": "Doppelklicke auf einen MIDI-Clip, um seine Noten hier zu bearbeiten.",
        "editSelectedClip": "Ausgewählten Clip bearbeiten",
        "mixer": "Mixer",
        "devices": "Geräte",
        "pianoRoll": "Piano-Roll",
        "harmony": "Harmonie",
        "ariaLabel": "DAW-Andockbereich",
        "dock": "Andockbereich"
      },
      "mixer": {
        "title": "Mixer",
        "channels": "Kanäle",
        "emptyTitle": "Keine Audio- oder MIDI-Spuren",
        "emptyDescription": "Füge eine Audio- oder MIDI-Spur hinzu, um sie hier abzumischen.",
        "levelEdit": "Pegel von {{channel}}: {{level}}, bearbeiten",
        "levelDb": "Pegel von {{channel}} in dB",
        "channelAriaLabel": "Kanal {{channel}}",
        "openInstrument": "{{instrument}} öffnen",
        "openTrackInstrument": "Instrument {{channel}} öffnen: {{instrument}}",
        "stereoOut": "Stereoausgang",
        "pan": "Panorama von {{channel}}",
        "unmuteChannel": "Stummschaltung für {{channel}} aufheben",
        "muteChannel": "{{channel}} stummschalten",
        "unsolo": "Solo aufheben",
        "solo": "Solo",
        "unsoloChannel": "Solo für {{channel}} aufheben",
        "soloChannel": "{{channel}} auf Solo schalten"
      },
      "transport": {
        "masterLevel": "Master-Pegel",
        "toolbar": "Transportsteuerung",
        "returnToStart": "Zum Anfang zurückkehren",
        "pause": "Pause",
        "play": "Abspielen",
        "stopAndReturn": "Stoppen und zum Anfang zurückkehren",
        "stop": "Anhalten",
        "loopOn": "Schleife aktiv: Bereich von In bis Out wird abgespielt",
        "loopOff": "Auswahl oder sichtbare Takte wiederholen",
        "loop": "Schleife",
        "metronomeOn": "Metronom an",
        "metronomeOff": "Metronom aus",
        "metronome": "Metronom",
        "position": "Position",
        "barsBeatsTicks": "Takte, Schläge und Ticks",
        "timecode": "Timecode",
        "tempoBpm": "Tempo in BPM",
        "timeSignature": "Taktart",
        "unmute": "Stummschaltung aufheben",
        "mute": "Stummschalten",
        "volume": "Lautstärke",
        "master": "Master"
      },
      "effects": {
        "noEditor": "Für diesen Effekt gibt es noch keinen Editor.",
        "add": "Effekt hinzufügen"
      },
      "devices": {
        "loading": "{{label}} wird geladen",
        "channel": "Kanal",
        "audio": "Audio",
        "noChannelSelected": "Kein Kanal ausgewählt",
        "noChannelSelectedDescription": "Wähle eine Audio- oder MIDI-Spur oder den Master aus, um die Geräte anzuzeigen.",
        "deviceChain": "Gerätekette"
      }
    }
  },
  "batch2_27": {
    "panels": {
      "daw": "DAW",
      "program": "Programm",
      "source": "Quelle",
      "timeline": "Zeitleiste",
      "script": "Skript",
      "inspector": "Inspektor",
      "shot": "Einstellung",
      "instruments": "Instrumente",
      "assistant": "Assistent",
      "history": "Verlauf",
      "code": "Code",
      "storyboard": "Storyboard",
      "effectControls": "Effekteinstellungen",
      "motion": "Bewegung",
      "color": "Farbe",
      "ai": "KI"
    },
    "unavailable": {
      "tracks": "Der DAW-Modus hat eine eigene Spuransicht. Deaktiviere ihn (Alt+M), um das Zeitleistenfenster zu öffnen.",
      "source": "Wähle unter Assets ein Asset aus, um es in Quelle zu öffnen.",
      "shot": "Wähle einen Einstellungsclip aus, um sein Einstellungsfenster zu öffnen.",
      "instruments": "Füge eine MIDI-Spur hinzu, um Instrumente zu verwenden.",
      "code": "Diese Zeitleiste enthält keinen Code.",
      "transcript": "Diese Zeitleiste enthält kein Skript.",
      "generic": "Im Bereich {{panel}} gibt es noch nichts anzuzeigen."
    }
  },
  "i18n-cont-inspector-02": {
    "keyframes": {
      "properties": {
        "opacity": "Deckkraft",
        "position": "Position",
        "scale": "Skalieren",
        "rotation": "Drehung",
        "orbit": "Kamerafahrt im Kreis",
        "fieldOfView": "Sichtfeld",
        "zoom": "Zoom",
        "cameraPosition": "Position",
        "cameraTarget": "Ziel",
        "cameraLens": "Objektiv",
        "cameraRoll": "Rollen"
      },
      "inputs": {
        "opacity": "Deckkraft",
        "positionX": "Position X",
        "positionY": "Position Y",
        "scaleX": "X-Skalierung",
        "scaleY": "Y-Skalierung",
        "rotationDegrees": "Drehung in Grad",
        "cameraAzimuth": "Kamera-Azimut",
        "cameraElevation": "Kamera-Elevation",
        "cameraFieldOfView": "Kamera-Sichtfeld",
        "cameraZoom": "Kamera-Zoom",
        "cameraPositionX": "Kameraposition X",
        "cameraPositionY": "Kameraposition Y",
        "cameraPositionZ": "Kameraposition Z",
        "cameraTargetX": "Kameraziel X",
        "cameraTargetY": "Kameraziel Y",
        "cameraTargetZ": "Kameraziel Z",
        "cameraLens": "Kameraobjektiv in Millimetern",
        "cameraRoll": "Kamerarollen in Grad"
      },
      "easing": {
        "linear": "Linear",
        "easeIn": "Sanft einblenden",
        "easeOut": "Sanft ausblenden",
        "easeInOut": "Sanft ein- und ausblenden",
        "hold": "Halten"
      },
      "laneLabel": "Keyframes für {{property}}",
      "keyframeAt": "Keyframe für {{property}} bei {{time}}",
      "keyframeTooltip": "Ziehen zum Ändern des Zeitpunkts. Rechtsklick für Übergang oder Löschen.",
      "keyframeMenuLabel": "Optionen für Keyframe von {{property}}",
      "deleteKeyframe": "Keyframe löschen",
      "movePlayheadToAnimate": "Bewege den Abspielkopf über den Clip, um zu animieren",
      "stopAnimatingTooltip": "Animation von {{property}} stoppen",
      "animateTooltip": "{{property}} animieren",
      "stopAnimatingLabel": "Animation von {{property}} stoppen",
      "animateLabel": "{{property}} animieren",
      "previousKeyframe": "Vorheriger Keyframe",
      "deleteAtPlayhead": "Keyframe am Abspielkopf löschen",
      "addAtPlayhead": "Keyframe am Abspielkopf hinzufügen",
      "deletePropertyKeyframe": "Keyframe für {{property}} löschen",
      "addPropertyKeyframe": "Keyframe für {{property}} hinzufügen",
      "nextKeyframe": "Nächster Keyframe"
    }
  },
  "i18n-cont-music-09": {
    "effects": {
      "labels": {
        "gain": "Lautstärke",
        "eq3": "3-Band-EQ",
        "filter": "Filter",
        "compressor": "Kompressor",
        "colorCorrection": "Farbe",
        "videoBlur": "Weichzeichnen",
        "sharpen": "Schärfen",
        "vignette": "Vignette",
        "chromaKey": "Chroma-Key",
        "eq": "EQ",
        "ott": "OTT",
        "comp": "Kompressor",
        "drive": "Ansteuerung",
        "lab": "Lab",
        "chorus": "Chorus",
        "echo": "Tape-Echo",
        "reverb": "Hall",
        "limiter": "Limiter"
      },
      "parameters": {
        "gainDb": "Lautstärke",
        "frequency": "Frequenz",
        "q": "Q",
        "attackMs": "Ansprechzeit",
        "releaseMs": "Veröffentlichen",
        "kneeDb": "Knie",
        "brightness": "Helligkeit",
        "contrast": "Kontrast",
        "saturation": "Sättigung",
        "hue": "Farbton",
        "temperature": "Temperatur",
        "tint": "Tönung",
        "shadows": "Schatten",
        "highlights": "Lichter",
        "radius": "Radius",
        "amount": "Betrag",
        "threshold": "Schwellenwert",
        "intensity": "Intensität",
        "softness": "Weichheit",
        "tolerance": "Toleranz",
        "spill": "Übersprechen",
        "thresholdDb": "Schwellenwert"
      },
      "mode": "Modus",
      "filter": {
        "lowPass": "Tiefpass",
        "highPass": "Hochpass",
        "bandPass": "Bandpass"
      },
      "eq": {
        "band": "{{band}}-Band",
        "bands": {
          "low": "Tiefen",
          "mid": "Mitten",
          "high": "Höhen"
        },
        "lowShelf": "Tiefen-Shelf",
        "midPeak": "Mitten-Peak",
        "highShelf": "Höhen-Shelf",
        "curveHelp": "Ziehe die Griffe, um Frequenz und Pegel einzustellen. Scrolle am mittleren Griff, um Q zu ändern.",
        "curveHint": "Bänder ziehen · Mitte scrollen für Q"
      },
      "frequencyShort": "Frequenz",
      "q": "Q",
      "compressor": {
        "ratio": "Verhältnis",
        "curveHelp": "Ziehe T für den Schwellenwert, R für das Verhältnis. Scrolle auf T, um die Kniebreite zu ändern.",
        "curveHint": "T ziehen = Schwellenwert · R = Verhältnis · auf T scrollen = Knie"
      },
      "chromaKeyColor": "Schlüsselfarbe",
      "reorderHelp": "Zum Neuordnen ziehen oder Alt + Pfeiltasten verwenden",
      "reorder": "{{label}}-Effekt neu anordnen",
      "removeHelp": "Effekt entfernen",
      "remove": "{{label}}-Effekt entfernen",
      "fxChain": "Effektkette",
      "dspChain": "DSP-Kette",
      "add": "Hinzufügen",
      "emptyPrefix": "Keine Effekte. Klicke auf",
      "emptySuffix": "zum Einfügen."
    }
  },
  "i18n-next3": {
    "timeline": {
      "projectSettings": {
        "title": "Projekteinstellungen",
        "apply": "Anwenden",
        "canvasSize": "Leinwandgröße",
        "canvasPreset": "Leinwandvorlage",
        "width": "Breite",
        "height": "Höhe",
        "frameRate": "Bildrate",
        "frameRatePreset": "Bildratenvorlage",
        "tempo": "Tempo",
        "beatsPerBar": "Schläge pro Takt",
        "beatUnit": "Schlageinheit",
        "beatOneAt": "Taktanfang bei",
        "zeroOrMore": "0 oder mehr",
        "custom": "Benutzerdefiniert…",
        "resolutions": {
          "1920x1080": "1080p — 1920 × 1080 (16:9)",
          "1280x720": "720p — 1280 × 720 (16:9)",
          "3840x2160": "4K UHD — 3840 × 2160 (16:9)",
          "1080x1920": "Hochformat — 1080 × 1920 (9:16)",
          "1080x1080": "Quadrat — 1080 × 1080 (1:1)",
          "1080x1350": "Hochformat — 1080 × 1350 (4:5)"
        },
        "parts_one": "Dein {{count}} Part behält dieselben Noten und wird im neuen Tempo abgespielt. Der Clip wird um den ersten Schlag gestreckt. Bild- und Audioclips bleiben an ihrer Position.",
        "parts_other": "Deine {{count}} Parts behalten dieselben Noten und werden im neuen Tempo abgespielt. Die Clips werden um den ersten Schlag gestreckt. Bild- und Audioclips bleiben an ihrer Position.",
        "clips_one": "Clip",
        "clips_other": "Clips",
        "midiNote_one": "Dein {{count}} Part behält dieselben Noten und wird im neuen Tempo abgespielt – der Clip wird um den ersten Schlag gestreckt. Bild- und Audioclips bleiben an ihrer Position.",
        "midiNote_other": "Deine {{count}} Parts behalten dieselben Noten und werden im neuen Tempo abgespielt – die Clips werden um den ersten Schlag gestreckt. Bild- und Audioclips bleiben an ihrer Position.",
        "canvasHelp": "Gilt für die Vorschau und das exportierte Video. Vorhandene Clips behalten ihre Quellauflösung und werden an die Leinwand angepasst."
      },
      "adaptFormat": {
        "trackUnavailable": "Verfolge zuerst ein Motiv, um „Ausgewähltem Objekt folgen“ zu verwenden.",
        "smartUnavailable": "Für Smart Reframe braucht jeder visuelle Clip eine aktuelle Motivverfolgung oder eine festgelegte Kadrierung. Verwende „Zentrieren“, bis diese Angaben vorliegen.",
        "title": "Format anpassen",
        "createPlural_one": "Anpassung erstellen",
        "createPlural_other": "Anpassungen erstellen",
        "createSingular": "Anpassung erstellen",
        "original": "Original",
        "targetFormats": "Zielformate",
        "strategy": "Strategie",
        "center": "Zentrieren",
        "smartReframe": "Intelligenter Bildausschnitt",
        "followObject": "Ausgewähltem Objekt folgen",
        "reframeSubject": "Motiv neu kadrieren",
        "safeMargin": "Sicherer Rand",
        "note": "Neue Sequenzen verwenden dieselben Quelldateien. Der ursprüngliche Schnitt wird weder skaliert noch geändert."
      },
      "history": {
        "saveTypes": {
          "manual": "Manuell",
          "autosave": "Automatisch",
          "restore": "Wiederherstellen"
        },
        "restoreVersionLabel": "Version {{version}} wiederherstellen",
        "deleteVersionLabel": "Version {{version}} löschen",
        "restore": "Wiederherstellen",
        "delete": "Löschen",
        "saveAction": "eine Version speichern",
        "restoreAction": "diese Version wiederherstellen",
        "deleteAction": "diese Version löschen",
        "saving": "Wird gespeichert…",
        "saveVersion": "Version speichern",
        "title": "Verlauf",
        "loading": "Versionen werden geladen",
        "loadError": "Versionen konnten nicht geladen werden",
        "loadErrorSummary": "Timeline-Versionen konnten nicht geladen werden",
        "emptyTitle": "Noch keine Versionen",
        "emptyDescription": "Speichere eine Version, um einen Schnappschuss der Sequenz zu erstellen, zu dem du zurückkehren kannst.",
        "saveDialogTitle": "Version speichern",
        "nameLabel": "Name (optional)",
        "snapshotHelp": "Erstellt einen Schnappschuss der Sequenz im aktuellen Zustand.",
        "restoreQuestion": "Wiederherstellen?",
        "restoreVersionQuestion": "v{{version}} wiederherstellen?",
        "restoreDescription": "Dadurch werden die aktuellen Spuren, Clips und Markierungen durch diesen Schnappschuss ersetzt.",
        "restoreHelp": "Zuerst wird ein Schnappschuss des aktuellen Zustands gespeichert. So kannst du die Wiederherstellung über diese Liste rückgängig machen.",
        "deleteQuestion": "Löschen?",
        "deleteVersionQuestion": "v{{version}} löschen?",
        "deleteWarning": "Diese Aktion kann nicht rückgängig gemacht werden."
      },
      "tools": {
        "select": "Auswählen",
        "cut": "Ausschneiden",
        "ripple": {
          "label": "Ripple-Bearbeitung",
          "description": "Ziehe an einer Kante. Spätere Clips rücken nach, damit keine Lücke entsteht"
        },
        "rippleDescription": "Beim Kürzen und Löschen wird die Lücke geschlossen",
        "dropMode": "Ablagemodus",
        "overwrite": "Überschreiben",
        "overwriteDescription": "Beim Ablegen wird der überdeckte Bereich ersetzt",
        "insert": "Einfügen",
        "insertDescription": "Beim Ablegen werden spätere Clips nach rechts verschoben (oder ziehe in jedem Modus mit Strg)",
        "overlap": "Überlagern",
        "overlapDescription": "Beim Ablegen werden Clips übereinandergelegt und überblendet",
        "snap": "Einrasten",
        "snapDescription": "Halte beim Ziehen Alt gedrückt, um das Einrasten zu umgehen",
        "bars": "Takte",
        "barsDescription": "Das Lineal zählt Takte und Schläge statt Sekunden",
        "gridDivision": "Rasterteilung",
        "linked": "Verknüpft",
        "linkedDescription": "Video und Audio werden gemeinsam verschoben",
        "follow": "Folgen",
        "followDescription": "Die Spuren scrollen während der Wiedergabe mit, damit der Abspielkopf sichtbar bleibt",
        "trackSelect": {
          "label": "Spur auswählen",
          "description": "Klicke, um alle Clips ab dieser Stelle auszuwählen. Umschalt: nur diese Spur"
        },
        "trackSelectBackward": {
          "label": "Spur rückwärts auswählen",
          "description": "Klicke, um alle Clips bis zu dieser Stelle auszuwählen. Umschalt: nur diese Spur"
        },
        "roll": {
          "label": "Rollschnitt",
          "description": "Ziehe einen Schnitt. Der angrenzende Clip gibt ab, was dieser Clip dazugewinnt"
        },
        "rateStretch": {
          "label": "Geschwindigkeit anpassen",
          "description": "Ziehe an einer Kante. Die Clipgeschwindigkeit ändert sich, damit die neue Länge ausgefüllt wird"
        },
        "slip": {
          "label": "Schleife",
          "description": "Ziehe einen Clip, um zu ändern, welcher Teil der Quelle abgespielt wird"
        },
        "slide": {
          "label": "Verschieben",
          "description": "Ziehe einen Clip entlang seiner Spur. Die Clips auf beiden Seiten werden passend gekürzt"
        },
        "hand": {
          "label": "Hand",
          "description": "Ziehe, um durch die Timeline zu scrollen"
        },
        "zoom": {
          "label": "Zoom",
          "description": "Klicke, um an dieser Stelle hineinzuzoomen. Alt-Klick zoomt heraus"
        }
      }
    }
  },
  "i18n-next6": {
    "common": {
      "back": "Zurück",
      "cancel": "Abbrechen",
      "delete": "Löschen",
      "save": "Speichern",
      "search": "Suchen"
    },
    "preview": {
      "autoQuality": "Automatisch ({{quality}})",
      "exitFullscreen": "Vollbild beenden",
      "framesPerSecond_one": "{{count}} fps",
      "framesPerSecond_other": "{{count}} fps",
      "full": "Vollständig",
      "fullscreen": "Vollbild",
      "half": "Halb",
      "goToStart": "Zum Anfang",
      "goToEnd": "Zum Ende",
      "loop": "Schleife",
      "loopOnDescription": "Wiederholung aktiv: Die Wiedergabe wiederholt den In- bis Out-Bereich",
      "loopPlayback": "Wiedergabe wiederholen",
      "mute": "Stummschalten",
      "nextClipBoundary": "Nächste Clipgrenze",
      "pause": "Pause",
      "play": "Abspielen",
      "previewArea": "Vorschaubereich",
      "previewQuality": "Vorschauqualität",
      "previousClipBoundary": "Vorherige Clipgrenze",
      "quarter": "Viertel",
      "scrubTimeline": "Timeline abspielen",
      "showMatte": "Maske anzeigen",
      "showSubjectMatte": "Zeige die Motivmaske des ausgewählten Clips statt des Bildes",
      "stepBackOneFrame": "Ein Bild zurück",
      "stepForwardOneFrame": "Ein Bild vor",
      "stop": "Anhalten",
      "stopAndReturnToStart": "Stoppen und zum Anfang zurückkehren",
      "transport": "Transportsteuerung",
      "unmute": "Stummschaltung aufheben",
      "volume": "Lautstärke"
    },
    "trackHeader": {
      "clickToRename": "Zum Umbenennen klicken",
      "deleteTrack": "Spur löschen",
      "deleteTrackQuestion": "Spur löschen?",
      "dragToReorder": "Ziehen, um die Spur neu anzuordnen",
      "duplicateTrack": "Spur duplizieren",
      "editInstrument": "Instrument bearbeiten",
      "effectsChainEmpty": "Effektkette (leer)",
      "effectsChain_one": "Effektkette ({{count}} Effekt)",
      "effectsChain_other": "Effektkette ({{count}} Effekte)",
      "hideEffectsChain": "Effektkette ausblenden",
      "hideTrack": "Spur ausblenden",
      "insertTrackAbove": "{{type}}-Spur darüber einfügen",
      "insertTrackBelow": "{{type}}-Spur darunter einfügen",
      "instrumentFor": "Instrument für {{name}}",
      "presetFor": "Preset für {{name}}",
      "lockTrack": "Spur sperren",
      "moveToFolder": "Zu {{name}} verschieben",
      "mute": "Stummschalten",
      "newFolderWithTrack": "Neuen Ordner mit dieser Spur erstellen",
      "notTargetedDescription": "Nicht als Ziel ausgewählt: Bearbeitungen am Abspielkopf und Einfügen überspringen diese Spur. Klicken, um sie als Ziel auszuwählen.",
      "removeFromFolder": "Aus Ordner entfernen",
      "rename": "Umbenennen",
      "reorderTrack": "{{name}} neu ordnen",
      "resizeTrackHeight": "Spurhöhe anpassen",
      "showEffectsChain": "Effektkette anzeigen",
      "showTrack": "Spur anzeigen",
      "solo": "Solo",
      "syncLockOffDescription": "Sync-Sperre aus: Änderungen auf anderen Spuren lassen diese Spur an ihrer Stelle. Klicken, um sie einzuschalten.",
      "syncLockOnDescription": "Sync-Sperre an: Änderungen auf anderen Spuren verschieben diese Spur. Klicken, um sie auszuschalten.",
      "targetTrack": "{{type}}-Spur {{index}} als Ziel auswählen",
      "targetedDescription": "Als Ziel ausgewählt: Bearbeitungen am Abspielkopf, Quellenbearbeitungen und Einfügen verwenden diese Spur. Klicken, um die Zielauswahl aufzuheben.",
      "trackAndClipsDeleted": "Spur „{{name}}“ und alle zugehörigen Clips werden gelöscht.",
      "trackName": "Spurname: {{name}}",
      "trackTypeIndex": "{{type}}-Spur {{index}}",
      "turnSyncLockOff": "Sync-Sperre ausschalten",
      "turnSyncLockOn": "Sync-Sperre einschalten",
      "typeIndex": "{{type}} {{index}}",
      "unlockToDelete": "Spur „{{name}}“ und ihre Clips entsperren, um sie zu löschen",
      "unlockTrack": "Spur entsperren",
      "unmute": "Stummschaltung aufheben",
      "unsolo": "Solo aufheben"
    }
  },
  "i18n-next15": {
    "wavetable": {
      "decoding": "Wird decodiert…",
      "decodeFailed": "Decodierung fehlgeschlagen: {{error}}",
      "audioMetadata": "{{duration}} s · {{sampleRate}} Hz · {{samples}} Samples",
      "maxFrames_one": "Maximal {{count}} Frame",
      "maxFrames_other": "Maximal {{count}} Frames",
      "close": "Schließen",
      "drawTab": "Zeichnen",
      "importAudio": "Audio importieren",
      "name": "Name",
      "readOnlyHint": "Schreibgeschützt (Werk). Zum Bearbeiten duplizieren.",
      "drawHint": "Ziehe, um den ausgewählten Frame zu zeichnen. POS verändert sich beim Abspielen über die Frames.",
      "seed": "Startwert",
      "sine": "Sinus",
      "saw": "Sägezahn",
      "square": "Quadrat",
      "triangle": "Dreieck",
      "pen": "Stift",
      "smooth": "Glätten",
      "snap": "Einrasten",
      "clear": "Leeren",
      "updateTable": "Tabelle aktualisieren",
      "createTable": "Tabelle erstellen",
      "file": "Datei",
      "singleCycle": "Einzelner Zyklus",
      "autoDetect": "Automatisch erkennen",
      "fixedLength": "Feste Länge",
      "cycle": "Zyklus",
      "samplesPerFrame": "Samples / Frame",
      "loadAudioToBegin": "Lade eine Audiodatei, um zu beginnen",
      "audioModeHelp": "Einzelner Zyklus: Der ganze Clip entspricht 1 Frame. Automatisch erkennen: Tonhöhe schätzen und nach Zyklen aufteilen. Feste Länge: alle N Samples aufteilen. Bis zu {{count}} Frames.",
      "loadFrames": "Frames laden →",
      "previousPreset": "Vorheriges Preset",
      "presetName": "Presetname",
      "preset": "Voreinstellung",
      "custom": "Benutzerdefiniert",
      "factory": "Werk",
      "user": "Benutzerdefiniert",
      "unsavedChanges": "Nicht gespeicherte Änderungen",
      "nextPreset": "Nächstes Preset",
      "browse": "Durchsuchen",
      "save": "Speichern",
      "scope": "Bereich",
      "spectrum": "Spektrum",
      "midi": "MIDI",
      "voices_one": "Stimme",
      "voices_other": "Stimmen",
      "eqLabel": "Parametrischer Vierband-Equalizer",
      "fourBand": "4 Bänder",
      "bypass": "Umgehen",
      "autoEqTitle": "Auto-EQ: Spektrum an eine Referenz anpassen",
      "selectEqBand": "EQ-Band auswählen",
      "selectEqBandNumber": "EQ-Band {{count}} auswählen",
      "eqResponseLabel": "EQ-Kurve. Ziehe die Punkte, um Frequenz und Gain einzustellen.",
      "eqCorrectionTitle": "Korrektur für eine exakte Anpassung an die Referenz",
      "bypassedSuffix": ", umgangen",
      "eqBandDetails": "EQ-Band {{count}}, {{frequency}}, {{gain}}, Q {{q}}{{state}}",
      "eqBandInstructions": "Band {{count}}: Frequenz / Gain ziehen · Mausrad für Q · Umschalt für Feineinstellung · Doppelklick zum Zurücksetzen",
      "enableEqBand": "EQ-Band {{count}} aktivieren",
      "bandNumber": "Band {{count}}",
      "lowShelf": "Tiefen-Shelf",
      "bell": "Glocke",
      "highShelf": "Höhen-Shelf",
      "resetSelectedBand": "Ausgewähltes Band zurücksetzen",
      "reset": "Zurücksetzen"
    },
    "progressionBrowser": {
      "label": "Akkordfolgen-Browser",
      "title": "Akkordfolgen",
      "inKey": "in {{key}}",
      "keyLabel": "Tonart",
      "searchLabel": "Akkordfolgen suchen",
      "searchPlaceholder": "Stimmung, Stufen oder Akkord suchen",
      "random": "Zufällig",
      "done": "Fertig",
      "familyLabel": "Akkordfolgen-Familie",
      "all": "Alle",
      "listLabel": "Akkordfolgen",
      "barCount_one": "{{count}} Takt",
      "barCount_other": "{{count}} Takte",
      "chordCount_one": "{{count}} Akkord",
      "chordCount_other": "{{count}} Akkorde",
      "noMatches": "Keine passende Akkordfolge gefunden.",
      "footer": "Klicke zum Laden · ↑ ↓ zum Durchgehen der Liste · Laden ersetzt {{target}} · Enter / Esc zum Schließen"
    }
  },
  "i18n-next20": {
    "chordEditor": {
      "selected": "AUSGEWÄHLT",
      "root": "WURZEL",
      "type": "TYP",
      "previousInversion": "Vorherige Umkehrung",
      "inversion_one": "INV {{count}}",
      "inversion_other": "INV {{count}}",
      "nextInversion": "Nächste Umkehrung",
      "delete": "LÖSCHEN"
    },
    "bassPatchBrowser": {
      "title": "BL-1-Patches",
      "glyphLegend": "Welle · Filter · Hüllkurve · LFO",
      "timelineAuditionHint": "Die Timeline spielt den Patch ab.",
      "shortAuditionHint": "Bei Auswahl wird eine kurze Basslinie abgespielt.",
      "keysAuditionHint": "Spiele auf den Tasten, um Patches zu hören.",
      "wave": "Welle",
      "filter": "Filter",
      "env": "HÜLLKURVE",
      "lfo": "LFO",
      "reso": "Resonanz",
      "sustain": "Halten",
      "lfoDepth": "LFO-Tiefe",
      "off": "aus",
      "envelope": "A / D / R"
    },
    "kitMixPanel": {
      "label": "Kit-Automix",
      "title": "KIT-MIX",
      "listening": "HÖRT ZU {{percent}}%",
      "error": "FEHLER {{before}} → {{after}} dB",
      "needsTwoPads": "ZWEI KLINGENDE PADS ERFORDERLICH",
      "playThenLearn": "SPIELE DAS KIT, DANN LERNEN",
      "reference": "Kit-Mix-Referenz",
      "amountTitle": "Wie viel des angepassten Pegels für die Nutzung übernommen wird",
      "amount": "Kit-Mix-Anteil",
      "stop": "STOPP",
      "relearn": "NEU LERNEN",
      "learn": "LERNEN",
      "apply": "ANWENDEN",
      "undo": "RÜCKGÄNGIG",
      "spectrumLabel": "Kit-Spektrum im Vergleich zur Referenz",
      "padMovesLabel": "Pad-Pegelbewegungen",
      "kitEnergy": "{{percent}}% der Kit-Energie",
      "hold": "HALTEN"
    }
  },
  "i18n-next24": {
    "presetBrowser": {
      "mode": {
        "kept": "BEHALTEN",
        "audition": "VORHÖREN",
        "variant": "VARIANTE",
        "bKept": "B · BEHALTEN"
      },
      "dialogLabel": "Preset-Browser",
      "search": "Suchen",
      "searchPresets": "Presets suchen",
      "role": "Rolle",
      "character": "Figur",
      "collection": "Sammlung",
      "favorites": "Favoriten",
      "user": "Benutzer",
      "itemCount": "{{visible}} von {{total}}",
      "noMatches": "Nichts entspricht diesen Filtern. Entferne einen Chip, um mehr zu sehen.",
      "removeFavorite": "{{name}} aus Favoriten entfernen",
      "addFavorite": "{{name}} zu Favoriten hinzufügen",
      "untagged": "Ohne Tags",
      "keep": "BEHALTEN",
      "revert": "ZURÜCKSETZEN",
      "vary": "VARIIEREN",
      "phrase": "Phrase",
      "close": "SCHLIESSEN",
      "trackDeviceStarting": "Das Track-Gerät wird gestartet.",
      "auditionPhraseOnSelect": "Bei Auswahl wird eine kurze Phrase abgespielt.",
      "playKeysToHear": "Spiele auf den Tasten, um Presets zu hören.",
      "wave": "Welle",
      "filter": "Filter",
      "off": "aus",
      "resonance": "Resonanz",
      "sustain": "Halten",
      "lfoDepth": "LFO-Tiefe"
    },
    "wavetable": {
      "library": "BIBLIOTHEK",
      "tableCount_one": "{{count}} TABELLE",
      "tableCount_other": "{{count}} TABELLEN",
      "new": "NEU",
      "searchTables": "Tabellen suchen",
      "factory": "WERKSVORGABE",
      "user": "BENUTZER",
      "duplicate": "duplizieren",
      "rename": "umbenennen",
      "delete": "löschen"
    },
    "reverb": {
      "return": "{{source}} RÜCKLAUF",
      "liveTail": "LIVE-NACHKLANG",
      "stereoLevel": "STEREOPEGEL",
      "history": "3 s VERLAUF",
      "stereoCorrelationStatus": "Stereokorrelation {{status}}",
      "unavailableInSilence": "bei Stille nicht verfügbar",
      "visualDescription": "{{source}} {{state}}. Linker Rücklauf {{left}}, rechter Rücklauf {{right}}. Stereokorrelation {{correlation}}.",
      "active": "aktiv",
      "off": "aus",
      "bypassed": "umgangen",
      "visualStereoReverb": "Visueller Stereo-Hall{{context}}",
      "contextSuffix": ", {{context}}",
      "title": "HALL",
      "padSend": "PAD-SEND",
      "sendOff": "SEND AUS",
      "stereo": "STEREO",
      "bypass": "UMGEHEN",
      "stereoReverbTail": "Stereo-Hall-Nachklang",
      "leftReturn": "LINKER RÜCKLAUF",
      "rightReturn": "RECHTER RÜCKLAUF",
      "stereoCorrelation": "Stereokorrelation",
      "correlationTooltip": "Korrelation des Hallsignals links/rechts: +1 bedeutet mono, 0 unkorreliert, −1 gegenphasig",
      "correlation": "KORRELATION",
      "sharedBusNote": "GEMEINSAMER BUS-RÜCKLAUF · STEUERUNG GILT FÜR DIESES PAD"
    }
  },
  "timeline": {
    "timecode": {
      "currentTime": "Aktuelle Zeit",
      "editAria": "{{label}}. Klicke, um eine Zeit oder einen Versatz einzugeben",
      "editTitle": "Klicke, um einen Timecode einzugeben, oder verschiebe ihn mit +/- Frames"
    }
  },
  "i18n-next44-fablesynth-controls": {
    "controlMenu": {
      "actions": "Steuerungsaktionen",
      "setModulationSource": "Modulationsquelle festlegen",
      "routePolarity": "Routenpolarität",
      "bipolar": "bipolar",
      "remove": "{{route}} entfernen"
    },
    "deviceTabs": {
      "pages": "{{device}} Seiten",
      "edit": "BEARBEITEN",
      "fx": "EFFEKTEKETTE",
      "lab": "LABOR",
      "padFx": "PAD-EFFEKTE",
      "groupFx": "GRUPPENEFFEKTE"
    },
    "knob": {
      "control": "{{label}}-Steuerung"
    },
    "modSourceChip": {
      "dragToControl": "Ziehe {{source}} auf ein Steuerelement"
    },
    "powerButton": {
      "power": "Ein/Aus"
    },
    "stepper": {
      "previous": "Vorherige",
      "next": "Nächste"
    },
    "vSlider": {
      "wavetablePosition": "Wavetable-Position",
      "position": "POS"
    },
    "dynamics": {
      "low": "TIEFEN",
      "mid": "MITTEN",
      "high": "HOCH",
      "active": "aktiv",
      "bypassed": "umgangen",
      "ottAria": "OTT {{state}}. Wet-Gain für Tiefen, Mitten und Höhen: {{gains}} dB.",
      "compressorAria": "Kompressor {{state}}. Eingang {{input}}, Ausgang {{output}} dBFS. Gain Reduction {{reduction}} dB.",
      "audioActivity": "{{kind}}-Audioaktivität",
      "input": "EIN",
      "output": "AUS",
      "auto": "AUTO",
      "autoCompensation": "Gemessene automatische Pegelkompensation",
      "gainReduction": "Gain Reduction vor automatischer Kompensation"
    },
    "autoComp": {
      "listening": "HÖRT ZU {{percent}}%",
      "fitStatus": "{{threshold}} dB · {{ratio}}:1 · {{attack}}/{{release}} ms · ≈{{gainReduction}} dB GR{{bpm}}{{estimate}}{{tooQuiet}}",
      "estimate": "SCHÄTZUNG",
      "tooQuiet": "ZU LEISE FÜR DIESEN STIL",
      "playThenLearn": "ABSPIELEN, DANN LERNEN",
      "style": "Auto-Comp-Stil",
      "depthHelp": "Skaliert die Gain Reduction des Stils",
      "depth": "Auto-Comp-Tiefe",
      "histogram": "Eingangspegel-Histogramm, Schwellenwert {{threshold}} dB",
      "stop": "STOPP",
      "relearn": "NEU LERNEN",
      "learn": "LERNEN",
      "apply": "ANWENDEN",
      "undo": "RÜCKGÄNGIG",
      "styles": {
        "glue": "KLEBEN",
        "glueHint": "Sanfter Bus-Zusammenhalt, Transienten bleiben erhalten",
        "punch": "DRUCK",
        "punchHint": "Langsamer Attack lässt den Impuls durch, schnelle Erholung",
        "level": "PEGEL",
        "levelHint": "Gleicht einen Part mit starken Lautstärkeschwankungen aus",
        "peaks": "SPITZEN",
        "peaksHint": "Fängt nur die lautesten Impulse ab",
        "squash": "PUMPEN",
        "squashHint": "Dichter, deutlicher Pump-Effekt"
      }
    },
    "autoEq": {
      "noSignalTap": "KEIN SIGNAL-TAP",
      "listening": "HÖRT ZU {{percent}}%",
      "moves": "{{change}} dB BEWEGUNGEN",
      "playThenLearn": "ABSPIELEN, DANN LERNEN",
      "reference": "Auto-EQ-Referenz",
      "amountHelp": "Wie viel des gemessenen Unterschieds korrigiert werden soll",
      "amount": "Auto-EQ-Stärke",
      "stop": "STOPP",
      "relearn": "NEU LERNEN",
      "learn": "LERNEN",
      "apply": "ANWENDEN",
      "undo": "RÜCKGÄNGIG",
      "references": {
        "mix": "MIX · MODERN",
        "mixHint": "Ausgewogene Club-/Electronic-Master-Abstimmung",
        "warm": "MIX · WARM",
        "warmHint": "Dunklere Höhen, vollere Bässe",
        "bright": "MIX · HELL",
        "brightHint": "Präsenz und Luftigkeit im Vordergrund",
        "dub": "MIX · DUB",
        "dubHint": "Tiefer Subbass, sanfte dunkle Höhen",
        "pink": "FLAT · PINK",
        "pinkHint": "Gleiche Energie pro Oktave",
        "drums": "PART · DRUMS",
        "drumsHint": "Druckvoller Kick, straffe Mitten, offene Höhen",
        "bass": "PART · BASS",
        "bassHint": "Satter Bass, wenig Höhen",
        "lead": "PART · LEAD",
        "leadHint": "Mitten im Fokus, klar vom Bass getrennt",
        "pad": "PART · PAD",
        "padHint": "Sanft und breit, Bassbereich ausgedünnt"
      }
    },
    "chorus": {
      "title": "Chorus",
      "stereo": "STEREO",
      "dry": "TROCKEN",
      "bypass": "UMGEHEN",
      "active": "aktiv",
      "bypassed": "umgangen",
      "aria": "Chorus {{state}}. Modulationsvorschau über zwei Sekunden, keine Live-Anzeige. Rate {{rate}} Hz. Linke Verzögerung 12 plus/minus {{left}} Millisekunden; rechte Verzögerung 17 plus/minus {{right}} Millisekunden. Mix {{mix}} Prozent.",
      "modulation": "MODULATION",
      "delay": "VERZÖGERUNG"
    }
  },
  "i18n-next45-fablesynth-effects": {
    "common": {
      "active": "aktiv",
      "bright": "hell",
      "bypass": "UMGEHEN",
      "bypassed": "umgangen",
      "dark": "dunkel",
      "neutral": "neutral",
      "remove": "entfernen"
    },
    "drive": {
      "ariaLabel": "Ansteuerung",
      "chartAriaLabel": "{{type}}-Sättigung {{state}}, Stärke {{amount}} Prozent, Mix {{mix}} Prozent. Klangfarbe {{tone}}. Übertragungskurve und Klangverhalten des Effektsignals.",
      "hardClipping": "Hartes Clipping",
      "saturation": "4× SÄTTIGUNG",
      "saturationType": "Sättigungstyp",
      "smoothClipping": "Sanftes weiches Clipping",
      "tapeSaturation": "Abgerundete Sättigung im Tape-Stil",
      "transferMix": "ÜBERTRAGUNG / MIX",
      "wetTone": "KLANGFARBE DES EFFEKTSIGNALS"
    },
    "dynamics": {
      "autoCompTitle": "Auto-Kompression: Eingangspegel erfassen und Kompressor einstellen",
      "autoGainFootnote": "AUTO GAIN · GR VOR AUTO · ~3 s VERLAUF",
      "compressorAriaLabel": "Kompressor",
      "input": "EIN",
      "keyedFootnote": "MIT KEY · OHNE AUTO GAIN · GR VOM KEY",
      "levelGain": "PEGEL / ± GAIN",
      "ottAriaLabel": "OTT-Mehrbanddynamik",
      "ottFootnote": "120 Hz / 2.5 kHz · EFFEKT-GAIN VOR AUTO · ±24 dB ANSICHT",
      "output": "AUS",
      "sidechainOffline": "NUR SQ-4 — HIER KEIN KEY",
      "sidechain": "SIDECHAIN",
      "sidechainSource": "Sidechain-Quelle des Kompressors",
      "softKnee": "WEICHES KNIE",
      "threeBand": "3 BÄNDER"
    },
    "envelope": {
      "pages": "{{title}} Seiten"
    },
    "filter": {
      "controls": "Filtersteuerung",
      "power": "{{filter}}-Leistung",
      "title": "FILTER"
    },
    "keyboard": {
      "legato": "Legato",
      "legatoTitle": "LEGATO: Bei einem Notenwechsel im Mono-Modus laufen die Hüllkurven weiter; aus löst sie erneut aus",
      "monoMode": "Monomodus",
      "octaveDown": "Oktave tiefer",
      "octaveUp": "Oktave höher"
    },
    "lab": {
      "ariaLabel": "Laboreffekte",
      "chartAriaLabel": "Parameteransicht für {{name}}, keine Live-Anzeige",
      "tagline": {
        "crush": "BIT- UND RATE-REDUKTION, TAKT MIT JITTER",
        "reso": "VIER KAMMFILTER SCHWINGEN ALS AKKORD",
        "shift": "FREQUENZVERSCHIEBUNG, KREISENDE 1/16-ECHOS",
        "spray": "GESTREUTE UND UMGEKEHRTE KLANGKORN-WOLKE",
        "glitch": "TEMPOSYNCHRONES BEAT-REPEAT MIT TAPE-DRIFT"
      }
    },
    "lfo": {
      "show": "LFO {{number}} anzeigen",
      "slot": "LFO-Steckplatz {{slot}}"
    },
    "matrix": {
      "addRoute": "ROUTE HINZUFÜGEN",
      "empty": "Noch keine Modulationsrouten.",
      "macros": "Makros",
      "polarityTitle": "UNI bewegt in eine Richtung, BI in beide Richtungen",
      "removeRoute": "Route {{route}} entfernen",
      "routeAmount": "Stärke von Route {{route}}",
      "routeAuxSource": "Zusatzquelle für Route {{route}}",
      "routeDestination": "Ziel von Route {{route}}",
      "routePolarity": "Polarität von Route {{route}}",
      "routeSource": "Quelle von Route {{route}}",
      "routes": "Modulationsrouten",
      "sources": "Modulationsquellen",
      "title": "MOD-MATRIX"
    },
    "osc": {
      "editWavetable": "Wavetable bearbeiten",
      "importDrawWavetable": "Wavetable importieren / zeichnen"
    },
    "echo": {
      "beatDivision": "Echo-Beat-Unterteilung",
      "chartAriaDelayLabel": "{{effect}} {{state}}. Zeit {{time}}. Linker Rücklauf {{left}}, rechter Rücklauf {{right}}.",
      "chartAriaTapeLabel": "{{effect}} {{state}}. Zeit {{time}}. Linker Rücklauf {{left}}, rechter Rücklauf {{right}}. Tape-Drift {{drift}}.",
      "delay": "Verzögerung",
      "driftTitle": "Tatsächliche Modulation des Delay-Kopfs durch Wow und Flutter",
      "drift": "TREIBEN",
      "history": "~3 s VERLAUF",
      "levelDrift": "PEGEL / DRIFT",
      "liveReturn": "LIVE-RÜCKLAUF",
      "pingPongReturn": "PING-PONG-RÜCKLAUF",
      "returnAndDrift": "Stereo-Tape-Echo-Rücklauf und Drift",
      "routing": "Echo-Routing",
      "pingPong": "PING-PONG",
      "stereo": "STEREO",
      "stereoTapeEcho": "Stereo-Tape-Echo",
      "sync": "SYNC",
      "syncedTimeTitle": "Zeit folgt der ausgewählten Beat-Unterteilung",
      "tapeEcho": "Tape-Echo",
      "time": "ZEIT",
      "visualizerAriaLabel": "{{name}}-Visualizer"
    },
    "wavetable": {
      "frames": "Frames",
      "deleteFrame": "Frame löschen",
      "addFrame": "Frame hinzufügen"
    },
    "limiter": {
      "ariaLabel": "Limiter",
      "caption": "Obergrenze {{ceiling}} dB",
      "displayAria": "Limiter: Eingangsspitze {{input}} dB, Ausgangsspitze {{output}} dB, Pegelreduktion {{reduction}} dB"
    }
  },
  "i18n-next48": {
    "common": {
      "audio": "AUDIO",
      "browse": "DURCHSUCHEN",
      "off": "AUS",
      "output": "AUSGABE",
      "save": "SPEICHERN",
      "scope": "OSZILLOSKOP",
      "unsavedChanges": "ungespeicherte Änderungen"
    },
    "knob": {
      "control": "{{label}}-Steuerung"
    },
    "stepper": {
      "next": "Nächste",
      "previous": "Vorherige"
    },
    "slider": {
      "wavetablePosition": "Wavetable-Position"
    },
    "filter": {
      "power": "Filterleistung",
      "title": "FILTER"
    },
    "modulation": {
      "destination": "Ziel von Mod {{route}}",
      "envDecay": "MOD ENV DEC {{value}}",
      "routeHint": "ROUTE A-QUELLE AN BELIEBIGEN PAD-PARAMETER SENDEN",
      "source": "Quelle von Mod {{route}}",
      "title": "MOD"
    },
    "pads": {
      "hint": "KLICKEN ZUM ANHÖREN · DOPPELKLICK AUF NAMEN ZUM UMBENENNEN",
      "rename": "Pad {{number}} umbenennen",
      "selectedOutput": "Ausgewählter Pad-Ausgang",
      "title": "PADS"
    },
    "patch": {
      "label": "PATCH",
      "name": "Patch-Name",
      "next": "Nächstes Patch",
      "padPatch": "PAD-PATCH",
      "previous": "Vorheriges Patch",
      "selection": "Patch-Auswahl"
    },
    "kit": {
      "label": "KIT",
      "name": "Kit-Name",
      "next": "Nächstes Kit",
      "previous": "Vorheriges Kit",
      "selection": "Kit-Auswahl"
    },
    "fx": {
      "delay": "VERZÖGERUNG",
      "group": "GRUPPENEFFEKTE",
      "groupChannelStrip": "DR-1 Drum-Gruppen-Kanalzug",
      "groupChannelStripTitle": "DRUM-GRUPPEN-KANALZUG",
      "pad": "PAD-EFFEKTE",
      "padInsert": "PAD-FX-INSERT",
      "pingPong": "PING-PONG",
      "postMix": "POST MIX",
      "power": "Leistung von {{label}}",
      "scope": "FX-Bereich",
      "selectedPadEffects": "Pad-Effekte für DR-1 ausgewählt",
      "useGroupToLearn": "GRUPPEN-FX ZUM LERNEN VERWENDEN"
    },
    "bass": {
      "voiceMode": "MONO · LETZTE NOTE\nSLIDES STEUERN DIE ENVS"
    },
    "keys": {
      "key": "Taste {{number}}",
      "playingHint": "LEGATO = SLIDE · SHIFT = AKZENT",
      "startHint": "Spiele eine Taste, um das Gerät zu starten",
      "title": "TASTEN"
    }
  },
  "i18n-next59": {
    "tracks": {
      "addTrack": "Spur hinzufügen",
      "track": "Spur",
      "newTrackFolder": "Neuen Spurordner",
      "types": {
        "video": "Video",
        "audio": "Audio",
        "overlay": "Überlagern",
        "subtitle": "Untertitel",
        "midi": "MIDI",
        "chord": "Akkordspur"
      }
    },
    "rangeMenu": {
      "cut": "Abschnitt ausschneiden",
      "copy": "Abschnitt kopieren",
      "paste": "Abschnitt am Abspielkopf einfügen",
      "delete": "Abschnitt löschen",
      "insertSilence": "Stille einfügen",
      "duplicate": "Abschnitt duplizieren",
      "clear": "Bereich leeren",
      "overlay": "Ausgewählter Bereich über alle Spuren",
      "splitAtEdges": "Clips an Bereichsgrenzen teilen",
      "setLocators": "In- und Out-Punkte auf Bereich setzen"
    },
    "clipMenu": {
      "insertSilence": "Stille vor Auswahl einfügen",
      "deleteSection": "Abschnitt spurenübergreifend löschen",
      "duplicateSection": "Abschnitt spurenübergreifend duplizieren",
      "splitAtPlayhead": "Am Abspielkopf teilen",
      "editNotes": "Noten bearbeiten",
      "editVideo": "Video bearbeiten…",
      "duplicate": "Duplizieren",
      "splitKeepNotes": "Teilen, übergreifende Noten fortsetzen",
      "repeat": "Wiederholen…",
      "repeatTitle": "Clip wiederholen",
      "repeatConfirm": "Wiederholen",
      "renameConfirm": "Umbenennen",
      "copies": "Kopien",
      "rename": "Umbenennen…",
      "renameTitle": "Clip umbenennen",
      "name": "Name",
      "color": "Farbe…",
      "colorTitle": "Clipfarbe",
      "noColor": "Keine Farbe",
      "removeTransition": "Übergang entfernen",
      "crossFadeIn": "Überblenden am Anfang",
      "removeFades": "Ausblendungen entfernen",
      "fadeInOut": "Ein- und ausblenden",
      "detectBeats": "Beats erkennen",
      "regenerateClip": "Als neuen Clip neu generieren",
      "unlock": "Entsperren",
      "lock": "Sperren",
      "enable": "Aktivieren",
      "disable": "Deaktivieren",
      "replaceClip": "Clip ersetzen…",
      "sendToWorkflow": "An Workflow senden…",
      "sendClipsToWorkflow_one": "{{count}} Clip an Workflow senden…",
      "sendClipsToWorkflow_other": "{{count}} Clips an Workflow senden…",
      "openNodeEditor": "Im Knoten-Editor öffnen",
      "unlink": "Verknüpfung aufheben",
      "delete": "Löschen"
    },
    "fadeShapes": {
      "fadeIn": "Einblendform",
      "fadeOut": "Ausblendform",
      "labels": {
        "linear": "Linear",
        "sCurve": "S-Kurve",
        "plus3dB": "+3 dB",
        "minus3dB": "-3 dB"
      },
      "hints": {
        "linear": "Eine gerade Rampe im Level.",
        "sCurve": "An beiden Enden weich ein- und ausgeblendet, dazwischen gerade.",
        "plus3dB": "In der Mitte lauter – hält den Pegel während einer Überblendung konstant.",
        "minus3dB": "In der Mitte leiser – der sanfte Teil der Überblendung dauert länger."
      }
    },
    "script": {
      "add": "Skript hinzufügen",
      "remove": "Skript entfernen"
    },
    "controls": {
      "timelineView": "Zeitleistenansicht",
      "timelineZoom": "Zeitleistenzoom",
      "zoomOut": "Zeitleiste verkleinern",
      "horizontalZoom": "Horizontaler Zoom",
      "zoomIn": "Zeitleiste vergrößern",
      "zoomToFit": "Auf Ansicht einpassen",
      "trackHeight": "Spurhöhe",
      "decreaseTrackHeight": "Spurhöhe verringern",
      "verticalZoom": "Vertikaler Zoom",
      "increaseTrackHeight": "Spurhöhe erhöhen"
    },
    "folder": {
      "expand": "Ordner {{name}} aufklappen",
      "collapse": "Ordner {{name}} zuklappen",
      "name": "Ordnername: {{name}}",
      "renameHint": "Doppelklicken, um den Ordner umzubenennen",
      "trackCount_one": "{{count}} Spur",
      "trackCount_other": "{{count}} Spuren",
      "options": "Ordneroptionen für {{name}}",
      "rename": "Ordner umbenennen",
      "ungroup": "Spuren gruppieren aufheben"
    },
    "vst": {
      "desktopOnly": "VST-Instrumente spielen in der NodeTool-Desktop-App. Im Browser ist diese Spur stumm.",
      "checking": "VST-Host wird gesucht",
      "hostMissing": "Der VST-Host ist nicht installiert.",
      "plugin": "VST-Instrument",
      "choose": "Plug-in auswählen",
      "missingPlugin": "{{name}} (hier nicht installiert)",
      "scanning": "Plug-in-Ordner werden durchsucht",
      "none": "In den Standardordnern für Plug-ins wurden keine VST3-Instrumente gefunden.",
      "openWindow": "Plug-in-Fenster öffnen",
      "closeWindow": "Plug-in-Fenster schließen",
      "rescan": "Erneut suchen",
      "hint": "Klangänderungen im Plug-in-Fenster werden mit der Timeline gespeichert. Clips werden beim Abspielen durch das Plug-in gerendert."
    }
  },
  "i18n-next73": {
    "keyframe": {
      "at": "Keyframe bei {{time}}",
      "dragToMove": "Ziehe diesen Keyframe, um ihn zu verschieben"
    },
    "playhead": {
      "label": "Abspielkopf"
    },
    "scrollbar": {
      "horizontal": "Zeitleiste horizontal scrollen"
    },
    "ruler": {
      "marker": "Marker",
      "markerSeekHint": "{{label}} — zum Abspielen hier klicken",
      "markerAt": "{{label}} bei {{time}}",
      "deleteMarker": "Marker {{label}} löschen",
      "barsHint": "Taktlineal — klicken oder ziehen, um den Abspielkopf zu setzen",
      "timeHint": "Zeitleiste — klicken oder ziehen, um den Abspielkopf zu setzen",
      "rangeStart": "Bereichsanfang",
      "rangeEnd": "Bereichsende"
    },
    "clip": {
      "fallbackName": "Clip {{id}}",
      "label": "{{name}}{{disabled}}",
      "disabled": "(deaktiviert)",
      "fadeIn": "Einblenden über {{seconds}} Sekunden",
      "fadeOut": "Ausblenden über {{seconds}} Sekunden",
      "transitionLength": "Übergangsdauer",
      "openEntranceAnimation": "Steuerelemente für die Eingangsanimation öffnen",
      "openExitAnimation": "Steuerelemente für die Ausgangsanimation öffnen",
      "openLoopAnimation": "Steuerelemente für Schleifen- und Betonungsanimation öffnen",
      "loopHandle": "Ziehen, um den Clip zu wiederholen",
      "trimStart": "Clipanfang trimmen",
      "trimEnd": "Clipende trimmen",
      "locked": "Clip gesperrt"
    },
    "trackLane": {
      "locked": "Diese Spur ist gesperrt.",
      "singleAsset": "Ziehe jeweils ein Asset auf eine Spur.",
      "unsupportedMedia": "„{{name}}“ kann nicht importiert werden: nicht unterstützter Medientyp.",
      "audio": "eine Audiodatei",
      "videoOrOverlay": "ein Video oder Overlay",
      "incompatibleMedia": "Asset {{mediaType}} kann nicht auf diese Spur vom Typ {{trackType}} gezogen werden — verwende eine Spur vom Typ {{expected}}.",
      "textClipName": "Text",
      "textClipContent": "Text",
      "label": "Spur: {{name}}"
    },
    "tracks": {
      "region": "Spurenbereich",
      "undo": "Rückgängig ({{shortcut}})",
      "undoLabel": "Rückgängig",
      "redo": "Wiederholen ({{shortcut}})",
      "redoLabel": "Wiederholen",
      "generate": "Erstellen",
      "keyboardShortcuts": "Tastenkürzel (?)",
      "resizeHeaders": "Spurkopfzeilen anpassen",
      "title": "Spuren",
      "count": "{{count}} Spuren"
    }
  },
  "i18n-next79": {
    "clipTransform": {
      "transform": "Transformation",
      "reset": "Zurücksetzen",
      "rotate180": "Um 180° drehen",
      "rotate90CW": "Um 90° im Uhrzeigersinn drehen",
      "rotate90CCW": "Um 90° gegen den Uhrzeigersinn drehen",
      "flipHorizontal": "Horizontal spiegeln",
      "flipVertical": "Vertikal spiegeln"
    },
    "reframeFocus": {
      "focusPoint": "Fokuspunkt neu einrahmen"
    },
    "tracking": {
      "selectSubject": "Tracking-Motiv auswählen",
      "trackedSubject": "Verfolgtes Motiv",
      "instructions": "Ziehe um ein Motiv. Mit Eingabe erstellst du einen Rahmen. Mit den Pfeiltasten verschiebst du ihn. Mit Alt und den Pfeiltasten änderst du seine Größe. Umschalt bewegt ihn in größeren Schritten. Löschen entfernt ihn. Escape beendet die Auswahl."
    },
    "transformGizmo": {
      "handlesLabel": "Transformationsgriffe: Pfeiltasten verschieben den Clip (Umschalt für 10 px), Punkt setzt zurück"
    }
  },
  "i18n-next77": {
    "bl1": {
      "ariaLabel": "BL-1-Bass-Synth"
    },
    "wt1": {
      "ariaLabel": "WT-1-Wavetable-Synth",
      "notPlaying": "Diese Spur gibt WT-1 nicht wieder."
    },
    "wt1Body": {
      "pagesLabel": "WT-1-Seiten",
      "tabs": {
        "edit": "BEARBEITEN",
        "fx": "EFFEKTEKETTE",
        "lab": "LABOR"
      },
      "panels": {
        "oscA": "OSZ A",
        "oscB": "OSZ B",
        "ampEnv": "AMP-HÜLLKURVE",
        "modEnv": "MOD-HÜLLKURVE"
      }
    },
    "fxDevice": {
      "ariaLabel": "{{name}}-Gerät"
    },
    "fxControls": {
      "power": "Leistung von {{label}}",
      "previous": "Vorherige",
      "next": "Nächste"
    },
    "harmony": {
      "chordLane": {
        "ariaLabel": "Akkordspur {{track}}: Klicke auf eine freie Stelle, um einen Akkord hinzuzufügen",
        "chordAriaLabel": "Akkord {{chord}}",
        "empty": "KLICKEN, UM EINEN AKKORD HINZUZUFÜGEN · ODER EINE FOLGE LADEN",
        "progression": "FOLGE",
        "snap": "Akkordraster",
        "bar": "TAKT",
        "beat": "SCHLAG",
        "target": "AKKORDE IN DEN SICHTBAREN TAKTEN"
      },
      "scaleStrip": {
        "title": "TONLEITER",
        "modeLabel": "Tonleiter-Modus",
        "modes": {
          "off": "AUS",
          "key": "TONART",
          "chords": "AKKORDE"
        },
        "keyField": "TONART",
        "keyAriaLabel": "Tonleiter-Tonart",
        "homeField": "ZENTRUM",
        "scaleField": "TONLEITER",
        "typeAriaLabel": "Tonleiter-Typ",
        "autoOption": "AUTO",
        "keyHint": "GESCHRIEBENE NOTEN WERDEN BEI DER WIEDERGABE ANGEPASST",
        "chordsHint": "JEDER AKKORD BESTIMMT DIE TONLEITER · LÜCKEN NUTZEN DAS ZENTRUM"
      },
      "chordRows": {
        "showNumerals": "Als römische Ziffern anzeigen",
        "preview": "Vorschau",
        "tabHint": "Tab: nächster Akkord, Umschalt+Tab: vorheriger",
        "signature": "Taktart",
        "chord": "Akkord",
        "menu": "Akkordaktionen",
        "applyProgression": "Akkordfolge anwenden...",
        "detect": "Akkorde aus Auswahl erkennen",
        "transpose": "Akkorde transponieren...",
        "clear": "Akkorde löschen",
        "empty": "Noch keine Akkorde. Bitte den Assistenten um eine Akkordfolge oder wähle eine aus.",
        "selectClip": "Wähle zuerst einen MIDI- oder Audioclip aus.",
        "noTimeline": "Es ist keine Timeline geöffnet.",
        "pickerMode": "Akkordart",
        "triads": "Dreiklänge",
        "sevenths": "Septakkorde",
        "symbol": "Akkordsymbol",
        "semitones": "Halbtöne",
        "transposeApply": "Transponieren",
        "target": "DIE AKKORDSPUR"
      }
    }
  },
  "i18n-next98": {
    "envelope": {
      "title": "HÜLLKURVE",
      "note": "FILTER AD · AMP ADSR",
      "filter": "FILTER",
      "accent": "BETONEN",
      "amp": "AMP"
    },
    "filter": {
      "title": "FILTER",
      "responseLabel": "LFO + ENV → CUT"
    },
    "oscillator": {
      "title": "OSZ"
    },
    "sub": {
      "title": "SUB",
      "shape": "FORM",
      "octave": "OKT"
    }
  },
  "i18n-next107": {
    "drum": {
      "ampEnv": {
        "title": "AMP-HÜLLKURVE",
        "note": "AHD · EINZELSCHUSS"
      },
      "devicePages": "DR-1-Seiten",
      "tabs": {
        "edit": "BEARBEITEN",
        "padFx": "PAD-EFFEKTE",
        "groupFx": "GRUPPENEFFEKTE"
      },
      "noise": {
        "title": "RAUSCHEN/RING"
      },
      "oscillator": {
        "title": "OSZ"
      },
      "pad": {
        "title": "PAD"
      },
      "pitchEnv": {
        "title": "TONHÖHEN-HÜLLKURVE"
      },
      "position": "POS",
      "sample": {
        "title": "SAMPLE"
      },
      "fx": {
        "allPads": "ALLE 16 PADS"
      },
      "kitBrowser": {
        "title": "DR-1-Kits",
        "glyphLegend": "Kick · Snare · Hi-Hat · Toms",
        "audioOff": "Starte das Timeline-Audio, um die Kits zu hören.",
        "timelinePlaying": "Die Timeline spielt das Kit ab.",
        "auditionPlaying": "Bei Auswahl wird ein Groove mit einem Takt abgespielt.",
        "playPads": "Spiele die Pads, um die Kits zu hören.",
        "kick": "KICK",
        "snare": "SNARE",
        "hat": "HI-HAT",
        "toms": "TOMS",
        "kickDecay": "Kick-Ausklang",
        "snareDecay": "Snare-Ausklang",
        "hatDecay": "Hi-Hat-Ausklang",
        "tempo": "Tempo"
      },
      "padPatchBrowser": {
        "title": "DR-1-Pad-Patches",
        "glyphLegend": "Tonhöhe · Amp · Filter · Quelle",
        "audioOff": "Starte das Timeline-Audio, um die Patches zu hören.",
        "timelinePlaying": "Die Timeline spielt das Pad ab.",
        "auditionPlaying": "Bei Auswahl werden drei Anschläge des ausgewählten Pads abgespielt.",
        "playPad": "Spiele das Pad, um die Patches zu hören.",
        "pitch": "TONHÖHE",
        "amp": "AMP",
        "filter": "FILTER",
        "source": "QUELLE",
        "pitchEnv": "Tonhöhen-Hüllkurve",
        "ampDecay": "Amp-Ausklang",
        "oscSample": "Oszillator / Sample",
        "noiseRing": "Rauschen / Ring",
        "off": "aus"
      }
    }
  },
  "i18n-next112-timeline": {
    "tracks": {
      "emptyHint": "Ziehe Medien hierher aus der Bibliothek oder füge eine Spur hinzu, um loszulegen."
    },
    "preview": {
      "failureSummary": "Timeline-Vorschau fehlgeschlagen",
      "retry": "Vorschau erneut versuchen",
      "automaticRecoveryFailed": "Automatische Wiederherstellung fehlgeschlagen. Deine Timeline ist unverändert.",
      "restarting": "Vorschau wird neu gestartet…",
      "videoFailure": "Die Videovorschau konnte nicht mehr dekodiert werden. Prüfe, ob das Quellvideo verfügbar und abspielbar ist.",
      "mediaFailure": "Vorschaumedium konnte nicht geladen werden. Prüfe deine Verbindung und das Quell-Asset.",
      "rendererFailure": "Der Vorschaurenderer funktioniert nicht mehr. Versuche es erneut oder lade diesen Tab neu.",
      "stale": "veraltet",
      "bakeUnplayable": "Backen nicht abspielbar — Live-3D",
      "generating": "Wird generiert…",
      "renderingUnavailable": "Vorschau-Rendering nicht verfügbar",
      "noMediaAt": "Keine Medien bei {{seconds}} s"
    }
  },
  "i18n-next116": {
    "fableSynth": {
      "tabs": {
        "edit": "BEARBEITEN",
        "fxChain": "EFFEKTEKETTE"
      },
      "pages": "{{device}} Seiten",
      "controls": {
        "noise": "Rauschen"
      },
      "wavetableEditor": {
        "title": "WAVETABLE → {{oscillator}}"
      },
      "bass": {
        "lfo": "LFO",
        "lfoNote": "→ CUTOFF · TAKTGEBUNDEN",
        "accentSlide": "AKZENT · SLIDE",
        "accentHint": "VELOCITY ≥ ACC VEL = AKZENT · ÜBERLAPPUNG = SLIDE"
      },
      "effects": {
        "drive": "Ansteuerung",
        "chorus": "Chorus"
      },
      "actions": {
        "ok": "OK"
      },
      "presetBrowser": {
        "title": "WT-1-Presets"
      }
    }
  },
  "i18n-next119": {
    "trackLane": {
      "addText": "Text hinzufügen",
      "addMidiClip": "MIDI-Clip hinzufügen",
      "addGeneratedClipHere": "Generierten Clip hier hinzufügen…",
      "closeGap": "Lücke schließen",
      "addBlockoutSet": "Blockout-Set hinzufügen",
      "addBlockoutSetFailed": "Das Blockout-Set konnte nicht hinzugefügt werden: {{error}}"
    }
  },
  "transformWithWorkflow": {
    "open": "Mit Workflow umwandeln…"
  },
  "timelineAutomation": {
    "groups": {
      "mixer": "Mixer",
      "clips": "Clips auf dieser Spur"
    },
    "params": {
      "volume": "Lautstärke",
      "pan": "Panorama",
      "opacity": "Deckkraft",
      "scale": "Skalierung",
      "positionX": "Position X",
      "positionY": "Position Y",
      "rotation": "Drehung",
      "brightness": "Helligkeit",
      "contrast": "Kontrast",
      "saturation": "Sättigung",
      "hue": "Farbton",
      "blur": "Unschärfe"
    },
    "showLanes": "Automationsspuren anzeigen",
    "hideLanes": "Automationsspuren ausblenden",
    "addLane": "Parameter automatisieren",
    "turnOff": "Spur ausschalten",
    "turnOn": "Spur einschalten",
    "removeLane": "Spur entfernen",
    "missingTarget": "Entferntes Gerät",
    "laneLabel": "Automationsspur: {{name}}",
    "deletePoint": "Punkt löschen",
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
      "extendUp": "Auswahl nach oben erweitern",
      "extendDown": "Auswahl nach unten erweitern"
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
      "moreOptions": "Vorschauoptionen",
      "stepFrameHint": "←/→ Einzelbild",
      "volume": "Lautstärke"
    },
    "toolbar": {
      "moreTools": "Weitere Werkzeuge",
      "view": "Ansicht",
      "barsRuler": "Taktlineal",
      "trackHeight": "Spurhöhe"
    },
    "trackHeader": {
      "moreActions": "Spuraktionen",
      "targetTrack": "Zielspur",
      "syncLock": "Sync-Sperre",
      "effectsChain": "Effektkette",
      "automation": "Automation"
    }
  }
};
