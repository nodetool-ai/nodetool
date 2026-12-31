export default {
  "common": {
    "save": "Spara",
    "cancel": "Avbryt"
  },
  "batch2_25": {
    "common": {
      "apply": "Ansök"
    },
    "audioGain": {
      "title": "Ljudförstärkning",
      "change": "Ändra",
      "setGainTo": "Ställ in förstärkning på",
      "adjustGainBy": "Justera förstärkningen med",
      "gain": "Vinst",
      "rangeError": "Ange ett värde från {{min}} till {{max}} dB.",
      "noAudio": "Inget av de valda klippen har ljud.",
      "appliesToOne": "Gäller det valda klippet.",
      "appliesToMany_one": "Gäller {{count}} klipp med ljud.",
      "appliesToMany_other": "Gäller {{count}} klipp med ljud."
    },
    "pasteAttributes": {
      "title": "Klistra in attribut",
      "confirm": "Klistra in",
      "from": "Från \"{{name}}\"",
      "empty": "Det kopierade klippet har ingenting som dessa klipp kan ta.",
      "groups": {
        "motion": "Rörelse (position, skala, rotation, beskärning, hörn)",
        "opacity": "Opacitet och blandningsläge",
        "effects": "Videoeffekter",
        "animations": "Animationer och nyckelbilder",
        "speed": "Hastighet",
        "volume": "Volym",
        "audioEffects": "Ljudeffekter"
      }
    },
    "speedDuration": {
      "title": "Klipphastighet / varaktighet",
      "speed": "Hastighet",
      "duration": "Varaktighet",
      "rangeError": "{{min}}–{{max}}%",
      "ripple": "Ripple edit, skiftande efterföljande klipp",
      "multipleClips_one": "Alla {{count}} klipp tar denna hastighet. Längden följer klippets egen längd.",
      "multipleClips_other": "Alla {{count}}-klipp tar denna hastighet. Längden följer varje klipps egen längd."
    }
  },
  "batch2_26": {
    "daw": {
      "dock": {
        "noClipOpen": "Inget klipp öppet",
        "noClipOpenDescription": "Dubbelklicka på ett MIDI-klipp för att redigera dess anteckningar här.",
        "editSelectedClip": "Redigera det valda klippet",
        "mixer": "Blandare",
        "devices": "Enheter",
        "pianoRoll": "Piano rulle",
        "harmony": "Harmoni",
        "ariaLabel": "DAW docka",
        "dock": "Docka"
      },
      "mixer": {
        "title": "Blandare",
        "channels": "Kanaler",
        "emptyTitle": "Inget ljud eller MIDI-spår",
        "emptyDescription": "Lägg till ett ljud- eller MIDI-spår för att mixa det här.",
        "levelEdit": "{{channel}} nivå {{level}}, redigera",
        "levelDb": "{{channel}} nivå i dB",
        "channelAriaLabel": "{{channel}} kanal",
        "openInstrument": "Öppna {{instrument}}",
        "openTrackInstrument": "Öppna {{channel}} instrument, {{instrument}}",
        "stereoOut": "Stereo ute",
        "pan": "{{channel}} pan",
        "unmuteChannel": "Slå på ljudet {{channel}}",
        "muteChannel": "Stäng av {{channel}}",
        "unsolo": "Unsolo",
        "solo": "Solo",
        "unsoloChannel": "Unsolo {{channel}}",
        "soloChannel": "Solo {{channel}}"
      },
      "transport": {
        "masterLevel": "Masternivå",
        "toolbar": "Transport",
        "returnToStart": "Återgå till start",
        "pause": "Pausa",
        "play": "Spela",
        "stopAndReturn": "Stoppa och återgå till start",
        "stop": "Sluta",
        "loopOn": "Loop on: spelar in till utomfånget",
        "loopOff": "Slinga markeringen eller staplarna på skärmen",
        "loop": "Slinga",
        "metronomeOn": "Metronomen på",
        "metronomeOff": "Metronomen avstängd",
        "metronome": "Metronom",
        "position": "Position",
        "barsBeatsTicks": "Barer, beats och tickar",
        "timecode": "Tidskod",
        "tempoBpm": "Tempo i BPM",
        "timeSignature": "Tidsignatur",
        "unmute": "Slå på ljudet",
        "mute": "Ljud av",
        "volume": "Volym",
        "master": "Mästare"
      },
      "effects": {
        "noEditor": "Denna effekt har ingen redigerare än.",
        "add": "Lägg till en effekt"
      },
      "devices": {
        "loading": "Laddar {{label}}",
        "channel": "Kanal",
        "audio": "Ljud",
        "noChannelSelected": "Ingen kanal har valts",
        "noChannelSelectedDescription": "Välj ett ljud- eller MIDI-spår, eller mastern, för att se dess enheter.",
        "deviceChain": "Enhetskedja"
      }
    }
  },
  "batch2_27": {
    "panels": {
      "daw": "DAW",
      "program": "Program",
      "source": "Källa",
      "timeline": "Tidslinje",
      "script": "Manus",
      "inspector": "Inspektör",
      "shot": "Skott",
      "instruments": "Instrument",
      "assistant": "Assistent",
      "history": "Historia",
      "code": "Kod",
      "storyboard": "Storyboard",
      "effectControls": "Effektkontroller",
      "motion": "Rörelse",
      "color": "Färg",
      "ai": "AI"
    },
    "unavailable": {
      "tracks": "DAW-läget har sin egen spårvy. Stäng av den (Alt+M) för att öppna panelen Tidslinje.",
      "source": "Välj en tillgång i Tillgångar för att öppna den i Källa.",
      "shot": "Välj ett klipp för att öppna dess bildpanel.",
      "instruments": "Lägg till ett MIDI-spår för att använda instrument.",
      "code": "Den här tidslinjen har ingen kod.",
      "transcript": "Den här tidslinjen har inget skript.",
      "generic": "Panelen {{panel}} har inget att visa ännu."
    }
  },
  "i18n-cont-inspector-02": {
    "keyframes": {
      "properties": {
        "opacity": "Opacitet",
        "position": "Position",
        "scale": "Skala",
        "rotation": "Rotation",
        "orbit": "Bana",
        "fieldOfView": "Synfält",
        "zoom": "Zooma",
        "cameraPosition": "Position",
        "cameraTarget": "Mål",
        "cameraLens": "Objektiv",
        "cameraRoll": "Rollning"
      },
      "inputs": {
        "opacity": "Opacitet",
        "positionX": "Position X",
        "positionY": "Position Y",
        "scaleX": "Skala X",
        "scaleY": "Skala Y",
        "rotationDegrees": "Rotation i grader",
        "cameraAzimuth": "Kameraazimut",
        "cameraElevation": "Kamerahöjd",
        "cameraFieldOfView": "Kamera synfält",
        "cameraZoom": "Kamerazoom",
        "cameraPositionX": "Kameraposition X",
        "cameraPositionY": "Kameraposition Y",
        "cameraPositionZ": "Kameraposition Z",
        "cameraTargetX": "Kameramål X",
        "cameraTargetY": "Kameramål Y",
        "cameraTargetZ": "Kameramål Z",
        "cameraLens": "Kameraobjektiv i millimeter",
        "cameraRoll": "Kamerarollning i grader"
      },
      "easing": {
        "linear": "Linjär",
        "easeIn": "Sätt dig in",
        "easeOut": "Slappna av",
        "easeInOut": "Lätt in och ut",
        "hold": "Vänta"
      },
      "laneLabel": "{{property}} nyckelbildrutor",
      "keyframeAt": "{{property}} nyckelbild vid {{time}}",
      "keyframeTooltip": "Dra för att återställa tid. Högerklicka för att lätta eller radera.",
      "keyframeMenuLabel": "{{property}} nyckelbildsalternativ",
      "deleteKeyframe": "Ta bort nyckelbildruta",
      "movePlayheadToAnimate": "Flytta spelhuvudet över klippet för att animera",
      "stopAnimatingTooltip": "Sluta animera {{property}}",
      "animateTooltip": "Animera {{property}}",
      "stopAnimatingLabel": "Sluta animera {{property}}",
      "animateLabel": "Animera {{property}}",
      "previousKeyframe": "Föregående nyckelbild",
      "deleteAtPlayhead": "Ta bort nyckelbild vid uppspelningshuvudet",
      "addAtPlayhead": "Lägg till nyckelbild vid uppspelningshuvudet",
      "deletePropertyKeyframe": "Ta bort {{property}} nyckelbildruta",
      "addPropertyKeyframe": "Lägg till {{property}} nyckelbildruta",
      "nextKeyframe": "Nästa nyckelbild"
    }
  },
  "i18n-cont-music-09": {
    "effects": {
      "labels": {
        "gain": "Vinst",
        "eq3": "3-bands EQ",
        "filter": "Filtrera",
        "compressor": "Kompressor",
        "colorCorrection": "Färg",
        "videoBlur": "Oskärpa",
        "sharpen": "Skärpa",
        "vignette": "Vinjett",
        "chromaKey": "Chroma key",
        "eq": "EQ",
        "ott": "OTT",
        "comp": "Kompressor",
        "drive": "Kör",
        "lab": "Lab",
        "chorus": "Refräng",
        "echo": "Bandeko",
        "reverb": "Reverb",
        "limiter": "Begränsare"
      },
      "parameters": {
        "gainDb": "Vinst",
        "frequency": "Frekvens",
        "q": "F",
        "attackMs": "Attack",
        "releaseMs": "Släpp",
        "kneeDb": "Knä",
        "brightness": "Ljusstyrka",
        "contrast": "Kontrast",
        "saturation": "Mättnad",
        "hue": "Nyans",
        "temperature": "Temperatur",
        "tint": "Nyans",
        "shadows": "Skuggor",
        "highlights": "Höjdpunkter",
        "radius": "Radie",
        "amount": "Belopp",
        "threshold": "Tröskel",
        "intensity": "Intensitet",
        "softness": "Mjukhet",
        "tolerance": "Tolerans",
        "spill": "Spill",
        "thresholdDb": "Tröskel"
      },
      "mode": "Läge",
      "filter": {
        "lowPass": "Lågpass",
        "highPass": "Högpass",
        "bandPass": "Band-pass"
      },
      "eq": {
        "band": "{{band}} band",
        "bands": {
          "low": "Låg",
          "mid": "Mitten",
          "high": "Hög"
        },
        "lowShelf": "Låg hylla",
        "midPeak": "Mitttoppen",
        "highShelf": "Hög hylla",
        "curveHelp": "Dra i handtagen för att ställa in frekvens och förstärkning. Rulla på mitthandtaget för att ändra Q.",
        "curveHint": "Dra band · bläddra mitt för Q"
      },
      "frequencyShort": "Frekv",
      "q": "F",
      "compressor": {
        "ratio": "Förhållande",
        "curveHelp": "Dra T för att ställa in tröskeln, R för att ställa in förhållandet. Scrolla på T för att ändra knäbredd.",
        "curveHint": "Dra T = tröskel · R = förhållande · scroll T = knä"
      },
      "chromaKeyColor": "Nyckelfärg",
      "reorderHelp": "Dra för att ändra ordning, eller använd Alt + piltangenter",
      "reorder": "Ändra ordning {{label}} effekt",
      "removeHelp": "Ta bort effekten",
      "remove": "Ta bort effekten {{label}}",
      "fxChain": "FX kedja",
      "dspChain": "DSP kedja",
      "add": "Lägg till",
      "emptyPrefix": "Inga effekter. Klicka",
      "emptySuffix": "att sätta in en."
    }
  },
  "i18n-next3": {
    "timeline": {
      "projectSettings": {
        "title": "Projektinställningar",
        "apply": "Ansök",
        "canvasSize": "Canvas storlek",
        "canvasPreset": "Canvas förinställd",
        "width": "Bredd",
        "height": "Höjd",
        "frameRate": "Bildhastighet",
        "frameRatePreset": "Förinställd bildhastighet",
        "tempo": "Tempo",
        "beatsPerBar": "Slag per takt",
        "beatUnit": "Slå enhet",
        "beatOneAt": "Slå en kl",
        "zeroOrMore": "0 eller mer",
        "custom": "Anpassad...",
        "resolutions": {
          "1920x1080": "1080p — 1920 × 1080 (16:9)",
          "1280x720": "720p — 1280 × 720 (16:9)",
          "3840x2160": "4K UHD — 3840 × 2160 (16:9)",
          "1080x1920": "Vertikal — 1080 × 1920 (9:16)",
          "1080x1080": "Fyrkant – 1080 × 1080 (1:1)",
          "1080x1350": "Porträtt — 1080 × 1350 (4:5)"
        },
        "parts_one": "Din {{count}}-del behåller samma toner och spelar med den nya hastigheten. Klippet sträcker sig runt beat one. Bild- och ljudklipp stannar där de är.",
        "parts_other": "Dina {{count}} delar behåller samma toner och spelar med den nya hastigheten. Klämmorna sträcker sig runt beat one. Bild- och ljudklipp stannar där de är.",
        "clips_one": "klipp",
        "clips_other": "klipp",
        "midiNote_one": "Din {{count}}-del behåller samma toner och spelar med den nya hastigheten — klippet sträcker sig runt takt ett. Bild- och ljudklipp stannar där de är.",
        "midiNote_other": "Dina {{count}}-stämmor behåller samma toner och spelar i den nya hastigheten — klippen sträcker sig runt takt ett. Bild- och ljudklipp stannar där de är.",
        "canvasHelp": "Gäller förhandsgranskningen och den exporterade videon. Befintliga klipp behåller sin egen källupplösning och skalas för att passa arbetsytan."
      },
      "adaptFormat": {
        "trackUnavailable": "Spåra ett ämne först för att använda \"Följ valt objekt.\"",
        "smartUnavailable": "Smart reframe behöver ett aktuellt ämnesspår eller författad inramning för varje visuellt klipp. Använd Center tills dessa signaler finns.",
        "title": "Anpassa format",
        "createPlural_one": "Skapa anpassning",
        "createPlural_other": "Skapa anpassningar",
        "createSingular": "Skapa anpassning",
        "original": "Original",
        "targetFormats": "Målformat",
        "strategy": "Strategi",
        "center": "Center",
        "smartReframe": "Smart omramning",
        "followObject": "Följ det valda objektet",
        "reframeSubject": "Rama om ämnet",
        "safeMargin": "Säker marginal",
        "note": "Nya sekvenser delar källmediet. Den ursprungliga redigeringen har inte ändrats eller ändrats."
      },
      "history": {
        "saveTypes": {
          "manual": "Manuell",
          "autosave": "Auto",
          "restore": "Återställ"
        },
        "restoreVersionLabel": "Återställ version {{version}}",
        "deleteVersionLabel": "Ta bort version {{version}}",
        "restore": "Återställ",
        "delete": "Ta bort",
        "saveAction": "spara en version",
        "restoreAction": "återställa den versionen",
        "deleteAction": "radera den versionen",
        "saving": "Sparar...",
        "saveVersion": "Spara version",
        "title": "Historia",
        "loading": "Laddar versioner",
        "loadError": "Det gick inte att ladda versioner",
        "loadErrorSummary": "Tidslinjeversionerna kunde inte laddas",
        "emptyTitle": "Inga versioner ännu",
        "emptyDescription": "Spara en version för att ta en ögonblicksbild av sekvensen du kan komma tillbaka till.",
        "saveDialogTitle": "Spara en version",
        "nameLabel": "Namn (valfritt)",
        "snapshotHelp": "Snapshots sekvensen som den är just nu.",
        "restoreQuestion": "Återställa?",
        "restoreVersionQuestion": "Återställa v{{version}}?",
        "restoreDescription": "Detta ersätter de aktuella spåren, klippen och markörerna med den ögonblicksbilden.",
        "restoreHelp": "En ögonblicksbild av det aktuella tillståndet sparas först, så du kan ångra återställningen från den här listan.",
        "deleteQuestion": "Ta bort?",
        "deleteVersionQuestion": "Ta bort v{{version}}?",
        "deleteWarning": "Denna åtgärd kan inte ångras."
      },
      "tools": {
        "select": "Välj",
        "cut": "Klipp",
        "ripple": {
          "label": "Ripple redigera",
          "description": "Dra en kant. Senare klipp följer så ingen lucka öppnas"
        },
        "rippleDescription": "Trimmar och raderar stänger gapet",
        "dropMode": "Släppläge",
        "overwrite": "Skriv över",
        "overwriteDescription": "En droppe ersätter vad den täcker",
        "insert": "Sätt in",
        "insertDescription": "En droppe skjuter senare klipp åt höger (eller Ctrl+dra i valfritt läge)",
        "overlap": "Överlappning",
        "overlapDescription": "En droppe staplas och övertonar",
        "snap": "Snap",
        "snapDescription": "Håll ned Alt medan du drar för att kringgå",
        "bars": "Barer",
        "barsDescription": "Linjalen räknar takter och slag, inte sekunder",
        "gridDivision": "Rutnätsuppdelning",
        "linked": "Länkad",
        "linkedDescription": "Video och dess ljud rör sig tillsammans",
        "follow": "Följ",
        "followDescription": "Spåren rullar för att hålla spelhuvudet synligt under uppspelning",
        "trackSelect": {
          "label": "Välj spår",
          "description": "Klicka för att välja varje klipp därifrån. Shift: endast det spåret"
        },
        "trackSelectBackward": {
          "label": "Välj spår bakåt",
          "description": "Klicka för att välja varje klipp fram till det. Shift: endast det spåret"
        },
        "roll": {
          "label": "Rullande redigering",
          "description": "Dra ett klipp. Klippet över det ger upp vad den här vinner"
        },
        "rateStretch": {
          "label": "Betygsätt sträcka",
          "description": "Dra en kant. Klippets hastighet ändras för att fylla den nya längden"
        },
        "slip": {
          "label": "Slip",
          "description": "Dra ett klipp för att ändra vilken del av dess källa som spelas upp"
        },
        "slide": {
          "label": "Skjut",
          "description": "Dra ett klipp längs spåret. Klämmorna på båda sidorna följer"
        },
        "hand": {
          "label": "Hand",
          "description": "Dra för att rulla tidslinjen"
        },
        "zoom": {
          "label": "Zooma",
          "description": "Klicka för att zooma in på den punkten. Alt-klick zoomar ut"
        }
      }
    }
  },
  "i18n-next6": {
    "common": {
      "back": "Tillbaka",
      "cancel": "Avbryt",
      "delete": "Ta bort",
      "save": "Spara",
      "search": "Sök"
    },
    "preview": {
      "autoQuality": "Auto ({{quality}})",
      "exitFullscreen": "Avsluta helskärm",
      "framesPerSecond_one": "{{count}} fps",
      "framesPerSecond_other": "{{count}} fps",
      "full": "Full",
      "fullscreen": "Helskärm",
      "half": "Hälften",
      "goToStart": "Gå till start",
      "goToEnd": "Gå till slutet",
      "loop": "Slinga",
      "loopOnDescription": "Slinga på: uppspelning upprepar in till utomfånget",
      "loopPlayback": "Slinguppspelning",
      "mute": "Ljud av",
      "nextClipBoundary": "Nästa klippgräns",
      "pause": "Pausa",
      "play": "Spela",
      "previewArea": "Förhandsgranskningsområde",
      "previewQuality": "Förhandsgranska kvalitet",
      "previousClipBoundary": "Tidigare klippgräns",
      "quarter": "Kvartal",
      "scrubTimeline": "Skrubba tidslinje",
      "showMatte": "Visa matt",
      "showSubjectMatte": "Visa det valda klippets motiv istället för ramen",
      "stepBackOneFrame": "Gå tillbaka en ram",
      "stepForwardOneFrame": "Steg fram en ram",
      "stop": "Sluta",
      "stopAndReturnToStart": "Stoppa och återgå till start",
      "transport": "Transport",
      "unmute": "Slå på ljudet",
      "volume": "Volym"
    },
    "trackHeader": {
      "clickToRename": "Klicka för att byta namn",
      "deleteTrack": "Ta bort spår",
      "deleteTrackQuestion": "Ta bort spår?",
      "dragToReorder": "Dra för att ändra ordning på spåret",
      "duplicateTrack": "Dubblett spår",
      "editInstrument": "Redigera instrument",
      "effectsChainEmpty": "Effektkedja (tom)",
      "effectsChain_one": "Effektkedja ({{count}} effekt)",
      "effectsChain_other": "Effektkedja ({{count}} effekter)",
      "hideEffectsChain": "Dölj effekter kedja",
      "hideTrack": "Göm spår",
      "insertTrackAbove": "Infoga {{type}} spår ovan",
      "insertTrackBelow": "Infoga {{type}} spår nedan",
      "instrumentFor": "Instrument för {{name}}",
      "presetFor": "Förinställd för {{name}}",
      "lockTrack": "Lås spår",
      "moveToFolder": "Flytta till {{name}}",
      "mute": "Ljud av",
      "newFolderWithTrack": "Ny mapp med detta spår",
      "notTargetedDescription": "Ej inriktad: redigerar vid uppspelningshuvudet och klistra hoppa över det här spåret. Klicka för att rikta in dig.",
      "removeFromFolder": "Ta bort från mappen",
      "rename": "Byt namn",
      "reorderTrack": "Beställ om {{name}}",
      "resizeTrackHeight": "Ändra storlek på spårhöjd",
      "showEffectsChain": "Visa effektkedja",
      "showTrack": "Visa spår",
      "solo": "Solo",
      "syncLockOffDescription": "Synkroniseringslås av: krusningar på andra spår lämnar denna på plats. Klicka för att aktivera.",
      "syncLockOnDescription": "Synklås på: krusningar på andra spår flyttar den här. Klicka för att stänga av.",
      "targetTrack": "Mål {{type}} spår {{index}}",
      "targetedDescription": "Riktade: redigeringar vid spelhuvudet, källredigeringar och inklistring använder det här spåret. Klicka för att ta bort inriktningen.",
      "trackAndClipsDeleted": "Spår \"{{name}}\" och alla dess klipp raderas.",
      "trackName": "Spårnamn: {{name}}",
      "trackTypeIndex": "{{type}} spår {{index}}",
      "turnSyncLockOff": "Stäng av synkroniseringslåset",
      "turnSyncLockOn": "Aktivera synkroniseringslås",
      "typeIndex": "{{type}} {{index}}",
      "unlockToDelete": "Lås upp spåret \"{{name}}\" och dess klipp för att radera det",
      "unlockTrack": "Lås upp spår",
      "unmute": "Slå på ljudet",
      "unsolo": "Unsolo"
    }
  },
  "i18n-next15": {
    "wavetable": {
      "decoding": "Avkodar...",
      "decodeFailed": "Avkodning misslyckades: {{error}}",
      "audioMetadata": "{{duration}} s · {{sampleRate}} Hz · {{samples}} sampel",
      "maxFrames_one": "Maximal {{count}} ram",
      "maxFrames_other": "Maximalt {{count}} ramar",
      "close": "Stäng",
      "drawTab": "Rita",
      "importAudio": "Importera ljud",
      "name": "Namn",
      "readOnlyHint": "Skrivskyddad (fabrik). Duplicera för att redigera.",
      "drawHint": "Dra för att rita den markerade ramen. POS förvandlas genom ramar på spel.",
      "seed": "Frö",
      "sine": "Sinus",
      "saw": "Såg",
      "square": "Square",
      "triangle": "Triangel",
      "pen": "Penna",
      "smooth": "Smidig",
      "snap": "Snap",
      "clear": "Rensa",
      "updateTable": "Uppdatera tabell",
      "createTable": "Skapa tabell",
      "file": "Arkiv",
      "singleCycle": "Enkel cykel",
      "autoDetect": "Automatisk upptäckt",
      "fixedLength": "Fast längd",
      "cycle": "Cykla",
      "samplesPerFrame": "prover / ram",
      "loadAudioToBegin": "Ladda en ljudfil för att börja",
      "audioModeHelp": "Enkel cykel: hela klippet = 1 ram. Autodetektering: uppskatta tonhöjd, skiva per cykel. Fast längd: skär var N prov. Upp till {{count}} ramar.",
      "loadFrames": "Ladda ramar →",
      "previousPreset": "Tidigare förinställning",
      "presetName": "Förinställt namn",
      "preset": "Förinställd",
      "custom": "Anpassad",
      "factory": "Fabrik",
      "user": "Användare",
      "unsavedChanges": "Osparade ändringar",
      "nextPreset": "Nästa förinställning",
      "browse": "Bläddra",
      "save": "Spara",
      "scope": "Omfattning",
      "spectrum": "Spektrum",
      "midi": "MIDI",
      "voices_one": "Röst",
      "voices_other": "Röster",
      "eqLabel": "Fyrbands parametrisk equalizer",
      "fourBand": "4 band",
      "bypass": "Bypass",
      "autoEqTitle": "Auto-EQ: matcha spektrumet med en referens",
      "selectEqBand": "Välj EQ-band",
      "selectEqBandNumber": "Välj EQ-band {{count}}",
      "eqResponseLabel": "EQ-svar. Dra noder för att ställa in frekvens och förstärkning.",
      "eqCorrectionTitle": "Korrigering som skulle matcha referensen exakt",
      "bypassedSuffix": ", förbigås",
      "eqBandDetails": "EQ-band {{count}}, {{frequency}}, {{gain}}, Q {{q}}{{state}}",
      "eqBandInstructions": "Band {{count}}: dra frekvens / förstärkning · scroll Q · Shift för fin · dubbelklicka för att återställa",
      "enableEqBand": "Aktivera EQ-band {{count}}",
      "bandNumber": "Band {{count}}",
      "lowShelf": "Låg hylla",
      "bell": "Bell",
      "highShelf": "Hög hylla",
      "resetSelectedBand": "Återställ valt band",
      "reset": "Återställ"
    },
    "progressionBrowser": {
      "label": "Chord progression webbläsare",
      "title": "Ackordförlopp",
      "inKey": "i {{key}}",
      "keyLabel": "Nyckel",
      "searchLabel": "Sök efter ackordförlopp",
      "searchPlaceholder": "Sök humör, siffror eller ackord",
      "random": "Slumpmässigt",
      "done": "Klart",
      "familyLabel": "Progressionsfamilj",
      "all": "Alla",
      "listLabel": "Ackordförlopp",
      "barCount_one": "{{count}} bar",
      "barCount_other": "{{count}} staplar",
      "chordCount_one": "{{count}} ackord",
      "chordCount_other": "{{count}} ackord",
      "noMatches": "Inga progressionsmatcher.",
      "footer": "Klicka för att ladda · ↑ ↓ gå igenom listan · Laddar ersätter {{target}} · Enter / Esc stängs"
    }
  },
  "i18n-next20": {
    "chordEditor": {
      "selected": "VALD",
      "root": "ROT",
      "type": "TYP",
      "previousInversion": "Tidigare inversion",
      "inversion_one": "INV {{count}}",
      "inversion_other": "INV {{count}}",
      "nextInversion": "Nästa inversion",
      "delete": "DELETE"
    },
    "bassPatchBrowser": {
      "title": "BL-1 plåster",
      "glyphLegend": "våg · filter · env · lfo",
      "timelineAuditionHint": "Tidslinjen spelar patchen.",
      "shortAuditionHint": "En kort basgång spelas på select.",
      "keysAuditionHint": "Spela på tangenterna för att höra patchar.",
      "wave": "Våga",
      "filter": "Filtrera",
      "env": "ENV",
      "lfo": "LFO",
      "reso": "Reso",
      "sustain": "Upprätthålla",
      "lfoDepth": "LFO djup",
      "off": "av",
      "envelope": "A/D/R"
    },
    "kitMixPanel": {
      "label": "Kit automix",
      "title": "KIT MIX",
      "listening": "LYSSNA {{percent}}%",
      "error": "FEL {{before}} → {{after}} dB",
      "needsTwoPads": "BEHÖVER TVÅ LJUDKADOR",
      "playThenLearn": "SPELA SÄTTET, SEN LÄR DIG",
      "reference": "Kit mix referens",
      "amountTitle": "Hur mycket av den monterade nivån rör sig för att använda",
      "amount": "Kit mix mängd",
      "stop": "STOPP",
      "relearn": "LÄRA OM",
      "learn": "LÄR",
      "apply": "ANSÖK",
      "undo": "ÅNgra",
      "spectrumLabel": "Kitspektrum mot referensen",
      "padMovesLabel": "Pad nivå flyttas",
      "kitEnergy": "{{percent}}% av satsens energi",
      "hold": "HÅLL"
    }
  },
  "i18n-next24": {
    "presetBrowser": {
      "mode": {
        "kept": "BEVARES",
        "audition": "AUDITION",
        "variant": "VARIANT",
        "bKept": "B · BEVAR"
      },
      "dialogLabel": "Förinställd webbläsare",
      "search": "Sök",
      "searchPresets": "Sök förinställningar",
      "role": "Roll",
      "character": "Karaktär",
      "collection": "Samling",
      "favorites": "favoriter",
      "user": "användare",
      "itemCount": "{{visible}} av {{total}}",
      "noMatches": "Ingenting matchar dessa filter. Rensa ett chip för att se mer.",
      "removeFavorite": "Ta bort {{name}} från favoriter",
      "addFavorite": "Lägg till {{name}} till favoriter",
      "untagged": "otaggat",
      "keep": "BEHÅLL",
      "revert": "ÅTERGÅ",
      "vary": "VARIERA",
      "phrase": "fras",
      "close": "STÄNG",
      "trackDeviceStarting": "Spårenheten startar.",
      "auditionPhraseOnSelect": "En kort fras spelas på select.",
      "playKeysToHear": "Spela på tangenterna för att höra förinställningar.",
      "wave": "Våga",
      "filter": "Filtrera",
      "off": "av",
      "resonance": "Reso",
      "sustain": "Upprätthålla",
      "lfoDepth": "LFO djup"
    },
    "wavetable": {
      "library": "BIBLIOTEK",
      "tableCount_one": "{{count}} TABELL",
      "tableCount_other": "{{count}} TABELLER",
      "new": "NYTT",
      "searchTables": "sök tabeller",
      "factory": "FABRIKEN",
      "user": "ANVÄNDARE",
      "duplicate": "duplicera",
      "rename": "byta namn",
      "delete": "ta bort"
    },
    "reverb": {
      "return": "{{source}} RETUR",
      "liveTail": "LEVANDE SVANS",
      "stereoLevel": "STEREO NIVÅ",
      "history": "3 s HISTORIA",
      "stereoCorrelationStatus": "Stereokorrelation {{status}}",
      "unavailableInSilence": "otillgänglig i tysthet",
      "visualDescription": "{{source}} {{state}}. Vänster retur {{left}}, höger retur {{right}}. Stereokorrelation {{correlation}}.",
      "active": "aktiv",
      "off": "av",
      "bypassed": "förbigås",
      "visualStereoReverb": "Visuell stereoreverb{{context}}",
      "contextSuffix": ", {{context}}",
      "title": "REVERB",
      "padSend": "PAD SKICKA",
      "sendOff": "SKICKA AV",
      "stereo": "STEREO",
      "bypass": "KRING OM",
      "stereoReverbTail": "Stereo reverb svans",
      "leftReturn": "L TILLBAKA",
      "rightReturn": "R TILLBAKA",
      "stereoCorrelation": "Stereokorrelation",
      "correlationTooltip": "Våt L/R-korrelation: +1 är mono, 0 är dekorrelaterad, −1 är motsatt polaritet",
      "correlation": "Korrelation",
      "sharedBusNote": "DELAD BUSSRETURNERING · KONTROLLER GÄLLER DENNA PAD"
    }
  },
  "timeline": {
    "timecode": {
      "currentTime": "Aktuell tid",
      "editAria": "{{label}}. Klicka för att skriva en tid eller en offset",
      "editTitle": "Klicka för att skriva en tidskod, eller +/- ramar för att flytta"
    }
  },
  "i18n-next44-fablesynth-controls": {
    "controlMenu": {
      "actions": "Kontrollåtgärder",
      "setModulationSource": "Ställ in moduleringskälla",
      "routePolarity": "Ruttens polaritet",
      "bipolar": "bipolär",
      "remove": "Ta bort {{route}}"
    },
    "deviceTabs": {
      "pages": "{{device}} sidor",
      "edit": "REDIGERA",
      "fx": "FX KEDJA",
      "lab": "LAB",
      "padFx": "PAD FX",
      "groupFx": "GROUP FX"
    },
    "knob": {
      "control": "{{label}} kontroll"
    },
    "modSourceChip": {
      "dragToControl": "Dra {{source}} till en kontroll"
    },
    "powerButton": {
      "power": "Kraft"
    },
    "stepper": {
      "previous": "Föregående",
      "next": "Nästa"
    },
    "vSlider": {
      "wavetablePosition": "Vågbart läge",
      "position": "POS"
    },
    "dynamics": {
      "low": "LÅG",
      "mid": "MID",
      "high": "HÖG",
      "active": "aktiv",
      "bypassed": "förbigås",
      "ottAria": "OTT {{state}}. Låg, medelhög, hög våtförstärkning: {{gains}} dB.",
      "compressorAria": "Kompressor {{state}}. Ingång {{input}}, utgång {{output}} dBFS. Förstärkningsminskning {{reduction}} dB.",
      "audioActivity": "{{kind}} ljudaktivitet",
      "input": "IN",
      "output": "UT",
      "auto": "AUTO",
      "autoCompensation": "Uppmätt automatisk nivåkompensering",
      "gainReduction": "Vinstminskning före automatisk kompensation"
    },
    "autoComp": {
      "listening": "LYSSNA {{percent}}%",
      "fitStatus": "{{threshold}} dB · {{ratio}}:1 · {{attack}}/{{release}} ms · ≈{{gainReduction}} dB GR{{bpm}}{{estimate}}{{tooQuiet}}",
      "estimate": "EST",
      "tooQuiet": "FÖR TYST FÖR DENNA STIL",
      "playThenLearn": "SPELA, SEN LÄR",
      "style": "Auto-komp stil",
      "depthHelp": "Skalar stilens förstärkningsminskning",
      "depth": "Autokomp djup",
      "histogram": "Histogram för ingångsnivå, tröskelvärde {{threshold}} dB",
      "stop": "STOPP",
      "relearn": "LÄRA OM",
      "learn": "LÄR",
      "apply": "ANSÖK",
      "undo": "ÅNgra",
      "styles": {
        "glue": "LIM",
        "glueHint": "Mild busssammanhållning, transienter passerar",
        "punch": "PUNCH",
        "punchHint": "Långsam attack släpper igenom träffen, snabb återhämtning",
        "level": "NIVÅ",
        "levelHint": "Jämna ut en del som hoppar mellan högt och tyst",
        "peaks": "TOPPAR",
        "peaksHint": "Fånga bara de högsta träffarna",
        "squash": "SQUASH",
        "squashHint": "Tät, uppenbar pumpning"
      }
    },
    "autoEq": {
      "noSignalTap": "INGEN SIGNAL KNAPP",
      "listening": "LYSSNA {{percent}}%",
      "moves": "{{change}} dB RÖRELSER",
      "playThenLearn": "SPELA, SEN LÄR",
      "reference": "Auto-EQ referens",
      "amountHelp": "Hur mycket av den uppmätta skillnaden som ska korrigeras",
      "amount": "Auto-EQ-mängd",
      "stop": "STOPP",
      "relearn": "LÄRA OM",
      "learn": "LÄR",
      "apply": "ANSÖK",
      "undo": "ÅNgra",
      "references": {
        "mix": "MIX · MODERN",
        "mixHint": "Balanserad klubba/elektronisk mastertilt",
        "warm": "MIX · VARM",
        "warmHint": "Mörkare topp, fylligare nedre ände",
        "bright": "MIX · LJUS",
        "brightHint": "Framåt närvaro och luft",
        "dub": "MIX · DUB",
        "dubHint": "Djup sub, mjuk och mörk topp",
        "pink": "PLATT · ROSA",
        "pinkHint": "Lika energi per oktav",
        "drums": "DEL · TRUMMOR",
        "drumsHint": "Sparkvikt, tight mids, öppen topp",
        "bass": "DEL · BASS",
        "bassHint": "Rejäl låg ände, liten topp",
        "lead": "DEL · BLY",
        "leadHint": "Mittfokus, fri från basen",
        "pad": "DEL · PAD",
        "padHint": "Mjukt och brett, lågt tunnat"
      }
    },
    "chorus": {
      "title": "Refräng",
      "stereo": "STEREO",
      "dry": "TORR",
      "bypass": "KRING OM",
      "active": "aktiv",
      "bypassed": "förbigås",
      "aria": "Refräng {{state}}. Modulationsförhandsvisning över två sekunder, inte en livemätare. Rate {{rate}} Hz. Vänsterfördröjning 12 plus eller minus {{left}} millisekunder; högerfördröjning 17 plus eller minus {{right}} millisekunder. Blanda {{mix}} procent.",
      "modulation": "MODULERING",
      "delay": "FÖRDRÖJNING"
    }
  },
  "i18n-next45-fablesynth-effects": {
    "common": {
      "active": "aktiv",
      "bright": "ljusa",
      "bypass": "KRING OM",
      "bypassed": "förbigås",
      "dark": "mörkt",
      "neutral": "neutral",
      "remove": "ta bort"
    },
    "drive": {
      "ariaLabel": "Kör",
      "chartAriaLabel": "{{type}} mättnad {{state}}, mängd {{amount}} procent, mix {{mix}} procent. Ton {{tone}}. Överförskurva och våt tonsvar.",
      "hardClipping": "Hård klippning",
      "saturation": "4× MÄTTNING",
      "saturationType": "Mättnadstyp",
      "smoothClipping": "Smidig mjuk klippning",
      "tapeSaturation": "Rundad tejpliknande mättnad",
      "transferMix": "ÖVERFÖRING / MIX",
      "wetTone": "VÅT TON"
    },
    "dynamics": {
      "autoCompTitle": "Autokomp: lär dig ingångsnivån och ställ in kompressorn",
      "autoGainFootnote": "AUTO GAIN · GR FÖRE AUTO · ~3 s HISTORIK",
      "compressorAriaLabel": "Kompressor",
      "input": "IN",
      "keyedFootnote": "KEYED · INGEN AUTO GAIN · GR FRÅN KEY",
      "levelGain": "NIVÅ / ± ÖKNING",
      "ottAriaLabel": "OTT multibandsdynamik",
      "ottFootnote": "120 Hz / 2,5 kHz · VÅT ÖKNING FÖRE AUTO · ±24 dB VISNING",
      "output": "UT",
      "sidechainOffline": "ENDAST SQ-4 — INGEN NYCKEL HÄR",
      "sidechain": "SIDOKEDJA",
      "sidechainSource": "Kompressor sidokedjekälla",
      "softKnee": "MJUKT KNÄ",
      "threeBand": "3 BAND"
    },
    "envelope": {
      "pages": "{{title}} sidor"
    },
    "filter": {
      "controls": "Filterkontroller",
      "power": "{{filter}} kraft",
      "title": "FILTER"
    },
    "keyboard": {
      "legato": "legato",
      "legatoTitle": "LEGATO: ett monotonskifte håller kuverten igång; av aktiverar dem igen",
      "monoMode": "monoläge",
      "octaveDown": "oktav ner",
      "octaveUp": "oktav upp"
    },
    "lab": {
      "ariaLabel": "Labeffekter",
      "chartAriaLabel": "{{name}} parameterbild, inte en livemätare",
      "tagline": {
        "crush": "BIT + RATE DECIMATOR, JITTERAD KLOCKA",
        "reso": "FYRA KAMMAR RINGAR VID ETT ACKORD",
        "shift": "FREKVENSSKIFT, SPIRALERANDE 1/16 EKO",
        "spray": "PITCH kornmoln, spridd + omvänd",
        "glitch": "TEMPO-SYNCED BEAT REPEAT MED TAPE DRIFT"
      }
    },
    "lfo": {
      "show": "visa LFO {{number}}",
      "slot": "LFO-kortplats {{slot}}"
    },
    "matrix": {
      "addRoute": "LÄGG TILL RUT",
      "empty": "Inga moduleringsvägar ännu.",
      "macros": "Makron",
      "polarityTitle": "UNI driver åt ena hållet, BI svänger åt båda hållen",
      "removeRoute": "Ta bort rutt {{route}}",
      "routeAmount": "Rutt {{route}} mängd",
      "routeAuxSource": "Rutt {{route}} aux source",
      "routeDestination": "Rutt {{route}} destination",
      "routePolarity": "Rutt {{route}} polaritet",
      "routeSource": "Rutt {{route}} källa",
      "routes": "Moduleringsvägar",
      "sources": "Modulationskällor",
      "title": "MOD MATRIX"
    },
    "osc": {
      "editWavetable": "redigera vågbar",
      "importDrawWavetable": "import / rita vågbar"
    },
    "echo": {
      "beatDivision": "Echo beat division",
      "chartAriaDelayLabel": "{{effect}} {{state}}. Tid {{time}}. Vänster retur {{left}}, höger retur {{right}}.",
      "chartAriaTapeLabel": "{{effect}} {{state}}. Tid {{time}}. Vänster retur {{left}}, höger retur {{right}}. Tape drift {{drift}}.",
      "delay": "Fördröjning",
      "driftTitle": "Faktisk delay-head-modulering från wow och fladder",
      "drift": "DRIFT",
      "history": "~3 s HISTORIA",
      "levelDrift": "NIVÅ / DRIFT",
      "liveReturn": "LIVE RETUR",
      "pingPongReturn": "PINGPONG RETUR",
      "returnAndDrift": "Stereoband eko retur och drift",
      "routing": "Echo routing",
      "pingPong": "PING PONG",
      "stereo": "STEREO",
      "stereoTapeEcho": "Stereoband eko",
      "sync": "SYNK",
      "syncedTimeTitle": "Tiden följer den valda taktindelningen",
      "tapeEcho": "Bandeko",
      "time": "TID",
      "visualizerAriaLabel": "{{name}} visualizer"
    },
    "wavetable": {
      "frames": "Ramar",
      "deleteFrame": "Ta bort ram",
      "addFrame": "Lägg till ram"
    },
    "limiter": {
      "ariaLabel": "Begränsare",
      "caption": "Tak {{ceiling}} dB",
      "displayAria": "Begränsare: ingångstopp {{input}} dB, utgångstopp {{output}} dB, förstärkningsreduktion {{reduction}} dB"
    }
  },
  "i18n-next48": {
    "common": {
      "audio": "LJUD",
      "browse": "BLÄDDRA",
      "off": "AV",
      "output": "UTGÅNG",
      "save": "SPARA",
      "scope": "OMFATTNING",
      "unsavedChanges": "osparade ändringar"
    },
    "knob": {
      "control": "{{label}} kontroll"
    },
    "stepper": {
      "next": "Nästa",
      "previous": "Föregående"
    },
    "slider": {
      "wavetablePosition": "Vågbart läge"
    },
    "filter": {
      "power": "Filtereffekt",
      "title": "FILTRERA"
    },
    "modulation": {
      "destination": "Mod {{route}} destination",
      "envDecay": "MOD ENV DEC {{value}}",
      "routeHint": "RUTA EN KÄLLA TILL NÅGON PAD PARAM",
      "source": "Mod {{route}} källa",
      "title": "MOD"
    },
    "pads": {
      "hint": "KLICKA FÖR ATT HÖRA · DUBBELKLICKA NAMN FÖR ATT BYTA NAMN",
      "rename": "Byt namn på pad {{number}}",
      "selectedOutput": "Vald pad-utgång",
      "title": "SKADOR"
    },
    "patch": {
      "label": "PATCH",
      "name": "Patchnamn",
      "next": "Nästa patch",
      "padPatch": "PAD PATCH",
      "previous": "Föregående patch",
      "selection": "Val av patch"
    },
    "kit": {
      "label": "KIT",
      "name": "Satsens namn",
      "next": "Nästa kit",
      "previous": "Tidigare kit",
      "selection": "Kit urval"
    },
    "fx": {
      "delay": "FÖRDRÖJNING",
      "group": "GROUP FX",
      "groupChannelStrip": "DR-1 trumgrupp kanallist",
      "groupChannelStripTitle": "TRUMGRUPPER KANAL STRIP",
      "pad": "PAD FX",
      "padInsert": "PAD FX INSERT",
      "pingPong": "PINGPONG",
      "postMix": "POST MIX",
      "power": "{{label}} kraft",
      "scope": "FX omfattning",
      "selectedPadEffects": "DR-1 valda padeffekter",
      "useGroupToLearn": "ANVÄND GROUP FX FÖR ATT LÄRA"
    },
    "bass": {
      "voiceMode": "MONO · SISTA NOTERING\nGLIDOR RIDER ENVS"
    },
    "keys": {
      "key": "Nyckel {{number}}",
      "playingHint": "LEGATO = SLIDE · SHIFT = ACCENT",
      "startHint": "SPELA EN KNAPP FÖR ATT STARTA ENHETEN",
      "title": "NYCKLAR"
    }
  },
  "i18n-next59": {
    "tracks": {
      "addTrack": "Lägg till spår",
      "track": "Spår",
      "newTrackFolder": "Ny spårmapp",
      "types": {
        "video": "Video",
        "audio": "Ljud",
        "overlay": "Överlägg",
        "subtitle": "Undertext",
        "midi": "MIDI",
        "chord": "Ackordspår"
      }
    },
    "rangeMenu": {
      "cut": "Klipp ut sektion",
      "copy": "Kopiera sektion",
      "paste": "Klistra in sektion vid spelhuvudet",
      "delete": "Ta bort sektion",
      "insertSilence": "Infoga tystnad",
      "duplicate": "Duplicera sektion",
      "clear": "Rensa intervall",
      "overlay": "Valt intervall över alla spår",
      "splitAtEdges": "Dela klipp vid intervallets kanter",
      "setLocators": "Ställ in in- och utpunkter efter intervall"
    },
    "clipMenu": {
      "insertSilence": "Infoga tystnad före markering",
      "deleteSection": "Ta bort sektion över alla spår",
      "duplicateSection": "Duplicera sektion över alla spår",
      "splitAtPlayhead": "Delad vid spelhuvudet",
      "editNotes": "Redigera anteckningar",
      "editVideo": "Redigera video...",
      "duplicate": "Duplicera",
      "splitKeepNotes": "Dela, behåll överlappande toner",
      "repeat": "Upprepa…",
      "repeatTitle": "Upprepa klipp",
      "repeatConfirm": "Upprepa",
      "renameConfirm": "Byt namn",
      "copies": "Kopior",
      "rename": "Byt namn…",
      "renameTitle": "Byt namn på klipp",
      "name": "Namn",
      "color": "Färg…",
      "colorTitle": "Klippfärg",
      "noColor": "Ingen färg",
      "removeTransition": "Ta bort övergången",
      "crossFadeIn": "Cross-fade in",
      "removeFades": "Ta bort blekning",
      "fadeInOut": "Tona in och ut",
      "detectBeats": "Upptäck beats",
      "regenerateClip": "Återskapa som nytt klipp",
      "unlock": "Lås upp",
      "lock": "Lås",
      "enable": "Aktivera",
      "disable": "Inaktivera",
      "replaceClip": "Byt ut klämman...",
      "sendToWorkflow": "Skicka till arbetsflöde...",
      "sendClipsToWorkflow_one": "Skicka klipp {{count}} till arbetsflöde...",
      "sendClipsToWorkflow_other": "Skicka {{count}} klipp till arbetsflödet...",
      "openNodeEditor": "Öppna i nodredigeraren",
      "unlink": "Ta bort länken",
      "delete": "Ta bort"
    },
    "fadeShapes": {
      "fadeIn": "Fade-in form",
      "fadeOut": "Fade-out form",
      "labels": {
        "linear": "Linjär",
        "sCurve": "S-kurva",
        "plus3dB": "+3 dB",
        "minus3dB": "-3 dB"
      },
      "hints": {
        "linear": "En rak ramp i nivå.",
        "sCurve": "Lättad i båda ändar, rakt igenom mitten.",
        "plus3dB": "Högre genom mitten — håller nivån över en korsande toning.",
        "minus3dB": "Tystare genom mitten — den mjuka delen av toningen varar längre."
      }
    },
    "script": {
      "add": "Lägg till skript",
      "remove": "Ta bort skript"
    },
    "controls": {
      "timelineView": "Tidslinjevy",
      "timelineZoom": "Tidslinjezoom",
      "zoomOut": "Zooma ut tidslinjen",
      "horizontalZoom": "Horisontell zoom",
      "zoomIn": "Zooma in tidslinjen",
      "zoomToFit": "Zooma för att passa",
      "trackHeight": "Spårhöjd",
      "decreaseTrackHeight": "Minska spårhöjden",
      "verticalZoom": "Vertikal zoom",
      "increaseTrackHeight": "Öka spårhöjden"
    },
    "folder": {
      "expand": "Expandera mappen {{name}}",
      "collapse": "Dölj mappen {{name}}",
      "name": "Mappnamn: {{name}}",
      "renameHint": "Dubbelklicka för att byta namn på mappen",
      "trackCount_one": "{{count}} spår",
      "trackCount_other": "{{count}} spår",
      "options": "Mappalternativ för {{name}}",
      "rename": "Byt namn på mapp",
      "ungroup": "Dela upp spår"
    },
    "vst": {
      "desktopOnly": "VST-instrument spelas i NodeTool-skrivbordsappen. I webbläsaren är det här spåret tyst.",
      "checking": "Letar efter VST-värden",
      "hostMissing": "VST-värden är inte installerad.",
      "plugin": "VST instrument",
      "choose": "Välj ett plugin-program",
      "missingPlugin": "{{name}} (inte installerat här)",
      "scanning": "Skanna plug-in mappar",
      "none": "Inga VST3-instrument hittades i standardmapparna för plug-in.",
      "openWindow": "Öppna plugin-fönstret",
      "closeWindow": "Stäng plugin-fönstret",
      "rescan": "Skanna om",
      "hint": "Ljudändringar som görs i plugin-fönstret sparas med tidslinjen. Klipp återges genom plugin-programmet när de spelas upp."
    }
  },
  "i18n-next73": {
    "keyframe": {
      "at": "Keyframe vid {{time}}",
      "dragToMove": "Dra för att flytta den här nyckelbildrutan"
    },
    "playhead": {
      "label": "Spelhuvud"
    },
    "scrollbar": {
      "horizontal": "Rulla tidslinjen horisontellt"
    },
    "ruler": {
      "marker": "Markör",
      "markerSeekHint": "{{label}} — klicka för att söka",
      "markerAt": "{{label}} vid {{time}}",
      "deleteMarker": "Ta bort markör {{label}}",
      "barsHint": "Staplar linjal — klicka eller dra för att ställa in spelhuvudet",
      "timeHint": "Tidslinjal – klicka eller dra för att ställa in spelhuvudet",
      "rangeStart": "Intervallstart",
      "rangeEnd": "Intervallslut"
    },
    "clip": {
      "fallbackName": "Klipp {{id}}",
      "label": "{{name}}{{disabled}}",
      "disabled": "(inaktiverad)",
      "fadeIn": "Tona in {{seconds}} sekunder",
      "fadeOut": "Tona ut {{seconds}} sekunder",
      "transitionLength": "Övergångslängd",
      "openEntranceAnimation": "Öppna entréanimeringskontroller",
      "openExitAnimation": "Öppna exit animeringskontroller",
      "openLoopAnimation": "Animeringskontroller för öppen loop och betoning",
      "loopHandle": "Dra för att loopa klippet",
      "trimStart": "Trim clip start",
      "trimEnd": "Trim klämmans ände",
      "locked": "Klipp låst"
    },
    "trackLane": {
      "locked": "Detta spår är låst.",
      "singleAsset": "Släpp en tillgång i taget på ett spår.",
      "unsupportedMedia": "Kan inte importera \"{{name}}\": mediatyp som inte stöds.",
      "audio": "ett ljud",
      "videoOrOverlay": "en video eller en överlagring",
      "incompatibleMedia": "Det går inte att släppa {{mediaType}}-tillgången på detta {{trackType}}-spår — använd {{expected}}-spåret.",
      "textClipName": "Text",
      "textClipContent": "Text",
      "label": "Spår: {{name}}"
    },
    "tracks": {
      "region": "Spår region",
      "undo": "Ångra ({{shortcut}})",
      "undoLabel": "Ångra",
      "redo": "Gör om ({{shortcut}})",
      "redoLabel": "Gör om",
      "generate": "Generate",
      "keyboardShortcuts": "Kortkommandon (?)",
      "resizeHeaders": "Ändra storlek på spårrubriker",
      "title": "Spår",
      "count": "{{count}} spår"
    }
  },
  "i18n-next79": {
    "clipTransform": {
      "transform": "Förvandla",
      "reset": "Återställ",
      "rotate180": "Vrid 180°",
      "rotate90CW": "Vrid 90° medurs",
      "rotate90CCW": "Vrid 90° moturs",
      "flipHorizontal": "Vänd horisontellt",
      "flipVertical": "Vänd vertikalt"
    },
    "reframeFocus": {
      "focusPoint": "Rama om fokuspunkten"
    },
    "tracking": {
      "selectSubject": "Välj spårningsämne",
      "trackedSubject": "Spårat ämne",
      "instructions": "Dra runt ett ämne. Enter skapar en ruta. Piltangenterna flyttar den. Alt- och piltangenterna ändrar storleken på den. Shift använder större steg. Ta bort rensar det. Escape stoppar valet."
    },
    "transformGizmo": {
      "handlesLabel": "Transformera handtag: piltangenterna flyttar klippet (Skift för 10 px), period återställs"
    }
  },
  "i18n-next77": {
    "bl1": {
      "ariaLabel": "BL-1 bassynth"
    },
    "wt1": {
      "ariaLabel": "WT-1 vågbar synth",
      "notPlaying": "Det här spåret spelar inte WT-1."
    },
    "wt1Body": {
      "pagesLabel": "WT-1 sidor",
      "tabs": {
        "edit": "REDIGERA",
        "fx": "FX KEDJA",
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
      "previous": "Föregående",
      "next": "Nästa"
    },
    "harmony": {
      "chordLane": {
        "ariaLabel": "Ackordspår {{track}}: klicka på en tom plats för att lägga till ett ackord",
        "chordAriaLabel": "{{chord}} ackord",
        "empty": "KLICKA FÖR ATT LÄGA TILL ETT ACKORD · ELLER LADDA EN PROGRESSION",
        "progression": "PROGRESSION",
        "snap": "Ackordsnäpp",
        "bar": "BAR",
        "beat": "BEAT",
        "target": "ACKORDEN I DE SYNLIGA STACKEN"
      },
      "scaleStrip": {
        "title": "SKALA",
        "modeLabel": "Skalläge",
        "modes": {
          "off": "AV",
          "key": "NYCKEL",
          "chords": "ACKORD"
        },
        "keyField": "NYCKEL",
        "keyAriaLabel": "Skala nyckel",
        "homeField": "HEM",
        "scaleField": "SKALA",
        "typeAriaLabel": "Skaltyp",
        "autoOption": "AUTO",
        "keyHint": "SKRIVNA ANMÄRKNINGAR KNAPP VID UPPSPELNING",
        "chordsHint": "VARJE ACKORD SÄTTAR SKALAN · LUCKOR ANVÄND HEM"
      },
      "chordRows": {
        "showNumerals": "Visa som romerska siffror",
        "preview": "Förhandsgranska",
        "tabHint": "Tab: nästa ackord, Skift+Tab: föregående",
        "signature": "Taktart",
        "chord": "Ackord",
        "menu": "Ackordåtgärder",
        "applyProgression": "Använd ackordföljd...",
        "detect": "Identifiera ackord från markeringen",
        "transpose": "Transponera ackord...",
        "clear": "Rensa ackord",
        "empty": "Inga ackord än. Be assistenten om en ackordföljd eller välj en.",
        "selectClip": "Markera först ett MIDI- eller ljudklipp.",
        "noTimeline": "Ingen tidslinje är öppen.",
        "pickerMode": "Ackordtyp",
        "triads": "Treklanger",
        "sevenths": "Septimackord",
        "symbol": "Ackordsymbol",
        "semitones": "Halvtoner",
        "transposeApply": "Transponera",
        "target": "ACKORDSPÅRET"
      }
    }
  },
  "i18n-next98": {
    "envelope": {
      "title": "ENV",
      "note": "FILTERANNONSEN · AMP ADSR",
      "filter": "FILTRERA",
      "accent": "ACCENT",
      "amp": "AMP"
    },
    "filter": {
      "title": "FILTRERA",
      "responseLabel": "LFO + ENV → CUT"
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
      "devicePages": "DR-1 sidor",
      "tabs": {
        "edit": "REDIGERA",
        "padFx": "PAD FX",
        "groupFx": "GROUP FX"
      },
      "noise": {
        "title": "BULLER/RING"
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
        "title": "PROV"
      },
      "fx": {
        "allPads": "ALLA 16 BADDER"
      },
      "kitBrowser": {
        "title": "DR-1 kit",
        "glyphLegend": "sparka · snara · hatt · toms",
        "audioOff": "Starta tidslinjeljudet för att höra kit.",
        "timelinePlaying": "Tidslinjen spelar kitet.",
        "auditionPlaying": "En en-takts groove spelar på utvalda.",
        "playPads": "Spela på pads för att höra kit.",
        "kick": "KICK",
        "snare": "SNARE",
        "hat": "HATT",
        "toms": "TOMS",
        "kickDecay": "Kickförfall",
        "snareDecay": "Snareförfall",
        "hatDecay": "Hatförfall",
        "tempo": "Tempo"
      },
      "padPatchBrowser": {
        "title": "DR-1 pad-lappar",
        "glyphLegend": "tonhöjd · förstärkare · filter · källa",
        "audioOff": "Starta tidslinjeljudet för att höra patchar.",
        "timelinePlaying": "Tidslinjen spelar blocket.",
        "auditionPlaying": "Tre träffar av den valda pad spelar på select.",
        "playPad": "Spela på pad för att höra patchar.",
        "pitch": "PITCH",
        "amp": "AMP",
        "filter": "FILTRERA",
        "source": "KÄLLA",
        "pitchEnv": "Pitch env",
        "ampDecay": "Amp sönderfall",
        "oscSample": "OSC / prov",
        "noiseRing": "Buller/ring",
        "off": "av"
      }
    }
  },
  "i18n-next112-timeline": {
    "tracks": {
      "emptyHint": "Dra media hit från biblioteket eller lägg till ett spår för att börja."
    },
    "preview": {
      "failureSummary": "Förhandsgranskning av tidslinjen misslyckades",
      "retry": "Försök att förhandsgranska igen",
      "automaticRecoveryFailed": "Automatisk återställning misslyckades. Din tidslinje är oförändrad.",
      "restarting": "Startar om förhandsgranskningen...",
      "videoFailure": "Videoförhandsgranskningen slutade avkodas. Kontrollera att källvideon är tillgänglig och spelbar.",
      "mediaFailure": "Förhandsgranskningsmedia kunde inte laddas. Kontrollera din anslutning och källtillgången.",
      "rendererFailure": "Förhandsvisningsrenderaren slutade fungera. Försök att förhandsgranska igen eller ladda om den här fliken.",
      "stale": "inaktuella",
      "bakeUnplayable": "baka ospelbart — live 3D",
      "generating": "genererar...",
      "renderingUnavailable": "Förhandsvisningsrendering är inte tillgänglig",
      "noMediaAt": "Ingen media på {{seconds}}s"
    }
  },
  "i18n-next116": {
    "fableSynth": {
      "tabs": {
        "edit": "REDIGERA",
        "fxChain": "FX KEDJA"
      },
      "pages": "{{device}} sidor",
      "controls": {
        "noise": "Buller"
      },
      "wavetableEditor": {
        "title": "VÅGTABEL → {{oscillator}}"
      },
      "bass": {
        "lfo": "LFO",
        "lfoNote": "→ AVSTÄNGNING · STÄNGLÅST",
        "accentSlide": "ACCENT · SLID",
        "accentHint": "HASTIGHET ≥ ACC VEL = ACCENT · ÖVERLAPPNING = SLID"
      },
      "effects": {
        "drive": "Kör",
        "chorus": "Refräng"
      },
      "actions": {
        "ok": "OK"
      },
      "presetBrowser": {
        "title": "WT-1 förinställningar"
      }
    }
  },
  "i18n-next119": {
    "trackLane": {
      "addText": "Lägg till text",
      "addMidiClip": "Lägg till MIDI-klipp",
      "addGeneratedClipHere": "Lägg till genererat klipp här...",
      "closeGap": "Tätt mellanrum",
      "addBlockoutSet": "Lägg till blockout-scen",
      "addBlockoutSetFailed": "Det gick inte att lägga till blockout-scenen: {{error}}"
    }
  },
  "transformWithWorkflow": {
    "open": "Förvandla med arbetsflöde..."
  },
  "timelineAutomation": {
    "groups": {
      "mixer": "Blandare",
      "clips": "Klipp på detta spår"
    },
    "params": {
      "volume": "Volym",
      "pan": "Panorera",
      "opacity": "Opacitet",
      "scale": "Skala",
      "positionX": "Position X",
      "positionY": "Position Y",
      "rotation": "Rotation",
      "brightness": "Ljusstyrka",
      "contrast": "Kontrast",
      "saturation": "Mättnad",
      "hue": "Nyans",
      "blur": "Oskärpa"
    },
    "showLanes": "Visa automationsbanor",
    "hideLanes": "Dölj automationsbanor",
    "addLane": "Automatisera en parameter",
    "turnOff": "Stäng av körfältet",
    "turnOn": "Slå på körfältet",
    "removeLane": "Ta bort körfältet",
    "missingTarget": "Borttagen enhet",
    "laneLabel": "Automationsfil: {{name}}",
    "deletePoint": "Ta bort punkt",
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
      "extendUp": "Utöka markering uppåt",
      "extendDown": "Utöka markering nedåt"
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
      "moreOptions": "Förhandsgranskningsalternativ",
      "stepFrameHint": "←/→ bildruta",
      "volume": "Volym"
    },
    "toolbar": {
      "moreTools": "Fler verktyg",
      "view": "Visa",
      "barsRuler": "Taktlinjal",
      "trackHeight": "Spårhöjd"
    },
    "trackHeader": {
      "moreActions": "Spåråtgärder",
      "targetTrack": "Målspår",
      "syncLock": "Synklås",
      "effectsChain": "Effektkedja",
      "automation": "Automatisering"
    }
  }
};
