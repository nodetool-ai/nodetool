export default {
  "common": {
    "save": "Сохранить",
    "cancel": "Отмена"
  },
  "batch2_25": {
    "common": {
      "apply": "Применить"
    },
    "audioGain": {
      "title": "Усиление аудио",
      "change": "Изменение",
      "setGainTo": "Установить усиление",
      "adjustGainBy": "Изменить усиление на",
      "gain": "Усиление",
      "rangeError": "Введите значение от {{min}} до {{max}} дБ.",
      "noAudio": "Ни у одного из выбранных клипов нет звука.",
      "appliesToOne": "Применяется к выбранному клипу.",
      "appliesToMany_one": "Применяется к {{count}} клипу со звуком.",
      "appliesToMany_few": "Применяется к {{count}} клипам со звуком.",
      "appliesToMany_many": "Применяется к {{count}} клипам со звуком.",
      "appliesToMany_other": "Применяется к {{count}} клипа со звуком."
    },
    "pasteAttributes": {
      "title": "Вставить атрибуты",
      "confirm": "Вставить",
      "from": "Из «{{name}}»",
      "empty": "У скопированного клипа нет ничего, что можно применить к этим клипам.",
      "groups": {
        "motion": "Движение (позиция, масштаб, поворот, кадрирование, углы)",
        "opacity": "Непрозрачность и режим наложения",
        "effects": "Видеоэффекты",
        "animations": "Анимации и ключевые кадры",
        "speed": "Скорость",
        "volume": "Громкость",
        "audioEffects": "Аудиоэффекты"
      }
    },
    "speedDuration": {
      "title": "Скорость / длительность клипа",
      "speed": "Скорость",
      "duration": "Длительность",
      "rangeError": "{{min}}–{{max}}%",
      "ripple": "Сдвиговое редактирование со смещением последующих клипов",
      "multipleClips_one": "{{count}} клип получает эту скорость. Длительность определяется собственной длиной клипа.",
      "multipleClips_few": "Все {{count}} клипа получают эту скорость. Длительность определяется собственной длиной каждого клипа.",
      "multipleClips_many": "Все {{count}} клипов получают эту скорость. Длительность определяется собственной длиной каждого клипа.",
      "multipleClips_other": "Все {{count}} клипа получают эту скорость. Длительность определяется собственной длиной каждого клипа."
    }
  },
  "batch2_26": {
    "daw": {
      "dock": {
        "noClipOpen": "Нет открытого клипа",
        "noClipOpenDescription": "Дважды щёлкните MIDI-клип, чтобы редактировать его ноты здесь.",
        "editSelectedClip": "Редактировать выбранный клип",
        "mixer": "Микшер",
        "devices": "Устройства",
        "pianoRoll": "Пианоролл",
        "harmony": "Гармония",
        "ariaLabel": "Док DAW",
        "dock": "Док"
      },
      "mixer": {
        "title": "Микшер",
        "channels": "Каналы",
        "emptyTitle": "Нет аудио- или MIDI-дорожек",
        "emptyDescription": "Добавьте аудио- или MIDI-дорожку, чтобы микшировать её здесь.",
        "levelEdit": "{{channel}}: уровень {{level}}, изменить",
        "levelDb": "{{channel}}: уровень в дБ",
        "channelAriaLabel": "Канал {{channel}}",
        "openInstrument": "Открыть {{instrument}}",
        "openTrackInstrument": "Открыть инструмент {{channel}}, {{instrument}}",
        "stereoOut": "Стереовыход",
        "pan": "{{channel}}: панорама",
        "unmuteChannel": "Включить звук {{channel}}",
        "muteChannel": "Выключить звук {{channel}}",
        "unsolo": "Снять соло",
        "solo": "Соло",
        "unsoloChannel": "Снять соло {{channel}}",
        "soloChannel": "Соло {{channel}}"
      },
      "transport": {
        "masterLevel": "Мастер-уровень",
        "toolbar": "Транспорт",
        "returnToStart": "Вернуться в начало",
        "pause": "Пауза",
        "play": "Воспроизвести",
        "stopAndReturn": "Остановить и вернуться в начало",
        "stop": "Стоп",
        "loopOn": "Цикл включён: воспроизводится диапазон от входа до выхода",
        "loopOff": "Зациклить выделение или такты на экране",
        "loop": "Цикл",
        "metronomeOn": "Метроном включён",
        "metronomeOff": "Метроном выключен",
        "metronome": "Метроном",
        "position": "Позиция",
        "barsBeatsTicks": "Такты, доли и тики",
        "timecode": "Таймкод",
        "tempoBpm": "Темп в BPM",
        "timeSignature": "Размер",
        "unmute": "Включить звук",
        "mute": "Выключить звук",
        "volume": "Громкость",
        "master": "Мастер"
      },
      "effects": {
        "noEditor": "У этого эффекта пока нет редактора.",
        "add": "Добавить эффект"
      },
      "devices": {
        "loading": "Загрузка {{label}}",
        "channel": "Канал",
        "audio": "Аудио",
        "noChannelSelected": "Канал не выбран",
        "noChannelSelectedDescription": "Выберите аудио- или MIDI-дорожку либо мастер, чтобы увидеть их устройства.",
        "deviceChain": "Цепочка устройств"
      }
    }
  },
  "batch2_27": {
    "panels": {
      "daw": "DAW",
      "program": "Программа",
      "source": "Источник",
      "timeline": "Таймлайн",
      "script": "Сценарий",
      "inspector": "Инспектор",
      "shot": "План",
      "instruments": "Инструменты",
      "assistant": "Ассистент",
      "history": "История",
      "code": "Код",
      "storyboard": "Раскадровка",
      "effectControls": "Элементы управления эффектами",
      "motion": "Движение",
      "color": "Цвет",
      "ai": "ИИ"
    },
    "unavailable": {
      "tracks": "В режиме DAW есть собственный вид дорожек. Отключите его (Alt+M), чтобы открыть панель «Таймлайн».",
      "source": "Выберите ресурс в разделе «Ресурсы», чтобы открыть его в панели «Источник».",
      "shot": "Выберите клип плана, чтобы открыть его панель «План».",
      "instruments": "Добавьте MIDI-дорожку, чтобы использовать инструменты.",
      "code": "В этом таймлайне нет кода.",
      "transcript": "В этом таймлайне нет сценария.",
      "generic": "Панели «{{panel}}» пока нечего показать."
    }
  },
  "i18n-cont-inspector-02": {
    "keyframes": {
      "properties": {
        "opacity": "Непрозрачность",
        "position": "Позиция",
        "scale": "Масштаб",
        "rotation": "Поворот",
        "orbit": "Орбита",
        "fieldOfView": "Поле зрения",
        "zoom": "Зум",
        "cameraPosition": "Положение",
        "cameraTarget": "Цель",
        "cameraLens": "Объектив",
        "cameraRoll": "Крен"
      },
      "inputs": {
        "opacity": "Непрозрачность",
        "positionX": "Позиция X",
        "positionY": "Позиция Y",
        "scaleX": "Масштаб X",
        "scaleY": "Масштаб Y",
        "rotationDegrees": "Поворот в градусах",
        "cameraAzimuth": "Азимут камеры",
        "cameraElevation": "Высота камеры",
        "cameraFieldOfView": "Поле зрения камеры",
        "cameraZoom": "Зум камеры",
        "cameraPositionX": "Положение камеры X",
        "cameraPositionY": "Положение камеры Y",
        "cameraPositionZ": "Положение камеры Z",
        "cameraTargetX": "Цель камеры X",
        "cameraTargetY": "Цель камеры Y",
        "cameraTargetZ": "Цель камеры Z",
        "cameraLens": "Объектив камеры в миллиметрах",
        "cameraRoll": "Крен камеры в градусах"
      },
      "easing": {
        "linear": "Линейное",
        "easeIn": "Плавный вход",
        "easeOut": "Плавный выход",
        "easeInOut": "Плавный вход и выход",
        "hold": "Удержание"
      },
      "laneLabel": "Ключевые кадры: {{property}}",
      "keyframeAt": "Ключевой кадр {{property}} на {{time}}",
      "keyframeTooltip": "Перетащите, чтобы изменить время. Правый клик — сглаживание или удаление.",
      "keyframeMenuLabel": "Параметры ключевого кадра {{property}}",
      "deleteKeyframe": "Удалить ключевой кадр",
      "movePlayheadToAnimate": "Переместите указатель воспроизведения на клип, чтобы анимировать",
      "stopAnimatingTooltip": "Прекратить анимацию: {{property}}",
      "animateTooltip": "Анимировать: {{property}}",
      "stopAnimatingLabel": "Прекратить анимацию: {{property}}",
      "animateLabel": "Анимировать: {{property}}",
      "previousKeyframe": "Предыдущий ключевой кадр",
      "deleteAtPlayhead": "Удалить ключевой кадр у указателя воспроизведения",
      "addAtPlayhead": "Добавить ключевой кадр у указателя воспроизведения",
      "deletePropertyKeyframe": "Удалить ключевой кадр {{property}}",
      "addPropertyKeyframe": "Добавить ключевой кадр {{property}}",
      "nextKeyframe": "Следующий ключевой кадр"
    }
  },
  "i18n-cont-music-09": {
    "effects": {
      "labels": {
        "gain": "Усиление",
        "eq3": "3-полосный эквалайзер",
        "filter": "Фильтр",
        "compressor": "Компрессор",
        "colorCorrection": "Цвет",
        "videoBlur": "Размытие",
        "sharpen": "Резкость",
        "vignette": "Виньетка",
        "chromaKey": "Хромакей",
        "eq": "Эквалайзер",
        "ott": "OTT",
        "comp": "Компрессор",
        "drive": "Перегруз",
        "lab": "Lab",
        "chorus": "Хорус",
        "echo": "Ленточное эхо",
        "reverb": "Реверберация",
        "limiter": "Лимитер"
      },
      "parameters": {
        "gainDb": "Усиление",
        "frequency": "Частота",
        "q": "Q",
        "attackMs": "Атака",
        "releaseMs": "Затухание",
        "kneeDb": "Колено",
        "brightness": "Яркость",
        "contrast": "Контраст",
        "saturation": "Насыщенность",
        "hue": "Оттенок",
        "temperature": "Температура",
        "tint": "Тонировка",
        "shadows": "Тени",
        "highlights": "Света",
        "radius": "Радиус",
        "amount": "Сила",
        "threshold": "Порог",
        "intensity": "Интенсивность",
        "softness": "Мягкость",
        "tolerance": "Допуск",
        "spill": "Подавление ореола",
        "thresholdDb": "Порог"
      },
      "mode": "Режим",
      "filter": {
        "lowPass": "НЧ-фильтр",
        "highPass": "ВЧ-фильтр",
        "bandPass": "Полосовой"
      },
      "eq": {
        "band": "Полоса {{band}}",
        "bands": {
          "low": "Низкие",
          "mid": "Средние",
          "high": "Высокие"
        },
        "lowShelf": "Низкочастотная полка",
        "midPeak": "Средний пик",
        "highShelf": "Высокочастотная полка",
        "curveHelp": "Перетаскивайте маркеры, чтобы задать частоту и усиление. Прокрутка на среднем маркере меняет Q.",
        "curveHint": "Перетаскивайте полосы · прокрутка на средней — Q"
      },
      "frequencyShort": "Част.",
      "q": "Q",
      "compressor": {
        "ratio": "Соотношение",
        "curveHelp": "Перетащите T, чтобы задать порог, R — чтобы задать соотношение. Прокрутка на T меняет ширину колена.",
        "curveHint": "Перетаскивание T = порог · R = соотношение · прокрутка T = колено"
      },
      "chromaKeyColor": "Цвет ключа",
      "reorderHelp": "Перетащите, чтобы изменить порядок, или используйте Alt + стрелки",
      "reorder": "Изменить порядок эффекта {{label}}",
      "removeHelp": "Удалить эффект",
      "remove": "Удалить эффект {{label}}",
      "fxChain": "Цепочка эффектов",
      "dspChain": "Цепочка DSP",
      "add": "Добавить",
      "emptyPrefix": "Нет эффектов. Нажмите",
      "emptySuffix": "для добавления эффекта."
    }
  },
  "i18n-next3": {
    "timeline": {
      "projectSettings": {
        "title": "Настройки проекта",
        "apply": "Применить",
        "canvasSize": "Размер холста",
        "canvasPreset": "Пресет холста",
        "width": "Ширина",
        "height": "Высота",
        "frameRate": "Частота кадров",
        "frameRatePreset": "Пресет частоты кадров",
        "tempo": "Темп",
        "beatsPerBar": "Долей в такте",
        "beatUnit": "Длительность доли",
        "beatOneAt": "Первая доля в",
        "zeroOrMore": "0 или больше",
        "custom": "Свой…",
        "resolutions": {
          "1920x1080": "1080p — 1920 × 1080 (16:9)",
          "1280x720": "720p — 1280 × 720 (16:9)",
          "3840x2160": "4K UHD — 3840 × 2160 (16:9)",
          "1080x1920": "Вертикальный — 1080 × 1920 (9:16)",
          "1080x1080": "Квадрат — 1080 × 1080 (1:1)",
          "1080x1350": "Портретный — 1080 × 1350 (4:5)"
        },
        "parts_one": "Ваша {{count}} партия сохраняет те же ноты и играет в новом темпе. Клип растягивается относительно первой доли. Видео- и аудиоклипы остаются на месте.",
        "parts_few": "Ваши {{count}} партии сохраняют те же ноты и играют в новом темпе. Клипы растягиваются относительно первой доли. Видео- и аудиоклипы остаются на месте.",
        "parts_many": "Ваши {{count}} партий сохраняют те же ноты и играют в новом темпе. Клипы растягиваются относительно первой доли. Видео- и аудиоклипы остаются на месте.",
        "parts_other": "Ваши {{count}} партии сохраняют те же ноты и играют в новом темпе. Клипы растягиваются относительно первой доли. Видео- и аудиоклипы остаются на месте.",
        "clips_one": "клип",
        "clips_few": "клипа",
        "clips_many": "клипов",
        "clips_other": "клипа",
        "midiNote_one": "Ваша {{count}} партия сохраняет те же ноты и играет в новом темпе — клип растягивается относительно первой доли. Видео- и аудиоклипы остаются на месте.",
        "midiNote_few": "Ваши {{count}} партии сохраняют те же ноты и играют в новом темпе — клипы растягиваются относительно первой доли. Видео- и аудиоклипы остаются на месте.",
        "midiNote_many": "Ваши {{count}} партий сохраняют те же ноты и играют в новом темпе — клипы растягиваются относительно первой доли. Видео- и аудиоклипы остаются на месте.",
        "midiNote_other": "Ваши {{count}} партии сохраняют те же ноты и играют в новом темпе — клипы растягиваются относительно первой доли. Видео- и аудиоклипы остаются на месте.",
        "canvasHelp": "Применяется к предпросмотру и экспортируемому видео. Существующие клипы сохраняют собственное исходное разрешение и масштабируются под холст."
      },
      "adaptFormat": {
        "trackUnavailable": "Сначала отследите объект, чтобы использовать «Следовать за выбранным объектом».",
        "smartUnavailable": "Для умного кадрирования нужен актуальный трек объекта или заданное кадрирование для каждого визуального клипа. Пока их нет, используйте «По центру».",
        "title": "Адаптировать формат",
        "createPlural_one": "Создать адаптацию",
        "createPlural_few": "Создать адаптации",
        "createPlural_many": "Создать адаптации",
        "createPlural_other": "Создать адаптации",
        "createSingular": "Создать адаптацию",
        "original": "Оригинал",
        "targetFormats": "Целевые форматы",
        "strategy": "Стратегия",
        "center": "По центру",
        "smartReframe": "Умное кадрирование",
        "followObject": "Следовать за выбранным объектом",
        "reframeSubject": "Объект кадрирования",
        "safeMargin": "Безопасный отступ",
        "note": "Новые последовательности используют исходные медиафайлы. Оригинальный монтаж не меняется и не масштабируется."
      },
      "history": {
        "saveTypes": {
          "manual": "Вручную",
          "autosave": "Авто",
          "restore": "Восстановление"
        },
        "restoreVersionLabel": "Восстановить версию {{version}}",
        "deleteVersionLabel": "Удалить версию {{version}}",
        "restore": "Восстановить",
        "delete": "Удалить",
        "saveAction": "сохранить версию",
        "restoreAction": "восстановить эту версию",
        "deleteAction": "удалить эту версию",
        "saving": "Сохранение…",
        "saveVersion": "Сохранить версию",
        "title": "История",
        "loading": "Загрузка версий",
        "loadError": "Не удалось загрузить версии",
        "loadErrorSummary": "Не удалось загрузить версии таймлайна",
        "emptyTitle": "Версий пока нет",
        "emptyDescription": "Сохраните версию, чтобы зафиксировать снимок последовательности, к которому можно вернуться.",
        "saveDialogTitle": "Сохранить версию",
        "nameLabel": "Название (необязательно)",
        "snapshotHelp": "Сохраняет снимок последовательности в текущем состоянии.",
        "restoreQuestion": "Восстановить?",
        "restoreVersionQuestion": "Восстановить v{{version}}?",
        "restoreDescription": "Текущие дорожки, клипы и маркеры будут заменены этим снимком.",
        "restoreHelp": "Сначала сохраняется снимок текущего состояния, поэтому восстановление можно отменить из этого списка.",
        "deleteQuestion": "Удалить?",
        "deleteVersionQuestion": "Удалить v{{version}}?",
        "deleteWarning": "Это действие нельзя отменить."
      },
      "tools": {
        "select": "Выделение",
        "cut": "Разрезать",
        "ripple": {
          "label": "Монтаж со сдвигом",
          "description": "Перетащите край. Последующие клипы сдвигаются, и пробел не образуется"
        },
        "rippleDescription": "Обрезка и удаление закрывают пробел",
        "dropMode": "Режим вставки",
        "overwrite": "Перезапись",
        "overwriteDescription": "Вставка заменяет то, что перекрывает",
        "insert": "Вставка",
        "insertDescription": "Вставка сдвигает последующие клипы вправо (или Ctrl+перетаскивание в любом режиме)",
        "overlap": "Наложение",
        "overlapDescription": "Вставка накладывается с перекрёстным переходом",
        "snap": "Привязка",
        "snapDescription": "Удерживайте Alt при перетаскивании, чтобы отключить",
        "bars": "Такты",
        "barsDescription": "Линейка считает такты и доли, а не секунды",
        "gridDivision": "Деление сетки",
        "linked": "Связь",
        "linkedDescription": "Видео и его звук перемещаются вместе",
        "follow": "Следовать",
        "followDescription": "Дорожки прокручиваются, чтобы указатель воспроизведения оставался в поле зрения",
        "trackSelect": {
          "label": "Выделение дорожки",
          "description": "Щёлкните, чтобы выделить все клипы начиная с этого места. Shift: только эта дорожка"
        },
        "trackSelectBackward": {
          "label": "Выделение дорожки назад",
          "description": "Щёлкните, чтобы выделить все клипы до этого места. Shift: только эта дорожка"
        },
        "roll": {
          "label": "Прокатка склейки",
          "description": "Перетащите склейку. Соседний клип теряет столько, сколько получает этот"
        },
        "rateStretch": {
          "label": "Растяжение скорости",
          "description": "Перетащите край. Скорость клипа меняется, чтобы заполнить новую длину"
        },
        "slip": {
          "label": "Сдвиг содержимого",
          "description": "Перетащите клип, чтобы изменить воспроизводимую часть источника"
        },
        "slide": {
          "label": "Скольжение",
          "description": "Перетащите клип вдоль дорожки. Соседние клипы обрезаются следом"
        },
        "hand": {
          "label": "Рука",
          "description": "Перетащите, чтобы прокрутить таймлайн"
        },
        "zoom": {
          "label": "Масштаб",
          "description": "Щёлкните, чтобы приблизить в этой точке. Alt+щелчок отдаляет"
        }
      }
    }
  },
  "i18n-next6": {
    "common": {
      "back": "Назад",
      "cancel": "Отмена",
      "delete": "Удалить",
      "save": "Сохранить",
      "search": "Поиск"
    },
    "preview": {
      "autoQuality": "Авто ({{quality}})",
      "exitFullscreen": "Выйти из полноэкранного режима",
      "framesPerSecond_one": "{{count}} fps",
      "framesPerSecond_few": "{{count}} fps",
      "framesPerSecond_many": "{{count}} fps",
      "framesPerSecond_other": "{{count}} fps",
      "full": "Полное",
      "fullscreen": "Полный экран",
      "half": "Половина",
      "goToStart": "В начало",
      "goToEnd": "В конец",
      "loop": "Цикл",
      "loopOnDescription": "Цикл включён: воспроизведение повторяет диапазон от точки входа до точки выхода",
      "loopPlayback": "Зациклить воспроизведение",
      "mute": "Выключить звук",
      "nextClipBoundary": "Следующая граница клипа",
      "pause": "Пауза",
      "play": "Воспроизвести",
      "previewArea": "Область предпросмотра",
      "previewQuality": "Качество предпросмотра",
      "previousClipBoundary": "Предыдущая граница клипа",
      "quarter": "Четверть",
      "scrubTimeline": "Прокрутка таймлайна",
      "showMatte": "Показать маску",
      "showSubjectMatte": "Показать маску объекта выбранного клипа вместо кадра",
      "stepBackOneFrame": "На кадр назад",
      "stepForwardOneFrame": "На кадр вперёд",
      "stop": "Стоп",
      "stopAndReturnToStart": "Остановить и вернуться в начало",
      "transport": "Транспорт",
      "unmute": "Включить звук",
      "volume": "Громкость"
    },
    "trackHeader": {
      "clickToRename": "Щёлкните, чтобы переименовать",
      "deleteTrack": "Удалить дорожку",
      "deleteTrackQuestion": "Удалить дорожку?",
      "dragToReorder": "Перетащите, чтобы изменить порядок дорожки",
      "duplicateTrack": "Дублировать дорожку",
      "editInstrument": "Изменить инструмент",
      "effectsChainEmpty": "Цепочка эффектов (пусто)",
      "effectsChain_one": "Цепочка эффектов ({{count}} эффект)",
      "effectsChain_few": "Цепочка эффектов ({{count}} эффекта)",
      "effectsChain_many": "Цепочка эффектов ({{count}} эффектов)",
      "effectsChain_other": "Цепочка эффектов ({{count}} эффекта)",
      "hideEffectsChain": "Скрыть цепочку эффектов",
      "hideTrack": "Скрыть дорожку",
      "insertTrackAbove": "Вставить дорожку {{type}} выше",
      "insertTrackBelow": "Вставить дорожку {{type}} ниже",
      "instrumentFor": "Инструмент для {{name}}",
      "presetFor": "Пресет для {{name}}",
      "lockTrack": "Заблокировать дорожку",
      "moveToFolder": "Переместить в {{name}}",
      "mute": "Выключить звук",
      "newFolderWithTrack": "Новая папка с этой дорожкой",
      "notTargetedDescription": "Не целевая: правки в позиции указателя и вставка пропускают эту дорожку. Щёлкните, чтобы сделать целевой.",
      "removeFromFolder": "Убрать из папки",
      "rename": "Переименовать",
      "reorderTrack": "Изменить порядок: {{name}}",
      "resizeTrackHeight": "Изменить высоту дорожки",
      "showEffectsChain": "Показать цепочку эффектов",
      "showTrack": "Показать дорожку",
      "solo": "Соло",
      "syncLockOffDescription": "Синхронизация выключена: сдвиги на других дорожках не затрагивают эту. Щёлкните, чтобы включить.",
      "syncLockOnDescription": "Синхронизация включена: сдвиги на других дорожках перемещают и эту. Щёлкните, чтобы выключить.",
      "targetTrack": "Целевая дорожка {{type}} {{index}}",
      "targetedDescription": "Целевая: правки в позиции указателя, правки из источника и вставка используют эту дорожку. Щёлкните, чтобы снять выбор.",
      "trackAndClipsDeleted": "Дорожка «{{name}}» и все её клипы удалены.",
      "trackName": "Название дорожки: {{name}}",
      "trackTypeIndex": "Дорожка {{type}} {{index}}",
      "turnSyncLockOff": "Выключить синхронизацию",
      "turnSyncLockOn": "Включить синхронизацию",
      "typeIndex": "{{type}} {{index}}",
      "unlockToDelete": "Разблокируйте дорожку «{{name}}» и её клипы, чтобы удалить её",
      "unlockTrack": "Разблокировать дорожку",
      "unmute": "Включить звук",
      "unsolo": "Снять соло"
    }
  },
  "i18n-next15": {
    "wavetable": {
      "decoding": "Декодирование…",
      "decodeFailed": "Ошибка декодирования: {{error}}",
      "audioMetadata": "{{duration}} с · {{sampleRate}} Гц · {{samples}} сэмплов",
      "maxFrames_one": "Максимум {{count}} кадр",
      "maxFrames_few": "Максимум {{count}} кадра",
      "maxFrames_many": "Максимум {{count}} кадров",
      "maxFrames_other": "Максимум {{count}} кадра",
      "close": "Закрыть",
      "drawTab": "Рисование",
      "importAudio": "Импорт аудио",
      "name": "Имя",
      "readOnlyHint": "Только чтение (заводская). Создайте копию для редактирования.",
      "drawHint": "Перетаскивайте, чтобы рисовать выбранный кадр. POS плавно переходит между кадрами при воспроизведении.",
      "seed": "Сид",
      "sine": "Синус",
      "saw": "Пила",
      "square": "Меандр",
      "triangle": "Треугольник",
      "pen": "Перо",
      "smooth": "Сгладить",
      "snap": "Привязка",
      "clear": "Очистить",
      "updateTable": "Обновить таблицу",
      "createTable": "Создать таблицу",
      "file": "Файл",
      "singleCycle": "Один цикл",
      "autoDetect": "Автоопределение",
      "fixedLength": "Фиксированная длина",
      "cycle": "Цикл",
      "samplesPerFrame": "сэмплов / кадр",
      "loadAudioToBegin": "Загрузите аудиофайл, чтобы начать",
      "audioModeHelp": "Один цикл: весь клип = 1 кадр. Автоопределение: оценка высоты тона, нарезка по циклам. Фиксированная длина: нарезка каждые N сэмплов. До {{count}} кадров.",
      "loadFrames": "Загрузить кадры →",
      "previousPreset": "Предыдущий пресет",
      "presetName": "Имя пресета",
      "preset": "Пресет",
      "custom": "Пользовательский",
      "factory": "Заводские",
      "user": "Пользовательские",
      "unsavedChanges": "Несохранённые изменения",
      "nextPreset": "Следующий пресет",
      "browse": "Обзор",
      "save": "Сохранить",
      "scope": "Осциллограф",
      "spectrum": "Спектр",
      "midi": "MIDI",
      "voices_one": "Голос",
      "voices_few": "Голоса",
      "voices_many": "Голосов",
      "voices_other": "Голоса",
      "eqLabel": "Четырёхполосный параметрический эквалайзер",
      "fourBand": "4 полосы",
      "bypass": "Обход",
      "autoEqTitle": "Авто-EQ: подогнать спектр под референс",
      "selectEqBand": "Выбрать полосу EQ",
      "selectEqBandNumber": "Выбрать полосу EQ {{count}}",
      "eqResponseLabel": "АЧХ эквалайзера. Перетаскивайте узлы, чтобы задать частоту и усиление.",
      "eqCorrectionTitle": "Коррекция, которая точно совпала бы с референсом",
      "bypassedSuffix": ", в обходе",
      "eqBandDetails": "Полоса EQ {{count}}, {{frequency}}, {{gain}}, Q {{q}}{{state}}",
      "eqBandInstructions": "Полоса {{count}}: перетаскивание — частота / усиление · прокрутка — Q · Shift — точно · двойной щелчок — сброс",
      "enableEqBand": "Включить полосу EQ {{count}}",
      "bandNumber": "Полоса {{count}}",
      "lowShelf": "Низкая полка",
      "bell": "Колокол",
      "highShelf": "Высокая полка",
      "resetSelectedBand": "Сбросить выбранную полосу",
      "reset": "Сбросить"
    },
    "progressionBrowser": {
      "label": "Браузер аккордовых последовательностей",
      "title": "Аккордовые последовательности",
      "inKey": "в тональности {{key}}",
      "keyLabel": "Тональность",
      "searchLabel": "Поиск аккордовых последовательностей",
      "searchPlaceholder": "Поиск по настроению, ступеням или аккорду",
      "random": "Случайная",
      "done": "Готово",
      "familyLabel": "Семейство последовательностей",
      "all": "Все",
      "listLabel": "Аккордовые последовательности",
      "barCount_one": "{{count}} такт",
      "barCount_few": "{{count}} такта",
      "barCount_many": "{{count}} тактов",
      "barCount_other": "{{count}} такта",
      "chordCount_one": "{{count}} аккорд",
      "chordCount_few": "{{count}} аккорда",
      "chordCount_many": "{{count}} аккордов",
      "chordCount_other": "{{count}} аккорда",
      "noMatches": "Нет подходящих последовательностей.",
      "footer": "Щёлкните для загрузки · ↑ ↓ перемещение по списку · Загрузка заменяет {{target}} · Enter / Esc закрывает"
    }
  },
  "i18n-next20": {
    "chordEditor": {
      "selected": "ВЫБРАНО",
      "root": "ТОНИКА",
      "type": "ТИП",
      "previousInversion": "Предыдущее обращение",
      "inversion_one": "ОБР {{count}}",
      "inversion_few": "ОБР {{count}}",
      "inversion_many": "ОБР {{count}}",
      "inversion_other": "ОБР {{count}}",
      "nextInversion": "Следующее обращение",
      "delete": "УДАЛИТЬ"
    },
    "bassPatchBrowser": {
      "title": "Патчи BL-1",
      "glyphLegend": "волна · фильтр · огиб. · lfo",
      "timelineAuditionHint": "Таймлайн проигрывает патч.",
      "shortAuditionHint": "При выборе звучит короткая басовая партия.",
      "keysAuditionHint": "Играйте на клавишах, чтобы прослушать патчи.",
      "wave": "Волна",
      "filter": "Фильтр",
      "env": "ОГИБ.",
      "lfo": "LFO",
      "reso": "Резон.",
      "sustain": "Сустейн",
      "lfoDepth": "Глубина LFO",
      "off": "выкл.",
      "envelope": "A / D / R"
    },
    "kitMixPanel": {
      "label": "Автомикс набора",
      "title": "МИКС НАБОРА",
      "listening": "АНАЛИЗ {{percent}}%",
      "error": "ОШИБКА {{before}} → {{after}} дБ",
      "needsTwoPads": "НУЖНЫ ДВА ЗВУЧАЩИХ ПЭДА",
      "playThenLearn": "СЫГРАЙТЕ НАБОР, ЗАТЕМ ОБУЧИТЕ",
      "reference": "Референс микса набора",
      "amountTitle": "Какую долю подобранных изменений уровня применить",
      "amount": "Степень микса набора",
      "stop": "СТОП",
      "relearn": "ПЕРЕОБУЧИТЬ",
      "learn": "ОБУЧИТЬ",
      "apply": "ПРИМЕНИТЬ",
      "undo": "ОТМЕНИТЬ",
      "spectrumLabel": "Спектр набора в сравнении с референсом",
      "padMovesLabel": "Изменения уровня пэдов",
      "kitEnergy": "{{percent}}% энергии набора",
      "hold": "УДЕРЖАНИЕ"
    }
  },
  "i18n-next24": {
    "presetBrowser": {
      "mode": {
        "kept": "СОХРАНЁН",
        "audition": "ПРОСЛУШИВАНИЕ",
        "variant": "ВАРИАНТ",
        "bKept": "B · СОХРАНЁН"
      },
      "dialogLabel": "Браузер пресетов",
      "search": "Поиск",
      "searchPresets": "Поиск пресетов",
      "role": "Роль",
      "character": "Характер",
      "collection": "Коллекция",
      "favorites": "избранное",
      "user": "пользовательские",
      "itemCount": "{{visible}} из {{total}}",
      "noMatches": "Ничего не соответствует этим фильтрам. Снимите один из фильтров, чтобы увидеть больше.",
      "removeFavorite": "Удалить {{name}} из избранного",
      "addFavorite": "Добавить {{name}} в избранное",
      "untagged": "без тегов",
      "keep": "ОСТАВИТЬ",
      "revert": "ВЕРНУТЬ",
      "vary": "ВАРЬИРОВАТЬ",
      "phrase": "фраза",
      "close": "ЗАКРЫТЬ",
      "trackDeviceStarting": "Устройство дорожки запускается.",
      "auditionPhraseOnSelect": "При выборе звучит короткая фраза.",
      "playKeysToHear": "Играйте на клавишах, чтобы прослушать пресеты.",
      "wave": "Волна",
      "filter": "Фильтр",
      "off": "выкл.",
      "resonance": "Резон.",
      "sustain": "Сустейн",
      "lfoDepth": "Глубина LFO"
    },
    "wavetable": {
      "library": "БИБЛИОТЕКА",
      "tableCount_one": "{{count}} ТАБЛИЦА",
      "tableCount_few": "{{count}} ТАБЛИЦЫ",
      "tableCount_many": "{{count}} ТАБЛИЦ",
      "tableCount_other": "{{count}} ТАБЛИЦЫ",
      "new": "НОВАЯ",
      "searchTables": "поиск таблиц",
      "factory": "ЗАВОДСКИЕ",
      "user": "ПОЛЬЗОВАТЕЛЬСКИЕ",
      "duplicate": "дублировать",
      "rename": "переименовать",
      "delete": "удалить"
    },
    "reverb": {
      "return": "ВОЗВРАТ {{source}}",
      "liveTail": "ХВОСТ В РЕАЛЬНОМ ВРЕМЕНИ",
      "stereoLevel": "СТЕРЕОУРОВЕНЬ",
      "history": "ИСТОРИЯ 3 с",
      "stereoCorrelationStatus": "Стереокорреляция {{status}}",
      "unavailableInSilence": "недоступна в тишине",
      "visualDescription": "{{source}} {{state}}. Левый возврат {{left}}, правый возврат {{right}}. Стереокорреляция {{correlation}}.",
      "active": "активен",
      "off": "выкл.",
      "bypassed": "в обходе",
      "visualStereoReverb": "Визуальный стереоревербератор{{context}}",
      "contextSuffix": ", {{context}}",
      "title": "РЕВЕРБЕРАЦИЯ",
      "padSend": "ПОСЫЛ ПЭДА",
      "sendOff": "ПОСЫЛ ВЫКЛ.",
      "stereo": "СТЕРЕО",
      "bypass": "ОБХОД",
      "stereoReverbTail": "Стереохвост реверберации",
      "leftReturn": "ВОЗВРАТ L",
      "rightReturn": "ВОЗВРАТ R",
      "stereoCorrelation": "Стереокорреляция",
      "correlationTooltip": "Корреляция L/R обработанного сигнала: +1 — моно, 0 — декоррелирован, −1 — противоположная полярность",
      "correlation": "КОРРЕЛЯЦИЯ",
      "sharedBusNote": "ВОЗВРАТ ОБЩЕЙ ШИНЫ · НАСТРОЙКИ ПРИМЕНЯЮТСЯ К ЭТОМУ ПЭДУ"
    }
  },
  "timeline": {
    "timecode": {
      "currentTime": "Текущее время",
      "editAria": "{{label}}. Щёлкните, чтобы ввести время или смещение",
      "editTitle": "Щёлкните, чтобы ввести таймкод или +/- кадры для перемещения"
    }
  },
  "i18n-next44-fablesynth-controls": {
    "controlMenu": {
      "actions": "Действия с регулятором",
      "setModulationSource": "Задать источник модуляции",
      "routePolarity": "Полярность маршрута",
      "bipolar": "биполярная",
      "remove": "Удалить {{route}}"
    },
    "deviceTabs": {
      "pages": "Страницы {{device}}",
      "edit": "ПРАВКА",
      "fx": "ЦЕПЬ FX",
      "lab": "ЛАБ",
      "padFx": "FX ПЭДА",
      "groupFx": "FX ГРУППЫ"
    },
    "knob": {
      "control": "Регулятор {{label}}"
    },
    "modSourceChip": {
      "dragToControl": "Перетащите {{source}} на регулятор"
    },
    "powerButton": {
      "power": "Питание"
    },
    "stepper": {
      "previous": "Назад",
      "next": "Далее"
    },
    "vSlider": {
      "wavetablePosition": "Позиция в волновой таблице",
      "position": "ПОЗ"
    },
    "dynamics": {
      "low": "НИЗ",
      "mid": "СЕР",
      "high": "ВЕРХ",
      "active": "активен",
      "bypassed": "в обходе",
      "ottAria": "OTT {{state}}. Усиление обработанного сигнала (низ, середина, верх): {{gains}} дБ.",
      "compressorAria": "Компрессор {{state}}. Вход {{input}}, выход {{output}} dBFS. Подавление усиления {{reduction}} дБ.",
      "audioActivity": "Активность аудио: {{kind}}",
      "input": "ВХОД",
      "output": "ВЫХОД",
      "auto": "АВТО",
      "autoCompensation": "Измеренная автоматическая компенсация уровня",
      "gainReduction": "Подавление усиления до автоматической компенсации"
    },
    "autoComp": {
      "listening": "АНАЛИЗ {{percent}}%",
      "fitStatus": "{{threshold}} дБ · {{ratio}}:1 · {{attack}}/{{release}} мс · ≈{{gainReduction}} дБ GR{{bpm}}{{estimate}}{{tooQuiet}}",
      "estimate": "ОЦЕНКА",
      "tooQuiet": "СЛИШКОМ ТИХО ДЛЯ ЭТОГО СТИЛЯ",
      "playThenLearn": "ИГРАЙТЕ, ЗАТЕМ ОБУЧИТЕ",
      "style": "Стиль автокомпрессии",
      "depthHelp": "Масштабирует подавление усиления стиля",
      "depth": "Глубина автокомпрессии",
      "histogram": "Гистограмма входного уровня, порог {{threshold}} дБ",
      "stop": "СТОП",
      "relearn": "ПЕРЕОБУЧИТЬ",
      "learn": "ОБУЧИТЬ",
      "apply": "ПРИМЕНИТЬ",
      "undo": "ОТМЕНИТЬ",
      "styles": {
        "glue": "СКЛЕЙКА",
        "glueHint": "Мягкое склеивание шины, транзиенты проходят",
        "punch": "УДАР",
        "punchHint": "Медленная атака пропускает удар, быстрое восстановление",
        "level": "УРОВЕНЬ",
        "levelHint": "Выровнять партию, которая скачет между громким и тихим",
        "peaks": "ПИКИ",
        "peaksHint": "Ловить только самые громкие удары",
        "squash": "СЖАТИЕ",
        "squashHint": "Плотная, заметная «накачка»"
      }
    },
    "autoEq": {
      "noSignalTap": "НЕТ ОТВОДА СИГНАЛА",
      "listening": "АНАЛИЗ {{percent}}%",
      "moves": "{{change}} дБ ИЗМЕНЕНИЙ",
      "playThenLearn": "ИГРАЙТЕ, ЗАТЕМ ОБУЧИТЕ",
      "reference": "Эталон автоэквалайзера",
      "amountHelp": "Какую часть измеренной разницы исправить",
      "amount": "Степень автоэквалайзера",
      "stop": "СТОП",
      "relearn": "ПЕРЕОБУЧИТЬ",
      "learn": "ОБУЧИТЬ",
      "apply": "ПРИМЕНИТЬ",
      "undo": "ОТМЕНИТЬ",
      "references": {
        "mix": "МИКС · СОВРЕМЕННЫЙ",
        "mixHint": "Сбалансированный наклон мастера для клубной/электронной музыки",
        "warm": "МИКС · ТЁПЛЫЙ",
        "warmHint": "Более тёмный верх, более плотный низ",
        "bright": "МИКС · ЯРКИЙ",
        "brightHint": "Выраженная presence и воздух",
        "dub": "МИКС · ДАБ",
        "dubHint": "Глубокий саб, мягкий и тёмный верх",
        "pink": "РОВНЫЙ · РОЗОВЫЙ",
        "pinkHint": "Равная энергия на октаву",
        "drums": "ПАРТИЯ · БАРАБАНЫ",
        "drumsHint": "Вес бочки, плотная середина, открытый верх",
        "bass": "ПАРТИЯ · БАС",
        "bassHint": "Плотный низ, мало верха",
        "lead": "ПАРТИЯ · ЛИД",
        "leadHint": "Акцент на середине, не мешает басу",
        "pad": "ПАРТИЯ · ПЭД",
        "padHint": "Мягкий и широкий, низ ослаблен"
      }
    },
    "chorus": {
      "title": "Хорус",
      "stereo": "СТЕРЕО",
      "dry": "СУХОЙ",
      "bypass": "ОБХОД",
      "active": "активен",
      "bypassed": "в обходе",
      "aria": "Хорус {{state}}. Предпросмотр модуляции за две секунды, а не живой индикатор. Частота {{rate}} Гц. Задержка слева 12 плюс-минус {{left}} миллисекунд; задержка справа 17 плюс-минус {{right}} миллисекунд. Микс {{mix}} процентов.",
      "modulation": "МОДУЛЯЦИЯ",
      "delay": "ЗАДЕРЖКА"
    }
  },
  "i18n-next45-fablesynth-effects": {
    "common": {
      "active": "активно",
      "bright": "ярко",
      "bypass": "ОБХОД",
      "bypassed": "в обходе",
      "dark": "темно",
      "neutral": "нейтрально",
      "remove": "удалить"
    },
    "drive": {
      "ariaLabel": "Драйв",
      "chartAriaLabel": "Сатурация {{type}} {{state}}, величина {{amount}} %, микс {{mix}} %. Тон {{tone}}. Передаточная кривая и тональный отклик обработанного сигнала.",
      "hardClipping": "Жёсткий клиппинг",
      "saturation": "4× САТУРАЦИЯ",
      "saturationType": "Тип сатурации",
      "smoothClipping": "Плавный мягкий клиппинг",
      "tapeSaturation": "Мягкая ленточная сатурация",
      "transferMix": "ПЕРЕДАЧА / МИКС",
      "wetTone": "ТОН ОБРАБОТКИ"
    },
    "dynamics": {
      "autoCompTitle": "Автокомпрессия: определить уровень входа и настроить компрессор",
      "autoGainFootnote": "АВТОУСИЛЕНИЕ · GR ДО АВТО · ИСТОРИЯ ~3 с",
      "compressorAriaLabel": "Компрессор",
      "input": "ВХ",
      "keyedFootnote": "ПО КЛЮЧУ · БЕЗ АВТОУСИЛЕНИЯ · GR ОТ КЛЮЧА",
      "levelGain": "УРОВЕНЬ / ± УСИЛЕНИЕ",
      "ottAriaLabel": "Многополосная динамика OTT",
      "ottFootnote": "120 Гц / 2,5 кГц · УСИЛЕНИЕ ОБРАБОТКИ ДО АВТО · ОБЗОР ±24 дБ",
      "output": "ВЫХ",
      "sidechainOffline": "ТОЛЬКО SQ-4 — ЗДЕСЬ НЕТ КЛЮЧА",
      "sidechain": "САЙДЧЕЙН",
      "sidechainSource": "Источник сайдчейна компрессора",
      "softKnee": "МЯГКОЕ КОЛЕНО",
      "threeBand": "3 ПОЛОСЫ"
    },
    "envelope": {
      "pages": "Страницы {{title}}"
    },
    "filter": {
      "controls": "Элементы управления фильтром",
      "power": "Питание {{filter}}",
      "title": "ФИЛЬТРЫ"
    },
    "keyboard": {
      "legato": "легато",
      "legatoTitle": "ЛЕГАТО: при смене ноты в моно огибающие продолжают работать; если выключено, они перезапускаются",
      "monoMode": "режим моно",
      "octaveDown": "на октаву ниже",
      "octaveUp": "на октаву выше"
    },
    "lab": {
      "ariaLabel": "Экспериментальные эффекты",
      "chartAriaLabel": "Схема параметров {{name}}, не живой индикатор",
      "tagline": {
        "crush": "ДЕЦИМАТОР БИТОВ И ЧАСТОТЫ, ДРОЖАЩИЙ ТАКТ",
        "reso": "ЧЕТЫРЕ ГРЕБЕНЧАТЫХ ФИЛЬТРА ЗВУЧАТ АККОРДОМ",
        "shift": "СДВИГ ЧАСТОТЫ, СПИРАЛЬНЫЕ ЭХО 1/16",
        "spray": "ОБЛАКО ГРАНУЛ С ВЫСОТОЙ, РАЗБРОС + РЕВЕРС",
        "glitch": "ПОВТОР ДОЛЕЙ ПО ТЕМПУ С ДРЕЙФОМ ЛЕНТЫ"
      }
    },
    "lfo": {
      "show": "показать LFO {{number}}",
      "slot": "Слот LFO {{slot}}"
    },
    "matrix": {
      "addRoute": "ДОБАВИТЬ МАРШРУТ",
      "empty": "Маршрутов модуляции пока нет.",
      "macros": "Макросы",
      "polarityTitle": "UNI смещает в одну сторону, BI — в обе",
      "removeRoute": "Удалить маршрут {{route}}",
      "routeAmount": "Глубина маршрута {{route}}",
      "routeAuxSource": "Доп. источник маршрута {{route}}",
      "routeDestination": "Назначение маршрута {{route}}",
      "routePolarity": "Полярность маршрута {{route}}",
      "routeSource": "Источник маршрута {{route}}",
      "routes": "Маршруты модуляции",
      "sources": "Источники модуляции",
      "title": "МАТРИЦА МОДУЛЯЦИИ"
    },
    "osc": {
      "editWavetable": "изменить волновую таблицу",
      "importDrawWavetable": "импортировать / нарисовать волновую таблицу"
    },
    "echo": {
      "beatDivision": "Доля такта для эха",
      "chartAriaDelayLabel": "{{effect}} {{state}}. Время {{time}}. Левый возврат {{left}}, правый возврат {{right}}.",
      "chartAriaTapeLabel": "{{effect}} {{state}}. Время {{time}}. Левый возврат {{left}}, правый возврат {{right}}. Дрейф ленты {{drift}}.",
      "delay": "Задержка",
      "driftTitle": "Фактическая модуляция головки задержки от детонации",
      "drift": "ДРЕЙФ",
      "history": "ИСТОРИЯ ~3 с",
      "levelDrift": "УРОВЕНЬ / ДРЕЙФ",
      "liveReturn": "ЖИВОЙ ВОЗВРАТ",
      "pingPongReturn": "ВОЗВРАТ ПИНГ-ПОНГ",
      "returnAndDrift": "Возврат и дрейф стереоленточного эха",
      "routing": "Маршрутизация эха",
      "pingPong": "ПИНГ-ПОНГ",
      "stereo": "СТЕРЕО",
      "stereoTapeEcho": "Стереоленточное эхо",
      "sync": "СИНХР",
      "syncedTimeTitle": "Время следует выбранной доле такта",
      "tapeEcho": "Ленточное эхо",
      "time": "ВРЕМЯ",
      "visualizerAriaLabel": "Визуализатор {{name}}"
    },
    "wavetable": {
      "frames": "Кадры",
      "deleteFrame": "Удалить кадр",
      "addFrame": "Добавить кадр"
    },
    "limiter": {
      "ariaLabel": "Лимитер",
      "caption": "Потолок {{ceiling}} дБ",
      "displayAria": "Лимитер: пик входа {{input}} дБ, пик выхода {{output}} дБ, подавление усиления {{reduction}} дБ"
    }
  },
  "i18n-next48": {
    "common": {
      "audio": "АУДИО",
      "browse": "ОБЗОР",
      "off": "ВЫКЛ",
      "output": "ВЫХОД",
      "save": "СОХРАНИТЬ",
      "scope": "ОБЛАСТЬ",
      "unsavedChanges": "несохранённые изменения"
    },
    "knob": {
      "control": "Регулятор {{label}}"
    },
    "stepper": {
      "next": "Далее",
      "previous": "Назад"
    },
    "slider": {
      "wavetablePosition": "Позиция в волновой таблице"
    },
    "filter": {
      "power": "Питание фильтра",
      "title": "ФИЛЬТР"
    },
    "modulation": {
      "destination": "Назначение модуляции {{route}}",
      "envDecay": "СПАД ОГИБ. МОД. {{value}}",
      "routeHint": "НАПРАВЬТЕ ИСТОЧНИК НА ЛЮБОЙ ПАРАМЕТР ПЭДА",
      "source": "Источник модуляции {{route}}",
      "title": "МОД"
    },
    "pads": {
      "hint": "НАЖМИТЕ, ЧТОБЫ ПРОСЛУШАТЬ · ДВОЙНОЙ ЩЕЛЧОК ПО ИМЕНИ — ПЕРЕИМЕНОВАТЬ",
      "rename": "Переименовать пэд {{number}}",
      "selectedOutput": "Выход выбранного пэда",
      "title": "ПЭДЫ"
    },
    "patch": {
      "label": "ПАТЧ",
      "name": "Имя патча",
      "next": "Следующий патч",
      "padPatch": "ПАТЧ ПЭДА",
      "previous": "Предыдущий патч",
      "selection": "Выбор патча"
    },
    "kit": {
      "label": "НАБОР",
      "name": "Имя набора",
      "next": "Следующий набор",
      "previous": "Предыдущий набор",
      "selection": "Выбор набора"
    },
    "fx": {
      "delay": "ЗАДЕРЖКА",
      "group": "ЭФФЕКТЫ ГРУППЫ",
      "groupChannelStrip": "Канальная линейка группы ударных DR-1",
      "groupChannelStripTitle": "КАНАЛЬНАЯ ЛИНЕЙКА ГРУППЫ УДАРНЫХ",
      "pad": "ЭФФЕКТЫ ПЭДА",
      "padInsert": "ВСТАВКА ЭФФЕКТОВ ПЭДА",
      "pingPong": "ПИНГ-ПОНГ",
      "postMix": "ПОСЛЕ МИКСА",
      "power": "Питание {{label}}",
      "scope": "Область эффектов",
      "selectedPadEffects": "Эффекты выбранного пэда DR-1",
      "useGroupToLearn": "ДЛЯ ОБУЧЕНИЯ ИСПОЛЬЗУЙТЕ ЭФФЕКТЫ ГРУППЫ"
    },
    "bass": {
      "voiceMode": "МОНО · ПОСЛЕДНЯЯ НОТА\nГЛИССАНДО ИДЁТ ПО ОГИБАЮЩИМ"
    },
    "keys": {
      "key": "Клавиша {{number}}",
      "playingHint": "ЛЕГАТО = ГЛИССАНДО · SHIFT = АКЦЕНТ",
      "startHint": "НАЖМИТЕ КЛАВИШУ, ЧТОБЫ ЗАПУСТИТЬ УСТРОЙСТВО",
      "title": "КЛАВИШИ"
    }
  },
  "i18n-next59": {
    "tracks": {
      "addTrack": "Добавить дорожку",
      "track": "Дорожка",
      "newTrackFolder": "Новая папка дорожек",
      "types": {
        "video": "Видео",
        "audio": "Аудио",
        "overlay": "Наложение",
        "subtitle": "Субтитры",
        "midi": "MIDI",
        "chord": "Дорожка аккордов"
      }
    },
    "rangeMenu": {
      "cut": "Вырезать секцию",
      "copy": "Копировать секцию",
      "paste": "Вставить секцию по указателю воспроизведения",
      "delete": "Удалить секцию",
      "insertSilence": "Вставить тишину",
      "duplicate": "Дублировать секцию",
      "clear": "Очистить диапазон",
      "overlay": "Выделенный диапазон на всех дорожках",
      "splitAtEdges": "Разрезать клипы по краям диапазона",
      "setLocators": "Задать точки входа и выхода по диапазону"
    },
    "clipMenu": {
      "insertSilence": "Вставить тишину перед выделением",
      "deleteSection": "Удалить секцию на всех дорожках",
      "duplicateSection": "Дублировать секцию на всех дорожках",
      "splitAtPlayhead": "Разрезать по указателю воспроизведения",
      "editNotes": "Редактировать ноты",
      "editVideo": "Редактировать видео…",
      "duplicate": "Дублировать",
      "splitKeepNotes": "Разрезать, сохраняя переходящие ноты",
      "repeat": "Повторить…",
      "repeatTitle": "Повторить клип",
      "repeatConfirm": "Повторить",
      "renameConfirm": "Переименовать",
      "copies": "Копии",
      "rename": "Переименовать…",
      "renameTitle": "Переименовать клип",
      "name": "Название",
      "color": "Цвет…",
      "colorTitle": "Цвет клипа",
      "noColor": "Без цвета",
      "removeTransition": "Удалить переход",
      "crossFadeIn": "Плавный переход на входе",
      "removeFades": "Удалить фейды",
      "fadeInOut": "Плавное появление и затухание",
      "detectBeats": "Определить доли",
      "regenerateClip": "Сгенерировать заново как новый клип",
      "unlock": "Разблокировать",
      "lock": "Заблокировать",
      "enable": "Включить",
      "disable": "Отключить",
      "replaceClip": "Заменить клип…",
      "sendToWorkflow": "Отправить в рабочий процесс…",
      "sendClipsToWorkflow_one": "Отправить {{count}} клип в рабочий процесс…",
      "sendClipsToWorkflow_few": "Отправить {{count}} клипа в рабочий процесс…",
      "sendClipsToWorkflow_many": "Отправить {{count}} клипов в рабочий процесс…",
      "sendClipsToWorkflow_other": "Отправить {{count}} клипа в рабочий процесс…",
      "openNodeEditor": "Открыть в редакторе узлов",
      "unlink": "Отвязать",
      "delete": "Удалить"
    },
    "fadeShapes": {
      "fadeIn": "Форма появления",
      "fadeOut": "Форма затухания",
      "labels": {
        "linear": "Линейная",
        "sCurve": "S-кривая",
        "plus3dB": "+3 dB",
        "minus3dB": "-3 dB"
      },
      "hints": {
        "linear": "Равномерное изменение уровня.",
        "sCurve": "Плавно на обоих концах, прямо в середине.",
        "plus3dB": "Громче в середине — сохраняет уровень при перекрёстном переходе.",
        "minus3dB": "Тише в середине — тихая часть фейда длится дольше."
      }
    },
    "script": {
      "add": "Добавить сценарий",
      "remove": "Удалить сценарий"
    },
    "controls": {
      "timelineView": "Вид таймлайна",
      "timelineZoom": "Масштаб таймлайна",
      "zoomOut": "Уменьшить масштаб таймлайна",
      "horizontalZoom": "Масштаб по горизонтали",
      "zoomIn": "Увеличить масштаб таймлайна",
      "zoomToFit": "Вписать",
      "trackHeight": "Высота дорожки",
      "decreaseTrackHeight": "Уменьшить высоту дорожки",
      "verticalZoom": "Масштаб по вертикали",
      "increaseTrackHeight": "Увеличить высоту дорожки"
    },
    "folder": {
      "expand": "Развернуть папку {{name}}",
      "collapse": "Свернуть папку {{name}}",
      "name": "Имя папки: {{name}}",
      "renameHint": "Дважды щёлкните, чтобы переименовать папку",
      "trackCount_one": "{{count}} дорожка",
      "trackCount_few": "{{count}} дорожки",
      "trackCount_many": "{{count}} дорожек",
      "trackCount_other": "{{count}} дорожки",
      "options": "Параметры папки {{name}}",
      "rename": "Переименовать папку",
      "ungroup": "Разгруппировать дорожки"
    },
    "vst": {
      "desktopOnly": "VST-инструменты звучат в настольном приложении NodeTool. В браузере эта дорожка не воспроизводит звук.",
      "checking": "Поиск VST-хоста",
      "hostMissing": "VST-хост не установлен.",
      "plugin": "VST-инструмент",
      "choose": "Выберите плагин",
      "missingPlugin": "{{name}} (здесь не установлен)",
      "scanning": "Сканирование папок плагинов",
      "none": "В стандартных папках плагинов не найдено инструментов VST3.",
      "openWindow": "Открыть окно плагина",
      "closeWindow": "Закрыть окно плагина",
      "rescan": "Пересканировать",
      "hint": "Изменения звука в окне плагина сохраняются вместе с таймлайном. При воспроизведении клипы рендерятся через плагин."
    }
  },
  "i18n-next73": {
    "keyframe": {
      "at": "Ключевой кадр на {{time}}",
      "dragToMove": "Перетащите, чтобы переместить этот ключевой кадр"
    },
    "playhead": {
      "label": "Указатель воспроизведения"
    },
    "scrollbar": {
      "horizontal": "Прокрутка таймлайна по горизонтали"
    },
    "ruler": {
      "marker": "Маркер",
      "markerSeekHint": "{{label}} — щёлкните, чтобы перейти",
      "markerAt": "{{label}} на {{time}}",
      "deleteMarker": "Удалить маркер {{label}}",
      "barsHint": "Линейка тактов — щёлкните или перетащите, чтобы установить указатель воспроизведения",
      "timeHint": "Линейка времени — щёлкните или перетащите, чтобы установить указатель воспроизведения",
      "rangeStart": "Начало диапазона",
      "rangeEnd": "Конец диапазона"
    },
    "clip": {
      "fallbackName": "Клип {{id}}",
      "label": "{{name}}{{disabled}}",
      "disabled": "(отключён)",
      "fadeIn": "Появление {{seconds}} с",
      "fadeOut": "Затухание {{seconds}} с",
      "transitionLength": "Длительность перехода",
      "openEntranceAnimation": "Открыть настройки анимации появления",
      "openExitAnimation": "Открыть настройки анимации исчезновения",
      "openLoopAnimation": "Открыть настройки циклической и акцентной анимации",
      "loopHandle": "Перетащите, чтобы зациклить клип",
      "trimStart": "Подрезать начало клипа",
      "trimEnd": "Подрезать конец клипа",
      "locked": "Клип заблокирован"
    },
    "trackLane": {
      "locked": "Эта дорожка заблокирована.",
      "singleAsset": "Перетаскивайте на дорожку по одному ресурсу.",
      "unsupportedMedia": "Не удалось импортировать «{{name}}»: неподдерживаемый тип медиа.",
      "audio": "аудиодорожку",
      "videoOrOverlay": "видеодорожку или дорожку наложения",
      "incompatibleMedia": "Нельзя перетащить ресурс типа {{mediaType}} на дорожку типа {{trackType}} — используйте {{expected}}.",
      "textClipName": "Текст",
      "textClipContent": "Текст",
      "label": "Дорожка: {{name}}"
    },
    "tracks": {
      "region": "Область дорожек",
      "undo": "Отменить ({{shortcut}})",
      "undoLabel": "Отменить",
      "redo": "Повторить ({{shortcut}})",
      "redoLabel": "Повторить",
      "generate": "Сгенерировать",
      "keyboardShortcuts": "Сочетания клавиш (?)",
      "resizeHeaders": "Изменить ширину заголовков дорожек",
      "title": "Дорожки",
      "count": "Дорожек: {{count}}"
    }
  },
  "i18n-next79": {
    "clipTransform": {
      "transform": "Трансформация",
      "reset": "Сбросить",
      "rotate180": "Повернуть на 180°",
      "rotate90CW": "Повернуть на 90° по часовой",
      "rotate90CCW": "Повернуть на 90° против часовой",
      "flipHorizontal": "Отразить по горизонтали",
      "flipVertical": "Отразить по вертикали"
    },
    "reframeFocus": {
      "focusPoint": "Точка фокуса для кадрирования"
    },
    "tracking": {
      "selectSubject": "Выбрать объект для трекинга",
      "trackedSubject": "Отслеживаемый объект",
      "instructions": "Обведите объект. Enter создаёт рамку. Клавиши со стрелками перемещают её. Alt со стрелками меняет размер. Shift увеличивает шаг. Delete удаляет рамку. Escape завершает выбор."
    },
    "transformGizmo": {
      "handlesLabel": "Маркеры трансформации: стрелки перемещают клип (Shift — на 10 px), точка сбрасывает"
    }
  },
  "i18n-next77": {
    "bl1": {
      "ariaLabel": "Басовый синтезатор BL-1"
    },
    "wt1": {
      "ariaLabel": "Волновой синтезатор WT-1",
      "notPlaying": "Эта дорожка не воспроизводит WT-1."
    },
    "wt1Body": {
      "pagesLabel": "Страницы WT-1",
      "tabs": {
        "edit": "ПРАВКА",
        "fx": "ЦЕПЬ ЭФФЕКТОВ",
        "lab": "ЛАБ"
      },
      "panels": {
        "oscA": "OSC A",
        "oscB": "OSC B",
        "ampEnv": "AMP ENV",
        "modEnv": "MOD ENV"
      }
    },
    "fxDevice": {
      "ariaLabel": "Устройство {{name}}"
    },
    "fxControls": {
      "power": "Питание: {{label}}",
      "previous": "Назад",
      "next": "Далее"
    },
    "harmony": {
      "chordLane": {
        "ariaLabel": "Дорожка аккордов {{track}}: щёлкните пустое место, чтобы добавить аккорд",
        "chordAriaLabel": "Аккорд {{chord}}",
        "empty": "ЩЁЛКНИТЕ, ЧТОБЫ ДОБАВИТЬ АККОРД · ИЛИ ЗАГРУЗИТЕ ПРОГРЕССИЮ",
        "progression": "ПРОГРЕССИЯ",
        "snap": "Привязка аккордов",
        "bar": "ТАКТ",
        "beat": "ДОЛЯ",
        "target": "АККОРДЫ В ВИДИМЫХ ТАКТАХ"
      },
      "scaleStrip": {
        "title": "ЛАД",
        "modeLabel": "Режим лада",
        "modes": {
          "off": "ВЫКЛ",
          "key": "ТОНАЛЬНОСТЬ",
          "chords": "АККОРДЫ"
        },
        "keyField": "ТОНИКА",
        "keyAriaLabel": "Тоника лада",
        "homeField": "ОСНОВНОЙ",
        "scaleField": "ЛАД",
        "typeAriaLabel": "Тип лада",
        "autoOption": "АВТО",
        "keyHint": "ЗАПИСАННЫЕ НОТЫ ПРИВЯЗЫВАЮТСЯ ПРИ ВОСПРОИЗВЕДЕНИИ",
        "chordsHint": "КАЖДЫЙ АККОРД ЗАДАЁТ ЛАД · В ПРОМЕЖУТКАХ — ОСНОВНОЙ"
      },
      "chordRows": {
        "showNumerals": "Показывать римскими цифрами",
        "preview": "Предпросмотр",
        "tabHint": "Tab: следующий аккорд, Shift+Tab: предыдущий",
        "signature": "Размер",
        "chord": "Аккорд",
        "menu": "Действия с аккордами",
        "applyProgression": "Применить последовательность...",
        "detect": "Определить аккорды по выделению",
        "transpose": "Транспонировать аккорды...",
        "clear": "Очистить аккорды",
        "empty": "Аккордов пока нет. Попросите ассистента о последовательности или выберите её.",
        "selectClip": "Сначала выберите клип MIDI или аудио.",
        "noTimeline": "Ни одна таймлиния не открыта.",
        "pickerMode": "Набор аккордов",
        "triads": "Трезвучия",
        "sevenths": "Септаккорды",
        "symbol": "Обозначение аккорда",
        "semitones": "Полутоны",
        "transposeApply": "Транспонировать",
        "target": "ДОРОЖКА АККОРДОВ"
      }
    }
  },
  "i18n-next98": {
    "envelope": {
      "title": "ENV",
      "note": "ФИЛЬТР AD · AMP ADSR",
      "filter": "ФИЛЬТР",
      "accent": "АКЦЕНТ",
      "amp": "AMP"
    },
    "filter": {
      "title": "ФИЛЬТР",
      "responseLabel": "LFO + ENV → СРЕЗ"
    },
    "oscillator": {
      "title": "OSC"
    },
    "sub": {
      "title": "SUB",
      "shape": "ФОРМА",
      "octave": "ОКТ"
    }
  },
  "i18n-next107": {
    "drum": {
      "ampEnv": {
        "title": "AMP ENV",
        "note": "AHD · ONE-SHOT"
      },
      "devicePages": "Страницы DR-1",
      "tabs": {
        "edit": "ПРАВКА",
        "padFx": "FX ПЭДА",
        "groupFx": "FX ГРУППЫ"
      },
      "noise": {
        "title": "ШУМ/RING"
      },
      "oscillator": {
        "title": "OSC"
      },
      "pad": {
        "title": "ПЭД"
      },
      "pitchEnv": {
        "title": "PITCH ENV"
      },
      "position": "ПОЗ",
      "sample": {
        "title": "СЭМПЛ"
      },
      "fx": {
        "allPads": "ВСЕ 16 ПЭДОВ"
      },
      "kitBrowser": {
        "title": "Наборы DR-1",
        "glyphLegend": "бочка · малый · хай-хэт · томы",
        "audioOff": "Включите звук таймлайна, чтобы прослушать наборы.",
        "timelinePlaying": "Таймлайн воспроизводит набор.",
        "auditionPlaying": "При выборе играет однотактовый грув.",
        "playPads": "Играйте на пэдах, чтобы прослушать наборы.",
        "kick": "БОЧКА",
        "snare": "МАЛЫЙ",
        "hat": "ХАЙ-ХЭТ",
        "toms": "ТОМЫ",
        "kickDecay": "Затухание бочки",
        "snareDecay": "Затухание малого",
        "hatDecay": "Затухание хай-хэта",
        "tempo": "Темп"
      },
      "padPatchBrowser": {
        "title": "Патчи пэдов DR-1",
        "glyphLegend": "высота · амплитуда · фильтр · источник",
        "audioOff": "Включите звук таймлайна, чтобы прослушать патчи.",
        "timelinePlaying": "Таймлайн воспроизводит пэд.",
        "auditionPlaying": "При выборе звучат три удара выбранного пэда.",
        "playPad": "Сыграйте на пэде, чтобы прослушать патчи.",
        "pitch": "ВЫСОТА",
        "amp": "AMP",
        "filter": "ФИЛЬТР",
        "source": "ИСТОЧНИК",
        "pitchEnv": "Огибающая высоты",
        "ampDecay": "Затухание амплитуды",
        "oscSample": "Осц. / сэмпл",
        "noiseRing": "Шум / ring",
        "off": "выкл."
      }
    }
  },
  "i18n-next112-timeline": {
    "tracks": {
      "emptyHint": "Перетащите сюда медиафайлы из библиотеки или добавьте дорожку, чтобы начать."
    },
    "preview": {
      "failureSummary": "Ошибка предпросмотра таймлайна",
      "retry": "Повторить предпросмотр",
      "automaticRecoveryFailed": "Автоматическое восстановление не удалось. Ваш таймлайн не изменён.",
      "restarting": "Перезапуск предпросмотра…",
      "videoFailure": "Предпросмотр видео перестал декодироваться. Проверьте, что исходное видео доступно и воспроизводится.",
      "mediaFailure": "Не удалось загрузить медиафайлы предпросмотра. Проверьте подключение и исходный ресурс.",
      "rendererFailure": "Рендерер предпросмотра перестал работать. Повторите предпросмотр или перезагрузите вкладку.",
      "stale": "устарело",
      "bakeUnplayable": "запечённая версия не воспроизводится — живое 3D",
      "generating": "генерация…",
      "renderingUnavailable": "Рендеринг предпросмотра недоступен",
      "noMediaAt": "Нет медиа на {{seconds}} с"
    }
  },
  "i18n-next116": {
    "fableSynth": {
      "tabs": {
        "edit": "ПРАВКА",
        "fxChain": "ЦЕПОЧКА FX"
      },
      "pages": "Страницы {{device}}",
      "controls": {
        "noise": "Шум"
      },
      "wavetableEditor": {
        "title": "ВОЛНОВАЯ ТАБЛИЦА → {{oscillator}}"
      },
      "bass": {
        "lfo": "LFO",
        "lfoNote": "→ СРЕЗ · ПРИВЯЗКА К ТАКТУ",
        "accentSlide": "АКЦЕНТ · СЛАЙД",
        "accentHint": "VELOCITY ≥ ACC VEL = АКЦЕНТ · ПЕРЕКРЫТИЕ = СЛАЙД"
      },
      "effects": {
        "drive": "Драйв",
        "chorus": "Хорус"
      },
      "actions": {
        "ok": "OK"
      },
      "presetBrowser": {
        "title": "Пресеты WT-1"
      }
    }
  },
  "i18n-next119": {
    "trackLane": {
      "addText": "Добавить текст",
      "addMidiClip": "Добавить MIDI-клип",
      "addGeneratedClipHere": "Добавить сюда сгенерированный клип…",
      "closeGap": "Убрать промежуток",
      "addBlockoutSet": "Добавить блокаут-сцену",
      "addBlockoutSetFailed": "Не удалось добавить блокаут-сцену: {{error}}"
    }
  },
  "transformWithWorkflow": {
    "open": "Преобразовать рабочим процессом…"
  },
  "timelineAutomation": {
    "groups": {
      "mixer": "Микшер",
      "clips": "Клипы на этой дорожке"
    },
    "params": {
      "volume": "Громкость",
      "pan": "Панорама",
      "opacity": "Непрозрачность",
      "scale": "Масштаб",
      "positionX": "Позиция X",
      "positionY": "Позиция Y",
      "rotation": "Поворот",
      "brightness": "Яркость",
      "contrast": "Контраст",
      "saturation": "Насыщенность",
      "hue": "Оттенок",
      "blur": "Размытие"
    },
    "showLanes": "Показать дорожки автоматизации",
    "hideLanes": "Скрыть дорожки автоматизации",
    "addLane": "Автоматизировать параметр",
    "turnOff": "Выключить дорожку",
    "turnOn": "Включить дорожку",
    "removeLane": "Удалить дорожку",
    "missingTarget": "Удалённое устройство",
    "laneLabel": "Дорожка автоматизации: {{name}}",
    "deletePoint": "Удалить точку",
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
      "extendUp": "Расширить выделение вверх",
      "extendDown": "Расширить выделение вниз"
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
      "moreOptions": "Параметры предпросмотра",
      "stepFrameHint": "←/→ шаг кадра",
      "volume": "Громкость"
    },
    "toolbar": {
      "moreTools": "Другие инструменты",
      "view": "Вид",
      "barsRuler": "Линейка тактов",
      "trackHeight": "Высота дорожки"
    },
    "trackHeader": {
      "moreActions": "Действия с дорожкой",
      "targetTrack": "Целевая дорожка",
      "syncLock": "Блокировка синхронизации",
      "effectsChain": "Цепочка эффектов",
      "automation": "Автоматизация"
    }
  }
};
