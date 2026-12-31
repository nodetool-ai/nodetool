export default {
  "common": {
    "save": "Opslaan",
    "cancel": "Annuleer"
  },
  "batch2_25": {
    "common": {
      "apply": "Toepassen"
    },
    "audioGain": {
      "title": "Audioversterking",
      "change": "Verandering",
      "setGainTo": "Stel de versterking in op",
      "adjustGainBy": "Pas de versterking aan met",
      "gain": "Winst",
      "rangeError": "Voer een waarde in van {{min}} tot {{max}} dB.",
      "noAudio": "Geen van de geselecteerde clips bevat geluid.",
      "appliesToOne": "Is van toepassing op de geselecteerde clip.",
      "appliesToMany_one": "Geldt voor {{count}} clip met geluid.",
      "appliesToMany_other": "Geldt voor {{count}} clips met geluid."
    },
    "pasteAttributes": {
      "title": "Attributen plakken",
      "confirm": "Plakken",
      "from": "Van \"{{name}}\"",
      "empty": "De gekopieerde clip bevat niets dat deze clips kunnen bevatten.",
      "groups": {
        "motion": "Beweging (positie, schaal, rotatie, bijsnijden, hoeken)",
        "opacity": "Dekking en overvloeimodus",
        "effects": "Video-effecten",
        "animations": "Animaties en keyframes",
        "speed": "Snelheid",
        "volume": "Volume",
        "audioEffects": "Audio-effecten"
      }
    },
    "speedDuration": {
      "title": "Clipsnelheid / duur",
      "speed": "Snelheid",
      "duration": "Duur",
      "rangeError": "{{min}}–{{max}}%",
      "ripple": "Rimpelbewerking, verschuivende fragmenten",
      "multipleClips_one": "Alle {{count}}-clips gebruiken deze snelheid. De duur volgt de eigen lengte van de clip.",
      "multipleClips_other": "Alle {{count}} clips hebben deze snelheid. De duur volgt de eigen lengte van elke clip."
    }
  },
  "batch2_26": {
    "daw": {
      "dock": {
        "noClipOpen": "Geen clip geopend",
        "noClipOpenDescription": "Dubbelklik op een MIDI-clip om de noten hier te bewerken.",
        "editSelectedClip": "Bewerk de geselecteerde clip",
        "mixer": "Menger",
        "devices": "Apparaten",
        "pianoRoll": "Pianorol",
        "harmony": "Harmonie",
        "ariaLabel": "DAW-dock",
        "dock": "Dok"
      },
      "mixer": {
        "title": "Menger",
        "channels": "Kanalen",
        "emptyTitle": "Geen audio- of MIDI-tracks",
        "emptyDescription": "Voeg een audio- of MIDI-track toe om deze hier te mixen.",
        "levelEdit": "{{channel}} niveau {{level}}, bewerken",
        "levelDb": "{{channel}} niveau in dB",
        "channelAriaLabel": "{{channel}} kanaal",
        "openInstrument": "Open {{instrument}}",
        "openTrackInstrument": "Open {{channel}}-instrument, {{instrument}}",
        "stereoOut": "Stereo uit",
        "pan": "{{channel}} pan",
        "unmuteChannel": "Dempen opheffen {{channel}}",
        "muteChannel": "Dempen {{channel}}",
        "unsolo": "Unsolo",
        "solo": "Solo",
        "unsoloChannel": "Unsolo {{channel}}",
        "soloChannel": "Solo {{channel}}"
      },
      "transport": {
        "masterLevel": "Masterniveau",
        "toolbar": "Vervoer",
        "returnToStart": "Keer terug naar start",
        "pause": "Pauze",
        "play": "Spelen",
        "stopAndReturn": "Stop en keer terug om te beginnen",
        "stop": "Stop",
        "loopOn": "Loop on: speelt het bereik van binnen naar buiten af",
        "loopOff": "Loop de selectie of de balken op het scherm",
        "loop": "Lus",
        "metronomeOn": "Metronoom aan",
        "metronomeOff": "Metronoom uit",
        "metronome": "Metronoom",
        "position": "Positie",
        "barsBeatsTicks": "Bars, beats en tikken",
        "timecode": "Tijdcode",
        "tempoBpm": "Tempo in BPM",
        "timeSignature": "Maatsoort",
        "unmute": "Dempen opheffen",
        "mute": "Dempen",
        "volume": "Volume",
        "master": "Meester"
      },
      "effects": {
        "noEditor": "Dit effect heeft nog geen editor.",
        "add": "Voeg een effect toe"
      },
      "devices": {
        "loading": "{{label}} laden",
        "channel": "Kanaal",
        "audio": "Audio",
        "noChannelSelected": "Geen kanaal geselecteerd",
        "noChannelSelectedDescription": "Selecteer een audio- of MIDI-track, of de master, om de apparaten ervan te zien.",
        "deviceChain": "Apparaatketen"
      }
    }
  },
  "batch2_27": {
    "panels": {
      "daw": "DAW",
      "program": "Programma",
      "source": "Bron",
      "timeline": "Tijdlijn",
      "script": "Script",
      "inspector": "Inspecteur",
      "shot": "Schot",
      "instruments": "Instrumenten",
      "assistant": "Assistent",
      "history": "Geschiedenis",
      "code": "Codeer",
      "storyboard": "Storyboard",
      "effectControls": "Effectinstellingen",
      "motion": "Beweging",
      "color": "Kleur",
      "ai": "AI"
    },
    "unavailable": {
      "tracks": "De DAW-modus heeft een eigen trackweergave. Schakel het uit (Alt+M) om het tijdlijnpaneel te openen.",
      "source": "Selecteer een middel in Middelen om het in Bron te openen.",
      "shot": "Selecteer een opnamefragment om het bijbehorende opnamepaneel te openen.",
      "instruments": "Voeg een MIDI-track toe om instrumenten te gebruiken.",
      "code": "Deze tijdlijn heeft geen code.",
      "transcript": "Deze tijdlijn heeft geen script.",
      "generic": "Het paneel {{panel}} heeft nog niets te tonen."
    }
  },
  "i18n-cont-inspector-02": {
    "keyframes": {
      "properties": {
        "opacity": "Dekking",
        "position": "Positie",
        "scale": "Schaal",
        "rotation": "Rotatie",
        "orbit": "Baan",
        "fieldOfView": "Gezichtsveld",
        "zoom": "Zoomen",
        "cameraPosition": "Positie",
        "cameraTarget": "Doel",
        "cameraLens": "Lens",
        "cameraRoll": "Rol"
      },
      "inputs": {
        "opacity": "Dekking",
        "positionX": "Positie X",
        "positionY": "Positie Y",
        "scaleX": "Schaal X",
        "scaleY": "Schaal Y",
        "rotationDegrees": "Rotatie in graden",
        "cameraAzimuth": "Camera-azimut",
        "cameraElevation": "Camera-elevatie",
        "cameraFieldOfView": "Gezichtsveld van de camera",
        "cameraZoom": "Camerazoom",
        "cameraPositionX": "Camerapositie X",
        "cameraPositionY": "Camerapositie Y",
        "cameraPositionZ": "Camerapositie Z",
        "cameraTargetX": "Cameradoel X",
        "cameraTargetY": "Cameradoel Y",
        "cameraTargetZ": "Cameradoel Z",
        "cameraLens": "Cameralens in millimeters",
        "cameraRoll": "Camerarol in graden"
      },
      "easing": {
        "linear": "Lineair",
        "easeIn": "Gemakkelijk in",
        "easeOut": "Ontspan",
        "easeInOut": "Gemakkelijk in en uit",
        "hold": "Houd vast"
      },
      "laneLabel": "{{property}} hoofdframes",
      "keyframeAt": "{{property}} hoofdframe op {{time}}",
      "keyframeTooltip": "Sleep om opnieuw te timen. Klik met de rechtermuisknop voor versoepeling of verwijdering.",
      "keyframeMenuLabel": "{{property}} keyframe-opties",
      "deleteKeyframe": "Sleutelframe verwijderen",
      "movePlayheadToAnimate": "Beweeg de afspeelkop over de clip om te animeren",
      "stopAnimatingTooltip": "Stoppen met animeren {{property}}",
      "animateTooltip": "Animeren {{property}}",
      "stopAnimatingLabel": "Stoppen met animeren {{property}}",
      "animateLabel": "Animeren {{property}}",
      "previousKeyframe": "Vorig sleutelframe",
      "deleteAtPlayhead": "Verwijder het hoofdframe bij de afspeelkop",
      "addAtPlayhead": "Voeg keyframe toe aan de afspeelkop",
      "deletePropertyKeyframe": "Verwijder {{property}} hoofdframe",
      "addPropertyKeyframe": "Voeg {{property}} hoofdframe toe",
      "nextKeyframe": "Volgende sleutelframe"
    }
  },
  "i18n-cont-music-09": {
    "effects": {
      "labels": {
        "gain": "Winst",
        "eq3": "3-bands EQ",
        "filter": "Filteren",
        "compressor": "Compressor",
        "colorCorrection": "Kleur",
        "videoBlur": "Vervagen",
        "sharpen": "Verscherpen",
        "vignette": "Vignet",
        "chromaKey": "Chromakey",
        "eq": "EQ",
        "ott": "OTT",
        "comp": "Compressor",
        "drive": "Rijd",
        "lab": "Laboratorium",
        "chorus": "Koor",
        "echo": "Tape-echo",
        "reverb": "Galm",
        "limiter": "Begrenzer"
      },
      "parameters": {
        "gainDb": "Winst",
        "frequency": "Frequentie",
        "q": "Q",
        "attackMs": "Aanval",
        "releaseMs": "Laat los",
        "kneeDb": "Knie",
        "brightness": "Helderheid",
        "contrast": "Contrasterend",
        "saturation": "Verzadiging",
        "hue": "Tint",
        "temperature": "Temperatuur",
        "tint": "Tint",
        "shadows": "Schaduwen",
        "highlights": "Hoogtepunten",
        "radius": "Straal",
        "amount": "Bedrag",
        "threshold": "Drempel",
        "intensity": "Intensiteit",
        "softness": "Zachtheid",
        "tolerance": "Tolerantie",
        "spill": "Morsen",
        "thresholdDb": "Drempel"
      },
      "mode": "Modus",
      "filter": {
        "lowPass": "Laagdoorlaat",
        "highPass": "Hoogdoorlaat",
        "bandPass": "Band-pass"
      },
      "eq": {
        "band": "{{band}}-band",
        "bands": {
          "low": "Laag",
          "mid": "Midden",
          "high": "Hoog"
        },
        "lowShelf": "Lage plank",
        "midPeak": "Midden piek",
        "highShelf": "Hoge plank",
        "curveHelp": "Versleep de hendels om de frequentie en versterking in te stellen. Scroll op de middelste handgreep om Q te wijzigen.",
        "curveHint": "Sleepbanden · scroll naar het midden voor Q"
      },
      "frequencyShort": "Freq",
      "q": "Q",
      "compressor": {
        "ratio": "Verhouding",
        "curveHelp": "Versleep T om de drempel in te stellen, R om de verhouding in te stellen. Scroll op T om de kniebreedte te wijzigen.",
        "curveHint": "Sleep T = drempel · R = ratio · scroll T = knie"
      },
      "chromaKeyColor": "Sleutel kleur",
      "reorderHelp": "Sleep om de volgorde te wijzigen, of gebruik Alt + pijltoetsen",
      "reorder": "Herschik het {{label}} effect",
      "removeHelp": "Effect verwijderen",
      "remove": "Verwijder het {{label}}-effect",
      "fxChain": "FX-keten",
      "dspChain": "DSP-keten",
      "add": "Toevoegen",
      "emptyPrefix": "Geen effecten. Klik",
      "emptySuffix": "om er een in te voegen."
    }
  },
  "i18n-next3": {
    "timeline": {
      "projectSettings": {
        "title": "Projectinstellingen",
        "apply": "Toepassen",
        "canvasSize": "Canvasgrootte",
        "canvasPreset": "Canvasvoorinstelling",
        "width": "Breedte",
        "height": "Hoogte",
        "frameRate": "Framesnelheid",
        "frameRatePreset": "Vooraf ingestelde framesnelheid",
        "tempo": "Tempo",
        "beatsPerBar": "Beats per maat",
        "beatUnit": "Beat-eenheid",
        "beatOneAt": "Versla er één op",
        "zeroOrMore": "0 of meer",
        "custom": "Aangepast…",
        "resolutions": {
          "1920x1080": "1080p — 1920 × 1080 (16:9)",
          "1280x720": "720p — 1280 × 720 (16:9)",
          "3840x2160": "4K UHD — 3840 × 2160 (16:9)",
          "1080x1920": "Verticaal — 1080 × 1920 (9:16)",
          "1080x1080": "Vierkant — 1080 × 1080 (1:1)",
          "1080x1350": "Portret — 1080 × 1350 (4:5)"
        },
        "parts_one": "Uw {{count}}-partij behoudt dezelfde noten en speelt op de nieuwe snelheid. De clip strekt zich uit rond de eerste tel. Beeld- en audiofragmenten blijven waar ze zijn.",
        "parts_other": "Je {{count}}-partijen behouden dezelfde noten en spelen op de nieuwe snelheid. De clips strekken zich uit rond de eerste tel. Beeld- en audiofragmenten blijven waar ze zijn.",
        "clips_one": "clip",
        "clips_other": "clips",
        "midiNote_one": "Je {{count}}-partij behoudt dezelfde noten en speelt op de nieuwe snelheid: de clip strekt zich uit rond de eerste tel. Beeld- en audiofragmenten blijven waar ze zijn.",
        "midiNote_other": "Je {{count}}-partijen behouden dezelfde noten en spelen op de nieuwe snelheid: de clips strekken zich uit rond de eerste tel. Beeld- en audiofragmenten blijven waar ze zijn.",
        "canvasHelp": "Geldt voor het voorbeeld en de geëxporteerde video. Bestaande clips behouden hun eigen bronresolutie en worden geschaald zodat ze op het canvas passen."
      },
      "adaptFormat": {
        "trackUnavailable": "Volg eerst een onderwerp om 'Volg geselecteerd object' te gebruiken.",
        "smartUnavailable": "Voor slim herkaderen is voor elk visueel fragment een actueel onderwerpspoor of een geschreven kader nodig. Gebruik Center totdat deze signalen bestaan.",
        "title": "Formaat aanpassen",
        "createPlural_one": "Creëer aanpassing",
        "createPlural_other": "Aanpassingen maken",
        "createSingular": "Creëer aanpassing",
        "original": "Origineel",
        "targetFormats": "Doelformaten",
        "strategy": "Strategie",
        "center": "Centrum",
        "smartReframe": "Slim herkaderen",
        "followObject": "Volg het geselecteerde object",
        "reframeSubject": "Herkader het onderwerp",
        "safeMargin": "Veilige marge",
        "note": "Nieuwe sequenties delen de bronmedia. De originele bewerking wordt niet vergroot of verkleind."
      },
      "history": {
        "saveTypes": {
          "manual": "Handmatig",
          "autosave": "Automatisch",
          "restore": "Herstellen"
        },
        "restoreVersionLabel": "Versie {{version}} herstellen",
        "deleteVersionLabel": "Versie {{version}} verwijderen",
        "restore": "Herstellen",
        "delete": "Verwijderen",
        "saveAction": "een versie opslaan",
        "restoreAction": "herstel die versie",
        "deleteAction": "verwijder die versie",
        "saving": "Opslaan…",
        "saveVersion": "Versie opslaan",
        "title": "Geschiedenis",
        "loading": "Versies laden",
        "loadError": "Kan versies niet laden",
        "loadErrorSummary": "Tijdlijnversies kunnen niet worden geladen",
        "emptyTitle": "Nog geen versies",
        "emptyDescription": "Sla een versie op om een momentopname te maken van de reeks waarnaar u kunt terugkeren.",
        "saveDialogTitle": "Sla een versie op",
        "nameLabel": "Naam (optioneel)",
        "snapshotHelp": "Maakt een momentopname van de reeks zoals deze nu is.",
        "restoreQuestion": "Herstellen?",
        "restoreVersionQuestion": "v{{version}} herstellen?",
        "restoreDescription": "Hierdoor worden de huidige tracks, clips en markeringen vervangen door die momentopname.",
        "restoreHelp": "Er wordt eerst een momentopname van de huidige status opgeslagen, zodat u het herstel vanuit deze lijst ongedaan kunt maken.",
        "deleteQuestion": "Verwijderen?",
        "deleteVersionQuestion": "v{{version}} verwijderen?",
        "deleteWarning": "Deze actie kan niet ongedaan worden gemaakt."
      },
      "tools": {
        "select": "Selecteer",
        "cut": "Knippen",
        "ripple": {
          "label": "Rimpel bewerking",
          "description": "Sleep een rand. Latere clips volgen zodat er geen opening ontstaat"
        },
        "rippleDescription": "Trimmen en verwijderen dichten de kloof",
        "dropMode": "Drop-modus",
        "overwrite": "Overschrijven",
        "overwriteDescription": "Een druppel vervangt wat hij bedekt",
        "insert": "Invoegen",
        "insertDescription": "Een druppel duwt latere clips naar rechts (of Ctrl+slepen in welke modus dan ook)",
        "overlap": "Overlapping",
        "overlapDescription": "Een drop stapelt en vervaagt",
        "snap": "Snap",
        "snapDescription": "Houd Alt ingedrukt terwijl u sleept om te omzeilen",
        "bars": "Staven",
        "barsDescription": "De liniaal telt maten en tellen, geen seconden",
        "gridDivision": "Rasterverdeling",
        "linked": "Gekoppeld",
        "linkedDescription": "Video en audio bewegen samen",
        "follow": "Volg",
        "followDescription": "De nummers scrollen zodat de afspeelkop tijdens het afspelen zichtbaar blijft",
        "trackSelect": {
          "label": "Track selecteren",
          "description": "Klik om vanaf daar elke clip te selecteren. Shift: alleen dat nummer"
        },
        "trackSelectBackward": {
          "label": "Track selecteren achteruit",
          "description": "Klik om elke clip tot daar te selecteren. Shift: alleen dat nummer"
        },
        "roll": {
          "label": "Rollende bewerking",
          "description": "Sleep een snede. De clip eroverheen geeft aan wat deze wint"
        },
        "rateStretch": {
          "label": "Tarief uitrekken",
          "description": "Sleep een rand. De snelheid van het fragment verandert om de nieuwe lengte te vullen"
        },
        "slip": {
          "label": "Uitglijden",
          "description": "Sleep een clip om te wijzigen welk deel van de bron wordt afgespeeld"
        },
        "slide": {
          "label": "Dia",
          "description": "Sleep een fragment langs het spoor. De clips aan weerszijden volgen"
        },
        "hand": {
          "label": "Handje",
          "description": "Sleep om door de tijdlijn te scrollen"
        },
        "zoom": {
          "label": "Zoomen",
          "description": "Klik om op dat punt in te zoomen. Alt-klik zoomt uit"
        }
      }
    }
  },
  "i18n-next6": {
    "common": {
      "back": "Terug",
      "cancel": "Annuleer",
      "delete": "Verwijderen",
      "save": "Opslaan",
      "search": "Zoeken"
    },
    "preview": {
      "autoQuality": "Automatisch ({{quality}})",
      "exitFullscreen": "Volledig scherm afsluiten",
      "framesPerSecond_one": "{{count}} fps",
      "framesPerSecond_other": "{{count}} fps",
      "full": "Vol",
      "fullscreen": "Volledig scherm",
      "half": "De helft",
      "goToStart": "Ga beginnen",
      "goToEnd": "Ga naar einde",
      "loop": "Lus",
      "loopOnDescription": "Loop on: het afspelen herhaalt het bereik van binnen naar buiten",
      "loopPlayback": "Lus afspelen",
      "mute": "Dempen",
      "nextClipBoundary": "Volgende clipgrens",
      "pause": "Pauze",
      "play": "Spelen",
      "previewArea": "Voorbeeldgebied",
      "previewQuality": "Voorbeeldkwaliteit",
      "previousClipBoundary": "Vorige clipgrens",
      "quarter": "Kwartaal",
      "scrubTimeline": "Schrob tijdlijn",
      "showMatte": "Toon mat",
      "showSubjectMatte": "Toon de onderwerpmat van het geselecteerde fragment in plaats van het kader",
      "stepBackOneFrame": "Ga één frame achteruit",
      "stepForwardOneFrame": "Stap één frame vooruit",
      "stop": "Stop",
      "stopAndReturnToStart": "Stop en keer terug om te beginnen",
      "transport": "Vervoer",
      "unmute": "Dempen opheffen",
      "volume": "Volume"
    },
    "trackHeader": {
      "clickToRename": "Klik om de naam te wijzigen",
      "deleteTrack": "Nummer verwijderen",
      "deleteTrackQuestion": "Nummer verwijderen?",
      "dragToReorder": "Sleep om de volgorde van de nummers te wijzigen",
      "duplicateTrack": "Dubbel spoor",
      "editInstrument": "Instrument bewerken",
      "effectsChainEmpty": "Effectketen (leeg)",
      "effectsChain_one": "Effectketen ({{count}} effect)",
      "effectsChain_other": "Effectketen ({{count}} effecten)",
      "hideEffectsChain": "Effectketen verbergen",
      "hideTrack": "Verberg spoor",
      "insertTrackAbove": "Voeg hierboven het nummer {{type}} in",
      "insertTrackBelow": "Voeg hieronder het nummer {{type}} in",
      "instrumentFor": "Instrument voor {{name}}",
      "presetFor": "Voorinstelling voor {{name}}",
      "lockTrack": "Vergrendel spoor",
      "moveToFolder": "Verplaatsen naar {{name}}",
      "mute": "Dempen",
      "newFolderWithTrack": "Nieuwe map met dit nummer",
      "notTargetedDescription": "Niet gericht: bewerkingen aan de afspeelkop en plakken slaan deze track over. Klik om te targeten.",
      "removeFromFolder": "Verwijderen uit map",
      "rename": "Hernoemen",
      "reorderTrack": "Bestel {{name}} opnieuw",
      "resizeTrackHeight": "Formaat van spoorhoogte wijzigen",
      "showEffectsChain": "Toon effectenketen",
      "showTrack": "Toon spoor",
      "solo": "Solo",
      "syncLockOffDescription": "Sync lock uit: rimpelingen op andere nummers laten deze op zijn plaats. Klik om in te schakelen.",
      "syncLockOnDescription": "Sync lock aan: rimpelingen op andere nummers verplaatsen deze. Klik om uit te schakelen.",
      "targetTrack": "Doel {{type}} spoor {{index}}",
      "targetedDescription": "Gericht: bewerkingen aan de afspeelkop, bronbewerkingen en plakken gebruiken deze track. Klik om de targeting ongedaan te maken.",
      "trackAndClipsDeleted": "Track \"{{name}}\" en alle bijbehorende clips worden verwijderd.",
      "trackName": "Tracknaam: {{name}}",
      "trackTypeIndex": "{{type}} nummer {{index}}",
      "turnSyncLockOff": "Schakel synchronisatievergrendeling uit",
      "turnSyncLockOn": "Schakel synchronisatievergrendeling in",
      "typeIndex": "{{type}} {{index}}",
      "unlockToDelete": "Ontgrendel track \"{{name}}\" en de bijbehorende clips om deze te verwijderen",
      "unlockTrack": "Ontgrendel spoor",
      "unmute": "Dempen opheffen",
      "unsolo": "Unsolo"
    }
  },
  "i18n-next15": {
    "wavetable": {
      "decoding": "Decoderen…",
      "decodeFailed": "Decoderen mislukt: {{error}}",
      "audioMetadata": "{{duration}} s · {{sampleRate}} Hz · {{samples}} monsters",
      "maxFrames_one": "Maximaal {{count}} frame",
      "maxFrames_other": "Maximaal {{count}} frames",
      "close": "Sluiten",
      "drawTab": "Teken",
      "importAudio": "Audio importeren",
      "name": "Naam",
      "readOnlyHint": "Alleen-lezen (fabriek). Dupliceren om te bewerken.",
      "drawHint": "Sleep om het geselecteerde frame te tekenen. POS verandert door frames tijdens het spelen.",
      "seed": "Zaad",
      "sine": "Sinus",
      "saw": "Zag",
      "square": "Vierkant",
      "triangle": "Driehoek",
      "pen": "Pen",
      "smooth": "Glad",
      "snap": "Snap",
      "clear": "Duidelijk",
      "updateTable": "Tabel bijwerken",
      "createTable": "Tabel maken",
      "file": "Bestand",
      "singleCycle": "Enkele cyclus",
      "autoDetect": "Automatische detectie",
      "fixedLength": "Vaste lengte",
      "cycle": "Cyclus",
      "samplesPerFrame": "monsters / kader",
      "loadAudioToBegin": "Laad een audiobestand om te beginnen",
      "audioModeHelp": "Enkele cyclus: hele clip = 1 frame. Automatische detectie: schatting van de toonhoogte, slice per cyclus. Vaste lengte: snijd elke N monsters. Maximaal {{count}} frames.",
      "loadFrames": "Frames laden →",
      "previousPreset": "Vorige voorinstelling",
      "presetName": "Vooraf ingestelde naam",
      "preset": "Voorinstelling",
      "custom": "Aangepast",
      "factory": "Fabriek",
      "user": "Gebruiker",
      "unsavedChanges": "Niet-opgeslagen wijzigingen",
      "nextPreset": "Volgende voorinstelling",
      "browse": "Blader",
      "save": "Opslaan",
      "scope": "Reikwijdte",
      "spectrum": "Spectrum",
      "midi": "MIDI",
      "voices_one": "Stem",
      "voices_other": "Stemmen",
      "eqLabel": "Vierbands parametrische equalizer",
      "fourBand": "4 bandjes",
      "bypass": "Omzeilen",
      "autoEqTitle": "Auto-EQ: stem het spectrum af op een referentie",
      "selectEqBand": "Selecteer EQ-band",
      "selectEqBandNumber": "Selecteer EQ-band {{count}}",
      "eqResponseLabel": "EQ-reactie. Versleep knooppunten om de frequentie en versterking in te stellen.",
      "eqCorrectionTitle": "Correctie die exact overeenkomt met de referentie",
      "bypassedSuffix": ", omzeild",
      "eqBandDetails": "EQ-band {{count}}, {{frequency}}, {{gain}}, Q {{q}}{{state}}",
      "eqBandInstructions": "Band {{count}}: sleepfrequentie / versterking · scroll Q · Shift voor fijn · dubbelklik om te resetten",
      "enableEqBand": "EQ-band inschakelen {{count}}",
      "bandNumber": "Band {{count}}",
      "lowShelf": "Lage plank",
      "bell": "Bel",
      "highShelf": "Hoge plank",
      "resetSelectedBand": "Geselecteerde band resetten",
      "reset": "Opnieuw instellen"
    },
    "progressionBrowser": {
      "label": "Akkoordprogressie browser",
      "title": "Akkoordprogressies",
      "inKey": "in {{key}}",
      "keyLabel": "Sleutel",
      "searchLabel": "Zoek akkoordprogressies",
      "searchPlaceholder": "Zoek stemming, cijfers of akkoord",
      "random": "Willekeurig",
      "done": "Klaar",
      "familyLabel": "Vooruitgang familie",
      "all": "Allemaal",
      "listLabel": "Akkoordprogressies",
      "barCount_one": "{{count}} balk",
      "barCount_other": "{{count}} balken",
      "chordCount_one": "{{count}} akkoord",
      "chordCount_other": "{{count}} akkoorden",
      "noMatches": "Geen voortgangswedstrijden.",
      "footer": "Klik om te laden · ↑ ↓ blader door de lijst · Laden vervangt {{target}} · Enter / Esc sluit"
    }
  },
  "i18n-next20": {
    "chordEditor": {
      "selected": "GESELECTEERD",
      "root": "WORTEL",
      "type": "TYPE",
      "previousInversion": "Vorige inversie",
      "inversion_one": "INV {{count}}",
      "inversion_other": "INV {{count}}",
      "nextInversion": "Volgende inversie",
      "delete": "VERWIJDEREN"
    },
    "bassPatchBrowser": {
      "title": "BL-1-pleisters",
      "glyphLegend": "golf · filter · omgeving · lfo",
      "timelineAuditionHint": "De tijdlijn speelt de patch af.",
      "shortAuditionHint": "Op select wordt een korte baslijn gespeeld.",
      "keysAuditionHint": "Bespeel de toetsen om patches te horen.",
      "wave": "Golf",
      "filter": "Filteren",
      "env": "ENV",
      "lfo": "LFO",
      "reso": "Reso",
      "sustain": "Volhouden",
      "lfoDepth": "LFO-diepte",
      "off": "uit",
      "envelope": "A / D / R"
    },
    "kitMixPanel": {
      "label": "Kit automix",
      "title": "KIT MIX",
      "listening": "LUISTEREN {{percent}}%",
      "error": "FOUT {{before}} → {{after}} dB",
      "needsTwoPads": "HEEFT TWEE GELUIDSPADS NODIG",
      "playThenLearn": "SPEEL HET KIT EN LEER DAN",
      "reference": "Kitmixreferentie",
      "amountTitle": "Hoeveel van het ingebouwde niveau beweegt om te gebruiken",
      "amount": "Hoeveelheid kitmix",
      "stop": "STOP",
      "relearn": "OPNIEUW LEREN",
      "learn": "LEER",
      "apply": "TOEPASSEN",
      "undo": "ONGEDAAN",
      "spectrumLabel": "Kitspectrum tegen de referentie",
      "padMovesLabel": "Padniveau beweegt",
      "kitEnergy": "{{percent}}% van de kitenergie",
      "hold": "HOUD"
    }
  },
  "i18n-next24": {
    "presetBrowser": {
      "mode": {
        "kept": "BEHOUDEN",
        "audition": "AUDITIE",
        "variant": "VARIANT",
        "bKept": "B · BEHOUDEN"
      },
      "dialogLabel": "Vooraf ingestelde browser",
      "search": "Zoeken",
      "searchPresets": "Voorinstellingen zoeken",
      "role": "Rol",
      "character": "Karakter",
      "collection": "Collectie",
      "favorites": "favorieten",
      "user": "gebruiker",
      "itemCount": "{{visible}} van {{total}}",
      "noMatches": "Niets komt overeen met deze filters. Wis een chip om meer te zien.",
      "removeFavorite": "Verwijder {{name}} uit favorieten",
      "addFavorite": "Voeg {{name}} toe aan favorieten",
      "untagged": "niet getagd",
      "keep": "HOUD",
      "revert": "TERUG",
      "vary": "VARIËREN",
      "phrase": "zin",
      "close": "SLUIT",
      "trackDeviceStarting": "Het volgapparaat start.",
      "auditionPhraseOnSelect": "Er wordt een korte frase afgespeeld op select.",
      "playKeysToHear": "Bespeel de toetsen om presets te horen.",
      "wave": "Golf",
      "filter": "Filteren",
      "off": "uit",
      "resonance": "Reso",
      "sustain": "Volhouden",
      "lfoDepth": "LFO-diepte"
    },
    "wavetable": {
      "library": "BIBLIOTHEEK",
      "tableCount_one": "{{count}} TABEL",
      "tableCount_other": "{{count}} TAFELS",
      "new": "NIEUW",
      "searchTables": "zoek tabellen",
      "factory": "FABRIEK",
      "user": "GEBRUIKER",
      "duplicate": "duplicaat",
      "rename": "hernoemen",
      "delete": "verwijderen"
    },
    "reverb": {
      "return": "{{source}} RETOUR",
      "liveTail": "LEVENDE STAART",
      "stereoLevel": "STEREO-NIVEAU",
      "history": "3 sec. GESCHIEDENIS",
      "stereoCorrelationStatus": "Stereocorrelatie {{status}}",
      "unavailableInSilence": "in stilte niet beschikbaar",
      "visualDescription": "{{source}} {{state}}. Linker retour {{left}}, rechter retour {{right}}. Stereocorrelatie {{correlation}}.",
      "active": "actief",
      "off": "uit",
      "bypassed": "omzeild",
      "visualStereoReverb": "Visuele stereogalm{{context}}",
      "contextSuffix": ", {{context}}",
      "title": "REVERB",
      "padSend": "PAD VERZENDEN",
      "sendOff": "VERZENDEN",
      "stereo": "STEREO",
      "bypass": "OMLEIDING",
      "stereoReverbTail": "Stereo reverb-staart",
      "leftReturn": "L RETOUR",
      "rightReturn": "R RETOUR",
      "stereoCorrelation": "Stereocorrelatie",
      "correlationTooltip": "Natte L/R-correlatie: +1 is mono, 0 is gedecorreleerd, −1 is tegengestelde polariteit",
      "correlation": "CORRELATIE",
      "sharedBusNote": "GEDEELDE BUS RETOUR · DE BEDIENING IS VAN TOEPASSING OP DIT PAD"
    }
  },
  "timeline": {
    "timecode": {
      "currentTime": "Huidige tijd",
      "editAria": "{{label}}. Klik om een tijd of een offset te typen",
      "editTitle": "Klik om een tijdcode te typen, of +/- frames om te verplaatsen"
    }
  },
  "i18n-next44-fablesynth-controls": {
    "controlMenu": {
      "actions": "Controle acties",
      "setModulationSource": "Stel de modulatiebron in",
      "routePolarity": "Routepolariteit",
      "bipolar": "bipolair",
      "remove": "{{route}} verwijderen"
    },
    "deviceTabs": {
      "pages": "{{device}} pagina's",
      "edit": "BEWERK",
      "fx": "FX-KETEN",
      "lab": "LAB",
      "padFx": "PADFX",
      "groupFx": "GROEP FX"
    },
    "knob": {
      "control": "{{label}}-controle"
    },
    "modSourceChip": {
      "dragToControl": "Sleep {{source}} naar een besturingselement"
    },
    "powerButton": {
      "power": "Macht"
    },
    "stepper": {
      "previous": "Vorige",
      "next": "Volgende"
    },
    "vSlider": {
      "wavetablePosition": "Wavetable-positie",
      "position": "POS"
    },
    "dynamics": {
      "low": "LAAG",
      "mid": "MIDDEN",
      "high": "HOOG",
      "active": "actief",
      "bypassed": "omzeild",
      "ottAria": "OTT {{state}}. Lage, midden, hoge natte versterking: {{gains}} dB.",
      "compressorAria": "Compressor {{state}}. Invoer {{input}}, uitvoer {{output}} dBFS. Versterkingsreductie {{reduction}} dB.",
      "audioActivity": "{{kind}} audioactiviteit",
      "input": "IN",
      "output": "UIT",
      "auto": "AUTOMATISCH",
      "autoCompensation": "Gemeten automatische niveaucompensatie",
      "gainReduction": "Winstreductie vóór automatische compensatie"
    },
    "autoComp": {
      "listening": "LUISTEREN {{percent}}%",
      "fitStatus": "{{threshold}} dB · {{ratio}}:1 · {{attack}}/{{release}} ms · ≈{{gainReduction}} dB GR{{bpm}}{{estimate}}{{tooQuiet}}",
      "estimate": "EST",
      "tooQuiet": "TE STIL VOOR DEZE STIJL",
      "playThenLearn": "SPEEL EN LEER DAN",
      "style": "Auto-comp-stijl",
      "depthHelp": "Schaalt de versterkingsreductie van de stijl",
      "depth": "Auto-comp diepte",
      "histogram": "Ingangsniveauhistogram, drempel {{threshold}} dB",
      "stop": "STOP",
      "relearn": "OPNIEUW LEREN",
      "learn": "LEER",
      "apply": "TOEPASSEN",
      "undo": "ONGEDAAN",
      "styles": {
        "glue": "LIJM",
        "glueHint": "Zachte buscohesie, transiënten passeren",
        "punch": "PONS",
        "punchHint": "Langzame aanval laat de treffer door, snel herstel",
        "level": "NIVEAU",
        "levelHint": "Egaliseer een gedeelte dat tussen luid en stil springt",
        "peaks": "PIEKEN",
        "peaksHint": "Vang alleen de luidste hits op",
        "squash": "SQUASH",
        "squashHint": "Dicht, duidelijk pompen"
      }
    },
    "autoEq": {
      "noSignalTap": "GEEN SIGNAALKRAAN",
      "listening": "LUISTEREN {{percent}}%",
      "moves": "{{change}} dB AAN BEWEGINGEN",
      "playThenLearn": "SPEEL EN LEER DAN",
      "reference": "Auto-EQ-referentie",
      "amountHelp": "Hoeveel van het gemeten verschil moet worden gecorrigeerd",
      "amount": "Auto-EQ-bedrag",
      "stop": "STOP",
      "relearn": "OPNIEUW LEREN",
      "learn": "LEER",
      "apply": "TOEPASSEN",
      "undo": "ONGEDAAN",
      "references": {
        "mix": "MIX · MODERN",
        "mixHint": "Evenwichtige club/elektronische master tilt",
        "warm": "MIX · WARM",
        "warmHint": "Donkerdere bovenkant, vollere onderkant",
        "bright": "MIX · HELDER",
        "brightHint": "Voorwaartse aanwezigheid en lucht",
        "dub": "MIX · DUB",
        "dubHint": "Diepe sub, zachte en donkere top",
        "pink": "PLAT · ROZE",
        "pinkHint": "Gelijke energie per octaaf",
        "drums": "DEEL · DRUMS",
        "drumsHint": "Schopgewicht, strakke middentonen, open bovenkant",
        "bass": "DEEL · BAS",
        "bassHint": "Solide low-end, kleine top",
        "lead": "DEEL · LEIDING",
        "leadHint": "Middenfocus, vrij van de bas",
        "pad": "DEEL · PAD",
        "padHint": "Zacht en breed, de lage kant is dunner"
      }
    },
    "chorus": {
      "title": "Koor",
      "stereo": "STEREO",
      "dry": "DROOG",
      "bypass": "OMLEIDING",
      "active": "actief",
      "bypassed": "omzeild",
      "aria": "Koor {{state}}. Modulatievoorbeeld van meer dan twee seconden, geen live-meter. Snelheid {{rate}} Hz. Linkervertraging 12 plus of min {{left}} milliseconden; rechter vertraging 17 plus of min {{right}} milliseconden. Meng {{mix}} procent.",
      "modulation": "MODULATIE",
      "delay": "VERTRAGING"
    }
  },
  "i18n-next45-fablesynth-effects": {
    "common": {
      "active": "actief",
      "bright": "helder",
      "bypass": "OMLEIDING",
      "bypassed": "omzeild",
      "dark": "donker",
      "neutral": "neutraal",
      "remove": "verwijderen"
    },
    "drive": {
      "ariaLabel": "Rijd",
      "chartAriaLabel": "{{type}} verzadiging {{state}}, hoeveelheid {{amount}} procent, mengsel {{mix}} procent. Toon {{tone}}. Overdrachtscurve en natte toonrespons.",
      "hardClipping": "Hard knippen",
      "saturation": "4× VERZADIGING",
      "saturationType": "Verzadigingstype",
      "smoothClipping": "Glad zacht knippen",
      "tapeSaturation": "Afgeronde tape-achtige verzadiging",
      "transferMix": "OVERDRACHT / MIX",
      "wetTone": "NATTE TOON"
    },
    "dynamics": {
      "autoCompTitle": "Auto-comp: leer het ingangsniveau en stel de compressor in",
      "autoGainFootnote": "AUTO VERSTERKING · GR VOOR AUTO · ~3 s GESCHIEDENIS",
      "compressorAriaLabel": "Compressor",
      "input": "IN",
      "keyedFootnote": "GESLOTEN · GEEN AUTOMATISCHE VERSTERKING · GR VAN SLEUTEL",
      "levelGain": "NIVEAU / ± VERSTERKING",
      "ottAriaLabel": "OTT multibanddynamiek",
      "ottFootnote": "120 Hz / 2,5 kHz · NATTE VERSTERKING VOOR AUTO · ±24 dB WEERGAVE",
      "output": "UIT",
      "sidechainOffline": "ALLEEN SQ-4 – GEEN SLEUTEL HIER",
      "sidechain": "ZIJKETTING",
      "sidechainSource": "Zijketenbron van de compressor",
      "softKnee": "ZACHTE KNIE",
      "threeBand": "3 BAND"
    },
    "envelope": {
      "pages": "{{title}} pagina's"
    },
    "filter": {
      "controls": "Filterbediening",
      "power": "{{filter}} vermogen",
      "title": "FILTERS"
    },
    "keyboard": {
      "legato": "legaal",
      "legatoTitle": "LEGATO: een mononootwisseling zorgt ervoor dat de enveloppen blijven lopen; off activeert ze opnieuw",
      "monoMode": "mono-modus",
      "octaveDown": "octaaf lager",
      "octaveUp": "octaaf omhoog"
    },
    "lab": {
      "ariaLabel": "Lab-effecten",
      "chartAriaLabel": "{{name}} parameterafbeelding, geen live-meter",
      "tagline": {
        "crush": "BIT + RATE DECIMATOR, JITTERDE KLOK",
        "reso": "VIER KAMMEN RING BIJ EEN KOORD",
        "shift": "FREQUENTIEVERSCHUIVING, SPIRALENDE 1/16 ECHO'S",
        "spray": "SCHERPE KORRELWOLK, VERSPREID + OMGEKEERD",
        "glitch": "TEMPO-SYNCED BEAT REPEAT MET TAPE DRIFT"
      }
    },
    "lfo": {
      "show": "toon LFO {{number}}",
      "slot": "LFO-slot {{slot}}"
    },
    "matrix": {
      "addRoute": "ROUTE TOEVOEGEN",
      "empty": "Nog geen modulatieroutes.",
      "macros": "Macro's",
      "polarityTitle": "UNI duwt één kant op, BI zwaait beide kanten op",
      "removeRoute": "Route verwijderen {{route}}",
      "routeAmount": "Route {{route}} bedrag",
      "routeAuxSource": "Route {{route}} hulpbron",
      "routeDestination": "Route {{route}} bestemming",
      "routePolarity": "Routeer {{route}} polariteit",
      "routeSource": "Route {{route}} bron",
      "routes": "Modulatie routes",
      "sources": "Modulatie bronnen",
      "title": "MOD-MATRIX"
    },
    "osc": {
      "editWavetable": "wavetabel bewerken",
      "importDrawWavetable": "importeer / teken wavetable"
    },
    "echo": {
      "beatDivision": "Echo-beatverdeling",
      "chartAriaDelayLabel": "{{effect}} {{state}}. Tijd {{time}}. Linker retour {{left}}, rechter retour {{right}}.",
      "chartAriaTapeLabel": "{{effect}} {{state}}. Tijd {{time}}. Linker retour {{left}}, rechter retour {{right}}. Tape-drift {{drift}}.",
      "delay": "Vertraging",
      "driftTitle": "Werkelijke delay-head modulatie van wow en flutter",
      "drift": "DRIFT",
      "history": "~3 sec. GESCHIEDENIS",
      "levelDrift": "NIVEAU / DRIFT",
      "liveReturn": "LIVE RETOUR",
      "pingPongReturn": "PING-PONG TERUG",
      "returnAndDrift": "Stereotape-echo-retour en drift",
      "routing": "Echo-routering",
      "pingPong": "PINGPONG",
      "stereo": "STEREO",
      "stereoTapeEcho": "Stereoband-echo",
      "sync": "SYNC",
      "syncedTimeTitle": "De tijd volgt de geselecteerde beatverdeling",
      "tapeEcho": "Tape-echo",
      "time": "TIJD",
      "visualizerAriaLabel": "{{name}} visualisatieprogramma"
    },
    "wavetable": {
      "frames": "Lijsten",
      "deleteFrame": "Kader verwijderen",
      "addFrame": "Kader toevoegen"
    },
    "limiter": {
      "ariaLabel": "Begrenzer",
      "caption": "Plafond {{ceiling}} dB",
      "displayAria": "Begrenzer: ingangspiek {{input}} dB, uitgangspiek {{output}} dB, versterkingsreductie {{reduction}} dB"
    }
  },
  "i18n-next48": {
    "common": {
      "audio": "AUDIO",
      "browse": "BLADEREN",
      "off": "UIT",
      "output": "UITGANG",
      "save": "OPSLAAN",
      "scope": "TOEPASSINGSGEBIED",
      "unsavedChanges": "niet-opgeslagen wijzigingen"
    },
    "knob": {
      "control": "{{label}}-controle"
    },
    "stepper": {
      "next": "Volgende",
      "previous": "Vorige"
    },
    "slider": {
      "wavetablePosition": "Wavetable-positie"
    },
    "filter": {
      "power": "Filterkracht",
      "title": "FILTER"
    },
    "modulation": {
      "destination": "Mod {{route}} bestemming",
      "envDecay": "MOD ENV DEC {{value}}",
      "routeHint": "ROUTE EEN BRON NAAR EEN PAD-PARAM",
      "source": "Mod {{route}} bron",
      "title": "MOD"
    },
    "pads": {
      "hint": "KLIK OM TE HOREN · DUBBELKLIK OP DE NAAM OM DE NAAM TE VERANDEREN",
      "rename": "Pad hernoemen {{number}}",
      "selectedOutput": "Geselecteerde pad-uitvoer",
      "title": "PADS"
    },
    "patch": {
      "label": "PATCH",
      "name": "Patchnaam",
      "next": "Volgende pleister",
      "padPatch": "PAD-PATCH",
      "previous": "Vorige patch",
      "selection": "Patchselectie"
    },
    "kit": {
      "label": "KIT",
      "name": "Kit-naam",
      "next": "Volgende kit",
      "previous": "Vorige kit",
      "selection": "Kitselectie"
    },
    "fx": {
      "delay": "VERTRAGING",
      "group": "GROEP FX",
      "groupChannelStrip": "DR-1 drumgroepkanaalstrip",
      "groupChannelStripTitle": "DRUMGROEP KANAALSTRIP",
      "pad": "PADFX",
      "padInsert": "PAD FX-INSERT",
      "pingPong": "PING-PONG",
      "postMix": "POST-MIX",
      "power": "{{label}} vermogen",
      "scope": "FX-bereik",
      "selectedPadEffects": "DR-1 geselecteerde padeffecten",
      "useGroupToLearn": "GEBRUIK GROEP FX OM TE LEREN"
    },
    "bass": {
      "voiceMode": "MONO · LAATSTE OPMERKING\nDIA'S RIJDEN OP DE ENVS"
    },
    "keys": {
      "key": "Sleutel {{number}}",
      "playingHint": "LEGATO = SLIDE · SHIFT = ACCENT",
      "startHint": "SPEEL EEN TOETS OM HET APPARAAT TE STARTEN",
      "title": "SLEUTELS"
    }
  },
  "i18n-next59": {
    "tracks": {
      "addTrack": "Spoor toevoegen",
      "track": "Volg",
      "newTrackFolder": "Nieuwe trackmap",
      "types": {
        "video": "Video",
        "audio": "Audio",
        "overlay": "Overlay",
        "subtitle": "Ondertitel",
        "midi": "MIDI",
        "chord": "Akkoord spoor"
      }
    },
    "rangeMenu": {
      "cut": "Sectie knippen",
      "copy": "Sectie kopiëren",
      "paste": "Sectie plakken bij afspeelkop",
      "delete": "Sectie verwijderen",
      "insertSilence": "Stilte invoegen",
      "duplicate": "Sectie dupliceren",
      "clear": "Bereik wissen",
      "overlay": "Geselecteerd bereik over alle sporen",
      "splitAtEdges": "Clips splitsen bij bereikranden",
      "setLocators": "In- en uitpunten op bereik instellen"
    },
    "clipMenu": {
      "insertSilence": "Stilte invoegen vóór selectie",
      "deleteSection": "Sectie over alle sporen verwijderen",
      "duplicateSection": "Sectie over alle sporen dupliceren",
      "splitAtPlayhead": "Splitsen bij afspeelkop",
      "editNotes": "Bewerk notities",
      "editVideo": "Video bewerken…",
      "duplicate": "Duplicaat",
      "splitKeepNotes": "Splitsen, doorlopende noten behouden",
      "repeat": "Herhalen…",
      "repeatTitle": "Clip herhalen",
      "repeatConfirm": "Herhalen",
      "renameConfirm": "Hernoemen",
      "copies": "Kopieën",
      "rename": "Hernoemen…",
      "renameTitle": "Clip hernoemen",
      "name": "Naam",
      "color": "Kleur…",
      "colorTitle": "Clipkleur",
      "noColor": "Geen kleur",
      "removeTransition": "Overgang verwijderen",
      "crossFadeIn": "Cross-fade-in",
      "removeFades": "Vervagingen verwijderen",
      "fadeInOut": "In- en uitfaden",
      "detectBeats": "Detecteer slagen",
      "regenerateClip": "Opnieuw genereren als nieuwe clip",
      "unlock": "Ontgrendelen",
      "lock": "Vergrendelen",
      "enable": "Inschakelen",
      "disable": "Uitschakelen",
      "replaceClip": "Klem vervangen…",
      "sendToWorkflow": "Verzenden naar werkstroom…",
      "sendClipsToWorkflow_one": "Stuur {{count}} clip naar workflow…",
      "sendClipsToWorkflow_other": "Stuur {{count}} clips naar de workflow…",
      "openNodeEditor": "Openen in knooppunteditor",
      "unlink": "Ontkoppelen",
      "delete": "Verwijderen"
    },
    "fadeShapes": {
      "fadeIn": "Fade-in vorm",
      "fadeOut": "Vervaagde vorm",
      "labels": {
        "linear": "Lineair",
        "sCurve": "S-curve",
        "plus3dB": "+3dB",
        "minus3dB": "-3 dB"
      },
      "hints": {
        "linear": "Een rechte helling in niveau.",
        "sCurve": "Versoepeld aan beide uiteinden, dwars door het midden.",
        "plus3dB": "Luider door het midden - houdt het niveau vast over een kruisende fade.",
        "minus3dB": "Stiller in het midden: het zachte deel van de vervaging duurt langer."
      }
    },
    "script": {
      "add": "Script toevoegen",
      "remove": "Script verwijderen"
    },
    "controls": {
      "timelineView": "Tijdlijnweergave",
      "timelineZoom": "Tijdlijnzoom",
      "zoomOut": "Tijdlijn uitzoomen",
      "horizontalZoom": "Horizontale zoom",
      "zoomIn": "Tijdlijn inzoomen",
      "zoomToFit": "Zoom om te passen",
      "trackHeight": "Spoor hoogte",
      "decreaseTrackHeight": "Verlaag de spoorhoogte",
      "verticalZoom": "Verticale zoom",
      "increaseTrackHeight": "Verhoog de spoorhoogte"
    },
    "folder": {
      "expand": "Vouw map {{name}} uit",
      "collapse": "Map samenvouwen {{name}}",
      "name": "Mapnaam: {{name}}",
      "renameHint": "Dubbelklik om de map te hernoemen",
      "trackCount_one": "{{count}} nummer",
      "trackCount_other": "{{count}} nummers",
      "options": "Mapopties voor {{name}}",
      "rename": "Hernoem map",
      "ungroup": "Degroepeer nummers"
    },
    "vst": {
      "desktopOnly": "VST-instrumenten spelen in de NodeTool desktop-app. In de browser is deze track stil.",
      "checking": "Op zoek naar de VST-host",
      "hostMissing": "De VST-host is niet geïnstalleerd.",
      "plugin": "VST-instrument",
      "choose": "Kies een plug-in",
      "missingPlugin": "{{name}} (hier niet geïnstalleerd)",
      "scanning": "Plug-inmappen scannen",
      "none": "Er zijn geen VST3-instrumenten gevonden in de standaard plug-inmappen.",
      "openWindow": "Open plug-invenster",
      "closeWindow": "Sluit het plug-invenster",
      "rescan": "Opnieuw scannen",
      "hint": "Geluidswijzigingen die in het plug-invenster worden aangebracht, worden samen met de tijdlijn opgeslagen. Clips worden weergegeven via de plug-in wanneer ze worden afgespeeld."
    }
  },
  "i18n-next73": {
    "keyframe": {
      "at": "Sleutelframe op {{time}}",
      "dragToMove": "Sleep om dit hoofdframe te verplaatsen"
    },
    "playhead": {
      "label": "Afspeelkop"
    },
    "scrollbar": {
      "horizontal": "Blader horizontaal door de tijdlijn"
    },
    "ruler": {
      "marker": "Markering",
      "markerSeekHint": "{{label}} — klik om te zoeken",
      "markerAt": "{{label}} bij {{time}}",
      "deleteMarker": "Markering verwijderen {{label}}",
      "barsHint": "Stavenliniaal: klik of sleep om de afspeelkop in te stellen",
      "timeHint": "Tijdliniaal: klik of sleep om de afspeelkop in te stellen",
      "rangeStart": "Begin van bereik",
      "rangeEnd": "Einde van bereik"
    },
    "clip": {
      "fallbackName": "Clip {{id}}",
      "label": "{{name}}{{disabled}}",
      "disabled": "(uitgeschakeld)",
      "fadeIn": "Fade over {{seconds}} seconden",
      "fadeOut": "Fade-out {{seconds}} seconden",
      "transitionLength": "Overgangslengte",
      "openEntranceAnimation": "Open de animatiebediening voor de ingang",
      "openExitAnimation": "Open de besturingselementen voor exit-animatie",
      "openLoopAnimation": "Animatiebedieningen met open lus en nadruk",
      "loopHandle": "Sleep om de clip te herhalen",
      "trimStart": "Trimclip starten",
      "trimEnd": "Knip het uiteinde van de clip af",
      "locked": "Klem vergrendeld"
    },
    "trackLane": {
      "locked": "Dit nummer is vergrendeld.",
      "singleAsset": "Plaats één item tegelijk op een track.",
      "unsupportedMedia": "Kan \"{{name}}\" niet importeren: niet-ondersteund mediatype.",
      "audio": "een audio",
      "videoOrOverlay": "een video of overlay",
      "incompatibleMedia": "Kan {{mediaType}} item niet op dit {{trackType}} spoor plaatsen. Gebruik {{expected}} spoor.",
      "textClipName": "Tekst",
      "textClipContent": "Tekst",
      "label": "Volg: {{name}}"
    },
    "tracks": {
      "region": "Tracks regio",
      "undo": "Ongedaan maken ({{shortcut}})",
      "undoLabel": "Ongedaan maken",
      "redo": "Opnieuw ({{shortcut}})",
      "redoLabel": "Opnieuw uitvoeren",
      "generate": "Genereer",
      "keyboardShortcuts": "Sneltoetsen (?)",
      "resizeHeaders": "Formaat van trackkoppen wijzigen",
      "title": "Sporen",
      "count": "{{count}} nummers"
    }
  },
  "i18n-next79": {
    "clipTransform": {
      "transform": "Transformeren",
      "reset": "Opnieuw instellen",
      "rotate180": "Draai 180°",
      "rotate90CW": "Draai 90° rechtsom",
      "rotate90CCW": "Draai 90° tegen de klok in",
      "flipHorizontal": "Horizontaal spiegelen",
      "flipVertical": "Verticaal omdraaien"
    },
    "reframeFocus": {
      "focusPoint": "Herkader het scherpstelpunt"
    },
    "tracking": {
      "selectSubject": "Selecteer trackingonderwerp",
      "trackedSubject": "Gevolgd onderwerp",
      "instructions": "Sleep rond een onderwerp. Enter maakt een vak. Pijltjestoetsen verplaatsen. Alt- en pijltoetsen wijzigen het formaat. Shift gebruikt grotere stappen. Verwijderen wist het. Escape stopt de selectie."
    },
    "transformGizmo": {
      "handlesLabel": "Handvatten voor transformatie: pijltjestoetsen verplaatsen de clip (Shift voor 10 px), periode-resets"
    }
  },
  "i18n-next77": {
    "bl1": {
      "ariaLabel": "BL-1 bassynthesizer"
    },
    "wt1": {
      "ariaLabel": "WT-1 wavetable-synth",
      "notPlaying": "Dit nummer speelt geen WT-1 af."
    },
    "wt1Body": {
      "pagesLabel": "WT-1-pagina's",
      "tabs": {
        "edit": "BEWERK",
        "fx": "FX-KETEN",
        "lab": "LAB"
      },
      "panels": {
        "oscA": "OSC A",
        "oscB": "OSC B",
        "ampEnv": "AMP ENV",
        "modEnv": "MOD-ENV"
      }
    },
    "fxDevice": {
      "ariaLabel": "{{name}} apparaat"
    },
    "fxControls": {
      "power": "{{label}} vermogen",
      "previous": "Vorige",
      "next": "Volgende"
    },
    "harmony": {
      "chordLane": {
        "ariaLabel": "Akkoordtrack {{track}}: klik op een lege plek om een akkoord toe te voegen",
        "chordAriaLabel": "{{chord}} akkoord",
        "empty": "KLIK OM EEN AKKOORD TOE TE VOEGEN · OF EEN VOORTGANG TE LADEN",
        "progression": "VOORTGANG",
        "snap": "Akkoord snap",
        "bar": "BAR",
        "beat": "VERSLAAT",
        "target": "DE AKKOORDEN IN DE ZICHTBARE BARS"
      },
      "scaleStrip": {
        "title": "SCHAAL",
        "modeLabel": "Schaalmodus",
        "modes": {
          "off": "UIT",
          "key": "SLEUTEL",
          "chords": "Akkoorden"
        },
        "keyField": "SLEUTEL",
        "keyAriaLabel": "Schaal sleutel",
        "homeField": "THUIS",
        "scaleField": "SCHAAL",
        "typeAriaLabel": "Schaaltype",
        "autoOption": "AUTOMATISCH",
        "keyHint": "GESCHREVEN OPMERKINGEN KNIPPEREN BIJ HET AFSPELEN",
        "chordsHint": "ELK AKKOORD BEPAALT DE SCHAAL · GAPS GEBRUIK THUIS"
      },
      "chordRows": {
        "showNumerals": "Weergeven als Romeinse cijfers",
        "preview": "Voorbeeld",
        "tabHint": "Tab: volgend akkoord, Shift+Tab: vorig",
        "signature": "Maatsoort",
        "chord": "Akkoord",
        "menu": "Akkoordacties",
        "applyProgression": "Akkoordenschema toepassen...",
        "detect": "Akkoorden uit selectie detecteren",
        "transpose": "Akkoorden transponeren...",
        "clear": "Akkoorden wissen",
        "empty": "Nog geen akkoorden. Vraag de assistent om een akkoordenschema of kies er een.",
        "selectClip": "Selecteer eerst een MIDI- of audioclip.",
        "noTimeline": "Er is geen tijdlijn geopend.",
        "pickerMode": "Akkoordsoort",
        "triads": "Drieklanken",
        "sevenths": "Septiemakkoorden",
        "symbol": "Akkoordsymbool",
        "semitones": "Halve tonen",
        "transposeApply": "Transponeren",
        "target": "HET AKKOORDENSPOOR"
      }
    }
  },
  "i18n-next98": {
    "envelope": {
      "title": "ENV",
      "note": "FILTER ADVERTENTIE · AMP ADSR",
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
      "title": "ONDER",
      "shape": "VORM",
      "octave": "OKT"
    }
  },
  "i18n-next107": {
    "drum": {
      "ampEnv": {
        "title": "AMP ENV",
        "note": "AHD · ÉÉN SCHOT"
      },
      "devicePages": "DR-1-pagina's",
      "tabs": {
        "edit": "BEWERK",
        "padFx": "PADFX",
        "groupFx": "GROEP FX"
      },
      "noise": {
        "title": "GELUID/RING"
      },
      "oscillator": {
        "title": "OSC"
      },
      "pad": {
        "title": "PAD"
      },
      "pitchEnv": {
        "title": "STAANPLAATS OMGEVING"
      },
      "position": "POS",
      "sample": {
        "title": "VOORBEELD"
      },
      "fx": {
        "allPads": "ALLE 16 PADS"
      },
      "kitBrowser": {
        "title": "DR-1-kits",
        "glyphLegend": "trap · snare · hoed · toms",
        "audioOff": "Start de tijdlijnaudio om kits te horen.",
        "timelinePlaying": "De tijdlijn speelt de kit af.",
        "auditionPlaying": "Op select wordt een groove van één maat afgespeeld.",
        "playPads": "Bespeel de pads om kits te horen.",
        "kick": "SCHOP",
        "snare": "SNARE",
        "hat": "HOED",
        "toms": "TOMS",
        "kickDecay": "Schop verval",
        "snareDecay": "Snare verval",
        "hatDecay": "Hoed verval",
        "tempo": "Tempo"
      },
      "padPatchBrowser": {
        "title": "DR-1-padpatches",
        "glyphLegend": "toonhoogte · versterker · filter · bron",
        "audioOff": "Start de tijdlijnaudio om patches te horen.",
        "timelinePlaying": "De tijdlijn speelt de pad af.",
        "auditionPlaying": "Er worden drie hits van de geselecteerde pad afgespeeld op select.",
        "playPad": "Bespeel de pad om patches te horen.",
        "pitch": "STAANPLAATS",
        "amp": "AMP",
        "filter": "FILTER",
        "source": "BRON",
        "pitchEnv": "Staanplaats omgeving",
        "ampDecay": "Versterker verval",
        "oscSample": "Osc / voorbeeld",
        "noiseRing": "Lawaai / beltoon",
        "off": "uit"
      }
    }
  },
  "i18n-next112-timeline": {
    "tracks": {
      "emptyHint": "Sleep media vanuit de bibliotheek hierheen of voeg een nummer toe om te starten."
    },
    "preview": {
      "failureSummary": "Tijdlijnvoorbeeld mislukt",
      "retry": "Voorbeeld opnieuw proberen",
      "automaticRecoveryFailed": "Automatisch herstel mislukt. Je tijdlijn is ongewijzigd.",
      "restarting": "Voorbeeld opnieuw starten…",
      "videoFailure": "Het videovoorbeeld is gestopt met decoderen. Controleer of de bronvideo beschikbaar en afspeelbaar is.",
      "mediaFailure": "Voorbeeldmedia kunnen niet worden geladen. Controleer uw verbinding en het bronmiddel.",
      "rendererFailure": "De preview-renderer werkt niet meer. Probeer het voorbeeld opnieuw of laad dit tabblad opnieuw.",
      "stale": "muf",
      "bakeUnplayable": "bak onspeelbaar - live 3D",
      "generating": "genereren…",
      "renderingUnavailable": "Voorbeeldweergave niet beschikbaar",
      "noMediaAt": "Geen media op {{seconds}}s"
    }
  },
  "i18n-next116": {
    "fableSynth": {
      "tabs": {
        "edit": "BEWERK",
        "fxChain": "FX-KETEN"
      },
      "pages": "{{device}} pagina's",
      "controls": {
        "noise": "Lawaai"
      },
      "wavetableEditor": {
        "title": "WAVETABLE → {{oscillator}}"
      },
      "bass": {
        "lfo": "LFO",
        "lfoNote": "→ CUTOFF · BAR-VERGRENDELD",
        "accentSlide": "ACCENT · DIA",
        "accentHint": "SNELHEID ≥ ACC VEL = ACCENT · OVERLAP = SLIDE"
      },
      "effects": {
        "drive": "Rijd",
        "chorus": "Koor"
      },
      "actions": {
        "ok": "Oké"
      },
      "presetBrowser": {
        "title": "WT-1-voorinstellingen"
      }
    }
  },
  "i18n-next119": {
    "trackLane": {
      "addText": "Voeg tekst toe",
      "addMidiClip": "MIDI-clip toevoegen",
      "addGeneratedClipHere": "Voeg hier de gegenereerde clip toe...",
      "closeGap": "Gat dichten",
      "addBlockoutSet": "Blockout-set toevoegen",
      "addBlockoutSetFailed": "Kan de blockout-set niet toevoegen: {{error}}"
    }
  },
  "transformWithWorkflow": {
    "open": "Transformeer met workflow…"
  },
  "timelineAutomation": {
    "groups": {
      "mixer": "Menger",
      "clips": "Clips op dit nummer"
    },
    "params": {
      "volume": "Volume",
      "pan": "Pan",
      "opacity": "Dekking",
      "scale": "Schaal",
      "positionX": "Positie X",
      "positionY": "Positie Y",
      "rotation": "Rotatie",
      "brightness": "Helderheid",
      "contrast": "Contrasterend",
      "saturation": "Verzadiging",
      "hue": "Tint",
      "blur": "Vervagen"
    },
    "showLanes": "Toon automatiseringsbanen",
    "hideLanes": "Automatiseringsbanen verbergen",
    "addLane": "Automatiseer een parameter",
    "turnOff": "Schakel rijstrook uit",
    "turnOn": "Schakel rijstrook in",
    "removeLane": "Rijstrook verwijderen",
    "missingTarget": "Apparaat verwijderd",
    "laneLabel": "Automatiseringsbaan: {{name}}",
    "deletePoint": "Punt verwijderen",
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
      "extendUp": "Selectie naar boven uitbreiden",
      "extendDown": "Selectie naar beneden uitbreiden"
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
      "moreOptions": "Voorbeeldopties",
      "stepFrameHint": "←/→ per frame",
      "volume": "Volume"
    },
    "toolbar": {
      "moreTools": "Meer gereedschappen",
      "view": "Weergave",
      "barsRuler": "Matenliniaal",
      "trackHeight": "Spoorhoogte"
    },
    "trackHeader": {
      "moreActions": "Spooracties",
      "targetTrack": "Doelspoor",
      "syncLock": "Synchronisatievergrendeling",
      "effectsChain": "Effectketen",
      "automation": "Automatisering"
    }
  }
};
