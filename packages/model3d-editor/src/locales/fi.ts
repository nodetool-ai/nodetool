export default {
  "i18n-cont-model-editor-11": {
    modelEditor: {
      title: "3D-malli",
      errors: {
        captureNotReady: "3D-näkymä ei ole vielä valmis kaappaukseen.",
        loadUnsupported:
          "3D-mallin lataus epäonnistui. Vain .glb- ja .gltf-tiedostoja tuetaan.",
        readModel: "Mallia ei voitu lukea.",
        chooseModelFile: "Valitse {{formats}}-tiedosto lisättäväksi näkymään.",
        notModelFile: "{{name}} ei ole {{formats}}-malli.",
        exportModel: "Mallia ei voitu viedä.",
        exportContext: "3D-mallia ei voitu viedä 3D-editorista.",
        loadContext: "3D-mallia ei voitu ladata 3D-editoriin.",
        saveContext: "3D-mallia ei voitu tallentaa 3D-editorista.",
        importFailed: "Tuonti epäonnistui: {{error}}",
        exportFailed: "Vienti epäonnistui: {{error}}",
        saveFailed: "Tallennus epäonnistui: {{error}}",
        openTitle: "Tätä mallia ei voitu avata"
      },
      actions: {
        show: "Näytä",
        hide: "Piilota",
        rename: "Nimeä uudelleen",
        showAll: "Näytä kaikki",
        add: "Lisää",
        addTooltip: "Lisää objekti näkymän keskelle",
        importModel: "Tuo malli…",
        importModelFile: "Tuo mallitiedosto",
        duplicate: "Monista",
        delete: "Poista",
        shortcuts: "Pikanäppäimet",
        hideAiRender: "Piilota tekoälyrenderöinti",
        renderAi: "Renderöi tämä näkymä tekoälyllä",
        hideAssistant: "Piilota avustaja",
        showAssistant: "Näytä avustaja",
        export: "Vie",
        exportTooltip: "Lataa näkymä tai valittu objekti tiedostona",
        exportSelectionAs: "Valinta muodossa {{format}}",
        exportSceneAs: "Näkymä muodossa {{format}}",
        saveChanges: "Tallenna muutokset",
        noUnsavedChanges: "Ei tallentamattomia muutoksia",
        save: "Tallenna",
        close: "Sulje editori",
        duplicateSelected: "Monista valittu objekti",
        deleteSelected: "Poista valittu objekti",
        keepEditing: "Jatka muokkaamista",
        reload: "Lataa uudelleen",
        undo: "Kumoa",
        undoNamed: "Kumoa {{label}}",
        redo: "Tee uudelleen",
        redoNamed: "Tee uudelleen {{label}}",
        renderBlender: "Renderöi Blenderillä",
        hideBlenderRender: "Piilota Blender-renderöinti",
        render: "Renderöi"
      },
      tools: {
        move: "Siirrä",
        rotate: "Kierrä",
        scale: "Skaalaa"
      },
      space: {
        world: "Maailma",
        local: "Paikallinen",
        worldTooltip:
          "Maailmakoordinaatisto: muunnoskahva seuraa näkymän akseleita",
        localTooltip:
          "Paikallinen koordinaatisto: muunnoskahva seuraa objektia",
        ariaLabel: "Muunnoksen koordinaatisto: {{space}}"
      },
      snap: {
        on: "päällä",
        off: "pois",
        toggle: "Kytke kohdistus päälle tai pois",
        tooltip:
          "Kohdistus {{state}}: {{translate}} yksikköä, {{rotate}}°, skaala {{scale}}. Pidä Ctrl painettuna kääntääksesi."
      },
      primitives: {
        box: "Laatikko",
        sphere: "Pallo",
        plane: "Taso",
        cylinder: "Sylinteri",
        cone: "Kartio",
        torus: "Torus",
        directionalLight: "Suuntavalo",
        pointLight: "Pistevalo",
        spotLight: "Kohdevalo",
        empty: "Tyhjä objekti",
        figure: "Hahmo",
        camera: "Kamera"
      },
      loading: {
        saving: "Tallennetaan…",
        importing: "Tuodaan mallia…",
        exporting: "Viedään…",
        loading: "Ladataan mallia…"
      },
      unsavedChanges: "Tallentamattomia muutoksia",
      scene: {
        title: "Näkymä",
        objectCount_one: "{{formattedCount}} objekti",
        objectCount_other: "{{formattedCount}} objektia"
      },
      dropModel: "Pudota malli lisätäksesi sen näkymään",
      externalChange:
        "Tätä mallia on muutettu editorin ulkopuolella. Lataa uudelleen nähdäksesi muutoksen ja menettääksesi tallentamattomat muokkauksesi, tai tallenna korvataksesi sen.",
      inspector: "Tarkastelija",
      resizeAiPanel: "Muuta tekoälyrenderöintipaneelin kokoa",
      aiDescription:
        "Muuta nykyinen näkymä valmiiksi kuvaksi kuvanmuokkausmallilla",
      resizeAssistant: "Muuta 3D-avustajan kokoa",
      assistant: "Avustaja",
      closeConfirm: {
        title: "Hylätäänkö tallentamattomat muutokset?",
        content:
          "Editorin sulkeminen nyt hylkää viimeisen tallennuksen jälkeen tehdyt muutokset.",
        discard: "Hylkää ja sulje"
      },
      hints: {
        animationPreview:
          "Animaation esikatselu · muunnoskahva on piilotettu · pysäytä palataksesi lepoasentoon ja muokataksesi",
        snapping:
          "Kohdistetaan arvoon {{amount}} · vapauta Ctrl siirtääksesi vapaasti",
        holdCtrlToSnap: "Pidä Ctrl painettuna kohdistaaksesi",
        selected:
          "{{tool}} ({{space}}) · vedä muunnoskahvaa, pidä Ctrl painettuna kohdistaaksesi · F rajaa · Ctrl+D monistaa · Del poistaa",
        navigation:
          "Valitse napsauttamalla · kierrä vetämällä · panoroi oikealla vedolla · zoomaa vierittämällä · paina ? nähdäksesi pikanäppäimet"
      },
      history: {
        add: "Lisää {{name}}",
        delete: "Poista {{name}}",
        duplicate: "Monista {{name}}",
        import: "Tuo {{name}}",
        parent: "Aseta isäntä: {{name}}",
        transform: "{{verb}} {{name}}"
      },
      resizeBlenderPanel: "Muuta Blender-renderöintipaneelin kokoa",
      blenderDescription: "Renderöi näkymä Blenderillä täydellä laadulla",
      exportDialog: {
        title: "Vie 3D-malli",
        what: "Mitä viedään",
        scene: "Koko näkymä",
        selection: "Vain valinta",
        format: "Muoto",
        open: "Vie…"
      }
    },
    outliner: {
      objectLabel: "{{name}} ({{type}})",
      renameObject: "Nimeä {{name}} uudelleen",
      hideObject: "Piilota objekti",
      showObject: "Näytä objekti",
      filterPlaceholder: "Suodata objekteja",
      filterLabel: "Suodata näkymän objekteja",
      treeLabel: "Näkymän objektit",
      emptyTitle: "Näkymä on tyhjä",
      emptyDescription: "Luo objekti Lisää-toiminnolla.",
      noMatches: "Mikään objekti ei vastaa hakua ”{{query}}”",
      actions: {
        rename: "Nimeä uudelleen",
        duplicate: "Monista",
        focus: "Kohdista näkymässä",
        show: "Näytä",
        hide: "Piilota",
        moveToRoot: "Siirrä näkymän juureen",
        delete: "Poista"
      }
    },
    aiRender: {
      maxReferences: "Käytä enintään {{count}} tyyliviitettä.",
      errors: {
        upload: "Kuvaa ei voitu ladata palvelimelle.",
        notImage: "{{name}} ei ole kuva.",
        capture: "Näkymää ei voitu kaapata.",
        render: "Renderöinti epäonnistui.",
        context: "3D-editorin näkymän tekoälyrenderöinti epäonnistui"
      },
      dropReference: "Pudota kuva tyyliviitteeksi",
      emptyTitle: "Ei vielä renderöintejä",
      emptyDescription:
        "Rajaa otos näkymässä ja renderöi se sitten kuvamallilla.",
      renderAlt: "Tekoälyrenderöinti: {{caption}}",
      viewCaption: "{{pass}}-näkymä",
      referenceCount_one: "{{formattedCount}} tyyliviite",
      referenceCount_other: "{{formattedCount}} tyyliviitettä",
      promptPlaceholder:
        "Kuvaile valmis kuva, esim. kuunvalaisema makuuhuone pehmeällä reunavalolla",
      promptLabel: "Renderöintikehote",
      model: "Malli",
      selectModel: "Valitse kuvamalli",
      sendModel: "Lähetä malli",
      passView: "{{pass}}-näkymä",
      passes: {
        shaded: {
          label: "Varjostettu",
          hint: "Näkymä sellaisena kuin näet sen, väreineen ja valoineen"
        },
        depth: {
          label: "Syvyys",
          hint: "Vain etäisyys kamerasta, joten malli keksii jokaisen pinnan"
        },
        normal: {
          label: "Normaalit",
          hint: "Vain pinnan suunta, joten malli säilyttää muodot ja keksii materiaalit"
        }
      },
      references: "Tyyliviitteet",
      uploadReference: "Lataa tyyliviitekuva",
      referenceHint:
        "Pudota kuva tähän tai käytä alla olevaa renderöintiä säilyttääksesi ilmeen otosten välillä.",
      referenceAlt: "Tyyliviite {{name}}",
      removeReference: "Poista viite",
      removeReferenceNamed: "Poista tyyliviite {{name}}",
      render: "Renderöi tämä näkymä",
      rendering: "Renderöidään tätä näkymää…",
      useRenderReference: "Käytä tätä renderöintiä tyyliviitteenä",
      modelRequired: "Valitse kuvamalli, joka osaa muokata kuvia.",
      earlierRenders: "Aiemmat renderöinnit",
      showRender: "Näytä renderöinti: {{caption}}",
      failed: "Epäonnistui",
      shot: {
        title: "Otos",
        frame: "Rajaus",
        aspectViewport: "Koko näkymä",
        lens: "Objektiivi",
        lensFree: "Vapaa",
        lensFreeHint: "Vapaa objektiivi, editorin oma näkymä",
        lensMm: "{{mm}} mm",
        views: {
          front: "Edestä",
          right: "Sivulta",
          top: "Ylhäältä"
        },
        frameAll: "Rajaa kaikki",
        save: "Tallenna otos",
        savedName: "Otos {{index}}",
        restore: "Siirry kohteeseen {{name}}"
      }
    },
    blenderRender: {
      emptyTitle: "Ei vielä Blender-renderöintejä",
      emptyDescription:
        "Määritä otos ja renderöintiasetukset ja renderöi sitten näkymä Blenderillä.",
      rendering: "Blender renderöi näkymää…",
      cancel: "Peruuta renderöinti",
      renderAlt: "Blender-renderöinti: {{caption}}",
      caption: "{{engine}} · {{width}} × {{height}} · {{samples}} näytettä",
      sections: {
        render: "Renderöinti",
        output: "Tuloste",
        camera: "Kamera",
        lighting: "Valaistus",
        advanced: "Lisäasetukset"
      },
      fields: {
        engine: "Moottori",
        samples: "Näytteet",
        denoise: "Kohinanpoisto",
        width: "Leveys",
        height: "Korkeus",
        resolutionPercentage: "Skaala %",
        transparent: "Läpinäkyvä tausta",
        backgroundColor: "Tausta",
        azimuth: "Atsimuutti",
        elevation: "Korotus",
        fov: "Näkökenttä",
        zoom: "Zoomaus",
        lighting: "Esiasetus",
        lightIntensity: "Voimakkuus",
        timeout: "Aikakatkaisu (s)"
      },
      engines: {
        eevee: "EEVEE",
        cycles: "Cycles"
      },
      engineHints: {
        eevee: "Nopea, reaaliaikainen laatu",
        cycles: "Säteenseuranta, hitaampi ja realistisempi"
      },
      cameras: {
        view: "Tämä näkymä",
        scene: "Näkymän kamera",
        orbit: "Kiertorata"
      },
      cameraHints: {
        view: "Renderöi näkymän kamerasta sellaisena kuin näet sen nyt",
        scene: "Renderöi näkymän ensimmäisestä kamerasta",
        orbit: "Rajaa koko näkymä alla asetetusta kulmasta"
      },
      lighting: {
        studio: "Studio",
        soft: "Pehmeä",
        flat: "Tasainen"
      },
      lightingHint:
        "Blender käyttää esiasetusta vain, jos näkymässä ei ole omia valoja.",
      matchView: "Sovita näkymän kuvasuhteeseen",
      formatHint: "Renderöinnit tallennetaan PNG-kuvina aineistoihisi.",
      render: "Renderöi Blenderillä",
      requirement:
        "Vaatii Blender 5.2:n tai uudemman koneella, jolla NodeTool toimii.",
      earlierRenders: "Aiemmat renderöinnit",
      showRender: "Näytä renderöinti: {{caption}}",
      failed: "Epäonnistui",
      errors: {
        export: "Näkymää ei voitu viedä.",
        render: "Blender-renderöinti epäonnistui.",
        context: "3D-editorin näkymän Blender-renderöinti epäonnistui"
      }
    },
    properties: {
      change: "Muuta: {{label}}",
      reset: "Palauta: {{label}}",
      toggle: "Vaihda: {{label}}",
      emptyTitle: "Mitään ei ole valittu",
      emptyDescription:
        "Napsauta objektia näkymässä tai näkymäluettelossa tarkastellaksesi sitä.",
      editGeometry: "Muokkaa geometriaa",
      name: "Nimi",
      rename: "Nimeä uudelleen",
      transform: "Muunnos",
      position: "Sijainti",
      rotation: "Kierto",
      scale: "Skaala",
      light: "Valo",
      color: "Väri",
      intensity: "Voimakkuus",
      range: "Kantama",
      decay: "Vaimeneminen",
      angle: "Kulma",
      penumbra: "Puolivarjo",
      figure: "Hahmo",
      figureBody: "Vartalo",
      figureBodies: {
        male: "Mies",
        female: "Nainen",
        child: "Lapsi"
      },
      figurePose: "Asento",
      figurePoses: {
        stand: "Seisoo",
        sit: "Istuu",
        walk: "Kävelee",
        run: "Juoksee",
        lie: "Makaa"
      },
      figureHeight: "Pituus",
      figureLabel: "Nimiö",
      figureEntity: "Roolihahmon tunnus",
      camera: "Kamera",
      cameraFov: "Näkökenttä",
      cameraAspect: "Kuvasuhde",
      cameraNear: "Lähi",
      cameraFar: "Kauko",
      geometry: "Geometria",
      material: "Materiaali",
      slot: "Paikka",
      materialSlot: "Materiaalipaikka",
      rendering: "Renderöinti",
      visible: "Näkyvä",
      castShadow: "Luo varjon",
      receiveShadow: "Vastaanottaa varjon",
      frustumCull: "Näkökartion karsinta",
      renderOrder: "Renderöintijärjestys",
      opacity: "Peittävyys",
      alphaTest: "Alfatesti",
      side: "Puoli",
      sideOptions: {
        front: "Etupuoli",
        back: "Takapuoli",
        double: "Molemmat"
      },
      materialNumbers: {
        metalness: "Metallisuus",
        roughness: "Karheus",
        emissiveIntensity: "Hehku",
        ior: "Taitekerroin",
        reflectivity: "Heijastavuus",
        specularIntensity: "Kiilto",
        clearcoat: "Lakkapinta",
        clearcoatRoughness: "Lakkapinnan karheus",
        sheen: "Kiilto (sheen)",
        sheenRoughness: "Sheen-karheus",
        transmission: "Läpäisy",
        thickness: "Paksuus",
        iridescence: "Irisointi",
        iridescenceIOR: "Irisoinnin taitekerroin",
        dispersion: "Dispersio"
      },
      materialColors: {
        color: "Perusväri",
        emissive: "Hehkuva",
        sheenColor: "Sheen-väri",
        specularColor: "Kiilto",
        attenuationColor: "Vaimennusväri"
      },
      materialFlags: {
        transparent: "Läpinäkyvä",
        wireframe: "Rautalanka",
        flatShading: "Tasainen varjostus",
        vertexColors: "Kärkipistevärit",
        depthTest: "Syvyystesti",
        depthWrite: "Syvyyskirjoitus"
      },
      geometryParams: {
        width: "Leveys",
        height: "Korkeus",
        depth: "Syvyys",
        widthSegments: "Leveyssegmentit",
        heightSegments: "Korkeussegmentit",
        depthSegments: "Syvyyssegmentit",
        radius: "Säde",
        phiStart: "Phi-alku",
        phiLength: "Phi-pituus",
        thetaStart: "Theta-alku",
        thetaLength: "Theta-pituus",
        radiusTop: "Yläsäde",
        radiusBottom: "Alasäde",
        radialSegments: "Säteittäiset segmentit",
        tubularSegments: "Putkisegmentit",
        tube: "Putki",
        arc: "Kaari"
      }
    }
  },
  common: {
    cancel: "Peruuta"
  },
  transformWithWorkflow: {
    open: "Muunna työnkululla…",
    sceneName: "3D-kohtaus"
  },
  "i18n-next51": {
    model3d: {
      assetNotLoaded: "Aineistoa ei ole ladattu.",
      saved: "{{name}} tallennettu.",
      model: "3D-malli",
      asset: "3D-aineisto"
    }
  },
  "i18n-next38": {
    animation: {
      preview: "Animaation esikatselu",
      pause: "Keskeytä animaatio",
      play: "Toista animaatio",
      stop: "Pysäytä ja palaa lepoasentoon",
      clip: "Leike",
      clipNumber_one: "Leike {{count}}",
      clipNumber_other: "Leike {{count}}",
      defaultName: "Animaatio",
      time: "Animaation aika",
      duration: "{{current}} / {{duration}} s"
    },
    contextMenu: {
      duplicate: "Monista",
      frameSelection: "Rajaa valinta näkymään",
      hide: "Piilota",
      delete: "Poista"
    },
    lightGizmo: {
      select: "Valitse {{name}}"
    },
    shortcuts: {
      title: "3D-editorin pikanäppäimet",
      groups: {
        General: "Yleiset",
        Transform: "Muunnos",
        Selection: "Valinta",
        View: "Näkymä"
      },
      actions: {
        undo: "Kumoa",
        redo: "Tee uudelleen",
        save: "Tallenna",
        showShortcuts: "Pikanäppäimet",
        translate: "Siirtotyökalu",
        rotate: "Kiertotyökalu",
        scale: "Skaalaustyökalu",
        toggleSpace: "Vaihda paikallinen / maailma-avaruus",
        toggleSnap: "Kohdistus päälle/pois (pidä Ctrl painettuna kääntääksesi)",
        duplicate: "Monista",
        delete: "Poista",
        deselect: "Poista valinta",
        hide: "Piilota / näytä valitut",
        unhideAll: "Näytä kaikki",
        focusSelection: "Rajaa valinta näkymään",
        frameAll: "Rajaa kaikki näkymään",
        viewFront: "Etunäkymä",
        viewBack: "Takanäkymä",
        viewRight: "Oikea näkymä",
        viewLeft: "Vasen näkymä",
        viewTop: "Yläkuva",
        viewBottom: "Alakuva",
        toggleGrid: "Ruudukko päälle/pois",
        toggleWireframe: "Rautalankapeite päälle/pois"
      },
      orbitPanZoom: "Kierrä / panoroi / zoomaa",
      orbitPanZoomHint: "Vasen / oikea veto, rulla",
      scrubValue: "Säädä arvoa vetämällä",
      scrubValueHint: "Vedä X / Y / Z -nimiötä"
    },
    statusBar: {
      noSelection: "Ei valintaa",
      sceneStatistics: "Näkymän tilastot",
      stats:
        "Objektit {{objects}}  ·  Verkot {{meshes}}  ·  Valot {{lights}}  ·  Kärjet {{vertices}}  ·  Kolmiot {{triangles}}"
    },
    viewport: {
      front: "Edestä",
      back: "Takaa",
      right: "Oikealta",
      left: "Vasemmalta",
      top: "Ylhäältä",
      bottom: "Alhaalta",
      view: "Kamera",
      cameraViews: "Kameranäkymät",
      frameAll: "Rajaa kaikki",
      frameAllObjects: "Rajaa kaikki objektit näkymään",
      frameSelection: "Rajaa valinta",
      grid: "Ruudukko",
      wireframeOverlay: "Rautalankapeite",
      lightIcons: "Valokuvakkeet"
    }
  }
};
