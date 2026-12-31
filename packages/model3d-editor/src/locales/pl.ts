export default {
  "i18n-cont-model-editor-11": {
    modelEditor: {
      title: "Model 3D",
      errors: {
        captureNotReady:
          "Rzutnia 3D nie jest jeszcze gotowa do przechwytywania.",
        loadUnsupported:
          "Nie udało się załadować modelu 3D. Obsługiwane są tylko pliki .glb i .gltf.",
        readModel: "Nie można odczytać modelu.",
        chooseModelFile:
          "Wybierz plik {{formats}}, który chcesz dodać do sceny.",
        notModelFile: "{{name}} nie jest modelem {{formats}}.",
        exportModel: "Nie można wyeksportować modelu.",
        exportContext: "Nie można wyeksportować modelu 3D z edytora 3D.",
        loadContext: "Nie można załadować modelu 3D do edytora 3D.",
        saveContext: "Nie można zapisać modelu 3D z edytora 3D.",
        importFailed: "Import nie powiódł się: {{error}}",
        exportFailed: "Eksport nie powiódł się: {{error}}",
        saveFailed: "Zapis nie powiódł się: {{error}}",
        openTitle: "Nie można otworzyć tego modelu"
      },
      actions: {
        show: "Pokaż",
        hide: "Ukryj",
        rename: "Zmień nazwę",
        showAll: "Pokaż wszystko",
        add: "Dodaj",
        addTooltip: "Dodaj obiekt na środku widoku",
        importModel: "Importuj model…",
        importModelFile: "Importuj plik modelu",
        duplicate: "Duplikat",
        delete: "Usuń",
        shortcuts: "Skróty klawiaturowe",
        hideAiRender: "Ukryj renderowanie AI",
        renderAi: "Wyrenderuj ten widok za pomocą sztucznej inteligencji",
        hideAssistant: "Ukryj asystenta",
        showAssistant: "Pokaż asystenta",
        export: "Eksportuj",
        exportTooltip: "Pobierz scenę lub wybrany obiekt w postaci pliku",
        exportSelectionAs: "Wybór jako {{format}}",
        exportSceneAs: "Scena jako {{format}}",
        saveChanges: "Zapisz zmiany",
        noUnsavedChanges: "Brak niezapisanych zmian",
        save: "Zapisz",
        close: "Zamknij edytor",
        duplicateSelected: "Powiel wybrany obiekt",
        deleteSelected: "Usuń wybrany obiekt",
        keepEditing: "Edytuj dalej",
        reload: "Załaduj ponownie",
        undo: "Cofnij",
        undoNamed: "Cofnij {{label}}",
        redo: "Powtórz",
        redoNamed: "Wykonaj ponownie {{label}}",
        renderBlender: "Renderuj za pomocą Blendera",
        hideBlenderRender: "Ukryj render Blendera",
        render: "Renderuj"
      },
      tools: {
        move: "Rusz się",
        rotate: "Obróć",
        scale: "Skala"
      },
      space: {
        world: "Świat",
        local: "Lokalny",
        worldTooltip: "Przestrzeń świata: gadżet podąża za osiami sceny",
        localTooltip: "Przestrzeń lokalna: gadżet podąża za obiektem",
        ariaLabel: "Przekształć przestrzeń: {{space}}"
      },
      snap: {
        on: "na",
        off: "wyłączone",
        toggle: "Przełącz przyciąganie",
        tooltip:
          "Przyciąganie {{state}}: {{translate}} jednostki, {{rotate}}°, {{scale}} skala. Przytrzymaj klawisz Ctrl, aby odwrócić."
      },
      primitives: {
        box: "Pudełko",
        sphere: "Kula",
        plane: "Samolot",
        cylinder: "Cylinder",
        cone: "Stożek",
        torus: "Torus",
        directionalLight: "Światło kierunkowe",
        pointLight: "Światło punktowe",
        spotLight: "Światło punktowe",
        empty: "Pusty obiekt",
        figure: "Postać",
        camera: "Kamera"
      },
      loading: {
        saving: "Zapisuję…",
        importing: "Importuję model…",
        exporting: "Eksportuję…",
        loading: "Ładowanie modelu…"
      },
      unsavedChanges: "Niezapisane zmiany",
      scene: {
        title: "Scena",
        objectCount_one: "Obiekt {{formattedCount}}",
        objectCount_other: "{{formattedCount}} obiekty",
        objectCount_few: "{{formattedCount}} obiekty",
        objectCount_many: "{{formattedCount}} obiekty"
      },
      dropModel: "Upuść model, aby dodać go do sceny",
      externalChange:
        "Model ten zmienił się poza edytorem. Załaduj ponownie, aby zobaczyć zmianę i utracić niezapisane zmiany, lub zapisz, aby je zastąpić.",
      inspector: "Inspektor",
      resizeAiPanel: "Zmień rozmiar panelu renderowania AI",
      aiDescription:
        "Zamień bieżący widok w gotowy obraz za pomocą modelu do edycji obrazu",
      resizeAssistant: "Zmień rozmiar asystenta 3D",
      assistant: "Asystent",
      closeConfirm: {
        title: "Odrzucić niezapisane zmiany?",
        content:
          "Zamknięcie edytora teraz odrzuci zmiany wprowadzone od ostatniego zapisu.",
        discard: "Wyrzuć i zamknij"
      },
      hints: {
        animationPreview:
          "Podgląd animacji · gadżet jest ukryty · zatrzymaj się, aby powrócić do pozycji spoczynkowej i edytować",
        snapping:
          "Przyciąganie do {{amount}} · Zwolnij klawisz Ctrl, aby swobodnie się poruszać",
        holdCtrlToSnap: "Przytrzymaj klawisz Ctrl, aby przyciągnąć",
        selected:
          "{{tool}} ({{space}}) · przeciągnij metauchwyt, przytrzymaj Ctrl, aby przyciągnąć · F, aby wykadrować · Ctrl+D, aby powielić · Del, aby usunąć",
        navigation:
          "Kliknij, aby wybrać · przeciągnij na orbitę · przeciągnij prawym przyciskiem myszy, aby przesunąć · przewiń, aby powiększyć · naciśnij ? na skróty"
      },
      history: {
        add: "Dodaj {{name}}",
        delete: "Usuń {{name}}",
        duplicate: "Duplikat {{name}}",
        import: "Importuj {{name}}",
        parent: "Rodzic {{name}}",
        transform: "{{verb}} {{name}}"
      },
      resizeBlenderPanel: "Zmień rozmiar panelu renderowania Blendera",
      blenderDescription: "Renderuj scenę za pomocą Blendera w pełnej jakości",
      exportDialog: {
        title: "Eksportuj model 3D",
        what: "Co wyeksportować",
        scene: "Cała scena",
        selection: "Tylko zaznaczenie",
        format: "Format",
        open: "Eksportuj…"
      }
    },
    outliner: {
      objectLabel: "{{name}} ({{type}})",
      renameObject: "Zmień nazwę {{name}}",
      hideObject: "Ukryj obiekt",
      showObject: "Pokaż obiekt",
      filterPlaceholder: "Filtruj obiekty",
      filterLabel: "Filtruj obiekty sceny",
      treeLabel: "Obiekty sceny",
      emptyTitle: "Scena jest pusta",
      emptyDescription: "Użyj opcji Dodaj, aby utworzyć obiekt.",
      noMatches: "Żaden obiekt nie pasuje do „{{query}}”",
      actions: {
        rename: "Zmień nazwę",
        duplicate: "Duplikat",
        focus: "Skup się w rzutni",
        show: "Pokaż",
        hide: "Ukryj",
        moveToRoot: "Przejdź do katalogu głównego sceny",
        delete: "Usuń"
      }
    },
    aiRender: {
      maxReferences: "Użyj maksymalnie odniesień w stylu {{count}}.",
      errors: {
        upload: "Nie można przesłać obrazu.",
        notImage: "{{name}} nie jest obrazem.",
        capture: "Nie udało się przechwycić rzutni.",
        render: "Renderowanie nie powiodło się.",
        context: "Renderowanie AI widoku edytora 3D nie powiodło się"
      },
      dropReference: "Upuść obraz jako odniesienie do stylu",
      emptyTitle: "Nie ma jeszcze renderów",
      emptyDescription:
        "Wykadruj ujęcie w rzutni, a następnie wyrenderuj je za pomocą modelu obrazu.",
      renderAlt: "Renderowanie AI: {{caption}}",
      viewCaption: "Widok {{pass}}",
      referenceCount_one: "Odniesienie do stylu {{formattedCount}}",
      referenceCount_other: "Odniesienia do stylu {{formattedCount}}",
      promptPlaceholder:
        "Opisz gotowy obraz, np. sypialnia oświetlona księżycem i delikatnym oświetleniem krawędziowym",
      promptLabel: "Wyświetl monit o renderowanie",
      model: "Modelka",
      selectModel: "Wybierz model obrazu",
      sendModel: "Wyślij model",
      passView: "Widok {{pass}}",
      passes: {
        shaded: {
          label: "Zacieniony",
          hint: "Widoczny widok, z jego kolorami i światłami"
        },
        depth: {
          label: "Głębokość",
          hint: "Tylko odległość od aparatu, więc modelka wymyśla każdą powierzchnię"
        },
        normal: {
          label: "Normalni",
          hint: "Tylko kierunek powierzchni, więc model zachowuje kształty i wymyśla materiały"
        }
      },
      references: "Odniesienia stylistyczne",
      uploadReference: "Prześlij obraz referencyjny stylu",
      referenceHint:
        "Upuść obraz tutaj lub użyj renderu poniżej, aby móc przeglądać ujęcia.",
      referenceAlt: "Odniesienie do stylu {{name}}",
      removeReference: "Usuń odniesienie",
      removeReferenceNamed: "Usuń odniesienie do stylu {{name}}",
      render: "Renderuj ten widok",
      rendering: "Renderowanie tego widoku…",
      useRenderReference: "Użyj tego renderowania jako odniesienia do stylu",
      modelRequired:
        "Wybierz model obrazu, który umożliwia edytowanie obrazów.",
      earlierRenders: "Wcześniejsze rendery",
      showRender: "Pokaż renderowanie: {{caption}}",
      failed: "Nie udało się",
      shot: {
        title: "Strzał",
        frame: "Rama",
        aspectViewport: "Cała rzutnia",
        lens: "Obiektyw",
        lensFree: "Bezpłatny",
        lensFreeHint: "Wolny obiektyw, opinia redaktora",
        lensMm: "{{mm}} mm",
        views: {
          front: "Przód",
          right: "Strona",
          top: "Góra"
        },
        frameAll: "Opraw wszystko",
        save: "Zapisz strzał",
        savedName: "Strzał {{index}}",
        restore: "Przejdź do {{name}}"
      },
      referenceCount_few: "Odniesienia do stylu {{formattedCount}}",
      referenceCount_many: "Odniesienia do stylu {{formattedCount}}"
    },
    blenderRender: {
      emptyTitle: "Nie ma jeszcze renderów Blendera",
      emptyDescription:
        "Skonfiguruj ujęcie i ustawienia renderowania, a następnie wyrenderuj scenę za pomocą Blendera.",
      rendering: "Blender renderuje scenę…",
      cancel: "Anuluj renderowanie",
      renderAlt: "Renderowanie blendera: {{caption}}",
      caption: "{{engine}} · {{width}} × {{height}} · {{samples}} próbki",
      sections: {
        render: "Renderuj",
        output: "Wyjście",
        camera: "Kamera",
        lighting: "Oświetlenie",
        advanced: "Zaawansowane"
      },
      fields: {
        engine: "Silnik",
        samples: "Próbki",
        denoise: "Odszumić",
        width: "Szerokość",
        height: "Wysokość",
        resolutionPercentage: "Skala%",
        transparent: "Przezroczyste tło",
        backgroundColor: "Tło",
        azimuth: "Azymut",
        elevation: "Elewacja",
        fov: "Pole widzenia",
        zoom: "Powiększ",
        lighting: "Wstępnie ustawione",
        lightIntensity: "Intensywność",
        timeout: "Limit czasu (y)"
      },
      engines: {
        eevee: "EEVEE",
        cycles: "Cykle"
      },
      engineHints: {
        eevee: "Szybka jakość w czasie rzeczywistym",
        cycles: "Ścieżka śledzona, wolniejsza i bardziej realistyczna"
      },
      cameras: {
        view: "Ten widok",
        scene: "Kamera sceniczna",
        orbit: "Orbita"
      },
      cameraHints: {
        view: "Renderuj z kamery w rzutni tak, jak widzisz to teraz",
        scene: "Renderuj z pierwszej kamery w scenie",
        orbit: "Wykadruj całą scenę pod kątem ustawionym poniżej"
      },
      lighting: {
        studio: "Studio",
        soft: "Miękkie",
        flat: "Mieszkanie"
      },
      lightingHint:
        "Blender używa presetu tylko wtedy, gdy scena nie ma własnego światła.",
      matchView: "Dopasuj aspekt widoku",
      formatHint: "Rendery są zapisywane jako obrazy PNG w Twoich zasobach.",
      render: "Renderuj za pomocą Blendera",
      requirement:
        "Potrzebuje Blendera 5.2 lub nowszego na komputerze, na którym działa NodeTool.",
      earlierRenders: "Wcześniejsze rendery",
      showRender: "Pokaż renderowanie: {{caption}}",
      failed: "Nie udało się",
      errors: {
        export: "Nie można wyeksportować sceny.",
        render: "Renderowanie Blendera nie powiodło się.",
        context: "Renderowanie sceny edytora 3D w Blenderze nie powiodło się"
      }
    },
    properties: {
      change: "Zmień {{label}}",
      reset: "Zresetuj {{label}}",
      toggle: "Przełącz {{label}}",
      emptyTitle: "Nic nie zostało wybrane",
      emptyDescription:
        "Kliknij obiekt w rzutni lub na liście scen, aby go sprawdzić.",
      editGeometry: "Edytuj geometrię",
      name: "Imię",
      rename: "Zmień nazwę",
      transform: "Przekształć",
      position: "Pozycja",
      rotation: "Obrót",
      scale: "Skala",
      light: "Światło",
      color: "Kolor",
      intensity: "Intensywność",
      range: "Zasięg",
      decay: "Rozpad",
      angle: "Kąt",
      penumbra: "Półcień",
      figure: "Postać",
      figureBody: "Sylwetka",
      figureBodies: {
        male: "Mężczyzna",
        female: "Kobieta",
        child: "Dziecko"
      },
      figurePose: "Poza",
      figurePoses: {
        stand: "Stoi",
        sit: "Siedzi",
        walk: "Idzie",
        run: "Biegnie",
        lie: "Leży"
      },
      figureHeight: "Wzrost",
      figureLabel: "Etykieta",
      figureEntity: "ID postaci z obsady",
      camera: "Kamera",
      cameraFov: "Pole widzenia",
      cameraAspect: "Proporcje",
      cameraNear: "Blisko",
      cameraFar: "Daleko",
      geometry: "Geometria",
      material: "Materiał",
      slot: "Gniazdo",
      materialSlot: "Szczelina materiałowa",
      rendering: "Renderowanie",
      visible: "Widoczne",
      castShadow: "Rzucaj cień",
      receiveShadow: "Otrzymaj cień",
      frustumCull: "Odstrzał ścięty",
      renderOrder: "Kolejność renderowania",
      opacity: "Nieprzezroczystość",
      alphaTest: "Test alfa",
      side: "Strona",
      sideOptions: {
        front: "Przód",
        back: "Powrót",
        double: "Podwójne"
      },
      materialNumbers: {
        metalness: "Metalowość",
        roughness: "Szorstkość",
        emissiveIntensity: "Emisja",
        ior: "IOR",
        reflectivity: "Odbicie",
        specularIntensity: "Lustrzane",
        clearcoat: "Lakier bezbarwny",
        clearcoatRoughness: "Szorstkość lakieru bezbarwnego",
        sheen: "Połysk",
        sheenRoughness: "Szorstkość połysku",
        transmission: "Transmisja",
        thickness: "Grubość",
        iridescence: "Opalizacja",
        iridescenceIOR: "Opalizujący IOR",
        dispersion: "Dyspersja"
      },
      materialColors: {
        color: "Kolor bazowy",
        emissive: "Emisyjny",
        sheenColor: "Kolor połysku",
        specularColor: "Lustrzane",
        attenuationColor: "Kolor tłumienia"
      },
      materialFlags: {
        transparent: "Przezroczysty",
        wireframe: "Model szkieletowy",
        flatShading: "Płaskie cieniowanie",
        vertexColors: "Kolory wierzchołków",
        depthTest: "Próba głębokości",
        depthWrite: "Głębokość zapisu"
      },
      geometryParams: {
        width: "Szerokość",
        height: "Wysokość",
        depth: "Głębokość",
        widthSegments: "Segmenty szerokości",
        heightSegments: "Segmenty wysokości",
        depthSegments: "Segmenty głębokości",
        radius: "Promień",
        phiStart: "Zacznij od Phi",
        phiLength: "Długość Fi",
        thetaStart: "Początek Thety",
        thetaLength: "Długość tety",
        radiusTop: "Górny promień",
        radiusBottom: "Dolny promień",
        radialSegments: "Segmenty promieniowe",
        tubularSegments: "Segmenty rurowe",
        tube: "Rurka",
        arc: "Łuk"
      }
    }
  },
  common: {
    cancel: "Anuluj"
  },
  transformWithWorkflow: {
    open: "Transformacja dzięki przepływowi pracy…",
    sceneName: "Scena 3D"
  },
  "i18n-next51": {
    model3d: {
      assetNotLoaded: "Zasób nie został wczytany.",
      saved: "Zapisano {{name}}.",
      model: "Model 3D",
      asset: "Zasób 3D"
    }
  },
  "i18n-next38": {
    animation: {
      preview: "Podgląd animacji",
      pause: "Wstrzymaj animację",
      play: "Odtwórz animację",
      stop: "Zatrzymaj się i wróć do pozycji spoczynkowej",
      clip: "Klip",
      clipNumber_one: "Klip {{count}}",
      clipNumber_other: "Klip {{count}}",
      defaultName: "Animacja",
      time: "Czas animacji",
      duration: "{{current}} / {{duration}} s",
      clipNumber_few: "Klip {{count}}",
      clipNumber_many: "Klip {{count}}"
    },
    contextMenu: {
      duplicate: "Duplikat",
      frameSelection: "Wybór ramki",
      hide: "Ukryj",
      delete: "Usuń"
    },
    lightGizmo: {
      select: "Wybierz {{name}}"
    },
    shortcuts: {
      title: "Skróty edytora 3D",
      groups: {
        General: "Generał",
        Transform: "Przekształć",
        Selection: "Wybór",
        View: "Zobacz"
      },
      actions: {
        undo: "Cofnij",
        redo: "Powtórz",
        save: "Zapisz",
        showShortcuts: "Skróty klawiaturowe",
        translate: "Przesuń narzędzie",
        rotate: "Obróć narzędzie",
        scale: "Narzędzie skalowania",
        toggleSpace: "Przełącz przestrzeń lokalną/światową",
        toggleSnap:
          "Przełącz przyciąganie (przytrzymaj klawisz Ctrl, aby odwrócić)",
        duplicate: "Duplikat",
        delete: "Usuń",
        deselect: "Odznacz",
        hide: "Ukryj/pokaż wybrane",
        unhideAll: "Pokaż wszystko",
        focusSelection: "Wybór ramki",
        frameAll: "Opraw wszystko",
        viewFront: "Widok z przodu",
        viewBack: "Widok z tyłu",
        viewRight: "Prawy widok",
        viewLeft: "Widok z lewej strony",
        viewTop: "Widok z góry",
        viewBottom: "Widok z dołu",
        toggleGrid: "Przełącz siatkę",
        toggleWireframe: "Przełącz nakładkę szkieletową"
      },
      orbitPanZoom: "Orbita / panorama / zoom",
      orbitPanZoomHint: "Przeciągnij w lewo / w prawo, koło",
      scrubValue: "Wyczyść wartość",
      scrubValueHint: "Przeciągnij etykietę X / Y / Z"
    },
    statusBar: {
      noSelection: "Brak wyboru",
      sceneStatistics: "Statystyki scen",
      stats:
        "Obiekty {{objects}} · Siatki {{meshes}} · Światła {{lights}} · Pionki {{vertices}} · Tris {{triangles}}"
    },
    viewport: {
      front: "Przód",
      back: "Powrót",
      right: "Jasne",
      left: "Lewy",
      top: "Góra",
      bottom: "Dół",
      view: "Kamera",
      cameraViews: "Widoki z kamery",
      frameAll: "Opraw wszystko",
      frameAllObjects: "Wykadruj wszystkie obiekty",
      frameSelection: "Wybór ramki",
      grid: "Siatka",
      wireframeOverlay: "Nakładka szkieletowa",
      lightIcons: "Lekkie ikony"
    }
  }
};
