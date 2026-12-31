export default {
  "common": {
    "save": "Enregistrer",
    "cancel": "Annuler"
  },
  "batch2_25": {
    "common": {
      "apply": "Postuler"
    },
    "audioGain": {
      "title": "Gain audio",
      "change": "Changement",
      "setGainTo": "Réglez le gain sur",
      "adjustGainBy": "Ajustez le gain en",
      "gain": "Gagner",
      "rangeError": "Entrez une valeur comprise entre {{min}} et {{max}} dB.",
      "noAudio": "Aucun des clips sélectionnés n'a de son.",
      "appliesToOne": "S'applique au clip sélectionné.",
      "appliesToMany_one": "S'applique au clip {{count}} avec son.",
      "appliesToMany_other": "S'applique aux clips {{count}} avec son.",
      "appliesToMany_many": "S'applique aux clips {{count}} avec son."
    },
    "pasteAttributes": {
      "title": "Coller les attributs",
      "confirm": "Coller",
      "from": "À partir de \"{{name}}\"",
      "empty": "Le clip copié ne contient rien que ces clips peuvent prendre.",
      "groups": {
        "motion": "Mouvement (position, échelle, rotation, recadrage, coins)",
        "opacity": "Opacité et mode de fusion",
        "effects": "Effets vidéo",
        "animations": "Animations et images clés",
        "speed": "Vitesse",
        "volume": "Volume",
        "audioEffects": "Effets audio"
      }
    },
    "speedDuration": {
      "title": "Vitesse/durée du clip",
      "speed": "Vitesse",
      "duration": "Durée",
      "rangeError": "{{min}}–{{max}}%",
      "ripple": "Montage par ondulation, déplacement des clips de fin",
      "multipleClips_one": "Tous les clips {{count}} prennent cette vitesse. La durée suit la longueur du clip.",
      "multipleClips_other": "Tous les clips {{count}} prennent cette vitesse. La durée suit la longueur de chaque clip.",
      "multipleClips_many": "Tous les clips {{count}} prennent cette vitesse. La durée suit la longueur de chaque clip."
    }
  },
  "batch2_26": {
    "daw": {
      "dock": {
        "noClipOpen": "Aucun clip ouvert",
        "noClipOpenDescription": "Double-cliquez sur un clip MIDI pour modifier ses notes ici.",
        "editSelectedClip": "Modifier le clip sélectionné",
        "mixer": "Mélangeur",
        "devices": "Appareils",
        "pianoRoll": "Rouleau de piano",
        "harmony": "Harmonie",
        "ariaLabel": "Station d'accueil DAW",
        "dock": "Quai"
      },
      "mixer": {
        "title": "Mélangeur",
        "channels": "Canaux",
        "emptyTitle": "Aucune piste audio ou MIDI",
        "emptyDescription": "Ajoutez une piste audio ou MIDI pour la mixer ici.",
        "levelEdit": "{{channel}} niveau {{level}}, modifier",
        "levelDb": "Niveau {{channel}} en dB",
        "channelAriaLabel": "Chaîne {{channel}}",
        "openInstrument": "Ouvrir {{instrument}}",
        "openTrackInstrument": "Ouvrez l'instrument {{channel}}, {{instrument}}",
        "stereoOut": "Sortie stéréo",
        "pan": "Poêle {{channel}}",
        "unmuteChannel": "Activer le son de {{channel}}",
        "muteChannel": "Muet {{channel}}",
        "unsolo": "Annuler le solo",
        "solo": "Solo",
        "unsoloChannel": "Annuler le solo {{channel}}",
        "soloChannel": "Solo {{channel}}"
      },
      "transport": {
        "masterLevel": "Niveau Master",
        "toolbar": "Transports",
        "returnToStart": "Retour au début",
        "pause": "Pause",
        "play": "Jouer",
        "stopAndReturn": "Arrêtez-vous et revenez pour commencer",
        "stop": "Arrêter",
        "loopOn": "Boucle activée : joue la plage d'entrée et de sortie",
        "loopOff": "Bouclez la sélection ou les barres à l'écran",
        "loop": "Boucle",
        "metronomeOn": "Métronome activé",
        "metronomeOff": "Métronome désactivé",
        "metronome": "Métronome",
        "position": "Poste",
        "barsBeatsTicks": "Mesures, battements et ticks",
        "timecode": "Code temporel",
        "tempoBpm": "Tempo en BPM",
        "timeSignature": "Signature rythmique",
        "unmute": "Activer le son",
        "mute": "Muet",
        "volume": "Volume",
        "master": "Maître"
      },
      "effects": {
        "noEditor": "Cet effet n'a pas encore d'éditeur.",
        "add": "Ajouter un effet"
      },
      "devices": {
        "loading": "Chargement de {{label}}",
        "channel": "Chaîne",
        "audio": "Audio",
        "noChannelSelected": "Aucune chaîne sélectionnée",
        "noChannelSelectedDescription": "Sélectionnez une piste audio ou MIDI, ou le maître, pour voir ses périphériques.",
        "deviceChain": "Chaîne d'appareils"
      }
    }
  },
  "batch2_27": {
    "panels": {
      "daw": "DAW",
      "program": "Programme",
      "source": "Source",
      "timeline": "Chronologie",
      "script": "Scénario",
      "inspector": "Inspecteur",
      "shot": "Tir",
      "instruments": "Instruments",
      "assistant": "Assistante",
      "history": "Histoire",
      "code": "Coder",
      "storyboard": "Scénario",
      "effectControls": "Options d'effet",
      "motion": "Mouvement",
      "color": "Couleur",
      "ai": "IA"
    },
    "unavailable": {
      "tracks": "Le mode DAW possède sa propre vue des pistes. Désactivez-le (Alt+M) pour ouvrir le panneau Chronologie.",
      "source": "Sélectionnez un actif dans Actifs pour l’ouvrir dans Source.",
      "shot": "Sélectionnez un clip de prise de vue pour ouvrir son panneau Prise de vue.",
      "instruments": "Ajoutez une piste MIDI pour utiliser les instruments.",
      "code": "Cette chronologie n'a pas de code.",
      "transcript": "Cette chronologie n'a pas de script.",
      "generic": "Le panneau {{panel}} n'a encore rien à afficher."
    }
  },
  "i18n-cont-inspector-02": {
    "keyframes": {
      "properties": {
        "opacity": "Opacité",
        "position": "Poste",
        "scale": "Échelle",
        "rotation": "Rotation",
        "orbit": "Orbite",
        "fieldOfView": "Champ de vision",
        "zoom": "Zoomer",
        "cameraPosition": "Position",
        "cameraTarget": "Cible",
        "cameraLens": "Objectif",
        "cameraRoll": "Roulis"
      },
      "inputs": {
        "opacity": "Opacité",
        "positionX": "Poste X",
        "positionY": "Poste Y",
        "scaleX": "Échelle X",
        "scaleY": "Échelle Y",
        "rotationDegrees": "Rotation en degrés",
        "cameraAzimuth": "Azimut de la caméra",
        "cameraElevation": "Élévation de la caméra",
        "cameraFieldOfView": "Champ de vision de la caméra",
        "cameraZoom": "Zoom de la caméra",
        "cameraPositionX": "Position de la caméra X",
        "cameraPositionY": "Position de la caméra Y",
        "cameraPositionZ": "Position de la caméra Z",
        "cameraTargetX": "Cible de la caméra X",
        "cameraTargetY": "Cible de la caméra Y",
        "cameraTargetZ": "Cible de la caméra Z",
        "cameraLens": "Objectif de la caméra en millimètres",
        "cameraRoll": "Roulis de la caméra en degrés"
      },
      "easing": {
        "linear": "Linéaire",
        "easeIn": "Facilité dans",
        "easeOut": "Détendez-vous",
        "easeInOut": "Facilité d'entrée et de sortie",
        "hold": "Tenir"
      },
      "laneLabel": "Images clés {{property}}",
      "keyframeAt": "Image clé {{property}} à {{time}}",
      "keyframeTooltip": "Faites glisser pour resynchroniser. Cliquez avec le bouton droit pour faciliter ou supprimer.",
      "keyframeMenuLabel": "Options d'images clés {{property}}",
      "deleteKeyframe": "Supprimer l'image clé",
      "movePlayheadToAnimate": "Déplacez la tête de lecture sur le clip pour animer",
      "stopAnimatingTooltip": "Arrêter d'animer {{property}}",
      "animateTooltip": "Animer {{property}}",
      "stopAnimatingLabel": "Arrêter d'animer {{property}}",
      "animateLabel": "Animer {{property}}",
      "previousKeyframe": "Image clé précédente",
      "deleteAtPlayhead": "Supprimer l'image clé au niveau de la tête de lecture",
      "addAtPlayhead": "Ajouter une image clé à la tête de lecture",
      "deletePropertyKeyframe": "Supprimer l'image clé {{property}}",
      "addPropertyKeyframe": "Ajouter l'image clé {{property}}",
      "nextKeyframe": "Image clé suivante"
    }
  },
  "i18n-cont-music-09": {
    "effects": {
      "labels": {
        "gain": "Gagner",
        "eq3": "Égaliseur 3 bandes",
        "filter": "Filtrer",
        "compressor": "Compresseur",
        "colorCorrection": "Couleur",
        "videoBlur": "Flou",
        "sharpen": "Aiguiser",
        "vignette": "Vignette",
        "chromaKey": "Clé chromatique",
        "eq": "égaliseur",
        "ott": "OTT",
        "comp": "Compresseur",
        "drive": "Conduire",
        "lab": "Laboratoire",
        "chorus": "Chœur",
        "echo": "Écho de bande",
        "reverb": "Réverbération",
        "limiter": "Limiteur"
      },
      "parameters": {
        "gainDb": "Gagner",
        "frequency": "Fréquence",
        "q": "Q",
        "attackMs": "Attaque",
        "releaseMs": "Libération",
        "kneeDb": "Genou",
        "brightness": "Luminosité",
        "contrast": "Contraste",
        "saturation": "Saturation",
        "hue": "Teinte",
        "temperature": "Température",
        "tint": "Teinte",
        "shadows": "Ombres",
        "highlights": "Points forts",
        "radius": "Rayon",
        "amount": "Montant",
        "threshold": "Seuil",
        "intensity": "Intensité",
        "softness": "Douceur",
        "tolerance": "Tolérance",
        "spill": "Déversement",
        "thresholdDb": "Seuil"
      },
      "mode": "Mode",
      "filter": {
        "lowPass": "Passe-bas",
        "highPass": "Passe-haut",
        "bandPass": "Passe-bande"
      },
      "eq": {
        "band": "Bande {{band}}",
        "bands": {
          "low": "Faible",
          "mid": "Milieu",
          "high": "Élevé"
        },
        "lowShelf": "Etagère basse",
        "midPeak": "Mi-pic",
        "highShelf": "Etagère haute",
        "curveHelp": "Faites glisser les poignées pour définir la fréquence et le gain. Faites défiler la poignée centrale pour changer Q.",
        "curveHint": "Faites glisser les bandes · faites défiler vers le milieu pour Q"
      },
      "frequencyShort": "Fréquence",
      "q": "Q",
      "compressor": {
        "ratio": "Rapport",
        "curveHelp": "Faites glisser T pour définir le seuil, R pour définir le rapport. Faites défiler sur T pour modifier la largeur du genou.",
        "curveHint": "Faites glisser T = seuil · R = rapport · défilement T = genou"
      },
      "chromaKeyColor": "Couleur clé",
      "reorderHelp": "Faites glisser pour réorganiser ou utilisez les touches fléchées Alt +",
      "reorder": "Réorganiser l'effet {{label}}",
      "removeHelp": "Supprimer l'effet",
      "remove": "Supprimer l'effet {{label}}",
      "fxChain": "Chaîne d'effets",
      "dspChain": "Chaîne DSP",
      "add": "Ajouter",
      "emptyPrefix": "Aucun effet. Cliquez",
      "emptySuffix": "pour en insérer un."
    }
  },
  "i18n-next3": {
    "timeline": {
      "projectSettings": {
        "title": "Paramètres du projet",
        "apply": "Postuler",
        "canvasSize": "Taille de la toile",
        "canvasPreset": "Préréglage de toile",
        "width": "Largeur",
        "height": "Hauteur",
        "frameRate": "Fréquence d'images",
        "frameRatePreset": "Préréglage de fréquence d'images",
        "tempo": "Tempo",
        "beatsPerBar": "Battements par mesure",
        "beatUnit": "Unité de battement",
        "beatOneAt": "Battez-en un à",
        "zeroOrMore": "0 ou plus",
        "custom": "Personnalisé…",
        "resolutions": {
          "1920x1080": "1080p — 1920 × 1080 (16:9)",
          "1280x720": "720p — 1280 × 720 (16:9)",
          "3840x2160": "4K UHD — 3 840 × 2 160 (16:9)",
          "1080x1920": "Verticale : 1 080 × 1 920 (9:16)",
          "1080x1080": "Carré — 1080 × 1080 (1:1)",
          "1080x1350": "Portraits — 1080 × 1350 (4:5)"
        },
        "parts_one": "Votre partie {{count}} conserve les mêmes notes et joue à la nouvelle vitesse. Le clip s’étend sur le premier temps. Les clips photo et audio restent là où ils sont.",
        "parts_other": "Vos parties {{count}} conservent les mêmes notes et jouent à la nouvelle vitesse. Les clips s'étendent autour du premier temps. Les clips photo et audio restent là où ils sont.",
        "clips_one": "agrafe",
        "clips_other": "clips",
        "midiNote_one": "Votre partie {{count}} conserve les mêmes notes et est jouée à la nouvelle vitesse : le clip s'étend sur le premier temps. Les clips photo et audio restent là où ils sont.",
        "midiNote_other": "Vos parties {{count}} conservent les mêmes notes et sont lues à la nouvelle vitesse : les clips s'étendent sur un temps. Les clips photo et audio restent là où ils sont.",
        "canvasHelp": "S'applique à l'aperçu et à la vidéo exportée. Les clips existants conservent leur propre résolution source et sont mis à l’échelle pour s’adapter au canevas.",
        "parts_many": "Vos parties {{count}} conservent les mêmes notes et jouent à la nouvelle vitesse. Les clips s'étendent autour du premier temps. Les clips photo et audio restent là où ils sont.",
        "clips_many": "clips",
        "midiNote_many": "Vos parties {{count}} conservent les mêmes notes et sont lues à la nouvelle vitesse : les clips s'étendent sur un temps. Les clips photo et audio restent là où ils sont."
      },
      "adaptFormat": {
        "trackUnavailable": "Suivez d'abord un sujet pour utiliser « Suivre l'objet sélectionné ».",
        "smartUnavailable": "Le recadrage intelligent nécessite une piste de sujet actuelle ou un cadrage créé pour chaque clip visuel. Utilisez Center jusqu'à ce que ces signaux existent.",
        "title": "Adapter le format",
        "createPlural_one": "Créer une adaptation",
        "createPlural_other": "Créer des adaptations",
        "createSingular": "Créer une adaptation",
        "original": "Originale",
        "targetFormats": "Formats cibles",
        "strategy": "Stratégie",
        "center": "Centre",
        "smartReframe": "Recadrage intelligent",
        "followObject": "Suivre l'objet sélectionné",
        "reframeSubject": "Recadrer le sujet",
        "safeMargin": "Marge sûre",
        "note": "Les nouvelles séquences partagent le média source. La modification originale n'est ni redimensionnée ni modifiée.",
        "createPlural_many": "Créer des adaptations"
      },
      "history": {
        "saveTypes": {
          "manual": "Manuel",
          "autosave": "Automatique",
          "restore": "Restaurer"
        },
        "restoreVersionLabel": "Restaurer la version {{version}}",
        "deleteVersionLabel": "Supprimer la version {{version}}",
        "restore": "Restaurer",
        "delete": "Supprimer",
        "saveAction": "enregistrer une version",
        "restoreAction": "restaurer cette version",
        "deleteAction": "supprimer cette version",
        "saving": "Sauvegarde…",
        "saveVersion": "Enregistrer la version",
        "title": "Histoire",
        "loading": "Chargement des versions",
        "loadError": "Impossible de charger les versions",
        "loadErrorSummary": "Les versions de la chronologie n'ont pas pu être chargées",
        "emptyTitle": "Aucune version pour l'instant",
        "emptyDescription": "Enregistrez une version pour capturer la séquence à laquelle vous pouvez revenir.",
        "saveDialogTitle": "Enregistrer une version",
        "nameLabel": "Nom (facultatif)",
        "snapshotHelp": "Capture la séquence telle qu'elle est actuellement.",
        "restoreQuestion": "Restaurer ?",
        "restoreVersionQuestion": "Restaurer v{{version}} ?",
        "restoreDescription": "Cela remplace les pistes, clips et marqueurs actuels par cet instantané.",
        "restoreHelp": "Un instantané de l'état actuel est enregistré en premier, vous pouvez donc annuler la restauration à partir de cette liste.",
        "deleteQuestion": "Supprimer ?",
        "deleteVersionQuestion": "Supprimer v{{version}} ?",
        "deleteWarning": "Cette action ne peut pas être annulée."
      },
      "tools": {
        "select": "Sélectionnez",
        "cut": "Couper",
        "ripple": {
          "label": "Modification d'ondulation",
          "description": "Faites glisser un bord. Les clips ultérieurs suivent donc aucun espace ne s'ouvre"
        },
        "rippleDescription": "Les coupes et les suppressions comblent l'écart",
        "dropMode": "Mode de dépôt",
        "overwrite": "Écraser",
        "overwriteDescription": "Une goutte remplace ce qu'elle recouvre",
        "insert": "Insérer",
        "insertDescription": "Un dépôt pousse les clips ultérieurs vers la droite (ou Ctrl+glisser dans n'importe quel mode)",
        "overlap": "Chevauchement",
        "overlapDescription": "Un drop s'empile et fait des fondus enchaînés",
        "snap": "Snap",
        "snapDescription": "Maintenez Alt tout en faisant glisser pour contourner",
        "bars": "Barres",
        "barsDescription": "La règle compte les mesures et les battements, pas les secondes",
        "gridDivision": "Division de grille",
        "linked": "Lié",
        "linkedDescription": "La vidéo et son audio bougent ensemble",
        "follow": "Suivre",
        "followDescription": "Les pistes défilent pour garder la tête de lecture visible pendant la lecture",
        "trackSelect": {
          "label": "Sélection de piste",
          "description": "Cliquez pour sélectionner chaque clip à partir de là. Shift : cette piste uniquement"
        },
        "trackSelectBackward": {
          "label": "Sélection de piste en arrière",
          "description": "Cliquez pour sélectionner chaque clip jusqu'à là. Shift : cette piste uniquement"
        },
        "roll": {
          "label": "Modification continue",
          "description": "Faites glisser une coupe. Le clip en travers abandonne ce que celui-ci gagne"
        },
        "rateStretch": {
          "label": "Étirement du taux",
          "description": "Faites glisser un bord. La vitesse du clip change pour remplir la nouvelle longueur"
        },
        "slip": {
          "label": "Glisser",
          "description": "Faites glisser un clip pour modifier la partie de sa source lue"
        },
        "slide": {
          "label": "Diapositive",
          "description": "Faites glisser un clip le long de sa piste. Les clips de chaque côté coupent à suivre"
        },
        "hand": {
          "label": "Main",
          "description": "Faites glisser pour faire défiler la chronologie"
        },
        "zoom": {
          "label": "Zoomer",
          "description": "Cliquez pour zoomer à ce stade. Alt-cliquez pour effectuer un zoom arrière"
        }
      }
    }
  },
  "i18n-next6": {
    "common": {
      "back": "Retour",
      "cancel": "Annuler",
      "delete": "Supprimer",
      "save": "Enregistrer",
      "search": "Rechercher"
    },
    "preview": {
      "autoQuality": "Automatique ({{quality}})",
      "exitFullscreen": "Quitter le plein écran",
      "framesPerSecond_one": "{{count}} fps",
      "framesPerSecond_other": "{{count}} fps",
      "full": "Plein",
      "fullscreen": "Plein écran",
      "half": "La moitié",
      "goToStart": "Allez pour commencer",
      "goToEnd": "Aller à la fin",
      "loop": "Boucle",
      "loopOnDescription": "Boucle activée : la lecture répète la plage d'entrée et de sortie",
      "loopPlayback": "Lecture en boucle",
      "mute": "Muet",
      "nextClipBoundary": "Limite de découpage suivante",
      "pause": "Pause",
      "play": "Jouer",
      "previewArea": "Zone d'aperçu",
      "previewQuality": "Qualité de l'aperçu",
      "previousClipBoundary": "Limite de découpage précédente",
      "quarter": "Trimestre",
      "scrubTimeline": "Chronologie du gommage",
      "showMatte": "Afficher le cache",
      "showSubjectMatte": "Afficher le cache de sujet du clip sélectionné au lieu du cadre",
      "stepBackOneFrame": "Reculez d’une image",
      "stepForwardOneFrame": "Avancer d’une image",
      "stop": "Arrêter",
      "stopAndReturnToStart": "Arrêtez-vous et revenez pour commencer",
      "transport": "Transports",
      "unmute": "Activer le son",
      "volume": "Volume",
      "framesPerSecond_many": "{{count}} fps"
    },
    "trackHeader": {
      "clickToRename": "Cliquez pour renommer",
      "deleteTrack": "Supprimer la piste",
      "deleteTrackQuestion": "Supprimer la piste ?",
      "dragToReorder": "Faites glisser pour réorganiser la piste",
      "duplicateTrack": "Piste en double",
      "editInstrument": "Modifier l'instrument",
      "effectsChainEmpty": "Chaîne d'effets (vide)",
      "effectsChain_one": "Chaîne d'effets (effet {{count}})",
      "effectsChain_other": "Chaîne d'effets (effets {{count}})",
      "hideEffectsChain": "Masquer la chaîne d'effets",
      "hideTrack": "Masquer la piste",
      "insertTrackAbove": "Insérez la piste {{type}} ci-dessus",
      "insertTrackBelow": "Insérez la piste {{type}} ci-dessous",
      "instrumentFor": "Instrument pour {{name}}",
      "presetFor": "Préréglage pour {{name}}",
      "lockTrack": "Verrouiller la piste",
      "moveToFolder": "Déplacer vers {{name}}",
      "mute": "Muet",
      "newFolderWithTrack": "Nouveau dossier avec cette piste",
      "notTargetedDescription": "Non ciblé : les modifications au niveau de la tête de lecture et le collage ignorent cette piste. Cliquez pour cibler.",
      "removeFromFolder": "Supprimer du dossier",
      "rename": "Renommer",
      "reorderTrack": "Réorganiser {{name}}",
      "resizeTrackHeight": "Redimensionner la hauteur de la piste",
      "showEffectsChain": "Afficher la chaîne d'effets",
      "showTrack": "Afficher la piste",
      "solo": "Solo",
      "syncLockOffDescription": "Verrouillage de synchronisation désactivé : les ondulations sur les autres pistes laissent celle-ci en place. Cliquez pour allumer.",
      "syncLockOnDescription": "Verrouillage de synchronisation activé : les ondulations sur d'autres pistes déplacent celle-ci. Cliquez pour éteindre.",
      "targetTrack": "Cible {{type}}, piste {{index}}",
      "targetedDescription": "Ciblé : les modifications au niveau de la tête de lecture, les modifications source et le collage utilisent cette piste. Cliquez pour annuler la cible.",
      "trackAndClipsDeleted": "Piste \"{{name}}\" et tous ses clips sont supprimés.",
      "trackName": "Nom de la piste : {{name}}",
      "trackTypeIndex": "{{type}} piste {{index}}",
      "turnSyncLockOff": "Désactiver le verrouillage de synchronisation",
      "turnSyncLockOn": "Activer le verrouillage de synchronisation",
      "typeIndex": "{{type}} {{index}}",
      "unlockToDelete": "Débloquez le morceau \"{{name}}\" et ses clips pour le supprimer",
      "unlockTrack": "Débloquer la piste",
      "unmute": "Activer le son",
      "unsolo": "Annuler le solo",
      "effectsChain_many": "Chaîne d'effets (effets {{count}})"
    }
  },
  "i18n-next15": {
    "wavetable": {
      "decoding": "Décodage…",
      "decodeFailed": "Échec du décodage : {{error}}",
      "audioMetadata": "{{duration}} s · {{sampleRate}} Hz · {{samples}} échantillons",
      "maxFrames_one": "Trame {{count}} maximale",
      "maxFrames_other": "Nombre maximal de trames {{count}}",
      "close": "Fermer",
      "drawTab": "Dessiner",
      "importAudio": "Importer du son",
      "name": "Nom",
      "readOnlyHint": "Lecture seule (usine). Dupliquer pour modifier.",
      "drawHint": "Faites glisser pour dessiner le cadre sélectionné. Le point de vente se transforme en images lors de la lecture.",
      "seed": "Semence",
      "sine": "Sinusoïdal",
      "saw": "Scie",
      "square": "Carré",
      "triangle": "Triangle",
      "pen": "Stylo",
      "smooth": "Lisse",
      "snap": "Snap",
      "clear": "Effacer",
      "updateTable": "Mettre à jour le tableau",
      "createTable": "Créer un tableau",
      "file": "Fichier",
      "singleCycle": "Cycle unique",
      "autoDetect": "Détection automatique",
      "fixedLength": "Longueur fixe",
      "cycle": "Cycle",
      "samplesPerFrame": "échantillons / cadre",
      "loadAudioToBegin": "Chargez un fichier audio pour commencer",
      "audioModeHelp": "Cycle unique : clip entier = 1 image. Détection automatique : estimation du pas, tranche par cycle. Longueur fixe : tranche tous les N échantillons. Jusqu'à {{count}} images.",
      "loadFrames": "Bâtis de charge →",
      "previousPreset": "Préréglage précédent",
      "presetName": "Nom du préréglage",
      "preset": "Préréglage",
      "custom": "Personnalisé",
      "factory": "Usine",
      "user": "Utilisateur",
      "unsavedChanges": "Modifications non enregistrées",
      "nextPreset": "Préréglage suivant",
      "browse": "Parcourir",
      "save": "Enregistrer",
      "scope": "Portée",
      "spectrum": "Spectre",
      "midi": "MIDI",
      "voices_one": "Voix",
      "voices_other": "Voix",
      "eqLabel": "Égaliseur paramétrique à quatre bandes",
      "fourBand": "4 bandes",
      "bypass": "Contourner",
      "autoEqTitle": "Auto-EQ : faites correspondre le spectre à une référence",
      "selectEqBand": "Sélectionnez la bande EQ",
      "selectEqBandNumber": "Sélectionnez la bande EQ {{count}}",
      "eqResponseLabel": "Réponse de l'égaliseur. Faites glisser les nœuds pour définir la fréquence et le gain.",
      "eqCorrectionTitle": "Correction qui correspondrait exactement à la référence",
      "bypassedSuffix": ", contourné",
      "eqBandDetails": "Bande d'égalisation {{count}}, {{frequency}}, {{gain}}, Q {{q}}{{state}}",
      "eqBandInstructions": "Bande {{count}} : fréquence de glissement / gain · faites défiler Q · Maj pour affiner · double-cliquez pour réinitialiser",
      "enableEqBand": "Activer la bande EQ {{count}}",
      "bandNumber": "Bande {{count}}",
      "lowShelf": "Etagère basse",
      "bell": "Cloche",
      "highShelf": "Etagère haute",
      "resetSelectedBand": "Réinitialiser la bande sélectionnée",
      "reset": "Réinitialiser",
      "maxFrames_many": "Nombre maximal de trames {{count}}",
      "voices_many": "Voix"
    },
    "progressionBrowser": {
      "label": "Navigateur de progression d'accords",
      "title": "Progressions d'accords",
      "inKey": "dans {{key}}",
      "keyLabel": "Clé",
      "searchLabel": "Rechercher des progressions d'accords",
      "searchPlaceholder": "Rechercher une ambiance, des chiffres ou un accord",
      "random": "Aléatoire",
      "done": "Terminé",
      "familyLabel": "Famille de progression",
      "all": "Tout",
      "listLabel": "Progressions d'accords",
      "barCount_one": "Barre {{count}}",
      "barCount_other": "Barres {{count}}",
      "chordCount_one": "Accord {{count}}",
      "chordCount_other": "Accords {{count}}",
      "noMatches": "Aucun match de progression.",
      "footer": "Cliquez pour charger · ↑ ↓ parcourir la liste · Le chargement remplace {{target}} · Enter / Esc se ferme",
      "barCount_many": "Barres {{count}}",
      "chordCount_many": "Accords {{count}}"
    }
  },
  "i18n-next20": {
    "chordEditor": {
      "selected": "SÉLECTIONNÉ",
      "root": "RACINE",
      "type": "TYPE",
      "previousInversion": "Inversion précédente",
      "inversion_one": "INV {{count}}",
      "inversion_other": "INV {{count}}",
      "nextInversion": "Prochaine inversion",
      "delete": "SUPPRIMER",
      "inversion_many": "INV {{count}}"
    },
    "bassPatchBrowser": {
      "title": "Correctifs BL-1",
      "glyphLegend": "vague · filtre · env · lfo",
      "timelineAuditionHint": "La timeline lit le patch.",
      "shortAuditionHint": "Une courte ligne de basse joue sur select.",
      "keysAuditionHint": "Jouez sur les touches pour entendre les patchs.",
      "wave": "Vague",
      "filter": "Filtrer",
      "env": "ENV",
      "lfo": "LFO",
      "reso": "Réso",
      "sustain": "Maintenir",
      "lfoDepth": "Profondeur du LFO",
      "off": "éteint",
      "envelope": "A/D/R"
    },
    "kitMixPanel": {
      "label": "Kit auto-mélange",
      "title": "KIT MÉLANGE",
      "listening": "ÉCOUTE {{percent}}%",
      "error": "ERREUR {{before}} → {{after}} dB",
      "needsTwoPads": "BESOIN DE DEUX PADS DE SONDAGE",
      "playThenLearn": "JOUEZ AU KIT, PUIS APPRENEZ",
      "reference": "Référence du mélange du kit",
      "amountTitle": "Quelle quantité du niveau ajusté est déplacée pour être utilisée",
      "amount": "Quantité de mélange du kit",
      "stop": "ARRÊTER",
      "relearn": "RÉAPPRENDRE",
      "learn": "APPRENDRE",
      "apply": "POSTULER",
      "undo": "ANNULER",
      "spectrumLabel": "Spectre du kit par rapport à la référence",
      "padMovesLabel": "Le niveau du pad se déplace",
      "kitEnergy": "{{percent}}% de l'énergie du kit",
      "hold": "TENIR"
    }
  },
  "i18n-next24": {
    "presetBrowser": {
      "mode": {
        "kept": "GARDÉ",
        "audition": "AUDITION",
        "variant": "VARIANTE",
        "bKept": "B · GARDÉ"
      },
      "dialogLabel": "Navigateur prédéfini",
      "search": "Rechercher",
      "searchPresets": "Rechercher des préréglages",
      "role": "Rôle",
      "character": "Caractère",
      "collection": "Collecte",
      "favorites": "favoris",
      "user": "utilisateur",
      "itemCount": "{{visible}} sur {{total}}",
      "noMatches": "Rien ne correspond à ces filtres. Effacez une puce pour en voir plus.",
      "removeFavorite": "Supprimer {{name}} des favoris",
      "addFavorite": "Ajouter {{name}} aux favoris",
      "untagged": "sans étiquette",
      "keep": "GARDER",
      "revert": "RETOUR",
      "vary": "VARIER",
      "phrase": "expression",
      "close": "FERMER",
      "trackDeviceStarting": "Le dispositif de suivi démarre.",
      "auditionPhraseOnSelect": "Une courte phrase est jouée lors de la sélection.",
      "playKeysToHear": "Jouez sur les touches pour entendre les préréglages.",
      "wave": "Vague",
      "filter": "Filtrer",
      "off": "éteint",
      "resonance": "Réso",
      "sustain": "Maintenir",
      "lfoDepth": "Profondeur du LFO"
    },
    "wavetable": {
      "library": "BIBLIOTHÈQUE",
      "tableCount_one": "TABLEAU {{count}}",
      "tableCount_other": "TABLEAUX {{count}}",
      "new": "NOUVEAU",
      "searchTables": "tableaux de recherche",
      "factory": "USINE",
      "user": "UTILISATEUR",
      "duplicate": "dupliquer",
      "rename": "renommer",
      "delete": "supprimer",
      "tableCount_many": "TABLEAUX {{count}}"
    },
    "reverb": {
      "return": "{{source}} RETOUR",
      "liveTail": "QUEUE EN DIRECT",
      "stereoLevel": "NIVEAU STÉRÉO",
      "history": "3 s HISTOIRE",
      "stereoCorrelationStatus": "Corrélation stéréo {{status}}",
      "unavailableInSilence": "indisponible en silence",
      "visualDescription": "{{source}} {{state}}. Retour à gauche {{left}}, retour à droite {{right}}. Corrélation stéréo {{correlation}}.",
      "active": "actif",
      "off": "éteint",
      "bypassed": "contourné",
      "visualStereoReverb": "Réverbération stéréo visuelle{{context}}",
      "contextSuffix": ", {{context}}",
      "title": "RÉVERBÉRATION",
      "padSend": "ENVOYER LE PAD",
      "sendOff": "ENVOYER",
      "stereo": "STÉRÉO",
      "bypass": "CONTOURNEMENT",
      "stereoReverbTail": "Queue de réverbération stéréo",
      "leftReturn": "L RETOUR",
      "rightReturn": "R RETOUR",
      "stereoCorrelation": "Corrélation stéréo",
      "correlationTooltip": "Corrélation L/R humide : +1 est mono, 0 est décorrélé, −1 est polarité opposée",
      "correlation": "CORRÉLATION",
      "sharedBusNote": "RETOUR DE BUS PARTAGÉ · LES CONTRÔLES S'APPLIQUENT À CE PAD"
    }
  },
  "timeline": {
    "timecode": {
      "currentTime": "Heure actuelle",
      "editAria": "{{label}}. Cliquez pour saisir une heure ou un décalage",
      "editTitle": "Cliquez pour saisir un timecode ou +/- images pour vous déplacer"
    }
  },
  "i18n-next44-fablesynth-controls": {
    "controlMenu": {
      "actions": "Actions de contrôle",
      "setModulationSource": "Définir la source de modulation",
      "routePolarity": "Polarité de l'itinéraire",
      "bipolar": "bipolaire",
      "remove": "Supprimer {{route}}"
    },
    "deviceTabs": {
      "pages": "{{device}} pages",
      "edit": "MODIFIER",
      "fx": "CHAÎNE D'FX",
      "lab": "LABORATOIRE",
      "padFx": "PAD FX",
      "groupFx": "GROUPE FX"
    },
    "knob": {
      "control": "Contrôle {{label}}"
    },
    "modSourceChip": {
      "dragToControl": "Faites glisser {{source}} sur un contrôle"
    },
    "powerButton": {
      "power": "Puissance"
    },
    "stepper": {
      "previous": "Précédent",
      "next": "Suivant"
    },
    "vSlider": {
      "wavetablePosition": "Position de la table d'onde",
      "position": "PDV"
    },
    "dynamics": {
      "low": "FAIBLE",
      "mid": "MILIEU",
      "high": "ÉLEVÉ",
      "active": "actif",
      "bypassed": "contourné",
      "ottAria": "OTT {{state}}. Gain humide faible, moyen et élevé : {{gains}} dB.",
      "compressorAria": "Compresseur {{state}}. Entrée {{input}}, sortie {{output}} dBFS. Réduction de gain {{reduction}} dB.",
      "audioActivity": "Activité audio {{kind}}",
      "input": "DANS",
      "output": "SORTI",
      "auto": "AUTOMATIQUE",
      "autoCompensation": "Compensation de niveau automatique mesurée",
      "gainReduction": "Réduction de gain avant compensation automatique"
    },
    "autoComp": {
      "listening": "ÉCOUTE {{percent}}%",
      "fitStatus": "{{threshold}} dB · {{ratio}}:1 · {{attack}}/{{release}} ms · ≈{{gainReduction}} dB GR{{bpm}}{{estimate}}{{tooQuiet}}",
      "estimate": "HNE",
      "tooQuiet": "TROP SILENCIEUX POUR CE STYLE",
      "playThenLearn": "JOUER, PUIS APPRENDRE",
      "style": "Style de composition automatique",
      "depthHelp": "Ajuste la réduction de gain du style",
      "depth": "Profondeur de composition automatique",
      "histogram": "Histogramme du niveau d'entrée, seuil {{threshold}} dB",
      "stop": "ARRÊTER",
      "relearn": "RÉAPPRENDRE",
      "learn": "APPRENDRE",
      "apply": "POSTULER",
      "undo": "ANNULER",
      "styles": {
        "glue": "COLLE",
        "glueHint": "Cohésion douce des bus, passage des passagers",
        "punch": "POINÇON",
        "punchHint": "L'attaque lente laisse passer le coup, récupération rapide",
        "level": "NIVEAU",
        "levelHint": "Même une partie qui saute entre fort et silencieux",
        "peaks": "LES PICS",
        "peaksHint": "N'attrapez que les hits les plus forts",
        "squash": "COURGE",
        "squashHint": "Pompage dense et évident"
      }
    },
    "autoEq": {
      "noSignalTap": "PAS DE SIGNAL",
      "listening": "ÉCOUTE {{percent}}%",
      "moves": "{{change}} dB DE MOUVEMENTS",
      "playThenLearn": "JOUER, PUIS APPRENDRE",
      "reference": "Référence d'égalisation automatique",
      "amountHelp": "Quelle part de la différence mesurée doit être corrigée",
      "amount": "Montant de l'égalisation automatique",
      "stop": "ARRÊTER",
      "relearn": "RÉAPPRENDRE",
      "learn": "APPRENDRE",
      "apply": "POSTULER",
      "undo": "ANNULER",
      "references": {
        "mix": "MÉLANGE · MODERNE",
        "mixHint": "Inclinaison équilibrée du club et du maître électronique",
        "warm": "MÉLANGER · CHAUD",
        "warmHint": "Dessus plus sombre, des graves plus complets",
        "bright": "MÉLANGER · LUMINEUX",
        "brightHint": "Présence avancée et air",
        "dub": "MIXER · DUBER",
        "dubHint": "Sub profond, dessus doux et sombre",
        "pink": "PLAT · ROSE",
        "pinkHint": "Énergie égale par octave",
        "drums": "PARTIE · BATTERIE",
        "drumsHint": "Poids du coup de pied, médiums serrés, dessus ouvert",
        "bass": "PARTIE · BASSE",
        "bassHint": "Bas de gamme solide, petit haut",
        "lead": "PARTIE · PLOMB",
        "leadHint": "Mise au point moyenne, dégagée des basses",
        "pad": "PIÈCE · TAMPON",
        "padHint": "Doux et large, bas de gamme aminci"
      }
    },
    "chorus": {
      "title": "Chœur",
      "stereo": "STÉRÉO",
      "dry": "SEC",
      "bypass": "CONTOURNEMENT",
      "active": "actif",
      "bypassed": "contourné",
      "aria": "Chœur {{state}}. Aperçu de la modulation sur deux secondes, pas un indicateur en direct. Taux {{rate}} Hz. Délai gauche 12 plus ou moins {{left}} millisecondes ; délai droit 17 plus ou moins {{right}} millisecondes. Mélangez {{mix}} pour cent.",
      "modulation": "MODULATION",
      "delay": "RETARD"
    }
  },
  "i18n-next45-fablesynth-effects": {
    "common": {
      "active": "actif",
      "bright": "brillant",
      "bypass": "CONTOURNEMENT",
      "bypassed": "contourné",
      "dark": "sombre",
      "neutral": "neutre",
      "remove": "supprimer"
    },
    "drive": {
      "ariaLabel": "Conduire",
      "chartAriaLabel": "{{type}} saturation {{state}}, quantité {{amount}} pour cent, mélange {{mix}} pour cent. Tonalité {{tone}}. Courbe de transfert et réponse au ton humide.",
      "hardClipping": "Coupure dure",
      "saturation": "4×SATURATION",
      "saturationType": "Type de saturation",
      "smoothClipping": "Coupe douce et douce",
      "tapeSaturation": "Saturation de style bande arrondie",
      "transferMix": "TRANSFERT / MIXAGE",
      "wetTone": "TON HUMIDE"
    },
    "dynamics": {
      "autoCompTitle": "Auto-comp : apprenez le niveau d'entrée et réglez le compresseur",
      "autoGainFootnote": "GAIN AUTO · GR AVANT AUTO · ~3 s HISTORIQUE",
      "compressorAriaLabel": "Compresseur",
      "input": "DANS",
      "keyedFootnote": "CLÉ · PAS DE GAIN AUTO · GR DE LA CLÉ",
      "levelGain": "NIVEAU / ± GAIN",
      "ottAriaLabel": "Dynamique multibande OTT",
      "ottFootnote": "120 Hz / 2,5 kHz · GAIN HUMIDE AVANT AUTO · ±24 dB VUE",
      "output": "SORTI",
      "sidechainOffline": "SQ-4 UNIQUEMENT — PAS DE CLÉ ICI",
      "sidechain": "CHAÎNE LATÉRALE",
      "sidechainSource": "Source de chaîne latérale du compresseur",
      "softKnee": "GENOU DOUX",
      "threeBand": "3 BANDES"
    },
    "envelope": {
      "pages": "{{title}} pages"
    },
    "filter": {
      "controls": "Contrôles de filtre",
      "power": "Puissance {{filter}}",
      "title": "FILTRES"
    },
    "keyboard": {
      "legato": "legato",
      "legatoTitle": "LEGATO : un changement de note mono maintient les enveloppes en marche ; off les redéclenche",
      "monoMode": "mode mono",
      "octaveDown": "octave vers le bas",
      "octaveUp": "octave vers le haut"
    },
    "lab": {
      "ariaLabel": "Effets de laboratoire",
      "chartAriaLabel": "Image des paramètres {{name}}, pas un compteur en direct",
      "tagline": {
        "crush": "DÉCIMATEUR BIT + TAUX, HORLOGE JITTERÉE",
        "reso": "QUATRE PEIGNES SONNENT SUR UN ACCORD",
        "shift": "DÉCALAGE DE FRÉQUENCE, ÉCHOS EN SPIRALES 1/16",
        "spray": "NUAGE DE GRAINS PITCHÉS, DISPERSÉS + INVERSÉS",
        "glitch": "RÉPÉTITION DE BATTEMENT SYNCHRONISÉE AU TEMPO AVEC DRIFT DE BANDE"
      }
    },
    "lfo": {
      "show": "afficher le LFO {{number}}",
      "slot": "Emplacement LFO {{slot}}"
    },
    "matrix": {
      "addRoute": "AJOUTER UN ITINÉRAIRE",
      "empty": "Aucune route de modulation pour l'instant.",
      "macros": "Macro",
      "polarityTitle": "UNI va dans un sens, BI dans les deux sens",
      "removeRoute": "Supprimer l'itinéraire {{route}}",
      "routeAmount": "Montant de l'itinéraire {{route}}",
      "routeAuxSource": "Route {{route}} source auxiliaire",
      "routeDestination": "Itinéraire {{route}} destination",
      "routePolarity": "Polarité de l'itinéraire {{route}}",
      "routeSource": "Acheminer la source {{route}}",
      "routes": "Voies de modulation",
      "sources": "Sources de modulation",
      "title": "MATRICE MOD"
    },
    "osc": {
      "editWavetable": "modifier la table d'ondes",
      "importDrawWavetable": "importer/dessiner une table d'ondes"
    },
    "echo": {
      "beatDivision": "Division de battement d'écho",
      "chartAriaDelayLabel": "{{effect}} {{state}}. Heure {{time}}. Retour à gauche {{left}}, retour à droite {{right}}.",
      "chartAriaTapeLabel": "{{effect}} {{state}}. Heure {{time}}. Retour à gauche {{left}}, retour à droite {{right}}. Dérive de bande {{drift}}.",
      "delay": "Retard",
      "driftTitle": "Modulation réelle de la tête de retard de wow et flutter",
      "drift": "DÉRIVE",
      "history": "~3 s HISTORIQUE",
      "levelDrift": "NIVEAU / DÉRIVE",
      "liveReturn": "RETOUR EN DIRECT",
      "pingPongReturn": "RETOUR PING-PONG",
      "returnAndDrift": "Retour et dérive d'écho sur bande stéréo",
      "routing": "Routage d'écho",
      "pingPong": "PING-PONG",
      "stereo": "STÉRÉO",
      "stereoTapeEcho": "Écho de bande stéréo",
      "sync": "SYNCHRONISATION",
      "syncedTimeTitle": "Le temps suit la division de temps sélectionnée",
      "tapeEcho": "Écho de bande",
      "time": "TEMPS",
      "visualizerAriaLabel": "Visualiseur {{name}}"
    },
    "wavetable": {
      "frames": "Cadres",
      "deleteFrame": "Supprimer le cadre",
      "addFrame": "Ajouter un cadre"
    },
    "limiter": {
      "ariaLabel": "Limiteur",
      "caption": "Plafond {{ceiling}} dB",
      "displayAria": "Limiteur : crête d'entrée {{input}} dB, crête de sortie {{output}} dB, réduction de gain {{reduction}} dB"
    }
  },
  "i18n-next48": {
    "common": {
      "audio": "AUDIO",
      "browse": "PARCOURIR",
      "off": "DÉSACTIVÉ",
      "output": "SORTIE",
      "save": "ENREGISTRER",
      "scope": "PORTÉE",
      "unsavedChanges": "modifications non enregistrées"
    },
    "knob": {
      "control": "Contrôle {{label}}"
    },
    "stepper": {
      "next": "Suivant",
      "previous": "Précédent"
    },
    "slider": {
      "wavetablePosition": "Position de la table d'onde"
    },
    "filter": {
      "power": "Puissance du filtre",
      "title": "FILTRE"
    },
    "modulation": {
      "destination": "Destination du module {{route}}",
      "envDecay": "MOD ENV DÉC {{value}}",
      "routeHint": "Acheminer une source vers n'importe quel paramètre de PAD",
      "source": "Source du module {{route}}",
      "title": "MODÈLE"
    },
    "pads": {
      "hint": "CLIQUEZ POUR ENTENDRE · DOUBLE-CLIQUEZ SUR LE NOM POUR RENOMMER",
      "rename": "Renommer le bloc {{number}}",
      "selectedOutput": "Sortie du pad sélectionné",
      "title": "COUSSINS"
    },
    "patch": {
      "label": "CORRECTIF",
      "name": "Nom du correctif",
      "next": "Prochain patch",
      "padPatch": "PATCH DE PAD",
      "previous": "Patch précédent",
      "selection": "Sélection des correctifs"
    },
    "kit": {
      "label": "TROUSSE",
      "name": "Nom du kit",
      "next": "Kit suivant",
      "previous": "Kit précédent",
      "selection": "Sélection des kits"
    },
    "fx": {
      "delay": "RETARD",
      "group": "GROUPE FX",
      "groupChannelStrip": "Tranche de console du groupe de batterie DR-1",
      "groupChannelStripTitle": "BANDE DE CANAUX DE GROUPE DE BATTERIE",
      "pad": "PAD FX",
      "padInsert": "INSERT DE PAD FX",
      "pingPong": "PING-PONG",
      "postMix": "POST-MÉLANGE",
      "power": "Puissance {{label}}",
      "scope": "Portée des effets",
      "selectedPadEffects": "Effets de pad sélectionnés DR-1",
      "useGroupToLearn": "UTILISEZ GROUP FX POUR APPRENDRE"
    },
    "bass": {
      "voiceMode": "MONO · DERNIÈRE NOTE\nLES DIAPOSITIVES RIDE L'ENVS"
    },
    "keys": {
      "key": "Clé {{number}}",
      "playingHint": "LEGATO = DIAPOSITIVE · MAJ = ACCENT",
      "startHint": "JOUER UNE CLÉ POUR DÉMARRER L'APPAREIL",
      "title": "CLÉS"
    }
  },
  "i18n-next59": {
    "tracks": {
      "addTrack": "Ajouter une piste",
      "track": "Suivre",
      "newTrackFolder": "Nouveau dossier de pistes",
      "types": {
        "video": "Vidéo",
        "audio": "Audio",
        "overlay": "Superposition",
        "subtitle": "Sous-titre",
        "midi": "MIDI",
        "chord": "Piste d'accords"
      }
    },
    "rangeMenu": {
      "cut": "Couper la section",
      "copy": "Copier la section",
      "paste": "Coller la section à la tête de lecture",
      "delete": "Supprimer la section",
      "insertSilence": "Insérer un silence",
      "duplicate": "Dupliquer la section",
      "clear": "Effacer la plage",
      "overlay": "Plage sélectionnée sur toutes les pistes",
      "splitAtEdges": "Diviser les clips aux bords de la plage",
      "setLocators": "Définir les points d'entrée et de sortie sur la plage"
    },
    "clipMenu": {
      "insertSilence": "Insérer un silence avant la sélection",
      "deleteSection": "Supprimer la section sur toutes les pistes",
      "duplicateSection": "Dupliquer la section sur toutes les pistes",
      "splitAtPlayhead": "Diviser au niveau de la tête de lecture",
      "editNotes": "Modifier les notes",
      "editVideo": "Modifier la vidéo…",
      "duplicate": "Dupliquer",
      "splitKeepNotes": "Diviser et prolonger les notes chevauchantes",
      "repeat": "Répéter…",
      "repeatTitle": "Répéter le clip",
      "repeatConfirm": "Répéter",
      "renameConfirm": "Renommer",
      "copies": "Copies",
      "rename": "Renommer…",
      "renameTitle": "Renommer le clip",
      "name": "Nom",
      "color": "Couleur…",
      "colorTitle": "Couleur du clip",
      "noColor": "Aucune couleur",
      "removeTransition": "Supprimer la transition",
      "crossFadeIn": "Fondu enchaîné",
      "removeFades": "Supprimer les fondus",
      "fadeInOut": "Fondu entrant et sortant",
      "detectBeats": "Détecter les battements",
      "regenerateClip": "Régénérer en tant que nouveau clip",
      "unlock": "Déverrouiller",
      "lock": "Verrouiller",
      "enable": "Activer",
      "disable": "Désactiver",
      "replaceClip": "Remplacer le clip…",
      "sendToWorkflow": "Envoyer au flux de travail…",
      "sendClipsToWorkflow_one": "Envoyer le clip {{count}} au flux de travail…",
      "sendClipsToWorkflow_other": "Envoyer les clips {{count}} au flux de travail…",
      "openNodeEditor": "Ouvrir dans l'éditeur de nœuds",
      "unlink": "Dissocier",
      "delete": "Supprimer",
      "sendClipsToWorkflow_many": "Envoyer les clips {{count}} au flux de travail…"
    },
    "fadeShapes": {
      "fadeIn": "Forme en fondu",
      "fadeOut": "Forme en fondu",
      "labels": {
        "linear": "Linéaire",
        "sCurve": "Courbe en S",
        "plus3dB": "+3dB",
        "minus3dB": "-3dB"
      },
      "hints": {
        "linear": "Une rampe droite en niveau.",
        "sCurve": "Allégé aux deux extrémités, directement au milieu.",
        "plus3dB": "Plus fort au milieu – maintient le niveau lors d’un fondu croisé.",
        "minus3dB": "Plus silencieux au milieu – la partie douce du fondu dure plus longtemps."
      }
    },
    "script": {
      "add": "Ajouter un script",
      "remove": "Supprimer le script"
    },
    "controls": {
      "timelineView": "Vue chronologique",
      "timelineZoom": "Zoom sur la chronologie",
      "zoomOut": "Zoom arrière sur la chronologie",
      "horizontalZoom": "Zoom horizontal",
      "zoomIn": "Zoom sur la chronologie",
      "zoomToFit": "Zoomer pour s'adapter",
      "trackHeight": "Hauteur de la voie",
      "decreaseTrackHeight": "Diminuer la hauteur de la piste",
      "verticalZoom": "Zoom vertical",
      "increaseTrackHeight": "Augmenter la hauteur de la piste"
    },
    "folder": {
      "expand": "Développer le dossier {{name}}",
      "collapse": "Réduire le dossier {{name}}",
      "name": "Nom du dossier : {{name}}",
      "renameHint": "Double-cliquez pour renommer le dossier",
      "trackCount_one": "Piste {{count}}",
      "trackCount_other": "Pistes {{count}}",
      "options": "Options de dossier pour {{name}}",
      "rename": "Renommer le dossier",
      "ungroup": "Dissocier les pistes",
      "trackCount_many": "Pistes {{count}}"
    },
    "vst": {
      "desktopOnly": "Les instruments VST jouent dans l'application de bureau NodeTool. Dans le navigateur, cette piste est silencieuse.",
      "checking": "Je recherche l'hébergeur VST",
      "hostMissing": "L'hôte VST n'est pas installé.",
      "plugin": "Instrument VST",
      "choose": "Choisissez un plug-in",
      "missingPlugin": "{{name}} (non installé ici)",
      "scanning": "Analyse des dossiers de plug-ins",
      "none": "Aucun instrument VST3 n'a été trouvé dans les dossiers de plug-ins standard.",
      "openWindow": "Ouvrir la fenêtre du plug-in",
      "closeWindow": "Fermer la fenêtre du plug-in",
      "rescan": "Nouvelle analyse",
      "hint": "Les modifications sonores apportées dans la fenêtre du plug-in sont enregistrées avec la timeline. Les clips sont rendus via le plug-in lors de leur lecture."
    }
  },
  "i18n-next73": {
    "keyframe": {
      "at": "Image clé à {{time}}",
      "dragToMove": "Faites glisser pour déplacer cette image clé"
    },
    "playhead": {
      "label": "Tête de lecture"
    },
    "scrollbar": {
      "horizontal": "Faire défiler la chronologie horizontalement"
    },
    "ruler": {
      "marker": "Marqueur",
      "markerSeekHint": "{{label}} — cliquez pour rechercher",
      "markerAt": "{{label}} à {{time}}",
      "deleteMarker": "Supprimer le marqueur {{label}}",
      "barsHint": "Règle des barres : cliquez ou faites glisser pour définir la tête de lecture",
      "timeHint": "Règle temporelle : cliquez ou faites glisser pour définir la tête de lecture",
      "rangeStart": "Début de la plage",
      "rangeEnd": "Fin de la plage"
    },
    "clip": {
      "fallbackName": "Extrait {{id}}",
      "label": "{{name}}{{disabled}}",
      "disabled": "(désactivé)",
      "fadeIn": "Fondu en {{seconds}} secondes",
      "fadeOut": "Fondu en fondu {{seconds}} secondes",
      "transitionLength": "Longueur de transition",
      "openEntranceAnimation": "Contrôles d'animation d'entrée ouverte",
      "openExitAnimation": "Ouvrir les commandes d'animation de sortie",
      "openLoopAnimation": "Commandes d'animation en boucle ouverte et en accentuation",
      "loopHandle": "Faire glisser pour mettre le clip en boucle",
      "trimStart": "Début du clip de découpe",
      "trimEnd": "Extrémité du clip de garniture",
      "locked": "Clip verrouillé"
    },
    "trackLane": {
      "locked": "Cette piste est verrouillée.",
      "singleAsset": "Déposez un actif à la fois sur une piste.",
      "unsupportedMedia": "Impossible d'importer \"{{name}}\" : type de média non pris en charge.",
      "audio": "un son",
      "videoOrOverlay": "une vidéo ou une superposition",
      "incompatibleMedia": "Impossible de déposer l'actif {{mediaType}} sur cette piste {{trackType}} – utilisez la piste {{expected}}.",
      "textClipName": "Texte",
      "textClipContent": "Texte",
      "label": "Piste : {{name}}"
    },
    "tracks": {
      "region": "Région des pistes",
      "undo": "Annuler ({{shortcut}})",
      "undoLabel": "Annuler",
      "redo": "Rétablir ({{shortcut}})",
      "redoLabel": "Refaire",
      "generate": "Générer",
      "keyboardShortcuts": "Raccourcis clavier (?)",
      "resizeHeaders": "Redimensionner les en-têtes de piste",
      "title": "Pistes",
      "count": "Pistes {{count}}"
    }
  },
  "i18n-next79": {
    "clipTransform": {
      "transform": "Transformer",
      "reset": "Réinitialiser",
      "rotate180": "Rotation à 180°",
      "rotate90CW": "Rotation de 90° dans le sens horaire",
      "rotate90CCW": "Rotation de 90° dans le sens inverse des aiguilles d'une montre",
      "flipHorizontal": "Retourner horizontalement",
      "flipVertical": "Retourner verticalement"
    },
    "reframeFocus": {
      "focusPoint": "Recadrer le point focal"
    },
    "tracking": {
      "selectSubject": "Sélectionnez le sujet de suivi",
      "trackedSubject": "Sujet suivi",
      "instructions": "Faites glisser autour d'un sujet. Enter crée une boîte. Les touches fléchées le déplacent. Les touches Alt et fléchées le redimensionnent. Shift utilise des étapes plus grandes. Supprimer l'efface. L'échappement arrête la sélection."
    },
    "transformGizmo": {
      "handlesLabel": "Poignées de transformation : les touches fléchées déplacent le clip (Maj pendant 10 px), le point est réinitialisé"
    }
  },
  "i18n-next77": {
    "bl1": {
      "ariaLabel": "Synthé de basse BL-1"
    },
    "wt1": {
      "ariaLabel": "Synthétiseur à table d'ondes WT-1",
      "notPlaying": "Cette piste ne lit pas WT-1."
    },
    "wt1Body": {
      "pagesLabel": "Pages WT-1",
      "tabs": {
        "edit": "MODIFIER",
        "fx": "CHAÎNE D'FX",
        "lab": "LABORATOIRE"
      },
      "panels": {
        "oscA": "OSC A",
        "oscB": "OSC B",
        "ampEnv": "ENV AMP",
        "modEnv": "MOD ENV."
      }
    },
    "fxDevice": {
      "ariaLabel": "Appareil {{name}}"
    },
    "fxControls": {
      "power": "Puissance {{label}}",
      "previous": "Précédent",
      "next": "Suivant"
    },
    "harmony": {
      "chordLane": {
        "ariaLabel": "Piste d'accords {{track}} : cliquez sur un emplacement vide pour ajouter un accord",
        "chordAriaLabel": "Accord {{chord}}",
        "empty": "CLIQUEZ POUR AJOUTER UN ACCORD · OU CHARGER UNE PROGRESSION",
        "progression": "PROGRESSION",
        "snap": "Snap d'accord",
        "bar": "BARRE",
        "beat": "BATTRE",
        "target": "LES ACCORDS DANS LES BARRES VISIBLES"
      },
      "scaleStrip": {
        "title": "ÉCHELLE",
        "modeLabel": "Mode échelle",
        "modes": {
          "off": "DÉSACTIVÉ",
          "key": "CLÉ",
          "chords": "ACCORDS"
        },
        "keyField": "CLÉ",
        "keyAriaLabel": "Touche d'échelle",
        "homeField": "ACCUEIL",
        "scaleField": "ÉCHELLE",
        "typeAriaLabel": "Type d'échelle",
        "autoOption": "AUTOMATIQUE",
        "keyHint": "NOTES ÉCRITES INSTANTANÉES À LA LECTURE",
        "chordsHint": "CHAQUE ACCORD FIXE L'ÉCHELLE · GAPS USE HOME"
      },
      "chordRows": {
        "showNumerals": "Afficher en chiffres romains",
        "preview": "Aperçu",
        "tabHint": "Tab : accord suivant, Maj+Tab : précédent",
        "signature": "Signature",
        "chord": "Accord",
        "menu": "Actions d'accords",
        "applyProgression": "Appliquer une progression...",
        "detect": "Détecter les accords de la sélection",
        "transpose": "Transposer les accords...",
        "clear": "Effacer les accords",
        "empty": "Aucun accord pour l'instant. Demandez une progression à l'assistant ou choisissez-en une.",
        "selectClip": "Sélectionnez d'abord un clip MIDI ou audio.",
        "noTimeline": "Aucune timeline n'est ouverte.",
        "pickerMode": "Type d'accords",
        "triads": "Accords de trois notes",
        "sevenths": "Accords de septième",
        "symbol": "Symbole d'accord",
        "semitones": "Demi-tons",
        "transposeApply": "Transposer",
        "target": "LA PISTE D'ACCORDS"
      }
    }
  },
  "i18n-next98": {
    "envelope": {
      "title": "ENV",
      "note": "FILTRE AD · AMP ADSR",
      "filter": "FILTRE",
      "accent": "ACCENT",
      "amp": "AMP"
    },
    "filter": {
      "title": "FILTRE",
      "responseLabel": "LFO + ENV → COUPER"
    },
    "oscillator": {
      "title": "OSC"
    },
    "sub": {
      "title": "SOUS",
      "shape": "FORME",
      "octave": "octobre"
    }
  },
  "i18n-next107": {
    "drum": {
      "ampEnv": {
        "title": "ENV AMP",
        "note": "AHD · UNIQUE"
      },
      "devicePages": "Pages DR-1",
      "tabs": {
        "edit": "MODIFIER",
        "padFx": "PAD FX",
        "groupFx": "GROUPE FX"
      },
      "noise": {
        "title": "BRUIT/SONNERIE"
      },
      "oscillator": {
        "title": "OSC"
      },
      "pad": {
        "title": "TAMPON"
      },
      "pitchEnv": {
        "title": "ENV."
      },
      "position": "PDV",
      "sample": {
        "title": "ÉCHANTILLON"
      },
      "fx": {
        "allPads": "TOUS LES 16 TAMPONS"
      },
      "kitBrowser": {
        "title": "Kits DR-1",
        "glyphLegend": "coup de pied · caisse claire · chapeau · toms",
        "audioOff": "Démarrez l’audio de la timeline pour entendre les kits.",
        "timelinePlaying": "La chronologie joue le kit.",
        "auditionPlaying": "Un groove d'une mesure est joué lors de la sélection.",
        "playPads": "Jouez sur les pads pour entendre les kits.",
        "kick": "COUP DE COUP",
        "snare": "COLLET",
        "hat": "CHAPEAU",
        "toms": "TOM",
        "kickDecay": "Dégradation des coups de pied",
        "snareDecay": "Dégradation du piège",
        "hatDecay": "Pourriture du chapeau",
        "tempo": "Tempo"
      },
      "padPatchBrowser": {
        "title": "Patchs pour pads DR-1",
        "glyphLegend": "pitch · ampli · filtre · source",
        "audioOff": "Démarrez l’audio de la timeline pour entendre les patchs.",
        "timelinePlaying": "La timeline joue le pad.",
        "auditionPlaying": "Trois frappes du pad sélectionné sont jouées lors de la sélection.",
        "playPad": "Jouez sur le pad pour entendre les patchs.",
        "pitch": "Emplacement",
        "amp": "AMP",
        "filter": "FILTRE",
        "source": "SOURCE",
        "pitchEnv": "Env. du pitch",
        "ampDecay": "Décroissance de l'ampli",
        "oscSample": "Osc / échantillon",
        "noiseRing": "Bruit/sonnerie",
        "off": "éteint"
      }
    }
  },
  "i18n-next112-timeline": {
    "tracks": {
      "emptyHint": "Faites glisser le média ici depuis la bibliothèque ou ajoutez une piste pour commencer."
    },
    "preview": {
      "failureSummary": "Échec de l'aperçu de la chronologie",
      "retry": "Réessayer l'aperçu",
      "automaticRecoveryFailed": "La récupération automatique a échoué. Votre chronologie est inchangée.",
      "restarting": "Redémarrage de l'aperçu…",
      "videoFailure": "L'aperçu vidéo a arrêté le décodage. Vérifiez que la vidéo source est disponible et lisible.",
      "mediaFailure": "Le média d'aperçu n'a pas pu être chargé. Vérifiez votre connexion et l'actif source.",
      "rendererFailure": "Le moteur de rendu d'aperçu a cessé de fonctionner. Réessayez l'aperçu ou rechargez cet onglet.",
      "stale": "périmé",
      "bakeUnplayable": "cuire injouable — live 3D",
      "generating": "générer…",
      "renderingUnavailable": "Rendu d'aperçu indisponible",
      "noMediaAt": "Aucun média à {{seconds}}s"
    }
  },
  "i18n-next116": {
    "fableSynth": {
      "tabs": {
        "edit": "MODIFIER",
        "fxChain": "CHAÎNE D'FX"
      },
      "pages": "{{device}} pages",
      "controls": {
        "noise": "Bruit"
      },
      "wavetableEditor": {
        "title": "TABLE D'ONDES → {{oscillator}}"
      },
      "bass": {
        "lfo": "LFO",
        "lfoNote": "→ COUPURE · BARRE VERROUILLÉE",
        "accentSlide": "ACCENT · DIAPOSITIVE",
        "accentHint": "VITESSE ≥ ACC VEL = ACCENT · CHEVAUCHEMENT = GLISSER"
      },
      "effects": {
        "drive": "Conduire",
        "chorus": "Chœur"
      },
      "actions": {
        "ok": "D'accord"
      },
      "presetBrowser": {
        "title": "Préréglages WT-1"
      }
    }
  },
  "i18n-next119": {
    "trackLane": {
      "addText": "Ajouter du texte",
      "addMidiClip": "Ajouter un clip MIDI",
      "addGeneratedClipHere": "Ajouter le clip généré ici…",
      "closeGap": "Combler l'écart",
      "addBlockoutSet": "Ajouter un décor de blockout",
      "addBlockoutSetFailed": "Impossible d'ajouter le décor de blockout : {{error}}"
    }
  },
  "transformWithWorkflow": {
    "open": "Transformez-vous avec le workflow…"
  },
  "timelineAutomation": {
    "groups": {
      "mixer": "Mélangeur",
      "clips": "Extraits sur cette piste"
    },
    "params": {
      "volume": "Volume",
      "pan": "Poêle",
      "opacity": "Opacité",
      "scale": "Échelle",
      "positionX": "Poste X",
      "positionY": "Poste Y",
      "rotation": "Rotation",
      "brightness": "Luminosité",
      "contrast": "Contraste",
      "saturation": "Saturation",
      "hue": "Teinte",
      "blur": "Flou"
    },
    "showLanes": "Afficher les voies d'automatisation",
    "hideLanes": "Masquer les voies d'automatisation",
    "addLane": "Automatiser un paramètre",
    "turnOff": "Fermer la voie",
    "turnOn": "Activer la voie",
    "removeLane": "Supprimer la voie",
    "missingTarget": "Appareil supprimé",
    "laneLabel": "Voie d'automatisation : {{name}}",
    "deletePoint": "Supprimer un point",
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
      "extendUp": "Étendre la sélection vers le haut",
      "extendDown": "Étendre la sélection vers le bas"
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
      "moreOptions": "Options d'aperçu",
      "stepFrameHint": "←/→ image par image",
      "volume": "Volume"
    },
    "toolbar": {
      "moreTools": "Plus d'outils",
      "view": "Affichage",
      "barsRuler": "Règle des mesures",
      "trackHeight": "Hauteur des pistes"
    },
    "trackHeader": {
      "moreActions": "Actions de piste",
      "targetTrack": "Piste cible",
      "syncLock": "Verrouillage synchro",
      "effectsChain": "Chaîne d'effets",
      "automation": "Automation"
    }
  }
};
