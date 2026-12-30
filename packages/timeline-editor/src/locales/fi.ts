export default {
  "common": {
    "save": "Tallenna",
    "cancel": "Peruuta"
  },
  "batch2_25": {
    "common": {
      "apply": "Käytä"
    },
    "audioGain": {
      "title": "Äänen vahvistus",
      "change": "Muuta",
      "setGainTo": "Aseta vahvistukseksi",
      "adjustGainBy": "Säädä vahvistusta",
      "gain": "Vahvistus",
      "rangeError": "Anna arvo väliltä {{min}}–{{max}} dB.",
      "noAudio": "Yhdessäkään valitussa leikkeessä ei ole ääntä.",
      "appliesToOne": "Koskee valittua leikettä.",
      "appliesToMany_one": "Koskee {{count}} äänellistä leikettä.",
      "appliesToMany_other": "Koskee {{count}} äänellistä leikettä."
    },
    "pasteAttributes": {
      "title": "Liitä ominaisuudet",
      "confirm": "Liitä",
      "from": "Lähteestä \"{{name}}\"",
      "empty": "Kopioidussa leikkeessä ei ole mitään, mitä nämä leikkeet voisivat ottaa.",
      "groups": {
        "motion": "Liike (sijainti, skaalaus, kierto, rajaus, kulmat)",
        "opacity": "Peittävyys ja sekoitustila",
        "effects": "Videoefektit",
        "animations": "Animaatiot ja avainruudut",
        "speed": "Nopeus",
        "volume": "Äänenvoimakkuus",
        "audioEffects": "Ääniefektit"
      }
    },
    "speedDuration": {
      "title": "Leikkeen nopeus / kesto",
      "speed": "Nopeus",
      "duration": "Kesto",
      "rangeError": "{{min}}–{{max}} %",
      "ripple": "Aaltomuokkaus, siirtää perässä tulevia leikkeitä",
      "multipleClips_one": "{{count}} leike saa tämän nopeuden. Kesto määräytyy leikkeen oman pituuden mukaan.",
      "multipleClips_other": "Kaikki {{count}} leikettä saavat tämän nopeuden. Kesto määräytyy kunkin leikkeen oman pituuden mukaan."
    }
  },
  "batch2_26": {
    "daw": {
      "dock": {
        "noClipOpen": "Ei avointa leikettä",
        "noClipOpenDescription": "Kaksoisnapsauta MIDI-leikettä muokataksesi sen nuotteja tässä.",
        "editSelectedClip": "Muokkaa valittua leikettä",
        "mixer": "Mikseri",
        "devices": "Laitteet",
        "pianoRoll": "Pianorulla",
        "harmony": "Harmonia",
        "ariaLabel": "DAW-telakka",
        "dock": "Telakka"
      },
      "mixer": {
        "title": "Mikseri",
        "channels": "Kanavat",
        "emptyTitle": "Ei ääni- tai MIDI-raitoja",
        "emptyDescription": "Lisää ääni- tai MIDI-raita miksataksesi sitä tässä.",
        "levelEdit": "{{channel}}, taso {{level}}, muokkaa",
        "levelDb": "{{channel}}, taso desibeleinä",
        "channelAriaLabel": "Kanava {{channel}}",
        "openInstrument": "Avaa {{instrument}}",
        "openTrackInstrument": "Avaa kanavan {{channel}} soitin, {{instrument}}",
        "stereoOut": "Stereolähtö",
        "pan": "{{channel}}, panorointi",
        "unmuteChannel": "Poista mykistys: {{channel}}",
        "muteChannel": "Mykistä {{channel}}",
        "unsolo": "Poista soolo",
        "solo": "Soolo",
        "unsoloChannel": "Poista soolo: {{channel}}",
        "soloChannel": "Soolo: {{channel}}"
      },
      "transport": {
        "masterLevel": "Päätaso",
        "toolbar": "Toisto-ohjaimet",
        "returnToStart": "Palaa alkuun",
        "pause": "Tauko",
        "play": "Toista",
        "stopAndReturn": "Pysäytä ja palaa alkuun",
        "stop": "Pysäytä",
        "loopOn": "Silmukka päällä: toistaa alku- ja loppupisteen välin",
        "loopOff": "Toista silmukkana valinta tai näytöllä näkyvät tahdit",
        "loop": "Silmukka",
        "metronomeOn": "Metronomi päällä",
        "metronomeOff": "Metronomi pois",
        "metronome": "Metronomi",
        "position": "Sijainti",
        "barsBeatsTicks": "Tahdit, iskut ja tikit",
        "timecode": "Aikakoodi",
        "tempoBpm": "Tempo (BPM)",
        "timeSignature": "Tahtilaji",
        "unmute": "Poista mykistys",
        "mute": "Mykistä",
        "volume": "Äänenvoimakkuus",
        "master": "Pääväylä"
      },
      "effects": {
        "noEditor": "Tällä efektillä ei ole vielä editoria.",
        "add": "Lisää efekti"
      },
      "devices": {
        "loading": "Ladataan {{label}}",
        "channel": "Kanava",
        "audio": "Ääni",
        "noChannelSelected": "Kanavaa ei ole valittu",
        "noChannelSelectedDescription": "Valitse ääni- tai MIDI-raita tai pääväylä nähdäksesi sen laitteet.",
        "deviceChain": "Laiteketju"
      }
    }
  },
  "batch2_27": {
    "panels": {
      "daw": "DAW",
      "program": "Ohjelma",
      "source": "Lähde",
      "timeline": "Aikajana",
      "script": "Käsikirjoitus",
      "inspector": "Tarkastelija",
      "shot": "Otos",
      "instruments": "Soittimet",
      "assistant": "Avustaja",
      "history": "Historia",
      "code": "Koodi",
      "storyboard": "Kuvakäsikirjoitus",
      "effectControls": "Tehosteasetukset",
      "motion": "Liike",
      "color": "Väri",
      "ai": "Tekoäly"
    },
    "unavailable": {
      "tracks": "DAW-tilassa on oma raitanäkymänsä. Poista se käytöstä (Alt+M) avataksesi Aikajana-paneelin.",
      "source": "Valitse aineisto Aineistot-kohdasta avataksesi sen Lähde-paneelissa.",
      "shot": "Valitse otosleike avataksesi sen Otos-paneelin.",
      "instruments": "Lisää MIDI-raita käyttääksesi Soittimia.",
      "code": "Tällä aikajanalla ei ole koodia.",
      "transcript": "Tällä aikajanalla ei ole käsikirjoitusta.",
      "generic": "Paneelissa {{panel}} ei ole vielä näytettävää."
    }
  },
  "i18n-cont-inspector-02": {
    "keyframes": {
      "properties": {
        "opacity": "Peittävyys",
        "position": "Sijainti",
        "scale": "Skaalaus",
        "rotation": "Kierto",
        "orbit": "Kiertorata",
        "fieldOfView": "Näkökenttä",
        "zoom": "Zoomaus",
        "cameraPosition": "Sijainti",
        "cameraTarget": "Kohde",
        "cameraLens": "Objektiivi",
        "cameraRoll": "Kallistus"
      },
      "inputs": {
        "opacity": "Peittävyys",
        "positionX": "Sijainti X",
        "positionY": "Sijainti Y",
        "scaleX": "Skaalaus X",
        "scaleY": "Skaalaus Y",
        "rotationDegrees": "Kierto asteina",
        "cameraAzimuth": "Kameran atsimuutti",
        "cameraElevation": "Kameran korkeuskulma",
        "cameraFieldOfView": "Kameran näkökenttä",
        "cameraZoom": "Kameran zoomaus",
        "cameraPositionX": "Kameran sijainti X",
        "cameraPositionY": "Kameran sijainti Y",
        "cameraPositionZ": "Kameran sijainti Z",
        "cameraTargetX": "Kameran kohde X",
        "cameraTargetY": "Kameran kohde Y",
        "cameraTargetZ": "Kameran kohde Z",
        "cameraLens": "Kameran objektiivi millimetreinä",
        "cameraRoll": "Kameran kallistus asteina"
      },
      "easing": {
        "linear": "Lineaarinen",
        "easeIn": "Pehmeä alku",
        "easeOut": "Pehmeä loppu",
        "easeInOut": "Pehmeä alku ja loppu",
        "hold": "Pidä"
      },
      "laneLabel": "{{property}} – avainkehykset",
      "keyframeAt": "{{property}} – avainkehys kohdassa {{time}}",
      "keyframeTooltip": "Vedä muuttaaksesi ajoitusta. Napsauta hiiren oikealla pehmennystä tai poistoa varten.",
      "keyframeMenuLabel": "{{property}} – avainkehyksen asetukset",
      "deleteKeyframe": "Poista avainkehys",
      "movePlayheadToAnimate": "Siirrä toistopää leikkeen kohdalle animoidaksesi",
      "stopAnimatingTooltip": "Lopeta ominaisuuden {{property}} animointi",
      "animateTooltip": "Animoi {{property}}",
      "stopAnimatingLabel": "Lopeta ominaisuuden {{property}} animointi",
      "animateLabel": "Animoi {{property}}",
      "previousKeyframe": "Edellinen avainkehys",
      "deleteAtPlayhead": "Poista avainkehys toistopään kohdalta",
      "addAtPlayhead": "Lisää avainkehys toistopään kohdalle",
      "deletePropertyKeyframe": "Poista {{property}} – avainkehys",
      "addPropertyKeyframe": "Lisää {{property}} – avainkehys",
      "nextKeyframe": "Seuraava avainkehys"
    }
  },
  "i18n-cont-music-09": {
    "effects": {
      "labels": {
        "gain": "Vahvistus",
        "eq3": "3-kaistainen EQ",
        "filter": "Suodin",
        "compressor": "Kompressori",
        "colorCorrection": "Väri",
        "videoBlur": "Sumennus",
        "sharpen": "Terävöinti",
        "vignette": "Vinjetti",
        "chromaKey": "Chroma key",
        "eq": "EQ",
        "ott": "OTT",
        "comp": "Kompressori",
        "drive": "Särö",
        "lab": "Laboratorio",
        "chorus": "Chorus",
        "echo": "Nauhakaiku",
        "reverb": "Kaiunta",
        "limiter": "Rajoitin"
      },
      "parameters": {
        "gainDb": "Vahvistus",
        "frequency": "Taajuus",
        "q": "Q",
        "attackMs": "Attack",
        "releaseMs": "Release",
        "kneeDb": "Polvi",
        "brightness": "Kirkkaus",
        "contrast": "Kontrasti",
        "saturation": "Kylläisyys",
        "hue": "Sävy",
        "temperature": "Lämpötila",
        "tint": "Vivahde",
        "shadows": "Varjot",
        "highlights": "Kohokohdat",
        "radius": "Säde",
        "amount": "Määrä",
        "threshold": "Kynnys",
        "intensity": "Voimakkuus",
        "softness": "Pehmeys",
        "tolerance": "Toleranssi",
        "spill": "Vuoto",
        "thresholdDb": "Kynnys"
      },
      "mode": "Tila",
      "filter": {
        "lowPass": "Alipäästö",
        "highPass": "Ylipäästö",
        "bandPass": "Kaistanpäästö"
      },
      "eq": {
        "band": "{{band}}-kaista",
        "bands": {
          "low": "Matala",
          "mid": "Keski",
          "high": "Korkea"
        },
        "lowShelf": "Matala hylly",
        "midPeak": "Keskipiikki",
        "highShelf": "Korkea hylly",
        "curveHelp": "Aseta taajuus ja vahvistus vetämällä kahvoja. Muuta Q-arvoa vierittämällä keskikahvan päällä.",
        "curveHint": "Vedä kaistoja · vieritä keskikahvaa Q:ta varten"
      },
      "frequencyShort": "Taaj.",
      "q": "Q",
      "compressor": {
        "ratio": "Suhde",
        "curveHelp": "Aseta kynnys vetämällä T:tä ja suhde vetämällä R:ää. Muuta polven leveyttä vierittämällä T:n päällä.",
        "curveHint": "Vedä T = kynnys · R = suhde · vieritä T = polvi"
      },
      "chromaKeyColor": "Avainväri",
      "reorderHelp": "Järjestä uudelleen vetämällä tai käytä Alt + nuolinäppäimiä",
      "reorder": "Järjestä efekti {{label}} uudelleen",
      "removeHelp": "Poista efekti",
      "remove": "Poista efekti {{label}}",
      "fxChain": "Efektiketju",
      "dspChain": "DSP-ketju",
      "add": "Lisää",
      "emptyPrefix": "Ei efektejä. Napsauta",
      "emptySuffix": "lisätäksesi efektin."
    }
  },
  "i18n-next3": {
    "timeline": {
      "projectSettings": {
        "title": "Projektin asetukset",
        "apply": "Käytä",
        "canvasSize": "Kankaan koko",
        "canvasPreset": "Kankaan esiasetus",
        "width": "Leveys",
        "height": "Korkeus",
        "frameRate": "Kuvataajuus",
        "frameRatePreset": "Kuvataajuuden esiasetus",
        "tempo": "Tempo",
        "beatsPerBar": "Iskuja tahdissa",
        "beatUnit": "Iskun yksikkö",
        "beatOneAt": "Ensimmäinen isku kohdassa",
        "zeroOrMore": "0 tai enemmän",
        "custom": "Mukautettu…",
        "resolutions": {
          "1920x1080": "1080p — 1920 × 1080 (16:9)",
          "1280x720": "720p — 1280 × 720 (16:9)",
          "3840x2160": "4K UHD — 3840 × 2160 (16:9)",
          "1080x1920": "Pysty — 1080 × 1920 (9:16)",
          "1080x1080": "Neliö — 1080 × 1080 (1:1)",
          "1080x1350": "Muotokuva — 1080 × 1350 (4:5)"
        },
        "parts_one": "{{count}} osa säilyttää samat nuotit ja soi uudella nopeudella. Leike venyy ensimmäisen iskun ympäri. Kuva- ja äänileikkeet pysyvät paikoillaan.",
        "parts_other": "{{count}} osaa säilyttävät samat nuotit ja soivat uudella nopeudella. Leikkeet venyvät ensimmäisen iskun ympäri. Kuva- ja äänileikkeet pysyvät paikoillaan.",
        "clips_one": "leike",
        "clips_other": "leikettä",
        "midiNote_one": "{{count}} osa säilyttää samat nuotit ja soi uudella nopeudella — leike venyy ensimmäisen iskun ympäri. Kuva- ja äänileikkeet pysyvät paikoillaan.",
        "midiNote_other": "{{count}} osaa säilyttävät samat nuotit ja soivat uudella nopeudella — leikkeet venyvät ensimmäisen iskun ympäri. Kuva- ja äänileikkeet pysyvät paikoillaan.",
        "canvasHelp": "Koskee esikatselua ja vietyä videota. Olemassa olevat leikkeet säilyttävät oman lähdetarkkuutensa ja skaalataan kankaan kokoon."
      },
      "adaptFormat": {
        "trackUnavailable": "Seuraa ensin kohdetta, jotta voit käyttää valintaa ”Seuraa valittua kohdetta”.",
        "smartUnavailable": "Älykäs rajaus tarvitsee ajantasaisen kohteen seurannan tai määritetyn rajauksen jokaiselle kuvaleikkeelle. Käytä keskitystä, kunnes nämä tiedot ovat saatavilla.",
        "title": "Mukauta muoto",
        "createPlural_one": "Luo mukautus",
        "createPlural_other": "Luo mukautukset",
        "createSingular": "Luo mukautus",
        "original": "Alkuperäinen",
        "targetFormats": "Kohdemuodot",
        "strategy": "Menetelmä",
        "center": "Keskitä",
        "smartReframe": "Älykäs rajaus",
        "followObject": "Seuraa valittua kohdetta",
        "reframeSubject": "Rajauksen kohde",
        "safeMargin": "Turvamarginaali",
        "note": "Uudet sekvenssit jakavat lähdemedian. Alkuperäisen editoinnin kokoa tai sisältöä ei muuteta."
      },
      "history": {
        "saveTypes": {
          "manual": "Manuaalinen",
          "autosave": "Automaattinen",
          "restore": "Palautus"
        },
        "restoreVersionLabel": "Palauta versio {{version}}",
        "deleteVersionLabel": "Poista versio {{version}}",
        "restore": "Palauta",
        "delete": "Poista",
        "saveAction": "tallentaa version",
        "restoreAction": "palauttaa version",
        "deleteAction": "poistaa version",
        "saving": "Tallennetaan…",
        "saveVersion": "Tallenna versio",
        "title": "Historia",
        "loading": "Ladataan versioita",
        "loadError": "Versioiden lataaminen epäonnistui",
        "loadErrorSummary": "Aikajanan versioiden lataaminen epäonnistui",
        "emptyTitle": "Ei vielä versioita",
        "emptyDescription": "Tallenna versio, niin sekvenssistä jää tilannevedos, johon voit palata.",
        "saveDialogTitle": "Tallenna versio",
        "nameLabel": "Nimi (valinnainen)",
        "snapshotHelp": "Tallentaa sekvenssin tilannevedoksen sellaisena kuin se on nyt.",
        "restoreQuestion": "Palautetaanko?",
        "restoreVersionQuestion": "Palautetaanko v{{version}}?",
        "restoreDescription": "Tämä korvaa nykyiset raidat, leikkeet ja merkit kyseisellä tilannevedoksella.",
        "restoreHelp": "Nykyisestä tilasta tallennetaan ensin tilannevedos, joten voit kumota palautuksen tästä luettelosta.",
        "deleteQuestion": "Poistetaanko?",
        "deleteVersionQuestion": "Poistetaanko v{{version}}?",
        "deleteWarning": "Tätä toimintoa ei voi kumota."
      },
      "tools": {
        "select": "Valitse",
        "cut": "Leikkaa",
        "ripple": {
          "label": "Ripple-editointi",
          "description": "Vedä reunaa. Myöhemmät leikkeet seuraavat, joten väliä ei synny"
        },
        "rippleDescription": "Trimmaukset ja poistot sulkevat välin",
        "dropMode": "Pudotustila",
        "overwrite": "Korvaa",
        "overwriteDescription": "Pudotus korvaa sen, minkä päälle se osuu",
        "insert": "Lisää väliin",
        "insertDescription": "Pudotus siirtää myöhempiä leikkeitä oikealle (tai Ctrl+veto missä tahansa tilassa)",
        "overlap": "Päällekkäin",
        "overlapDescription": "Pudotus pinoaa ja ristihäivyttää",
        "snap": "Kohdistus",
        "snapDescription": "Ohita pitämällä Alt pohjassa vedettäessä",
        "bars": "Tahdit",
        "barsDescription": "Viivain laskee tahteja ja iskuja sekuntien sijaan",
        "gridDivision": "Ruudukon jako",
        "linked": "Linkitetty",
        "linkedDescription": "Video ja sen ääni liikkuvat yhdessä",
        "follow": "Seuraa",
        "followDescription": "Raidat vierivät niin, että toistokohta pysyy näkyvissä toiston aikana",
        "trackSelect": {
          "label": "Raidan valinta",
          "description": "Napsauta valitaksesi kaikki leikkeet siitä eteenpäin. Shift: vain kyseinen raita"
        },
        "trackSelectBackward": {
          "label": "Raidan valinta taaksepäin",
          "description": "Napsauta valitaksesi kaikki leikkeet siihen asti. Shift: vain kyseinen raita"
        },
        "roll": {
          "label": "Rolling-editointi",
          "description": "Vedä leikkauskohtaa. Viereinen leike menettää sen, minkä tämä saa"
        },
        "rateStretch": {
          "label": "Nopeuden venytys",
          "description": "Vedä reunaa. Leikkeen nopeus muuttuu täyttämään uuden pituuden"
        },
        "slip": {
          "label": "Slip",
          "description": "Vedä leikettä muuttaaksesi, mikä osa lähteestä toistetaan"
        },
        "slide": {
          "label": "Slide",
          "description": "Vedä leikettä raitaa pitkin. Molemmin puolin olevat leikkeet trimmautuvat mukana"
        },
        "hand": {
          "label": "Käsi",
          "description": "Vieritä aikajanaa vetämällä"
        },
        "zoom": {
          "label": "Zoomaus",
          "description": "Napsauta lähentääksesi kyseiseen kohtaan. Alt-napsautus loitontaa"
        }
      }
    }
  },
  "i18n-next6": {
    "common": {
      "back": "Takaisin",
      "cancel": "Peruuta",
      "delete": "Poista",
      "save": "Tallenna",
      "search": "Hae"
    },
    "preview": {
      "autoQuality": "Automaattinen ({{quality}})",
      "exitFullscreen": "Poistu koko näytöstä",
      "framesPerSecond_one": "{{count}} fps",
      "framesPerSecond_other": "{{count}} fps",
      "full": "Täysi",
      "fullscreen": "Koko näyttö",
      "half": "Puolikas",
      "goToStart": "Siirry alkuun",
      "goToEnd": "Siirry loppuun",
      "loop": "Silmukka",
      "loopOnDescription": "Silmukka päällä: toisto toistaa alku- ja loppupisteen välisen alueen",
      "loopPlayback": "Toista silmukkana",
      "mute": "Mykistä",
      "nextClipBoundary": "Seuraava leikkeen raja",
      "pause": "Tauko",
      "play": "Toista",
      "previewArea": "Esikatselualue",
      "previewQuality": "Esikatselun laatu",
      "previousClipBoundary": "Edellinen leikkeen raja",
      "quarter": "Neljännes",
      "scrubTimeline": "Selaa aikajanaa",
      "showMatte": "Näytä maski",
      "showSubjectMatte": "Näytä valitun leikkeen kohteen maski ruudun sijaan",
      "stepBackOneFrame": "Siirry yksi ruutu taaksepäin",
      "stepForwardOneFrame": "Siirry yksi ruutu eteenpäin",
      "stop": "Pysäytä",
      "stopAndReturnToStart": "Pysäytä ja palaa alkuun",
      "transport": "Toisto-ohjaimet",
      "unmute": "Poista mykistys",
      "volume": "Äänenvoimakkuus"
    },
    "trackHeader": {
      "clickToRename": "Nimeä uudelleen napsauttamalla",
      "deleteTrack": "Poista raita",
      "deleteTrackQuestion": "Poistetaanko raita?",
      "dragToReorder": "Järjestä raitaa vetämällä",
      "duplicateTrack": "Monista raita",
      "editInstrument": "Muokkaa soitinta",
      "effectsChainEmpty": "Efektiketju (tyhjä)",
      "effectsChain_one": "Efektiketju ({{count}} efekti)",
      "effectsChain_other": "Efektiketju ({{count}} efektiä)",
      "hideEffectsChain": "Piilota efektiketju",
      "hideTrack": "Piilota raita",
      "insertTrackAbove": "Lisää {{type}}-raita yläpuolelle",
      "insertTrackBelow": "Lisää {{type}}-raita alapuolelle",
      "instrumentFor": "Soitin: {{name}}",
      "presetFor": "Esiasetus: {{name}}",
      "lockTrack": "Lukitse raita",
      "moveToFolder": "Siirrä kansioon {{name}}",
      "mute": "Mykistä",
      "newFolderWithTrack": "Uusi kansio tällä raidalla",
      "notTargetedDescription": "Ei kohteena: toistokohdan muokkaukset ja liittäminen ohittavat tämän raidan. Aseta kohteeksi napsauttamalla.",
      "removeFromFolder": "Poista kansiosta",
      "rename": "Nimeä uudelleen",
      "reorderTrack": "Järjestä {{name}}",
      "resizeTrackHeight": "Muuta raidan korkeutta",
      "showEffectsChain": "Näytä efektiketju",
      "showTrack": "Näytä raita",
      "solo": "Soolo",
      "syncLockOffDescription": "Synkronointilukitus pois: muiden raitojen ripple-muokkaukset jättävät tämän paikalleen. Ota käyttöön napsauttamalla.",
      "syncLockOnDescription": "Synkronointilukitus päällä: muiden raitojen ripple-muokkaukset siirtävät tätä. Poista käytöstä napsauttamalla.",
      "targetTrack": "Kohderaita {{type}} {{index}}",
      "targetedDescription": "Kohteena: toistokohdan muokkaukset, lähdemuokkaukset ja liittäminen käyttävät tätä raitaa. Poista kohteena olo napsauttamalla.",
      "trackAndClipsDeleted": "Raita \"{{name}}\" ja kaikki sen leikkeet poistetaan.",
      "trackName": "Raidan nimi: {{name}}",
      "trackTypeIndex": "{{type}}-raita {{index}}",
      "turnSyncLockOff": "Poista synkronointilukitus käytöstä",
      "turnSyncLockOn": "Ota synkronointilukitus käyttöön",
      "typeIndex": "{{type}} {{index}}",
      "unlockToDelete": "Avaa raidan \"{{name}}\" ja sen leikkeiden lukitus poistaaksesi sen",
      "unlockTrack": "Avaa raidan lukitus",
      "unmute": "Poista mykistys",
      "unsolo": "Poista soolo"
    }
  },
  "i18n-next15": {
    "wavetable": {
      "decoding": "Puretaan…",
      "decodeFailed": "Purku epäonnistui: {{error}}",
      "audioMetadata": "{{duration}} s · {{sampleRate}} Hz · {{samples}} näytettä",
      "maxFrames_one": "Enintään {{count}} kehys",
      "maxFrames_other": "Enintään {{count}} kehystä",
      "close": "Sulje",
      "drawTab": "Piirrä",
      "importAudio": "Tuo ääni",
      "name": "Nimi",
      "readOnlyHint": "Vain luku (tehdasasetus). Monista muokataksesi.",
      "drawHint": "Piirrä valittu kehys vetämällä. POS siirtyy kehysten läpi toiston aikana.",
      "seed": "Siemen",
      "sine": "Sini",
      "saw": "Saha",
      "square": "Kantti",
      "triangle": "Kolmio",
      "pen": "Kynä",
      "smooth": "Pehmennä",
      "snap": "Kohdista",
      "clear": "Tyhjennä",
      "updateTable": "Päivitä taulukko",
      "createTable": "Luo taulukko",
      "file": "Tiedosto",
      "singleCycle": "Yksi jakso",
      "autoDetect": "Automaattinen tunnistus",
      "fixedLength": "Kiinteä pituus",
      "cycle": "Jakso",
      "samplesPerFrame": "näytettä / kehys",
      "loadAudioToBegin": "Aloita lataamalla äänitiedosto",
      "audioModeHelp": "Yksi jakso: koko leike = 1 kehys. Automaattinen tunnistus: arvioi sävelkorkeus ja leikkaa jaksoittain. Kiinteä pituus: leikkaa N näytteen välein. Enintään {{count}} kehystä.",
      "loadFrames": "Lataa kehykset →",
      "previousPreset": "Edellinen esiasetus",
      "presetName": "Esiasetuksen nimi",
      "preset": "Esiasetus",
      "custom": "Mukautettu",
      "factory": "Tehdas",
      "user": "Käyttäjä",
      "unsavedChanges": "Tallentamattomia muutoksia",
      "nextPreset": "Seuraava esiasetus",
      "browse": "Selaa",
      "save": "Tallenna",
      "scope": "Oskilloskooppi",
      "spectrum": "Spektri",
      "midi": "MIDI",
      "voices_one": "Ääni",
      "voices_other": "Äänet",
      "eqLabel": "Nelikaistainen parametrinen taajuuskorjain",
      "fourBand": "4 kaistaa",
      "bypass": "Ohitus",
      "autoEqTitle": "Auto-EQ: sovita spektri referenssiin",
      "selectEqBand": "Valitse EQ-kaista",
      "selectEqBandNumber": "Valitse EQ-kaista {{count}}",
      "eqResponseLabel": "EQ-vaste. Aseta taajuus ja vahvistus vetämällä pisteitä.",
      "eqCorrectionTitle": "Korjaus, joka vastaisi referenssiä täsmälleen",
      "bypassedSuffix": ", ohitettu",
      "eqBandDetails": "EQ-kaista {{count}}, {{frequency}}, {{gain}}, Q {{q}}{{state}}",
      "eqBandInstructions": "Kaista {{count}}: vedä taajuus / vahvistus · vieritä Q · Shift hienosäätöön · palauta kaksoisnapsautuksella",
      "enableEqBand": "Ota EQ-kaista {{count}} käyttöön",
      "bandNumber": "Kaista {{count}}",
      "lowShelf": "Matala hylly",
      "bell": "Kello",
      "highShelf": "Korkea hylly",
      "resetSelectedBand": "Palauta valittu kaista",
      "reset": "Palauta"
    },
    "progressionBrowser": {
      "label": "Sointukulkujen selain",
      "title": "Sointukulut",
      "inKey": "sävellajissa {{key}}",
      "keyLabel": "Sävellaji",
      "searchLabel": "Hae sointukulkuja",
      "searchPlaceholder": "Hae tunnelmaa, numeroita tai sointua",
      "random": "Satunnainen",
      "done": "Valmis",
      "familyLabel": "Sointukulkujen ryhmä",
      "all": "Kaikki",
      "listLabel": "Sointukulut",
      "barCount_one": "{{count}} tahti",
      "barCount_other": "{{count}} tahtia",
      "chordCount_one": "{{count}} sointu",
      "chordCount_other": "{{count}} sointua",
      "noMatches": "Ei vastaavia sointukulkuja.",
      "footer": "Lataa napsauttamalla · ↑ ↓ selaa luetteloa · Lataus korvaa kohteen {{target}} · Enter / Esc sulkee"
    }
  },
  "i18n-next20": {
    "chordEditor": {
      "selected": "VALITTU",
      "root": "POHJASÄVEL",
      "type": "TYYPPI",
      "previousInversion": "Edellinen käännös",
      "inversion_one": "KÄÄNN. {{count}}",
      "inversion_other": "KÄÄNN. {{count}}",
      "nextInversion": "Seuraava käännös",
      "delete": "POISTA"
    },
    "bassPatchBrowser": {
      "title": "BL-1-patchit",
      "glyphLegend": "aalto · suodin · verhokäyrä · lfo",
      "timelineAuditionHint": "Aikajana soittaa patchin.",
      "shortAuditionHint": "Lyhyt bassolinja soi valittaessa.",
      "keysAuditionHint": "Kuuntele patcheja soittamalla koskettimia.",
      "wave": "Aalto",
      "filter": "Suodin",
      "env": "ENV",
      "lfo": "LFO",
      "reso": "Reso",
      "sustain": "Sustain",
      "lfoDepth": "LFO-syvyys",
      "off": "pois",
      "envelope": "A / D / R"
    },
    "kitMixPanel": {
      "label": "Rumpusetin automaattimiksaus",
      "title": "SETIN MIKSAUS",
      "listening": "KUUNNELLAAN {{percent}} %",
      "error": "VIRHE {{before}} → {{after}} dB",
      "needsTwoPads": "TARVITAAN KAKSI SOIVAA PADIA",
      "playThenLearn": "SOITA SETTIÄ JA OPETA SITTEN",
      "reference": "Setin miksauksen referenssi",
      "amountTitle": "Kuinka suuri osa sovitetuista tasomuutoksista otetaan käyttöön",
      "amount": "Setin miksauksen määrä",
      "stop": "PYSÄYTÄ",
      "relearn": "OPETA UUDELLEEN",
      "learn": "OPETA",
      "apply": "KÄYTÄ",
      "undo": "KUMOA",
      "spectrumLabel": "Setin spektri referenssiin verrattuna",
      "padMovesLabel": "Padien tasomuutokset",
      "kitEnergy": "{{percent}} % setin energiasta",
      "hold": "PIDÄ"
    }
  },
  "i18n-next24": {
    "presetBrowser": {
      "mode": {
        "kept": "SÄILYTETTY",
        "audition": "KOEKUUNTELU",
        "variant": "VARIANTTI",
        "bKept": "B · SÄILYTETTY"
      },
      "dialogLabel": "Esiasetusten selain",
      "search": "Hae",
      "searchPresets": "Hae esiasetuksia",
      "role": "Rooli",
      "character": "Luonne",
      "collection": "Kokoelma",
      "favorites": "suosikit",
      "user": "käyttäjä",
      "itemCount": "{{visible}}/{{total}}",
      "noMatches": "Mikään ei vastaa näitä suodattimia. Poista suodatin nähdäksesi lisää.",
      "removeFavorite": "Poista {{name}} suosikeista",
      "addFavorite": "Lisää {{name}} suosikkeihin",
      "untagged": "ilman tunnistetta",
      "keep": "SÄILYTÄ",
      "revert": "PALAUTA",
      "vary": "MUUNTELE",
      "phrase": "fraasi",
      "close": "SULJE",
      "trackDeviceStarting": "Raidan laite käynnistyy.",
      "auditionPhraseOnSelect": "Lyhyt fraasi soi valittaessa.",
      "playKeysToHear": "Kuuntele esiasetuksia soittamalla koskettimia.",
      "wave": "Aalto",
      "filter": "Suodin",
      "off": "pois",
      "resonance": "Reso",
      "sustain": "Sustain",
      "lfoDepth": "LFO-syvyys"
    },
    "wavetable": {
      "library": "KIRJASTO",
      "tableCount_one": "{{count}} TAULUKKO",
      "tableCount_other": "{{count}} TAULUKKOA",
      "new": "UUSI",
      "searchTables": "hae taulukoita",
      "factory": "TEHDAS",
      "user": "KÄYTTÄJÄ",
      "duplicate": "monista",
      "rename": "nimeä uudelleen",
      "delete": "poista"
    },
    "reverb": {
      "return": "{{source}} PALUU",
      "liveTail": "REAALIAIKAINEN HÄNTÄ",
      "stereoLevel": "STEREOTASO",
      "history": "3 s HISTORIA",
      "stereoCorrelationStatus": "Stereokorrelaatio {{status}}",
      "unavailableInSilence": "ei saatavilla hiljaisuudessa",
      "visualDescription": "{{source}} {{state}}. Vasen paluu {{left}}, oikea paluu {{right}}. Stereokorrelaatio {{correlation}}.",
      "active": "aktiivinen",
      "off": "pois",
      "bypassed": "ohitettu",
      "visualStereoReverb": "Visuaalinen stereokaiku{{context}}",
      "contextSuffix": ", {{context}}",
      "title": "KAIKU",
      "padSend": "PADIN LÄHETYS",
      "sendOff": "LÄHETYS POIS",
      "stereo": "STEREO",
      "bypass": "OHITUS",
      "stereoReverbTail": "Stereokaiun häntä",
      "leftReturn": "V PALUU",
      "rightReturn": "O PALUU",
      "stereoCorrelation": "Stereokorrelaatio",
      "correlationTooltip": "Märän signaalin V/O-korrelaatio: +1 on mono, 0 on korreloimaton, −1 on vastakkainen napaisuus",
      "correlation": "KORRELAATIO",
      "sharedBusNote": "JAETUN VÄYLÄN PALUU · SÄÄTIMET KOSKEVAT TÄTÄ PADIA"
    }
  },
  "timeline": {
    "timecode": {
      "currentTime": "Nykyinen aika",
      "editAria": "{{label}}. Napsauta kirjoittaaksesi ajan tai siirtymän",
      "editTitle": "Napsauta kirjoittaaksesi aikakoodin, tai +/- ruutuja siirtyäksesi"
    }
  },
  "i18n-next44-fablesynth-controls": {
    "controlMenu": {
      "actions": "Säätimen toiminnot",
      "setModulationSource": "Aseta modulaatiolähde",
      "routePolarity": "Reitityksen napaisuus",
      "bipolar": "bipolaarinen",
      "remove": "Poista {{route}}"
    },
    "deviceTabs": {
      "pages": "Laitteen {{device}} sivut",
      "edit": "MUOKKAA",
      "fx": "EFEKTIKETJU",
      "lab": "LAB",
      "padFx": "PAD-EFEKTIT",
      "groupFx": "RYHMÄEFEKTIT"
    },
    "knob": {
      "control": "Säädin: {{label}}"
    },
    "modSourceChip": {
      "dragToControl": "Vedä {{source}} säätimen päälle"
    },
    "powerButton": {
      "power": "Virta"
    },
    "stepper": {
      "previous": "Edellinen",
      "next": "Seuraava"
    },
    "vSlider": {
      "wavetablePosition": "Aaltotaulukon sijainti",
      "position": "SIJ"
    },
    "dynamics": {
      "low": "MATALA",
      "mid": "KESKI",
      "high": "KORKEA",
      "active": "aktiivinen",
      "bypassed": "ohitettu",
      "ottAria": "OTT {{state}}. Matalien, keskien ja korkeiden efektivahvistus: {{gains}} dB.",
      "compressorAria": "Kompressori {{state}}. Sisääntulo {{input}}, ulostulo {{output}} dBFS. Vahvistuksen vaimennus {{reduction}} dB.",
      "audioActivity": "Äänen aktiivisuus: {{kind}}",
      "input": "SISÄÄN",
      "output": "ULOS",
      "auto": "AUTO",
      "autoCompensation": "Mitattu automaattinen tasonkompensointi",
      "gainReduction": "Vahvistuksen vaimennus ennen automaattista kompensointia"
    },
    "autoComp": {
      "listening": "KUUNNELLAAN {{percent}} %",
      "fitStatus": "{{threshold}} dB · {{ratio}}:1 · {{attack}}/{{release}} ms · ≈{{gainReduction}} dB GR{{bpm}}{{estimate}}{{tooQuiet}}",
      "estimate": "ARVIO",
      "tooQuiet": "LIIAN HILJAINEN TÄLLE TYYLILLE",
      "playThenLearn": "SOITA, SITTEN OPI",
      "style": "Automaattikompressorin tyyli",
      "depthHelp": "Skaalaa tyylin vahvistuksen vaimennusta",
      "depth": "Automaattikompressorin syvyys",
      "histogram": "Sisääntulotason histogrammi, kynnys {{threshold}} dB",
      "stop": "PYSÄYTÄ",
      "relearn": "OPI UUDELLEEN",
      "learn": "OPI",
      "apply": "KÄYTÄ",
      "undo": "KUMOA",
      "styles": {
        "glue": "LIIMA",
        "glueHint": "Kevyt väylän yhtenäistys, transientit pääsevät läpi",
        "punch": "ISKU",
        "punchHint": "Hidas attack päästää iskun läpi, nopea palautuminen",
        "level": "TASO",
        "levelHint": "Tasoita osuus, joka vaihtelee kovan ja hiljaisen välillä",
        "peaks": "HUIPUT",
        "peaksHint": "Ota kiinni vain kovimmat iskut",
        "squash": "MURSKAUS",
        "squashHint": "Tiheä, selvästi pumppaava"
      }
    },
    "autoEq": {
      "noSignalTap": "EI SIGNAALIHAARAA",
      "listening": "KUUNNELLAAN {{percent}} %",
      "moves": "{{change}} dB MUUTOKSIA",
      "playThenLearn": "SOITA, SITTEN OPI",
      "reference": "Auto-EQ:n referenssi",
      "amountHelp": "Kuinka suuri osa mitatusta erosta korjataan",
      "amount": "Auto-EQ:n määrä",
      "stop": "PYSÄYTÄ",
      "relearn": "OPI UUDELLEEN",
      "learn": "OPI",
      "apply": "KÄYTÄ",
      "undo": "KUMOA",
      "references": {
        "mix": "MIKSI · MODERNI",
        "mixHint": "Tasapainoinen klubi-/elektronisen masterin kallistus",
        "warm": "MIKSI · LÄMMIN",
        "warmHint": "Tummempi yläpää, täyteläisempi alapää",
        "bright": "MIKSI · KIRKAS",
        "brightHint": "Esiin tuleva läsnäolo ja ilmavuus",
        "dub": "MIKSI · DUB",
        "dubHint": "Syvä sub, pehmeä ja tumma yläpää",
        "pink": "TASAINEN · PINKKI",
        "pinkHint": "Sama energia oktaavia kohden",
        "drums": "OSUUS · RUMMUT",
        "drumsHint": "Bassorummun paino, tiiviit keskiäänet, avoin yläpää",
        "bass": "OSUUS · BASSO",
        "bassHint": "Vankka alapää, vähän yläpäätä",
        "lead": "OSUUS · LIIDI",
        "leadHint": "Keskiäänipainotus, erillään bassosta",
        "pad": "OSUUS · MATTO",
        "padHint": "Pehmeä ja leveä, ohennettu alapää"
      }
    },
    "chorus": {
      "title": "Chorus",
      "stereo": "STEREO",
      "dry": "KUIVA",
      "bypass": "OHITUS",
      "active": "aktiivinen",
      "bypassed": "ohitettu",
      "aria": "Chorus {{state}}. Modulaation esikatselu kahden sekunnin ajalta, ei reaaliaikainen mittari. Nopeus {{rate}} Hz. Vasen viive 12 plus miinus {{left}} millisekuntia, oikea viive 17 plus miinus {{right}} millisekuntia. Miksaus {{mix}} prosenttia.",
      "modulation": "MODULAATIO",
      "delay": "VIIVE"
    }
  },
  "i18n-next45-fablesynth-effects": {
    "common": {
      "active": "aktiivinen",
      "bright": "kirkas",
      "bypass": "OHITUS",
      "bypassed": "ohitettu",
      "dark": "tumma",
      "neutral": "neutraali",
      "remove": "poista"
    },
    "drive": {
      "ariaLabel": "Särö",
      "chartAriaLabel": "{{type}}-saturaatio {{state}}, määrä {{amount}} prosenttia, miksaus {{mix}} prosenttia. Sävy {{tone}}. Siirtokäyrä ja efektisignaalin sävyvaste.",
      "hardClipping": "Kova leikkaus",
      "saturation": "4× SATURAATIO",
      "saturationType": "Saturaation tyyppi",
      "smoothClipping": "Tasainen pehmeä leikkaus",
      "tapeSaturation": "Pyöreä nauhatyylinen saturaatio",
      "transferMix": "SIIRTO / MIKSAUS",
      "wetTone": "EFEKTIN SÄVY"
    },
    "dynamics": {
      "autoCompTitle": "Automaattikompressointi: opettele tulotaso ja säädä kompressori",
      "autoGainFootnote": "AUTOM. VAHVISTUS · GR ENNEN AUTOM. · ~3 s HISTORIA",
      "compressorAriaLabel": "Kompressori",
      "input": "SISÄÄN",
      "keyedFootnote": "AVAINNETTU · EI AUTOM. VAHVISTUSTA · GR AVAIMESTA",
      "levelGain": "TASO / ± VAHVISTUS",
      "ottAriaLabel": "OTT-monikaistadynamiikka",
      "ottFootnote": "120 Hz / 2.5 kHz · EFEKTIN VAHVISTUS ENNEN AUTOM. · ±24 dB NÄKYMÄ",
      "output": "ULOS",
      "sidechainOffline": "VAIN SQ-4 — EI AVAINTA TÄÄLLÄ",
      "sidechain": "SIVUKETJU",
      "sidechainSource": "Kompressorin sivuketjun lähde",
      "softKnee": "PEHMEÄ POLVI",
      "threeBand": "3 KAISTAA"
    },
    "envelope": {
      "pages": "{{title}}-sivut"
    },
    "filter": {
      "controls": "Suodattimen säätimet",
      "power": "{{filter}} päälle/pois",
      "title": "SUODATTIMET"
    },
    "keyboard": {
      "legato": "legato",
      "legatoTitle": "LEGATO: monofonisen nuotin vaihto pitää verhokäyrät käynnissä, pois päältä ne käynnistyvät uudelleen",
      "monoMode": "monotila",
      "octaveDown": "oktaavi alas",
      "octaveUp": "oktaavi ylös"
    },
    "lab": {
      "ariaLabel": "Laboratorioefektit",
      "chartAriaLabel": "{{name}}: parametrikuva, ei reaaliaikainen mittari",
      "tagline": {
        "crush": "BITTI- JA NÄYTTEENOTTOTAAJUUDEN DESIMOINTI, VÄRISEVÄ KELLO",
        "reso": "NELJÄ KAMPASUODATINTA SOIVAT SOINTUNA",
        "shift": "TAAJUUSSIIRTO, SPIRAALIMAISET 1/16-KAIUT",
        "spray": "VIRITETTY RAEPILVI, HAJAUTETTU + KÄÄNNETTY",
        "glitch": "TEMPOON TAHDISTETTU BEAT REPEAT NAUHAHUOJUNNALLA"
      }
    },
    "lfo": {
      "show": "näytä LFO {{number}}",
      "slot": "LFO-paikka {{slot}}"
    },
    "matrix": {
      "addRoute": "LISÄÄ REITTI",
      "empty": "Ei vielä modulaatioreittejä.",
      "macros": "Makrot",
      "polarityTitle": "UNI työntää yhteen suuntaan, BI heiluu molempiin suuntiin",
      "removeRoute": "Poista reitti {{route}}",
      "routeAmount": "Reitin {{route}} määrä",
      "routeAuxSource": "Reitin {{route}} apulähde",
      "routeDestination": "Reitin {{route}} kohde",
      "routePolarity": "Reitin {{route}} napaisuus",
      "routeSource": "Reitin {{route}} lähde",
      "routes": "Modulaatioreitit",
      "sources": "Modulaatiolähteet",
      "title": "MOD-MATRIISI"
    },
    "osc": {
      "editWavetable": "muokkaa aaltotaulukkoa",
      "importDrawWavetable": "tuo / piirrä aaltotaulukko"
    },
    "echo": {
      "beatDivision": "Kaiun iskujako",
      "chartAriaDelayLabel": "{{effect}} {{state}}. Aika {{time}}. Vasen paluu {{left}}, oikea paluu {{right}}.",
      "chartAriaTapeLabel": "{{effect}} {{state}}. Aika {{time}}. Vasen paluu {{left}}, oikea paluu {{right}}. Nauhahuojunta {{drift}}.",
      "delay": "Viive",
      "driftTitle": "Viivepään todellinen modulaatio huojunnasta ja värinästä",
      "drift": "HUOJUNTA",
      "history": "~3 s HISTORIA",
      "levelDrift": "TASO / HUOJUNTA",
      "liveReturn": "REAALIAIKAINEN PALUU",
      "pingPongReturn": "PING-PONG-PALUU",
      "returnAndDrift": "Stereonauhakaiun paluu ja huojunta",
      "routing": "Kaiun reititys",
      "pingPong": "PING PONG",
      "stereo": "STEREO",
      "stereoTapeEcho": "Stereonauhakaiku",
      "sync": "TAHDISTUS",
      "syncedTimeTitle": "Aika seuraa valittua iskujakoa",
      "tapeEcho": "Nauhakaiku",
      "time": "AIKA",
      "visualizerAriaLabel": "{{name}}-visualisointi"
    },
    "wavetable": {
      "frames": "Kehykset",
      "deleteFrame": "Poista kehys",
      "addFrame": "Lisää kehys"
    },
    "limiter": {
      "ariaLabel": "Limitteri",
      "caption": "Katto {{ceiling}} dB",
      "displayAria": "Limitteri: tulon huippu {{input}} dB, lähdön huippu {{output}} dB, vahvistuksen vaimennus {{reduction}} dB"
    }
  },
  "i18n-next48": {
    "common": {
      "audio": "ÄÄNI",
      "browse": "SELAA",
      "off": "POIS",
      "output": "LÄHTÖ",
      "save": "TALLENNA",
      "scope": "ALUE",
      "unsavedChanges": "tallentamattomia muutoksia"
    },
    "knob": {
      "control": "{{label}}-säädin"
    },
    "stepper": {
      "next": "Seuraava",
      "previous": "Edellinen"
    },
    "slider": {
      "wavetablePosition": "Aaltotaulukon sijainti"
    },
    "filter": {
      "power": "Suodatin päälle/pois",
      "title": "SUODATIN"
    },
    "modulation": {
      "destination": "Mod {{route}} -kohde",
      "envDecay": "MOD-VERHOKÄYRÄN DEC {{value}}",
      "routeHint": "REITITÄ LÄHDE MIHIN TAHANSA PAD-PARAMETRIIN",
      "source": "Mod {{route}} -lähde",
      "title": "MOD"
    },
    "pads": {
      "hint": "KUUNTELE NAPSAUTTAMALLA · NIMEÄ UUDELLEEN KAKSOISNAPSAUTTAMALLA NIMEÄ",
      "rename": "Nimeä pad {{number}} uudelleen",
      "selectedOutput": "Valitun padin lähtö",
      "title": "PADIT"
    },
    "patch": {
      "label": "PATCH",
      "name": "Patchin nimi",
      "next": "Seuraava patch",
      "padPatch": "PADIN PATCH",
      "previous": "Edellinen patch",
      "selection": "Patchin valinta"
    },
    "kit": {
      "label": "SETTI",
      "name": "Setin nimi",
      "next": "Seuraava setti",
      "previous": "Edellinen setti",
      "selection": "Setin valinta"
    },
    "fx": {
      "delay": "VIIVE",
      "group": "RYHMÄN FX",
      "groupChannelStrip": "DR-1-rumpuryhmän kanavaliuska",
      "groupChannelStripTitle": "RUMPURYHMÄN KANAVALIUSKA",
      "pad": "PADIN FX",
      "padInsert": "PADIN FX-INSERTTI",
      "pingPong": "PING-PONG",
      "postMix": "MIKSAUKSEN JÄLKEEN",
      "power": "{{label}} päälle/pois",
      "scope": "FX-alue",
      "selectedPadEffects": "DR-1:n valitun padin efektit",
      "useGroupToLearn": "KÄYTÄ RYHMÄN FX:ÄÄ OPETTELUUN"
    },
    "bass": {
      "voiceMode": "MONO · VIIMEINEN NUOTTI\nLIUKUMAT SEURAAVAT VERHOKÄYRIÄ"
    },
    "keys": {
      "key": "Kosketin {{number}}",
      "playingHint": "LEGATO = LIUKU · SHIFT = AKSENTTI",
      "startHint": "SOITA KOSKETINTA KÄYNNISTÄÄKSESI LAITTEEN",
      "title": "KOSKETTIMET"
    }
  },
  "i18n-next59": {
    "tracks": {
      "addTrack": "Lisää raita",
      "track": "Raita",
      "newTrackFolder": "Uusi raitakansio",
      "types": {
        "video": "Video",
        "audio": "Ääni",
        "overlay": "Peitto",
        "subtitle": "Tekstitys",
        "midi": "MIDI",
        "chord": "Sointuraita"
      }
    },
    "rangeMenu": {
      "cut": "Leikkaa osio",
      "copy": "Kopioi osio",
      "paste": "Liitä osio toistokohtaan",
      "delete": "Poista osio",
      "insertSilence": "Lisää hiljaisuus",
      "duplicate": "Monista osio",
      "clear": "Tyhjennä alue",
      "overlay": "Valittu alue kaikilla raidoilla",
      "splitAtEdges": "Jaa leikkeet alueen reunoilta",
      "setLocators": "Aseta alku- ja loppupisteet alueeksi"
    },
    "clipMenu": {
      "insertSilence": "Lisää hiljaisuus ennen valintaa",
      "deleteSection": "Poista osio kaikilta raidoilta",
      "duplicateSection": "Monista osio kaikilla raidoilla",
      "splitAtPlayhead": "Jaa toistokohdassa",
      "editNotes": "Muokkaa nuotteja",
      "editVideo": "Muokkaa videota…",
      "duplicate": "Monista",
      "splitKeepNotes": "Jaa, jatka ylittäviä nuotteja",
      "repeat": "Toista…",
      "repeatTitle": "Toista leike",
      "repeatConfirm": "Toista",
      "renameConfirm": "Nimeä uudelleen",
      "copies": "Kopiot",
      "rename": "Nimeä uudelleen…",
      "renameTitle": "Nimeä leike uudelleen",
      "name": "Nimi",
      "color": "Väri…",
      "colorTitle": "Leikkeen väri",
      "noColor": "Ei väriä",
      "removeTransition": "Poista siirtymä",
      "crossFadeIn": "Ristihäivytys sisään",
      "removeFades": "Poista häivytykset",
      "fadeInOut": "Häivytä sisään ja ulos",
      "detectBeats": "Tunnista iskut",
      "regenerateClip": "Luo uudelleen uutena leikkeenä",
      "unlock": "Avaa lukitus",
      "lock": "Lukitse",
      "enable": "Ota käyttöön",
      "disable": "Poista käytöstä",
      "replaceClip": "Korvaa leike…",
      "sendToWorkflow": "Lähetä työnkulkuun…",
      "sendClipsToWorkflow_one": "Lähetä {{count}} leike työnkulkuun…",
      "sendClipsToWorkflow_other": "Lähetä {{count}} leikettä työnkulkuun…",
      "openNodeEditor": "Avaa solmueditorissa",
      "unlink": "Pura linkitys",
      "delete": "Poista"
    },
    "fadeShapes": {
      "fadeIn": "Sisäänhäivytyksen muoto",
      "fadeOut": "Uloshäivytyksen muoto",
      "labels": {
        "linear": "Lineaarinen",
        "sCurve": "S-käyrä",
        "plus3dB": "+3 dB",
        "minus3dB": "-3 dB"
      },
      "hints": {
        "linear": "Tasainen tasonmuutos.",
        "sCurve": "Pehmennetty molemmista päistä, suora keskeltä.",
        "plus3dB": "Kovempi keskeltä — pitää tason ristihäivytyksen yli.",
        "minus3dB": "Hiljaisempi keskeltä — häivytyksen pehmeä osa kestää pidempään."
      }
    },
    "script": {
      "add": "Lisää käsikirjoitus",
      "remove": "Poista käsikirjoitus"
    },
    "controls": {
      "timelineView": "Aikajananäkymä",
      "timelineZoom": "Aikajanan zoomaus",
      "zoomOut": "Loitonna aikajanaa",
      "horizontalZoom": "Vaakazoomaus",
      "zoomIn": "Lähennä aikajanaa",
      "zoomToFit": "Sovita näkymään",
      "trackHeight": "Raidan korkeus",
      "decreaseTrackHeight": "Pienennä raidan korkeutta",
      "verticalZoom": "Pystyzoomaus",
      "increaseTrackHeight": "Kasvata raidan korkeutta"
    },
    "folder": {
      "expand": "Laajenna kansio {{name}}",
      "collapse": "Kutista kansio {{name}}",
      "name": "Kansion nimi: {{name}}",
      "renameHint": "Nimeä kansio uudelleen kaksoisnapsauttamalla",
      "trackCount_one": "{{count}} raita",
      "trackCount_other": "{{count}} raitaa",
      "options": "Kansion {{name}} asetukset",
      "rename": "Nimeä kansio uudelleen",
      "ungroup": "Pura raitojen ryhmitys"
    },
    "vst": {
      "desktopOnly": "VST-soittimet soivat NodeToolin työpöytäsovelluksessa. Selaimessa tämä raita on äänetön.",
      "checking": "Etsitään VST-isäntää",
      "hostMissing": "VST-isäntää ei ole asennettu.",
      "plugin": "VST-soitin",
      "choose": "Valitse liitännäinen",
      "missingPlugin": "{{name}} (ei asennettu tähän)",
      "scanning": "Skannataan liitännäiskansioita",
      "none": "Vakioliitännäiskansioista ei löytynyt VST3-soittimia.",
      "openWindow": "Avaa liitännäisen ikkuna",
      "closeWindow": "Sulje liitännäisen ikkuna",
      "rescan": "Skannaa uudelleen",
      "hint": "Liitännäisen ikkunassa tehdyt äänimuutokset tallennetaan aikajanan mukana. Leikkeet renderöidään liitännäisen kautta toistettaessa."
    }
  },
  "i18n-next73": {
    "keyframe": {
      "at": "Avainkehys kohdassa {{time}}",
      "dragToMove": "Siirrä tätä avainkehystä vetämällä"
    },
    "playhead": {
      "label": "Toistokohta"
    },
    "scrollbar": {
      "horizontal": "Vieritä aikajanaa vaakasuunnassa"
    },
    "ruler": {
      "marker": "Merkki",
      "markerSeekHint": "{{label}} — siirry napsauttamalla",
      "markerAt": "{{label}} kohdassa {{time}}",
      "deleteMarker": "Poista merkki {{label}}",
      "barsHint": "Tahtiviivain — aseta toistokohta napsauttamalla tai vetämällä",
      "timeHint": "Aikaviivain — aseta toistokohta napsauttamalla tai vetämällä",
      "rangeStart": "Alueen alku",
      "rangeEnd": "Alueen loppu"
    },
    "clip": {
      "fallbackName": "Leike {{id}}",
      "label": "{{name}}{{disabled}}",
      "disabled": "(ei käytössä)",
      "fadeIn": "Sisäänhäivytys {{seconds}} sekuntia",
      "fadeOut": "Uloshäivytys {{seconds}} sekuntia",
      "transitionLength": "Siirtymän pituus",
      "openEntranceAnimation": "Avaa sisääntuloanimaation säätimet",
      "openExitAnimation": "Avaa poistumisanimaation säätimet",
      "openLoopAnimation": "Avaa silmukka- ja korostusanimaation säätimet",
      "loopHandle": "Vedä toistaaksesi klippiä silmukkana",
      "trimStart": "Trimmaa leikkeen alku",
      "trimEnd": "Trimmaa leikkeen loppu",
      "locked": "Leike lukittu"
    },
    "trackLane": {
      "locked": "Tämä raita on lukittu.",
      "singleAsset": "Pudota raidalle yksi aineisto kerrallaan.",
      "unsupportedMedia": "Kohdetta \"{{name}}\" ei voi tuoda: mediatyyppiä ei tueta.",
      "audio": "ääniraitaa",
      "videoOrOverlay": "video- tai peittoraitaa",
      "incompatibleMedia": "{{mediaType}}-aineistoa ei voi pudottaa tälle {{trackType}}-raidalle — käytä {{expected}}.",
      "textClipName": "Teksti",
      "textClipContent": "Teksti",
      "label": "Raita: {{name}}"
    },
    "tracks": {
      "region": "Raita-alue",
      "undo": "Kumoa ({{shortcut}})",
      "undoLabel": "Kumoa",
      "redo": "Tee uudelleen ({{shortcut}})",
      "redoLabel": "Tee uudelleen",
      "generate": "Generoi",
      "keyboardShortcuts": "Pikanäppäimet (?)",
      "resizeHeaders": "Muuta raitojen otsakkeiden kokoa",
      "title": "Raidat",
      "count": "{{count}} raitaa"
    }
  },
  "i18n-next79": {
    "clipTransform": {
      "transform": "Muunnos",
      "reset": "Palauta",
      "rotate180": "Kierrä 180°",
      "rotate90CW": "Kierrä 90° myötäpäivään",
      "rotate90CCW": "Kierrä 90° vastapäivään",
      "flipHorizontal": "Peilaa vaakasuunnassa",
      "flipVertical": "Peilaa pystysuunnassa"
    },
    "reframeFocus": {
      "focusPoint": "Uudelleenrajauksen kohdistuspiste"
    },
    "tracking": {
      "selectSubject": "Valitse seurattava kohde",
      "trackedSubject": "Seurattu kohde",
      "instructions": "Vedä kohteen ympärille. Enter luo laatikon. Nuolinäppäimet siirtävät sitä. Alt ja nuolinäppäimet muuttavat sen kokoa. Shift käyttää suurempia askelia. Delete tyhjentää sen. Escape lopettaa valinnan."
    },
    "transformGizmo": {
      "handlesLabel": "Muunnoskahvat: nuolinäppäimet siirtävät leikettä (Shift 10 px), piste palauttaa"
    }
  },
  "i18n-next77": {
    "bl1": {
      "ariaLabel": "BL-1-bassosyntetisaattori"
    },
    "wt1": {
      "ariaLabel": "WT-1-aaltotaulusyntetisaattori",
      "notPlaying": "Tämä raita ei soita WT-1:tä."
    },
    "wt1Body": {
      "pagesLabel": "WT-1-sivut",
      "tabs": {
        "edit": "MUOKKAA",
        "fx": "EFEKTIKETJU",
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
      "ariaLabel": "{{name}}-laite"
    },
    "fxControls": {
      "power": "{{label}}: virta",
      "previous": "Edellinen",
      "next": "Seuraava"
    },
    "harmony": {
      "chordLane": {
        "ariaLabel": "Sointuraita {{track}}: lisää sointu napsauttamalla tyhjää kohtaa",
        "chordAriaLabel": "Sointu {{chord}}",
        "empty": "LISÄÄ SOINTU NAPSAUTTAMALLA · TAI LATAA SOINTUKULKU",
        "progression": "SOINTUKULKU",
        "snap": "Sointujen tarttuminen",
        "bar": "TAHTI",
        "beat": "ISKU",
        "target": "NÄKYVIEN TAHTIEN SOINNUT"
      },
      "scaleStrip": {
        "title": "ASTEIKKO",
        "modeLabel": "Asteikkotila",
        "modes": {
          "off": "POIS",
          "key": "SÄVELLAJI",
          "chords": "SOINNUT"
        },
        "keyField": "SÄVELLAJI",
        "keyAriaLabel": "Asteikon sävellaji",
        "homeField": "KOTI",
        "scaleField": "ASTEIKKO",
        "typeAriaLabel": "Asteikon tyyppi",
        "autoOption": "AUTO",
        "keyHint": "KIRJOITETUT NUOTIT KOHDISTUVAT TOISTOSSA",
        "chordsHint": "JOKAINEN SOINTU ASETTAA ASTEIKON · VÄLIT KÄYTTÄVÄT KOTIA"
      },
      "chordRows": {
        "showNumerals": "Näytä roomalaisina numeroina",
        "preview": "Esikuuntelu",
        "tabHint": "Tab: seuraava sointu, Vaihto+Tab: edellinen",
        "signature": "Tahtilaji",
        "chord": "Sointu",
        "menu": "Sointutoiminnot",
        "applyProgression": "Käytä sointukulkua...",
        "detect": "Tunnista soinnut valinnasta",
        "transpose": "Transponoi soinnut...",
        "clear": "Tyhjennä soinnut",
        "empty": "Ei vielä sointuja. Pyydä avustajalta sointukulku tai valitse yksi.",
        "selectClip": "Valitse ensin MIDI- tai äänileike.",
        "noTimeline": "Aikajanaa ei ole avattu.",
        "pickerMode": "Sointujoukko",
        "triads": "Kolmisoinnut",
        "sevenths": "Septimisoinnut",
        "symbol": "Sointumerkki",
        "semitones": "Puolisävelaskeleet",
        "transposeApply": "Transponoi",
        "target": "SOINTURAITA"
      }
    }
  },
  "i18n-next98": {
    "envelope": {
      "title": "VERHO",
      "note": "SUODIN AD · VAHV. ADSR",
      "filter": "SUODIN",
      "accent": "KOROSTUS",
      "amp": "VAHV."
    },
    "filter": {
      "title": "SUODIN",
      "responseLabel": "LFO + VERHO → RAJA"
    },
    "oscillator": {
      "title": "OSK"
    },
    "sub": {
      "title": "ALI",
      "shape": "MUOTO",
      "octave": "OKT"
    }
  },
  "i18n-next107": {
    "drum": {
      "ampEnv": {
        "title": "VAHV. VERHO",
        "note": "AHD · ONE-SHOT"
      },
      "devicePages": "DR-1-sivut",
      "tabs": {
        "edit": "MUOKKAA",
        "padFx": "PAD-EFEKTIT",
        "groupFx": "RYHMÄN EFEKTIT"
      },
      "noise": {
        "title": "KOHINA/RING"
      },
      "oscillator": {
        "title": "OSK"
      },
      "pad": {
        "title": "PAD"
      },
      "pitchEnv": {
        "title": "SÄVELKORKEUDEN VERHO"
      },
      "position": "SIJ.",
      "sample": {
        "title": "NÄYTE"
      },
      "fx": {
        "allPads": "KAIKKI 16 PADIA"
      },
      "kitBrowser": {
        "title": "DR-1-sarjat",
        "glyphLegend": "bassorumpu · virveli · hi-hat · tomit",
        "audioOff": "Käynnistä aikajanan ääni kuullaksesi sarjat.",
        "timelinePlaying": "Aikajana soittaa sarjaa.",
        "auditionPlaying": "Yhden tahdin groove soi valittaessa.",
        "playPads": "Soita padeja kuullaksesi sarjat.",
        "kick": "BASSORUMPU",
        "snare": "VIRVELI",
        "hat": "HI-HAT",
        "toms": "TOMIT",
        "kickDecay": "Bassorummun decay",
        "snareDecay": "Virvelin decay",
        "hatDecay": "Hi-hatin decay",
        "tempo": "Tempo"
      },
      "padPatchBrowser": {
        "title": "DR-1-padien patchit",
        "glyphLegend": "sävelkorkeus · vahvistus · suodin · lähde",
        "audioOff": "Käynnistä aikajanan ääni kuullaksesi patchit.",
        "timelinePlaying": "Aikajana soittaa padia.",
        "auditionPlaying": "Valitusta padista soi kolme iskua valittaessa.",
        "playPad": "Soita padia kuullaksesi patchit.",
        "pitch": "SÄVELKORKEUS",
        "amp": "VAHV.",
        "filter": "SUODIN",
        "source": "LÄHDE",
        "pitchEnv": "Sävelkorkeuden verho",
        "ampDecay": "Vahvistuksen decay",
        "oscSample": "Osk. / näyte",
        "noiseRing": "Kohina / ring",
        "off": "pois"
      }
    }
  },
  "i18n-next112-timeline": {
    "tracks": {
      "emptyHint": "Vedä mediaa tähän kirjastosta tai lisää raita aloittaaksesi."
    },
    "preview": {
      "failureSummary": "Aikajanan esikatselu epäonnistui",
      "retry": "Yritä esikatselua uudelleen",
      "automaticRecoveryFailed": "Automaattinen palautus epäonnistui. Aikajanasi on ennallaan.",
      "restarting": "Käynnistetään esikatselua uudelleen…",
      "videoFailure": "Videon esikatselun dekoodaus pysähtyi. Tarkista, että lähdevideo on saatavilla ja toistettavissa.",
      "mediaFailure": "Esikatselun mediaa ei voitu ladata. Tarkista yhteytesi ja lähdeaineisto.",
      "rendererFailure": "Esikatselun renderöijä lakkasi toimimasta. Yritä esikatselua uudelleen tai lataa tämä välilehti uudelleen.",
      "stale": "vanhentunut",
      "bakeUnplayable": "esirenderöinti ei toistettavissa — reaaliaikainen 3D",
      "generating": "luodaan…",
      "renderingUnavailable": "Esikatselun renderöinti ei ole käytettävissä",
      "noMediaAt": "Ei mediaa kohdassa {{seconds}} s"
    }
  },
  "i18n-next116": {
    "fableSynth": {
      "tabs": {
        "edit": "MUOKKAA",
        "fxChain": "EFEKTIKETJU"
      },
      "pages": "{{device}}-sivut",
      "controls": {
        "noise": "Kohina"
      },
      "wavetableEditor": {
        "title": "AALTOTAULUKKO → {{oscillator}}"
      },
      "bass": {
        "lfo": "LFO",
        "lfoNote": "→ RAJATAAJUUS · TAHTIIN LUKITTU",
        "accentSlide": "KOROSTUS · LIUKU",
        "accentHint": "VELOCITY ≥ ACC VEL = KOROSTUS · PÄÄLLEKKÄISYYS = LIUKU"
      },
      "effects": {
        "drive": "Särö",
        "chorus": "Chorus"
      },
      "actions": {
        "ok": "OK"
      },
      "presetBrowser": {
        "title": "WT-1-esiasetukset"
      }
    }
  },
  "i18n-next119": {
    "trackLane": {
      "addText": "Lisää teksti",
      "addMidiClip": "Lisää MIDI-leike",
      "addGeneratedClipHere": "Lisää luotu leike tähän…",
      "closeGap": "Sulje väli",
      "addBlockoutSet": "Lisää blockout-lavastus",
      "addBlockoutSetFailed": "Blockout-lavastusta ei voitu lisätä: {{error}}"
    }
  },
  "transformWithWorkflow": {
    "open": "Muunna työnkululla…"
  },
  "timelineAutomation": {
    "groups": {
      "mixer": "Mikseri",
      "clips": "Tämän raidan leikkeet"
    },
    "params": {
      "volume": "Äänenvoimakkuus",
      "pan": "Panorointi",
      "opacity": "Peittävyys",
      "scale": "Skaalaus",
      "positionX": "Sijainti X",
      "positionY": "Sijainti Y",
      "rotation": "Kierto",
      "brightness": "Kirkkaus",
      "contrast": "Kontrasti",
      "saturation": "Kylläisyys",
      "hue": "Sävy",
      "blur": "Sumennus"
    },
    "showLanes": "Näytä automaatiokaistat",
    "hideLanes": "Piilota automaatiokaistat",
    "addLane": "Automatisoi parametri",
    "turnOff": "Poista kaista käytöstä",
    "turnOn": "Ota kaista käyttöön",
    "removeLane": "Poista kaista",
    "missingTarget": "Poistettu laite",
    "laneLabel": "Automaatiokaista: {{name}}",
    "deletePoint": "Poista piste",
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
      "extendUp": "Laajenna valintaa ylös",
      "extendDown": "Laajenna valintaa alas"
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
      "moreOptions": "Esikatselun asetukset",
      "stepFrameHint": "←/→ ruutu kerrallaan",
      "volume": "Äänenvoimakkuus"
    },
    "toolbar": {
      "moreTools": "Lisää työkaluja",
      "view": "Näkymä",
      "barsRuler": "Tahtiasteikko",
      "trackHeight": "Raidan korkeus"
    },
    "trackHeader": {
      "moreActions": "Raidan toiminnot",
      "targetTrack": "Kohderaita",
      "syncLock": "Synkronointilukitus",
      "effectsChain": "Tehosteketju",
      "automation": "Automaatio"
    }
  }
};
