export default {
  "common": {
    "save": "Zapisz",
    "cancel": "Anuluj"
  },
  "batch2_25": {
    "common": {
      "apply": "Zastosuj"
    },
    "audioGain": {
      "title": "Wzmocnienie dźwięku",
      "change": "Zmień",
      "setGainTo": "Ustaw wzmocnienie na",
      "adjustGainBy": "Dostosuj wzmocnienie poprzez",
      "gain": "Zysk",
      "rangeError": "Wprowadź wartość od {{min}} do {{max}} dB.",
      "noAudio": "Żaden z wybranych klipów nie ma dźwięku.",
      "appliesToOne": "Dotyczy wybranego klipu.",
      "appliesToMany_one": "Dotyczy klipu {{count}} z dźwiękiem.",
      "appliesToMany_other": "Dotyczy klipów {{count}} z dźwiękiem.",
      "appliesToMany_few": "Dotyczy {{count}} klipów z dźwiękiem.",
      "appliesToMany_many": "Dotyczy {{count}} klipów z dźwiękiem."
    },
    "pasteAttributes": {
      "title": "Wklej atrybuty",
      "confirm": "Wklej",
      "from": "Od „{{name}}”",
      "empty": "Skopiowany klip nie zawiera niczego, co te klipy mogą pomieścić.",
      "groups": {
        "motion": "Ruch (pozycja, skala, obrót, kadrowanie, narożniki)",
        "opacity": "Tryb krycia i mieszania",
        "effects": "Efekty wideo",
        "animations": "Animacje i klatki kluczowe",
        "speed": "Prędkość",
        "volume": "Objętość",
        "audioEffects": "Efekty dźwiękowe"
      }
    },
    "speedDuration": {
      "title": "Szybkość/czas trwania klipu",
      "speed": "Prędkość",
      "duration": "Czas trwania",
      "rangeError": "{{min}}–{{max}}%",
      "ripple": "Edycja tętnienia, przesuwanie końcowych klipów",
      "multipleClips_one": "Wszystkie klipy {{count}} mają tę prędkość. Czas trwania jest zgodny z długością klipu.",
      "multipleClips_other": "Wszystkie klipy w wersji {{count}} przyjmują tę prędkość. Czas trwania jest zgodny z długością każdego klipu.",
      "multipleClips_few": "Wszystkie {{count}} klipy mają tę prędkość. Czas trwania jest zgodny z długością każdego klipu.",
      "multipleClips_many": "Wszystkie {{count}} klipów ma tę prędkość. Czas trwania jest zgodny z długością każdego klipu."
    }
  },
  "batch2_26": {
    "daw": {
      "dock": {
        "noClipOpen": "Żaden klip nie jest otwarty",
        "noClipOpenDescription": "Kliknij dwukrotnie klip MIDI, aby tutaj edytować jego nuty.",
        "editSelectedClip": "Edytuj wybrany klip",
        "mixer": "Mikser",
        "devices": "Urządzenia",
        "pianoRoll": "Rolka fortepianowa",
        "harmony": "Harmonia",
        "ariaLabel": "Stacja dokująca DAW",
        "dock": "Dok"
      },
      "mixer": {
        "title": "Mikser",
        "channels": "Kanały",
        "emptyTitle": "Brak ścieżek audio i MIDI",
        "emptyDescription": "Dodaj ścieżkę audio lub MIDI, aby ją tutaj zmiksować.",
        "levelEdit": "{{channel}} poziom {{level}}, edycja",
        "levelDb": "{{channel}} poziom w dB",
        "channelAriaLabel": "{{channel}} kanał",
        "openInstrument": "Otwórz {{instrument}}",
        "openTrackInstrument": "Otwórz instrument {{channel}}, {{instrument}}",
        "stereoOut": "Wyjście stereo",
        "pan": "{{channel}} patelnia",
        "unmuteChannel": "Wyłącz wyciszenie {{channel}}",
        "muteChannel": "Wycisz {{channel}}",
        "unsolo": "Niesolo",
        "solo": "Samotnie",
        "unsoloChannel": "Unsolo {{channel}}",
        "soloChannel": "Solo {{channel}}"
      },
      "transport": {
        "masterLevel": "Poziom mistrzowski",
        "toolbar": "Transportu",
        "returnToStart": "Wróć do początku",
        "pause": "Pauza",
        "play": "Zagraj",
        "stopAndReturn": "Zatrzymaj się i wróć do startu",
        "stop": "Zatrzymaj się",
        "loopOn": "Loop on: odtwarza zakres od wejścia do wyjścia",
        "loopOff": "Zapętl zaznaczenie lub paski na ekranie",
        "loop": "Pętla",
        "metronomeOn": "Metronom włączony",
        "metronomeOff": "Metronom wyłączony",
        "metronome": "Metronom",
        "position": "Pozycja",
        "barsBeatsTicks": "Takty, beaty i takty",
        "timecode": "Kod czasowy",
        "tempoBpm": "Tempo w BPM",
        "timeSignature": "Sygnatura czasowa",
        "unmute": "Wyłącz wyciszenie",
        "mute": "Wycisz",
        "volume": "Objętość",
        "master": "Mistrz"
      },
      "effects": {
        "noEditor": "Ten efekt nie ma jeszcze edytora.",
        "add": "Dodaj efekt"
      },
      "devices": {
        "loading": "Ładowanie {{label}}",
        "channel": "Kanał",
        "audio": "Dźwięk",
        "noChannelSelected": "Nie wybrano kanału",
        "noChannelSelectedDescription": "Wybierz ścieżkę audio lub MIDI albo ścieżkę główną, aby zobaczyć jej urządzenia.",
        "deviceChain": "Łańcuch urządzeń"
      }
    }
  },
  "batch2_27": {
    "panels": {
      "daw": "DAW",
      "program": "Program",
      "source": "Źródło",
      "timeline": "Oś czasu",
      "script": "Skrypt",
      "inspector": "Inspektor",
      "shot": "Strzał",
      "instruments": "Instrumenty",
      "assistant": "Asystent",
      "history": "Historia",
      "code": "Kod",
      "storyboard": "Storyboard",
      "effectControls": "Ustawienia efektów",
      "motion": "Ruch",
      "color": "Kolor",
      "ai": "AI"
    },
    "unavailable": {
      "tracks": "Tryb DAW ma własny widok ścieżki. Wyłącz tę opcję (Alt+M), aby otworzyć panel Oś czasu.",
      "source": "Wybierz zasób w Zasobach, aby otworzyć go w Źródle.",
      "shot": "Wybierz klip ujęcia, aby otworzyć panel Ujęcia.",
      "instruments": "Dodaj ścieżkę MIDI, aby używać instrumentów.",
      "code": "Ta oś czasu nie ma kodu.",
      "transcript": "Ta oś czasu nie ma scenariusza.",
      "generic": "Panel {{panel}} nie ma jeszcze nic do pokazania."
    }
  },
  "i18n-cont-inspector-02": {
    "keyframes": {
      "properties": {
        "opacity": "Nieprzezroczystość",
        "position": "Pozycja",
        "scale": "Skala",
        "rotation": "Obrót",
        "orbit": "Orbita",
        "fieldOfView": "Pole widzenia",
        "zoom": "Powiększ",
        "cameraPosition": "Pozycja",
        "cameraTarget": "Cel",
        "cameraLens": "Obiektyw",
        "cameraRoll": "Przechył"
      },
      "inputs": {
        "opacity": "Nieprzezroczystość",
        "positionX": "Pozycja X",
        "positionY": "Pozycja Y",
        "scaleX": "Skala X",
        "scaleY": "Skala Y",
        "rotationDegrees": "Obrót w stopniach",
        "cameraAzimuth": "Azymut kamery",
        "cameraElevation": "Wysokość kamery",
        "cameraFieldOfView": "Pole widzenia kamery",
        "cameraZoom": "Zoom aparatu",
        "cameraPositionX": "Pozycja kamery X",
        "cameraPositionY": "Pozycja kamery Y",
        "cameraPositionZ": "Pozycja kamery Z",
        "cameraTargetX": "Cel kamery X",
        "cameraTargetY": "Cel kamery Y",
        "cameraTargetZ": "Cel kamery Z",
        "cameraLens": "Obiektyw kamery w milimetrach",
        "cameraRoll": "Przechył kamery w stopniach"
      },
      "easing": {
        "linear": "Liniowy",
        "easeIn": "Spokojnie",
        "easeOut": "Uspokój się",
        "easeInOut": "Z łatwością wchodź i wychodź",
        "hold": "Trzymaj"
      },
      "laneLabel": "{{property}} klatki kluczowe",
      "keyframeAt": "{{property}} klatka kluczowa w {{time}}",
      "keyframeTooltip": "Przeciągnij, aby powtórzyć czas. Kliknij prawym przyciskiem myszy, aby złagodzić lub usunąć.",
      "keyframeMenuLabel": "{{property}} opcje klatek kluczowych",
      "deleteKeyframe": "Usuń klatkę kluczową",
      "movePlayheadToAnimate": "Przesuń głowicę nad klipem, aby wykonać animację",
      "stopAnimatingTooltip": "Zatrzymaj animację {{property}}",
      "animateTooltip": "Animuj {{property}}",
      "stopAnimatingLabel": "Zatrzymaj animację {{property}}",
      "animateLabel": "Animuj {{property}}",
      "previousKeyframe": "Poprzednia klatka kluczowa",
      "deleteAtPlayhead": "Usuń klatkę kluczową z głowicy odtwarzania",
      "addAtPlayhead": "Dodaj klatkę kluczową w głowicy odtwarzania",
      "deletePropertyKeyframe": "Usuń klatkę kluczową {{property}}",
      "addPropertyKeyframe": "Dodaj klatkę kluczową {{property}}",
      "nextKeyframe": "Następna klatka kluczowa"
    }
  },
  "i18n-cont-music-09": {
    "effects": {
      "labels": {
        "gain": "Zysk",
        "eq3": "3-pasmowy korektor",
        "filter": "Filtruj",
        "compressor": "Sprężarka",
        "colorCorrection": "Kolor",
        "videoBlur": "Rozmycie",
        "sharpen": "Wyostrz",
        "vignette": "Winieta",
        "chromaKey": "Klucz chrominancji",
        "eq": "EQ",
        "ott": "OTT",
        "comp": "Sprężarka",
        "drive": "Jedź",
        "lab": "Laboratorium",
        "chorus": "Chór",
        "echo": "Echo taśmy",
        "reverb": "Pogłos",
        "limiter": "Ogranicznik"
      },
      "parameters": {
        "gainDb": "Zysk",
        "frequency": "Częstotliwość",
        "q": "Pytanie",
        "attackMs": "Atak",
        "releaseMs": "Zwolnij",
        "kneeDb": "Kolano",
        "brightness": "Jasność",
        "contrast": "Kontrast",
        "saturation": "Nasycenie",
        "hue": "Odcień",
        "temperature": "Temperatura",
        "tint": "Odcień",
        "shadows": "Cienie",
        "highlights": "Najważniejsze",
        "radius": "Promień",
        "amount": "Kwota",
        "threshold": "Próg",
        "intensity": "Intensywność",
        "softness": "Miękkość",
        "tolerance": "Tolerancja",
        "spill": "Rozlanie",
        "thresholdDb": "Próg"
      },
      "mode": "Tryb",
      "filter": {
        "lowPass": "Dolnoprzepustowy",
        "highPass": "Górnoprzepustowy",
        "bandPass": "Pasmo przepustowe"
      },
      "eq": {
        "band": "Zespół {{band}}",
        "bands": {
          "low": "Niski",
          "mid": "Środek",
          "high": "Wysoka"
        },
        "lowShelf": "Niska półka",
        "midPeak": "Średni szczyt",
        "highShelf": "Wysoka półka",
        "curveHelp": "Przeciągnij uchwyty, aby ustawić częstotliwość i wzmocnienie. Przewiń środkowy uchwyt, aby zmienić Q.",
        "curveHint": "Przeciągnij pasma · przewiń do połowy, aby wyświetlić Q"
      },
      "frequencyShort": "Częstotliwość",
      "q": "Pytanie",
      "compressor": {
        "ratio": "Stosunek",
        "curveHelp": "Przeciągnij T, aby ustawić próg, R, aby ustawić współczynnik. Przewiń T, aby zmienić szerokość kolana.",
        "curveHint": "Przeciągnij T = próg · R = współczynnik · przewiń T = kolano"
      },
      "chromaKeyColor": "Kolor klucza",
      "reorderHelp": "Przeciągnij, aby zmienić kolejność, lub użyj klawiszy Alt + strzałki",
      "reorder": "Zmień kolejność efektu {{label}}",
      "removeHelp": "Usuń efekt",
      "remove": "Usuń efekt {{label}}",
      "fxChain": "Łańcuch FX",
      "dspChain": "Łańcuch DSP",
      "add": "Dodaj",
      "emptyPrefix": "Żadnych efektów. Kliknij",
      "emptySuffix": "aby wstawić jeden."
    }
  },
  "i18n-next3": {
    "timeline": {
      "projectSettings": {
        "title": "Ustawienia projektu",
        "apply": "Zastosuj",
        "canvasSize": "Rozmiar płótna",
        "canvasPreset": "Ustawienia wstępne płótna",
        "width": "Szerokość",
        "height": "Wysokość",
        "frameRate": "Liczba klatek na sekundę",
        "frameRatePreset": "Wstępnie ustawiona liczba klatek na sekundę",
        "tempo": "Tempo",
        "beatsPerBar": "Uderzenia na takt",
        "beatUnit": "Jednostka pokonania",
        "beatOneAt": "Pokonaj jednego w",
        "zeroOrMore": "0 lub więcej",
        "custom": "Niestandardowe…",
        "resolutions": {
          "1920x1080": "1080p — 1920 × 1080 (16:9)",
          "1280x720": "720p — 1280 × 720 (16:9)",
          "3840x2160": "4K UHD — 3840 × 2160 (16:9)",
          "1080x1920": "Pionowo — 1080 × 1920 (9:16)",
          "1080x1080": "Kwadrat — 1080 × 1080 (1:1)",
          "1080x1350": "Portret — 1080 × 1350 (4:5)"
        },
        "parts_one": "Partia {{count}} zachowuje te same nuty i gra z nową szybkością. Klip rozciąga się wokół pierwszego rytmu. Klipy obrazu i dźwięku pozostają tam, gdzie są.",
        "parts_other": "Twoje partie {{count}} zachowują te same nuty i grają z nową prędkością. Klipy rozciągają się wokół pierwszego. Klipy obrazu i dźwięku pozostają tam, gdzie są.",
        "clips_one": "klip",
        "clips_other": "klipy",
        "midiNote_one": "Twoja partia {{count}} zachowuje te same nuty i jest odtwarzana z nową szybkością — klip rozciąga się wokół pierwszego taktu. Klipy obrazu i dźwięku pozostają tam, gdzie są.",
        "midiNote_other": "Twoje partie {{count}} zachowują te same nuty i grają z nową prędkością — klipy rozciągają się wokół jednego rytmu. Klipy obrazu i dźwięku pozostają tam, gdzie są.",
        "canvasHelp": "Dotyczy podglądu i eksportowanego wideo. Istniejące klipy zachowują własną rozdzielczość źródłową i są skalowane w celu dopasowania do obszaru roboczego.",
        "parts_few": "Twoje {{count}} partie zachowują te same nuty i grają z nową szybkością. Klipy rozciągają się wokół pierwszego. Klipy obrazu i dźwięku pozostają tam, gdzie są.",
        "parts_many": "Twoje {{count}} partii zachowuje te same nuty i gra z nową szybkością. Klipy rozciągają się wokół pierwszego. Klipy obrazu i dźwięku pozostają tam, gdzie są.",
        "clips_few": "klipy",
        "clips_many": "klipy",
        "midiNote_few": "Twoje {{count}} partie zachowują te same nuty i grają z nową prędkością — klipy rozciągają się wokół pierwszej nuty. Klipy obrazu i dźwięku pozostają tam, gdzie są.",
        "midiNote_many": "Twoje {{count}} partii zachowuje te same nuty i gra z nową prędkością — klipy rozciągają się wokół pierwszej nuty. Klipy obrazu i dźwięku pozostają tam, gdzie są."
      },
      "adaptFormat": {
        "trackUnavailable": "Aby skorzystać z opcji „Podążaj za wybranym obiektem”, najpierw śledź obiekt.",
        "smartUnavailable": "Inteligentne ponowne kadrowanie wymaga aktualnej ścieżki tematycznej lub autorskiego kadrowania dla każdego klipu wizualnego. Używaj Centrum, dopóki nie pojawią się te sygnały.",
        "title": "Dostosuj format",
        "createPlural_one": "Stwórz adaptację",
        "createPlural_other": "Twórz adaptacje",
        "createSingular": "Stwórz adaptację",
        "original": "Oryginał",
        "targetFormats": "Formaty docelowe",
        "strategy": "Strategia",
        "center": "Centrum",
        "smartReframe": "Inteligentne przeramowanie",
        "followObject": "Podążaj za wybranym obiektem",
        "reframeSubject": "Zmień temat",
        "safeMargin": "Bezpieczny margines",
        "note": "Nowe sekwencje mają wspólne media źródłowe. Rozmiar oryginalnej edycji nie jest zmieniany.",
        "createPlural_few": "Twórz adaptacje",
        "createPlural_many": "Twórz adaptacje"
      },
      "history": {
        "saveTypes": {
          "manual": "Instrukcja",
          "autosave": "Automat",
          "restore": "Przywróć"
        },
        "restoreVersionLabel": "Przywróć wersję {{version}}",
        "deleteVersionLabel": "Usuń wersję {{version}}",
        "restore": "Przywróć",
        "delete": "Usuń",
        "saveAction": "zapisz wersję",
        "restoreAction": "przywróć tę wersję",
        "deleteAction": "usuń tę wersję",
        "saving": "Zapisuję…",
        "saveVersion": "Zapisz wersję",
        "title": "Historia",
        "loading": "Ładowanie wersji",
        "loadError": "Nie udało się załadować wersji",
        "loadErrorSummary": "Nie udało się wczytać wersji osi czasu",
        "emptyTitle": "Nie ma jeszcze wersji",
        "emptyDescription": "Zapisz wersję, aby wykonać migawkę sekwencji, do której będziesz mógł wrócić.",
        "saveDialogTitle": "Zapisz wersję",
        "nameLabel": "Imię (opcjonalnie)",
        "snapshotHelp": "Rejestruje sekwencję taką, jaka jest w tej chwili.",
        "restoreQuestion": "Przywrócić?",
        "restoreVersionQuestion": "Przywrócić v{{version}}?",
        "restoreDescription": "Spowoduje to zastąpienie bieżących ścieżek, klipów i znaczników tą migawką.",
        "restoreHelp": "Najpierw zapisywana jest migawka bieżącego stanu, dzięki czemu można cofnąć przywracanie z tej listy.",
        "deleteQuestion": "Usunąć?",
        "deleteVersionQuestion": "Usunąć v{{version}}?",
        "deleteWarning": "Tej akcji nie można cofnąć."
      },
      "tools": {
        "select": "Wybierz",
        "cut": "Cięcie",
        "ripple": {
          "label": "Edycja Ripple",
          "description": "Przeciągnij krawędź. Późniejsze klipy następują, więc nie ma przerwy"
        },
        "rippleDescription": "Przycina i usuwa zamyka lukę",
        "dropMode": "Tryb upuszczania",
        "overwrite": "Zastąp",
        "overwriteDescription": "Kropla zastępuje to, co zakrywa",
        "insert": "Wstaw",
        "insertDescription": "Upuszczenie powoduje przesunięcie późniejszych klipów w prawo (lub Ctrl+przeciągnięcie w dowolnym trybie)",
        "overlap": "Nakładanie się",
        "overlapDescription": "Kropla kumuluje się i zanika",
        "snap": "Pstryknięcie",
        "snapDescription": "Przytrzymaj klawisz Alt podczas przeciągania, aby pominąć",
        "bars": "Bary",
        "barsDescription": "Linijka liczy takty i uderzenia, a nie sekundy",
        "gridDivision": "Podział siatki",
        "linked": "Połączone",
        "linkedDescription": "Wideo i jego dźwięk poruszają się razem",
        "follow": "Śledź",
        "followDescription": "Utwory przewijają się, aby podczas odtwarzania głowica była widoczna",
        "trackSelect": {
          "label": "Wybierz utwór",
          "description": "Kliknij, aby wybrać każdy klip od tego miejsca. Shift: tylko ten utwór"
        },
        "trackSelectBackward": {
          "label": "Wybierz ścieżkę wstecz",
          "description": "Kliknij, aby zaznaczyć wszystkie klipy aż do tego miejsca. Shift: tylko ten utwór"
        },
        "roll": {
          "label": "Edycja krocząca",
          "description": "Przeciągnij cięcie. Klips na nim rezygnuje z tego, co zyskuje ten"
        },
        "rateStretch": {
          "label": "Rozciągnięcie stawki",
          "description": "Przeciągnij krawędź. Szybkość klipu zmienia się, aby wypełnić nową długość"
        },
        "slip": {
          "label": "Poślizg",
          "description": "Przeciągnij klip, aby zmienić odtwarzaną część jego źródła"
        },
        "slide": {
          "label": "Przesuń",
          "description": "Przeciągnij klip wzdłuż jego ścieżki. Klipy po obu stronach przycinają się"
        },
        "hand": {
          "label": "Ręka",
          "description": "Przeciągnij, aby przewinąć oś czasu"
        },
        "zoom": {
          "label": "Powiększ",
          "description": "Kliknij, aby powiększyć ten punkt. Kliknięcie klawiszem Alt powoduje oddalenie"
        }
      }
    }
  },
  "i18n-next6": {
    "common": {
      "back": "Powrót",
      "cancel": "Anuluj",
      "delete": "Usuń",
      "save": "Zapisz",
      "search": "Szukaj"
    },
    "preview": {
      "autoQuality": "Automatyczny ({{quality}})",
      "exitFullscreen": "Wyjdź z pełnego ekranu",
      "framesPerSecond_one": "{{count}} fps",
      "framesPerSecond_other": "{{count}} kl./s",
      "full": "Pełny",
      "fullscreen": "Pełny ekran",
      "half": "Połowa",
      "goToStart": "Przejdź do startu",
      "goToEnd": "Przejdź do końca",
      "loop": "Pętla",
      "loopOnDescription": "Loop on: odtwarzanie powtarza zakres od wejścia do wyjścia",
      "loopPlayback": "Odtwarzanie w pętli",
      "mute": "Wycisz",
      "nextClipBoundary": "Następna granica klipu",
      "pause": "Pauza",
      "play": "Zagraj",
      "previewArea": "Obszar podglądu",
      "previewQuality": "Podgląd jakości",
      "previousClipBoundary": "Poprzednia granica klipu",
      "quarter": "ćwiartka",
      "scrubTimeline": "Oś czasu szorowania",
      "showMatte": "Pokaż mat",
      "showSubjectMatte": "Pokaż temat wybranego klipu zamiast ramki",
      "stepBackOneFrame": "Cofnij się o jedną klatkę",
      "stepForwardOneFrame": "Krok do przodu o jedną klatkę",
      "stop": "Zatrzymaj się",
      "stopAndReturnToStart": "Zatrzymaj się i wróć do startu",
      "transport": "Transportu",
      "unmute": "Wyłącz wyciszenie",
      "volume": "Objętość",
      "framesPerSecond_few": "{{count}} kl./s",
      "framesPerSecond_many": "{{count}} kl./s"
    },
    "trackHeader": {
      "clickToRename": "Kliknij, aby zmienić nazwę",
      "deleteTrack": "Usuń utwór",
      "deleteTrackQuestion": "Usunąć utwór?",
      "dragToReorder": "Przeciągnij, aby zmienić kolejność utworów",
      "duplicateTrack": "Zduplikowany utwór",
      "editInstrument": "Edytuj instrument",
      "effectsChainEmpty": "Łańcuch efektów (pusty)",
      "effectsChain_one": "Łańcuch efektów (efekt {{count}})",
      "effectsChain_other": "Łańcuch efektów ({{count}} efektów)",
      "hideEffectsChain": "Ukryj łańcuch efektów",
      "hideTrack": "Ukryj utwór",
      "insertTrackAbove": "Wstaw utwór {{type}} powyżej",
      "insertTrackBelow": "Wstaw utwór {{type}} poniżej",
      "instrumentFor": "Instrument dla {{name}}",
      "presetFor": "Zaprogramowane dla {{name}}",
      "lockTrack": "Zablokuj ścieżkę",
      "moveToFolder": "Przejdź do {{name}}",
      "mute": "Wycisz",
      "newFolderWithTrack": "Nowy folder z tym utworem",
      "notTargetedDescription": "Niekierowane: zmiany w głowicy odtwarzania i wklejanie pomijają ten utwór. Kliknij, aby kierować.",
      "removeFromFolder": "Usuń z folderu",
      "rename": "Zmień nazwę",
      "reorderTrack": "Zamów ponownie {{name}}",
      "resizeTrackHeight": "Zmień wysokość ścieżki",
      "showEffectsChain": "Pokaż łańcuch efektów",
      "showTrack": "Pokaż utwór",
      "solo": "Samotnie",
      "syncLockOffDescription": "Blokada synchronizacji wyłączona: fale na innych ścieżkach pozostawiają tę ścieżkę na miejscu. Kliknij, aby włączyć.",
      "syncLockOnDescription": "Blokada synchronizacji włączona: fale na innych ścieżkach przesuwają tę. Kliknij, aby wyłączyć.",
      "targetTrack": "Docelowy utwór {{type}} {{index}}",
      "targetedDescription": "Ukierunkowane: zmiany w głowicy odtwarzania, zmiany źródłowe i wklejanie wykorzystują tę ścieżkę. Kliknij, aby anulować kierowanie.",
      "trackAndClipsDeleted": "Utwór „{{name}}” i wszystkie jego klipy zostaną usunięte.",
      "trackName": "Nazwa utworu: {{name}}",
      "trackTypeIndex": "{{type}} utwór {{index}}",
      "turnSyncLockOff": "Wyłącz blokadę synchronizacji",
      "turnSyncLockOn": "Włącz blokadę synchronizacji",
      "typeIndex": "{{type}} {{index}}",
      "unlockToDelete": "Odblokuj utwór „{{name}}” i jego klipy, aby go usunąć",
      "unlockTrack": "Odblokuj ścieżkę",
      "unmute": "Wyłącz wyciszenie",
      "unsolo": "Niesolo",
      "effectsChain_few": "Łańcuch efektów ({{count}} efekty)",
      "effectsChain_many": "Łańcuch efektów ({{count}} efektów)"
    }
  },
  "i18n-next15": {
    "wavetable": {
      "decoding": "Dekodowanie…",
      "decodeFailed": "Dekodowanie nie powiodło się: {{error}}",
      "audioMetadata": "{{duration}} s · {{sampleRate}} Hz · {{samples}} próbki",
      "maxFrames_one": "Maksymalna ramka {{count}}",
      "maxFrames_other": "Maksymalnie {{count}} klatki",
      "close": "Zamknij",
      "drawTab": "Narysuj",
      "importAudio": "Importuj dźwięk",
      "name": "Imię",
      "readOnlyHint": "Tylko do odczytu (fabrycznie). Duplikuj do edycji.",
      "drawHint": "Przeciągnij, aby narysować wybraną ramkę. POS zmienia się poprzez klatki podczas gry.",
      "seed": "Nasiona",
      "sine": "Sinus",
      "saw": "Widziałem",
      "square": "Kwadrat",
      "triangle": "Trójkąt",
      "pen": "Pióro",
      "smooth": "Gładka",
      "snap": "Pstryknięcie",
      "clear": "Jasne",
      "updateTable": "Aktualizuj tabelę",
      "createTable": "Utwórz tabelę",
      "file": "Plik",
      "singleCycle": "Pojedynczy cykl",
      "autoDetect": "Automatyczne wykrywanie",
      "fixedLength": "Stała długość",
      "cycle": "Cykl",
      "samplesPerFrame": "próbki / ramka",
      "loadAudioToBegin": "Aby rozpocząć, załaduj plik audio",
      "audioModeHelp": "Pojedynczy cykl: cały klip = 1 klatka. Automatyczne wykrywanie: szacunkowa wysokość, kawałek na cykl. Stała długość: pokrój co N próbek. Do {{count}} klatek.",
      "loadFrames": "Załaduj ramki →",
      "previousPreset": "Poprzednie ustawienie wstępne",
      "presetName": "Zaprogramowana nazwa",
      "preset": "Wstępnie ustawione",
      "custom": "Niestandardowe",
      "factory": "Fabryka",
      "user": "Użytkownik",
      "unsavedChanges": "Niezapisane zmiany",
      "nextPreset": "Następne ustawienie wstępne",
      "browse": "Przeglądaj",
      "save": "Zapisz",
      "scope": "Zakres",
      "spectrum": "Widmo",
      "midi": "MIDI",
      "voices_one": "Głos",
      "voices_other": "Głosy",
      "eqLabel": "Czteropasmowy korektor parametryczny",
      "fourBand": "4 zespół",
      "bypass": "Obejście",
      "autoEqTitle": "Auto-EQ: dopasuj widmo do wzorca",
      "selectEqBand": "Wybierz pasmo EQ",
      "selectEqBandNumber": "Wybierz pasmo EQ {{count}}",
      "eqResponseLabel": "Odpowiedź korektora. Przeciągnij węzły, aby ustawić częstotliwość i wzmocnienie.",
      "eqCorrectionTitle": "Poprawka, która dokładnie pasowałaby do odniesienia",
      "bypassedSuffix": ", ominięty",
      "eqBandDetails": "Pasmo EQ {{count}}, {{frequency}}, {{gain}}, Q {{q}}{{state}}",
      "eqBandInstructions": "Pasmo {{count}}: przeciągnij częstotliwość/wzmocnienie · przewiń Q · Przesuń, aby uzyskać dokładność · kliknij dwukrotnie, aby zresetować",
      "enableEqBand": "Włącz pasmo EQ {{count}}",
      "bandNumber": "Zespół {{count}}",
      "lowShelf": "Niska półka",
      "bell": "Dzwon",
      "highShelf": "Wysoka półka",
      "resetSelectedBand": "Zresetuj wybrane pasmo",
      "reset": "Zresetuj",
      "maxFrames_few": "Maksymalnie {{count}} klatki",
      "maxFrames_many": "Maksymalnie {{count}} klatek",
      "voices_few": "Głosy",
      "voices_many": "Głosy"
    },
    "progressionBrowser": {
      "label": "Przeglądarka progresji akordów",
      "title": "Progresje akordów",
      "inKey": "w {{key}}",
      "keyLabel": "Klucz",
      "searchLabel": "Wyszukaj progresje akordów",
      "searchPlaceholder": "Wyszukaj nastrój, cyfry lub akord",
      "random": "Losowe",
      "done": "Gotowe",
      "familyLabel": "Rodzina progresywna",
      "all": "Wszystko",
      "listLabel": "Progresje akordów",
      "barCount_one": "{{count}} bar",
      "barCount_other": "{{count}} bara",
      "chordCount_one": "{{count}} akord",
      "chordCount_other": "{{count}} akordu",
      "noMatches": "Brak meczów progresyjnych.",
      "footer": "Kliknij, aby załadować · ↑ ↓ przejdź przez listę · Ładowanie zastępuje {{target}} · Enter / Esc zamyka",
      "barCount_few": "{{count}} bary",
      "barCount_many": "{{count}} barów",
      "chordCount_few": "{{count}} akordy",
      "chordCount_many": "{{count}} akordów"
    }
  },
  "i18n-next20": {
    "chordEditor": {
      "selected": "WYBRANE",
      "root": "KORZENIA",
      "type": "TYP",
      "previousInversion": "Poprzednia inwersja",
      "inversion_one": "INW {{count}}",
      "inversion_other": "INW {{count}}",
      "nextInversion": "Następna inwersja",
      "delete": "USUŃ",
      "inversion_few": "INW {{count}}",
      "inversion_many": "INW {{count}}"
    },
    "bassPatchBrowser": {
      "title": "Łatki BL-1",
      "glyphLegend": "fala · filtr · środowisko · lfo",
      "timelineAuditionHint": "Oś czasu odtwarza łatkę.",
      "shortAuditionHint": "W trybie Select odtwarzana jest krótka linia basu.",
      "keysAuditionHint": "Graj na klawiszach, aby usłyszeć brzmienia.",
      "wave": "Fala",
      "filter": "Filtruj",
      "env": "ENV",
      "lfo": "LFO",
      "reso": "Reso",
      "sustain": "Utrzymać",
      "lfoDepth": "Głębokość LFO",
      "off": "wyłączone",
      "envelope": "A/D/R"
    },
    "kitMixPanel": {
      "label": "Zestaw do automatycznego mieszania",
      "title": "ZESTAW MIESZANIA",
      "listening": "SŁUCHAM {{percent}}%",
      "error": "BŁĄD {{before}} → {{after}} dB",
      "needsTwoPads": "POTRZEBUJE DWÓCH PODKŁADKÓW DŹWIĘKOWYCH",
      "playThenLearn": "GRAJ W ZESTAW, A NASTĘPNIE UCZ SIĘ",
      "reference": "Odniesienie do miksu zestawu",
      "amountTitle": "Ile z dopasowanego poziomu porusza się do użycia",
      "amount": "Ilość mieszanki zestawu",
      "stop": "ZATRZYMAJ się",
      "relearn": "NAUCZ SIĘ NA PONOWNIE",
      "learn": "UCZ SIĘ",
      "apply": "ZASTOSUJ",
      "undo": "COFNIJ",
      "spectrumLabel": "Zestaw widmo z odniesieniem",
      "padMovesLabel": "Poziom podkładki porusza się",
      "kitEnergy": "{{percent}}% energii zestawu",
      "hold": "PRZYTRZYMAJ"
    }
  },
  "i18n-next24": {
    "presetBrowser": {
      "mode": {
        "kept": "ZACHOWANE",
        "audition": "PRZESŁUCHANIE",
        "variant": "WARIANT",
        "bKept": "B · ZACHOWAJ"
      },
      "dialogLabel": "Wstępnie ustawiona przeglądarka",
      "search": "Szukaj",
      "searchPresets": "Wyszukaj gotowe ustawienia",
      "role": "Rola",
      "character": "Charakter",
      "collection": "Kolekcja",
      "favorites": "ulubione",
      "user": "użytkownik",
      "itemCount": "{{visible}} z {{total}}",
      "noMatches": "Nic nie pasuje do tych filtrów. Wyczyść chip, aby zobaczyć więcej.",
      "removeFavorite": "Usuń {{name}} z ulubionych",
      "addFavorite": "Dodaj {{name}} do ulubionych",
      "untagged": "nieoznaczone",
      "keep": "ZACHOWAJ",
      "revert": "POWRÓT",
      "vary": "ZMIENIAJĄ SIĘ",
      "phrase": "fraza",
      "close": "ZAMKNIJ",
      "trackDeviceStarting": "Urządzenie śledzące uruchamia się.",
      "auditionPhraseOnSelect": "Po wybraniu zostanie odtworzona krótka fraza.",
      "playKeysToHear": "Zagraj w klawisze, aby usłyszeć zaprogramowane ustawienia.",
      "wave": "Fala",
      "filter": "Filtruj",
      "off": "wyłączone",
      "resonance": "Reso",
      "sustain": "Utrzymać",
      "lfoDepth": "Głębokość LFO"
    },
    "wavetable": {
      "library": "BIBLIOTEKA",
      "tableCount_one": "{{count}} TABELA",
      "tableCount_other": "{{count}} TABELE",
      "new": "NOWOŚĆ",
      "searchTables": "przeszukaj tabele",
      "factory": "FABRYKA",
      "user": "UŻYTKOWNIK",
      "duplicate": "duplikat",
      "rename": "zmienić nazwę",
      "delete": "usuń",
      "tableCount_few": "{{count}} STOŁY",
      "tableCount_many": "{{count}} STOŁÓW"
    },
    "reverb": {
      "return": "{{source}} ZWROT",
      "liveTail": "ŻYWY OGON",
      "stereoLevel": "POZIOM STEREO",
      "history": "3 s HISTORIA",
      "stereoCorrelationStatus": "Korelacja stereofoniczna {{status}}",
      "unavailableInSilence": "niedostępne w ciszy",
      "visualDescription": "{{source}} {{state}}. Powrót w lewo {{left}}, powrót w prawo {{right}}. Korelacja stereofoniczna {{correlation}}.",
      "active": "aktywny",
      "off": "wyłączone",
      "bypassed": "ominięte",
      "visualStereoReverb": "Wizualny pogłos stereo{{context}}",
      "contextSuffix": ", {{context}}",
      "title": "POGŁOS",
      "padSend": "WYŚLIJ PAD",
      "sendOff": "WYŚLIJ",
      "stereo": "STEREO",
      "bypass": "OBEJŚCIE",
      "stereoReverbTail": "Ogon pogłosu stereo",
      "leftReturn": "POWRÓT",
      "rightReturn": "POWRÓT",
      "stereoCorrelation": "Korelacja stereo",
      "correlationTooltip": "Mokra korelacja L/R: +1 to mono, 0 to dekorelacja, -1 to przeciwna polaryzacja",
      "correlation": "KORELACJA",
      "sharedBusNote": "WSPÓLNY AUTOBUS POWROTNY · STEROWANIE DOTYCZY TEGO PADŁA"
    }
  },
  "timeline": {
    "timecode": {
      "currentTime": "Aktualny czas",
      "editAria": "{{label}}. Kliknij, aby wpisać czas lub przesunięcie",
      "editTitle": "Kliknij, aby wpisać kod czasowy, lub +/- klatki, aby przenieść"
    }
  },
  "i18n-next44-fablesynth-controls": {
    "controlMenu": {
      "actions": "Działania kontrolne",
      "setModulationSource": "Ustaw źródło modulacji",
      "routePolarity": "Polaryzacja trasy",
      "bipolar": "dwubiegunowy",
      "remove": "Usuń {{route}}"
    },
    "deviceTabs": {
      "pages": "{{device}} stron",
      "edit": "EDYCJA",
      "fx": "ŁAŃCUCH FX",
      "lab": "LAB",
      "padFx": "PAD FX",
      "groupFx": "GRUPA FX"
    },
    "knob": {
      "control": "Kontrola {{label}}"
    },
    "modSourceChip": {
      "dragToControl": "Przeciągnij {{source}} na kontrolkę"
    },
    "powerButton": {
      "power": "Moc"
    },
    "stepper": {
      "previous": "Poprzedni",
      "next": "Następny"
    },
    "vSlider": {
      "wavetablePosition": "Pozycja do falowania",
      "position": "punkt sprzedaży"
    },
    "dynamics": {
      "low": "NISKI",
      "mid": "ŚRODEK",
      "high": "WYSOKI",
      "active": "aktywny",
      "bypassed": "ominięte",
      "ottAria": "OTT {{state}}. Niskie, średnie i wysokie wzmocnienie w stanie mokrym: {{gains}} dB.",
      "compressorAria": "Sprężarka {{state}}. Wejście {{input}}, wyjście {{output}} dBFS. Redukcja wzmocnienia {{reduction}} dB.",
      "audioActivity": "{{kind}} aktywność dźwiękowa",
      "input": "W",
      "output": "WYJŚCIE",
      "auto": "AUTO",
      "autoCompensation": "Zmierzona automatyczna kompensacja poziomu",
      "gainReduction": "Redukcja wzmocnienia przed automatyczną kompensacją"
    },
    "autoComp": {
      "listening": "SŁUCHAM {{percent}}%",
      "fitStatus": "{{threshold}} dB · {{ratio}}:1 · {{attack}}/{{release}} ms · ≈{{gainReduction}} dB GR{{bpm}}{{estimate}}{{tooQuiet}}",
      "estimate": "EST",
      "tooQuiet": "ZBYT CICHY DLA TEGO STYLU",
      "playThenLearn": "GRAJ, A NASTĘPNIE UCZ SIĘ",
      "style": "Styl automatycznej kompilacji",
      "depthHelp": "Skaluje redukcję wzmocnienia stylu",
      "depth": "Głębokość automatycznej kompilacji",
      "histogram": "Histogram poziomu wejściowego, próg {{threshold}} dB",
      "stop": "ZATRZYMAJ się",
      "relearn": "NAUCZ SIĘ NA PONOWNIE",
      "learn": "UCZ SIĘ",
      "apply": "ZASTOSUJ",
      "undo": "COFNIJ",
      "styles": {
        "glue": "KLEJ",
        "glueHint": "Delikatna spójność magistrali, przechodzą stany nieustalone",
        "punch": "PUNKT",
        "punchHint": "Powolny atak pozwala na przebicie ciosu, szybki powrót do zdrowia",
        "level": "POZIOM",
        "levelHint": "Wyrównaj fragment, który przeskakuje pomiędzy głośnym i cichym dźwiękiem",
        "peaks": "SZCZYTY",
        "peaksHint": "Łap tylko najgłośniejsze uderzenia",
        "squash": "SQUASHA",
        "squashHint": "Gęste, wyraźne pompowanie"
      }
    },
    "autoEq": {
      "noSignalTap": "BRAK SYGNAŁU",
      "listening": "SŁUCHAM {{percent}}%",
      "moves": "{{change}} dB RUCHÓW",
      "playThenLearn": "GRAJ, A NASTĘPNIE UCZ SIĘ",
      "reference": "Odniesienie do automatycznego korektora",
      "amountHelp": "Jaka część zmierzonej różnicy ma zostać skorygowana",
      "amount": "Wartość automatycznego korektora",
      "stop": "ZATRZYMAJ się",
      "relearn": "NAUCZ SIĘ NA PONOWNIE",
      "learn": "UCZ SIĘ",
      "apply": "ZASTOSUJ",
      "undo": "COFNIJ",
      "references": {
        "mix": "MIESZAN · NOWOCZESNY",
        "mixHint": "Zrównoważony klubowy/elektroniczny master tilt",
        "warm": "MIESZAĆ · CIEPŁE",
        "warmHint": "Ciemniejsza góra, pełniejszy dół",
        "bright": "MIESZAJ · JASNY",
        "brightHint": "Obecność do przodu i powietrze",
        "dub": "MIESZAJ · DUB",
        "dubHint": "Głęboki sub, miękki i ciemny top",
        "pink": "PŁASKIE · RÓŻOWY",
        "pinkHint": "Równa energia na oktawę",
        "drums": "CZĘŚĆ · BĘBNY",
        "drumsHint": "Ciężar kopnięcia, ciasny środek, otwarta góra",
        "bass": "CZĘŚĆ · BAS",
        "bassHint": "Solidny dół, mała góra",
        "lead": "CZĘŚĆ · OŁÓW",
        "leadHint": "Średnio skupiony, pozbawiony basu",
        "pad": "CZĘŚĆ · PODKŁADKA",
        "padHint": "Miękki i szeroki, dolny koniec przerzedzony"
      }
    },
    "chorus": {
      "title": "Chór",
      "stereo": "STEREO",
      "dry": "SUCHE",
      "bypass": "OBEJŚCIE",
      "active": "aktywny",
      "bypassed": "ominięte",
      "aria": "Chór {{state}}. Podgląd modulacji przez dwie sekundy, a nie licznik na żywo. Szybkość {{rate}} Hz. Opóźnienie lewe 12 plus minus {{left}} milisekund; prawe opóźnienie 17 plus minus {{right}} milisekund. Wymieszaj {{mix}} procent.",
      "modulation": "MODULACJA",
      "delay": "OPÓŹNIENIE"
    }
  },
  "i18n-next45-fablesynth-effects": {
    "common": {
      "active": "aktywny",
      "bright": "jasny",
      "bypass": "OBEJŚCIE",
      "bypassed": "ominięte",
      "dark": "ciemno",
      "neutral": "neutralny",
      "remove": "usuń"
    },
    "drive": {
      "ariaLabel": "Jedź",
      "chartAriaLabel": "{{type}} nasycenie {{state}}, ilość {{amount}} procent, mieszanka {{mix}} procent. Ton {{tone}}. Krzywa przenoszenia i reakcja na mokre tony.",
      "hardClipping": "Ciężkie strzyżenie",
      "saturation": "4× NASYCENIE",
      "saturationType": "Typ nasycenia",
      "smoothClipping": "Gładkie, miękkie strzyżenie",
      "tapeSaturation": "Zaokrąglone nasycenie w stylu taśmy",
      "transferMix": "TRANSFER / MIESZANIE",
      "wetTone": "MOKRY TON"
    },
    "dynamics": {
      "autoCompTitle": "Automatyczna kompensacja: naucz się poziomu wejściowego i ustaw kompresor",
      "autoGainFootnote": "AUTO WZMOCNIENIE · GR PRZED AUTO · ~3 s HISTORIA",
      "compressorAriaLabel": "Sprężarka",
      "input": "W",
      "keyedFootnote": "KLUCZ · BRAK AUTOMATYCZNEGO WZMOCNIENIA · GR Z KLUCZ",
      "levelGain": "POZIOM / ± WZMOCNIENIE",
      "ottAriaLabel": "Dynamika wielopasmowa OTT",
      "ottFootnote": "120 Hz / 2,5 kHz · WZMOCNIENIE MOKRE PRZED AUTO · WIDOK ±24 dB",
      "output": "WYJŚCIE",
      "sidechainOffline": "TYLKO SQ-4 — NIE MA TUTAJ KLUCZY",
      "sidechain": "ŁAŃCUCH BOCZNY",
      "sidechainSource": "Źródło bocznego łańcucha sprężarki",
      "softKnee": "MIĘKKIE KOLANO",
      "threeBand": "3 PASEK"
    },
    "envelope": {
      "pages": "{{title}} stron"
    },
    "filter": {
      "controls": "Sterowanie filtrem",
      "power": "{{filter}} moc",
      "title": "FILTRY"
    },
    "keyboard": {
      "legato": "legato",
      "legatoTitle": "LEGATO: zmiana nuty mono utrzymuje koperty w ruchu; off powoduje ich ponowne uruchomienie",
      "monoMode": "tryb mono",
      "octaveDown": "oktawę w dół",
      "octaveUp": "oktawa w górę"
    },
    "lab": {
      "ariaLabel": "Efekty laboratoryjne",
      "chartAriaLabel": "Obraz parametrów {{name}}, a nie licznik na żywo",
      "tagline": {
        "crush": "DECIMATOR BITÓW + SZYBKOŚCI, ZAKRĘCONY ZEGAR",
        "reso": "CZTERY GRZEBIENIA PIERŚCIENIE NA AKORDZIE",
        "shift": "PRZESUNIĘCIE CZĘSTOTLIWOŚCI, SPIRALNE ECHA 1/16",
        "spray": "CHMURKA ZIARNA PŁASKIEGO, ROZPROSZONA + ODWRÓCONA",
        "glitch": "Zsynchronizowane z tempem powtarzanie beatów z dryfem taśmy"
      }
    },
    "lfo": {
      "show": "pokaż LFO {{number}}",
      "slot": "Gniazdo LFO {{slot}}"
    },
    "matrix": {
      "addRoute": "DODAJ TRASZĘ",
      "empty": "Nie ma jeszcze tras modulacji.",
      "macros": "Makra",
      "polarityTitle": "UNI pcha w jedną stronę, BI w obie strony",
      "removeRoute": "Usuń trasę {{route}}",
      "routeAmount": "Trasa {{route}} kwota",
      "routeAuxSource": "Skieruj źródło pomocnicze {{route}}",
      "routeDestination": "Trasa {{route}} do celu",
      "routePolarity": "Biegunowość trasy {{route}}",
      "routeSource": "Trasa {{route}} do źródła",
      "routes": "Trasy modulacji",
      "sources": "Źródła modulacji",
      "title": "MATRYCA MODU"
    },
    "osc": {
      "editWavetable": "edytuj wavetable",
      "importDrawWavetable": "importuj / rysuj wavetable"
    },
    "echo": {
      "beatDivision": "Podział rytmu echa",
      "chartAriaDelayLabel": "{{effect}} {{state}}. Czas {{time}}. Powrót w lewo {{left}}, powrót w prawo {{right}}.",
      "chartAriaTapeLabel": "{{effect}} {{state}}. Czas {{time}}. Powrót w lewo {{left}}, powrót w prawo {{right}}. Dryf taśmy {{drift}}.",
      "delay": "Opóźnienie",
      "driftTitle": "Rzeczywista modulacja głowicy opóźniającej od wow i flutter",
      "drift": "DRYFT",
      "history": "~3 s HISTORIA",
      "levelDrift": "POZIOM / DRYFT",
      "liveReturn": "POWRÓT NA ŻYWO",
      "pingPongReturn": "POWRÓT PING-PONGA",
      "returnAndDrift": "Powrót i dryf echa taśmy stereo",
      "routing": "Kierowanie echa",
      "pingPong": "PING-PONG",
      "stereo": "STEREO",
      "stereoTapeEcho": "Echo taśmy stereo",
      "sync": "SYNCHRONIZACJA",
      "syncedTimeTitle": "Czas podąża za wybranym podziałem rytmu",
      "tapeEcho": "Echo taśmy",
      "time": "CZAS",
      "visualizerAriaLabel": "{{name}} wizualizator"
    },
    "wavetable": {
      "frames": "Ramki",
      "deleteFrame": "Usuń ramkę",
      "addFrame": "Dodaj ramkę"
    },
    "limiter": {
      "ariaLabel": "Ogranicznik",
      "caption": "Sufit {{ceiling}} dB",
      "displayAria": "Limiter: szczyt wejściowy {{input}} dB, szczyt wyjściowy {{output}} dB, redukcja wzmocnienia {{reduction}} dB"
    }
  },
  "i18n-next48": {
    "common": {
      "audio": "DŹWIĘK",
      "browse": "PRZEGLĄDAJ",
      "off": "WYŁ",
      "output": "WYJŚCIE",
      "save": "ZAPISZ",
      "scope": "ZAKRES",
      "unsavedChanges": "niezapisane zmiany"
    },
    "knob": {
      "control": "Kontrola {{label}}"
    },
    "stepper": {
      "next": "Następny",
      "previous": "Poprzedni"
    },
    "slider": {
      "wavetablePosition": "Pozycja do falowania"
    },
    "filter": {
      "power": "Moc filtra",
      "title": "FILTR"
    },
    "modulation": {
      "destination": "Miejsce docelowe modyfikacji {{route}}",
      "envDecay": "MOD ENV GRUDNIA {{value}}",
      "routeHint": "Skieruj źródło do dowolnego parametru padu",
      "source": "Źródło moda {{route}}",
      "title": "MOD"
    },
    "pads": {
      "hint": "KLIKNIJ, ABY Usłyszeć · KLIKNIJ PODWÓJNIE NAZWĘ, ABY ZMIENIĆ NAZWĘ",
      "rename": "Zmień nazwę podkładki {{number}}",
      "selectedOutput": "Wybrane wyjście padu",
      "title": "PODKŁADKI"
    },
    "patch": {
      "label": "ŁATKA",
      "name": "Nazwa poprawki",
      "next": "Następna łatka",
      "padPatch": "NAKŁADKA NA PODKŁADKĘ",
      "previous": "Poprzednia łatka",
      "selection": "Wybór poprawki"
    },
    "kit": {
      "label": "ZESTAW",
      "name": "Nazwa zestawu",
      "next": "Następny zestaw",
      "previous": "Poprzedni zestaw",
      "selection": "Wybór zestawu"
    },
    "fx": {
      "delay": "OPÓŹNIENIE",
      "group": "GRUPA FX",
      "groupChannelStrip": "Pasek kanałowy grupy perkusyjnej DR-1",
      "groupChannelStripTitle": "PASEK KANAŁOWY GRUPY PERKUSYJNEJ",
      "pad": "PAD FX",
      "padInsert": "WKŁADKA PAD FX",
      "pingPong": "PING-PONG",
      "postMix": "PO MIESZANIU",
      "power": "{{label}} moc",
      "scope": "Zakres walutowy",
      "selectedPadEffects": "Wybrane efekty padów DR-1",
      "useGroupToLearn": "KORZYSTAJ Z GRUPY FX DO NAUKI"
    },
    "bass": {
      "voiceMode": "MONO · OSTATNIA UWAGA\nZJEDNOCZENIA JAZDY ENVS"
    },
    "keys": {
      "key": "Klucz {{number}}",
      "playingHint": "LEGATO = SLAJD · SHIFT = AKCENT",
      "startHint": "GRAJ KLUCZEM, ABY URUCHOMIĆ URZĄDZENIE",
      "title": "KLUCZE"
    }
  },
  "i18n-next59": {
    "tracks": {
      "addTrack": "Dodaj utwór",
      "track": "Śledź",
      "newTrackFolder": "Nowy folder utworów",
      "types": {
        "video": "Wideo",
        "audio": "Dźwięk",
        "overlay": "Nakładka",
        "subtitle": "Podtytuł",
        "midi": "MIDI",
        "chord": "Ścieżka akordów"
      }
    },
    "rangeMenu": {
      "cut": "Wytnij sekcję",
      "copy": "Kopiuj sekcję",
      "paste": "Wklej sekcję w miejscu głowicy odtwarzania",
      "delete": "Usuń sekcję",
      "insertSilence": "Wstaw ciszę",
      "duplicate": "Duplikuj sekcję",
      "clear": "Wyczyść zakres",
      "overlay": "Zaznaczony zakres na wszystkich ścieżkach",
      "splitAtEdges": "Podziel klipy na krawędziach zakresu",
      "setLocators": "Ustaw punkty wejścia i wyjścia na zakres"
    },
    "clipMenu": {
      "insertSilence": "Wstaw ciszę przed zaznaczeniem",
      "deleteSection": "Usuń sekcję na wszystkich ścieżkach",
      "duplicateSection": "Duplikuj sekcję na wszystkich ścieżkach",
      "splitAtPlayhead": "Podzielony na głowicy odtwarzania",
      "editNotes": "Edytuj notatki",
      "editVideo": "Edytuj wideo…",
      "duplicate": "Duplikat",
      "splitKeepNotes": "Podziel, kontynuuj przecinane nuty",
      "repeat": "Powtórz…",
      "repeatTitle": "Powtórz klip",
      "repeatConfirm": "Powtórz",
      "renameConfirm": "Zmień nazwę",
      "copies": "Kopie",
      "rename": "Zmień nazwę…",
      "renameTitle": "Zmień nazwę klipu",
      "name": "Nazwa",
      "color": "Kolor…",
      "colorTitle": "Kolor klipu",
      "noColor": "Brak koloru",
      "removeTransition": "Usuń przejście",
      "crossFadeIn": "Przenikanie",
      "removeFades": "Usuń zanikanie",
      "fadeInOut": "Pojawiają się i znikają",
      "detectBeats": "Wykrywaj uderzenia",
      "regenerateClip": "Zregeneruj jako nowy klip",
      "unlock": "Odblokuj",
      "lock": "Blokada",
      "enable": "Włącz",
      "disable": "Wyłącz",
      "replaceClip": "Zamień klip…",
      "sendToWorkflow": "Wyślij do przepływu pracy…",
      "sendClipsToWorkflow_one": "Wyślij klip {{count}} do przepływu pracy…",
      "sendClipsToWorkflow_other": "Wyślij {{count}} klipu do przepływu pracy…",
      "openNodeEditor": "Otwórz w edytorze węzłów",
      "unlink": "Odłącz",
      "delete": "Usuń",
      "sendClipsToWorkflow_few": "Wyślij {{count}} klipy do przepływu pracy…",
      "sendClipsToWorkflow_many": "Wyślij {{count}} klipów do przepływu pracy…"
    },
    "fadeShapes": {
      "fadeIn": "Zanikający kształt",
      "fadeOut": "Zanikający kształt",
      "labels": {
        "linear": "Liniowy",
        "sCurve": "Krzywa S",
        "plus3dB": "+3dB",
        "minus3dB": "-3dB"
      },
      "hints": {
        "linear": "Prosta rampa w poziomie.",
        "sCurve": "Złagodzony na obu końcach, prosto przez środek.",
        "plus3dB": "Głośniej w środku — utrzymuje poziom w całym przejściu.",
        "minus3dB": "Ciszej w środku – miękka część zaciemnienia trwa dłużej."
      }
    },
    "script": {
      "add": "Dodaj skrypt",
      "remove": "Usuń skrypt"
    },
    "controls": {
      "timelineView": "Widok osi czasu",
      "timelineZoom": "Powiększenie osi czasu",
      "zoomOut": "Pomniejsz oś czasu",
      "horizontalZoom": "Powiększenie poziome",
      "zoomIn": "Powiększ oś czasu",
      "zoomToFit": "Powiększ, aby dopasować",
      "trackHeight": "Wysokość toru",
      "decreaseTrackHeight": "Zmniejsz wysokość toru",
      "verticalZoom": "Zoom pionowy",
      "increaseTrackHeight": "Zwiększ wysokość toru"
    },
    "folder": {
      "expand": "Rozwiń folder {{name}}",
      "collapse": "Zwiń folder {{name}}",
      "name": "Nazwa folderu: {{name}}",
      "renameHint": "Kliknij dwukrotnie, aby zmienić nazwę folderu",
      "trackCount_one": "{{count}} utwór",
      "trackCount_other": "{{count}} utworów",
      "options": "Opcje folderów dla {{name}}",
      "rename": "Zmień nazwę folderu",
      "ungroup": "Rozgrupuj utwory",
      "trackCount_few": "{{count}} utwory",
      "trackCount_many": "{{count}} utworów"
    },
    "vst": {
      "desktopOnly": "Instrumenty VST odtwarzane są w aplikacji komputerowej NodeTool. W przeglądarce ten utwór jest cichy.",
      "checking": "Szukam hosta VST",
      "hostMissing": "Host VST nie jest zainstalowany.",
      "plugin": "Instrument VST",
      "choose": "Wybierz wtyczkę",
      "missingPlugin": "{{name}} (tutaj nie jest zainstalowany)",
      "scanning": "Skanowanie folderów wtyczek",
      "none": "W standardowych folderach wtyczek nie znaleziono żadnych instrumentów VST3.",
      "openWindow": "Otwórz okno wtyczki",
      "closeWindow": "Zamknij okno wtyczki",
      "rescan": "Skanuj ponownie",
      "hint": "Zmiany dźwiękowe dokonane w oknie wtyczki zapisywane są na osi czasu. Klipy są renderowane przez wtyczkę podczas odtwarzania."
    }
  },
  "i18n-next73": {
    "keyframe": {
      "at": "Klatka kluczowa w {{time}}",
      "dragToMove": "Przeciągnij, aby przesunąć tę klatkę kluczową"
    },
    "playhead": {
      "label": "Głowica odtwarzająca"
    },
    "scrollbar": {
      "horizontal": "Przewiń oś czasu w poziomie"
    },
    "ruler": {
      "marker": "Znacznik",
      "markerSeekHint": "{{label}} — kliknij, aby wyszukać",
      "markerAt": "{{label}} o {{time}}",
      "deleteMarker": "Usuń znacznik {{label}}",
      "barsHint": "Linijka słupkowa — kliknij lub przeciągnij, aby ustawić głowicę odtwarzania",
      "timeHint": "Linijka czasu — kliknij lub przeciągnij, aby ustawić głowicę odtwarzania",
      "rangeStart": "Początek zakresu",
      "rangeEnd": "Koniec zakresu"
    },
    "clip": {
      "fallbackName": "Klip {{id}}",
      "label": "{{name}}{{disabled}}",
      "disabled": "(niepełnosprawny)",
      "fadeIn": "Zanikanie za {{seconds}} sekund",
      "fadeOut": "Zanikanie {{seconds}} sekund",
      "transitionLength": "Długość przejścia",
      "openEntranceAnimation": "Otwórz elementy sterujące animacją wejścia",
      "openExitAnimation": "Otwórz kontrolki animacji wyjścia",
      "openLoopAnimation": "Sterowanie animacją w otwartej pętli i podkreślaniu",
      "loopHandle": "Przeciągnij, aby zapętlić klip",
      "trimStart": "Przytnij początek klipu",
      "trimEnd": "Przytnij koniec klipsa",
      "locked": "Klip zablokowany"
    },
    "trackLane": {
      "locked": "Ten utwór jest zablokowany.",
      "singleAsset": "Upuszczaj po jednym zasobie na ścieżkę.",
      "unsupportedMedia": "Nie można zaimportować „{{name}}”: nieobsługiwany typ multimediów.",
      "audio": "dźwięk",
      "videoOrOverlay": "wideo lub nakładka",
      "incompatibleMedia": "Nie można upuścić zasobu {{mediaType}} na ścieżkę {{trackType}} — użyj ścieżki {{expected}}.",
      "textClipName": "Tekst",
      "textClipContent": "Tekst",
      "label": "Utwór: {{name}}"
    },
    "tracks": {
      "region": "Region utworów",
      "undo": "Cofnij ({{shortcut}})",
      "undoLabel": "Cofnij",
      "redo": "Wykonaj ponownie ({{shortcut}})",
      "redoLabel": "Powtórz",
      "generate": "Wygeneruj",
      "keyboardShortcuts": "Skróty klawiaturowe (?)",
      "resizeHeaders": "Zmień rozmiar nagłówków ścieżek",
      "title": "Utwory",
      "count": "{{count}} utworów"
    }
  },
  "i18n-next79": {
    "clipTransform": {
      "transform": "Przekształć",
      "reset": "Zresetuj",
      "rotate180": "Obróć o 180°",
      "rotate90CW": "Obróć o 90° CW",
      "rotate90CCW": "Obróć o 90° CCW",
      "flipHorizontal": "Odwróć w poziomie",
      "flipVertical": "Odwróć w pionie"
    },
    "reframeFocus": {
      "focusPoint": "Zmień kadr punktu ostrości"
    },
    "tracking": {
      "selectSubject": "Wybierz temat śledzenia",
      "trackedSubject": "Śledzony temat",
      "instructions": "Przeciągnij wokół tematu. Enter tworzy pole. Klawisze strzałek przesuwają go. Klawisze Alt i strzałki zmieniają jego rozmiar. Shift używa większych kroków. Usuń usuwa to. Ucieczka zatrzymuje wybór."
    },
    "transformGizmo": {
      "handlesLabel": "Uchwyty transformacji: klawisze strzałek przesuwają klip (Shift o 10 pikseli), okres resetuje się"
    }
  },
  "i18n-next77": {
    "bl1": {
      "ariaLabel": "Syntezator basowy BL-1"
    },
    "wt1": {
      "ariaLabel": "Syntezator Wavetable WT-1",
      "notPlaying": "Ten utwór nie odtwarza WT-1."
    },
    "wt1Body": {
      "pagesLabel": "strony WT-1",
      "tabs": {
        "edit": "EDYCJA",
        "fx": "ŁAŃCUCH FX",
        "lab": "LAB"
      },
      "panels": {
        "oscA": "OSC A",
        "oscB": "OSC B",
        "ampEnv": "AMP ENW",
        "modEnv": "MOD ENW"
      }
    },
    "fxDevice": {
      "ariaLabel": "Urządzenie {{name}}"
    },
    "fxControls": {
      "power": "{{label}} moc",
      "previous": "Poprzedni",
      "next": "Następny"
    },
    "harmony": {
      "chordLane": {
        "ariaLabel": "Ścieżka akordu {{track}}: kliknij puste miejsce, aby dodać akord",
        "chordAriaLabel": "{{chord}} akord",
        "empty": "KLIKNIJ, ABY DODAĆ AKORD · LUB Wczytaj PROGRESJĘ",
        "progression": "POSTĘP",
        "snap": "Pstryknięcie akordem",
        "bar": "BAR",
        "beat": "POBIĆ",
        "target": "Akordy w widocznych taktach"
      },
      "scaleStrip": {
        "title": "SKALA",
        "modeLabel": "Tryb skali",
        "modes": {
          "off": "WYŁ",
          "key": "KLUCZ",
          "chords": "Akordy"
        },
        "keyField": "KLUCZ",
        "keyAriaLabel": "Klucz skali",
        "homeField": "DOM",
        "scaleField": "SKALA",
        "typeAriaLabel": "Typ skali",
        "autoOption": "AUTO",
        "keyHint": "PISEMNE NOTATKI ZAPRASZAJĄ PRZY ODTWARZANIU",
        "chordsHint": "KAŻDY AKORD USTAWIA SKALĘ · LUKI WYKORZYSTAJ DOM"
      },
      "chordRows": {
        "showNumerals": "Pokaż jako cyfry rzymskie",
        "preview": "Podgląd",
        "tabHint": "Tab: następny akord, Shift+Tab: poprzedni",
        "signature": "Metrum",
        "chord": "Akord",
        "menu": "Działania na akordach",
        "applyProgression": "Zastosuj progresję...",
        "detect": "Wykryj akordy z zaznaczenia",
        "transpose": "Transponuj akordy...",
        "clear": "Wyczyść akordy",
        "empty": "Brak akordów. Poproś asystenta o progresję albo wybierz jedną.",
        "selectClip": "Najpierw zaznacz klip MIDI lub audio.",
        "noTimeline": "Żadna oś czasu nie jest otwarta.",
        "pickerMode": "Zestaw akordów",
        "triads": "Trójdźwięki",
        "sevenths": "Akordy septymowe",
        "symbol": "Symbol akordu",
        "semitones": "Półtony",
        "transposeApply": "Transponuj",
        "target": "ŚCIEŻKA AKORDÓW"
      }
    }
  },
  "i18n-next98": {
    "envelope": {
      "title": "ENV",
      "note": "FILTR REKLAM · AMP ADSR",
      "filter": "FILTR",
      "accent": "AKCENT",
      "amp": "AMP"
    },
    "filter": {
      "title": "FILTR",
      "responseLabel": "LFO + ENV → WYCIĘCIE"
    },
    "oscillator": {
      "title": "OSC"
    },
    "sub": {
      "title": "POD",
      "shape": "KSZTAŁT",
      "octave": "PAŹ"
    }
  },
  "i18n-next107": {
    "drum": {
      "ampEnv": {
        "title": "AMP ENW",
        "note": "AHD · ONE-SHOT"
      },
      "devicePages": "Strony DR-1",
      "tabs": {
        "edit": "EDYCJA",
        "padFx": "PAD FX",
        "groupFx": "GRUPA FX"
      },
      "noise": {
        "title": "HAŁAS/PIERŚCIEŃ"
      },
      "oscillator": {
        "title": "OSC"
      },
      "pad": {
        "title": "PODKŁADKA"
      },
      "pitchEnv": {
        "title": "DZIAŁKA ENV"
      },
      "position": "punkt sprzedaży",
      "sample": {
        "title": "PRÓBKA"
      },
      "fx": {
        "allPads": "WSZYSTKIE 16 PODKŁADEK"
      },
      "kitBrowser": {
        "title": "Zestawy DR-1",
        "glyphLegend": "kopnięcie · werbel · kapelusz · tomy",
        "audioOff": "Uruchom dźwięk na osi czasu, aby odsłuchać zestawy.",
        "timelinePlaying": "Oś czasu odtwarza zestaw.",
        "auditionPlaying": "W trybie Select odtwarzany jest jednotaktowy rytm.",
        "playPads": "Graj na padach, aby słuchać zestawów.",
        "kick": "KOPUJ",
        "snare": "SIŁĘ",
        "hat": "CZAPKA",
        "toms": "TOMS",
        "kickDecay": "Zanik kopnięcia",
        "snareDecay": "Zanik sidła",
        "hatDecay": "Zniszczenie kapelusza",
        "tempo": "Tempo"
      },
      "padPatchBrowser": {
        "title": "Naszywki na podkładki DR-1",
        "glyphLegend": "wysokość · wzmacniacz · filtr · źródło",
        "audioOff": "Uruchom dźwięk na osi czasu, aby usłyszeć poprawki.",
        "timelinePlaying": "Oś czasu odtwarza pad.",
        "auditionPlaying": "Trzy uderzenia wybranego padu będą odtwarzane po wybraniu.",
        "playPad": "Zagraj na padzie, aby usłyszeć brzmienia.",
        "pitch": "POSTAWA",
        "amp": "AMP",
        "filter": "FILTR",
        "source": "ŹRÓDŁO",
        "pitchEnv": "Skok śr",
        "ampDecay": "Zanik wzmacniacza",
        "oscSample": "Osc / próbka",
        "noiseRing": "Hałas / dzwonek",
        "off": "wyłączone"
      }
    }
  },
  "i18n-next112-timeline": {
    "tracks": {
      "emptyHint": "Przeciągnij tutaj multimedia z biblioteki lub dodaj ścieżkę, aby rozpocząć."
    },
    "preview": {
      "failureSummary": "Podgląd osi czasu nie powiódł się",
      "retry": "Spróbuj ponownie wyświetlić podgląd",
      "automaticRecoveryFailed": "Automatyczne odzyskiwanie nie powiodło się. Twoja oś czasu pozostaje niezmieniona.",
      "restarting": "Uruchamiam ponownie podgląd…",
      "videoFailure": "Podgląd wideo przestał dekodować. Sprawdź, czy źródłowe wideo jest dostępne i możliwe do odtworzenia.",
      "mediaFailure": "Nie można załadować multimediów z podglądem. Sprawdź połączenie i zasób źródłowy.",
      "rendererFailure": "Moduł renderowania podglądu przestał działać. Spróbuj ponownie wyświetlić podgląd lub załaduj ponownie tę kartę.",
      "stale": "nieaktualne",
      "bakeUnplayable": "piec nie do odtworzenia — na żywo 3D",
      "generating": "generowanie…",
      "renderingUnavailable": "Podgląd renderowania niedostępny",
      "noMediaAt": "Brak multimediów w {{seconds}}s"
    }
  },
  "i18n-next116": {
    "fableSynth": {
      "tabs": {
        "edit": "EDYCJA",
        "fxChain": "ŁAŃCUCH FX"
      },
      "pages": "{{device}} stron",
      "controls": {
        "noise": "Hałas"
      },
      "wavetableEditor": {
        "title": "WAVETABLE → {{oscillator}}"
      },
      "bass": {
        "lfo": "LFO",
        "lfoNote": "→ CIĘCIE · ZABLOKOWANE NA SZYBIE",
        "accentSlide": "AKCENT · SLAJD",
        "accentHint": "PRĘDKOŚĆ ≥ ACC VEL = AKCENT · NAKŁADANIE = POślizg"
      },
      "effects": {
        "drive": "Jedź",
        "chorus": "Chór"
      },
      "actions": {
        "ok": "OK"
      },
      "presetBrowser": {
        "title": "Ustawienia wstępne WT-1"
      }
    }
  },
  "i18n-next119": {
    "trackLane": {
      "addText": "Dodaj tekst",
      "addMidiClip": "Dodaj klip MIDI",
      "addGeneratedClipHere": "Dodaj tutaj wygenerowany klip…",
      "closeGap": "Zamknij lukę",
      "addBlockoutSet": "Dodaj scenografię blockout",
      "addBlockoutSetFailed": "Nie udało się dodać scenografii blockout: {{error}}"
    }
  },
  "transformWithWorkflow": {
    "open": "Transformacja dzięki przepływowi pracy…"
  },
  "timelineAutomation": {
    "groups": {
      "mixer": "Mikser",
      "clips": "Klipy na tym utworze"
    },
    "params": {
      "volume": "Objętość",
      "pan": "Pan",
      "opacity": "Nieprzezroczystość",
      "scale": "Skala",
      "positionX": "Pozycja X",
      "positionY": "Pozycja Y",
      "rotation": "Obrót",
      "brightness": "Jasność",
      "contrast": "Kontrast",
      "saturation": "Nasycenie",
      "hue": "Odcień",
      "blur": "Rozmycie"
    },
    "showLanes": "Pokaż pasy automatyzacji",
    "hideLanes": "Ukryj ścieżki automatyzacji",
    "addLane": "Zautomatyzuj parametr",
    "turnOff": "Wyłącz pas",
    "turnOn": "Włącz pas",
    "removeLane": "Usuń pas",
    "missingTarget": "Usunięte urządzenie",
    "laneLabel": "Pas automatyzacji: {{name}}",
    "deletePoint": "Usuń punkt",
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
      "extendUp": "Rozszerz zaznaczenie w górę",
      "extendDown": "Rozszerz zaznaczenie w dół"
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
      "moreOptions": "Opcje podglądu",
      "stepFrameHint": "←/→ krok klatki",
      "volume": "Głośność"
    },
    "toolbar": {
      "moreTools": "Więcej narzędzi",
      "view": "Widok",
      "barsRuler": "Linijka taktów",
      "trackHeight": "Wysokość ścieżki"
    },
    "trackHeader": {
      "moreActions": "Akcje ścieżki",
      "targetTrack": "Ścieżka docelowa",
      "syncLock": "Blokada synchronizacji",
      "effectsChain": "Łańcuch efektów",
      "automation": "Automatyka"
    }
  }
};
