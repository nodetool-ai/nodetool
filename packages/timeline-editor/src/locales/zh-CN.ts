export default {
  "common": {
    "save": "保存",
    "cancel": "取消"
  },
  "batch2_25": {
    "common": {
      "apply": "应用"
    },
    "audioGain": {
      "title": "音频增益",
      "change": "更改",
      "setGainTo": "将增益设为",
      "adjustGainBy": "按此值调整增益",
      "gain": "增益",
      "rangeError": "请输入 {{min}} 至 {{max}} dB 之间的值。",
      "noAudio": "所选片段均不含声音。",
      "appliesToOne": "应用于所选片段。",
      "appliesToMany_one": "应用于 {{count}} 个含声音的片段。",
      "appliesToMany_other": "应用于 {{count}} 个含声音的片段。"
    },
    "pasteAttributes": {
      "title": "粘贴属性",
      "confirm": "粘贴",
      "from": "来源：“{{name}}”",
      "empty": "复制的片段没有可应用到这些片段的属性。",
      "groups": {
        "motion": "运动（位置、缩放、旋转、裁剪、圆角）",
        "opacity": "不透明度和混合模式",
        "effects": "视频效果",
        "animations": "动画和关键帧",
        "speed": "速度",
        "volume": "音量",
        "audioEffects": "音频效果"
      }
    },
    "speedDuration": {
      "title": "片段速度/时长",
      "speed": "速度",
      "duration": "时长",
      "rangeError": "{{min}}–{{max}}%",
      "ripple": "波纹编辑，移动后续片段",
      "multipleClips_one": "所有 {{count}} 个片段均采用此速度。时长仍按各片段自身长度计算。",
      "multipleClips_other": "所有 {{count}} 个片段均采用此速度。时长仍按各片段自身长度计算。"
    }
  },
  "batch2_26": {
    "daw": {
      "dock": {
        "noClipOpen": "未打开片段",
        "noClipOpenDescription": "双击 MIDI 片段即可在此编辑音符。",
        "editSelectedClip": "编辑所选片段",
        "mixer": "混音器",
        "devices": "设备",
        "pianoRoll": "钢琴卷帘",
        "harmony": "和声",
        "ariaLabel": "DAW 停靠面板",
        "dock": "停靠面板"
      },
      "mixer": {
        "title": "混音器",
        "channels": "通道",
        "emptyTitle": "没有音频或 MIDI 轨道",
        "emptyDescription": "添加音频或 MIDI 轨道，即可在此混音。",
        "levelEdit": "{{channel}} 电平 {{level}}，编辑",
        "levelDb": "{{channel}} 电平（dB）",
        "channelAriaLabel": "{{channel}} 通道",
        "openInstrument": "打开 {{instrument}}",
        "openTrackInstrument": "打开 {{channel}} 乐器（{{instrument}}）",
        "stereoOut": "立体声输出",
        "pan": "{{channel}} 声像",
        "unmuteChannel": "取消 {{channel}} 静音",
        "muteChannel": "将 {{channel}} 静音",
        "unsolo": "取消独奏",
        "solo": "独奏",
        "unsoloChannel": "取消 {{channel}} 独奏",
        "soloChannel": "{{channel}} 独奏"
      },
      "transport": {
        "masterLevel": "主输出电平",
        "toolbar": "传输控制",
        "returnToStart": "返回起点",
        "pause": "暂停",
        "play": "播放",
        "stopAndReturn": "停止并返回起点",
        "stop": "停止",
        "loopOn": "循环已开启：播放起点到终点范围",
        "loopOff": "循环播放所选范围或屏幕上的小节",
        "loop": "循环",
        "metronomeOn": "节拍器已开启",
        "metronomeOff": "节拍器已关闭",
        "metronome": "节拍器",
        "position": "位置",
        "barsBeatsTicks": "小节、拍和刻度",
        "timecode": "时间码",
        "tempoBpm": "速度（BPM）",
        "timeSignature": "拍号",
        "unmute": "取消静音",
        "mute": "静音",
        "volume": "音量",
        "master": "主输出"
      },
      "effects": {
        "noEditor": "此效果器暂时没有编辑器。",
        "add": "添加效果器"
      },
      "devices": {
        "loading": "正在加载{{label}}",
        "channel": "通道",
        "audio": "音频",
        "noChannelSelected": "未选择通道",
        "noChannelSelectedDescription": "选择一个音频或 MIDI 轨道，或主输出，以查看其设备。",
        "deviceChain": "设备链"
      }
    }
  },
  "batch2_27": {
    "panels": {
      "daw": "DAW",
      "program": "节目监视器",
      "source": "源素材",
      "timeline": "时间线",
      "script": "脚本",
      "inspector": "检查器",
      "shot": "镜头",
      "instruments": "乐器",
      "assistant": "助手",
      "history": "历史记录",
      "code": "代码",
      "storyboard": "故事板",
      "effectControls": "效果控件",
      "motion": "运动",
      "color": "颜色",
      "ai": "AI"
    },
    "unavailable": {
      "tracks": "DAW 模式有自己的轨道视图。关闭 DAW 模式（Alt+M）以打开时间线面板。",
      "source": "在素材中选择一个素材，以便在源素材面板中打开。",
      "shot": "选择一个镜头片段以打开镜头面板。",
      "instruments": "添加 MIDI 轨道以使用乐器面板。",
      "code": "此时间线没有代码。",
      "transcript": "此时间线没有脚本。",
      "generic": "{{panel}}面板暂无可显示内容。"
    }
  },
  "i18n-cont-inspector-02": {
    "keyframes": {
      "properties": {
        "opacity": "不透明度",
        "position": "位置",
        "scale": "缩放",
        "rotation": "旋转",
        "orbit": "环绕",
        "fieldOfView": "视野",
        "zoom": "变焦",
        "cameraPosition": "位置",
        "cameraTarget": "目标",
        "cameraLens": "镜头",
        "cameraRoll": "滚转"
      },
      "inputs": {
        "opacity": "不透明度",
        "positionX": "位置 X",
        "positionY": "位置 Y",
        "scaleX": "缩放 X",
        "scaleY": "缩放 Y",
        "rotationDegrees": "旋转角度",
        "cameraAzimuth": "相机方位角",
        "cameraElevation": "相机仰角",
        "cameraFieldOfView": "相机视野",
        "cameraZoom": "相机变焦",
        "cameraPositionX": "摄像机位置 X",
        "cameraPositionY": "摄像机位置 Y",
        "cameraPositionZ": "摄像机位置 Z",
        "cameraTargetX": "摄像机目标 X",
        "cameraTargetY": "摄像机目标 Y",
        "cameraTargetZ": "摄像机目标 Z",
        "cameraLens": "摄像机镜头(毫米)",
        "cameraRoll": "摄像机滚转(度)"
      },
      "easing": {
        "linear": "线性",
        "easeIn": "缓入",
        "easeOut": "缓出",
        "easeInOut": "缓入缓出",
        "hold": "保持"
      },
      "laneLabel": "{{property}} 关键帧",
      "keyframeAt": "{{property}}，时间 {{time}} 的关键帧",
      "keyframeTooltip": "拖动可调整时间。右键可设置缓动或删除。",
      "keyframeMenuLabel": "{{property}}关键帧选项",
      "deleteKeyframe": "删除关键帧",
      "movePlayheadToAnimate": "将播放头移到片段上以创建动画",
      "stopAnimatingTooltip": "停止为{{property}}创建动画",
      "animateTooltip": "为{{property}}创建动画",
      "stopAnimatingLabel": "停止为{{property}}创建动画",
      "animateLabel": "为{{property}}创建动画",
      "previousKeyframe": "上一个关键帧",
      "deleteAtPlayhead": "删除播放头处的关键帧",
      "addAtPlayhead": "在播放头处添加关键帧",
      "deletePropertyKeyframe": "删除{{property}}关键帧",
      "addPropertyKeyframe": "添加{{property}}关键帧",
      "nextKeyframe": "下一个关键帧"
    }
  },
  "i18n-cont-music-09": {
    "effects": {
      "labels": {
        "gain": "增益",
        "eq3": "三段均衡器",
        "filter": "滤波器",
        "compressor": "压缩器",
        "colorCorrection": "颜色",
        "videoBlur": "模糊",
        "sharpen": "锐化",
        "vignette": "暗角",
        "chromaKey": "色度键",
        "eq": "均衡器",
        "ott": "OTT",
        "comp": "压缩器",
        "drive": "驱动",
        "lab": "实验室",
        "chorus": "合唱",
        "echo": "磁带回声",
        "reverb": "混响",
        "limiter": "限幅器"
      },
      "parameters": {
        "gainDb": "增益",
        "frequency": "频率",
        "q": "Q 值",
        "attackMs": "起音",
        "releaseMs": "释音",
        "kneeDb": "拐点",
        "brightness": "亮度",
        "contrast": "对比度",
        "saturation": "饱和度",
        "hue": "色相",
        "temperature": "色温",
        "tint": "色调",
        "shadows": "阴影",
        "highlights": "高光",
        "radius": "半径",
        "amount": "强度",
        "threshold": "阈值",
        "intensity": "强度",
        "softness": "柔和度",
        "tolerance": "容差",
        "spill": "溢色",
        "thresholdDb": "阈值"
      },
      "mode": "模式",
      "filter": {
        "lowPass": "低通",
        "highPass": "高通",
        "bandPass": "带通"
      },
      "eq": {
        "band": "{{band}} 频段",
        "bands": {
          "low": "低",
          "mid": "中",
          "high": "高"
        },
        "lowShelf": "低频搁架",
        "midPeak": "中频峰值",
        "highShelf": "高频搁架",
        "curveHelp": "拖动控制点可设置频率和增益。滚动中频控制点可更改 Q 值。",
        "curveHint": "拖动频段 · 滚动中频控制点调整 Q 值"
      },
      "frequencyShort": "频率",
      "q": "Q 值",
      "compressor": {
        "ratio": "压缩比",
        "curveHelp": "拖动 T 设置阈值，拖动 R 设置压缩比。滚动 T 可更改拐点宽度。",
        "curveHint": "拖动 T = 阈值 · R = 压缩比 · 滚动 T = 拐点"
      },
      "chromaKeyColor": "抠像颜色",
      "reorderHelp": "拖动以重新排序，或使用 Alt + 方向键",
      "reorder": "重新排序“{{label}}”效果",
      "removeHelp": "移除效果",
      "remove": "移除“{{label}}”效果",
      "fxChain": "效果链",
      "dspChain": "DSP 链",
      "add": "添加",
      "emptyPrefix": "尚无效果。点击",
      "emptySuffix": "以插入效果。"
    }
  },
  "i18n-next3": {
    "timeline": {
      "projectSettings": {
        "title": "项目设置",
        "apply": "应用",
        "canvasSize": "画布尺寸",
        "canvasPreset": "画布预设",
        "width": "宽度",
        "height": "高度",
        "frameRate": "帧率",
        "frameRatePreset": "帧率预设",
        "tempo": "速度",
        "beatsPerBar": "每小节拍数",
        "beatUnit": "拍值",
        "beatOneAt": "第一拍位置",
        "zeroOrMore": "0 或更大",
        "custom": "自定义…",
        "resolutions": {
          "1920x1080": "1080p — 1920 × 1080 (16:9)",
          "1280x720": "720p — 1280 × 720 (16:9)",
          "3840x2160": "4K UHD — 3840 × 2160 (16:9)",
          "1080x1920": "竖屏 — 1080 × 1920 (9:16)",
          "1080x1080": "正方形 — 1080 × 1080 (1:1)",
          "1080x1350": "人像 — 1080 × 1350 (4:5)"
        },
        "parts_one": "你的 {{count}} 个片段会保留原有音符，并以新速度播放。片段会围绕第一拍伸缩。画面和音频片段保持原位。",
        "parts_other": "你的 {{count}} 个片段会保留原有音符，并以新速度播放。片段会围绕第一拍伸缩。画面和音频片段保持原位。",
        "clips_one": "片段",
        "clips_other": "片段",
        "midiNote_one": "你的 {{count}} 个片段会保留原有音符，并以新速度播放。片段会围绕第一拍伸缩。画面和音频片段保持原位。",
        "midiNote_other": "你的 {{count}} 个片段会保留原有音符，并以新速度播放。片段会围绕第一拍伸缩。画面和音频片段保持原位。",
        "canvasHelp": "此设置适用于预览和导出视频。现有片段保留各自的源分辨率，并缩放以适应画布。"
      },
      "adaptFormat": {
        "trackUnavailable": "请先跟踪主体，才能使用“跟随所选对象”。",
        "smartUnavailable": "智能重构需要每个视觉片段都有当前主体轨迹或已设置的构图。在这些信息就绪前，请使用居中。",
        "title": "调整格式",
        "createPlural_one": "创建适配序列",
        "createPlural_other": "创建适配序列",
        "createSingular": "创建适配序列",
        "original": "原始格式",
        "targetFormats": "目标格式",
        "strategy": "策略",
        "center": "居中",
        "smartReframe": "智能重构",
        "followObject": "跟随所选对象",
        "reframeSubject": "重构主体",
        "safeMargin": "安全边距",
        "note": "新序列会共用源媒体。原始编辑不会调整大小或更改。"
      },
      "history": {
        "saveTypes": {
          "manual": "手动",
          "autosave": "自动保存",
          "restore": "恢复"
        },
        "restoreVersionLabel": "恢复版本 {{version}}",
        "deleteVersionLabel": "删除版本 {{version}}",
        "restore": "恢复",
        "delete": "删除",
        "saveAction": "保存版本",
        "restoreAction": "恢复该版本",
        "deleteAction": "删除该版本",
        "saving": "正在保存…",
        "saveVersion": "保存版本",
        "title": "历史记录",
        "loading": "正在加载版本",
        "loadError": "无法加载版本",
        "loadErrorSummary": "时间线版本加载失败",
        "emptyTitle": "暂无版本",
        "emptyDescription": "保存版本以创建序列快照，方便日后恢复。",
        "saveDialogTitle": "保存版本",
        "nameLabel": "名称（可选）",
        "snapshotHelp": "创建当前序列的快照。",
        "restoreQuestion": "恢复？",
        "restoreVersionQuestion": "恢复 v{{version}}？",
        "restoreDescription": "这会用该快照替换当前轨道、片段和标记。",
        "restoreHelp": "系统会先保存当前状态的快照，你可以从此列表撤销恢复。",
        "deleteQuestion": "删除？",
        "deleteVersionQuestion": "删除 v{{version}}？",
        "deleteWarning": "此操作无法撤销。"
      },
      "tools": {
        "select": "选择",
        "cut": "剪切",
        "ripple": {
          "label": "波纹编辑",
          "description": "拖动边缘，后续片段会跟随移动，不会留下空隙"
        },
        "rippleDescription": "修剪或删除后会自动闭合间隙",
        "dropMode": "放置模式",
        "overwrite": "覆盖",
        "overwriteDescription": "放置内容会替换其覆盖的部分",
        "insert": "插入",
        "insertDescription": "放置内容会将后续片段向右推（或在任意模式下按住 Ctrl 拖动）",
        "overlap": "重叠",
        "overlapDescription": "放置内容会叠加并交叉淡化",
        "snap": "吸附",
        "snapDescription": "拖动时按住 Alt 可暂时关闭吸附",
        "bars": "小节",
        "barsDescription": "标尺按小节和拍计数，而非秒",
        "gridDivision": "网格划分",
        "linked": "链接",
        "linkedDescription": "视频及其音频会一起移动",
        "follow": "跟随",
        "followDescription": "播放时滚动轨道，让播放头保持可见",
        "trackSelect": {
          "label": "轨道选择",
          "description": "单击以选择该位置之后的所有片段。按住 Shift 仅选择该轨道"
        },
        "trackSelectBackward": {
          "label": "反向轨道选择",
          "description": "单击以选择该位置之前的所有片段。按住 Shift 仅选择该轨道"
        },
        "roll": {
          "label": "滚动编辑",
          "description": "拖动剪切点，两侧片段一增一减"
        },
        "rateStretch": {
          "label": "速率拉伸",
          "description": "拖动边缘以改变片段速度，适应新的长度"
        },
        "slip": {
          "label": "滑移",
          "description": "拖动片段以更改源素材中播放的部分"
        },
        "slide": {
          "label": "滑动",
          "description": "沿轨道拖动片段，两侧片段会相应修剪"
        },
        "hand": {
          "label": "抓手",
          "description": "拖动以滚动时间线"
        },
        "zoom": {
          "label": "缩放",
          "description": "单击该位置放大。按住 Alt 单击可缩小"
        }
      }
    }
  },
  "i18n-next6": {
    "common": {
      "back": "返回",
      "cancel": "取消",
      "delete": "删除",
      "save": "保存",
      "search": "搜索"
    },
    "preview": {
      "autoQuality": "自动（{{quality}}）",
      "exitFullscreen": "退出全屏",
      "framesPerSecond_one": "{{count}} 帧/秒",
      "framesPerSecond_other": "{{count}} 帧/秒",
      "full": "完整",
      "fullscreen": "全屏",
      "half": "一半",
      "goToStart": "转到开头",
      "goToEnd": "转到结尾",
      "loop": "循环",
      "loopOnDescription": "循环已开启：播放会重复入点到出点的范围",
      "loopPlayback": "循环播放",
      "mute": "静音",
      "nextClipBoundary": "下一个片段边界",
      "pause": "暂停",
      "play": "播放",
      "previewArea": "预览区域",
      "previewQuality": "预览质量",
      "previousClipBoundary": "上一个片段边界",
      "quarter": "四分之一",
      "scrubTimeline": "拖动时间线定位",
      "showMatte": "显示遮罩",
      "showSubjectMatte": "显示所选片段的主体遮罩，而不是画面",
      "stepBackOneFrame": "后退一帧",
      "stepForwardOneFrame": "前进一帧",
      "stop": "停止",
      "stopAndReturnToStart": "停止并返回起点",
      "transport": "播放控制",
      "unmute": "取消静音",
      "volume": "音量"
    },
    "trackHeader": {
      "clickToRename": "单击以重命名",
      "deleteTrack": "删除轨道",
      "deleteTrackQuestion": "删除轨道？",
      "dragToReorder": "拖动以重新排序轨道",
      "duplicateTrack": "复制轨道",
      "editInstrument": "编辑乐器",
      "effectsChainEmpty": "效果链（空）",
      "effectsChain_one": "效果链（{{count}} 个效果）",
      "effectsChain_other": "效果链（{{count}} 个效果）",
      "hideEffectsChain": "隐藏效果链",
      "hideTrack": "隐藏轨道",
      "insertTrackAbove": "在上方插入{{type}}轨道",
      "insertTrackBelow": "在下方插入{{type}}轨道",
      "instrumentFor": "{{name}}的乐器",
      "presetFor": "{{name}}的预设",
      "lockTrack": "锁定轨道",
      "moveToFolder": "移至{{name}}",
      "mute": "静音",
      "newFolderWithTrack": "用此轨道新建文件夹",
      "notTargetedDescription": "未设为目标：播放头处的编辑和粘贴会跳过此轨道。点击可设为目标。",
      "removeFromFolder": "从文件夹中移除",
      "rename": "重命名",
      "reorderTrack": "重新排序{{name}}",
      "resizeTrackHeight": "调整轨道高度",
      "showEffectsChain": "显示效果链",
      "showTrack": "显示轨道",
      "solo": "独奏",
      "syncLockOffDescription": "同步锁定已关闭：其他轨道的波纹编辑不会移动此轨道。点击可开启。",
      "syncLockOnDescription": "同步锁定已开启：其他轨道的波纹编辑会移动此轨道。点击可关闭。",
      "targetTrack": "将{{type}}轨道 {{index}}设为目标",
      "targetedDescription": "已设为目标：播放头处的编辑、源编辑和粘贴会使用此轨道。点击可取消目标。",
      "trackAndClipsDeleted": "轨道“{{name}}”及其所有片段将被删除。",
      "trackName": "轨道名称：{{name}}",
      "trackTypeIndex": "{{type}}轨道 {{index}}",
      "turnSyncLockOff": "关闭同步锁定",
      "turnSyncLockOn": "开启同步锁定",
      "typeIndex": "{{type}} {{index}}",
      "unlockToDelete": "请先解锁轨道“{{name}}”及其片段，再将其删除",
      "unlockTrack": "解锁轨道",
      "unmute": "取消静音",
      "unsolo": "取消独奏"
    }
  },
  "i18n-next15": {
    "wavetable": {
      "decoding": "正在解码…",
      "decodeFailed": "解码失败：{{error}}",
      "audioMetadata": "{{duration}} s · {{sampleRate}} Hz · {{samples}} 个采样",
      "maxFrames_one": "最多 {{count}} 帧",
      "maxFrames_other": "最多 {{count}} 帧",
      "close": "关闭",
      "drawTab": "绘制",
      "importAudio": "导入音频",
      "name": "名称",
      "readOnlyHint": "只读（工厂预设）。复制后可编辑。",
      "drawHint": "拖动以绘制选中的帧。播放时，POS 会在各帧之间渐变。",
      "seed": "初始波形",
      "sine": "正弦波",
      "saw": "锯齿波",
      "square": "方波",
      "triangle": "三角波",
      "pen": "画笔",
      "smooth": "平滑",
      "snap": "吸附",
      "clear": "清除",
      "updateTable": "更新波表",
      "createTable": "创建波表",
      "file": "文件",
      "singleCycle": "单周期",
      "autoDetect": "自动检测",
      "fixedLength": "固定长度",
      "cycle": "周期",
      "samplesPerFrame": "采样点 / 帧",
      "loadAudioToBegin": "加载音频文件以开始",
      "audioModeHelp": "单周期：整个片段作为 1 帧。自动检测：估算音高并按周期切片。固定长度：每 N 个采样点切片。最多 {{count}} 帧。",
      "loadFrames": "加载帧 →",
      "previousPreset": "上一个预设",
      "presetName": "预设名称",
      "preset": "预设",
      "custom": "自定义",
      "factory": "工厂",
      "user": "用户",
      "unsavedChanges": "未保存的更改",
      "nextPreset": "下一个预设",
      "browse": "浏览",
      "save": "保存",
      "scope": "示波器",
      "spectrum": "频谱",
      "midi": "MIDI",
      "voices_one": "个声部",
      "voices_other": "个声部",
      "eqLabel": "四段参数均衡器",
      "fourBand": "4 段",
      "bypass": "旁通",
      "autoEqTitle": "自动均衡：使频谱匹配参考信号",
      "selectEqBand": "选择均衡器频段",
      "selectEqBandNumber": "选择均衡器第 {{count}} 段",
      "eqResponseLabel": "均衡器响应曲线。拖动节点可设置频率和增益。",
      "eqCorrectionTitle": "可使频谱精确匹配参考信号的校正曲线",
      "bypassedSuffix": "，已旁通",
      "eqBandDetails": "均衡器第 {{count}} 段，{{frequency}}，{{gain}}，Q {{q}}{{state}}",
      "eqBandInstructions": "第 {{count}} 段：拖动以调整频率 / 增益 · 滚动调整 Q · Shift 微调 · 双击重置",
      "enableEqBand": "启用均衡器第 {{count}} 段",
      "bandNumber": "第 {{count}} 段",
      "lowShelf": "低架",
      "bell": "钟形",
      "highShelf": "高架",
      "resetSelectedBand": "重置所选频段",
      "reset": "重置"
    },
    "progressionBrowser": {
      "label": "和弦进行浏览器",
      "title": "和弦进行",
      "inKey": "调性：{{key}}",
      "keyLabel": "调性",
      "searchLabel": "搜索和弦进行",
      "searchPlaceholder": "搜索情绪、罗马数字或和弦",
      "random": "随机",
      "done": "完成",
      "familyLabel": "进行类别",
      "all": "全部",
      "listLabel": "和弦进行",
      "barCount_one": "{{count}} 小节",
      "barCount_other": "{{count}} 小节",
      "chordCount_one": "{{count}} 个和弦",
      "chordCount_other": "{{count}} 个和弦",
      "noMatches": "没有匹配的进行。",
      "footer": "点击加载 · ↑ ↓ 浏览列表 · 加载会替换 {{target}} · Enter / Esc 关闭"
    }
  },
  "i18n-next20": {
    "chordEditor": {
      "selected": "已选择",
      "root": "根音",
      "type": "类型",
      "previousInversion": "上一个转位",
      "inversion_one": "转位 {{count}}",
      "inversion_other": "转位 {{count}}",
      "nextInversion": "下一个转位",
      "delete": "删除"
    },
    "bassPatchBrowser": {
      "title": "BL-1 音色",
      "glyphLegend": "波形 · 滤波器 · 包络 · 低频振荡器",
      "timelineAuditionHint": "时间线正在播放此音色。",
      "shortAuditionHint": "选择时播放一小段贝斯旋律。",
      "keysAuditionHint": "按下琴键试听音色。",
      "wave": "波形",
      "filter": "滤波器",
      "env": "包络",
      "lfo": "低频振荡器",
      "reso": "共振",
      "sustain": "延音",
      "lfoDepth": "低频振荡器深度",
      "off": "关闭",
      "envelope": "起音 / 衰减 / 释音"
    },
    "kitMixPanel": {
      "label": "鼓组自动混音",
      "title": "鼓组混音",
      "listening": "正在聆听 {{percent}}%",
      "error": "误差 {{before}} → {{after}} dB",
      "needsTwoPads": "需要至少两个发声鼓垫",
      "playThenLearn": "播放鼓组，然后学习",
      "reference": "鼓组混音参考",
      "amountTitle": "设置要应用的音量拟合幅度",
      "amount": "鼓组混音幅度",
      "stop": "停止",
      "relearn": "重新学习",
      "learn": "学习",
      "apply": "应用",
      "undo": "撤销",
      "spectrumLabel": "鼓组频谱与参考曲线对比",
      "padMovesLabel": "鼓垫音量变化",
      "kitEnergy": "占鼓组能量的 {{percent}}%",
      "hold": "保持"
    }
  },
  "i18n-next24": {
    "presetBrowser": {
      "mode": {
        "kept": "已保留",
        "audition": "试听中",
        "variant": "变体",
        "bKept": "B · 已保留"
      },
      "dialogLabel": "预设浏览器",
      "search": "搜索",
      "searchPresets": "搜索预设",
      "role": "用途",
      "character": "音色特征",
      "collection": "集合",
      "favorites": "收藏",
      "user": "用户",
      "itemCount": "{{visible}} / {{total}}",
      "noMatches": "没有符合这些筛选条件的结果。清除一个筛选标签以查看更多。",
      "removeFavorite": "从收藏中移除 {{name}}",
      "addFavorite": "将 {{name}} 加入收藏",
      "untagged": "未标记",
      "keep": "保留",
      "revert": "还原",
      "vary": "生成变体",
      "phrase": "乐句",
      "close": "关闭",
      "trackDeviceStarting": "音轨设备正在启动。",
      "auditionPhraseOnSelect": "选择预设时会播放一段短乐句。",
      "playKeysToHear": "弹奏琴键以试听预设。",
      "wave": "波形",
      "filter": "滤波器",
      "off": "关闭",
      "resonance": "共振",
      "sustain": "延音",
      "lfoDepth": "LFO 深度"
    },
    "wavetable": {
      "library": "波表库",
      "tableCount_one": "{{count}} 个波表",
      "tableCount_other": "{{count}} 个波表",
      "new": "新建",
      "searchTables": "搜索波表",
      "factory": "出厂",
      "user": "用户",
      "duplicate": "复制",
      "rename": "重命名",
      "delete": "删除"
    },
    "reverb": {
      "return": "{{source}} 返回",
      "liveTail": "实时混响尾音",
      "stereoLevel": "立体声电平",
      "history": "3 s 历史",
      "stereoCorrelationStatus": "立体声相关性：{{status}}",
      "unavailableInSilence": "静音时不可用",
      "visualDescription": "{{source}} {{state}}。左声道返回 {{left}}，右声道返回 {{right}}。立体声相关性 {{correlation}}。",
      "active": "已启用",
      "off": "关闭",
      "bypassed": "已旁通",
      "visualStereoReverb": "立体声混响可视化{{context}}",
      "contextSuffix": "，{{context}}",
      "title": "混响",
      "padSend": "音色发送",
      "sendOff": "发送关闭",
      "stereo": "立体声",
      "bypass": "旁通",
      "stereoReverbTail": "立体声混响尾音",
      "leftReturn": "左声道返回",
      "rightReturn": "右声道返回",
      "stereoCorrelation": "立体声相关性",
      "correlationTooltip": "湿信号 L/R 相关性：+1 为单声道，0 为去相关，−1 为反相",
      "correlation": "相关性",
      "sharedBusNote": "共享总线返回 · 控件应用于此音色"
    }
  },
  "timeline": {
    "timecode": {
      "currentTime": "当前时间",
      "editAria": "{{label}}。点击输入时间或偏移量",
      "editTitle": "点击输入时间码，或使用 +/- 帧移动"
    }
  },
  "i18n-next44-fablesynth-controls": {
    "controlMenu": {
      "actions": "控制操作",
      "setModulationSource": "设置调制源",
      "routePolarity": "路由极性",
      "bipolar": "双极性",
      "remove": "移除 {{route}}"
    },
    "deviceTabs": {
      "pages": "{{device}}页面",
      "edit": "编辑",
      "fx": "效果链",
      "lab": "实验室",
      "padFx": "打击垫效果",
      "groupFx": "组效果"
    },
    "knob": {
      "control": "{{label}}控件"
    },
    "modSourceChip": {
      "dragToControl": "将{{source}}拖到控件上"
    },
    "powerButton": {
      "power": "电源"
    },
    "stepper": {
      "previous": "上一个",
      "next": "下一个"
    },
    "vSlider": {
      "wavetablePosition": "波表位置",
      "position": "位置"
    },
    "dynamics": {
      "low": "低",
      "mid": "中",
      "high": "高",
      "active": "已启用",
      "bypassed": "已旁通",
      "ottAria": "OTT{{state}}。低、中、高频湿增益：{{gains}} dB。",
      "compressorAria": "压缩器{{state}}。输入{{input}}，输出{{output}} dBFS。增益衰减{{reduction}} dB。",
      "audioActivity": "{{kind}}音频活动",
      "input": "输入",
      "output": "输出",
      "auto": "自动",
      "autoCompensation": "测得的自动电平补偿",
      "gainReduction": "自动补偿前的增益衰减"
    },
    "autoComp": {
      "listening": "监听中 {{percent}}%",
      "fitStatus": "{{threshold}} dB · {{ratio}}:1 · {{attack}}/{{release}} ms · ≈{{gainReduction}} dB GR{{bpm}}{{estimate}}{{tooQuiet}}",
      "estimate": "估算",
      "tooQuiet": "此风格的音量过低",
      "playThenLearn": "播放，然后学习",
      "style": "自动压缩风格",
      "depthHelp": "缩放该风格的增益衰减",
      "depth": "自动压缩深度",
      "histogram": "输入电平直方图，阈值 {{threshold}} dB",
      "stop": "停止",
      "relearn": "重新学习",
      "learn": "学习",
      "apply": "应用",
      "undo": "撤销",
      "styles": {
        "glue": "粘合",
        "glueHint": "温和地凝聚总线，让瞬态通过",
        "punch": "冲击",
        "punchHint": "慢启动让击打通过，快速恢复",
        "level": "均衡",
        "levelHint": "平滑忽大忽小的声部",
        "peaks": "峰值",
        "peaksHint": "只捕捉最响的击打",
        "squash": "挤压",
        "squashHint": "密集而明显的泵动"
      }
    },
    "autoEq": {
      "noSignalTap": "没有信号监听点",
      "listening": "监听中 {{percent}}%",
      "moves": "{{change}} dB 调整量",
      "playThenLearn": "播放，然后学习",
      "reference": "自动均衡参考",
      "amountHelp": "校正测得差异的幅度",
      "amount": "自动均衡幅度",
      "stop": "停止",
      "relearn": "重新学习",
      "learn": "学习",
      "apply": "应用",
      "undo": "撤销",
      "references": {
        "mix": "混音 · 现代",
        "mixHint": "均衡的俱乐部/电子音乐母带倾斜",
        "warm": "混音 · 温暖",
        "warmHint": "更暗的高频，更饱满的低频",
        "bright": "混音 · 明亮",
        "brightHint": "突出存在感与空气感",
        "dub": "混音 · Dub",
        "dubHint": "深沉的超低频，柔和而暗的高频",
        "pink": "平直 · 粉红",
        "pinkHint": "每倍频程能量相等",
        "drums": "声部 · 鼓",
        "drumsHint": "鼓点重量，紧致中频，开放高频",
        "bass": "声部 · 贝斯",
        "bassHint": "扎实低频，较少高频",
        "lead": "声部 · 主音",
        "leadHint": "聚焦中频，避开低频",
        "pad": "声部 · 铺底",
        "padHint": "柔和宽广，削弱低频"
      }
    },
    "chorus": {
      "title": "合唱",
      "stereo": "立体声",
      "dry": "干声",
      "bypass": "旁通",
      "active": "已启用",
      "bypassed": "已旁通",
      "aria": "合唱{{state}}。两秒调制预览，不是实时电平表。速率 {{rate}} Hz。左声道延迟 12 ± {{left}} 毫秒，右声道延迟 17 ± {{right}} 毫秒。混合 {{mix}}%。",
      "modulation": "调制",
      "delay": "延迟"
    }
  },
  "i18n-next45-fablesynth-effects": {
    "common": {
      "active": "启用",
      "bright": "明亮",
      "bypass": "旁路",
      "bypassed": "已旁路",
      "dark": "暗淡",
      "neutral": "中性",
      "remove": "移除"
    },
    "drive": {
      "ariaLabel": "Drive",
      "chartAriaLabel": "{{type}} 饱和度{{state}}，强度 {{amount}}%，混合 {{mix}}%。音色{{tone}}。传输曲线和湿音色响应。",
      "hardClipping": "硬削波",
      "saturation": "4× SATURATION",
      "saturationType": "饱和类型",
      "smoothClipping": "平滑软削波",
      "tapeSaturation": "圆润磁带式饱和",
      "transferMix": "传输 / 混合",
      "wetTone": "湿音色"
    },
    "dynamics": {
      "autoCompTitle": "自动压缩：学习输入电平并设置压缩器",
      "autoGainFootnote": "自动增益 · 自动处理前的增益衰减 · 约 3 秒历史",
      "compressorAriaLabel": "压缩器",
      "input": "输入",
      "keyedFootnote": "侧链触发 · 无自动增益 · 增益衰减来自侧链",
      "levelGain": "电平 / ± 增益",
      "ottAriaLabel": "OTT 多频段动态处理",
      "ottFootnote": "120 Hz / 2.5 kHz · 自动处理前的湿增益 · ±24 dB 视图",
      "output": "输出",
      "sidechainOffline": "仅 SQ-4 可用 — 此处没有侧链",
      "sidechain": "侧链",
      "sidechainSource": "压缩器侧链源",
      "softKnee": "软拐点",
      "threeBand": "3 频段"
    },
    "envelope": {
      "pages": "{{title}} 页面"
    },
    "filter": {
      "controls": "滤波器控制",
      "power": "{{filter}} 电源",
      "title": "滤波器"
    },
    "keyboard": {
      "legato": "连奏",
      "legatoTitle": "LEGATO：单声道改变音符时保持包络运行，关闭时重新触发",
      "monoMode": "单声道模式",
      "octaveDown": "降低八度",
      "octaveUp": "升高八度"
    },
    "lab": {
      "ariaLabel": "实验室效果",
      "chartAriaLabel": "{{name}} 参数图示，不是实时电平表",
      "tagline": {
        "crush": "位深 + 采样率降采样，抖动时钟",
        "reso": "四个梳状滤波器按和弦共振",
        "shift": "频移，螺旋式 1/16 回声",
        "spray": "音高颗粒云，散射并反向",
        "glitch": "节拍同步重复，带磁带漂移"
      }
    },
    "lfo": {
      "show": "显示 LFO {{number}}",
      "slot": "LFO 槽位 {{slot}}"
    },
    "matrix": {
      "addRoute": "添加路由",
      "empty": "还没有调制路由。",
      "macros": "宏",
      "polarityTitle": "UNI 向一个方向推动，BI 向两个方向摆动",
      "removeRoute": "移除路由 {{route}}",
      "routeAmount": "路由 {{route}} 强度",
      "routeAuxSource": "路由 {{route}} 辅助源",
      "routeDestination": "路由 {{route}} 目标",
      "routePolarity": "路由 {{route}} 极性",
      "routeSource": "路由 {{route}} 源",
      "routes": "调制路由",
      "sources": "调制源",
      "title": "调制矩阵"
    },
    "osc": {
      "editWavetable": "编辑波表",
      "importDrawWavetable": "导入 / 绘制波表"
    },
    "echo": {
      "beatDivision": "回声节拍划分",
      "chartAriaDelayLabel": "{{effect}}{{state}}。时间 {{time}}。左声道返回 {{left}}，右声道返回 {{right}}。",
      "chartAriaTapeLabel": "{{effect}}{{state}}。时间 {{time}}。左声道返回 {{left}}，右声道返回 {{right}}。磁带漂移 {{drift}}。",
      "delay": "延迟",
      "driftTitle": "颤动和抖动产生的实际延迟头调制",
      "drift": "漂移",
      "history": "约 3 秒历史",
      "levelDrift": "电平 / 漂移",
      "liveReturn": "实时返回",
      "pingPongReturn": "乒乓返回",
      "returnAndDrift": "立体声磁带回声返回和漂移",
      "routing": "回声路由",
      "pingPong": "乒乓",
      "stereo": "立体声",
      "stereoTapeEcho": "立体声磁带回声",
      "sync": "同步",
      "syncedTimeTitle": "时间跟随所选节拍划分",
      "tapeEcho": "磁带回声",
      "time": "时间",
      "visualizerAriaLabel": "{{name}} 可视化器"
    },
    "wavetable": {
      "frames": "帧",
      "deleteFrame": "删除帧",
      "addFrame": "添加帧"
    },
    "limiter": {
      "ariaLabel": "限幅器",
      "caption": "上限 {{ceiling}} dB",
      "displayAria": "限幅器：输入峰值 {{input}} dB，输出峰值 {{output}} dB，增益衰减 {{reduction}} dB"
    }
  },
  "i18n-next48": {
    "common": {
      "audio": "音频",
      "browse": "浏览",
      "off": "关闭",
      "output": "输出",
      "save": "保存",
      "scope": "示波器",
      "unsavedChanges": "未保存的更改"
    },
    "knob": {
      "control": "{{label}}控件"
    },
    "stepper": {
      "next": "下一个",
      "previous": "上一个"
    },
    "slider": {
      "wavetablePosition": "波表位置"
    },
    "filter": {
      "power": "滤波器电源",
      "title": "滤波器"
    },
    "modulation": {
      "destination": "调制{{route}}目标",
      "envDecay": "调制包络衰减 {{value}}",
      "routeHint": "将一个源路由到任意打击垫参数",
      "source": "调制{{route}}源",
      "title": "调制"
    },
    "pads": {
      "hint": "点击试听 · 双击名称重命名",
      "rename": "重命名打击垫 {{number}}",
      "selectedOutput": "所选打击垫输出",
      "title": "打击垫"
    },
    "patch": {
      "label": "音色",
      "name": "音色名称",
      "next": "下一个音色",
      "padPatch": "打击垫音色",
      "previous": "上一个音色",
      "selection": "音色选择"
    },
    "kit": {
      "label": "套件",
      "name": "套件名称",
      "next": "下一个套件",
      "previous": "上一个套件",
      "selection": "套件选择"
    },
    "fx": {
      "delay": "延迟",
      "group": "组效果",
      "groupChannelStrip": "DR-1 鼓组通道条",
      "groupChannelStripTitle": "鼓组通道条",
      "pad": "打击垫效果",
      "padInsert": "打击垫效果插入",
      "pingPong": "乒乓",
      "postMix": "混音后",
      "power": "{{label}}电源",
      "scope": "效果范围",
      "selectedPadEffects": "DR-1 所选打击垫效果",
      "useGroupToLearn": "使用组效果学习"
    },
    "bass": {
      "voiceMode": "单音 · 最后音符\n滑音跟随包络"
    },
    "keys": {
      "key": "音键 {{number}}",
      "playingHint": "连奏 = 滑音 · Shift = 强调",
      "startHint": "播放音键以启动设备",
      "title": "音键"
    }
  },
  "i18n-next59": {
    "tracks": {
      "addTrack": "添加轨道",
      "track": "轨道",
      "newTrackFolder": "新建轨道文件夹",
      "types": {
        "video": "视频",
        "audio": "音频",
        "overlay": "叠加层",
        "subtitle": "字幕",
        "midi": "MIDI",
        "chord": "和弦轨道"
      }
    },
    "rangeMenu": {
      "cut": "剪切段落",
      "copy": "复制段落",
      "paste": "在播放头处粘贴段落",
      "delete": "删除段落",
      "insertSilence": "插入静音",
      "duplicate": "复写段落",
      "clear": "清除范围",
      "overlay": "跨所有轨道选中的范围",
      "splitAtEdges": "在范围边界处分割片段",
      "setLocators": "将入点和出点设为当前范围"
    },
    "clipMenu": {
      "insertSilence": "在选区前插入静音",
      "deleteSection": "跨轨道删除段落",
      "duplicateSection": "跨轨道复写段落",
      "splitAtPlayhead": "在播放头处分割",
      "editNotes": "编辑音符",
      "editVideo": "编辑视频…",
      "duplicate": "复制",
      "splitKeepNotes": "分割并延续跨界音符",
      "repeat": "重复…",
      "repeatTitle": "重复片段",
      "repeatConfirm": "重复",
      "renameConfirm": "重命名",
      "copies": "份数",
      "rename": "重命名…",
      "renameTitle": "重命名片段",
      "name": "名称",
      "color": "颜色…",
      "colorTitle": "片段颜色",
      "noColor": "无颜色",
      "removeTransition": "移除转场",
      "crossFadeIn": "淡入交叉",
      "removeFades": "移除淡化",
      "fadeInOut": "淡入淡出",
      "detectBeats": "检测节拍",
      "regenerateClip": "重新生成新片段",
      "unlock": "解锁",
      "lock": "锁定",
      "enable": "启用",
      "disable": "停用",
      "replaceClip": "替换片段…",
      "sendToWorkflow": "发送到工作流…",
      "sendClipsToWorkflow_one": "将 {{count}} 个片段发送到工作流…",
      "sendClipsToWorkflow_other": "将 {{count}} 个片段发送到工作流…",
      "openNodeEditor": "在节点编辑器中打开",
      "unlink": "取消链接",
      "delete": "删除"
    },
    "fadeShapes": {
      "fadeIn": "淡入形状",
      "fadeOut": "淡出形状",
      "labels": {
        "linear": "线性",
        "sCurve": "S 曲线",
        "plus3dB": "+3 dB",
        "minus3dB": "-3 dB"
      },
      "hints": {
        "linear": "音量按直线渐变。",
        "sCurve": "两端平滑，中间直线变化。",
        "plus3dB": "中段更响，在交叉淡化期间保持音量。",
        "minus3dB": "中段更安静，让淡化的柔和部分持续更久。"
      }
    },
    "script": {
      "add": "添加脚本",
      "remove": "移除脚本"
    },
    "controls": {
      "timelineView": "时间线视图",
      "timelineZoom": "时间线缩放",
      "zoomOut": "缩小时间线",
      "horizontalZoom": "水平缩放",
      "zoomIn": "放大时间线",
      "zoomToFit": "缩放以适合内容",
      "trackHeight": "轨道高度",
      "decreaseTrackHeight": "降低轨道高度",
      "verticalZoom": "垂直缩放",
      "increaseTrackHeight": "增加轨道高度"
    },
    "folder": {
      "expand": "展开文件夹 {{name}}",
      "collapse": "折叠文件夹 {{name}}",
      "name": "文件夹名称：{{name}}",
      "renameHint": "双击重命名文件夹",
      "trackCount_one": "{{count}} 个轨道",
      "trackCount_other": "{{count}} 个轨道",
      "options": "文件夹 {{name}} 的选项",
      "rename": "重命名文件夹",
      "ungroup": "取消轨道分组"
    },
    "vst": {
      "desktopOnly": "VST 乐器只能在 NodeTool 桌面应用中播放。在浏览器中此轨道静音。",
      "checking": "正在查找 VST 主机",
      "hostMissing": "未安装 VST 主机。",
      "plugin": "VST 乐器",
      "choose": "选择插件",
      "missingPlugin": "{{name}}（本机未安装）",
      "scanning": "正在扫描插件文件夹",
      "none": "在标准插件文件夹中未找到 VST3 乐器。",
      "openWindow": "打开插件窗口",
      "closeWindow": "关闭插件窗口",
      "rescan": "重新扫描",
      "hint": "在插件窗口中所做的音色更改会随时间线一起保存。片段播放时通过插件渲染。"
    }
  },
  "i18n-next73": {
    "keyframe": {
      "at": "关键帧：{{time}}",
      "dragToMove": "拖动以移动此关键帧"
    },
    "playhead": {
      "label": "播放头"
    },
    "scrollbar": {
      "horizontal": "水平滚动时间线"
    },
    "ruler": {
      "marker": "标记",
      "markerSeekHint": "{{label}} — 点击跳转",
      "markerAt": "{{label}}，位于 {{time}}",
      "deleteMarker": "删除标记 {{label}}",
      "barsHint": "小节标尺 — 点击或拖动以设置播放头",
      "timeHint": "时间标尺 — 点击或拖动以设置播放头",
      "rangeStart": "范围起点",
      "rangeEnd": "范围终点"
    },
    "clip": {
      "fallbackName": "片段 {{id}}",
      "label": "{{name}}{{disabled}}",
      "disabled": "（已禁用）",
      "fadeIn": "淡入 {{seconds}} 秒",
      "fadeOut": "淡出 {{seconds}} 秒",
      "transitionLength": "转场长度",
      "openEntranceAnimation": "打开入场动画控制",
      "openExitAnimation": "打开出场动画控制",
      "openLoopAnimation": "打开循环和强调动画控制",
      "loopHandle": "拖动以循环播放片段",
      "trimStart": "裁剪片段开头",
      "trimEnd": "裁剪片段结尾",
      "locked": "片段已锁定"
    },
    "trackLane": {
      "locked": "此轨道已锁定。",
      "singleAsset": "一次只能将一个素材拖到轨道上。",
      "unsupportedMedia": "无法导入“{{name}}”：不支持的媒体类型。",
      "audio": "音频",
      "videoOrOverlay": "视频或叠加层",
      "incompatibleMedia": "无法将 {{mediaType}} 素材放到此 {{trackType}} 轨道上，请使用{{expected}}轨道。",
      "textClipName": "文本",
      "textClipContent": "文本",
      "label": "轨道：{{name}}"
    },
    "tracks": {
      "region": "轨道区域",
      "undo": "撤销（{{shortcut}}）",
      "undoLabel": "撤销",
      "redo": "重做（{{shortcut}}）",
      "redoLabel": "重做",
      "generate": "生成",
      "keyboardShortcuts": "键盘快捷键（？）",
      "resizeHeaders": "调整轨道标题宽度",
      "title": "轨道",
      "count": "{{count}} 个轨道"
    }
  },
  "i18n-next79": {
    "clipTransform": {
      "transform": "变换",
      "reset": "重置",
      "rotate180": "旋转 180°",
      "rotate90CW": "顺时针旋转 90°",
      "rotate90CCW": "逆时针旋转 90°",
      "flipHorizontal": "水平翻转",
      "flipVertical": "垂直翻转"
    },
    "reframeFocus": {
      "focusPoint": "重新构图焦点"
    },
    "tracking": {
      "selectSubject": "选择跟踪主体",
      "trackedSubject": "已跟踪主体",
      "instructions": "在主体周围拖动。按 Enter 创建框。使用箭头键移动，使用 Alt 加箭头键调整大小。Shift 使用较大步长。按 Delete 清除。按 Escape 停止选择。"
    },
    "transformGizmo": {
      "handlesLabel": "变换控件：箭头键移动片段（Shift 为 10 px），按句点键重置"
    }
  },
  "i18n-next77": {
    "bl1": {
      "ariaLabel": "BL-1 贝斯合成器"
    },
    "wt1": {
      "ariaLabel": "WT-1 波表合成器",
      "notPlaying": "此音轨不播放 WT-1。"
    },
    "wt1Body": {
      "pagesLabel": "WT-1 页面",
      "tabs": {
        "edit": "编辑",
        "fx": "效果链",
        "lab": "实验室"
      },
      "panels": {
        "oscA": "振荡器 A",
        "oscB": "振荡器 B",
        "ampEnv": "振幅包络",
        "modEnv": "调制包络"
      }
    },
    "fxDevice": {
      "ariaLabel": "{{name}} 设备"
    },
    "fxControls": {
      "power": "{{label}} 电源",
      "previous": "上一个",
      "next": "下一个"
    },
    "harmony": {
      "chordLane": {
        "ariaLabel": "和弦音轨 {{track}}：点击空白位置添加和弦",
        "chordAriaLabel": "{{chord}} 和弦",
        "empty": "点击添加和弦 · 或加载和弦进行",
        "progression": "和弦进行",
        "snap": "和弦吸附",
        "bar": "小节",
        "beat": "拍",
        "target": "可见小节中的和弦"
      },
      "scaleStrip": {
        "title": "音阶",
        "modeLabel": "音阶模式",
        "modes": {
          "off": "关闭",
          "key": "调性",
          "chords": "和弦"
        },
        "keyField": "调",
        "keyAriaLabel": "音阶调性",
        "homeField": "主音",
        "scaleField": "音阶",
        "typeAriaLabel": "音阶类型",
        "autoOption": "自动",
        "keyHint": "播放时书写的音符会吸附到音阶",
        "chordsHint": "每个和弦设置音阶 · 空隙使用主音"
      },
      "chordRows": {
        "showNumerals": "显示为罗马数字",
        "preview": "试听",
        "tabHint": "Tab：下一个和弦，Shift-Tab：上一个",
        "signature": "拍号",
        "chord": "和弦",
        "menu": "和弦操作",
        "applyProgression": "应用和弦进行...",
        "detect": "从所选内容检测和弦",
        "transpose": "移调和弦...",
        "clear": "清除和弦",
        "empty": "还没有和弦。请让助手生成和弦进行，或自行选择。",
        "selectClip": "请先选择 MIDI 或音频片段。",
        "noTimeline": "没有打开的时间线。",
        "pickerMode": "和弦类型",
        "triads": "三和弦",
        "sevenths": "七和弦",
        "symbol": "和弦符号",
        "semitones": "半音",
        "transposeApply": "移调",
        "target": "和弦轨道"
      }
    }
  },
  "i18n-next98": {
    "envelope": {
      "title": "ENV",
      "note": "滤波器 AD · 放大器 ADSR",
      "filter": "滤波器",
      "accent": "强调",
      "amp": "AMP"
    },
    "filter": {
      "title": "滤波器",
      "responseLabel": "LFO + ENV → 截止"
    },
    "oscillator": {
      "title": "OSC"
    },
    "sub": {
      "title": "SUB",
      "shape": "波形",
      "octave": "OCT"
    }
  },
  "i18n-next107": {
    "drum": {
      "ampEnv": {
        "title": "放大器包络",
        "note": "AHD · 单次触发"
      },
      "devicePages": "DR-1 页面",
      "tabs": {
        "edit": "编辑",
        "padFx": "打击垫 FX",
        "groupFx": "组 FX"
      },
      "noise": {
        "title": "噪声/环形调制"
      },
      "oscillator": {
        "title": "OSC"
      },
      "pad": {
        "title": "PAD"
      },
      "pitchEnv": {
        "title": "音高包络"
      },
      "position": "POS",
      "sample": {
        "title": "采样"
      },
      "fx": {
        "allPads": "全部 16 个打击垫"
      },
      "kitBrowser": {
        "title": "DR-1 套件",
        "glyphLegend": "底鼓 · 军鼓 · 镲 · 通鼓",
        "audioOff": "启动时间线音频以试听套件。",
        "timelinePlaying": "时间线正在播放此套件。",
        "auditionPlaying": "选择时会播放一小节律动。",
        "playPads": "敲击打击垫以试听套件。",
        "kick": "底鼓",
        "snare": "军鼓",
        "hat": "镲",
        "toms": "通鼓",
        "kickDecay": "底鼓衰减",
        "snareDecay": "军鼓衰减",
        "hatDecay": "镲衰减",
        "tempo": "速度"
      },
      "padPatchBrowser": {
        "title": "DR-1 打击垫音色",
        "glyphLegend": "音高 · 放大器 · 滤波器 · 声源",
        "audioOff": "启动时间线音频以试听音色。",
        "timelinePlaying": "时间线正在播放此打击垫。",
        "auditionPlaying": "选择时会播放当前打击垫的三次触发。",
        "playPad": "敲击打击垫以试听音色。",
        "pitch": "音高",
        "amp": "放大器",
        "filter": "滤波器",
        "source": "声源",
        "pitchEnv": "音高包络",
        "ampDecay": "放大器衰减",
        "oscSample": "振荡器 / 采样",
        "noiseRing": "噪声 / 环形调制",
        "off": "关闭"
      }
    }
  },
  "i18n-next112-timeline": {
    "tracks": {
      "emptyHint": "将素材从素材库拖到这里，或添加轨道以开始。"
    },
    "preview": {
      "failureSummary": "时间线预览失败",
      "retry": "重试预览",
      "automaticRecoveryFailed": "自动恢复失败。你的时间线未被更改。",
      "restarting": "正在重启预览…",
      "videoFailure": "视频预览停止解码。请检查源视频是否可用且能够播放。",
      "mediaFailure": "无法加载预览素材。请检查网络连接和源素材。",
      "rendererFailure": "预览渲染器停止工作。请重试预览或重新加载此标签页。",
      "stale": "过期",
      "bakeUnplayable": "烘焙内容无法播放 — 实时 3D",
      "generating": "生成中…",
      "renderingUnavailable": "预览渲染不可用",
      "noMediaAt": "{{seconds}} 秒处没有素材"
    }
  },
  "i18n-next116": {
    "fableSynth": {
      "tabs": {
        "edit": "编辑",
        "fxChain": "效果链"
      },
      "pages": "{{device}} 页面",
      "controls": {
        "noise": "噪声"
      },
      "wavetableEditor": {
        "title": "波表 → {{oscillator}}"
      },
      "bass": {
        "lfo": "LFO",
        "lfoNote": "→ 截止频率 · 小节锁定",
        "accentSlide": "重音 · 滑音",
        "accentHint": "力度 ≥ ACC VEL = 重音 · 重叠 = 滑音"
      },
      "effects": {
        "drive": "驱动",
        "chorus": "合唱"
      },
      "actions": {
        "ok": "确定"
      },
      "presetBrowser": {
        "title": "WT-1 预设"
      }
    }
  },
  "i18n-next119": {
    "trackLane": {
      "addText": "添加文本",
      "addMidiClip": "添加 MIDI 片段",
      "addGeneratedClipHere": "在此处添加生成的片段…",
      "closeGap": "关闭间隙",
      "addBlockoutSet": "添加白模场景",
      "addBlockoutSetFailed": "无法添加白模场景：{{error}}"
    }
  },
  "transformWithWorkflow": {
    "open": "用工作流转换…"
  },
  "timelineAutomation": {
    "groups": {
      "mixer": "混音器",
      "clips": "此轨道上的片段"
    },
    "params": {
      "volume": "音量",
      "pan": "声像",
      "opacity": "不透明度",
      "scale": "缩放",
      "positionX": "位置 X",
      "positionY": "位置 Y",
      "rotation": "旋转",
      "brightness": "亮度",
      "contrast": "对比度",
      "saturation": "饱和度",
      "hue": "色相",
      "blur": "模糊"
    },
    "showLanes": "显示自动化轨道",
    "hideLanes": "隐藏自动化轨道",
    "addLane": "自动化参数",
    "turnOff": "关闭此轨道",
    "turnOn": "开启此轨道",
    "removeLane": "移除轨道",
    "missingTarget": "已移除的设备",
    "laneLabel": "自动化轨道：{{name}}",
    "deletePoint": "删除点",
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
      "extendUp": "向上扩展选区",
      "extendDown": "向下扩展选区"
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
      "moreOptions": "预览选项",
      "stepFrameHint": "←/→ 逐帧移动",
      "volume": "音量"
    },
    "toolbar": {
      "moreTools": "更多工具",
      "view": "视图",
      "barsRuler": "小节标尺",
      "trackHeight": "轨道高度"
    },
    "trackHeader": {
      "moreActions": "轨道操作",
      "targetTrack": "目标轨道",
      "syncLock": "同步锁定",
      "effectsChain": "效果链",
      "automation": "自动化"
    }
  }
};
