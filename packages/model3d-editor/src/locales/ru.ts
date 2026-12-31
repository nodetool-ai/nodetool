export default {
  "i18n-cont-model-editor-11": {
    modelEditor: {
      title: "3D-модель",
      errors: {
        captureNotReady: "3D-вьюпорт ещё не готов к захвату.",
        loadUnsupported:
          "Не удалось загрузить 3D-модель. Поддерживаются только файлы .glb и .gltf.",
        readModel: "Не удалось прочитать модель.",
        chooseModelFile:
          "Выберите файл {{formats}}, чтобы добавить его в сцену.",
        notModelFile: "{{name}} не является моделью {{formats}}.",
        exportModel: "Не удалось экспортировать модель.",
        exportContext: "Не удалось экспортировать 3D-модель из 3D-редактора.",
        loadContext: "Не удалось загрузить 3D-модель в 3D-редактор.",
        saveContext: "Не удалось сохранить 3D-модель из 3D-редактора.",
        importFailed: "Ошибка импорта: {{error}}",
        exportFailed: "Ошибка экспорта: {{error}}",
        saveFailed: "Ошибка сохранения: {{error}}",
        openTitle: "Не удалось открыть эту модель"
      },
      actions: {
        show: "Показать",
        hide: "Скрыть",
        rename: "Переименовать",
        showAll: "Показать все",
        add: "Добавить",
        addTooltip: "Добавить объект в центр вида",
        importModel: "Импортировать модель…",
        importModelFile: "Импортировать файл модели",
        duplicate: "Дублировать",
        delete: "Удалить",
        shortcuts: "Сочетания клавиш",
        hideAiRender: "Скрыть ИИ-рендер",
        renderAi: "Отрендерить этот вид с помощью ИИ",
        hideAssistant: "Скрыть ассистента",
        showAssistant: "Показать ассистента",
        export: "Экспорт",
        exportTooltip: "Скачать сцену или выбранный объект в виде файла",
        exportSelectionAs: "Выделение как {{format}}",
        exportSceneAs: "Сцена как {{format}}",
        saveChanges: "Сохранить изменения",
        noUnsavedChanges: "Нет несохранённых изменений",
        save: "Сохранить",
        close: "Закрыть редактор",
        duplicateSelected: "Дублировать выбранный объект",
        deleteSelected: "Удалить выбранный объект",
        keepEditing: "Продолжить редактирование",
        reload: "Перезагрузить",
        undo: "Отменить",
        undoNamed: "Отменить: {{label}}",
        redo: "Повторить",
        redoNamed: "Повторить: {{label}}",
        renderBlender: "Рендер в Blender",
        hideBlenderRender: "Скрыть рендер Blender",
        render: "Рендер"
      },
      tools: {
        move: "Перемещение",
        rotate: "Вращение",
        scale: "Масштаб"
      },
      space: {
        world: "Мировое",
        local: "Локальное",
        worldTooltip: "Мировое пространство: гизмо следует осям сцены",
        localTooltip: "Локальное пространство: гизмо следует объекту",
        ariaLabel: "Пространство трансформации: {{space}}"
      },
      snap: {
        on: "вкл.",
        off: "выкл.",
        toggle: "Включить или выключить привязку",
        tooltip:
          "Привязка {{state}}: {{translate}} ед., {{rotate}}°, масштаб {{scale}}. Удерживайте Ctrl, чтобы инвертировать."
      },
      primitives: {
        box: "Куб",
        sphere: "Сфера",
        plane: "Плоскость",
        cylinder: "Цилиндр",
        cone: "Конус",
        torus: "Тор",
        directionalLight: "Направленный свет",
        pointLight: "Точечный свет",
        spotLight: "Прожектор",
        empty: "Пустой объект",
        figure: "Фигура",
        camera: "Камера"
      },
      loading: {
        saving: "Сохранение…",
        importing: "Импорт модели…",
        exporting: "Экспорт…",
        loading: "Загрузка модели…"
      },
      unsavedChanges: "Несохранённые изменения",
      scene: {
        title: "Сцена",
        objectCount_one: "{{formattedCount}} объект",
        objectCount_few: "{{formattedCount}} объекта",
        objectCount_many: "{{formattedCount}} объектов",
        objectCount_other: "{{formattedCount}} объекта"
      },
      dropModel: "Перетащите модель, чтобы добавить её в сцену",
      externalChange:
        "Эта модель изменена вне редактора. Перезагрузите, чтобы увидеть изменения и потерять несохранённые правки, или сохраните, чтобы заменить её.",
      inspector: "Инспектор",
      resizeAiPanel: "Изменить размер панели ИИ-рендера",
      aiDescription:
        "Превратите текущий вид в готовое изображение с помощью модели редактирования изображений",
      resizeAssistant: "Изменить размер 3D-ассистента",
      assistant: "Ассистент",
      closeConfirm: {
        title: "Отменить несохранённые изменения?",
        content:
          "Если закрыть редактор сейчас, изменения после последнего сохранения будут потеряны.",
        discard: "Отменить и закрыть"
      },
      hints: {
        animationPreview:
          "Предпросмотр анимации · гизмо скрыто · остановите, чтобы вернуться к исходной позе и редактировать",
        snapping:
          "Привязка к {{amount}} · отпустите Ctrl для свободного перемещения",
        holdCtrlToSnap: "Удерживайте Ctrl для привязки",
        selected:
          "{{tool}} ({{space}}) · перетаскивайте гизмо, удерживайте Ctrl для привязки · F — показать объект · Ctrl+D — дублировать · Del — удалить",
        navigation:
          "Щелчок — выбор · перетаскивание — вращение · перетаскивание правой кнопкой — панорама · прокрутка — масштаб · ? — сочетания клавиш"
      },
      history: {
        add: "Добавить {{name}}",
        delete: "Удалить {{name}}",
        duplicate: "Дублировать {{name}}",
        import: "Импортировать {{name}}",
        parent: "Назначить родителя {{name}}",
        transform: "{{verb}} {{name}}"
      },
      resizeBlenderPanel: "Изменить размер панели рендера Blender",
      blenderDescription: "Отрендерить сцену в Blender в полном качестве",
      exportDialog: {
        title: "Экспорт 3D-модели",
        what: "Что экспортировать",
        scene: "Вся сцена",
        selection: "Только выделенное",
        format: "Формат",
        open: "Экспорт…"
      }
    },
    outliner: {
      objectLabel: "{{name}} ({{type}})",
      renameObject: "Переименовать {{name}}",
      hideObject: "Скрыть объект",
      showObject: "Показать объект",
      filterPlaceholder: "Фильтр объектов",
      filterLabel: "Фильтр объектов сцены",
      treeLabel: "Объекты сцены",
      emptyTitle: "Сцена пуста",
      emptyDescription: "Используйте «Добавить», чтобы создать объект.",
      noMatches: "Нет объектов, соответствующих «{{query}}»",
      actions: {
        rename: "Переименовать",
        duplicate: "Дублировать",
        focus: "Показать во вьюпорте",
        show: "Показать",
        hide: "Скрыть",
        moveToRoot: "Переместить в корень сцены",
        delete: "Удалить"
      }
    },
    aiRender: {
      maxReferences: "Используйте не более {{count}} стилевых референсов.",
      errors: {
        upload: "Не удалось загрузить изображение.",
        notImage: "{{name}} не является изображением.",
        capture: "Не удалось захватить вьюпорт.",
        render: "Ошибка рендера.",
        context: "Не удалось выполнить ИИ-рендер вида 3D-редактора"
      },
      dropReference: "Перетащите изображение как стилевой референс",
      emptyTitle: "Рендеров пока нет",
      emptyDescription:
        "Выстройте кадр во вьюпорте, затем отрендерите его с помощью модели изображений.",
      renderAlt: "ИИ-рендер: {{caption}}",
      viewCaption: "Вид {{pass}}",
      referenceCount_one: "{{formattedCount}} стилевой референс",
      referenceCount_few: "{{formattedCount}} стилевых референса",
      referenceCount_many: "{{formattedCount}} стилевых референсов",
      referenceCount_other: "{{formattedCount}} стилевых референса",
      promptPlaceholder:
        "Опишите готовое изображение, например: спальня в лунном свете с мягкой контровой подсветкой",
      promptLabel: "Промпт рендера",
      model: "Модель",
      selectModel: "Выберите модель изображений",
      sendModel: "Отправить модель",
      passView: "Вид {{pass}}",
      passes: {
        shaded: {
          label: "Затенённый",
          hint: "Вьюпорт таким, каким вы его видите, с его цветами и светом"
        },
        depth: {
          label: "Глубина",
          hint: "Только расстояние от камеры, поэтому модель придумывает все поверхности"
        },
        normal: {
          label: "Нормали",
          hint: "Только направление поверхностей, поэтому модель сохраняет формы и придумывает материалы"
        }
      },
      references: "Стилевые референсы",
      uploadReference: "Загрузить изображение стилевого референса",
      referenceHint:
        "Перетащите сюда изображение или используйте рендер ниже, чтобы сохранить единый стиль между кадрами.",
      referenceAlt: "Стилевой референс {{name}}",
      removeReference: "Удалить референс",
      removeReferenceNamed: "Удалить стилевой референс {{name}}",
      render: "Отрендерить этот вид",
      rendering: "Рендер этого вида…",
      useRenderReference: "Использовать этот рендер как стилевой референс",
      modelRequired:
        "Выберите модель изображений, которая умеет редактировать изображения.",
      earlierRenders: "Предыдущие рендеры",
      showRender: "Показать рендер: {{caption}}",
      failed: "Ошибка",
      shot: {
        title: "Кадр",
        frame: "Формат",
        aspectViewport: "Весь вьюпорт",
        lens: "Объектив",
        lensFree: "Свободный",
        lensFreeHint: "Свободный объектив, собственный вид редактора",
        lensMm: "{{mm}} мм",
        views: {
          front: "Спереди",
          right: "Сбоку",
          top: "Сверху"
        },
        frameAll: "Показать всё",
        save: "Сохранить кадр",
        savedName: "Кадр {{index}}",
        restore: "Перейти к {{name}}"
      }
    },
    blenderRender: {
      emptyTitle: "Рендеров Blender пока нет",
      emptyDescription:
        "Настройте кадр и параметры рендера, затем отрендерите сцену в Blender.",
      rendering: "Blender рендерит сцену…",
      cancel: "Отменить рендер",
      renderAlt: "Рендер Blender: {{caption}}",
      caption: "{{engine}} · {{width}} × {{height}} · сэмплов: {{samples}}",
      sections: {
        render: "Рендер",
        output: "Вывод",
        camera: "Камера",
        lighting: "Освещение",
        advanced: "Дополнительно"
      },
      fields: {
        engine: "Движок",
        samples: "Сэмплы",
        denoise: "Шумоподавление",
        width: "Ширина",
        height: "Высота",
        resolutionPercentage: "Масштаб, %",
        transparent: "Прозрачный фон",
        backgroundColor: "Фон",
        azimuth: "Азимут",
        elevation: "Высота над горизонтом",
        fov: "Поле зрения",
        zoom: "Масштаб",
        lighting: "Пресет",
        lightIntensity: "Интенсивность",
        timeout: "Тайм-аут (с)"
      },
      engines: {
        eevee: "EEVEE",
        cycles: "Cycles"
      },
      engineHints: {
        eevee: "Быстро, качество реального времени",
        cycles: "Трассировка путей, медленнее и реалистичнее"
      },
      cameras: {
        view: "Этот вид",
        scene: "Камера сцены",
        orbit: "Орбита"
      },
      cameraHints: {
        view: "Рендер с камеры вьюпорта в том виде, в каком вы её видите сейчас",
        scene: "Рендер с первой камеры в сцене",
        orbit: "Показать всю сцену под углом, заданным ниже"
      },
      lighting: {
        studio: "Студийное",
        soft: "Мягкое",
        flat: "Плоское"
      },
      lightingHint:
        "Blender использует пресет, только если в сцене нет собственных источников света.",
      matchView: "Подогнать под пропорции вида",
      formatHint: "Рендеры сохраняются как изображения PNG в ваших ресурсах.",
      render: "Рендер в Blender",
      requirement:
        "Требуется Blender 5.2 или новее на компьютере, где запущен NodeTool.",
      earlierRenders: "Предыдущие рендеры",
      showRender: "Показать рендер: {{caption}}",
      failed: "Ошибка",
      errors: {
        export: "Не удалось экспортировать сцену.",
        render: "Ошибка рендера Blender.",
        context: "Не удалось выполнить рендер сцены 3D-редактора в Blender"
      }
    },
    properties: {
      change: "Изменить {{label}}",
      reset: "Сбросить {{label}}",
      toggle: "Переключить {{label}}",
      emptyTitle: "Ничего не выбрано",
      emptyDescription:
        "Выберите объект во вьюпорте или в списке сцены, чтобы просмотреть его свойства.",
      editGeometry: "Редактировать геометрию",
      name: "Имя",
      rename: "Переименовать",
      transform: "Трансформация",
      position: "Позиция",
      rotation: "Вращение",
      scale: "Масштаб",
      light: "Свет",
      color: "Цвет",
      intensity: "Интенсивность",
      range: "Дальность",
      decay: "Затухание",
      angle: "Угол",
      penumbra: "Полутень",
      figure: "Фигура",
      figureBody: "Телосложение",
      figureBodies: {
        male: "Мужчина",
        female: "Женщина",
        child: "Ребёнок"
      },
      figurePose: "Поза",
      figurePoses: {
        stand: "Стоит",
        sit: "Сидит",
        walk: "Идёт",
        run: "Бежит",
        lie: "Лежит"
      },
      figureHeight: "Рост",
      figureLabel: "Подпись",
      figureEntity: "ID персонажа",
      camera: "Камера",
      cameraFov: "Угол обзора",
      cameraAspect: "Соотношение сторон",
      cameraNear: "Ближняя",
      cameraFar: "Дальняя",
      geometry: "Геометрия",
      material: "Материал",
      slot: "Слот",
      materialSlot: "Слот материала",
      rendering: "Рендеринг",
      visible: "Видимый",
      castShadow: "Отбрасывает тень",
      receiveShadow: "Принимает тень",
      frustumCull: "Отсечение по пирамиде видимости",
      renderOrder: "Порядок рендера",
      opacity: "Непрозрачность",
      alphaTest: "Альфа-тест",
      side: "Сторона",
      sideOptions: {
        front: "Лицевая",
        back: "Обратная",
        double: "Обе"
      },
      materialNumbers: {
        metalness: "Металличность",
        roughness: "Шероховатость",
        emissiveIntensity: "Свечение",
        ior: "IOR",
        reflectivity: "Отражающая способность",
        specularIntensity: "Блик",
        clearcoat: "Лаковое покрытие",
        clearcoatRoughness: "Шероховатость лака",
        sheen: "Ворсистый блеск",
        sheenRoughness: "Шероховатость блеска",
        transmission: "Пропускание",
        thickness: "Толщина",
        iridescence: "Иридесценция",
        iridescenceIOR: "IOR иридесценции",
        dispersion: "Дисперсия"
      },
      materialColors: {
        color: "Базовый цвет",
        emissive: "Свечение",
        sheenColor: "Цвет блеска",
        specularColor: "Блик",
        attenuationColor: "Цвет затухания"
      },
      materialFlags: {
        transparent: "Прозрачный",
        wireframe: "Каркас",
        flatShading: "Плоское затенение",
        vertexColors: "Цвета вершин",
        depthTest: "Тест глубины",
        depthWrite: "Запись глубины"
      },
      geometryParams: {
        width: "Ширина",
        height: "Высота",
        depth: "Глубина",
        widthSegments: "Сегменты по ширине",
        heightSegments: "Сегменты по высоте",
        depthSegments: "Сегменты по глубине",
        radius: "Радиус",
        phiStart: "Начало phi",
        phiLength: "Длина phi",
        thetaStart: "Начало theta",
        thetaLength: "Длина theta",
        radiusTop: "Верхний радиус",
        radiusBottom: "Нижний радиус",
        radialSegments: "Радиальные сегменты",
        tubularSegments: "Сегменты трубки",
        tube: "Трубка",
        arc: "Дуга"
      }
    }
  },
  common: {
    cancel: "Отмена"
  },
  transformWithWorkflow: {
    open: "Преобразовать рабочим процессом…",
    sceneName: "3D-сцена"
  },
  "i18n-next51": {
    model3d: {
      assetNotLoaded: "Ресурс не загружен.",
      saved: "{{name}} сохранён.",
      model: "3D-модель",
      asset: "3D-ресурс"
    }
  },
  "i18n-next38": {
    animation: {
      preview: "Предпросмотр анимации",
      pause: "Приостановить анимацию",
      play: "Воспроизвести анимацию",
      stop: "Остановить и вернуть в позу покоя",
      clip: "Клип",
      clipNumber_one: "Клип {{count}}",
      clipNumber_few: "Клип {{count}}",
      clipNumber_many: "Клип {{count}}",
      clipNumber_other: "Клип {{count}}",
      defaultName: "Анимация",
      time: "Время анимации",
      duration: "{{current}} / {{duration}} с"
    },
    contextMenu: {
      duplicate: "Дублировать",
      frameSelection: "Показать выделенное",
      hide: "Скрыть",
      delete: "Удалить"
    },
    lightGizmo: {
      select: "Выбрать {{name}}"
    },
    shortcuts: {
      title: "Сочетания клавиш 3D-редактора",
      groups: {
        General: "Общие",
        Transform: "Трансформация",
        Selection: "Выделение",
        View: "Вид"
      },
      actions: {
        undo: "Отменить",
        redo: "Повторить",
        save: "Сохранить",
        showShortcuts: "Сочетания клавиш",
        translate: "Инструмент перемещения",
        rotate: "Инструмент поворота",
        scale: "Инструмент масштабирования",
        toggleSpace: "Переключить локальное / мировое пространство",
        toggleSnap: "Переключить привязку (удерживайте Ctrl для инверсии)",
        duplicate: "Дублировать",
        delete: "Удалить",
        deselect: "Снять выделение",
        hide: "Скрыть / показать выделенное",
        unhideAll: "Показать все",
        focusSelection: "Показать выделенное",
        frameAll: "Показать все",
        viewFront: "Вид спереди",
        viewBack: "Вид сзади",
        viewRight: "Вид справа",
        viewLeft: "Вид слева",
        viewTop: "Вид сверху",
        viewBottom: "Вид снизу",
        toggleGrid: "Переключить сетку",
        toggleWireframe: "Переключить наложение каркаса"
      },
      orbitPanZoom: "Вращение / панорамирование / масштаб",
      orbitPanZoomHint: "Перетаскивание левой / правой кнопкой, колесо",
      scrubValue: "Изменить значение перетаскиванием",
      scrubValueHint: "Перетащите метку X / Y / Z"
    },
    statusBar: {
      noSelection: "Ничего не выбрано",
      sceneStatistics: "Статистика сцены",
      stats:
        "Объекты {{objects}}  ·  Меши {{meshes}}  ·  Источники света {{lights}}  ·  Вершины {{vertices}}  ·  Треугольники {{triangles}}"
    },
    viewport: {
      front: "Спереди",
      back: "Сзади",
      right: "Справа",
      left: "Слева",
      top: "Сверху",
      bottom: "Снизу",
      view: "Камера",
      cameraViews: "Виды камеры",
      frameAll: "Показать все",
      frameAllObjects: "Показать все объекты",
      frameSelection: "Показать выделенное",
      grid: "Сетка",
      wireframeOverlay: "Наложение каркаса",
      lightIcons: "Значки источников света"
    }
  }
};
