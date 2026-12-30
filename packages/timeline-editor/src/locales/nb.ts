export default {
  "common": {
    "save": "Lagre",
    "cancel": "Avbryt"
  },
  "batch2_25": {
    "common": {
      "apply": "Søk"
    },
    "audioGain": {
      "title": "Lydforsterkning",
      "change": "Endre",
      "setGainTo": "Sett gain til",
      "adjustGainBy": "Juster forsterkning med",
      "gain": "Gevinst",
      "rangeError": "Angi en verdi fra {{min}} til {{max}} dB.",
      "noAudio": "Ingen av de valgte klippene har lyd.",
      "appliesToOne": "Gjelder det valgte klippet.",
      "appliesToMany_one": "Gjelder {{count}} klipp med lyd.",
      "appliesToMany_other": "Gjelder {{count}} klipp med lyd."
    },
    "pasteAttributes": {
      "title": "Lim inn attributter",
      "confirm": "Lim inn",
      "from": "Fra \"{{name}}\"",
      "empty": "Det kopierte klippet har ingenting disse klippene tåler.",
      "groups": {
        "motion": "Bevegelse (posisjon, skala, rotasjon, beskjæring, hjørner)",
        "opacity": "Opasitet og blandingsmodus",
        "effects": "Videoeffekter",
        "animations": "Animasjoner og keyframes",
        "speed": "Hastighet",
        "volume": "Volum",
        "audioEffects": "Lydeffekter"
      }
    },
    "speedDuration": {
      "title": "Klipphastighet / varighet",
      "speed": "Hastighet",
      "duration": "Varighet",
      "rangeError": "{{min}}–{{max}}%",
      "ripple": "Ripple-redigering, skiftende etterfølgende klipp",
      "multipleClips_one": "Alle {{count}} klipp tar denne hastigheten. Varighet følger klippets egen lengde.",
      "multipleClips_other": "Alle {{count}}-klipp tar denne hastigheten. Varighet følger hvert klipps egen lengde."
    }
  },
  "batch2_26": {
    "daw": {
      "dock": {
        "noClipOpen": "Ingen klipp åpen",
        "noClipOpenDescription": "Dobbeltklikk på et MIDI-klipp for å redigere notatene her.",
        "editSelectedClip": "Rediger det valgte klippet",
        "mixer": "Mikser",
        "devices": "Enheter",
        "pianoRoll": "Pianorull",
        "harmony": "Harmoni",
        "ariaLabel": "DAW dock",
        "dock": "Dock"
      },
      "mixer": {
        "title": "Mikser",
        "channels": "Kanaler",
        "emptyTitle": "Ingen lyd- eller MIDI-spor",
        "emptyDescription": "Legg til et lyd- eller MIDI-spor for å mikse det her.",
        "levelEdit": "{{channel}} nivå {{level}}, rediger",
        "levelDb": "{{channel}} nivå i dB",
        "channelAriaLabel": "{{channel}} kanal",
        "openInstrument": "Åpne {{instrument}}",
        "openTrackInstrument": "Åpne {{channel}} instrument, {{instrument}}",
        "stereoOut": "Stereo ute",
        "pan": "{{channel}} pan",
        "unmuteChannel": "Slå på lyden {{channel}}",
        "muteChannel": "Demp {{channel}}",
        "unsolo": "Unsolo",
        "solo": "Solo",
        "unsoloChannel": "Unsolo {{channel}}",
        "soloChannel": "Solo {{channel}}"
      },
      "transport": {
        "masterLevel": "Masternivå",
        "toolbar": "Transport",
        "returnToStart": "Gå tilbake til start",
        "pause": "Pause",
        "play": "Spill",
        "stopAndReturn": "Stopp og gå tilbake til start",
        "stop": "Stopp",
        "loopOn": "Loop on: spiller inn til ut-området",
        "loopOff": "Sløyfe utvalget eller søylene på skjermen",
        "loop": "Løkke",
        "metronomeOn": "Metronom på",
        "metronomeOff": "Metronomen er av",
        "metronome": "Metronom",
        "position": "Posisjon",
        "barsBeatsTicks": "Barer, beats og tikker",
        "timecode": "Tidskode",
        "tempoBpm": "Tempo i BPM",
        "timeSignature": "Tidssignatur",
        "unmute": "Slå på lyden",
        "mute": "Demp",
        "volume": "Volum",
        "master": "Mester"
      },
      "effects": {
        "noEditor": "Denne effekten har ingen redaktør ennå.",
        "add": "Legg til en effekt"
      },
      "devices": {
        "loading": "Laster {{label}}",
        "channel": "Kanal",
        "audio": "Lyd",
        "noChannelSelected": "Ingen kanal er valgt",
        "noChannelSelectedDescription": "Velg et lyd- eller MIDI-spor, eller masteren, for å se enhetene.",
        "deviceChain": "Enhetskjede"
      }
    }
  },
  "batch2_27": {
    "panels": {
      "daw": "DAW",
      "program": "Program",
      "source": "Kilde",
      "timeline": "Tidslinje",
      "script": "Manus",
      "inspector": "Inspektør",
      "shot": "Skutt",
      "instruments": "Instrumenter",
      "assistant": "Assistent",
      "history": "Historie",
      "code": "Kode",
      "storyboard": "Storyboard",
      "effectControls": "Effektkontroller",
      "motion": "Bevegelse",
      "color": "Farge",
      "ai": "KI"
    },
    "unavailable": {
      "tracks": "DAW-modus har sin egen sporvisning. Slå den av (Alt+M) for å åpne tidslinjepanelet.",
      "source": "Velg en ressurs i Assets for å åpne den i Kilde.",
      "shot": "Velg et opptaksklipp for å åpne opptakspanelet.",
      "instruments": "Legg til et MIDI-spor for å bruke instrumenter.",
      "code": "Denne tidslinjen har ingen kode.",
      "transcript": "Denne tidslinjen har ikke noe skript.",
      "generic": "{{panel}}-panelet har ingenting å vise ennå."
    }
  },
  "i18n-cont-inspector-02": {
    "keyframes": {
      "properties": {
        "opacity": "Opasitet",
        "position": "Posisjon",
        "scale": "Skala",
        "rotation": "Rotasjon",
        "orbit": "Bane",
        "fieldOfView": "Synsfelt",
        "zoom": "Zoom",
        "cameraPosition": "Posisjon",
        "cameraTarget": "Mål",
        "cameraLens": "Objektiv",
        "cameraRoll": "Rulling"
      },
      "inputs": {
        "opacity": "Opasitet",
        "positionX": "Posisjon X",
        "positionY": "Posisjon Y",
        "scaleX": "Skala X",
        "scaleY": "Skala Y",
        "rotationDegrees": "Rotasjon i grader",
        "cameraAzimuth": "Kameraasimut",
        "cameraElevation": "Kamerahøyde",
        "cameraFieldOfView": "Kameraets synsfelt",
        "cameraZoom": "Kamerazoom",
        "cameraPositionX": "Kameraposisjon X",
        "cameraPositionY": "Kameraposisjon Y",
        "cameraPositionZ": "Kameraposisjon Z",
        "cameraTargetX": "Kameramål X",
        "cameraTargetY": "Kameramål Y",
        "cameraTargetZ": "Kameramål Z",
        "cameraLens": "Kameraobjektiv i millimeter",
        "cameraRoll": "Kamerarulling i grader"
      },
      "easing": {
        "linear": "Lineær",
        "easeIn": "Slapp av",
        "easeOut": "Slapp av",
        "easeInOut": "Lett inn og ut",
        "hold": "Hold"
      },
      "laneLabel": "{{property}} nøkkelbilder",
      "keyframeAt": "{{property}} nøkkelbilde ved {{time}}",
      "keyframeTooltip": "Dra for å retime. Høyreklikk for å lette eller slette.",
      "keyframeMenuLabel": "{{property}} nøkkelbildealternativer",
      "deleteKeyframe": "Slett nøkkelbilde",
      "movePlayheadToAnimate": "Flytt spillehodet over klippet for å animere",
      "stopAnimatingTooltip": "Slutt å animere {{property}}",
      "animateTooltip": "Animer {{property}}",
      "stopAnimatingLabel": "Slutt å animere {{property}}",
      "animateLabel": "Animer {{property}}",
      "previousKeyframe": "Forrige keyframe",
      "deleteAtPlayhead": "Slett nøkkelbilde ved spillehode",
      "addAtPlayhead": "Legg til nøkkelbilde ved spillehodet",
      "deletePropertyKeyframe": "Slett {{property}} nøkkelbilde",
      "addPropertyKeyframe": "Legg til {{property}} keyframe",
      "nextKeyframe": "Neste nøkkelbilde"
    }
  },
  "i18n-cont-music-09": {
    "effects": {
      "labels": {
        "gain": "Gevinst",
        "eq3": "3-bånds EQ",
        "filter": "Filter",
        "compressor": "Kompressor",
        "colorCorrection": "Farge",
        "videoBlur": "Uskarphet",
        "sharpen": "Skjerp",
        "vignette": "Vignett",
        "chromaKey": "Chroma key",
        "eq": "EQ",
        "ott": "OTT",
        "comp": "Kompressor",
        "drive": "Kjør",
        "lab": "Lab",
        "chorus": "Kor",
        "echo": "Tape ekko",
        "reverb": "Reverb",
        "limiter": "Limiter"
      },
      "parameters": {
        "gainDb": "Gevinst",
        "frequency": "Frekvens",
        "q": "Q",
        "attackMs": "Angrep",
        "releaseMs": "Slipp",
        "kneeDb": "Kne",
        "brightness": "Lysstyrke",
        "contrast": "Kontrast",
        "saturation": "Metning",
        "hue": "Hue",
        "temperature": "Temperatur",
        "tint": "Farge",
        "shadows": "Skygger",
        "highlights": "Høydepunkter",
        "radius": "Radius",
        "amount": "Beløp",
        "threshold": "Terskel",
        "intensity": "Intensitet",
        "softness": "Mykhet",
        "tolerance": "Toleranse",
        "spill": "Søl",
        "thresholdDb": "Terskel"
      },
      "mode": "Modus",
      "filter": {
        "lowPass": "Lavpass",
        "highPass": "Høypass",
        "bandPass": "Band-pass"
      },
      "eq": {
        "band": "{{band}} band",
        "bands": {
          "low": "Lavt",
          "mid": "Midt",
          "high": "Høy"
        },
        "lowShelf": "Lav hylle",
        "midPeak": "Midt på topp",
        "highShelf": "Høy hylle",
        "curveHelp": "Dra håndtakene for å stille inn frekvens og forsterkning. Rull på midthåndtaket for å endre Q.",
        "curveHint": "Dra bånd · rull midt for Q"
      },
      "frequencyShort": "Frekv",
      "q": "Q",
      "compressor": {
        "ratio": "Forhold",
        "curveHelp": "Dra T for å angi terskel, R for å angi forhold. Rull på T for å endre knebredde.",
        "curveHint": "Dra T = terskel · R = forhold · rull T = kne"
      },
      "chromaKeyColor": "Nøkkelfarge",
      "reorderHelp": "Dra for å endre rekkefølgen, eller bruk Alt + piltastene",
      "reorder": "Omorganisere {{label}} effekt",
      "removeHelp": "Fjern effekten",
      "remove": "Fjern {{label}}-effekten",
      "fxChain": "FX-kjede",
      "dspChain": "DSP kjede",
      "add": "Legg til",
      "emptyPrefix": "Ingen effekter. Klikk",
      "emptySuffix": "å sette inn en."
    }
  },
  "i18n-next3": {
    "timeline": {
      "projectSettings": {
        "title": "Prosjektinnstillinger",
        "apply": "Søk",
        "canvasSize": "Lerretsstørrelse",
        "canvasPreset": "Forhåndsinnstilt lerret",
        "width": "Bredde",
        "height": "Høyde",
        "frameRate": "Bildefrekvens",
        "frameRatePreset": "Forhåndsinnstilt bildefrekvens",
        "tempo": "Tempo",
        "beatsPerBar": "Slag per bar",
        "beatUnit": "Slå enhet",
        "beatOneAt": "Slå en kl",
        "zeroOrMore": "0 eller mer",
        "custom": "Egendefinert …",
        "resolutions": {
          "1920x1080": "1080p — 1920 × 1080 (16:9)",
          "1280x720": "720p — 1280 × 720 (16:9)",
          "3840x2160": "4K UHD — 3840 × 2160 (16:9)",
          "1080x1920": "Vertikal – 1080 × 1920 (9:16)",
          "1080x1080": "Kvadrat – 1080 × 1080 (1:1)",
          "1080x1350": "Portrett – 1080 × 1350 (4:5)"
        },
        "parts_one": "Din {{count}}-del beholder de samme notene og spiller med den nye hastigheten. Klippet strekker seg rundt takt en. Bilde- og lydklipp blir der de er.",
        "parts_other": "Dine {{count}}-deler holder de samme notene og spiller med den nye hastigheten. Klippene strekker seg rundt beat one. Bilde- og lydklipp blir der de er.",
        "clips_one": "klippet",
        "clips_other": "klipp",
        "midiNote_one": "Din {{count}}-del beholder de samme notene og spiller med den nye hastigheten - klippet strekker seg rundt takt ett. Bilde- og lydklipp blir der de er.",
        "midiNote_other": "{{count}}-delene dine beholder de samme tonene og spiller med den nye hastigheten - klippene strekker seg rundt takt ett. Bilde- og lydklipp blir der de er.",
        "canvasHelp": "Gjelder forhåndsvisningen og den eksporterte videoen. Eksisterende klipp beholder sin egen kildeoppløsning og skaleres for å passe til lerretet."
      },
      "adaptFormat": {
        "trackUnavailable": "Spor et emne først for å bruke \"Følg valgt objekt.\"",
        "smartUnavailable": "Smart reframe trenger et gjeldende emnespor eller forfatterinnramming for hvert visuelle klipp. Bruk Center til disse signalene eksisterer.",
        "title": "Tilpass format",
        "createPlural_one": "Skap tilpasning",
        "createPlural_other": "Lag tilpasninger",
        "createSingular": "Skap tilpasning",
        "original": "Original",
        "targetFormats": "Målformater",
        "strategy": "Strategi",
        "center": "Senter",
        "smartReframe": "Smart reframe",
        "followObject": "Følg det valgte objektet",
        "reframeSubject": "Reframe emnet",
        "safeMargin": "Sikker margin",
        "note": "Nye sekvenser deler kildemediet. Den opprinnelige redigeringen er ikke endret eller endret."
      },
      "history": {
        "saveTypes": {
          "manual": "Manuell",
          "autosave": "Auto",
          "restore": "Gjenopprett"
        },
        "restoreVersionLabel": "Gjenopprett versjon {{version}}",
        "deleteVersionLabel": "Slett versjon {{version}}",
        "restore": "Gjenopprett",
        "delete": "Slett",
        "saveAction": "lagre en versjon",
        "restoreAction": "gjenopprette den versjonen",
        "deleteAction": "slett den versjonen",
        "saving": "Lagrer …",
        "saveVersion": "Lagre versjon",
        "title": "Historie",
        "loading": "Laster versjoner",
        "loadError": "Kunne ikke laste inn versjoner",
        "loadErrorSummary": "Tidslinjeversjoner kunne ikke lastes inn",
        "emptyTitle": "Ingen versjoner ennå",
        "emptyDescription": "Lagre en versjon for å ta et øyeblikksbilde av sekvensen du kan komme tilbake til.",
        "saveDialogTitle": "Lagre en versjon",
        "nameLabel": "Navn (valgfritt)",
        "snapshotHelp": "Øyeblikksbilder av sekvensen slik den er akkurat nå.",
        "restoreQuestion": "Gjenopprette?",
        "restoreVersionQuestion": "Gjenopprette v{{version}}?",
        "restoreDescription": "Dette erstatter gjeldende spor, klipp og markører med det øyeblikksbildet.",
        "restoreHelp": "Et øyeblikksbilde av gjeldende tilstand lagres først, slik at du kan angre gjenopprettingen fra denne listen.",
        "deleteQuestion": "Vil du slette?",
        "deleteVersionQuestion": "Vil du slette v{{version}}?",
        "deleteWarning": "Denne handlingen kan ikke angres."
      },
      "tools": {
        "select": "Velg",
        "cut": "Kutt",
        "ripple": {
          "label": "Ripple-redigering",
          "description": "Dra en kant. Senere klipp følger så ingen åpning åpner seg"
        },
        "rippleDescription": "Trimmer og sletter lukker gapet",
        "dropMode": "Slipp-modus",
        "overwrite": "Overskriv",
        "overwriteDescription": "En dråpe erstatter det den dekker",
        "insert": "Sett inn",
        "insertDescription": "En dråpe skyver senere klipp til høyre (eller Ctrl+dra i hvilken som helst modus)",
        "overlap": "Overlapp",
        "overlapDescription": "En dråpe stabler og kryssfades",
        "snap": "Snap",
        "snapDescription": "Hold nede Alt mens du drar for å omgå",
        "bars": "Barer",
        "barsDescription": "Linjalen teller takter og slag, ikke sekunder",
        "gridDivision": "Rutenettinndeling",
        "linked": "Koblet",
        "linkedDescription": "Video og lyd beveger seg sammen",
        "follow": "Følg",
        "followDescription": "Sporene ruller for å holde avspillingshodet synlig under avspilling",
        "trackSelect": {
          "label": "Velg spor",
          "description": "Klikk for å velge hvert klipp derfra. Shift: bare det sporet"
        },
        "trackSelectBackward": {
          "label": "Velg spor bakover",
          "description": "Klikk for å velge hvert klipp frem til der. Shift: bare det sporet"
        },
        "roll": {
          "label": "Rullende redigering",
          "description": "Dra et kutt. Klippet over det gir opp hva denne vinner"
        },
        "rateStretch": {
          "label": "Vurder strekning",
          "description": "Dra en kant. Klippets hastighet endres for å fylle den nye lengden"
        },
        "slip": {
          "label": "Slip",
          "description": "Dra et klipp for å endre hvilken del av kilden som spilles av"
        },
        "slide": {
          "label": "Skyv",
          "description": "Dra et klipp langs sporet. Klipsene på hver side trim følger"
        },
        "hand": {
          "label": "Hånd",
          "description": "Dra for å bla gjennom tidslinjen"
        },
        "zoom": {
          "label": "Zoom",
          "description": "Klikk for å zoome inn på det punktet. Alt-klikk zoomer ut"
        }
      }
    }
  },
  "i18n-next6": {
    "common": {
      "back": "Tilbake",
      "cancel": "Avbryt",
      "delete": "Slett",
      "save": "Lagre",
      "search": "Søk"
    },
    "preview": {
      "autoQuality": "Auto ({{quality}})",
      "exitFullscreen": "Avslutt fullskjerm",
      "framesPerSecond_one": "{{count}} fps",
      "framesPerSecond_other": "{{count}} fps",
      "full": "Full",
      "fullscreen": "Fullskjerm",
      "half": "Halvparten",
      "goToStart": "Gå til start",
      "goToEnd": "Gå til slutten",
      "loop": "Løkke",
      "loopOnDescription": "Loop on: avspilling gjentar inn til ut-området",
      "loopPlayback": "Løkkeavspilling",
      "mute": "Demp",
      "nextClipBoundary": "Neste klippgrense",
      "pause": "Pause",
      "play": "Spill",
      "previewArea": "Forhåndsvisningsområde",
      "previewQuality": "Forhåndsvisningskvalitet",
      "previousClipBoundary": "Forrige klippgrense",
      "quarter": "Kvartal",
      "scrubTimeline": "Skrubbe tidslinje",
      "showMatte": "Vis matt",
      "showSubjectMatte": "Vis det valgte klippets motiv i stedet for rammen",
      "stepBackOneFrame": "Gå tilbake én ramme",
      "stepForwardOneFrame": "Gå en ramme frem",
      "stop": "Stopp",
      "stopAndReturnToStart": "Stopp og gå tilbake til start",
      "transport": "Transport",
      "unmute": "Slå på lyden",
      "volume": "Volum"
    },
    "trackHeader": {
      "clickToRename": "Klikk for å gi nytt navn",
      "deleteTrack": "Slett spor",
      "deleteTrackQuestion": "Vil du slette sporet?",
      "dragToReorder": "Dra for å omorganisere sporet",
      "duplicateTrack": "Duplikat spor",
      "editInstrument": "Rediger instrument",
      "effectsChainEmpty": "Effektkjede (tom)",
      "effectsChain_one": "Effektkjede ({{count}} effekt)",
      "effectsChain_other": "Effektkjede ({{count}} effekter)",
      "hideEffectsChain": "Skjul effektkjede",
      "hideTrack": "Skjul spor",
      "insertTrackAbove": "Sett inn {{type}} spor ovenfor",
      "insertTrackBelow": "Sett inn {{type}} spor nedenfor",
      "instrumentFor": "Instrument for {{name}}",
      "presetFor": "Forhåndsinnstilt for {{name}}",
      "lockTrack": "Lås spor",
      "moveToFolder": "Flytt til {{name}}",
      "mute": "Demp",
      "newFolderWithTrack": "Ny mappe med dette sporet",
      "notTargetedDescription": "Ikke målrettet: redigeringer ved spillehodet og lim inn hopp over dette sporet. Klikk for å målrette.",
      "removeFromFolder": "Fjern fra mappen",
      "rename": "Gi nytt navn",
      "reorderTrack": "Ombestill {{name}}",
      "resizeTrackHeight": "Endre størrelse på sporhøyde",
      "showEffectsChain": "Vis effektkjede",
      "showTrack": "Vis spor",
      "solo": "Solo",
      "syncLockOffDescription": "Synkroniseringslås av: krusninger på andre spor lar denne være på plass. Klikk for å slå på.",
      "syncLockOnDescription": "Synkroniseringslås på: krusninger på andre spor flytter denne. Klikk for å slå av.",
      "targetTrack": "Mål {{type}} spor {{index}}",
      "targetedDescription": "Målrettet: redigeringer på spillehodet, kilderedigeringer og lim inn bruker dette sporet. Klikk for å fjerne målrettingen.",
      "trackAndClipsDeleted": "Spor \"{{name}}\" og alle klippene blir slettet.",
      "trackName": "Spornavn: {{name}}",
      "trackTypeIndex": "{{type}} spor {{index}}",
      "turnSyncLockOff": "Slå av synkroniseringslås",
      "turnSyncLockOn": "Slå på synkroniseringslås",
      "typeIndex": "{{type}} {{index}}",
      "unlockToDelete": "Lås opp sporet \"{{name}}\" og dets klipp for å slette det",
      "unlockTrack": "Lås opp spor",
      "unmute": "Slå på lyden",
      "unsolo": "Unsolo"
    }
  },
  "i18n-next15": {
    "wavetable": {
      "decoding": "Dekoder …",
      "decodeFailed": "Dekoding mislyktes: {{error}}",
      "audioMetadata": "{{duration}} s · {{sampleRate}} Hz · {{samples}} prøver",
      "maxFrames_one": "Maksimal {{count}} ramme",
      "maxFrames_other": "Maksimalt {{count}} rammer",
      "close": "Lukk",
      "drawTab": "Tegn",
      "importAudio": "Importer lyd",
      "name": "Navn",
      "readOnlyHint": "Skrivebeskyttet (fabrikk). Dupliser for å redigere.",
      "drawHint": "Dra for å tegne den valgte rammen. POS forvandles gjennom rammer på spill.",
      "seed": "Frø",
      "sine": "Sinus",
      "saw": "Sag",
      "square": "Square",
      "triangle": "Trekant",
      "pen": "Penn",
      "smooth": "Glatt",
      "snap": "Snap",
      "clear": "Klart",
      "updateTable": "Oppdater tabellen",
      "createTable": "Lag tabell",
      "file": "Fil",
      "singleCycle": "Enkel syklus",
      "autoDetect": "Automatisk gjenkjenning",
      "fixedLength": "Fast lengde",
      "cycle": "Syklus",
      "samplesPerFrame": "prøver / ramme",
      "loadAudioToBegin": "Last inn en lydfil for å begynne",
      "audioModeHelp": "Enkelt syklus: hele klippet = 1 ramme. Auto-detect: estimer tonehøyde, skive per syklus. Fast lengde: skjær hver N prøver. Opptil {{count}} rammer.",
      "loadFrames": "Laste rammer →",
      "previousPreset": "Forrige forhåndsinnstilling",
      "presetName": "Forhåndsinnstilt navn",
      "preset": "Forhåndsinnstilt",
      "custom": "Egendefinert",
      "factory": "Fabrikk",
      "user": "Bruker",
      "unsavedChanges": "Ulagrede endringer",
      "nextPreset": "Neste forhåndsinnstilling",
      "browse": "Bla gjennom",
      "save": "Lagre",
      "scope": "Omfang",
      "spectrum": "Spektrum",
      "midi": "MIDI",
      "voices_one": "Stemme",
      "voices_other": "Stemmer",
      "eqLabel": "Fire-bånds parametrisk equalizer",
      "fourBand": "4 band",
      "bypass": "Bypass",
      "autoEqTitle": "Auto-EQ: match spekteret til en referanse",
      "selectEqBand": "Velg EQ-bånd",
      "selectEqBandNumber": "Velg EQ-bånd {{count}}",
      "eqResponseLabel": "EQ-respons. Dra noder for å angi frekvens og forsterkning.",
      "eqCorrectionTitle": "Korreksjon som vil samsvare nøyaktig med referansen",
      "bypassedSuffix": ", forbigått",
      "eqBandDetails": "EQ-bånd {{count}}, {{frequency}}, {{gain}}, Q {{q}}{{state}}",
      "eqBandInstructions": "Bånd {{count}}: dra frekvens / forsterkning · rull Q · Shift for fin · dobbeltklikk for å tilbakestille",
      "enableEqBand": "Aktiver EQ-bånd {{count}}",
      "bandNumber": "Band {{count}}",
      "lowShelf": "Lav hylle",
      "bell": "Bell",
      "highShelf": "Høy hylle",
      "resetSelectedBand": "Tilbakestill valgt bånd",
      "reset": "Tilbakestill"
    },
    "progressionBrowser": {
      "label": "Nettleser for akkordprogresjon",
      "title": "Akkordprogresjoner",
      "inKey": "i {{key}}",
      "keyLabel": "Nøkkel",
      "searchLabel": "Søk etter akkordprogresjoner",
      "searchPlaceholder": "Søk stemning, tall eller akkord",
      "random": "Tilfeldig",
      "done": "Ferdig",
      "familyLabel": "Progresjonsfamilie",
      "all": "Alle",
      "listLabel": "Akkordprogresjoner",
      "barCount_one": "{{count}} bar",
      "barCount_other": "{{count}} stolper",
      "chordCount_one": "{{count}} akkord",
      "chordCount_other": "{{count}} akkorder",
      "noMatches": "Ingen progresjonskamper.",
      "footer": "Klikk for å laste · ↑ ↓ gå gjennom listen · Lasting erstatter {{target}} · Enter / Esc lukkes"
    }
  },
  "i18n-next20": {
    "chordEditor": {
      "selected": "VALGT",
      "root": "ROT",
      "type": "TYPE",
      "previousInversion": "Forrige inversjon",
      "inversion_one": "INV {{count}}",
      "inversion_other": "INV {{count}}",
      "nextInversion": "Neste inversjon",
      "delete": "SLETT"
    },
    "bassPatchBrowser": {
      "title": "BL-1-lapper",
      "glyphLegend": "bølge · filter · env · lfo",
      "timelineAuditionHint": "Tidslinjen spiller oppdateringen.",
      "shortAuditionHint": "En kort basslinje spiller på utvalg.",
      "keysAuditionHint": "Spill på tangentene for å høre patcher.",
      "wave": "Bølge",
      "filter": "Filter",
      "env": "ENV",
      "lfo": "LFO",
      "reso": "Reso",
      "sustain": "Oppretthold",
      "lfoDepth": "LFO dybde",
      "off": "av",
      "envelope": "A/D/R"
    },
    "kitMixPanel": {
      "label": "Sett automiks",
      "title": "KIT MIX",
      "listening": "LYTTING {{percent}}%",
      "error": "FEIL {{before}} → {{after}} dB",
      "needsTwoPads": "TRENGER TO LYDEPLASSER",
      "playThenLearn": "SPILL SETTET, SÅ LÆR",
      "reference": "Referanse til settblanding",
      "amountTitle": "Hvor mye av det monterte nivået beveger seg for å bruke",
      "amount": "Mengde settblanding",
      "stop": "STOPP",
      "relearn": "LÆR PÅ NYTT",
      "learn": "LÆR",
      "apply": "SØK",
      "undo": "ANGRE",
      "spectrumLabel": "Sett spektrum mot referansen",
      "padMovesLabel": "Padnivå beveger seg",
      "kitEnergy": "{{percent}}% av settets energi",
      "hold": "HOLD"
    }
  },
  "i18n-next24": {
    "presetBrowser": {
      "mode": {
        "kept": "BEHOLDT",
        "audition": "AUDITION",
        "variant": "VARIANT",
        "bKept": "B · BEHOLDT"
      },
      "dialogLabel": "Forhåndsinnstilt nettleser",
      "search": "Søk",
      "searchPresets": "Søk på forhåndsinnstillinger",
      "role": "Rolle",
      "character": "Karakter",
      "collection": "Samling",
      "favorites": "favoritter",
      "user": "bruker",
      "itemCount": "{{visible}} av {{total}}",
      "noMatches": "Ingenting samsvarer med disse filtrene. Fjern en brikke for å se mer.",
      "removeFavorite": "Fjern {{name}} fra favoritter",
      "addFavorite": "Legg {{name}} til favoritter",
      "untagged": "umerket",
      "keep": "BEHOLD",
      "revert": "TILBAKE",
      "vary": "VARIERE",
      "phrase": "setning",
      "close": "LUKK",
      "trackDeviceStarting": "Sporenheten starter.",
      "auditionPhraseOnSelect": "En kort setning spiller på utvalgte.",
      "playKeysToHear": "Spill på tastene for å høre forhåndsinnstillinger.",
      "wave": "Bølge",
      "filter": "Filter",
      "off": "av",
      "resonance": "Reso",
      "sustain": "Oppretthold",
      "lfoDepth": "LFO dybde"
    },
    "wavetable": {
      "library": "BIBLIOTEK",
      "tableCount_one": "{{count}} TABELL",
      "tableCount_other": "{{count}} TABELLER",
      "new": "NYTT",
      "searchTables": "søketabeller",
      "factory": "FABRIKK",
      "user": "BRUKER",
      "duplicate": "duplikat",
      "rename": "endre navn",
      "delete": "slette"
    },
    "reverb": {
      "return": "{{source}} RETUR",
      "liveTail": "LIVE HALE",
      "stereoLevel": "STEREO NIVÅ",
      "history": "3 s HISTORIE",
      "stereoCorrelationStatus": "Stereokorrelasjon {{status}}",
      "unavailableInSilence": "utilgjengelig i stillhet",
      "visualDescription": "{{source}} {{state}}. Venstre retur {{left}}, høyre retur {{right}}. Stereokorrelasjon {{correlation}}.",
      "active": "aktive",
      "off": "av",
      "bypassed": "forbigått",
      "visualStereoReverb": "Visuell stereoreverb{{context}}",
      "contextSuffix": ", {{context}}",
      "title": "REVERB",
      "padSend": "PAD SEND",
      "sendOff": "SEND AV",
      "stereo": "STEREO",
      "bypass": "OMGANG",
      "stereoReverbTail": "Stereo reverb hale",
      "leftReturn": "L RETUR",
      "rightReturn": "R RETUR",
      "stereoCorrelation": "Stereokorrelasjon",
      "correlationTooltip": "Våt L/R-korrelasjon: +1 er mono, 0 er dekorrelatert, −1 er motsatt polaritet",
      "correlation": "KORELLASJON",
      "sharedBusNote": "DELT BUSSRETUR · KONTROLLER GJELDER FOR DENNE PAD"
    }
  },
  "timeline": {
    "timecode": {
      "currentTime": "Gjeldende tid",
      "editAria": "{{label}}. Klikk for å skrive inn et tidspunkt eller en forskyvning",
      "editTitle": "Klikk for å skrive inn en tidskode, eller +/- rammer for å flytte"
    }
  },
  "i18n-next44-fablesynth-controls": {
    "controlMenu": {
      "actions": "Kontroller handlinger",
      "setModulationSource": "Still inn modulasjonskilde",
      "routePolarity": "Rutepolaritet",
      "bipolar": "bipolar",
      "remove": "Fjern {{route}}"
    },
    "deviceTabs": {
      "pages": "{{device}} sider",
      "edit": "EDIT",
      "fx": "FX-KJEDE",
      "lab": "LAB",
      "padFx": "PAD FX",
      "groupFx": "GROUP FX"
    },
    "knob": {
      "control": "{{label}} kontroll"
    },
    "modSourceChip": {
      "dragToControl": "Dra {{source}} til en kontroll"
    },
    "powerButton": {
      "power": "Kraft"
    },
    "stepper": {
      "previous": "Forrige",
      "next": "Neste"
    },
    "vSlider": {
      "wavetablePosition": "Waveable posisjon",
      "position": "POS"
    },
    "dynamics": {
      "low": "LAVT",
      "mid": "MID",
      "high": "HØY",
      "active": "aktive",
      "bypassed": "forbigått",
      "ottAria": "OTT {{state}}. Lav, middels, høy våtforsterkning: {{gains}} dB.",
      "compressorAria": "Kompressor {{state}}. Inngang {{input}}, utgang {{output}} dBFS. Forsterkningsreduksjon {{reduction}} dB.",
      "audioActivity": "{{kind}} lydaktivitet",
      "input": "INN",
      "output": "UT",
      "auto": "AUTO",
      "autoCompensation": "Målt automatisk nivåkompensasjon",
      "gainReduction": "Gevinstreduksjon før automatisk kompensasjon"
    },
    "autoComp": {
      "listening": "LYTTING {{percent}}%",
      "fitStatus": "{{threshold}} dB · {{ratio}}:1 · {{attack}}/{{release}} ms · ≈{{gainReduction}} dB GR{{bpm}}{{estimate}}{{tooQuiet}}",
      "estimate": "EST",
      "tooQuiet": "FOR STILLE FOR DENNE STILEN",
      "playThenLearn": "SPILL, SÅ LÆR",
      "style": "Auto-komp stil",
      "depthHelp": "Skalerer stilens gevinstreduksjon",
      "depth": "Autokomp dybde",
      "histogram": "Inngangsnivåhistogram, terskel {{threshold}} dB",
      "stop": "STOPP",
      "relearn": "LÆR PÅ NYTT",
      "learn": "LÆR",
      "apply": "SØK",
      "undo": "ANGRE",
      "styles": {
        "glue": "LIM",
        "glueHint": "Skånsom busssammenheng, transienter passerer",
        "punch": "PUNCH",
        "punchHint": "Sakte angrep slipper treffet gjennom, rask restitusjon",
        "level": "NIVÅ",
        "levelHint": "Jevn ut en del som hopper mellom høyt og stille",
        "peaks": "TOPPER",
        "peaksHint": "Får bare de høyeste treffene",
        "squash": "SQUASH",
        "squashHint": "Tett, tydelig pumping"
      }
    },
    "autoEq": {
      "noSignalTap": "INGEN SIGNAL TAPP",
      "listening": "LYTTING {{percent}}%",
      "moves": "{{change}} dB BEVEGELSER",
      "playThenLearn": "SPILL, SÅ LÆR",
      "reference": "Auto-EQ-referanse",
      "amountHelp": "Hvor mye av den målte forskjellen som skal korrigeres",
      "amount": "Auto-EQ beløp",
      "stop": "STOPP",
      "relearn": "LÆR PÅ NYTT",
      "learn": "LÆR",
      "apply": "SØK",
      "undo": "ANGRE",
      "references": {
        "mix": "MIX · MODERNE",
        "mixHint": "Balansert kølle/elektronisk mastertilt",
        "warm": "MIX · VARM",
        "warmHint": "Mørkere topp, fyldigere nedre del",
        "bright": "MIX · LYS",
        "brightHint": "Fremover tilstedeværelse og luft",
        "dub": "MIX · DUB",
        "dubHint": "Dyp sub, myk og mørk topp",
        "pink": "FLAT · ROSA",
        "pinkHint": "Lik energi per oktav",
        "drums": "DEL · TROMMER",
        "drumsHint": "Sparkevekt, trange mider, åpen topp",
        "bass": "DEL · BASS",
        "bassHint": "Solid lav ende, liten topp",
        "lead": "DEL · LED",
        "leadHint": "Midtfokus, fri for bassen",
        "pad": "DEL · PAD",
        "padHint": "Myk og bred, lav ende tynnet"
      }
    },
    "chorus": {
      "title": "Kor",
      "stereo": "STEREO",
      "dry": "TØRR",
      "bypass": "OMGANG",
      "active": "aktive",
      "bypassed": "forbigått",
      "aria": "Kor {{state}}. Modulasjonsforhåndsvisning over to sekunder, ikke en live-måler. Rate {{rate}} Hz. Venstre forsinkelse 12 pluss eller minus {{left}} millisekunder; høyre forsinkelse 17 pluss eller minus {{right}} millisekunder. Bland {{mix}} prosent.",
      "modulation": "MODULERING",
      "delay": "FORSINKELSE"
    }
  },
  "i18n-next45-fablesynth-effects": {
    "common": {
      "active": "aktive",
      "bright": "lyse",
      "bypass": "OMGANG",
      "bypassed": "forbigått",
      "dark": "mørkt",
      "neutral": "nøytral",
      "remove": "fjerne"
    },
    "drive": {
      "ariaLabel": "Kjør",
      "chartAriaLabel": "{{type}} metning {{state}}, mengde {{amount}} prosent, blanding {{mix}} prosent. Tone {{tone}}. Overføringskurve og våt tonerespons.",
      "hardClipping": "Hard klipping",
      "saturation": "4× METNING",
      "saturationType": "Metningstype",
      "smoothClipping": "Glatt myk klipping",
      "tapeSaturation": "Avrundet tape-stil metning",
      "transferMix": "OVERFØRING / MIX",
      "wetTone": "VÅT TONE"
    },
    "dynamics": {
      "autoCompTitle": "Auto-komp: lær inn inngangsnivået og still inn kompressoren",
      "autoGainFootnote": "AUTO GAIN · GR FØR AUTO · ~3 s HISTORIE",
      "compressorAriaLabel": "Kompressor",
      "input": "INN",
      "keyedFootnote": "KEYED · INGEN AUTOGAIN · GR FRA NØKKEL",
      "levelGain": "NIVÅ / ± GAIN",
      "ottAriaLabel": "OTT multiband dynamikk",
      "ottFootnote": "120 Hz / 2,5 kHz · VÅT GAIN FØR AUTO · ±24 dB VISNING",
      "output": "UT",
      "sidechainOffline": "KUN SQ-4 - INGEN NØKKEL HER",
      "sidechain": "SIDEKJEDE",
      "sidechainSource": "Kompressor sidekjedekilde",
      "softKnee": "MYKT KNE",
      "threeBand": "3 BAND"
    },
    "envelope": {
      "pages": "{{title}} sider"
    },
    "filter": {
      "controls": "Filterkontroller",
      "power": "{{filter}} kraft",
      "title": "FILTRE"
    },
    "keyboard": {
      "legato": "legato",
      "legatoTitle": "LEGATO: en monotonebytte holder konvoluttene i gang; av trigger dem på nytt",
      "monoMode": "mono-modus",
      "octaveDown": "oktav ned",
      "octaveUp": "oktav opp"
    },
    "lab": {
      "ariaLabel": "Lab-effekter",
      "chartAriaLabel": "{{name}} parameterbilde, ikke en levende måler",
      "tagline": {
        "crush": "BIT + RATE DESIMATOR, RYKKET KLOKKE",
        "reso": "FIRE KAMMER RINGER PÅ EN AKKORD",
        "shift": "FREKVENSSHIFT, SPIRALERENDE 1/16 EKKOER",
        "spray": "PITCHED KORNSKY, SPREDT + REVERSERT",
        "glitch": "TEMPO-SYNCED BEAT REPEAT MED TAPE DRIFT"
      }
    },
    "lfo": {
      "show": "vis LFO {{number}}",
      "slot": "LFO-spor {{slot}}"
    },
    "matrix": {
      "addRoute": "LEGG TIL RUTE",
      "empty": "Ingen modulasjonsruter ennå.",
      "macros": "Makroer",
      "polarityTitle": "UNI presser én vei, BI svinger begge veier",
      "removeRoute": "Fjern rute {{route}}",
      "routeAmount": "Rute {{route}} beløp",
      "routeAuxSource": "Rute {{route}} aux source",
      "routeDestination": "Rute {{route}} destinasjon",
      "routePolarity": "Rute {{route}} polaritet",
      "routeSource": "Rute {{route}} kilde",
      "routes": "Modulasjonsveier",
      "sources": "Modulasjonskilder",
      "title": "MOD MATRIX"
    },
    "osc": {
      "editWavetable": "rediger wavetable",
      "importDrawWavetable": "import / draw wavetable"
    },
    "echo": {
      "beatDivision": "Ekko beat divisjon",
      "chartAriaDelayLabel": "{{effect}} {{state}}. Tid {{time}}. Venstre retur {{left}}, høyre retur {{right}}.",
      "chartAriaTapeLabel": "{{effect}} {{state}}. Tid {{time}}. Venstre retur {{left}}, høyre retur {{right}}. Tape drift {{drift}}.",
      "delay": "Forsinkelse",
      "driftTitle": "Faktisk delay-head modulering fra wow og flutter",
      "drift": "DRIFT",
      "history": "~3 s HISTORIE",
      "levelDrift": "NIVÅ / DRIFT",
      "liveReturn": "LIVE RETUR",
      "pingPongReturn": "PINGPONG RETUR",
      "returnAndDrift": "Stereo tape ekko retur og drift",
      "routing": "Ekko ruting",
      "pingPong": "PING PONG",
      "stereo": "STEREO",
      "stereoTapeEcho": "Stereo tape ekko",
      "sync": "SYNC",
      "syncedTimeTitle": "Tiden følger den valgte taktdelingen",
      "tapeEcho": "Tape ekko",
      "time": "TID",
      "visualizerAriaLabel": "{{name}} visualizer"
    },
    "wavetable": {
      "frames": "Rammer",
      "deleteFrame": "Slett ramme",
      "addFrame": "Legg til ramme"
    },
    "limiter": {
      "ariaLabel": "Limiter",
      "caption": "Tak {{ceiling}} dB",
      "displayAria": "Limiter: inngangstopp {{input}} dB, utgangstopp {{output}} dB, forsterkningsreduksjon {{reduction}} dB"
    }
  },
  "i18n-next48": {
    "common": {
      "audio": "LYD",
      "browse": "Browse",
      "off": "AV",
      "output": "OUTPUT",
      "save": "SPAR",
      "scope": "OMFANG",
      "unsavedChanges": "ulagrede endringer"
    },
    "knob": {
      "control": "{{label}} kontroll"
    },
    "stepper": {
      "next": "Neste",
      "previous": "Forrige"
    },
    "slider": {
      "wavetablePosition": "Waveable posisjon"
    },
    "filter": {
      "power": "Filterkraft",
      "title": "FILTER"
    },
    "modulation": {
      "destination": "Mod {{route}} destinasjon",
      "envDecay": "MOD ENV DEC {{value}}",
      "routeHint": "RUTER EN KILDE TIL ENHVER PAD PARAM",
      "source": "Mod {{route}} kilde",
      "title": "MOD"
    },
    "pads": {
      "hint": "KLIKK FOR Å HØRE · DOBBELT KLIKK PÅ NAVN FOR Å GJØRE",
      "rename": "Gi nytt navn til puten {{number}}",
      "selectedOutput": "Valgt puteutgang",
      "title": "PADS"
    },
    "patch": {
      "label": "PATCH",
      "name": "Patchnavn",
      "next": "Neste oppdatering",
      "padPatch": "PAD PATCH",
      "previous": "Forrige oppdatering",
      "selection": "Patchvalg"
    },
    "kit": {
      "label": "KIT",
      "name": "Navn på settet",
      "next": "Neste sett",
      "previous": "Forrige sett",
      "selection": "Utvalg av sett"
    },
    "fx": {
      "delay": "FORSINKELSE",
      "group": "GROUP FX",
      "groupChannelStrip": "DR-1 trommelgruppe kanallist",
      "groupChannelStripTitle": "TROMMEGRUPPE KANALSTRIP",
      "pad": "PAD FX",
      "padInsert": "PAD FX INSERT",
      "pingPong": "PINGPONG",
      "postMix": "POST MIX",
      "power": "{{label}} kraft",
      "scope": "FX omfang",
      "selectedPadEffects": "DR-1 valgte pad-effekter",
      "useGroupToLearn": "BRUK GROUP FX FOR Å LÆRE"
    },
    "bass": {
      "voiceMode": "MONO · SISTE NOTE\nSLIDE RIDER ENVS"
    },
    "keys": {
      "key": "Nøkkel {{number}}",
      "playingHint": "LEGATO = SLIDE · SHIFT = AKSENT",
      "startHint": "SPILL EN NØKKEL FOR Å STARTE ENHETEN",
      "title": "NØKLER"
    }
  },
  "i18n-next59": {
    "tracks": {
      "addTrack": "Legg til spor",
      "track": "Spor",
      "newTrackFolder": "Ny spormappe",
      "types": {
        "video": "Video",
        "audio": "Lyd",
        "overlay": "Overlegg",
        "subtitle": "Undertekst",
        "midi": "MIDI",
        "chord": "Akkordspor"
      }
    },
    "rangeMenu": {
      "cut": "Klipp ut seksjon",
      "copy": "Kopier seksjon",
      "paste": "Lim inn seksjon ved spillehodet",
      "delete": "Slett seksjon",
      "insertSilence": "Sett inn stillhet",
      "duplicate": "Dupliser seksjon",
      "clear": "Tøm område",
      "overlay": "Valgt område på tvers av alle spor",
      "splitAtEdges": "Del klipp ved områdekantene",
      "setLocators": "Sett inn- og utpunkter til området"
    },
    "clipMenu": {
      "insertSilence": "Sett inn stillhet før utvalget",
      "deleteSection": "Slett seksjon på tvers av spor",
      "duplicateSection": "Dupliser seksjon på tvers av spor",
      "splitAtPlayhead": "Splitt ved spillehodet",
      "editNotes": "Rediger notater",
      "editVideo": "Rediger video...",
      "duplicate": "Duplikat",
      "splitKeepNotes": "Del, fortsett kryssende noter",
      "repeat": "Gjenta…",
      "repeatTitle": "Gjenta klipp",
      "repeatConfirm": "Gjenta",
      "renameConfirm": "Gi nytt navn",
      "copies": "Kopier",
      "rename": "Gi nytt navn…",
      "renameTitle": "Gi klippet nytt navn",
      "name": "Navn",
      "color": "Farge…",
      "colorTitle": "Klippfarge",
      "noColor": "Ingen farge",
      "removeTransition": "Fjern overgangen",
      "crossFadeIn": "Cross-fade inn",
      "removeFades": "Fjern fades",
      "fadeInOut": "Fade inn og ut",
      "detectBeats": "Oppdag beats",
      "regenerateClip": "Regenerer som nytt klipp",
      "unlock": "Lås opp",
      "lock": "Lås",
      "enable": "Aktiver",
      "disable": "Deaktiver",
      "replaceClip": "Bytt ut klips...",
      "sendToWorkflow": "Send til arbeidsflyt...",
      "sendClipsToWorkflow_one": "Send {{count}} klipp til arbeidsflyt...",
      "sendClipsToWorkflow_other": "Send {{count}} klipp til arbeidsflyten...",
      "openNodeEditor": "Åpne i noderedigering",
      "unlink": "Fjern tilknytningen",
      "delete": "Slett"
    },
    "fadeShapes": {
      "fadeIn": "Fade-in form",
      "fadeOut": "Fade-out form",
      "labels": {
        "linear": "Lineær",
        "sCurve": "S-kurve",
        "plus3dB": "+3 dB",
        "minus3dB": "-3 dB"
      },
      "hints": {
        "linear": "En rett rampe i nivå.",
        "sCurve": "Lettet i begge ender, rett gjennom midten.",
        "plus3dB": "Høyere gjennom midten — holder nivået over en kryssende fade.",
        "minus3dB": "Stillere gjennom midten — den myke delen av uttoningen varer lenger."
      }
    },
    "script": {
      "add": "Legg til skript",
      "remove": "Fjern skriptet"
    },
    "controls": {
      "timelineView": "Tidslinjevisning",
      "timelineZoom": "Tidslinjezoom",
      "zoomOut": "Zoom ut tidslinje",
      "horizontalZoom": "Horisontal zoom",
      "zoomIn": "Zoom inn tidslinjen",
      "zoomToFit": "Zoom for å passe",
      "trackHeight": "Sporhøyde",
      "decreaseTrackHeight": "Reduser sporhøyden",
      "verticalZoom": "Vertikal zoom",
      "increaseTrackHeight": "Øk sporhøyden"
    },
    "folder": {
      "expand": "Utvid mappen {{name}}",
      "collapse": "Skjul mappen {{name}}",
      "name": "Mappenavn: {{name}}",
      "renameHint": "Dobbeltklikk for å gi nytt navn til mappen",
      "trackCount_one": "{{count}} spor",
      "trackCount_other": "{{count}} spor",
      "options": "Mappealternativer for {{name}}",
      "rename": "Gi nytt navn til mappen",
      "ungroup": "Fjern gruppering av spor"
    },
    "vst": {
      "desktopOnly": "VST-instrumenter spilles i NodeTool-skrivebordsappen. I nettleseren er dette sporet stille.",
      "checking": "Ser etter VST-verten",
      "hostMissing": "VST-verten er ikke installert.",
      "plugin": "VST instrument",
      "choose": "Velg en plug-in",
      "missingPlugin": "{{name}} (ikke installert her)",
      "scanning": "Skanning av plugin-mapper",
      "none": "Ingen VST3-instrumenter ble funnet i standard plug-in-mappene.",
      "openWindow": "Åpne plugin-vinduet",
      "closeWindow": "Lukk plugin-vinduet",
      "rescan": "Skann på nytt",
      "hint": "Lydendringer som gjøres i plug-in-vinduet lagres med tidslinjen. Klipp gjengis gjennom plugin-modulen når de spilles av."
    }
  },
  "i18n-next73": {
    "keyframe": {
      "at": "Keyframe på {{time}}",
      "dragToMove": "Dra for å flytte denne nøkkelrammen"
    },
    "playhead": {
      "label": "Spillehode"
    },
    "scrollbar": {
      "horizontal": "Rull tidslinjen horisontalt"
    },
    "ruler": {
      "marker": "Markør",
      "markerSeekHint": "{{label}} — klikk for å søke",
      "markerAt": "{{label}} ved {{time}}",
      "deleteMarker": "Slett markør {{label}}",
      "barsHint": "Linjer for stolper – klikk eller dra for å angi spillehode",
      "timeHint": "Tidslinjal – klikk eller dra for å angi spillehode",
      "rangeStart": "Områdestart",
      "rangeEnd": "Områdeslutt"
    },
    "clip": {
      "fallbackName": "Klipp {{id}}",
      "label": "{{name}}{{disabled}}",
      "disabled": "(deaktivert)",
      "fadeIn": "Fade i {{seconds}} sekunder",
      "fadeOut": "Fade ut {{seconds}} sekunder",
      "transitionLength": "Overgangslengde",
      "openEntranceAnimation": "Åpne inngangsanimasjonskontroller",
      "openExitAnimation": "Åpne avslutt animasjonskontroller",
      "openLoopAnimation": "Åpen sløyfe og fremhevingsanimasjonskontroller",
      "loopHandle": "Dra for å løkke klippet",
      "trimStart": "Trim klipp start",
      "trimEnd": "Trim klipsende",
      "locked": "Klipp låst"
    },
    "trackLane": {
      "locked": "Dette sporet er låst.",
      "singleAsset": "Slipp en eiendel om gangen på et spor.",
      "unsupportedMedia": "Kan ikke importere \"{{name}}\": ikke støttet medietype.",
      "audio": "en lyd",
      "videoOrOverlay": "en video eller et overlegg",
      "incompatibleMedia": "Kan ikke slippe {{mediaType}}-elementet på dette {{trackType}}-sporet — bruk {{expected}}-sporet.",
      "textClipName": "Tekst",
      "textClipContent": "Tekst",
      "label": "Spor: {{name}}"
    },
    "tracks": {
      "region": "Spor region",
      "undo": "Angre ({{shortcut}})",
      "undoLabel": "Angre",
      "redo": "Gjenta ({{shortcut}})",
      "redoLabel": "Gjenta",
      "generate": "Generer",
      "keyboardShortcuts": "Hurtigtaster (?)",
      "resizeHeaders": "Endre størrelse på sporoverskrifter",
      "title": "Spor",
      "count": "{{count}} spor"
    }
  },
  "i18n-next79": {
    "clipTransform": {
      "transform": "Forvandle",
      "reset": "Tilbakestill",
      "rotate180": "Roter 180°",
      "rotate90CW": "Roter 90° CW",
      "rotate90CCW": "Roter 90° moturs",
      "flipHorizontal": "Vend horisontalt",
      "flipVertical": "Vend vertikalt"
    },
    "reframeFocus": {
      "focusPoint": "Reframe fokuspunkt"
    },
    "tracking": {
      "selectSubject": "Velg sporingsemne",
      "trackedSubject": "Sporet emne",
      "instructions": "Dra rundt et emne. Enter oppretter en boks. Piltastene flytter den. Alt- og piltastene endre størrelsen på den. Shift bruker større trinn. Slett fjerner det. Escape stopper valg."
    },
    "transformGizmo": {
      "handlesLabel": "Transformer håndtak: piltastene flytter klippet (Shift for 10 px), periode tilbakestilles"
    }
  },
  "i18n-next77": {
    "bl1": {
      "ariaLabel": "BL-1 basssynth"
    },
    "wt1": {
      "ariaLabel": "WT-1 bølgebar synth",
      "notPlaying": "Dette sporet spiller ikke WT-1."
    },
    "wt1Body": {
      "pagesLabel": "WT-1 sider",
      "tabs": {
        "edit": "EDIT",
        "fx": "FX-KJEDE",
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
      "ariaLabel": "{{name}} enhet"
    },
    "fxControls": {
      "power": "{{label}} kraft",
      "previous": "Forrige",
      "next": "Neste"
    },
    "harmony": {
      "chordLane": {
        "ariaLabel": "Akkordspor {{track}}: klikk på et tomt sted for å legge til en akkord",
        "chordAriaLabel": "{{chord}} akkord",
        "empty": "KLIKK FOR Å LEGG TIL EN AKKORD · ELLER LAST INN EN PROGRESJON",
        "progression": "PROGRESJON",
        "snap": "Chord snap",
        "bar": "BAR",
        "beat": "BEAT",
        "target": "AKKORDENE I DE SYNLIGE STANGENE"
      },
      "scaleStrip": {
        "title": "SKALA",
        "modeLabel": "Skaleringsmodus",
        "modes": {
          "off": "AV",
          "key": "NØKKEL",
          "chords": "AKKORDER"
        },
        "keyField": "NØKKEL",
        "keyAriaLabel": "Skala nøkkel",
        "homeField": "HJEM",
        "scaleField": "SKALA",
        "typeAriaLabel": "Skalatype",
        "autoOption": "AUTO",
        "keyHint": "SKRIFTE NOTER SNAP VED AVSPILLING",
        "chordsHint": "HVER AKKORD SETTER SKALAEN · GAPPER BRUK HJEM"
      },
      "chordRows": {
        "showNumerals": "Vis som romertall",
        "preview": "Forhåndsvis",
        "tabHint": "Tab: neste akkord, Shift+Tab: forrige",
        "signature": "Taktart",
        "chord": "Akkord",
        "menu": "Akkordhandlinger",
        "applyProgression": "Bruk akkordgang...",
        "detect": "Finn akkorder fra utvalget",
        "transpose": "Transponer akkorder...",
        "clear": "Tøm akkorder",
        "empty": "Ingen akkorder ennå. Be assistenten om en akkordgang, eller velg en.",
        "selectClip": "Velg først et MIDI- eller lydklipp.",
        "noTimeline": "Ingen tidslinje er åpen.",
        "pickerMode": "Akkordtype",
        "triads": "Treklanger",
        "sevenths": "Septimakkorder",
        "symbol": "Akkordsymbol",
        "semitones": "Halvtoner",
        "transposeApply": "Transponer",
        "target": "AKKORDSPORET"
      }
    }
  },
  "i18n-next98": {
    "envelope": {
      "title": "ENV",
      "note": "FILTER ANNONSE · AMP ADSR",
      "filter": "FILTER",
      "accent": "AKSENT",
      "amp": "AMP"
    },
    "filter": {
      "title": "FILTER",
      "responseLabel": "LFO + ENV → KUT"
    },
    "oscillator": {
      "title": "OSC"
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
        "title": "AMP ENV",
        "note": "AHD · ONE-SHOT"
      },
      "devicePages": "DR-1 sider",
      "tabs": {
        "edit": "EDIT",
        "padFx": "PAD FX",
        "groupFx": "GROUP FX"
      },
      "noise": {
        "title": "STØY/RING"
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
        "title": "PRØVE"
      },
      "fx": {
        "allPads": "ALLE 16 PADS"
      },
      "kitBrowser": {
        "title": "DR-1-sett",
        "glyphLegend": "spark · snare · lue · toms",
        "audioOff": "Start tidslinjelyden for å høre settene.",
        "timelinePlaying": "Tidslinjen spiller av settet.",
        "auditionPlaying": "En en-takts groove spiller på utvalgte.",
        "playPads": "Spill på pads for å høre kits.",
        "kick": "KIKK",
        "snare": "SNARE",
        "hat": "HAT",
        "toms": "TOMS",
        "kickDecay": "Kick forfall",
        "snareDecay": "Snareforfall",
        "hatDecay": "Hatforfall",
        "tempo": "Tempo"
      },
      "padPatchBrowser": {
        "title": "DR-1 putelapper",
        "glyphLegend": "tonehøyde · forsterker · filter · kilde",
        "audioOff": "Start tidslinjelyden for å høre patcher.",
        "timelinePlaying": "Tidslinjen spiller puten.",
        "auditionPlaying": "Tre treff på den valgte paden spilles på select.",
        "playPad": "Spill på pad for å høre patcher.",
        "pitch": "PITCH",
        "amp": "AMP",
        "filter": "FILTER",
        "source": "KILDE",
        "pitchEnv": "Pitch env",
        "ampDecay": "Forsterker forfall",
        "oscSample": "OSC / prøve",
        "noiseRing": "Støy / ring",
        "off": "av"
      }
    }
  },
  "i18n-next112-timeline": {
    "tracks": {
      "emptyHint": "Dra media hit fra biblioteket, eller legg til et spor for å starte."
    },
    "preview": {
      "failureSummary": "Forhåndsvisning av tidslinje mislyktes",
      "retry": "Prøv forhåndsvisning på nytt",
      "automaticRecoveryFailed": "Automatisk gjenoppretting mislyktes. Tidslinjen din er uendret.",
      "restarting": "Starter forhåndsvisningen på nytt …",
      "videoFailure": "Videoforhåndsvisningen sluttet å dekode. Sjekk at kildevideoen er tilgjengelig og spillbar.",
      "mediaFailure": "Forhåndsvisningsmedier kunne ikke lastes inn. Sjekk tilkoblingen og kildeelementet.",
      "rendererFailure": "Forhåndsvisningsgjengivelsen sluttet å fungere. Prøv forhåndsvisningen på nytt eller last inn denne fanen på nytt.",
      "stale": "foreldet",
      "bakeUnplayable": "bake unplayable — live 3D",
      "generating": "genererer …",
      "renderingUnavailable": "Forhåndsvisning er utilgjengelig",
      "noMediaAt": "Ingen medier på {{seconds}}s"
    }
  },
  "i18n-next116": {
    "fableSynth": {
      "tabs": {
        "edit": "EDIT",
        "fxChain": "FX-KJEDE"
      },
      "pages": "{{device}} sider",
      "controls": {
        "noise": "Støy"
      },
      "wavetableEditor": {
        "title": "WAVETABLE → {{oscillator}}"
      },
      "bass": {
        "lfo": "LFO",
        "lfoNote": "→ AVSkjæring · STOPP LÅST",
        "accentSlide": "AKSENTE · SLIDE",
        "accentHint": "HASTIGHET ≥ ACC VEL = AKSENT · OVERLAPPING = SLIDE"
      },
      "effects": {
        "drive": "Kjør",
        "chorus": "Kor"
      },
      "actions": {
        "ok": "OK"
      },
      "presetBrowser": {
        "title": "WT-1 forhåndsinnstillinger"
      }
    }
  },
  "i18n-next119": {
    "trackLane": {
      "addText": "Legg til tekst",
      "addMidiClip": "Legg til MIDI-klipp",
      "addGeneratedClipHere": "Legg til generert klipp her...",
      "closeGap": "Lukk gapet",
      "addBlockoutSet": "Legg til blockout-sett",
      "addBlockoutSetFailed": "Kunne ikke legge til blockout-settet: {{error}}"
    }
  },
  "transformWithWorkflow": {
    "open": "Transformer med arbeidsflyt..."
  },
  "timelineAutomation": {
    "groups": {
      "mixer": "Mikser",
      "clips": "Klipp på dette sporet"
    },
    "params": {
      "volume": "Volum",
      "pan": "Pan",
      "opacity": "Opasitet",
      "scale": "Skala",
      "positionX": "Posisjon X",
      "positionY": "Posisjon Y",
      "rotation": "Rotasjon",
      "brightness": "Lysstyrke",
      "contrast": "Kontrast",
      "saturation": "Metning",
      "hue": "Hue",
      "blur": "Uskarphet"
    },
    "showLanes": "Vis automatiseringsbaner",
    "hideLanes": "Skjul automatiseringsbaner",
    "addLane": "Automatiser en parameter",
    "turnOff": "Slå av kjørefelt",
    "turnOn": "Slå på kjørefelt",
    "removeLane": "Fjern kjørefelt",
    "missingTarget": "Fjernet enhet",
    "laneLabel": "Automatiseringsfelt: {{name}}",
    "deletePoint": "Slett punkt",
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
      "extendUp": "Utvid utvalg opp",
      "extendDown": "Utvid utvalg ned"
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
      "moreOptions": "Forhåndsvisningsvalg",
      "stepFrameHint": "←/→ bilde for bilde",
      "volume": "Volum"
    },
    "toolbar": {
      "moreTools": "Flere verktøy",
      "view": "Vis",
      "barsRuler": "Taktlinjal",
      "trackHeight": "Sporhøyde"
    },
    "trackHeader": {
      "moreActions": "Sporhandlinger",
      "targetTrack": "Målspor",
      "syncLock": "Synklås",
      "effectsChain": "Effektkjede",
      "automation": "Automasjon"
    }
  }
};
