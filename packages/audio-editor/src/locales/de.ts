export default {
  "audio": {
    "couldNotOpen": "Audioeditor konnte nicht geöffnet werden",
    "decodeFailed": "Audio konnte nicht decodiert werden.",
    "done": "Fertig",
    "noUrl": "Für dieses Audio-Asset gibt es keine ladbare URL.",
    "fetchFailed": "Audio konnte nicht geladen werden (HTTP {{status}})",
    "dragHint": "Ziehen zum Auswählen, klicken zum Springen",
    "selection": "Auswahl {{start}} – {{end}} · {{duration}}",
    "effectFailed": "Audioeffekt im Editor fehlgeschlagen",
    "webAudioUnavailable": "Web Audio API ist nicht verfügbar"
  },
  "toolbar": {
    "audioEdits": "Audiobearbeitungen",
    "history": "Verlauf",
    "selectionEdits": "Auswahlbearbeitungen",
    "levelEdits": "Pegelbearbeitungen",
    "undo": "Rückgängig",
    "redo": "Wiederholen",
    "trim": "Auf Auswahl zuschneiden",
    "delete": "Auswahl löschen",
    "silence": "Auswahl stummschalten",
    "fadeIn": "Auswahl einblenden",
    "fadeOut": "Auswahl ausblenden",
    "normalize": "{{scope}} normalisieren",
    "amplify": "{{scope}} verstärken",
    "quieten": "{{scope}} leiser machen",
    "reverse": "{{scope}} umkehren",
    "normalizeLabel": "Normalisieren",
    "amplifyLabel": "Verstärken",
    "quietenLabel": "Leiser machen",
    "reverseLabel": "Umkehren",
    "effects": "Effekte",
    "done": "Fertig",
    "save": "Speichern",
    "saving": "Wird gespeichert…",
    "saveUnavailable": "Verfügbar, sobald das Audio geladen ist",
    "transform": "Mit Workflow umwandeln…"
  },
  "transport": {
    "playbackPosition": "Wiedergabeposition",
    "transport": "Transportsteuerung",
    "stop": "Anhalten",
    "pause": "Pause",
    "play": "Abspielen",
    "loop": "Schleife",
    "loopOn": "Schleife ein",
    "loopOff": "Schleife aus",
    "zoom": "Zoom",
    "zoomOut": "Verkleinern",
    "waveformZoom": "Wellenform-Zoom",
    "zoomIn": "Vergrößern",
    "fit": "Ans Fenster anpassen"
  },
  "effectDialog": {
    "selectionScope": "Wird auf die Auswahl angewendet.",
    "clipScope": "Wird auf den gesamten Clip angewendet.",
    "failureSummary": "Audioeffekt „{{effect}}“ im Editor fehlgeschlagen",
    "stopPreview": "Vorschau stoppen",
    "preview": "Vorschau",
    "reset": "Zurücksetzen",
    "cancel": "Abbrechen",
    "applying": "Wird angewendet…",
    "apply": "Anwenden",
    "previewLimit_one": "Die Vorschau spielt höchstens die ersten {{count}} Sekunde ab.",
    "previewLimit_other": "Die Vorschau spielt höchstens die ersten {{count}} Sekunden ab."
  },
  "effects": {
    "params": {
      "mix": "Mischung",
      "low": "Tiefen (80 Hz)",
      "lowMid": "Untere Mitten (250 Hz)",
      "mid": "Mitten (1 kHz)",
      "highMid": "Obere Mitten (4 kHz)",
      "high": "Höhen (12 kHz)",
      "frequency": "Frequenz",
      "thresholdDb": "Schwellenwert",
      "ratio": "Verhältnis",
      "kneeDb": "Knie",
      "attackMs": "Ansprechzeit",
      "releaseMs": "Veröffentlichen",
      "makeupDb": "Ausgangsverstärkung",
      "inputDb": "Eingangsverstärkung",
      "ceilingDb": "Obergrenze",
      "reductionDb": "Reduktion",
      "holdMs": "Halten",
      "decay": "Abklingzeit",
      "preDelayMs": "Vorverzögerung",
      "tone": "Klangfarbe",
      "delayMs": "Verzögerung",
      "feedback": "Rückkopplung",
      "rateHz": "Rate",
      "depthMs": "Tiefe",
      "driveDb": "Ansteuerung",
      "outputDb": "Ausgabe",
      "bits": "Bittiefe",
      "downsample": "Abtastrate verringern",
      "depth": "Tiefe",
      "rate": "Geschwindigkeit"
    },
    "equalizer": {
      "label": "Equalizer",
      "description": "Fünf Frequenzbänder anheben oder absenken."
    },
    "low-cut": {
      "label": "Tiefenschnitt",
      "description": "Entfernt Rumpeln und Brummen unterhalb einer Frequenz (Hochpassfilter)."
    },
    "high-cut": {
      "label": "Höhenschnitt",
      "description": "Entfernt Rauschen und Schärfe oberhalb einer Frequenz (Tiefpassfilter)."
    },
    "compressor": {
      "label": "Kompressor",
      "description": "Gleicht laute und leise Abschnitte aus."
    },
    "limiter": {
      "label": "Limiter",
      "description": "Verhindert Übersteuerung, indem Spitzen unter einer Obergrenze bleiben."
    },
    "noise-gate": {
      "label": "Rauschunterdrückung",
      "description": "Senkt Hintergrundgeräusche in den Pausen zwischen Klängen ab."
    },
    "reverb": {
      "label": "Hall",
      "description": "Versetzt den Klang in einen Raum. Der Nachhall klingt über die Auswahl hinaus."
    },
    "echo": {
      "label": "Echo",
      "description": "Wiederholt den Klang mit ausklingenden Kopien. Echos klingen über die Auswahl hinaus."
    },
    "chorus": {
      "label": "Chorus",
      "description": "Verdichtet den Klang mit einer langsam bewegten Kopie."
    },
    "distortion": {
      "label": "Verzerrung",
      "description": "Sättigt und beschneidet das Signal für einen rauen, warmen Klang."
    },
    "bitcrusher": {
      "label": "Bitcrusher",
      "description": "Digitaler Lo-Fi-Klang durch weniger Bits und eine niedrigere Abtastrate."
    },
    "tremolo": {
      "label": "Tremolo",
      "description": "Lässt die Lautstärke pulsieren."
    },
    "change-speed": {
      "label": "Geschwindigkeit ändern",
      "description": "Beschleunigt oder verlangsamt. Die Tonhöhe ändert sich mit, wie bei einem Band."
    },
    "invert": {
      "label": "Invertieren",
      "description": "Kehrt die Polarität der Wellenform um."
    },
    "remove-dc-offset": {
      "label": "Gleichspannungsversatz entfernen",
      "description": "Zentriert eine Wellenform, die ober- oder unterhalb von null liegt."
    },
    "groups": {
      "Tone": "Klangfarbe",
      "Dynamics": "Dynamik",
      "Space": "Raum",
      "Character": "Figur",
      "Time": "Zeit"
    }
  }
};
