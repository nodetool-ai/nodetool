export default {
  "i18n-cont-model-editor-11": {
    modelEditor: {
      title: "Modèle 3D",
      errors: {
        captureNotReady:
          "La fenêtre 3D n'est pas encore prête à être capturée.",
        loadUnsupported:
          "Échec du chargement du modèle 3D. Seuls les fichiers .glb et .gltf sont pris en charge.",
        readModel: "Le modèle n'a pas pu être lu.",
        chooseModelFile:
          "Choisissez un fichier {{formats}} à ajouter à la scène.",
        notModelFile: "{{name}} n'est pas un modèle {{formats}}.",
        exportModel: "Le modèle n'a pas pu être exporté.",
        exportContext:
          "Le modèle 3D n'a pas pu être exporté depuis l'éditeur 3D.",
        loadContext: "Le modèle 3D n'a pas pu être chargé dans l'éditeur 3D.",
        saveContext:
          "Le modèle 3D n'a pas pu être enregistré depuis l'éditeur 3D.",
        importFailed: "Échec de l'importation : {{error}}",
        exportFailed: "Échec de l'exportation : {{error}}",
        saveFailed: "Échec de l'enregistrement : {{error}}",
        openTitle: "Ce modèle n'a pas pu être ouvert"
      },
      actions: {
        show: "Afficher",
        hide: "Masquer",
        rename: "Renommer",
        showAll: "Afficher tout",
        add: "Ajouter",
        addTooltip: "Ajouter un objet au centre de la vue",
        importModel: "Importer le modèle…",
        importModelFile: "Importer le fichier de modèle",
        duplicate: "Dupliquer",
        delete: "Supprimer",
        shortcuts: "Raccourcis clavier",
        hideAiRender: "Masquer le rendu IA",
        renderAi: "Rendre cette vue avec l'IA",
        hideAssistant: "Masquer l'assistant",
        showAssistant: "Afficher l'assistant",
        export: "Exporter",
        exportTooltip:
          "Téléchargez la scène ou l'objet sélectionné sous forme de fichier",
        exportSelectionAs: "Sélection en tant que {{format}}",
        exportSceneAs: "Scène en tant que {{format}}",
        saveChanges: "Enregistrer les modifications",
        noUnsavedChanges: "Aucune modification non enregistrée",
        save: "Enregistrer",
        close: "Fermer l'éditeur",
        duplicateSelected: "Dupliquer l'objet sélectionné",
        deleteSelected: "Supprimer l'objet sélectionné",
        keepEditing: "Continuer à éditer",
        reload: "Recharger",
        undo: "Annuler",
        undoNamed: "Annuler {{label}}",
        redo: "Refaire",
        redoNamed: "Rétablir {{label}}",
        renderBlender: "Rendu avec Blender",
        hideBlenderRender: "Masquer le rendu Blender",
        render: "Rendu"
      },
      tools: {
        move: "Déplacer",
        rotate: "Rotation",
        scale: "Échelle"
      },
      space: {
        world: "Monde",
        local: "Locale",
        worldTooltip: "Espace monde : le gadget suit les axes de la scène",
        localTooltip: "Espace local : le gadget suit l'objet",
        ariaLabel: "Espace de transformation : {{space}}"
      },
      snap: {
        on: "sur",
        off: "éteint",
        toggle: "Activer/désactiver l'accrochage",
        tooltip:
          "Capture {{state}} : unités {{translate}}, {{rotate}}°, échelle {{scale}}. Maintenez Ctrl pour inverser."
      },
      primitives: {
        box: "Boîte",
        sphere: "Sphère",
        plane: "Avion",
        cylinder: "Cylindre",
        cone: "Cône",
        torus: "Tore",
        directionalLight: "Lumière directionnelle",
        pointLight: "Lumière ponctuelle",
        spotLight: "Spot lumineux",
        empty: "Objet vide",
        figure: "Figurine",
        camera: "Caméra"
      },
      loading: {
        saving: "Sauvegarde…",
        importing: "Importation du modèle…",
        exporting: "Exporter…",
        loading: "Chargement du modèle…"
      },
      unsavedChanges: "Modifications non enregistrées",
      scene: {
        title: "Scène",
        objectCount_one: "Objet {{formattedCount}}",
        objectCount_other: "Objets {{formattedCount}}",
        objectCount_many: "Objets {{formattedCount}}"
      },
      dropModel: "Déposez un modèle pour l'ajouter à la scène",
      externalChange:
        "Ce modèle a changé en dehors de l'éditeur. Actualisez pour voir la modification et perdre vos modifications non enregistrées, ou enregistrez pour la remplacer.",
      inspector: "Inspecteur",
      resizeAiPanel: "Redimensionner le panneau de rendu AI",
      aiDescription:
        "Transformez la vue actuelle en une image finie avec un modèle d'édition d'image",
      resizeAssistant: "Assistant de redimensionnement 3D",
      assistant: "Assistante",
      closeConfirm: {
        title: "Supprimer les modifications non enregistrées ?",
        content:
          "Fermer l'éditeur maintenant annulera les modifications apportées depuis la dernière sauvegarde.",
        discard: "Jeter et fermer"
      },
      hints: {
        animationPreview:
          "Aperçu de l'animation · le gadget est masqué · arrêtez pour revenir à la pose de repos et éditez",
        snapping:
          "Accrochage à {{amount}} · relâchez Ctrl pour vous déplacer librement",
        holdCtrlToSnap: "Maintenez Ctrl pour accrocher",
        selected:
          "{{tool}} ({{space}}) · faites glisser le gadget, maintenez Ctrl pour accrocher · F pour encadrer · Ctrl+D pour dupliquer · Suppr pour supprimer",
        navigation:
          "Cliquez pour sélectionner · faites glisser vers l'orbite · faites glisser vers la droite pour faire un panoramique · faites défiler pour zoomer · appuyez sur ? pour les raccourcis"
      },
      history: {
        add: "Ajouter {{name}}",
        delete: "Supprimer {{name}}",
        duplicate: "Dupliquer {{name}}",
        import: "Importer {{name}}",
        parent: "Parent {{name}}",
        transform: "{{verb}} {{name}}"
      },
      resizeBlenderPanel: "Redimensionner le panneau de rendu de Blender",
      blenderDescription: "Rendre la scène avec Blender en pleine qualité",
      exportDialog: {
        title: "Exporter le modèle 3D",
        what: "Quoi exporter",
        scene: "Scène entière",
        selection: "Sélection uniquement",
        format: "Format",
        open: "Exporter…"
      }
    },
    outliner: {
      objectLabel: "{{name}} ({{type}})",
      renameObject: "Renommer {{name}}",
      hideObject: "Masquer l'objet",
      showObject: "Afficher l'objet",
      filterPlaceholder: "Filtrer les objets",
      filterLabel: "Filtrer les objets de la scène",
      treeLabel: "Objets de scène",
      emptyTitle: "La scène est vide",
      emptyDescription: "Utilisez Ajouter pour créer un objet.",
      noMatches: "Aucun objet ne correspond à « {{query}} »",
      actions: {
        rename: "Renommer",
        duplicate: "Dupliquer",
        focus: "Mise au point dans la fenêtre",
        show: "Afficher",
        hide: "Masquer",
        moveToRoot: "Déplacer à la racine de la scène",
        delete: "Supprimer"
      }
    },
    aiRender: {
      maxReferences: "Utilisez jusqu’à {{count}} références de style.",
      errors: {
        upload: "L'image n'a pas pu être téléchargée.",
        notImage: "{{name}} n'est pas une image.",
        capture: "La fenêtre d'affichage n'a pas pu être capturée.",
        render: "Le rendu a échoué.",
        context: "Le rendu IA de la vue de l'éditeur 3D a échoué"
      },
      dropReference: "Déposez une image comme référence de style",
      emptyTitle: "Aucun rendu pour l'instant",
      emptyDescription:
        "Cadrez la photo dans la fenêtre, puis effectuez le rendu avec un modèle d'image.",
      renderAlt: "Rendu IA : {{caption}}",
      viewCaption: "Vue {{pass}}",
      referenceCount_one: "Référence de style {{formattedCount}}",
      referenceCount_other: "Références de style {{formattedCount}}",
      promptPlaceholder:
        "Décrivez l'image finie, par ex. une chambre au clair de lune avec un éclairage tamisé",
      promptLabel: "Invite de rendu",
      model: "Modèle",
      selectModel: "Sélectionnez un modèle d'image",
      sendModel: "Envoyer le modèle",
      passView: "Vue {{pass}}",
      passes: {
        shaded: {
          label: "Ombragé",
          hint: "La fenêtre telle que vous la voyez, avec ses couleurs et ses lumières"
        },
        depth: {
          label: "Profondeur",
          hint: "Distance de la caméra uniquement, le modèle invente donc chaque surface"
        },
        normal: {
          label: "Normales",
          hint: "Direction de la surface uniquement, le modèle conserve donc les formes et invente des matériaux"
        }
      },
      references: "Références stylistiques",
      uploadReference: "Téléchargez une image de référence de style",
      referenceHint:
        "Déposez une image ici ou utilisez un rendu ci-dessous pour garder un aperçu des prises de vue.",
      referenceAlt: "Référence du modèle {{name}}",
      removeReference: "Supprimer la référence",
      removeReferenceNamed: "Supprimer la référence de style {{name}}",
      render: "Rendre cette vue",
      rendering: "Rendu de cette vue…",
      useRenderReference: "Utilisez ce rendu comme référence de style",
      modelRequired:
        "Choisissez un modèle d'image capable de modifier des images.",
      earlierRenders: "Rendus antérieurs",
      showRender: "Afficher le rendu : {{caption}}",
      failed: "Échec",
      shot: {
        title: "Tir",
        frame: "Cadre",
        aspectViewport: "Fenêtre entière",
        lens: "Objectif",
        lensFree: "Gratuit",
        lensFreeHint: "Objectif gratuit, le point de vue de l'éditeur",
        lensMm: "{{mm}} mm",
        views: {
          front: "Avant",
          right: "Côté",
          top: "Haut"
        },
        frameAll: "Encadrez tout",
        save: "Enregistrer le tir",
        savedName: "Tir {{index}}",
        restore: "Accédez à {{name}}"
      },
      referenceCount_many: "Références de style {{formattedCount}}"
    },
    blenderRender: {
      emptyTitle: "Aucun rendu Blender pour l'instant",
      emptyDescription:
        "Configurez la prise de vue et les paramètres de rendu, puis effectuez le rendu de la scène avec Blender.",
      rendering: "Blender rend la scène…",
      cancel: "Annuler le rendu",
      renderAlt: "Rendu du mélangeur : {{caption}}",
      caption: "{{engine}} · {{width}} × {{height}} · {{samples}} échantillons",
      sections: {
        render: "Rendu",
        output: "Sortie",
        camera: "Appareil photo",
        lighting: "Éclairage",
        advanced: "Avancé"
      },
      fields: {
        engine: "Moteur",
        samples: "Échantillons",
        denoise: "Débruit",
        width: "Largeur",
        height: "Hauteur",
        resolutionPercentage: "% d'échelle",
        transparent: "Fond transparent",
        backgroundColor: "Contexte",
        azimuth: "Azimut",
        elevation: "Élévation",
        fov: "Champ de vision",
        zoom: "Zoomer",
        lighting: "Préréglage",
        lightIntensity: "Intensité",
        timeout: "Délai d'attente (s)"
      },
      engines: {
        eevee: "ÉVOLI",
        cycles: "Cycles"
      },
      engineHints: {
        eevee: "Qualité rapide et en temps réel",
        cycles: "Chemin tracé, plus lent et plus réaliste"
      },
      cameras: {
        view: "Cette vue",
        scene: "Caméra de scène",
        orbit: "Orbite"
      },
      cameraHints: {
        view: "Rendu à partir de la caméra de la fenêtre d'affichage tel que vous le voyez maintenant",
        scene: "Rendu depuis la première caméra de la scène",
        orbit: "Cadrez toute la scène sous l'angle défini ci-dessous"
      },
      lighting: {
        studio: "Atelier",
        soft: "Doux",
        flat: "Plat"
      },
      lightingHint:
        "Blender utilise le préréglage uniquement lorsque la scène n'a pas de lumière propre.",
      matchView: "Aspect de la vue de correspondance",
      formatHint:
        "Les rendus sont enregistrés sous forme d'images PNG dans vos ressources.",
      render: "Rendu avec Blender",
      requirement:
        "Nécessite Blender 5.2 ou plus récent sur la machine qui exécute NodeTool.",
      earlierRenders: "Rendus antérieurs",
      showRender: "Afficher le rendu : {{caption}}",
      failed: "Échec",
      errors: {
        export: "La scène n'a pas pu être exportée.",
        render: "Le rendu Blender a échoué.",
        context: "Le rendu Blender de la scène de l'éditeur 3D a échoué"
      }
    },
    properties: {
      change: "Modifier {{label}}",
      reset: "Réinitialiser {{label}}",
      toggle: "Basculer {{label}}",
      emptyTitle: "Rien de sélectionné",
      emptyDescription:
        "Cliquez sur un objet dans la fenêtre ou dans la liste de scènes pour l'inspecter.",
      editGeometry: "Modifier la géométrie",
      name: "Nom",
      rename: "Renommer",
      transform: "Transformer",
      position: "Poste",
      rotation: "Rotation",
      scale: "Échelle",
      light: "Lumière",
      color: "Couleur",
      intensity: "Intensité",
      range: "Gamme",
      decay: "Pourriture",
      angle: "Angle",
      penumbra: "Pénombre",
      figure: "Figurine",
      figureBody: "Corps",
      figureBodies: {
        male: "Homme",
        female: "Femme",
        child: "Enfant"
      },
      figurePose: "Pose",
      figurePoses: {
        stand: "Debout",
        sit: "Assis",
        walk: "Marche",
        run: "Course",
        lie: "Allongé"
      },
      figureHeight: "Taille",
      figureLabel: "Libellé",
      figureEntity: "ID d'entité du casting",
      camera: "Caméra",
      cameraFov: "Champ de vision",
      cameraAspect: "Format d'image",
      cameraNear: "Proche",
      cameraFar: "Lointain",
      geometry: "Géométrie",
      material: "Matériel",
      slot: "Fente",
      materialSlot: "Emplacement pour matériau",
      rendering: "Rendu",
      visible: "Visible",
      castShadow: "Ombre projetée",
      receiveShadow: "Recevoir l'ombre",
      frustumCull: "Abattage du tronc",
      renderOrder: "Ordre de rendu",
      opacity: "Opacité",
      alphaTest: "Test Alpha",
      side: "Côté",
      sideOptions: {
        front: "Avant",
        back: "Retour",
        double: "Double"
      },
      materialNumbers: {
        metalness: "Métallité",
        roughness: "Rugosité",
        emissiveIntensity: "Émission",
        ior: "IOR",
        reflectivity: "Réflectivité",
        specularIntensity: "Spéculaire",
        clearcoat: "Vernis",
        clearcoatRoughness: "Rugosité du vernis",
        sheen: "Brillance",
        sheenRoughness: "Rugosité de l'éclat",
        transmission: "Transmission",
        thickness: "Épaisseur",
        iridescence: "Irisation",
        iridescenceIOR: "Irisation IOR",
        dispersion: "Dispersion"
      },
      materialColors: {
        color: "Couleur de base",
        emissive: "Émissif",
        sheenColor: "Couleur brillante",
        specularColor: "Spéculaire",
        attenuationColor: "Couleur d'atténuation"
      },
      materialFlags: {
        transparent: "Transparente",
        wireframe: "Filaire",
        flatShading: "Ombrage plat",
        vertexColors: "Couleurs des sommets",
        depthTest: "Test de profondeur",
        depthWrite: "Écriture en profondeur"
      },
      geometryParams: {
        width: "Largeur",
        height: "Hauteur",
        depth: "Profondeur",
        widthSegments: "Segments de largeur",
        heightSegments: "Segments de hauteur",
        depthSegments: "Segments de profondeur",
        radius: "Rayon",
        phiStart: "Début Phi",
        phiLength: "Longueur Phi",
        thetaStart: "Début thêta",
        thetaLength: "Longueur thêta",
        radiusTop: "Rayon supérieur",
        radiusBottom: "Rayon inférieur",
        radialSegments: "Segments radiaux",
        tubularSegments: "Segments tubulaires",
        tube: "Tube",
        arc: "Arc"
      }
    }
  },
  common: {
    cancel: "Annuler"
  },
  transformWithWorkflow: {
    open: "Transformez-vous avec le workflow…",
    sceneName: "scène 3D"
  },
  "i18n-next51": {
    model3d: {
      assetNotLoaded: "L'actif n'est pas chargé.",
      saved: "{{name}} enregistré.",
      model: "modèle 3D",
      asset: "Actif 3D"
    }
  },
  "i18n-next38": {
    animation: {
      preview: "Aperçu de l'animation",
      pause: "Suspendre l'animation",
      play: "Jouer une animation",
      stop: "Arrêtez-vous et revenez à la pose de repos",
      clip: "Clip",
      clipNumber_one: "Extrait {{count}}",
      clipNumber_other: "Extrait {{count}}",
      defaultName: "Animations",
      time: "Temps d'animation",
      duration: "{{current}} / {{duration}} s",
      clipNumber_many: "Extrait {{count}}"
    },
    contextMenu: {
      duplicate: "Dupliquer",
      frameSelection: "Sélection du cadre",
      hide: "Masquer",
      delete: "Supprimer"
    },
    lightGizmo: {
      select: "Sélectionnez {{name}}"
    },
    shortcuts: {
      title: "Raccourcis de l'éditeur 3D",
      groups: {
        General: "Général",
        Transform: "Transformer",
        Selection: "Sélection",
        View: "Voir"
      },
      actions: {
        undo: "Annuler",
        redo: "Refaire",
        save: "Enregistrer",
        showShortcuts: "Raccourcis clavier",
        translate: "Déplacer l'outil",
        rotate: "Outil de rotation",
        scale: "Outil d'échelle",
        toggleSpace: "Basculer entre l'espace local/mondial",
        toggleSnap:
          "Activer/désactiver l'accrochage (maintenez Ctrl enfoncé pour inverser)",
        duplicate: "Dupliquer",
        delete: "Supprimer",
        deselect: "Désélectionner",
        hide: "Masquer/afficher la sélection",
        unhideAll: "Afficher tout",
        focusSelection: "Sélection du cadre",
        frameAll: "Encadrez tout",
        viewFront: "Vue de face",
        viewBack: "Vue arrière",
        viewRight: "Vue de droite",
        viewLeft: "Vue gauche",
        viewTop: "Vue de dessus",
        viewBottom: "Vue de dessous",
        toggleGrid: "Basculer la grille",
        toggleWireframe: "Basculer la superposition filaire"
      },
      orbitPanZoom: "Orbite / panoramique / zoom",
      orbitPanZoomHint: "Glisser gauche/droite, roue",
      scrubValue: "Effacer une valeur",
      scrubValueHint: "Faites glisser l'étiquette X/Y/Z"
    },
    statusBar: {
      noSelection: "Aucune sélection",
      sceneStatistics: "Statistiques de scène",
      stats:
        "Objets {{objects}} · Mailles {{meshes}} · Lumières {{lights}} · Verts {{vertices}} · Tris {{triangles}}"
    },
    viewport: {
      front: "Avant",
      back: "Retour",
      right: "À droite",
      left: "Gauche",
      top: "Haut",
      bottom: "En bas",
      view: "Caméra",
      cameraViews: "Vues de la caméra",
      frameAll: "Encadrez tout",
      frameAllObjects: "Encadrer tous les objets",
      frameSelection: "Sélection du cadre",
      grid: "Grille",
      wireframeOverlay: "Superposition filaire",
      lightIcons: "Icônes lumineuses"
    }
  }
};
