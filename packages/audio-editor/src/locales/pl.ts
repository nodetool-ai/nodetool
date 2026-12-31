export default {
  "audio": {
    "couldNotOpen": "Nie można otworzyć edytora audio",
    "decodeFailed": "Nie udało się zdekodować dźwięku.",
    "done": "Gotowe",
    "noUrl": "Ten zasób audio nie ma adresu URL do wczytania.",
    "fetchFailed": "Nie udało się pobrać dźwięku (HTTP {{status}})",
    "dragHint": "Przeciągnij, aby wybrać, kliknij, aby wyszukać",
    "selection": "Wybór {{start}} – {{end}} · {{duration}}",
    "effectFailed": "Efekt edytora audio nie powiódł się",
    "webAudioUnavailable": "Interfejs API Web Audio jest niedostępny"
  },
  "toolbar": {
    "audioEdits": "Edycje dźwięku",
    "history": "Historia",
    "selectionEdits": "Zmiany w wyborze",
    "levelEdits": "Zmiany poziomu",
    "undo": "Cofnij",
    "redo": "Powtórz",
    "trim": "Przytnij do zaznaczenia",
    "delete": "Usuń zaznaczenie",
    "silence": "Wybór ciszy",
    "fadeIn": "Zanikanie wyboru",
    "fadeOut": "Zanikanie zaznaczenia",
    "normalize": "Normalizuj {{scope}}",
    "amplify": "Wzmocnij {{scope}}",
    "quieten": "Cicho {{scope}}",
    "reverse": "Odwróć {{scope}}",
    "normalizeLabel": "Normalizuj",
    "amplifyLabel": "Wzmocnij",
    "quietenLabel": "Cicho",
    "reverseLabel": "Odwróć",
    "effects": "Efekty",
    "done": "Gotowe",
    "save": "Zapisz",
    "saving": "Zapisuję…",
    "saveUnavailable": "Dostępne po załadowaniu dźwięku",
    "transform": "Transformacja dzięki przepływowi pracy…"
  },
  "transport": {
    "playbackPosition": "Pozycja odtwarzania",
    "transport": "Transportu",
    "stop": "Zatrzymaj się",
    "pause": "Pauza",
    "play": "Zagraj",
    "loop": "Pętla",
    "loopOn": "Zapętlaj",
    "loopOff": "Odłącz pętlę",
    "zoom": "Powiększ",
    "zoomOut": "Pomniejsz",
    "waveformZoom": "Zoom przebiegu",
    "zoomIn": "Powiększ",
    "fit": "Dopasuj do okna"
  },
  "effectDialog": {
    "selectionScope": "Dotyczy wyboru.",
    "clipScope": "Dotyczy całego klipu.",
    "failureSummary": "Efekt edytora audio „{{effect}}” nie powiódł się",
    "stopPreview": "Zatrzymaj podgląd",
    "preview": "Podgląd",
    "reset": "Zresetuj",
    "cancel": "Anuluj",
    "applying": "Stosowanie…",
    "apply": "Zastosuj",
    "previewLimit_one": "Podgląd odtwarzany jest do pierwszej {{count}} sekundy.",
    "previewLimit_other": "Podgląd odtwarzany jest do pierwszych {{count}} sekundy.",
    "previewLimit_few": "Podgląd odtwarzany jest do pierwszych {{count}} sekund.",
    "previewLimit_many": "Podgląd odtwarzany jest do pierwszych {{count}} sekund."
  },
  "effects": {
    "params": {
      "mix": "Wymieszaj",
      "low": "Niski (80 Hz)",
      "lowMid": "Niski średni (250 Hz)",
      "mid": "Średni (1 kHz)",
      "highMid": "Wysoka średnia (4 kHz)",
      "high": "Wysoka (12 kHz)",
      "frequency": "Częstotliwość",
      "thresholdDb": "Próg",
      "ratio": "Stosunek",
      "kneeDb": "Kolano",
      "attackMs": "Atak",
      "releaseMs": "Zwolnij",
      "makeupDb": "Zysk makijażu",
      "inputDb": "Wzmocnienie wejściowe",
      "ceilingDb": "Sufit",
      "reductionDb": "Redukcja",
      "holdMs": "Trzymaj",
      "decay": "Rozpad",
      "preDelayMs": "Opóźnienie wstępne",
      "tone": "Ton",
      "delayMs": "Opóźnienie",
      "feedback": "Informacje zwrotne",
      "rateHz": "Oceń",
      "depthMs": "Głębokość",
      "driveDb": "Jedź",
      "outputDb": "Wyjście",
      "bits": "Głębia bitowa",
      "downsample": "Próbkowanie",
      "depth": "Głębokość",
      "rate": "Prędkość"
    },
    "equalizer": {
      "label": "Korektor",
      "description": "Zwiększ lub wytnij pięć pasm częstotliwości."
    },
    "low-cut": {
      "label": "Niski krój",
      "description": "Usuń dudnienie i buczenie poniżej częstotliwości (filtr górnoprzepustowy)."
    },
    "high-cut": {
      "label": "Wysoki krój",
      "description": "Usuń syk i szorstkość powyżej częstotliwości (filtr dolnoprzepustowy)."
    },
    "compressor": {
      "label": "Sprężarka",
      "description": "Nawet głośne i ciche fragmenty."
    },
    "limiter": {
      "label": "Ogranicznik",
      "description": "Zatrzymaj szczyty przed wznoszeniem się ponad sufitem bez przycinania."
    },
    "noise-gate": {
      "label": "Bramka szumów",
      "description": "Wycisz szum tła w przerwach między dźwiękami."
    },
    "reverb": {
      "label": "Pogłos",
      "description": "Umieść dźwięk w pomieszczeniu. Ogon dzwoni obok selekcji."
    },
    "echo": {
      "label": "Echo",
      "description": "Powtórz dźwięk z blaknącymi kopiami. Echa rozbrzmiewają obok selekcji."
    },
    "chorus": {
      "label": "Chór",
      "description": "Zagęszczaj dźwięk powoli poruszającą się kopią samego siebie."
    },
    "distortion": {
      "label": "Zniekształcenie",
      "description": "Nasycaj i przycinaj sygnał, aby uzyskać ziarnistość i ciepło."
    },
    "bitcrusher": {
      "label": "Bitcrusher",
      "description": "Cyfrowy żwir Lo-Fi z mniejszą liczbą bitów i niższą częstotliwością próbkowania."
    },
    "tremolo": {
      "label": "Tremolo",
      "description": "Pulsuj głośność w górę i w dół."
    },
    "change-speed": {
      "label": "Zmień prędkość",
      "description": "Przyspiesz lub zwolnij. Pitch porusza się z prędkością, jak taśma."
    },
    "invert": {
      "label": "Odwróć",
      "description": "Odwróć polaryzację przebiegu."
    },
    "remove-dc-offset": {
      "label": "Usuń przesunięcie DC",
      "description": "Wyśrodkuj przebieg, który znajduje się powyżej lub poniżej zera."
    },
    "groups": {
      "Tone": "Ton",
      "Dynamics": "Dynamika",
      "Space": "Przestrzeń",
      "Character": "Charakter",
      "Time": "Czas"
    }
  }
};
