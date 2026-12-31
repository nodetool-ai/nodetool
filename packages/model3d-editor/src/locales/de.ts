export default {
  "i18n-cont-model-editor-11": {
    modelEditor: {
      title: "3D-Modell",
      errors: {
        captureNotReady:
          "Das 3D-Ansichtsfenster ist noch nicht bereit für eine Aufnahme.",
        loadUnsupported:
          "Das 3D-Modell konnte nicht geladen werden. Unterstützt werden nur .glb- und .gltf-Dateien.",
        readModel: "Das Modell konnte nicht gelesen werden.",
        chooseModelFile:
          "Wähle eine {{formats}}-Datei aus, um sie zur Szene hinzuzufügen.",
        notModelFile: "{{name}} ist kein {{formats}}-Modell.",
        exportModel: "Das Modell konnte nicht exportiert werden.",
        exportContext:
          "Das 3D-Modell konnte nicht aus dem 3D-Editor exportiert werden.",
        loadContext: "Das 3D-Modell konnte nicht im 3D-Editor geladen werden.",
        saveContext:
          "Das 3D-Modell konnte nicht im 3D-Editor gespeichert werden.",
        importFailed: "Import fehlgeschlagen: {{error}}",
        exportFailed: "Export fehlgeschlagen: {{error}}",
        saveFailed: "Speichern fehlgeschlagen: {{error}}",
        openTitle: "Dieses Modell konnte nicht geöffnet werden"
      },
      actions: {
        show: "Anzeigen",
        hide: "Ausblenden",
        rename: "Umbenennen",
        showAll: "Alle anzeigen",
        add: "Hinzufügen",
        addTooltip: "Objekt in der Mitte der Ansicht hinzufügen",
        importModel: "Modell importieren…",
        importModelFile: "Modelldatei importieren",
        duplicate: "Duplizieren",
        delete: "Löschen",
        shortcuts: "Tastenkürzel",
        hideAiRender: "KI-Render ausblenden",
        renderAi: "Diese Ansicht mit KI rendern",
        hideAssistant: "Assistent ausblenden",
        showAssistant: "Assistent anzeigen",
        export: "Exportieren",
        exportTooltip: "Szene oder ausgewähltes Objekt als Datei herunterladen",
        exportSelectionAs: "Auswahl als {{format}}",
        exportSceneAs: "Szene als {{format}}",
        saveChanges: "Änderungen speichern",
        noUnsavedChanges: "Keine ungespeicherten Änderungen",
        save: "Speichern",
        close: "Editor schließen",
        duplicateSelected: "Ausgewähltes Objekt duplizieren",
        deleteSelected: "Ausgewähltes Objekt löschen",
        keepEditing: "Weiter bearbeiten",
        reload: "Neu laden",
        undo: "Rückgängig",
        undoNamed: "{{label}} rückgängig machen",
        redo: "Wiederholen",
        redoNamed: "{{label}} wiederherstellen",
        renderBlender: "Mit Blender rendern",
        hideBlenderRender: "Blender-Rendering ausblenden",
        render: "Rendern"
      },
      tools: {
        move: "Verschieben",
        rotate: "Drehen",
        scale: "Skalieren"
      },
      space: {
        world: "Welt",
        local: "Lokal",
        worldTooltip: "Weltraum: Das Gizmo folgt den Szenenachsen",
        localTooltip: "Lokaler Raum: Das Gizmo folgt dem Objekt",
        ariaLabel: "Transformationsraum: {{space}}"
      },
      snap: {
        on: "ein",
        off: "aus",
        toggle: "Einrasten umschalten",
        tooltip:
          "Einrasten {{state}}: {{translate}} Einheiten, {{rotate}}°, {{scale}} Skalierung. Strg gedrückt halten, um umzukehren."
      },
      primitives: {
        box: "Würfel",
        sphere: "Kugel",
        plane: "Ebene",
        cylinder: "Zylinder",
        cone: "Kegel",
        torus: "Torus",
        directionalLight: "Gerichtetes Licht",
        pointLight: "Punktlicht",
        spotLight: "Spotlicht",
        empty: "Leeres Objekt",
        figure: "Figur",
        camera: "Kamera"
      },
      loading: {
        saving: "Wird gespeichert…",
        importing: "Modell wird importiert…",
        exporting: "Wird exportiert…",
        loading: "Modell wird geladen …"
      },
      unsavedChanges: "Nicht gespeicherte Änderungen",
      scene: {
        title: "Szene",
        objectCount_one: "{{formattedCount}} Objekt",
        objectCount_other: "{{formattedCount}} Objekte"
      },
      dropModel: "Lege ein Modell ab, um es zur Szene hinzuzufügen",
      externalChange:
        "Dieses Modell wurde außerhalb des Editors geändert. Lade es neu, um die Änderung zu sehen und deine ungespeicherten Bearbeitungen zu verwerfen, oder speichere, um es zu ersetzen.",
      inspector: "Inspektor",
      resizeAiPanel: "KI-Renderbereich skalieren",
      aiDescription:
        "Die aktuelle Ansicht mit einem Bildbearbeitungsmodell in ein fertiges Bild verwandeln",
      resizeAssistant: "3D-Assistent skalieren",
      assistant: "Assistent",
      closeConfirm: {
        title: "Ungespeicherte Änderungen verwerfen?",
        content:
          "Wenn du den Editor jetzt schließt, gehen alle Änderungen seit dem letzten Speichern verloren.",
        discard: "Verwerfen und schließen"
      },
      hints: {
        animationPreview:
          "Animationsvorschau · Gizmo ausgeblendet · Stoppen, um zur Ruhepose zurückzukehren und weiterzubearbeiten",
        snapping:
          "Einrasten bei {{amount}} · Strg loslassen, um frei zu bewegen",
        holdCtrlToSnap: "Strg halten, um einzurasten",
        selected:
          "{{tool}} ({{space}}) · Gizmo ziehen, Strg zum Einrasten halten · F zum Einrahmen · Strg+D zum Duplizieren · Entf zum Löschen",
        navigation:
          "Klicken zum Auswählen · ziehen zum Umsehen · Rechtsziehen zum Verschieben · scrollen zum Zoomen · ? für Tastenkürzel"
      },
      history: {
        add: "{{name}} hinzufügen",
        delete: "{{name}} löschen",
        duplicate: "{{name}} duplizieren",
        import: "{{name}} importieren",
        parent: "{{name}} als übergeordnetes Objekt festlegen",
        transform: "{{verb}} {{name}}"
      },
      resizeBlenderPanel: "Größe des Blender-Render-Bereichs ändern",
      blenderDescription: "Die Szene mit Blender in voller Qualität rendern",
      exportDialog: {
        title: "3D-Modell exportieren",
        what: "Was exportieren",
        scene: "Ganze Szene",
        selection: "Nur Auswahl",
        format: "Format",
        open: "Exportieren…"
      }
    },
    outliner: {
      objectLabel: "{{name}} ({{type}})",
      renameObject: "{{name}} umbenennen",
      hideObject: "Objekt ausblenden",
      showObject: "Objekt anzeigen",
      filterPlaceholder: "Objekte filtern",
      filterLabel: "Szenenobjekte filtern",
      treeLabel: "Szenenobjekte",
      emptyTitle: "Szene ist leer",
      emptyDescription: "Verwende „Hinzufügen“, um ein Objekt zu erstellen.",
      noMatches: "Keine Objekte entsprechen „{{query}}“",
      actions: {
        rename: "Umbenennen",
        duplicate: "Duplizieren",
        focus: "Im Ansichtsfenster fokussieren",
        show: "Anzeigen",
        hide: "Ausblenden",
        moveToRoot: "An Szenenwurzel verschieben",
        delete: "Löschen"
      }
    },
    aiRender: {
      maxReferences: "Verwende bis zu {{count}} Stilreferenzen.",
      errors: {
        upload: "Das Bild konnte nicht hochgeladen werden.",
        notImage: "{{name}} ist kein Bild.",
        capture: "Das Ansichtsfenster konnte nicht aufgenommen werden.",
        render: "Rendern fehlgeschlagen.",
        context: "KI-Rendering der Ansicht im 3D-Editor fehlgeschlagen"
      },
      dropReference: "Lege ein Bild als Stilreferenz ab",
      emptyTitle: "Noch keine Renderings",
      emptyDescription:
        "Richte die Einstellung im Ansichtsfenster ein und rendere sie dann mit einem Bildmodell.",
      renderAlt: "KI-Render: {{caption}}",
      viewCaption: "{{pass}}-Ansicht",
      referenceCount_one: "{{formattedCount}} Stilreferenz",
      referenceCount_other: "{{formattedCount}} Stilreferenzen",
      promptPlaceholder:
        "Beschreibe das fertige Bild, z. B. ein mondbeschienenes Schlafzimmer mit sanftem Kantenlicht",
      promptLabel: "Render-Prompt",
      model: "Modell",
      selectModel: "Bildmodell auswählen",
      sendModel: "Modell senden",
      passView: "{{pass}}-Ansicht",
      passes: {
        shaded: {
          label: "Schattiert",
          hint: "Das Ansichtsfenster so, wie du es siehst, mit seinen Farben und Lichtern"
        },
        depth: {
          label: "Tiefe",
          hint: "Nur der Abstand zur Kamera, damit das Modell alle Oberflächen selbst erfindet"
        },
        normal: {
          label: "Normalen",
          hint: "Nur die Oberflächenrichtung, damit das Modell die Formen beibehält und Materialien erfindet"
        }
      },
      references: "Stilreferenzen",
      uploadReference: "Stilreferenzbild hochladen",
      referenceHint:
        "Lege hier ein Bild ab oder verwende ein Rendering unten, um den Look über mehrere Einstellungen hinweg beizubehalten.",
      referenceAlt: "Stilreferenz {{name}}",
      removeReference: "Referenz entfernen",
      removeReferenceNamed: "Stilreferenz {{name}} entfernen",
      render: "Diese Ansicht rendern",
      rendering: "Ansicht wird gerendert…",
      useRenderReference: "Dieses Rendering als Stilreferenz verwenden",
      modelRequired: "Wähle ein Bildmodell, das Bilder bearbeiten kann.",
      earlierRenders: "Frühere Renderings",
      showRender: "Rendering anzeigen: {{caption}}",
      failed: "Fehlgeschlagen",
      shot: {
        title: "Einstellung",
        frame: "Bildausschnitt",
        aspectViewport: "Ganzer Viewport",
        lens: "Objektiv",
        lensFree: "Frei",
        lensFreeHint: "Freies Objektiv, die eigene Ansicht des Editors",
        lensMm: "{{mm}} mm",
        views: {
          front: "Vorne",
          right: "Seite",
          top: "Oben"
        },
        frameAll: "Alles zeigen",
        save: "Einstellung speichern",
        savedName: "Einstellung {{index}}",
        restore: "Zu {{name}} wechseln"
      }
    },
    blenderRender: {
      emptyTitle: "Noch keine Blender-Renderings",
      emptyDescription:
        "Richte die Einstellung und die Render-Optionen ein und rendere die Szene dann mit Blender.",
      rendering: "Blender rendert die Szene…",
      cancel: "Rendering abbrechen",
      renderAlt: "Blender-Rendering: {{caption}}",
      caption: "{{engine}} · {{width}} × {{height}} · {{samples}} Samples",
      sections: {
        render: "Rendern",
        output: "Ausgabe",
        camera: "Kamera",
        lighting: "Beleuchtung",
        advanced: "Erweitert"
      },
      fields: {
        engine: "Engine",
        samples: "Samples",
        denoise: "Entrauschen",
        width: "Breite",
        height: "Höhe",
        resolutionPercentage: "Skalierung %",
        transparent: "Transparenter Hintergrund",
        backgroundColor: "Hintergrund",
        azimuth: "Azimut",
        elevation: "Elevation",
        fov: "Sichtfeld",
        zoom: "Zoom",
        lighting: "Vorgabe",
        lightIntensity: "Intensität",
        timeout: "Zeitlimit (s)"
      },
      engines: {
        eevee: "EEVEE",
        cycles: "Cycles"
      },
      engineHints: {
        eevee: "Schnell, Echtzeit-Qualität",
        cycles: "Pathtracing, langsamer und realistischer"
      },
      cameras: {
        view: "Diese Ansicht",
        scene: "Szenenkamera",
        orbit: "Orbit"
      },
      cameraHints: {
        view: "Aus der Viewport-Kamera rendern, wie du sie gerade siehst",
        scene: "Aus der ersten Kamera der Szene rendern",
        orbit: "Die ganze Szene aus dem unten eingestellten Winkel einrahmen"
      },
      lighting: {
        studio: "Studio",
        soft: "Weich",
        flat: "Flach"
      },
      lightingHint:
        "Blender nutzt die Vorgabe nur, wenn die Szene keine eigenen Lichter hat.",
      matchView: "Seitenverhältnis der Ansicht",
      formatHint:
        "Renderings werden als PNG-Bilder in deinen Assets gespeichert.",
      render: "Mit Blender rendern",
      requirement:
        "Benötigt Blender 5.2 oder neuer auf dem Rechner, auf dem NodeTool läuft.",
      earlierRenders: "Frühere Renderings",
      showRender: "Rendering anzeigen: {{caption}}",
      failed: "Fehlgeschlagen",
      errors: {
        export: "Die Szene konnte nicht exportiert werden.",
        render: "Das Blender-Rendering ist fehlgeschlagen.",
        context: "Blender-Rendering der Szene im 3D-Editor fehlgeschlagen"
      }
    },
    properties: {
      change: "{{label}} ändern",
      reset: "{{label}} zurücksetzen",
      toggle: "{{label}} umschalten",
      emptyTitle: "Nichts ausgewählt",
      emptyDescription:
        "Klicke auf ein Objekt im Ansichtsfenster oder in der Szenenliste, um es zu untersuchen.",
      editGeometry: "Geometrie bearbeiten",
      name: "Name",
      rename: "Umbenennen",
      transform: "Transformation",
      position: "Position",
      rotation: "Drehung",
      scale: "Skalieren",
      light: "Licht",
      color: "Farbe",
      intensity: "Intensität",
      range: "Bereich",
      decay: "Abklingzeit",
      angle: "Winkel",
      penumbra: "Halbschatten",
      figure: "Figur",
      figureBody: "Körper",
      figureBodies: {
        male: "Mann",
        female: "Frau",
        child: "Kind"
      },
      figurePose: "Pose",
      figurePoses: {
        stand: "Stehen",
        sit: "Sitzen",
        walk: "Gehen",
        run: "Laufen",
        lie: "Liegen"
      },
      figureHeight: "Größe",
      figureLabel: "Bezeichnung",
      figureEntity: "Besetzungs-ID",
      camera: "Kamera",
      cameraFov: "Sichtfeld",
      cameraAspect: "Seitenverhältnis",
      cameraNear: "Nah",
      cameraFar: "Fern",
      geometry: "Geometrie",
      material: "Material",
      slot: "Steckplatz",
      materialSlot: "Material-Steckplatz",
      rendering: "Wird gerendert",
      visible: "Sichtbar",
      castShadow: "Schatten werfen",
      receiveShadow: "Schatten empfangen",
      frustumCull: "Sichtbarkeit außerhalb des Sichtkegels",
      renderOrder: "Renderreihenfolge",
      opacity: "Deckkraft",
      alphaTest: "Alpha-Test",
      side: "Seite",
      sideOptions: {
        front: "Vorderseite",
        back: "Rückseite",
        double: "Beidseitig"
      },
      materialNumbers: {
        metalness: "Metallizität",
        roughness: "Rauheit",
        emissiveIntensity: "Emission",
        ior: "IOR",
        reflectivity: "Reflexionsvermögen",
        specularIntensity: "Spiegelnd",
        clearcoat: "Klarlack",
        clearcoatRoughness: "Klarlackrauheit",
        sheen: "Glanz",
        sheenRoughness: "Glanzrauheit",
        transmission: "Transmission",
        thickness: "Dicke",
        iridescence: "Irideszenz",
        iridescenceIOR: "Irideszenz-IOR",
        dispersion: "Dispersion"
      },
      materialColors: {
        color: "Grundfarbe",
        emissive: "Selbstleuchtend",
        sheenColor: "Glanzfarbe",
        specularColor: "Spiegelnd",
        attenuationColor: "Dämpfungsfarbe"
      },
      materialFlags: {
        transparent: "Transparent",
        wireframe: "Drahtgitter",
        flatShading: "Flache Schattierung",
        vertexColors: "Vertexfarben",
        depthTest: "Tiefentest",
        depthWrite: "Tiefenschreiben"
      },
      geometryParams: {
        width: "Breite",
        height: "Höhe",
        depth: "Tiefe",
        widthSegments: "Breitensegmente",
        heightSegments: "Höhensegmente",
        depthSegments: "Tiefensegmente",
        radius: "Radius",
        phiStart: "Phi-Start",
        phiLength: "Phi-Länge",
        thetaStart: "Theta-Start",
        thetaLength: "Theta-Länge",
        radiusTop: "Oberer Radius",
        radiusBottom: "Unterer Radius",
        radialSegments: "Radiale Segmente",
        tubularSegments: "Rohrsegmente",
        tube: "Rohr",
        arc: "Bogen"
      }
    }
  },
  common: {
    cancel: "Abbrechen"
  },
  transformWithWorkflow: {
    open: "Mit Workflow umwandeln…",
    sceneName: "3D-Szene"
  },
  "i18n-next51": {
    model3d: {
      assetNotLoaded: "Asset ist nicht geladen.",
      saved: "{{name}} gespeichert.",
      model: "3D-Modell",
      asset: "3D-Asset"
    }
  },
  "i18n-next38": {
    animation: {
      preview: "Animationsvorschau",
      pause: "Animation pausieren",
      play: "Animation abspielen",
      stop: "Stoppen und zur Ruhepose zurückkehren",
      clip: "Clip",
      clipNumber_one: "Clip {{count}}",
      clipNumber_other: "Clip {{count}}",
      defaultName: "Animation",
      time: "Animationszeit",
      duration: "{{current}} / {{duration}} s"
    },
    contextMenu: {
      duplicate: "Duplizieren",
      frameSelection: "Auswahl ins Bild setzen",
      hide: "Ausblenden",
      delete: "Löschen"
    },
    lightGizmo: {
      select: "{{name}} auswählen"
    },
    shortcuts: {
      title: "Tastenkürzel des 3D-Editors",
      groups: {
        General: "Allgemein",
        Transform: "Transformation",
        Selection: "Auswahl",
        View: "Anzeigen"
      },
      actions: {
        undo: "Rückgängig",
        redo: "Wiederholen",
        save: "Speichern",
        showShortcuts: "Tastenkürzel",
        translate: "Verschieben-Werkzeug",
        rotate: "Drehen-Werkzeug",
        scale: "Skalieren-Werkzeug",
        toggleSpace: "Lokalen / Welt-Raum umschalten",
        toggleSnap:
          "Einrasten umschalten (Strg gedrückt halten, um umzukehren)",
        duplicate: "Duplizieren",
        delete: "Löschen",
        deselect: "Auswahl aufheben",
        hide: "Auswahl ausblenden / einblenden",
        unhideAll: "Alle anzeigen",
        focusSelection: "Auswahl ins Bild setzen",
        frameAll: "Alles einrahmen",
        viewFront: "Vorderansicht",
        viewBack: "Rückansicht",
        viewRight: "Ansicht von rechts",
        viewLeft: "Ansicht von links",
        viewTop: "Draufsicht",
        viewBottom: "Ansicht von unten",
        toggleGrid: "Raster umschalten",
        toggleWireframe: "Drahtgitter-Überlagerung umschalten"
      },
      orbitPanZoom: "Umlaufen / schwenken / zoomen",
      orbitPanZoomHint: "Ziehen mit linker / rechter Maustaste, Mausrad",
      scrubValue: "Wert verschieben",
      scrubValueHint: "X- / Y- / Z-Beschriftung ziehen"
    },
    statusBar: {
      noSelection: "Keine Auswahl",
      sceneStatistics: "Szenenstatistik",
      stats:
        "Objekte {{objects}}  ·  Meshes {{meshes}}  ·  Lichter {{lights}}  ·  Vertices {{vertices}}  ·  Dreiecke {{triangles}}"
    },
    viewport: {
      front: "Vorderseite",
      back: "Zurück",
      right: "Rechts",
      left: "Links",
      top: "Oben",
      bottom: "Unten",
      view: "Kamera",
      cameraViews: "Kameraansichten",
      frameAll: "Alles einrahmen",
      frameAllObjects: "Alle Objekte einrahmen",
      frameSelection: "Auswahl ins Bild setzen",
      grid: "Raster",
      wireframeOverlay: "Drahtgitter-Überlagerung",
      lightIcons: "Lichtsymbole"
    }
  }
};
