export default {
  "audio": {
    "couldNotOpen": "Äänieditoria ei voitu avata",
    "decodeFailed": "Ääntä ei voitu purkaa.",
    "done": "Valmis",
    "noUrl": "Tällä ääniaineistolla ei ole ladattavaa URL-osoitetta.",
    "fetchFailed": "Äänen nouto epäonnistui (HTTP {{status}})",
    "dragHint": "Valitse vetämällä, siirry kohtaan napsauttamalla",
    "selection": "Valinta {{start}} – {{end}} · {{duration}}",
    "effectFailed": "Äänieditorin efekti epäonnistui",
    "webAudioUnavailable": "Web Audio API ei ole käytettävissä"
  },
  "toolbar": {
    "audioEdits": "Äänen muokkaukset",
    "history": "Historia",
    "selectionEdits": "Valinnan muokkaukset",
    "levelEdits": "Tason muokkaukset",
    "undo": "Kumoa",
    "redo": "Tee uudelleen",
    "trim": "Rajaa valintaan",
    "delete": "Poista valinta",
    "silence": "Hiljennä valinta",
    "fadeIn": "Häivytä valinta sisään",
    "fadeOut": "Häivytä valinta ulos",
    "normalize": "Normalisoi {{scope}}",
    "amplify": "Vahvista {{scope}}",
    "quieten": "Vaimenna {{scope}}",
    "reverse": "Käännä takaperin {{scope}}",
    "normalizeLabel": "Normalisoi",
    "amplifyLabel": "Vahvista",
    "quietenLabel": "Vaimenna",
    "reverseLabel": "Käännä takaperin",
    "effects": "Efektit",
    "done": "Valmis",
    "save": "Tallenna",
    "saving": "Tallennetaan…",
    "saveUnavailable": "Käytettävissä, kun ääni on latautunut",
    "transform": "Muunna työnkululla…"
  },
  "transport": {
    "playbackPosition": "Toistokohta",
    "transport": "Toisto-ohjaimet",
    "stop": "Pysäytä",
    "pause": "Tauko",
    "play": "Toista",
    "loop": "Silmukka",
    "loopOn": "Silmukka päällä",
    "loopOff": "Silmukka pois",
    "zoom": "Zoomaus",
    "zoomOut": "Loitonna",
    "waveformZoom": "Aaltomuodon zoomaus",
    "zoomIn": "Lähennä",
    "fit": "Sovita ikkunaan"
  },
  "effectDialog": {
    "selectionScope": "Koskee valintaa.",
    "clipScope": "Koskee koko leikettä.",
    "failureSummary": "Äänieditorin efekti \"{{effect}}\" epäonnistui",
    "stopPreview": "Pysäytä esikuuntelu",
    "preview": "Esikuuntele",
    "reset": "Palauta",
    "cancel": "Peruuta",
    "applying": "Otetaan käyttöön…",
    "apply": "Käytä",
    "previewLimit_one": "Esikuuntelu toistaa enintään ensimmäisen {{count}} sekunnin.",
    "previewLimit_other": "Esikuuntelu toistaa enintään ensimmäiset {{count}} sekuntia."
  },
  "effects": {
    "params": {
      "mix": "Miksaus",
      "low": "Matala (80 Hz)",
      "lowMid": "Matala keski (250 Hz)",
      "mid": "Keski (1 kHz)",
      "highMid": "Korkea keski (4 kHz)",
      "high": "Korkea (12 kHz)",
      "frequency": "Taajuus",
      "thresholdDb": "Kynnys",
      "ratio": "Suhde",
      "kneeDb": "Polvi",
      "attackMs": "Nousuaika",
      "releaseMs": "Vapautusaika",
      "makeupDb": "Korjausvahvistus",
      "inputDb": "Tulovahvistus",
      "ceilingDb": "Katto",
      "reductionDb": "Vaimennus",
      "holdMs": "Pito",
      "decay": "Häipyminen",
      "preDelayMs": "Esiviive",
      "tone": "Sävy",
      "delayMs": "Viive",
      "feedback": "Takaisinkytkentä",
      "rateHz": "Taajuus",
      "depthMs": "Syvyys",
      "driveDb": "Ylikuormitus",
      "outputDb": "Lähtö",
      "bits": "Bittisyvyys",
      "downsample": "Alinäytteistys",
      "depth": "Syvyys",
      "rate": "Nopeus"
    },
    "equalizer": {
      "label": "Taajuuskorjain",
      "description": "Korosta tai leikkaa viittä taajuuskaistaa."
    },
    "low-cut": {
      "label": "Alaleikkuri",
      "description": "Poista jyrinä ja hurina tietyn taajuuden alapuolelta (ylipäästösuodin)."
    },
    "high-cut": {
      "label": "Yläleikkuri",
      "description": "Poista kohina ja kireys tietyn taajuuden yläpuolelta (alipäästösuodin)."
    },
    "compressor": {
      "label": "Kompressori",
      "description": "Tasoita kovia ja hiljaisia kohtia."
    },
    "limiter": {
      "label": "Limitteri",
      "description": "Estä huippuja ylittämästä kattoa ilman säröytymistä."
    },
    "noise-gate": {
      "label": "Kohinaportti",
      "description": "Vaimenna taustakohinaa äänten välisissä tauoissa."
    },
    "reverb": {
      "label": "Kaiku (reverb)",
      "description": "Sijoita ääni huoneeseen. Jälkikaiku soi valinnan yli."
    },
    "echo": {
      "label": "Toistokaiku",
      "description": "Toista ääntä hiipuvina kopioina. Kaiut soivat valinnan yli."
    },
    "chorus": {
      "label": "Chorus",
      "description": "Paksunna ääntä hitaasti liikkuvalla kopiolla itsestään."
    },
    "distortion": {
      "label": "Särö",
      "description": "Kyllästä ja leikkaa signaalia karheuden ja lämmön lisäämiseksi."
    },
    "bitcrusher": {
      "label": "Bitcrusher",
      "description": "Lo-fi-digitaalista karheutta pienemmällä bittimäärällä ja matalammalla näytetaajuudella."
    },
    "tremolo": {
      "label": "Tremolo",
      "description": "Sykkivä äänenvoimakkuuden vaihtelu ylös ja alas."
    },
    "change-speed": {
      "label": "Muuta nopeutta",
      "description": "Nopeuta tai hidasta. Sävelkorkeus muuttuu nopeuden mukana kuten nauhalla."
    },
    "invert": {
      "label": "Käännä vaihe",
      "description": "Käännä aaltomuodon napaisuus."
    },
    "remove-dc-offset": {
      "label": "Poista DC-siirtymä",
      "description": "Keskitä aaltomuoto, joka on nollan ylä- tai alapuolella."
    },
    "groups": {
      "Tone": "Sävy",
      "Dynamics": "Dynamiikka",
      "Space": "Tila",
      "Character": "Luonne",
      "Time": "Aika"
    }
  }
};
