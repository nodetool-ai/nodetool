export default {
  "common": {
    "save": "حفظ",
    "cancel": "إلغاء"
  },
  "batch2_25": {
    "common": {
      "apply": "تطبيق"
    },
    "audioGain": {
      "title": "كسب الصوت",
      "change": "التغيير",
      "setGainTo": "اضبط الربح على",
      "adjustGainBy": "ضبط الكسب بواسطة",
      "gain": "الربح",
      "rangeError": "أدخل قيمة من {{min}} إلى {{max}} dB.",
      "noAudio": "لا يحتوي أي من المقاطع المحددة على صوت.",
      "appliesToOne": "ينطبق على المقطع المحدد.",
      "appliesToMany_one": "ينطبق على {{count}} مقطع بالصوت.",
      "appliesToMany_other": "ينطبق على {{count}} مقطع بالصوت.",
      "appliesToMany_zero": "ينطبق على {{count}} مقاطع مع الصوت.",
      "appliesToMany_two": "ينطبق على {{count}} مقطع بالصوت.",
      "appliesToMany_few": "ينطبق على {{count}} مقاطع مع الصوت.",
      "appliesToMany_many": "ينطبق على {{count}} مقطع بالصوت."
    },
    "pasteAttributes": {
      "title": "لصق السمات",
      "confirm": "لصق",
      "from": "من \"{{name}}\"",
      "empty": "المقطع المنسوخ لا يحتوي على أي شيء يمكن أن تتحمله هذه المقاطع.",
      "groups": {
        "motion": "الحركة (الموضع، المقياس، التدوير، الاقتصاص، الزوايا)",
        "opacity": "وضع التعتيم والمزج",
        "effects": "تأثيرات الفيديو",
        "animations": "صور متحركة و keyframes",
        "speed": "السرعة",
        "volume": "الحجم",
        "audioEffects": "المؤثرات الصوتية"
      }
    },
    "speedDuration": {
      "title": "سرعة المقطع/ مدته",
      "speed": "السرعة",
      "duration": "المدة",
      "rangeError": "{{min}}–{{max}}%",
      "ripple": "تحرير تموج، وتحويل المقاطع الزائدة",
      "multipleClips_one": "كل مقطع {{count}} يأخذ هذه السرعة. المدة تتبع طول المقطع.",
      "multipleClips_other": "جميع المقاطع الـ {{count}} تأخذ هذه السرعة. المدة تتبع طول كل مقطع.",
      "multipleClips_zero": "جميع المقاطع {{count}} تأخذ هذه السرعة. المدة تتبع طول كل مقطع.",
      "multipleClips_two": "جميع المقاطع {{count}} تأخذ هذه السرعة. المدة تتبع طول كل مقطع.",
      "multipleClips_few": "جميع المقاطع {{count}} تأخذ هذه السرعة. المدة تتبع طول كل مقطع.",
      "multipleClips_many": "جميع المقاطع الـ {{count}} تأخذ هذه السرعة. المدة تتبع طول كل مقطع."
    }
  },
  "batch2_26": {
    "daw": {
      "dock": {
        "noClipOpen": "لا يوجد مقطع مفتوح",
        "noClipOpenDescription": "انقر نقرًا مزدوجًا فوق مقطع MIDI لتعديل ملاحظاته هنا.",
        "editSelectedClip": "تحرير المقطع المحدد",
        "mixer": "خلاط",
        "devices": "الأجهزة",
        "pianoRoll": "لفة البيانو",
        "harmony": "انسجام",
        "ariaLabel": "DAW قفص الاتهام",
        "dock": "قفص الاتهام"
      },
      "mixer": {
        "title": "خلاط",
        "channels": "القنوات",
        "emptyTitle": "لا يوجد صوت أو MIDI مقطع صوتي",
        "emptyDescription": "أضف مقطعًا صوتيًا أو MIDI لمزجه هنا.",
        "levelEdit": "{{channel}} المستوى {{level}}، تحرير",
        "levelDb": "مستوى {{channel}} في dB",
        "channelAriaLabel": "قناة {{channel}}",
        "openInstrument": "فتح {{instrument}}",
        "openTrackInstrument": "فتح {{channel}} صك، {{instrument}}",
        "stereoOut": "ستيريو خارج",
        "pan": "{{channel}} عموم",
        "unmuteChannel": "إلغاء كتم الصوت {{channel}}",
        "muteChannel": "كتم الصوت {{channel}}",
        "unsolo": "غير منفرد",
        "solo": "منفردا",
        "unsoloChannel": "غير منفرد {{channel}}",
        "soloChannel": "منفرد {{channel}}"
      },
      "transport": {
        "masterLevel": "مستوى الماجستير",
        "toolbar": "النقل",
        "returnToStart": "العودة للبدء",
        "pause": "إيقاف التشغيل مؤقتًا",
        "play": "التشغيل",
        "stopAndReturn": "التوقف والعودة للبدء",
        "stop": "إيقاف العملية",
        "loopOn": "تكرار التكرار: تشغيل النطاق من الداخل إلى الخارج",
        "loopOff": "قم بتكرار التحديد أو الأشرطة التي تظهر على الشاشة",
        "loop": "كرر التشغيل",
        "metronomeOn": "المسرع على",
        "metronomeOff": "المسرع قبالة",
        "metronome": "المسرع",
        "position": "الموقع",
        "barsBeatsTicks": "الحانات، يدق والقراد",
        "timecode": "الرمز الزمني",
        "tempoBpm": "الإيقاع في BPM",
        "timeSignature": "توقيع الوقت",
        "unmute": "إلغاء كتم الصوت",
        "mute": "كتم الصوت",
        "volume": "الحجم",
        "master": "سيد"
      },
      "effects": {
        "noEditor": "هذا التأثير ليس له محرر حتى الآن.",
        "add": "أضف تأثيرًا"
      },
      "devices": {
        "loading": "تحميل {{label}}",
        "channel": "قناة",
        "audio": "الصوت",
        "noChannelSelected": "لم يتم تحديد أي قناة",
        "noChannelSelectedDescription": "اختر مقطعًا صوتيًا أو MIDI أو الرئيسي لرؤية أجهزته.",
        "deviceChain": "سلسلة الجهاز"
      }
    }
  },
  "batch2_27": {
    "panels": {
      "daw": "DAW",
      "program": "البرنامج",
      "source": "المصدر",
      "timeline": "الجدول الزمني",
      "script": "البرنامج النصي",
      "inspector": "مفتش",
      "shot": "طلقة",
      "instruments": "الآلات",
      "assistant": "مساعد",
      "history": "التاريخ",
      "code": "الكود",
      "storyboard": "القصة المصورة",
      "effectControls": "ضوابط التأثير",
      "motion": "الحركة",
      "color": "اللون",
      "ai": "AI"
    },
    "unavailable": {
      "tracks": "وضع DAW له طريقة عرض المسار الخاصة به. قم بإيقاف تشغيله (Alt+M) لفتح لوحة الجدول الزمني.",
      "source": "حدد أحد الأصول في الأصول لفتحه في المصدر.",
      "shot": "حدد مقطعًا مصورًا لفتح لوحة اللقطة الخاصة به.",
      "instruments": "أضف مقطعًا MIDI لاستخدام الآلات.",
      "code": "هذا الجدول الزمني ليس له رمز.",
      "transcript": "هذا الجدول الزمني ليس له نص.",
      "generic": "لوحة {{panel}} ليس لديها ما تظهره حتى الآن."
    }
  },
  "i18n-cont-inspector-02": {
    "keyframes": {
      "properties": {
        "opacity": "العتامة",
        "position": "الموقع",
        "scale": "مقياس",
        "rotation": "دوران",
        "orbit": "مدار",
        "fieldOfView": "مجال الرؤية",
        "zoom": "تكبير",
        "cameraPosition": "الموقع",
        "cameraTarget": "الهدف",
        "cameraLens": "عدسة",
        "cameraRoll": "لفة"
      },
      "inputs": {
        "opacity": "العتامة",
        "positionX": "الموقف X",
        "positionY": "المنصب Y",
        "scaleX": "مقياس X",
        "scaleY": "مقياس Y",
        "rotationDegrees": "دوران بالدرجات",
        "cameraAzimuth": "سمت الكاميرا",
        "cameraElevation": "ارتفاع الكاميرا",
        "cameraFieldOfView": "مجال رؤية الكاميرا",
        "cameraZoom": "تكبير الكاميرا",
        "cameraPositionX": "موضع الكاميرا X",
        "cameraPositionY": "موضع الكاميرا Y",
        "cameraPositionZ": "موضع الكاميرا Z",
        "cameraTargetX": "هدف الكاميرا X",
        "cameraTargetY": "هدف الكاميرا Y",
        "cameraTargetZ": "هدف الكاميرا Z",
        "cameraLens": "عدسة الكاميرا بالملليمتر",
        "cameraRoll": "لفة الكاميرا بالدرجات"
      },
      "easing": {
        "linear": "خطي",
        "easeIn": "سهولة في",
        "easeOut": "سهولة الخروج",
        "easeInOut": "سهولة الدخول والخروج",
        "hold": "عقد"
      },
      "laneLabel": "{{property}} keyframes",
      "keyframeAt": "{{property}} keyframe في {{time}}",
      "keyframeTooltip": "اسحب لإعادة الوقت. انقر بزر الماوس الأيمن للتخفيف أو الحذف.",
      "keyframeMenuLabel": "{{property}} keyframe خيار",
      "deleteKeyframe": "حذف keyframe",
      "movePlayheadToAnimate": "حرك رأس التشغيل فوق المقطع لتحريكه",
      "stopAnimatingTooltip": "إيقاف الرسوم المتحركة {{property}}",
      "animateTooltip": "تحريك {{property}}",
      "stopAnimatingLabel": "إيقاف الرسوم المتحركة {{property}}",
      "animateLabel": "تحريك {{property}}",
      "previousKeyframe": "السابق keyframe",
      "deleteAtPlayhead": "احذف keyframe عند رأس التشغيل",
      "addAtPlayhead": "أضف keyframe عند رأس التشغيل",
      "deletePropertyKeyframe": "حذف {{property}} keyframe",
      "addPropertyKeyframe": "اضافة {{property}} keyframe",
      "nextKeyframe": "التالي keyframe"
    }
  },
  "i18n-cont-music-09": {
    "effects": {
      "labels": {
        "gain": "الربح",
        "eq3": "3-الفرقة EQ",
        "filter": "تصفية",
        "compressor": "ضاغط",
        "colorCorrection": "اللون",
        "videoBlur": "طمس",
        "sharpen": "شحذ",
        "vignette": "المقالة القصيرة",
        "chromaKey": "مفتاح كروما",
        "eq": "EQ",
        "ott": "OTT",
        "comp": "ضاغط",
        "drive": "قيادة",
        "lab": "مختبر",
        "chorus": "جوقة",
        "echo": "صدى الشريط",
        "reverb": "تردد",
        "limiter": "المحدد"
      },
      "parameters": {
        "gainDb": "الربح",
        "frequency": "التردد",
        "q": "س",
        "attackMs": "هجوم",
        "releaseMs": "الافراج",
        "kneeDb": "الركبة",
        "brightness": "السطوع",
        "contrast": "التباين",
        "saturation": "التشبع",
        "hue": "هوى",
        "temperature": "درجة الحرارة",
        "tint": "لون",
        "shadows": "الظلال",
        "highlights": "أبرز",
        "radius": "نصف القطر",
        "amount": "المبلغ",
        "threshold": "العتبة",
        "intensity": "الشدة",
        "softness": "نعومة",
        "tolerance": "التسامح",
        "spill": "انسكاب",
        "thresholdDb": "العتبة"
      },
      "mode": "الوضع",
      "filter": {
        "lowPass": "تمريرة منخفضة",
        "highPass": "تمريرة عالية",
        "bandPass": "تمريرة الفرقة"
      },
      "eq": {
        "band": "{{band}} فرقة",
        "bands": {
          "low": "منخفض",
          "mid": "منتصف",
          "high": "عالية"
        },
        "lowShelf": "رف منخفض",
        "midPeak": "منتصف الذروة",
        "highShelf": "رف مرتفع",
        "curveHelp": "اسحب المقابض لضبط التردد والكسب. قم بالتمرير على المقبض الأوسط لتغيير Q.",
        "curveHint": "اسحب النطاقات · قم بالتمرير في المنتصف لـ Q"
      },
      "frequencyShort": "التكرار",
      "q": "س",
      "compressor": {
        "ratio": "نسبة",
        "curveHelp": "اسحب T لتعيين العتبة، R لتعيين النسبة. قم بالتمرير على T لتغيير عرض الركبة.",
        "curveHint": "السحب T = العتبة · R = النسبة · التمرير T = الركبة"
      },
      "chromaKeyColor": "اللون الرئيسي",
      "reorderHelp": "اسحب لإعادة الترتيب، أو استخدم Alt + مفاتيح الأسهم",
      "reorder": "إعادة ترتيب {{label}} تأثير",
      "removeHelp": "إزالة التأثير",
      "remove": "إزالة {{label}} تأثير",
      "fxChain": "FX سلسلة",
      "dspChain": "DSP سلسلة",
      "add": "أضف",
      "emptyPrefix": "لا آثار. انقر",
      "emptySuffix": "لإدراج واحدة."
    }
  },
  "i18n-next3": {
    "timeline": {
      "projectSettings": {
        "title": "إعدادات المشروع",
        "apply": "تطبيق",
        "canvasSize": "حجم القماش",
        "canvasPreset": "قماش مسبقا",
        "width": "العرض",
        "height": "الارتفاع",
        "frameRate": "معدل الإطار",
        "frameRatePreset": "معدل الإطار مسبقا",
        "tempo": "وتيرة",
        "beatsPerBar": "يدق لكل شريط",
        "beatUnit": "وحدة الضرب",
        "beatOneAt": "فاز واحد في",
        "zeroOrMore": "0 فأكثر",
        "custom": "مخصص…",
        "resolutions": {
          "1920x1080": "1080p — 1920 × 1080 (16:9)",
          "1280x720": "720p — 1280 × 720 (16:9)",
          "3840x2160": "4K UHD — 3840 × 2160 (16:9)",
          "1080x1920": "عمودي — 1080 × 1920 (9:16)",
          "1080x1080": "مربع — 1080 × 1080 (1:1)",
          "1080x1350": "عمودي — 1080 × 1350 (4:5)"
        },
        "parts_one": "يحتفظ الجزء {{count}} الخاص بك بنفس النوتات الموسيقية ويتم تشغيله بالسرعة الجديدة. يمتد المقطع حول فوز واحد. تبقى الصور ومقاطع الصوت في مكانها.",
        "parts_other": "تحتفظ أجزائك {{count}} بنفس النوتات الموسيقية وتعزف بالسرعة الجديدة. تمتد المقاطع حول فوز واحد. تبقى الصور ومقاطع الصوت في مكانها.",
        "parts_zero": "تحتفظ الأجزاء {{count}} الخاصة بك بنفس الملاحظات وتلعب بالسرعة الجديدة. تمتد المقاطع حول فوز واحد. تبقى الصور ومقاطع الصوت في مكانها.",
        "parts_two": "تحتفظ أجزائك {{count}} بنفس النوتات الموسيقية وتعزف بالسرعة الجديدة. تمتد المقاطع حول فوز واحد. تبقى الصور ومقاطع الصوت في مكانها.",
        "parts_few": "تحتفظ أجزائك {{count}} بنفس النوتات الموسيقية وتعزف بالسرعة الجديدة. تمتد المقاطع حول فوز واحد. تبقى الصور ومقاطع الصوت في مكانها.",
        "parts_many": "تحتفظ الأجزاء الـ {{count}} الخاصة بك بنفس الملاحظات وتلعب بالسرعة الجديدة. تمتد المقاطع حول فوز واحد. تبقى الصور ومقاطع الصوت في مكانها.",
        "clips_one": "مقطع",
        "clips_other": "مقاطع",
        "clips_zero": "مقاطع",
        "clips_two": "مقاطع",
        "clips_few": "مقاطع",
        "clips_many": "مقاطع",
        "midiNote_one": "يحتفظ الجزء {{count}} الخاص بك بنفس النوتات الموسيقية ويتم تشغيله بالسرعة الجديدة - ويمتد المقطع حول إيقاع واحد. تبقى الصور ومقاطع الصوت في مكانها.",
        "midiNote_other": "تحتفظ أجزائك {{count}} بنفس النغمات الموسيقية وتعزف بالسرعة الجديدة - وتمتد المقاطع حول إيقاع واحد. تبقى الصور ومقاطع الصوت في مكانها.",
        "midiNote_zero": "تحتفظ الأجزاء {{count}} الخاصة بك بنفس النوتات الموسيقية وتعزف بالسرعة الجديدة - وتمتد المقاطع حول نغمة واحدة. تبقى الصور ومقاطع الصوت في مكانها.",
        "midiNote_two": "تحتفظ أجزائك {{count}} بنفس النغمات الموسيقية وتعزف بالسرعة الجديدة - وتمتد المقاطع حول إيقاع واحد. تبقى الصور ومقاطع الصوت في مكانها.",
        "midiNote_few": "تحتفظ أجزائك {{count}} بنفس النغمات الموسيقية وتعزف بالسرعة الجديدة - وتمتد المقاطع حول إيقاع واحد. تبقى الصور ومقاطع الصوت في مكانها.",
        "midiNote_many": "تحتفظ أجزاءك الـ {{count}} بنفس النغمات الموسيقية وتعزف بالسرعة الجديدة - وتمتد المقاطع حول إيقاع واحد. تبقى الصور ومقاطع الصوت في مكانها.",
        "canvasHelp": "ينطبق على المعاينة والفيديو المصدر. تحافظ المقاطع الموجودة على دقة المصدر الخاصة بها ويتم تغيير حجمها لتناسب اللوحة القماشية."
      },
      "adaptFormat": {
        "trackUnavailable": "تتبع موضوعًا أولاً لاستخدام \"متابعة الكائن المحدد\".",
        "smartUnavailable": "تحتاج عملية إعادة التأطير الذكية إلى مسار موضوع حالي أو إطار مؤلف لكل مقطع مرئي. استخدم المركز حتى توجد تلك الإشارات.",
        "title": "التكيف مع الشكل",
        "createPlural_one": "خلق التكيف",
        "createPlural_other": "إنشاء التعديلات",
        "createPlural_zero": "إنشاء التعديلات",
        "createPlural_two": "إنشاء التعديلات",
        "createPlural_few": "إنشاء التعديلات",
        "createPlural_many": "إنشاء التعديلات",
        "createSingular": "خلق التكيف",
        "original": "أصلي",
        "targetFormats": "التنسيقات المستهدفة",
        "strategy": "استراتيجية",
        "center": "مركز",
        "smartReframe": "إعادة صياغة ذكية",
        "followObject": "اتبع الكائن المحدد",
        "reframeSubject": "إعادة صياغة الموضوع",
        "safeMargin": "هامش آمن",
        "note": "تشترك التسلسلات الجديدة في الوسائط المصدر. لا يتم تغيير حجم التعديل الأصلي أو تغييره."
      },
      "history": {
        "saveTypes": {
          "manual": "دليل",
          "autosave": "تلقائي",
          "restore": "استعادة"
        },
        "restoreVersionLabel": "استعادة النسخة {{version}}",
        "deleteVersionLabel": "حذف النسخة {{version}}",
        "restore": "استعادة",
        "delete": "حذف",
        "saveAction": "حفظ نسخة",
        "restoreAction": "استعادة هذا الإصدار",
        "deleteAction": "حذف هذا الإصدار",
        "saving": "جارٍ الحفظ…",
        "saveVersion": "حفظ النسخة",
        "title": "التاريخ",
        "loading": "تحميل الإصدارات",
        "loadError": "لا يمكن تحميل الإصدارات",
        "loadErrorSummary": "فشل تحميل إصدارات المخطط الزمني",
        "emptyTitle": "لا توجد إصدارات حتى الآن",
        "emptyDescription": "احفظ نسخة لالتقاط لقطة للتسلسل الذي يمكنك العودة إليه.",
        "saveDialogTitle": "حفظ نسخة",
        "nameLabel": "الاسم (اختياري)",
        "snapshotHelp": "لقطات التسلسل كما هي الآن.",
        "restoreQuestion": "يعيد؟",
        "restoreVersionQuestion": "استعادة الخامس{{version}}؟",
        "restoreDescription": "يؤدي هذا إلى استبدال المسارات والمقاطع والعلامات الحالية بتلك اللقطة.",
        "restoreHelp": "يتم حفظ لقطة للحالة الحالية أولاً، لذا يمكنك التراجع عن الاستعادة من هذه القائمة.",
        "deleteQuestion": "يمسح؟",
        "deleteVersionQuestion": "حذف الخامس{{version}}؟",
        "deleteWarning": "لا يمكن التراجع عن هذا الإجراء."
      },
      "tools": {
        "select": "اختر",
        "cut": "قطع",
        "ripple": {
          "label": "تحرير تموج",
          "description": "اسحب الحافة. تتبع المقاطع اللاحقة حتى لا تفتح أي فجوة"
        },
        "rippleDescription": "التشذيب والحذف يسد الفجوة",
        "dropMode": "وضع الإسقاط",
        "overwrite": "الكتابة فوق",
        "overwriteDescription": "قطرة تحل محل ما تغطيه",
        "insert": "إدراج",
        "insertDescription": "يؤدي الإسقاط إلى دفع المقاطع اللاحقة إلى اليمين (أو Ctrl+اسحب في أي وضع)",
        "overlap": "تداخل",
        "overlapDescription": "مكدسات السقوط والتلاشي المتقاطع",
        "snap": "التقط",
        "snapDescription": "اضغط باستمرار على Alt أثناء السحب للتجاوز",
        "bars": "الحانات",
        "barsDescription": "المسطرة تحسب الأشرطة والدقات، وليس الثواني",
        "gridDivision": "تقسيم الشبكة",
        "linked": "مرتبط",
        "linkedDescription": "يتحرك الفيديو والصوت معًا",
        "follow": "اتبع",
        "followDescription": "يتم تمرير المسارات لإبقاء رأس التشغيل معروضًا أثناء التشغيل",
        "trackSelect": {
          "label": "تحديد المسار",
          "description": "انقر لتحديد كل مقطع من هناك. Shift: هذا المسار فقط"
        },
        "trackSelectBackward": {
          "label": "المسار حدد للخلف",
          "description": "انقر لتحديد كل مقطع يصل إلى هناك. Shift: هذا المسار فقط"
        },
        "roll": {
          "label": "تحرير المتداول",
          "description": "اسحب القطع. المقطع عبره يتخلى عما يكسبه هذا"
        },
        "rateStretch": {
          "label": "تمتد معدل",
          "description": "اسحب الحافة. تتغير سرعة المقطع لملء الطول الجديد"
        },
        "slip": {
          "label": "زلة",
          "description": "اسحب مقطعًا لتغيير الجزء الذي يتم تشغيله من مصدره"
        },
        "slide": {
          "label": "شريحة",
          "description": "اسحب مقطعًا على طول مساره. تقليم المقاطع الموجودة على كلا الجانبين للمتابعة"
        },
        "hand": {
          "label": "يد",
          "description": "اسحب للتمرير في المخطط الزمني"
        },
        "zoom": {
          "label": "تكبير",
          "description": "انقر للتكبير عند هذه النقطة. Alt-انقر فوق التصغير"
        }
      }
    }
  },
  "i18n-next6": {
    "common": {
      "back": "ارجع",
      "cancel": "إلغاء",
      "delete": "حذف",
      "save": "حفظ",
      "search": "بحث"
    },
    "preview": {
      "autoQuality": "تلقائي ({{quality}})",
      "exitFullscreen": "الخروج من وضع ملء الشاشة",
      "framesPerSecond_one": "{{count}} fps",
      "framesPerSecond_other": "{{count}} fps",
      "framesPerSecond_zero": "{{count}} fps",
      "framesPerSecond_two": "{{count}} fps",
      "framesPerSecond_few": "{{count}} fps",
      "framesPerSecond_many": "{{count}} fps",
      "full": "كامل",
      "fullscreen": "ملء الشاشة",
      "half": "نصف",
      "goToStart": "اذهب للبدء",
      "goToEnd": "اذهب إلى النهاية",
      "loop": "كرر التشغيل",
      "loopOnDescription": "تكرار التشغيل: يكرر التشغيل النطاق من الداخل إلى الخارج",
      "loopPlayback": "تشغيل الحلقة",
      "mute": "كتم الصوت",
      "nextClipBoundary": "حدود المقطع التالي",
      "pause": "إيقاف التشغيل مؤقتًا",
      "play": "التشغيل",
      "previewArea": "منطقة المعاينة",
      "previewQuality": "جودة المعاينة",
      "previousClipBoundary": "حدود المقطع السابق",
      "quarter": "ربع",
      "scrubTimeline": "فرك الجدول الزمني",
      "showMatte": "عرض ماتي",
      "showSubjectMatte": "إظهار موضوع المقطع المحدد بدلاً من الإطار",
      "stepBackOneFrame": "التراجع إطار واحد",
      "stepForwardOneFrame": "خطوة إلى الأمام إطار واحد",
      "stop": "إيقاف العملية",
      "stopAndReturnToStart": "التوقف والعودة للبدء",
      "transport": "النقل",
      "unmute": "إلغاء كتم الصوت",
      "volume": "الحجم"
    },
    "trackHeader": {
      "clickToRename": "انقر لإعادة التسمية",
      "deleteTrack": "حذف المسار",
      "deleteTrackQuestion": "هل تريد حذف المسار؟",
      "dragToReorder": "اسحب لإعادة ترتيب المسار",
      "duplicateTrack": "مسار مكرر",
      "editInstrument": "تحرير الأداة",
      "effectsChainEmpty": "سلسلة التأثيرات (فارغة)",
      "effectsChain_one": "سلسلة التأثيرات ({{count}} تأثير)",
      "effectsChain_other": "سلسلة التأثيرات ({{count}} تأثير)",
      "effectsChain_zero": "سلسلة التأثيرات ({{count}} تأثيرات)",
      "effectsChain_two": "سلسلة التأثيرات ({{count}} تأثير)",
      "effectsChain_few": "سلسلة التأثيرات ({{count}} تأثيرات)",
      "effectsChain_many": "سلسلة التأثيرات ({{count}} تأثيرًا)",
      "hideEffectsChain": "إخفاء سلسلة التأثيرات",
      "hideTrack": "إخفاء المسار",
      "insertTrackAbove": "أدخل {{type}} المسار أعلاه",
      "insertTrackBelow": "أدخل {{type}} المسار أدناه",
      "instrumentFor": "صك ل {{name}}",
      "presetFor": "الإعداد المسبق لـ {{name}}",
      "lockTrack": "قفل المسار",
      "moveToFolder": "انتقل إلى {{name}}",
      "mute": "كتم الصوت",
      "newFolderWithTrack": "مجلد جديد مع هذا المسار",
      "notTargetedDescription": "غير مستهدف: التعديلات في رأس التشغيل واللصق لتخطي هذا المسار. انقر للاستهداف.",
      "removeFromFolder": "إزالة من المجلد",
      "rename": "إعادة تسمية",
      "reorderTrack": "إعادة ترتيب {{name}}",
      "resizeTrackHeight": "تغيير حجم ارتفاع المسار",
      "showEffectsChain": "عرض سلسلة التأثيرات",
      "showTrack": "عرض المسار",
      "solo": "منفردا",
      "syncLockOffDescription": "قفل المزامنة: التموجات على المسارات الأخرى تترك هذا المسار في مكانه. انقر للتشغيل.",
      "syncLockOnDescription": "قفل المزامنة قيد التشغيل: تعمل التموجات على المسارات الأخرى على تحريك هذا المسار. انقر لإيقاف.",
      "targetTrack": "الهدف {{type}} المسار {{index}}",
      "targetedDescription": "مستهدف: التعديلات في رأس التشغيل، وتحريرات المصدر واللصق تستخدم هذا المسار. انقر لإلغاء الاستهداف.",
      "trackAndClipsDeleted": "مسار \"{{name}}\" ومحذوف جميع مقاطعه.",
      "trackName": "اسم المسار: {{name}}",
      "trackTypeIndex": "{{type}} المسار {{index}}",
      "turnSyncLockOff": "قم بإيقاف تشغيل قفل المزامنة",
      "turnSyncLockOn": "قم بتشغيل قفل المزامنة",
      "typeIndex": "{{type}} {{index}}",
      "unlockToDelete": "قم بفتح المقطع \"{{name}}\" ومقاطعه لحذفه",
      "unlockTrack": "فتح المسار",
      "unmute": "إلغاء كتم الصوت",
      "unsolo": "غير منفرد"
    }
  },
  "i18n-next15": {
    "wavetable": {
      "decoding": "فك التشفير…",
      "decodeFailed": "فشل فك التشفير: {{error}}",
      "audioMetadata": "{{duration}} ق · {{sampleRate}} Hz · {{samples}} عينات",
      "maxFrames_one": "الحد الأقصى {{count}} إطار",
      "maxFrames_other": "الحد الأقصى {{count}} إطار",
      "maxFrames_zero": "الحد الأقصى {{count}} إطارات",
      "maxFrames_two": "الحد الأقصى {{count}} إطارات",
      "maxFrames_few": "الحد الأقصى {{count}} إطارات",
      "maxFrames_many": "الحد الأقصى {{count}} إطارًا",
      "close": "إغلاق",
      "drawTab": "ارسم",
      "importAudio": "استيراد الصوت",
      "name": "الاسم",
      "readOnlyHint": "للقراءة فقط (المصنع). مكررة للتحرير.",
      "drawHint": "اسحب لرسم الإطار المحدد. POS يتحول من خلال الإطارات أثناء اللعب.",
      "seed": "بذرة",
      "sine": "جيب",
      "saw": "رأى",
      "square": "مربع",
      "triangle": "مثلث",
      "pen": "قلم",
      "smooth": "على نحو سلس",
      "snap": "التقط",
      "clear": "محو",
      "updateTable": "تحديث الجدول",
      "createTable": "إنشاء جدول",
      "file": "ملف",
      "singleCycle": "دورة واحدة",
      "autoDetect": "الكشف التلقائي",
      "fixedLength": "طول ثابت",
      "cycle": "دورة",
      "samplesPerFrame": "عينات / الإطار",
      "loadAudioToBegin": "قم بتحميل ملف صوتي للبدء",
      "audioModeHelp": "دورة واحدة: مقطع كامل = 1 إطار. الكشف التلقائي: تقدير درجة الصوت، شريحة لكل دورة. طول ثابت: شريحة كل عينات N. ما يصل إلى {{count}} إطارًا.",
      "loadFrames": "تحميل الإطارات →",
      "previousPreset": "الإعداد المسبق السابق",
      "presetName": "اسم محدد مسبقًا",
      "preset": "محددة مسبقا",
      "custom": "مخصص",
      "factory": "مصنع",
      "user": "المستخدم",
      "unsavedChanges": "التغييرات غير المحفوظة",
      "nextPreset": "الإعداد المسبق التالي",
      "browse": "تصفح",
      "save": "حفظ",
      "scope": "النطاق",
      "spectrum": "الطيف",
      "midi": "MIDI",
      "voices_one": "صوت",
      "voices_other": "أصوات",
      "voices_zero": "أصوات",
      "voices_two": "أصوات",
      "voices_few": "أصوات",
      "voices_many": "أصوات",
      "eqLabel": "المعادل البارامتري رباعي النطاق",
      "fourBand": "4 فرقة",
      "bypass": "تجاوز",
      "autoEqTitle": "تلقائي EQ: مطابقة الطيف مع مرجع",
      "selectEqBand": "اختر EQ نطاق",
      "selectEqBandNumber": "اختر EQ النطاق {{count}}",
      "eqResponseLabel": "EQ الرد. اسحب nodes لضبط التردد والكسب.",
      "eqCorrectionTitle": "التصحيح الذي من شأنه أن يطابق المرجع تماما",
      "bypassedSuffix": "، تجاوز",
      "eqBandDetails": "EQ الفرقة {{count}}، {{frequency}}، {{gain}}، س {{q}} {{state}}",
      "eqBandInstructions": "النطاق {{count}}: اسحب التردد / الكسب · قم بالتمرير Q · Shift للغرامة · انقر نقرًا مزدوجًا لإعادة التعيين",
      "enableEqBand": "تمكين EQ النطاق {{count}}",
      "bandNumber": "الفرقة {{count}}",
      "lowShelf": "رف منخفض",
      "bell": "بيل",
      "highShelf": "رف مرتفع",
      "resetSelectedBand": "إعادة تعيين النطاق المحدد",
      "reset": "إعادة التعيين إلى الإعدادات الافتراضية"
    },
    "progressionBrowser": {
      "label": "متصفح تقدم الوتر",
      "title": "تطورات الوتر",
      "inKey": "في {{key}}",
      "keyLabel": "مفتاح",
      "searchLabel": "البحث عن تطورات الوتر",
      "searchPlaceholder": "بحث المزاج، والأرقام أو وتر",
      "random": "عشوائي",
      "done": "تم",
      "familyLabel": "عائلة التقدم",
      "all": "الكل",
      "listLabel": "تطورات الوتر",
      "barCount_one": "{{count}} بار",
      "barCount_other": "{{count}} بار",
      "barCount_zero": "{{count}} بار",
      "barCount_two": "{{count}} بار",
      "barCount_few": "{{count}} أشرطة",
      "barCount_many": "{{count}} بار",
      "chordCount_one": "{{count}} وتر",
      "chordCount_other": "{{count}} الحبال",
      "chordCount_zero": "{{count}} الحبال",
      "chordCount_two": "{{count}} الحبال",
      "chordCount_few": "{{count}} الحبال",
      "chordCount_many": "{{count}} الحبال",
      "noMatches": "لا توجد مباريات التقدم.",
      "footer": "انقر للتحميل · ↑ ↓ خطوة خلال القائمة · التحميل يستبدل {{target}} · أدخل / Esc يغلق"
    }
  },
  "i18n-next20": {
    "chordEditor": {
      "selected": "تم التحديد",
      "root": "الجذر",
      "type": "النوع",
      "previousInversion": "الانقلاب السابق",
      "inversion_one": "INV {{count}}",
      "inversion_other": "INV {{count}}",
      "inversion_zero": "INV {{count}}",
      "inversion_two": "INV {{count}}",
      "inversion_few": "INV {{count}}",
      "inversion_many": "INV {{count}}",
      "nextInversion": "الانقلاب التالي",
      "delete": "حذف"
    },
    "bassPatchBrowser": {
      "title": "BL-1 بقع",
      "glyphLegend": "موجة · مرشح · env · lfo",
      "timelineAuditionHint": "الجدول الزمني يلعب التصحيح.",
      "shortAuditionHint": "يتم تشغيل خط جهير قصير على التحديد.",
      "keysAuditionHint": "قم بتشغيل المفاتيح لسماع التصحيحات.",
      "wave": "موجة",
      "filter": "تصفية",
      "env": "ENV",
      "lfo": "LFO",
      "reso": "ريسو",
      "sustain": "استدامة",
      "lfoDepth": "LFO عمق",
      "off": "خارج",
      "envelope": "أ/د/ر"
    },
    "kitMixPanel": {
      "label": "عدة المزج التلقائي",
      "title": "مزيج المجموعة",
      "listening": "الاستماع {{percent}}%",
      "error": "خطأ {{before}} → {{after}} dB",
      "needsTwoPads": "يحتاج إلى وسادتي صوت",
      "playThenLearn": "العب المجموعة، ثم تعلم",
      "reference": "مرجع مزيج المجموعة",
      "amountTitle": "مقدار المستوى المجهز الذي يتحرك للاستخدام",
      "amount": "كمية مزيج المجموعة",
      "stop": "توقف",
      "relearn": "تعلم مرة أخرى",
      "learn": "تعلم",
      "apply": "تطبيق",
      "undo": "تراجع",
      "spectrumLabel": "عدة الطيف ضد المرجع",
      "padMovesLabel": "يتحرك مستوى الوسادة",
      "kitEnergy": "{{percent}}% من طاقة العدة",
      "hold": "عقد"
    }
  },
  "i18n-next24": {
    "presetBrowser": {
      "mode": {
        "kept": "أبقى",
        "audition": "الاختبار",
        "variant": "متغير",
        "bKept": "ب · أبقى"
      },
      "dialogLabel": "متصفح محدد مسبقا",
      "search": "بحث",
      "searchPresets": "البحث في الإعدادات المسبقة",
      "role": "الدور",
      "character": "الشخصية",
      "collection": "المجموعة",
      "favorites": "المفضلة",
      "user": "حساب المستخدم",
      "itemCount": "{{visible}} من {{total}}",
      "noMatches": "لا شيء يطابق هذه المرشحات. امسح شريحة لرؤية المزيد.",
      "removeFavorite": "احذف {{name}} من المفضلة",
      "addFavorite": "أضف {{name}} إلى المفضلة",
      "untagged": "بدون علامات",
      "keep": "احتفظ",
      "revert": "التراجع",
      "vary": "تختلف",
      "phrase": "عبارة",
      "close": "إغلاق",
      "trackDeviceStarting": "جهاز المسار يبدأ.",
      "auditionPhraseOnSelect": "يتم تشغيل عبارة قصيرة عند التحديد.",
      "playKeysToHear": "قم بتشغيل المفاتيح لسماع الإعدادات المسبقة.",
      "wave": "موجة",
      "filter": "تصفية",
      "off": "خارج",
      "resonance": "ريسو",
      "sustain": "استدامة",
      "lfoDepth": "LFO عمق"
    },
    "wavetable": {
      "library": "مكتبة",
      "tableCount_one": "{{count}} طاولة",
      "tableCount_other": "{{count}} طاولة",
      "tableCount_zero": "{{count}} طاولات",
      "tableCount_two": "{{count}} طاولات",
      "tableCount_few": "{{count}} طاولات",
      "tableCount_many": "{{count}} طاولات",
      "new": "جديد",
      "searchTables": "جداول البحث",
      "factory": "مصنع",
      "user": "مستخدم",
      "duplicate": "مكررة",
      "rename": "إعادة تسمية",
      "delete": "حذف"
    },
    "reverb": {
      "return": "{{source}} العودة",
      "liveTail": "ذيل حي",
      "stereoLevel": "مستوى ستيريو",
      "history": "3 ق التاريخ",
      "stereoCorrelationStatus": "ارتباط ستيريو {{status}}",
      "unavailableInSilence": "غير متوفر في صمت",
      "visualDescription": "{{source}} {{state}}. العودة اليسرى {{left}}، العودة اليمنى {{right}}. الارتباط المجسم {{correlation}}.",
      "active": "نشط",
      "off": "خارج",
      "bypassed": "تجاوز",
      "visualStereoReverb": "صدى ستيريو مرئي{{context}}",
      "contextSuffix": ", {{context}}",
      "title": "تردد",
      "padSend": "إرسال الوسادة",
      "sendOff": "أرسل",
      "stereo": "ستيريو",
      "bypass": "تجاوز",
      "stereoReverbTail": "ذيل صدى ستيريو",
      "leftReturn": "العودة",
      "rightReturn": "ص العودة",
      "stereoCorrelation": "ارتباط ستيريو",
      "correlationTooltip": "الارتباط الرطب L/R: +1 أحادي، 0 غير مرتبط، -1 قطبي معاكس",
      "correlation": "الارتباط",
      "sharedBusNote": "عودة الحافلة المشتركة · تنطبق الضوابط على هذه الوسادة"
    }
  },
  "timeline": {
    "timecode": {
      "currentTime": "الوقت الحالي",
      "editAria": "{{label}}. انقر لكتابة وقت أو إزاحة",
      "editTitle": "انقر لكتابة رمز زمني، أو +/- إطارات للتحرك"
    }
  },
  "i18n-next44-fablesynth-controls": {
    "controlMenu": {
      "actions": "إجراءات التحكم",
      "setModulationSource": "ضبط مصدر التعديل",
      "routePolarity": "قطبية الطريق",
      "bipolar": "ثنائي القطب",
      "remove": "إزالة {{route}}"
    },
    "deviceTabs": {
      "pages": "{{device}} صفحة",
      "edit": "تحرير",
      "fx": "FX سلسلة",
      "lab": "مختبر",
      "padFx": "لوحة FX",
      "groupFx": "مجموعة FX"
    },
    "knob": {
      "control": "{{label}} كنترول"
    },
    "modSourceChip": {
      "dragToControl": "اسحب {{source}} إلى عنصر التحكم"
    },
    "powerButton": {
      "power": "القوة"
    },
    "stepper": {
      "previous": "السابق",
      "next": "التالي"
    },
    "vSlider": {
      "wavetablePosition": "موقف Wavetable",
      "position": "POS"
    },
    "dynamics": {
      "low": "منخفض",
      "mid": "منتصف",
      "high": "عالية",
      "active": "نشط",
      "bypassed": "تجاوز",
      "ottAria": "OTT {{state}}. كسب رطب منخفض ومتوسط ​​وعالي: {{gains}} dB.",
      "compressorAria": "ضاغط {{state}}. الإدخال {{input}}، الإخراج {{output}} dBFS. تخفيض الكسب {{reduction}} dB.",
      "audioActivity": "{{kind}} نشاط صوتي",
      "input": "في",
      "output": "خارج",
      "auto": "تلقائي",
      "autoCompensation": "قياس تعويض المستوى التلقائي",
      "gainReduction": "احصل على تخفيض قبل التعويض التلقائي"
    },
    "autoComp": {
      "listening": "الاستماع {{percent}}%",
      "fitStatus": "{{threshold}} dB · {{ratio}}:1 · {{attack}}/{{release}} ms · ≈{{gainReduction}} dB GR{{bpm}}{{estimate}}{{tooQuiet}}",
      "estimate": "بتوقيت شرق الولايات المتحدة",
      "tooQuiet": "هادئ جدًا بالنسبة لهذا النمط",
      "playThenLearn": "العب ثم تعلم",
      "style": "أسلوب شركات السيارات",
      "depthHelp": "يقيس تقليل كسب النمط",
      "depth": "عمق شركات السيارات",
      "histogram": "رسم بياني لمستوى الإدخال، العتبة {{threshold}} dB",
      "stop": "توقف",
      "relearn": "تعلم مرة أخرى",
      "learn": "تعلم",
      "apply": "تطبيق",
      "undo": "تراجع",
      "styles": {
        "glue": "الغراء",
        "glueHint": "تماسك الحافلة لطيف، وتمرير العابرين",
        "punch": "لكمة",
        "punchHint": "الهجوم البطيء يتيح للضربة المرور والتعافي السريع",
        "level": "المستوى",
        "levelHint": "حتى خارج الجزء الذي يقفز بين بصوت عال والهدوء",
        "peaks": "القمم",
        "peaksHint": "لا تلتقط سوى أعلى الأصوات",
        "squash": "اسكواش",
        "squashHint": "ضخ كثيف وواضح"
      }
    },
    "autoEq": {
      "noSignalTap": "لا يوجد صنبور إشارة",
      "listening": "الاستماع {{percent}}%",
      "moves": "{{change}} dB من التحركات",
      "playThenLearn": "العب ثم تعلم",
      "reference": "مرجع تلقائي EQ.",
      "amountHelp": "كم من الفرق المقاس لتصحيح",
      "amount": "مبلغ تلقائي EQ",
      "stop": "توقف",
      "relearn": "تعلم مرة أخرى",
      "learn": "تعلم",
      "apply": "تطبيق",
      "undo": "تراجع",
      "references": {
        "mix": "مزيج · حديث",
        "mixHint": "نادي متوازن / إمالة رئيسية إلكترونية",
        "warm": "مزيج · دافئ",
        "warmHint": "قمة أغمق، نهاية منخفضة أكمل",
        "bright": "مزيج · مشرق",
        "brightHint": "الحضور الأمامي والهواء",
        "dub": "مزيج · دبلجة",
        "dubHint": "غواصة عميقة، قمة ناعمة ومظلمة",
        "pink": "مسطحة · وردي",
        "pinkHint": "الطاقة المتساوية لكل اوكتاف",
        "drums": "الجزء · الطبول",
        "drumsHint": "وزن الركلة، منتصف ضيق، جزء علوي مفتوح",
        "bass": "الجزء · الجهير",
        "bassHint": "نهاية منخفضة صلبة، قمة صغيرة",
        "lead": "الجزء · الرصاص",
        "leadHint": "تركيز متوسط، خالي من الجهير",
        "pad": "الجزء · الوسادة",
        "padHint": "لينة وواسعة، نهاية منخفضة ضعيفة"
      }
    },
    "chorus": {
      "title": "جوقة",
      "stereo": "ستيريو",
      "dry": "جاف",
      "bypass": "تجاوز",
      "active": "نشط",
      "bypassed": "تجاوز",
      "aria": "الكورس {{state}}. معاينة التعديل خلال ثانيتين، وليس عدادًا مباشرًا. معدل {{rate}} Hz. التأخير الأيسر 12 زائد أو ناقص {{left}} ميلي ثانية؛ تأخير صحيح 17 زائد أو ناقص {{right}} ميلي ثانية. مزيج {{mix}} بالمئة.",
      "modulation": "التعديل",
      "delay": "تأخير"
    }
  },
  "i18n-next45-fablesynth-effects": {
    "common": {
      "active": "نشط",
      "bright": "مشرق",
      "bypass": "تجاوز",
      "bypassed": "تجاوز",
      "dark": "داكن",
      "neutral": "محايد",
      "remove": "إزالة"
    },
    "drive": {
      "ariaLabel": "قيادة",
      "chartAriaLabel": "{{type}} الإشباع {{state}}، المبلغ {{amount}} بالمئة، الخلط {{mix}} بالمئة. النغمة {{tone}}. منحنى النقل واستجابة النغمة الرطبة.",
      "hardClipping": "قصاصات صعبة",
      "saturation": "4× التشبع",
      "saturationType": "نوع التشبع",
      "smoothClipping": "قص ناعم ناعم",
      "tapeSaturation": "تشبع على شكل شريط مستدير",
      "transferMix": "نقل / مزيج",
      "wetTone": "نغمة رطبة"
    },
    "dynamics": {
      "autoCompTitle": "التركيب التلقائي: تعرف على مستوى الإدخال واضبط الضاغط",
      "autoGainFootnote": "الربح التلقائي · GR قبل التاريخ التلقائي · ~3 التاريخ",
      "compressorAriaLabel": "ضاغط",
      "input": "في",
      "keyedFootnote": "مرتبط · لا يوجد كسب تلقائي · GR من المفتاح",
      "levelGain": "المستوى / ± الربح",
      "ottAriaLabel": "OTT ديناميات متعددة النطاقات",
      "ottFootnote": "120 Hz / 2.5 kHz · الكسب الرطب قبل التشغيل التلقائي · ±24 dB عرض",
      "output": "خارج",
      "sidechainOffline": "SQ-4 فقط — لا يوجد مفتاح هنا",
      "sidechain": "سلسلة جانبية",
      "sidechainSource": "مصدر السلسلة الجانبية للضاغط",
      "softKnee": "الركبة الناعمة",
      "threeBand": "3 الفرقة"
    },
    "envelope": {
      "pages": "{{title}} صفحة"
    },
    "filter": {
      "controls": "ضوابط التصفية",
      "power": "{{filter}} قوة",
      "title": "المرشحات"
    },
    "keyboard": {
      "legato": "منبسط",
      "legatoTitle": "LEGATO: تغيير النوتة الأحادية يحافظ على تشغيل الأظرف؛ إيقاف تشغيلها",
      "monoMode": "الوضع الأحادي",
      "octaveDown": "اوكتاف لأسفل",
      "octaveUp": "اوكتاف يصل"
    },
    "lab": {
      "ariaLabel": "تأثيرات معملية",
      "chartAriaLabel": "{{name}} صورة معلمة وليست عداد حي",
      "tagline": {
        "crush": "البت + المعدل العشري، الساعة المتوترة",
        "reso": "أربعة أمشاط تدق على وتر حساس",
        "shift": "التردد SHIFT، الصدى المتصاعد 1/16",
        "spray": "سحابة حبوبية متناثرة + معكوسة",
        "glitch": "كرر الإيقاع المتزامن مع انحراف الشريط"
      }
    },
    "lfo": {
      "show": "عرض LFO {{number}}",
      "slot": "LFO فتحة {{slot}}"
    },
    "matrix": {
      "addRoute": "إضافة طريق",
      "empty": "لا توجد طرق تعديل حتى الآن.",
      "macros": "وحدات الماكرو",
      "polarityTitle": "تدفع UNI في اتجاه واحد، وتتأرجح BI في كلا الاتجاهين",
      "removeRoute": "إزالة المسار {{route}}",
      "routeAmount": "طريق {{route}} المبلغ",
      "routeAuxSource": "الطريق {{route}} مصدر aux",
      "routeDestination": "وجهة الطريق {{route}}",
      "routePolarity": "مسار {{route}} قطبية",
      "routeSource": "طريق {{route}} مصدر",
      "routes": "طرق التعديل",
      "sources": "مصادر التعديل",
      "title": "MOD ماتريكس"
    },
    "osc": {
      "editWavetable": "تحرير جدول الموجات",
      "importDrawWavetable": "استيراد / رسم جدول الموجات"
    },
    "echo": {
      "beatDivision": "تقسيم صدى الصدى",
      "chartAriaDelayLabel": "{{effect}} {{state}}. الزمان {{time}}. العودة اليسرى {{left}}، العودة اليمنى {{right}}.",
      "chartAriaTapeLabel": "{{effect}} {{state}}. الزمان {{time}}. العودة اليسرى {{left}}، العودة اليمنى {{right}}. انجراف الشريط {{drift}}.",
      "delay": "تأخير",
      "driftTitle": "تعديل رأس التأخير الفعلي من نجاح باهر ورفرفة",
      "drift": "الانجراف",
      "history": "~3 ق التاريخ",
      "levelDrift": "المستوى / الانجراف",
      "liveReturn": "عودة حية",
      "pingPongReturn": "عودة بينج بونج",
      "returnAndDrift": "عودة صدى شريط ستيريو والانجراف",
      "routing": "توجيه الصدى",
      "pingPong": "بينج بونج",
      "stereo": "ستيريو",
      "stereoTapeEcho": "صدى شريط ستيريو",
      "sync": "مزامنة",
      "syncedTimeTitle": "الوقت يتبع تقسيم الإيقاع المحدد",
      "tapeEcho": "صدى الشريط",
      "time": "الوقت",
      "visualizerAriaLabel": "{{name}} متخيل"
    },
    "wavetable": {
      "frames": "إطارات",
      "deleteFrame": "حذف الإطار",
      "addFrame": "أضف الإطار"
    },
    "limiter": {
      "ariaLabel": "المحدد",
      "caption": "السقف {{ceiling}} dB",
      "displayAria": "المحدد: ذروة الإدخال {{input}} dB، ذروة الإخراج {{output}} dB، تقليل الكسب {{reduction}} dB"
    }
  },
  "i18n-next48": {
    "common": {
      "audio": "الصوت",
      "browse": "تصفح",
      "off": "إيقاف",
      "output": "الإخراج",
      "save": "حفظ",
      "scope": "النطاق",
      "unsavedChanges": "التغييرات غير المحفوظة"
    },
    "knob": {
      "control": "{{label}} كنترول"
    },
    "stepper": {
      "next": "التالي",
      "previous": "السابق"
    },
    "slider": {
      "wavetablePosition": "موقف Wavetable"
    },
    "filter": {
      "power": "قوة التصفية",
      "title": "مرشح"
    },
    "modulation": {
      "destination": "مود {{route}} وجهة",
      "envDecay": "MOD ENV ديسمبر {{value}}",
      "routeHint": "قم بتوجيه المصدر إلى أي PAD PARAM",
      "source": "مود {{route}} المصدر",
      "title": "MOD"
    },
    "pads": {
      "hint": "انقر للاستماع · انقر نقرًا مزدوجًا فوق الاسم لإعادة تسميته",
      "rename": "إعادة تسمية اللوحة {{number}}",
      "selectedOutput": "إخراج لوحة مختارة",
      "title": "منصات"
    },
    "patch": {
      "label": "التصحيح",
      "name": "اسم التصحيح",
      "next": "التصحيح التالي",
      "padPatch": "رقعة الوسادة",
      "previous": "التصحيح السابق",
      "selection": "اختيار التصحيح"
    },
    "kit": {
      "label": "عدة",
      "name": "اسم الطقم",
      "next": "المجموعة التالية",
      "previous": "الطقم السابق",
      "selection": "اختيار عدة"
    },
    "fx": {
      "delay": "تأخير",
      "group": "مجموعة FX",
      "groupChannelStrip": "DR-1 شريط قنوات مجموعة الطبل",
      "groupChannelStripTitle": "شريط قناة مجموعة الطبل",
      "pad": "لوحة FX",
      "padInsert": "لوحة FX إدراج",
      "pingPong": "بينج بونج",
      "postMix": "مزيج ما بعد",
      "power": "{{label}} قوة",
      "scope": "FX النطاق",
      "selectedPadEffects": "DR-1 تأثيرات الوسادة المحددة",
      "useGroupToLearn": "استخدم المجموعة FX للتعلم"
    },
    "bass": {
      "voiceMode": "مونو · الملاحظة الأخيرة\nالشرائح تركب البيئة"
    },
    "keys": {
      "key": "مفتاح {{number}}",
      "playingHint": "LEGATO = شريحة · SHIFT = لهجة",
      "startHint": "تشغيل مفتاح لبدء تشغيل الجهاز",
      "title": "مفاتيح"
    }
  },
  "i18n-next59": {
    "tracks": {
      "addTrack": "إضافة المسار",
      "track": "المسار",
      "newTrackFolder": "مجلد المسار الجديد",
      "types": {
        "video": "فيديو",
        "audio": "الصوت",
        "overlay": "تراكب",
        "subtitle": "الترجمة",
        "midi": "MIDI",
        "chord": "مسار الوتر"
      }
    },
    "rangeMenu": {
      "cut": "قطع القسم",
      "copy": "قسم النسخ",
      "paste": "لصق القسم في رأس التشغيل",
      "delete": "حذف القسم",
      "insertSilence": "أدخل الصمت",
      "duplicate": "قسم مكرر",
      "clear": "نطاق واضح",
      "overlay": "النطاق المحدد عبر جميع المسارات",
      "splitAtEdges": "تقسيم المقاطع عند حواف النطاق",
      "setLocators": "تعيين نقاط الدخول والخروج إلى النطاق"
    },
    "clipMenu": {
      "insertSilence": "أدخل الصمت قبل التحديد",
      "deleteSection": "حذف القسم عبر المسارات",
      "duplicateSection": "قسم مكرر عبر المسارات",
      "splitAtPlayhead": "انقسام في playhead",
      "editNotes": "تحرير الملاحظات",
      "editVideo": "تحرير الفيديو…",
      "duplicate": "إنشاء نسخة",
      "splitKeepNotes": "تقسيم، مواصلة عبور الملاحظات",
      "repeat": "كرر…",
      "repeatTitle": "كرر المقطع",
      "repeatConfirm": "كرر",
      "renameConfirm": "إعادة تسمية",
      "copies": "نسخ",
      "rename": "إعادة تسمية…",
      "renameTitle": "إعادة تسمية المقطع",
      "name": "الاسم",
      "color": "اللون…",
      "colorTitle": "لون المقطع",
      "noColor": "لا لون",
      "removeTransition": "إزالة الانتقال",
      "crossFadeIn": "عبر تتلاشى في",
      "removeFades": "إزالة التلاشي",
      "fadeInOut": "تتلاشى داخل وخارج",
      "detectBeats": "كشف يدق",
      "regenerateClip": "إعادة إنشاء كمقطع جديد",
      "unlock": "فتح",
      "lock": "قفل",
      "enable": "تمكين",
      "disable": "تعطيل",
      "replaceClip": "استبدال المقطع…",
      "sendToWorkflow": "أرسل إلى workflow…",
      "sendClipsToWorkflow_one": "أرسل {{count}} مقطع إلى workflow…",
      "sendClipsToWorkflow_other": "أرسل {{count}} مقطع إلى الرقم workflow...",
      "sendClipsToWorkflow_zero": "أرسل {{count}} مقاطع إلى workflow…",
      "sendClipsToWorkflow_two": "أرسل {{count}} مقطع إلى workflow…",
      "sendClipsToWorkflow_few": "أرسل {{count}} مقاطع إلى الرقم workflow…",
      "sendClipsToWorkflow_many": "أرسل {{count}} مقطع إلى الرقم workflow...",
      "openNodeEditor": "مفتوح في محرر node",
      "unlink": "إلغاء الارتباط",
      "delete": "حذف"
    },
    "fadeShapes": {
      "fadeIn": "تتلاشى في الشكل",
      "fadeOut": "شكل يتلاشى",
      "labels": {
        "linear": "خطي",
        "sCurve": "منحنى S",
        "plus3dB": "+3 dB",
        "minus3dB": "-3 dB"
      },
      "hints": {
        "linear": "منحدر مستقيم في المستوى.",
        "sCurve": "خففت من كلا الطرفين، مباشرة من خلال الوسط.",
        "plus3dB": "أعلى من خلال المنتصف - يحافظ على المستوى عبر التلاشي المتقاطع.",
        "minus3dB": "أكثر هدوءًا في المنتصف - الجزء الناعم من الخبو يدوم لفترة أطول."
      }
    },
    "script": {
      "add": "إضافة البرنامج النصي",
      "remove": "إزالة البرنامج النصي"
    },
    "controls": {
      "timelineView": "عرض الجدول الزمني",
      "timelineZoom": "تكبير الجدول الزمني",
      "zoomOut": "تصغير الجدول الزمني",
      "horizontalZoom": "التكبير الأفقي",
      "zoomIn": "تكبير الجدول الزمني",
      "zoomToFit": "تكبير لتناسب",
      "trackHeight": "ارتفاع المسار",
      "decreaseTrackHeight": "تقليل ارتفاع المسار",
      "verticalZoom": "التكبير العمودي",
      "increaseTrackHeight": "زيادة ارتفاع المسار"
    },
    "folder": {
      "expand": "توسيع المجلد {{name}}",
      "collapse": "طي المجلد {{name}}",
      "name": "اسم المجلد: {{name}}",
      "renameHint": "انقر نقرًا مزدوجًا لإعادة تسمية المجلد",
      "trackCount_one": "{{count}} المسار",
      "trackCount_other": "{{count}} مسار",
      "trackCount_zero": "{{count}} المسارات",
      "trackCount_two": "{{count}} مسارات",
      "trackCount_few": "{{count}} مسارات",
      "trackCount_many": "{{count}} مسارًا",
      "options": "خيارات المجلد لـ {{name}}",
      "rename": "إعادة تسمية المجلد",
      "ungroup": "إلغاء تجميع المسارات"
    },
    "vst": {
      "desktopOnly": "VST آلة موسيقية يتم تشغيلها في تطبيق NodeTool لسطح المكتب. في المتصفح هذا المسار صامت.",
      "checking": "أبحث عن المضيف VST.",
      "hostMissing": "المضيف VST غير مثبت.",
      "plugin": "VST صك",
      "choose": "اختر مكونًا إضافيًا",
      "missingPlugin": "{{name}} (غير مثبت هنا)",
      "scanning": "مسح مجلدات المكونات الإضافية",
      "none": "لم يتم العثور على VST3 أداة في مجلدات المكونات الإضافية القياسية.",
      "openWindow": "افتح نافذة البرنامج الإضافي",
      "closeWindow": "أغلق نافذة البرنامج الإضافي",
      "rescan": "إعادة المسح",
      "hint": "يتم حفظ التغييرات الصوتية التي تم إجراؤها في نافذة البرنامج الإضافي مع المخطط الزمني. يتم عرض المقاطع من خلال المكون الإضافي عند تشغيلها."
    }
  },
  "i18n-next73": {
    "keyframe": {
      "at": "Keyframe في {{time}}",
      "dragToMove": "اسحب لتحريك هذا keyframe"
    },
    "playhead": {
      "label": "رأس التشغيل"
    },
    "scrollbar": {
      "horizontal": "قم بتمرير المخطط الزمني أفقيًا"
    },
    "ruler": {
      "marker": "علامة",
      "markerSeekHint": "{{label}} - انقر للبحث",
      "markerAt": "{{label}} في {{time}}",
      "deleteMarker": "حذف العلامة {{label}}",
      "barsHint": "مسطرة الأشرطة — انقر أو اسحب لتعيين رأس التشغيل",
      "timeHint": "مسطرة الوقت — انقر أو اسحب لتعيين رأس التشغيل",
      "rangeStart": "بداية النطاق",
      "rangeEnd": "نهاية المدى"
    },
    "clip": {
      "fallbackName": "مقطع {{id}}",
      "label": "{{name}}{{disabled}}",
      "disabled": "(معطل)",
      "fadeIn": "تتلاشى خلال {{seconds}} ثانية",
      "fadeOut": "تتلاشى {{seconds}} ثانية",
      "transitionLength": "طول الفترة الانتقالية",
      "openEntranceAnimation": "فتح ضوابط الرسوم المتحركة للدخول",
      "openExitAnimation": "فتح عناصر التحكم في الرسوم المتحركة للخروج",
      "openLoopAnimation": "حلقة مفتوحة وضوابط الرسوم المتحركة التركيز",
      "loopHandle": "اسحب لتكرار المقطع",
      "trimStart": "تقليم بداية المقطع",
      "trimEnd": "تقليم نهاية المقطع",
      "locked": "مقطع مغلق"
    },
    "trackLane": {
      "locked": "هذا المسار مغلق.",
      "singleAsset": "قم بإسقاط أصل واحد في كل مرة على المسار.",
      "unsupportedMedia": "لا يمكن استيراد \"{{name}}\": نوع وسائط غير مدعوم.",
      "audio": "صوت",
      "videoOrOverlay": "فيديو أو تراكب",
      "incompatibleMedia": "لا يمكن إسقاط أصل {{mediaType}} على هذا المسار {{trackType}} — استخدم المسار {{expected}}.",
      "textClipName": "نص",
      "textClipContent": "نص",
      "label": "المسار: {{name}}"
    },
    "tracks": {
      "region": "منطقة المسارات",
      "undo": "تراجع ({{shortcut}})",
      "undoLabel": "تراجع",
      "redo": "إعادة ({{shortcut}})",
      "redoLabel": "إعادة",
      "generate": "إنشاء",
      "keyboardShortcuts": "اختصارات لوحة المفاتيح (؟)",
      "resizeHeaders": "تغيير حجم رؤوس المسار",
      "title": "المسارات",
      "count": "{{count}} مقطوعة موسيقية"
    }
  },
  "i18n-next79": {
    "clipTransform": {
      "transform": "تحويل",
      "reset": "إعادة التعيين إلى الإعدادات الافتراضية",
      "rotate180": "تدوير 180°",
      "rotate90CW": "تدوير 90° CW",
      "rotate90CCW": "تدوير 90° CCW",
      "flipHorizontal": "الوجه أفقيا",
      "flipVertical": "الوجه عموديا"
    },
    "reframeFocus": {
      "focusPoint": "إعادة صياغة نقطة التركيز"
    },
    "tracking": {
      "selectSubject": "حدد موضوع التتبع",
      "trackedSubject": "موضوع متتبع",
      "instructions": "اسحب حول موضوع ما. أدخل يخلق مربع. مفاتيح الأسهم تحركها. Alt ومفاتيح الأسهم لتغيير حجمه. Shift يستخدم خطوات أكبر. حذف يمسح ذلك. الهروب يوقف التحديد."
    },
    "transformGizmo": {
      "handlesLabel": "مقابض التحويل: مفاتيح الأسهم تحرك المقطع (Shift لـ 10 px)، إعادة تعيين الفترة"
    }
  },
  "i18n-next77": {
    "bl1": {
      "ariaLabel": "BL-1 موالفة الجهير"
    },
    "wt1": {
      "ariaLabel": "WT-1 موالفة wavetable",
      "notPlaying": "لا يتم تشغيل هذا المسار WT-1."
    },
    "wt1Body": {
      "pagesLabel": "وزن-1 صفحة",
      "tabs": {
        "edit": "تحرير",
        "fx": "FX سلسلة",
        "lab": "مختبر"
      },
      "panels": {
        "oscA": "OSC أ",
        "oscB": "OSC ب",
        "ampEnv": "AMP ENV",
        "modEnv": "MOD ENV"
      }
    },
    "fxDevice": {
      "ariaLabel": "{{name}} جهاز"
    },
    "fxControls": {
      "power": "{{label}} قوة",
      "previous": "السابق",
      "next": "التالي"
    },
    "harmony": {
      "chordLane": {
        "ariaLabel": "مسار الوتر {{track}}: انقر فوق مكان فارغ لإضافة وتر",
        "chordAriaLabel": "{{chord}} وتر",
        "empty": "انقر لإضافة وتر أو تحميل التقدم",
        "progression": "التقدم",
        "snap": "المفاجئة وتر",
        "bar": "بار",
        "beat": "فاز",
        "target": "الحبال في القضبان المرئية"
      },
      "scaleStrip": {
        "title": "مقياس",
        "modeLabel": "وضع القياس",
        "modes": {
          "off": "إيقاف",
          "key": "مفتاح",
          "chords": "الحبال"
        },
        "keyField": "مفتاح",
        "keyAriaLabel": "مفتاح المقياس",
        "homeField": "الصفحة الرئيسية",
        "scaleField": "مقياس",
        "typeAriaLabel": "نوع المقياس",
        "autoOption": "تلقائي",
        "keyHint": "ملاحظات مكتوبة تظهر عند التشغيل",
        "chordsHint": "كل وتر يحدد المقياس · استخدم الفجوات في المنزل"
      },
      "chordRows": {
        "showNumerals": "تظهر كأرقام رومانية",
        "preview": "معاينة",
        "tabHint": "Tab: الوتر التالي، Shift-Tab: السابقة",
        "signature": "التوقيع",
        "chord": "وتر",
        "menu": "إجراءات وتر",
        "applyProgression": "تطبيق التقدم...",
        "detect": "كشف الحبال من التحديد",
        "transpose": "تبديل الحبال...",
        "clear": "الحبال واضحة",
        "empty": "لا الحبال بعد. اطلب من المساعد التقدم، أو اختر واحدًا.",
        "selectClip": "حدد MIDI أو مقطع صوتي أولاً.",
        "noTimeline": "لا يوجد جدول زمني مفتوح.",
        "pickerMode": "مجموعة وتر",
        "triads": "الثلاثيات",
        "sevenths": "الحبال السابعة",
        "symbol": "رمز الوتر",
        "semitones": "نصف النغمات",
        "transposeApply": "تبديل",
        "target": "المسار الوتر"
      }
    }
  },
  "i18n-next98": {
    "envelope": {
      "title": "ENV",
      "note": "فلتر الإعلان · AMP ADSR",
      "filter": "مرشح",
      "accent": "لهجة",
      "amp": "AMP"
    },
    "filter": {
      "title": "مرشح",
      "responseLabel": "LFO + ENV → قطع"
    },
    "oscillator": {
      "title": "OSC"
    },
    "sub": {
      "title": "فرعي",
      "shape": "الشكل",
      "octave": "أكتوبر"
    }
  },
  "i18n-next107": {
    "drum": {
      "ampEnv": {
        "title": "AMP ENV",
        "note": "العهد · طلقة واحدة"
      },
      "devicePages": "DR-1 صفحة",
      "tabs": {
        "edit": "تحرير",
        "padFx": "لوحة FX",
        "groupFx": "مجموعة FX"
      },
      "noise": {
        "title": "الضوضاء/الرنين"
      },
      "oscillator": {
        "title": "OSC"
      },
      "pad": {
        "title": "وسادة"
      },
      "pitchEnv": {
        "title": "الملعب ENV"
      },
      "position": "POS",
      "sample": {
        "title": "عينة"
      },
      "fx": {
        "allPads": "الكل 16 منصات"
      },
      "kitBrowser": {
        "title": "مجموعة DR-1",
        "glyphLegend": "ركلة · كمين · قبعة · تومز",
        "audioOff": "ابدأ تشغيل المخطط الزمني الصوتي لسماع المجموعات.",
        "timelinePlaying": "الجدول الزمني يلعب المجموعة.",
        "auditionPlaying": "يتم تشغيل أخدود شريط واحد على التحديد.",
        "playPads": "قم بتشغيل الوسادات لسماع المجموعات.",
        "kick": "ركلة",
        "snare": "كمين",
        "hat": "قبعة",
        "toms": "تومز",
        "kickDecay": "ركلة الاضمحلال",
        "snareDecay": "كمين الاضمحلال",
        "hatDecay": "تسوس القبعة",
        "tempo": "وتيرة"
      },
      "padPatchBrowser": {
        "title": "DR-1 بقع الوسادة",
        "glyphLegend": "الملعب · أمبير · مرشح · المصدر",
        "audioOff": "ابدأ تشغيل المخطط الزمني الصوتي لسماع التصحيحات.",
        "timelinePlaying": "الجدول الزمني يلعب الوسادة.",
        "auditionPlaying": "يتم تشغيل ثلاث ضربات من اللوحة المحددة عند التحديد.",
        "playPad": "قم بتشغيل الوسادة لسماع التصحيحات.",
        "pitch": "الملعب",
        "amp": "AMP",
        "filter": "مرشح",
        "source": "المصدر",
        "pitchEnv": "بيئة الملعب",
        "ampDecay": "اضمحلال الامبير",
        "oscSample": "أوسك / عينة",
        "noiseRing": "الضوضاء / الرنين",
        "off": "خارج"
      }
    }
  },
  "i18n-next112-timeline": {
    "tracks": {
      "emptyHint": "اسحب الوسائط هنا من المكتبة، أو قم بإضافة مسار للبدء."
    },
    "preview": {
      "failureSummary": "فشلت معاينة المخطط الزمني",
      "retry": "أعد محاولة المعاينة",
      "automaticRecoveryFailed": "فشل الاسترداد التلقائي. الجدول الزمني الخاص بك لم يتغير.",
      "restarting": "جارٍ إعادة تشغيل المعاينة…",
      "videoFailure": "توقفت معاينة الفيديو عن فك التشفير. تأكد من أن الفيديو المصدر متاح وقابل للتشغيل.",
      "mediaFailure": "تعذر تحميل وسائط المعاينة. تحقق من اتصالك والأصل المصدر.",
      "rendererFailure": "توقف عارض المعاينة عن العمل. أعد محاولة المعاينة أو أعد تحميل هذا tab.",
      "stale": "قديمة",
      "bakeUnplayable": "خبز غير قابل للتشغيل – مباشر 3D",
      "generating": "توليد…",
      "renderingUnavailable": "عرض المعاينة غير متاح",
      "noMediaAt": "لا توجد وسائط عند {{seconds}} ثانية"
    }
  },
  "i18n-next116": {
    "fableSynth": {
      "tabs": {
        "edit": "تحرير",
        "fxChain": "FX سلسلة"
      },
      "pages": "{{device}} صفحة",
      "controls": {
        "noise": "الضوضاء"
      },
      "wavetableEditor": {
        "title": "قابل للموجة ← {{oscillator}}"
      },
      "bass": {
        "lfo": "LFO",
        "lfoNote": "→ قطع · شريط مغلق",
        "accentSlide": "لهجة · شريحة",
        "accentHint": "السرعة ≥ ACC VEL = ACCENT · التداخل = الشريحة"
      },
      "effects": {
        "drive": "قيادة",
        "chorus": "جوقة"
      },
      "actions": {
        "ok": "حسنًا"
      },
      "presetBrowser": {
        "title": "WT-1 الإعدادات المسبقة"
      }
    }
  },
  "i18n-next119": {
    "trackLane": {
      "addText": "أضف نصًا",
      "addMidiClip": "إضافة MIDI مقطع",
      "addGeneratedClipHere": "أضف المقطع الذي تم إنشاؤه هنا...",
      "closeGap": "إغلاق الفجوة",
      "addBlockoutSet": "إضافة مجموعة الحظر",
      "addBlockoutSetFailed": "لا يمكن إضافة مجموعة الحظر: {{error}}"
    }
  },
  "transformWithWorkflow": {
    "open": "تحويل مع workflow…"
  },
  "timelineAutomation": {
    "groups": {
      "mixer": "خلاط",
      "clips": "مقاطع على هذا المسار"
    },
    "params": {
      "volume": "الحجم",
      "pan": "عموم",
      "opacity": "العتامة",
      "scale": "مقياس",
      "positionX": "الموقف X",
      "positionY": "المنصب Y",
      "rotation": "دوران",
      "brightness": "السطوع",
      "contrast": "التباين",
      "saturation": "التشبع",
      "hue": "هوى",
      "blur": "طمس"
    },
    "showLanes": "عرض ممرات الأتمتة",
    "hideLanes": "إخفاء ممرات الأتمتة",
    "addLane": "أتمتة المعلمة",
    "turnOff": "قم بإيقاف تشغيل المسار",
    "turnOn": "تشغيل الممر",
    "removeLane": "إزالة المسار",
    "missingTarget": "تمت إزالة الجهاز",
    "laneLabel": "حارة الأتمتة: {{name}}",
    "deletePoint": "حذف النقطة",
    "showAutomation": "عرض الأتمتة",
    "mode": "وضع الأتمتة",
    "parameter": "معلمة الأتمتة",
    "modes": {
      "off": "معطل",
      "read": "اقرأ",
      "touch": "المس",
      "latch": "مزلاج",
      "write": "اكتب"
    }
  },
  "stepSequencer": {
    "cmd": {
      "cut": "قطع",
      "copy": "نسخ",
      "paste": "لصق",
      "pasteSteps": "لصق الخطوات",
      "repeatStep": "كرر الخطوة",
      "clearStep": "خطوة واضحة",
      "toggleStep": "تبديل الخطوة",
      "copyRow": "نسخ الصف",
      "pasteRow": "لصق الصف",
      "pasteNewRow": "لصق في صف جديد",
      "pasteRowSettings": "لصق إعدادات الصف",
      "duplicateRow": "صف مكرر مع الواجب التالي",
      "deleteRow": "حذف الصف",
      "deleteUnusedRows": "حذف الصفوف غير المستخدمة",
      "clearRow": "مسح الصف",
      "clearModeRow": "مسح الوضع الحالي للصف",
      "renameRow": "إعادة تسمية الصف",
      "soloRow": "صف منفرد",
      "muteRow": "كتم الصف",
      "clearPattern": "نمط واضح",
      "clearModeAll": "مسح الوضع الحالي لجميع الصفوف",
      "clearModeNoteRows": "مسح وضع التحرير الحالي لصفوف الملاحظات",
      "clearModeAutomationRows": "قم بإلغاء تحديد وضع التحرير الحالي لصفوف التنفيذ التلقائي",
      "transposeUp": "تبديل +1 نصف نغمة",
      "transposeDown": "تبديل -1 نصف نغمة",
      "transposeOctaveUp": "تبديل +1 أوكتاف",
      "transposeOctaveDown": "تبديل -1 أوكتاف",
      "rotatePatternLeft": "تدوير النمط لليسار",
      "rotatePatternRight": "تدوير النمط لليمين",
      "rotateRowLeft": "تدوير الصف لليسار",
      "rotateRowRight": "تدوير الصف لليمين",
      "rotateModeLeft": "تدوير قيم الوضع الحالي إلى اليسار",
      "rotateModeRight": "قم بتدوير قيم الوضع الحالي إلى اليمين",
      "randomizeRows": "عشوائية الصفوف المحددة",
      "randomizeAll": "عشوائية كافة الصفوف",
      "randomizeSteps": "عشوائية الخطوات المحددة",
      "patternRateUp": "زيادة معدل خطوة النمط",
      "patternRateDown": "تقليل معدل خطوة النمط",
      "rowRateUp": "زيادة معدل خطوة الصف",
      "rowRateDown": "تقليل معدل خطوة الصف",
      "loopStartUp": "تحريك الحلقة ابدأ من اليمين",
      "loopStartDown": "نقل حلقة ابدأ اليسار",
      "loopEndUp": "حرك نهاية الحلقة لليمين",
      "loopEndDown": "نقل نهاية الحلقة إلى اليسار",
      "mono": "الوضع الأحادي",
      "savePattern": "حفظ النمط",
      "saveTemplate": "حفظ القالب",
      "storeDefaultTemplate": "تخزين كقالب النمط الافتراضي",
      "revertDefaultTemplate": "العودة إلى قالب النمط الافتراضي",
      "liveRecord": "تسجيل النمط المباشر",
      "learnAdd": "تعلم (إضافة)",
      "nextMode": "وضع التحرير التالي",
      "previousMode": "وضع التحرير السابق",
      "showSubrows": "إظهار المتصفحات الفرعية",
      "hideSubrows": "إخفاء المتصفحات",
      "showAllSubrows": "إظهار المتصفحات الفرعية لجميع الصفوف",
      "hideAllSubrows": "إخفاء المتصفحات الفرعية لجميع الصفوف",
      "browser": "عرض متصفح الأنماط",
      "inspector": "عرض المفتش المحلي",
      "nextPage": "الصفحة التالية",
      "moveLeft": "حدد الخطوة السابقة",
      "moveRight": "حدد الخطوة التالية",
      "moveUp": "حدد الخطوة أعلاه",
      "moveDown": "حدد الخطوة أدناه",
      "extendLeft": "توسيع التحديد لليسار",
      "extendRight": "توسيع التحديد لليمين",
      "mode": {
        "onOff": "تشغيل/إيقاف",
        "velocity": "السرعة / القيمة",
        "gate": "بوابة",
        "tie": "ربطة عنق",
        "note": "ملاحظة",
        "octave": "اوكتاف",
        "repeat": "كرر",
        "chance": "فرصة",
        "offset": "إزاحة",
        "stepRate": "معدل الخطوة",
        "skip": "تخطي",
        "loop": "كرر التشغيل"
      },
      "patternPlayback": {
        "forward": "تشغيل النمط: للأمام",
        "backward": "تشغيل النمط: للخلف",
        "pingPong": "تشغيل النمط: بينج بونج",
        "pendulum": "تشغيل النمط: البندول",
        "wander": "تشغيل النمط: يهيمون على وجوههم",
        "shuffle": "تشغيل النمط: خلط ورق اللعب",
        "random": "تشغيل النمط: عشوائي"
      },
      "rowPlayback": {
        "forward": "تشغيل الصف: إلى الأمام",
        "backward": "تشغيل الصف: للخلف",
        "pingPong": "تشغيل الصف: بينج بونج",
        "pendulum": "تشغيل الصف: البندول",
        "wander": "تشغيل الصف: يهيمون على وجوههم",
        "shuffle": "تشغيل الصف: خلط ورق اللعب",
        "random": "تشغيل الصف: عشوائي"
      },
      "extendUp": "توسيع التحديد لأعلى",
      "extendDown": "توسيع التحديد لأسفل"
    },
    "browser": {
      "patterns": "الأنماط",
      "templates": "قوالب",
      "factory": "مصنع",
      "user": "المستخدم",
      "empty": "لا شيء هنا بعد.",
      "search": "أنماط البحث",
      "actions": "إجراءات النمط",
      "untitled": "نمط بلا عنوان",
      "useProjectKey": "استخدم مفتاح المشروع",
      "newFolder": "مجلد جديد",
      "renameFolder": "إعادة تسمية المجلد",
      "deleteFolder": "حذف المجلد",
      "folderName": "اسم المجلد",
      "folderActions": "إجراءات المجلد"
    }
  },
  "timelineRedesign": {
    "preview": {
      "moreOptions": "خيارات المعاينة",
      "stepFrameHint": "←/→ انتقال بإطار",
      "volume": "مستوى الصوت"
    },
    "toolbar": {
      "moreTools": "مزيد من الأدوات",
      "view": "عرض",
      "barsRuler": "مسطرة الموازير",
      "trackHeight": "ارتفاع المسار"
    },
    "trackHeader": {
      "moreActions": "إجراءات المسار",
      "targetTrack": "المسار الهدف",
      "syncLock": "قفل المزامنة",
      "effectsChain": "سلسلة المؤثرات",
      "automation": "الأتمتة"
    }
  }
};
