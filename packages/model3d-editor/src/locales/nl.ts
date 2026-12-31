export default {
  "i18n-cont-model-editor-11": {
    modelEditor: {
      title: "3D-model",
      errors: {
        captureNotReady: "De 3D-viewport is nog niet klaar om vast te leggen.",
        loadUnsupported:
          "Kan het 3D-model niet laden. Alleen .glb- en .gltf-bestanden worden ondersteund.",
        readModel: "Het model kon niet worden gelezen.",
        chooseModelFile:
          "Kies een {{formats}}-bestand om aan de scène toe te voegen.",
        notModelFile: "{{name}} is geen {{formats}}-model.",
        exportModel: "Het model kon niet worden geëxporteerd.",
        exportContext:
          "Het 3D-model kon niet vanuit de 3D-editor worden geëxporteerd.",
        loadContext: "Het 3D-model kon niet in de 3D-editor worden geladen.",
        saveContext:
          "Het 3D-model kon niet worden opgeslagen vanuit de 3D-editor.",
        importFailed: "Importeren mislukt: {{error}}",
        exportFailed: "Exporteren mislukt: {{error}}",
        saveFailed: "Opslaan mislukt: {{error}}",
        openTitle: "Dit model kon niet worden geopend"
      },
      actions: {
        show: "Toon",
        hide: "Verbergen",
        rename: "Hernoemen",
        showAll: "Toon alles",
        add: "Toevoegen",
        addTooltip: "Voeg een object toe in het midden van de weergave",
        importModel: "Model importeren…",
        importModelFile: "Modelbestand importeren",
        duplicate: "Duplicaat",
        delete: "Verwijderen",
        shortcuts: "Sneltoetsen",
        hideAiRender: "AI-weergave verbergen",
        renderAi: "Geef deze weergave weer met AI",
        hideAssistant: "Assistent verbergen",
        showAssistant: "Toon assistent",
        export: "Exporteren",
        exportTooltip:
          "Download de scène of het geselecteerde object als bestand",
        exportSelectionAs: "Selectie als {{format}}",
        exportSceneAs: "Scène als {{format}}",
        saveChanges: "Wijzigingen opslaan",
        noUnsavedChanges: "Geen niet-opgeslagen wijzigingen",
        save: "Opslaan",
        close: "Sluit de editor",
        duplicateSelected: "Dupliceer het geselecteerde object",
        deleteSelected: "Verwijder het geselecteerde object",
        keepEditing: "Blijf bewerken",
        reload: "Herladen",
        undo: "Ongedaan maken",
        undoNamed: "Ongedaan maken {{label}}",
        redo: "Opnieuw uitvoeren",
        redoNamed: "Opnieuw {{label}}",
        renderBlender: "Renderen met Blender",
        hideBlenderRender: "Blender-weergave verbergen",
        render: "Renderen"
      },
      tools: {
        move: "Verplaatsen",
        rotate: "Draaien",
        scale: "Schaal"
      },
      space: {
        world: "Wereld",
        local: "Lokaal",
        worldTooltip: "Wereldruimte: het gizmo volgt de scène-assen",
        localTooltip: "Lokale ruimte: het dingetje volgt het object",
        ariaLabel: "Ruimte transformeren: {{space}}"
      },
      snap: {
        on: "op",
        off: "uit",
        toggle: "Schakel snappen in",
        tooltip:
          "{{state}} snappen: {{translate}} eenheden, {{rotate}}°, {{scale}} schaal. Houd Ctrl ingedrukt om om te keren."
      },
      primitives: {
        box: "Doos",
        sphere: "Bol",
        plane: "Vliegtuig",
        cylinder: "Cilinder",
        cone: "Kegel",
        torus: "Torus",
        directionalLight: "Richtbaar licht",
        pointLight: "Puntlicht",
        spotLight: "Vleklicht",
        empty: "Leeg voorwerp",
        figure: "Figuur",
        camera: "Camera"
      },
      loading: {
        saving: "Opslaan…",
        importing: "Model importeren…",
        exporting: "Exporteren…",
        loading: "Model laden…"
      },
      unsavedChanges: "Niet-opgeslagen wijzigingen",
      scene: {
        title: "Scène",
        objectCount_one: "{{formattedCount}}-object",
        objectCount_other: "{{formattedCount}} objecten"
      },
      dropModel: "Zet een model neer om het aan de scène toe te voegen",
      externalChange:
        "Dit model veranderde buiten de editor. Laad opnieuw om de wijziging te zien en uw niet-opgeslagen bewerkingen kwijt te raken, of sla op om ze te vervangen.",
      inspector: "Inspecteur",
      resizeAiPanel: "Formaat van AI-weergavepaneel wijzigen",
      aiDescription:
        "Verander de huidige weergave in een voltooide afbeelding met een beeldbewerkingsmodel",
      resizeAssistant: "Formaat wijzigen 3D-assistent",
      assistant: "Assistent",
      closeConfirm: {
        title: "Niet-opgeslagen wijzigingen verwijderen?",
        content:
          "Als u de editor nu sluit, worden de wijzigingen verwijderd die zijn aangebracht sinds de laatste keer opslaan.",
        discard: "Gooi weg en sluit"
      },
      hints: {
        animationPreview:
          "Animatievoorbeeld · het gizmo is verborgen · stop om terug te keren naar de rustpositie en te bewerken",
        snapping:
          "Uitlijnen naar {{amount}} · laat Ctrl los om vrij te bewegen",
        holdCtrlToSnap: "Houd Ctrl ingedrukt om te klikken",
        selected:
          "{{tool}} ({{space}}) · sleep het gizmo, houd Ctrl ingedrukt om te snappen · F om te framen · Ctrl+D om te dupliceren · Del om te verwijderen",
        navigation:
          "Klik om te selecteren · sleep naar een baan · sleep naar rechts om te pannen · scroll om te zoomen · druk op ? voor snelkoppelingen"
      },
      history: {
        add: "Voeg {{name}} toe",
        delete: "Verwijder {{name}}",
        duplicate: "Dupliceer {{name}}",
        import: "Importeer {{name}}",
        parent: "Bovenliggende {{name}}",
        transform: "{{verb}} {{name}}"
      },
      resizeBlenderPanel: "Formaat van het renderpaneel van Blender wijzigen",
      blenderDescription: "Render de scène met Blender op volledige kwaliteit",
      exportDialog: {
        title: "3D-model exporteren",
        what: "Wat exporteren",
        scene: "Hele scène",
        selection: "Alleen selectie",
        format: "Formaat",
        open: "Exporteren…"
      }
    },
    outliner: {
      objectLabel: "{{name}} ({{type}})",
      renameObject: "Hernoem {{name}}",
      hideObject: "Object verbergen",
      showObject: "Object tonen",
      filterPlaceholder: "Objecten filteren",
      filterLabel: "Scèneobjecten filteren",
      treeLabel: "Scène-objecten",
      emptyTitle: "Scène is leeg",
      emptyDescription: "Gebruik Toevoegen om een object te maken.",
      noMatches: "Er zijn geen objecten die overeenkomen met “{{query}}”",
      actions: {
        rename: "Hernoemen",
        duplicate: "Duplicaat",
        focus: "Focus in kijkvenster",
        show: "Toon",
        hide: "Verbergen",
        moveToRoot: "Ga naar de hoofdmap van de scène",
        delete: "Verwijderen"
      }
    },
    aiRender: {
      maxReferences: "Gebruik maximaal {{count}} stijlreferenties.",
      errors: {
        upload: "De afbeelding kon niet worden geüpload.",
        notImage: "{{name}} is geen afbeelding.",
        capture: "Het kijkvenster kon niet worden vastgelegd.",
        render: "Het renderen is mislukt.",
        context: "AI-weergave van de 3D-editorweergave is mislukt"
      },
      dropReference: "Zet een afbeelding neer als stijlreferentie",
      emptyTitle: "Nog geen renders",
      emptyDescription:
        "Kadreer de opname in de viewport en render deze vervolgens met een afbeeldingsmodel.",
      renderAlt: "AI-weergave: {{caption}}",
      viewCaption: "{{pass}} weergave",
      referenceCount_one: "{{formattedCount}} stijlreferentie",
      referenceCount_other: "{{formattedCount}} stijlreferenties",
      promptPlaceholder:
        "Beschrijf het voltooide beeld, b.v. een maanverlichte slaapkamer met zachte randverlichting",
      promptLabel: "Geef prompt weer",
      model: "Model",
      selectModel: "Selecteer een afbeeldingsmodel",
      sendModel: "Stuur het model",
      passView: "{{pass}} weergave",
      passes: {
        shaded: {
          label: "Schaduwrijk",
          hint: "Het kijkvenster zoals u het ziet, met zijn kleuren en verlichting"
        },
        depth: {
          label: "Diepte",
          hint: "Alleen afstand tot de camera, dus het model vindt elk oppervlak uit"
        },
        normal: {
          label: "Normalen",
          hint: "Alleen oppervlakterichting, dus het model behoudt vormen en bedenkt materialen"
        }
      },
      references: "Stijlreferenties",
      uploadReference: "Upload een stijlreferentieafbeelding",
      referenceHint:
        "Zet hier een afbeelding neer of gebruik een render hieronder om de foto's te bekijken.",
      referenceAlt: "Stijlreferentie {{name}}",
      removeReference: "Referentie verwijderen",
      removeReferenceNamed: "Stijlreferentie {{name}} verwijderen",
      render: "Geef deze weergave weer",
      rendering: "Deze weergave weergeven…",
      useRenderReference: "Gebruik deze render als stijlreferentie",
      modelRequired: "Kies een afbeeldingsmodel dat afbeeldingen kan bewerken.",
      earlierRenders: "Eerdere renders",
      showRender: "Weergave weergeven: {{caption}}",
      failed: "Mislukt",
      shot: {
        title: "Schot",
        frame: "Kader",
        aspectViewport: "Hele kijkvenster",
        lens: "Lens",
        lensFree: "Gratis",
        lensFreeHint: "Vrije lens, eigen mening van de redacteur",
        lensMm: "{{mm}} mm",
        views: {
          front: "Voorkant",
          right: "Kant",
          top: "Boven"
        },
        frameAll: "Lijst alles in",
        save: "Schot opslaan",
        savedName: "Schot {{index}}",
        restore: "Ga naar {{name}}"
      }
    },
    blenderRender: {
      emptyTitle: "Er zijn nog geen Blender-renders",
      emptyDescription:
        "Stel de opname en de render-instellingen in en render de scène vervolgens met Blender.",
      rendering: "Blender geeft de scène weer...",
      cancel: "Rendering annuleren",
      renderAlt: "Blender-weergave: {{caption}}",
      caption: "{{engine}} · {{width}} × {{height}} · {{samples}} monsters",
      sections: {
        render: "Renderen",
        output: "Uitvoer",
        camera: "Camera",
        lighting: "Verlichting",
        advanced: "Geavanceerd"
      },
      fields: {
        engine: "Motor",
        samples: "Monsters",
        denoise: "Denoise",
        width: "Breedte",
        height: "Hoogte",
        resolutionPercentage: "Schaal %",
        transparent: "Transparante achtergrond",
        backgroundColor: "Achtergrond",
        azimuth: "Azimut",
        elevation: "Hoogte",
        fov: "Gezichtsveld",
        zoom: "Zoomen",
        lighting: "Voorinstelling",
        lightIntensity: "Intensiteit",
        timeout: "Time-out(s)"
      },
      engines: {
        eevee: "EEVEE",
        cycles: "Cycli"
      },
      engineHints: {
        eevee: "Snelle, realtime kwaliteit",
        cycles: "Pad getraceerd, langzamer en realistischer"
      },
      cameras: {
        view: "Deze weergave",
        scene: "Scènecamera",
        orbit: "Baan"
      },
      cameraHints: {
        view: "Render vanuit de kijkvenstercamera zoals u deze nu ziet",
        scene: "Render vanaf de eerste camera in de scène",
        orbit: "Kadreer de hele scène vanuit de hieronder ingestelde hoek"
      },
      lighting: {
        studio: "Studio",
        soft: "Zacht",
        flat: "Plat"
      },
      lightingHint:
        "Blender gebruikt de preset alleen als de scène geen eigen lichten heeft.",
      matchView: "Match weergaveaspect",
      formatHint:
        "Renders worden opgeslagen als PNG-afbeeldingen in uw assets.",
      render: "Renderen met Blender",
      requirement:
        "Vereist Blender 5.2 of nieuwer op de machine waarop NodeTool draait.",
      earlierRenders: "Eerdere renders",
      showRender: "Weergave weergeven: {{caption}}",
      failed: "Mislukt",
      errors: {
        export: "De scène kon niet worden geëxporteerd.",
        render: "De Blender-weergave is mislukt.",
        context: "Blenderweergave van de 3D-editorscène is mislukt"
      }
    },
    properties: {
      change: "Wijzig {{label}}",
      reset: "{{label}} opnieuw instellen",
      toggle: "Schakel {{label}}",
      emptyTitle: "Niets geselecteerd",
      emptyDescription:
        "Klik op een object in de viewport of scènelijst om het te inspecteren.",
      editGeometry: "Geometrie bewerken",
      name: "Naam",
      rename: "Hernoemen",
      transform: "Transformeren",
      position: "Positie",
      rotation: "Rotatie",
      scale: "Schaal",
      light: "Licht",
      color: "Kleur",
      intensity: "Intensiteit",
      range: "Bereik",
      decay: "Verval",
      angle: "Hoek",
      penumbra: "Halfschaduw",
      figure: "Figuur",
      figureBody: "Lichaam",
      figureBodies: {
        male: "Man",
        female: "Vrouw",
        child: "Kind"
      },
      figurePose: "Houding",
      figurePoses: {
        stand: "Staan",
        sit: "Zitten",
        walk: "Lopen",
        run: "Rennen",
        lie: "Liggen"
      },
      figureHeight: "Lengte",
      figureLabel: "Label",
      figureEntity: "Cast-entiteit-ID",
      camera: "Camera",
      cameraFov: "Gezichtsveld",
      cameraAspect: "Beeldverhouding",
      cameraNear: "Dichtbij",
      cameraFar: "Ver",
      geometry: "Geometrie",
      material: "Materiaal",
      slot: "Sleuf",
      materialSlot: "Materiaal gleuf",
      rendering: "Weergave",
      visible: "Zichtbaar",
      castShadow: "Schaduw werpen",
      receiveShadow: "Ontvang schaduw",
      frustumCull: "Frustum ruiming",
      renderOrder: "Geef volgorde weer",
      opacity: "Dekking",
      alphaTest: "Alfa-test",
      side: "Kant",
      sideOptions: {
        front: "Voorkant",
        back: "Terug",
        double: "Dubbel"
      },
      materialNumbers: {
        metalness: "Metaliteit",
        roughness: "Ruwheid",
        emissiveIntensity: "Emissie",
        ior: "IOR",
        reflectivity: "Reflectiviteit",
        specularIntensity: "Spiegelend",
        clearcoat: "Blanke lak",
        clearcoatRoughness: "Ruwheid van de blanke lak",
        sheen: "Glans",
        sheenRoughness: "Glans ruwheid",
        transmission: "Transmissie",
        thickness: "Dikte",
        iridescence: "Iridescentie",
        iridescenceIOR: "Iridescentie IOR",
        dispersion: "Verspreiding"
      },
      materialColors: {
        color: "Basiskleur",
        emissive: "Emissief",
        sheenColor: "Glans kleur",
        specularColor: "Spiegelend",
        attenuationColor: "Demping kleur"
      },
      materialFlags: {
        transparent: "Transparant",
        wireframe: "Draadframe",
        flatShading: "Vlakke schaduw",
        vertexColors: "Hoekpunten kleuren",
        depthTest: "Dieptetest",
        depthWrite: "Diepte schrijven"
      },
      geometryParams: {
        width: "Breedte",
        height: "Hoogte",
        depth: "Diepte",
        widthSegments: "Breedte segmenten",
        heightSegments: "Hoogte segmenten",
        depthSegments: "Dieptesegmenten",
        radius: "Straal",
        phiStart: "Phi begin",
        phiLength: "Phi-lengte",
        thetaStart: "Theta begint",
        thetaLength: "Theta-lengte",
        radiusTop: "Bovenste straal",
        radiusBottom: "Onderste straal",
        radialSegments: "Radiale segmenten",
        tubularSegments: "Buisvormige segmenten",
        tube: "Buis",
        arc: "Boog"
      }
    }
  },
  common: {
    cancel: "Annuleer"
  },
  transformWithWorkflow: {
    open: "Transformeer met workflow…",
    sceneName: "3D-scène"
  },
  "i18n-next51": {
    model3d: {
      assetNotLoaded: "Item is niet geladen.",
      saved: "{{name}} opgeslagen.",
      model: "3D-model",
      asset: "3D-middel"
    }
  },
  "i18n-next38": {
    animation: {
      preview: "Animatievoorbeeld",
      pause: "Animatie pauzeren",
      play: "Animatie afspelen",
      stop: "Stop en keer terug naar de rusthouding",
      clip: "Klem",
      clipNumber_one: "Clip {{count}}",
      clipNumber_other: "Clip {{count}}",
      defaultName: "Animatie",
      time: "Animatie tijd",
      duration: "{{current}} / {{duration}} s"
    },
    contextMenu: {
      duplicate: "Duplicaat",
      frameSelection: "Kaderselectie",
      hide: "Verbergen",
      delete: "Verwijderen"
    },
    lightGizmo: {
      select: "Selecteer {{name}}"
    },
    shortcuts: {
      title: "Sneltoetsen voor 3D-editor",
      groups: {
        General: "Algemeen",
        Transform: "Transformeren",
        Selection: "Selectie",
        View: "Bekijk"
      },
      actions: {
        undo: "Ongedaan maken",
        redo: "Opnieuw uitvoeren",
        save: "Opslaan",
        showShortcuts: "Sneltoetsen",
        translate: "Gereedschap verplaatsen",
        rotate: "Gereedschap roteren",
        scale: "Schaal hulpmiddel",
        toggleSpace: "Schakel tussen lokale/wereldruimte",
        toggleSnap:
          "Schakelen tussen snappen (houd Ctrl ingedrukt om om te keren)",
        duplicate: "Duplicaat",
        delete: "Verwijderen",
        deselect: "Deselecteer",
        hide: "Verberg/toon geselecteerd",
        unhideAll: "Toon alles",
        focusSelection: "Kaderselectie",
        frameAll: "Lijst alles in",
        viewFront: "Vooraanzicht",
        viewBack: "Achteraanzicht",
        viewRight: "Juiste weergave",
        viewLeft: "Linker weergave",
        viewTop: "Bovenaanzicht",
        viewBottom: "Onderaanzicht",
        toggleGrid: "Schakel raster",
        toggleWireframe: "Schakel draadframe-overlay in of uit"
      },
      orbitPanZoom: "Baan / pan / zoom",
      orbitPanZoomHint: "Links/rechts slepen, wiel",
      scrubValue: "Scrub een waarde",
      scrubValueHint: "Sleep het X/Y/Z-label"
    },
    statusBar: {
      noSelection: "Geen selectie",
      sceneStatistics: "Scènestatistieken",
      stats:
        "Objecten {{objects}} · Meshes {{meshes}} · Lichten {{lights}} · Verts {{vertices}} · Tris {{triangles}}"
    },
    viewport: {
      front: "Voorkant",
      back: "Terug",
      right: "Juist",
      left: "Links",
      top: "Boven",
      bottom: "Onderkant",
      view: "Camera",
      cameraViews: "Cameraweergaven",
      frameAll: "Lijst alles in",
      frameAllObjects: "Lijst alle objecten in",
      frameSelection: "Kaderselectie",
      grid: "Raster",
      wireframeOverlay: "Draadframe-overlay",
      lightIcons: "Lichte iconen"
    }
  }
};
