export default {
  "common": {
    "save": "저장",
    "cancel": "취소"
  },
  "batch2_25": {
    "common": {
      "apply": "적용"
    },
    "audioGain": {
      "title": "오디오 게인",
      "change": "변경",
      "setGainTo": "게인을 다음으로 설정",
      "adjustGainBy": "게인 조정",
      "gain": "게인",
      "rangeError": "{{min}}에서 {{max}}dB 사이의 값을 입력하세요.",
      "noAudio": "선택한 클립에 소리가 없습니다.",
      "appliesToOne": "선택한 클립에 적용됩니다.",
      "appliesToMany_one": "사운드가 포함된 {{count}} 클립에 적용됩니다.",
      "appliesToMany_other": "사운드가 포함된 {{count}} 클립에 적용됩니다."
    },
    "pasteAttributes": {
      "title": "속성 붙여넣기",
      "confirm": "붙여넣기",
      "from": "\"{{name}}\"에서",
      "empty": "복사된 클립에는 해당 클립에 사용할 수 있는 내용이 없습니다.",
      "groups": {
        "motion": "모션(위치, 크기 조정, 회전, 자르기, 모서리)",
        "opacity": "불투명도 및 블렌드 모드",
        "effects": "비디오 효과",
        "animations": "애니메이션 및 키프레임",
        "speed": "속도",
        "volume": "볼륨",
        "audioEffects": "오디오 효과"
      }
    },
    "speedDuration": {
      "title": "클립 속도/지속 시간",
      "speed": "속도",
      "duration": "길이",
      "rangeError": "{{min}}–{{max}}%",
      "ripple": "잔물결 편집, 후행 클립 이동",
      "multipleClips_one": "모든 {{count}} 클립은 이 속도를 사용합니다. 지속 시간은 클립 자체의 길이를 따릅니다.",
      "multipleClips_other": "모든 {{count}} 클립은 이 속도를 사용합니다. 지속 시간은 각 클립의 고유 길이를 따릅니다."
    }
  },
  "batch2_26": {
    "daw": {
      "dock": {
        "noClipOpen": "열린 클립 없음",
        "noClipOpenDescription": "여기에서 해당 노트를 편집하려면 MIDI 클립을 두 번 클릭하세요.",
        "editSelectedClip": "선택한 클립 편집",
        "mixer": "믹서",
        "devices": "장치",
        "pianoRoll": "피아노롤",
        "harmony": "하모니",
        "ariaLabel": "DAW 도크",
        "dock": "독"
      },
      "mixer": {
        "title": "믹서",
        "channels": "채널",
        "emptyTitle": "오디오 또는 MIDI 트랙 없음",
        "emptyDescription": "여기에서 믹스할 오디오 또는 MIDI 트랙을 추가하세요.",
        "levelEdit": "{{channel}} 레벨 {{level}}, 편집",
        "levelDb": "{{channel}} 레벨(dB)",
        "channelAriaLabel": "{{channel}} 채널",
        "openInstrument": "{{instrument}} 열기",
        "openTrackInstrument": "{{channel}} 기기, {{instrument}} 열기",
        "stereoOut": "스테레오 출력",
        "pan": "{{channel}} 팬",
        "unmuteChannel": "음소거 해제 {{channel}}",
        "muteChannel": "음소거 {{channel}}",
        "unsolo": "언솔로",
        "solo": "솔로",
        "unsoloChannel": "언솔로 {{channel}}",
        "soloChannel": "솔로 {{channel}}"
      },
      "transport": {
        "masterLevel": "마스터 레벨",
        "toolbar": "운송",
        "returnToStart": "시작으로 돌아가기",
        "pause": "일시중지",
        "play": "플레이",
        "stopAndReturn": "중지하고 시작으로 돌아가기",
        "stop": "중지",
        "loopOn": "Loop on: 범위 안팎을 재생합니다.",
        "loopOff": "선택 항목이나 화면의 막대를 반복합니다.",
        "loop": "루프",
        "metronomeOn": "메트로놈 켜짐",
        "metronomeOff": "메트로놈 꺼짐",
        "metronome": "메트로놈",
        "position": "위치",
        "barsBeatsTicks": "바, 비트, 틱",
        "timecode": "타임코드",
        "tempoBpm": "BPM의 템포",
        "timeSignature": "박자표",
        "unmute": "음소거 해제",
        "mute": "음소거",
        "volume": "볼륨",
        "master": "마스터"
      },
      "effects": {
        "noEditor": "이 효과에는 아직 편집기가 없습니다.",
        "add": "효과 추가"
      },
      "devices": {
        "loading": "{{label}} 로드 중",
        "channel": "채널",
        "audio": "오디오",
        "noChannelSelected": "선택된 채널이 없습니다",
        "noChannelSelectedDescription": "오디오나 MIDI 트랙 또는 마스터를 선택하여 해당 장치를 확인하세요.",
        "deviceChain": "장치 체인"
      }
    }
  },
  "batch2_27": {
    "panels": {
      "daw": "DAW",
      "program": "프로그램",
      "source": "소스",
      "timeline": "타임라인",
      "script": "스크립트",
      "inspector": "인스펙터",
      "shot": "샷",
      "instruments": "악기",
      "assistant": "어시스턴트",
      "history": "기록",
      "code": "코드",
      "storyboard": "스토리보드",
      "effectControls": "효과 컨트롤",
      "motion": "모션",
      "color": "색상",
      "ai": "AI"
    },
    "unavailable": {
      "tracks": "DAW 모드에는 자체 트랙 뷰가 있습니다. 이 기능을 끄면(Alt+M) 타임라인 패널이 열립니다.",
      "source": "에셋에서 에셋을 선택하여 소스에서 엽니다.",
      "shot": "샷 클립을 선택하여 샷 패널을 엽니다.",
      "instruments": "악기를 사용하려면 MIDI 트랙을 추가하세요.",
      "code": "이 타임라인에는 코드가 없습니다.",
      "transcript": "이 타임라인에는 스크립트가 없습니다.",
      "generic": "{{panel}} 패널에는 아직 표시할 항목이 없습니다."
    }
  },
  "i18n-cont-inspector-02": {
    "keyframes": {
      "properties": {
        "opacity": "불투명도",
        "position": "위치",
        "scale": "스케일",
        "rotation": "회전",
        "orbit": "궤도",
        "fieldOfView": "시야",
        "zoom": "줌",
        "cameraPosition": "위치",
        "cameraTarget": "타깃",
        "cameraLens": "렌즈",
        "cameraRoll": "롤"
      },
      "inputs": {
        "opacity": "불투명도",
        "positionX": "위치 X",
        "positionY": "위치 Y",
        "scaleX": "스케일 X",
        "scaleY": "스케일 Y",
        "rotationDegrees": "회전(도)",
        "cameraAzimuth": "카메라 방위각",
        "cameraElevation": "카메라 고도",
        "cameraFieldOfView": "카메라 시야",
        "cameraZoom": "카메라 줌",
        "cameraPositionX": "카메라 위치 X",
        "cameraPositionY": "카메라 위치 Y",
        "cameraPositionZ": "카메라 위치 Z",
        "cameraTargetX": "카메라 타깃 X",
        "cameraTargetY": "카메라 타깃 Y",
        "cameraTargetZ": "카메라 타깃 Z",
        "cameraLens": "카메라 렌즈(밀리미터)",
        "cameraRoll": "카메라 롤(도)"
      },
      "easing": {
        "linear": "선형",
        "easeIn": "천천히",
        "easeOut": "천천히",
        "easeInOut": "쉽게 들어오고 나가기",
        "hold": "홀드"
      },
      "laneLabel": "{{property}} 키프레임",
      "keyframeAt": "{{time}}의 {{property}} 키프레임",
      "keyframeTooltip": "드래그하여 시간을 재조정하세요. 완화 또는 삭제하려면 마우스 오른쪽 버튼을 클릭하세요.",
      "keyframeMenuLabel": "{{property}} 키프레임 옵션",
      "deleteKeyframe": "키프레임 삭제",
      "movePlayheadToAnimate": "애니메이션을 적용하려면 재생헤드를 클립 위로 이동하세요.",
      "stopAnimatingTooltip": "{{property}} 애니메이션 중지",
      "animateTooltip": "{{property}} 애니메이션",
      "stopAnimatingLabel": "{{property}} 애니메이션 중지",
      "animateLabel": "{{property}} 애니메이션",
      "previousKeyframe": "이전 키프레임",
      "deleteAtPlayhead": "플레이헤드에서 키프레임 삭제",
      "addAtPlayhead": "플레이헤드에 키프레임 추가",
      "deletePropertyKeyframe": "{{property}} 키프레임 삭제",
      "addPropertyKeyframe": "{{property}} 키프레임 추가",
      "nextKeyframe": "다음 키프레임"
    }
  },
  "i18n-cont-music-09": {
    "effects": {
      "labels": {
        "gain": "게인",
        "eq3": "3밴드 EQ",
        "filter": "필터",
        "compressor": "컴프레서",
        "colorCorrection": "색상",
        "videoBlur": "흐림",
        "sharpen": "선명하게",
        "vignette": "비네트",
        "chromaKey": "크로마키",
        "eq": "EQ",
        "ott": "OTT",
        "comp": "컴프레서",
        "drive": "드라이브",
        "lab": "연구실",
        "chorus": "코러스",
        "echo": "테이프 에코",
        "reverb": "리버브",
        "limiter": "리미터"
      },
      "parameters": {
        "gainDb": "게인",
        "frequency": "빈도",
        "q": "Q",
        "attackMs": "어택",
        "releaseMs": "릴리스",
        "kneeDb": "무릎",
        "brightness": "밝기",
        "contrast": "대비",
        "saturation": "채도",
        "hue": "색조",
        "temperature": "온도",
        "tint": "색조",
        "shadows": "그림자",
        "highlights": "하이라이트",
        "radius": "반경",
        "amount": "강도",
        "threshold": "임계값",
        "intensity": "강도",
        "softness": "부드러움",
        "tolerance": "공차",
        "spill": "유출",
        "thresholdDb": "임계값"
      },
      "mode": "모드",
      "filter": {
        "lowPass": "로우패스",
        "highPass": "하이패스",
        "bandPass": "대역통과"
      },
      "eq": {
        "band": "{{band}} 밴드",
        "bands": {
          "low": "낮음",
          "mid": "중간",
          "high": "높음"
        },
        "lowShelf": "낮은 선반",
        "midPeak": "중간 피크",
        "highShelf": "높은 선반",
        "curveHelp": "핸들을 드래그하여 주파수 및 이득을 설정하세요. Q를 변경하려면 중간 핸들을 스크롤하세요.",
        "curveHint": "드래그 밴드 · Q의 중간 스크롤"
      },
      "frequencyShort": "주파수",
      "q": "Q",
      "compressor": {
        "ratio": "비율",
        "curveHelp": "임계값을 설정하려면 T를 드래그하고, 비율을 설정하려면 R을 드래그하세요. 무릎 너비를 변경하려면 T를 스크롤하세요.",
        "curveHint": "드래그 T = 임계값 · R = 비율 · 스크롤 T = 무릎"
      },
      "chromaKeyColor": "키 컬러",
      "reorderHelp": "드래그하여 재정렬하거나 Alt + 화살표 키를 사용하세요.",
      "reorder": "{{label}} 효과 재정렬",
      "removeHelp": "효과 제거",
      "remove": "{{label}} 효과 제거",
      "fxChain": "FX 체인",
      "dspChain": "DSP 체인",
      "add": "추가",
      "emptyPrefix": "효과가 없습니다. 클릭",
      "emptySuffix": "하나를 삽입합니다."
    }
  },
  "i18n-next3": {
    "timeline": {
      "projectSettings": {
        "title": "프로젝트 설정",
        "apply": "적용",
        "canvasSize": "캔버스 크기",
        "canvasPreset": "캔버스 사전 설정",
        "width": "너비",
        "height": "높이",
        "frameRate": "프레임 속도",
        "frameRatePreset": "프레임 속도 사전 설정",
        "tempo": "템포",
        "beatsPerBar": "마디당 비트",
        "beatUnit": "비트 유닛",
        "beatOneAt": "에 하나를 이길",
        "zeroOrMore": "0 이상",
        "custom": "맞춤형…",
        "resolutions": {
          "1920x1080": "1080p — 1920 × 1080(16:9)",
          "1280x720": "720p — 1280 × 720(16:9)",
          "3840x2160": "4K UHD — 3840 × 2160(16:9)",
          "1080x1920": "수직 — 1080 × 1920 (9:16)",
          "1080x1080": "정사각형 — 1080 × 1080(1:1)",
          "1080x1350": "세로 — 1080 × 1350(4:5)"
        },
        "parts_one": "{{count}} 파트는 동일한 음을 유지하고 새로운 속도로 연주됩니다. 클립은 비트 1 주위로 늘어납니다. 사진 및 오디오 클립은 해당 위치에 유지됩니다.",
        "parts_other": "{{count}} 파트는 동일한 음을 유지하고 새로운 속도로 연주합니다. 클립은 비트 1 주위로 늘어납니다. 사진 및 오디오 클립은 해당 위치에 유지됩니다.",
        "clips_one": "클립",
        "clips_other": "클립",
        "midiNote_one": "{{count}} 부분은 동일한 음을 유지하고 새로운 속도로 재생됩니다. 즉, 클립이 1비트 주위로 늘어납니다. 사진 및 오디오 클립은 해당 위치에 유지됩니다.",
        "midiNote_other": "{{count}} 파트는 동일한 음을 유지하고 새로운 속도로 재생됩니다. 즉, 클립이 1비트 주위로 늘어납니다. 사진 및 오디오 클립은 해당 위치에 유지됩니다.",
        "canvasHelp": "미리보기 및 내보낸 비디오에 적용됩니다. 기존 클립은 자체 소스 해상도를 유지하며 캔버스에 맞게 크기가 조정됩니다."
      },
      "adaptFormat": {
        "trackUnavailable": "\"선택한 개체 따라가기\"를 사용하려면 먼저 피사체를 추적하세요.",
        "smartUnavailable": "스마트 리프레임에는 모든 시각적 클립에 대해 현재 주제 트랙이나 제작된 프레이밍이 필요합니다. 해당 신호가 존재할 때까지 Center를 사용하십시오.",
        "title": "형식에 적응",
        "createPlural_one": "적응 만들기",
        "createPlural_other": "적응 만들기",
        "createSingular": "적응 만들기",
        "original": "원본",
        "targetFormats": "대상 형식",
        "strategy": "전략",
        "center": "가운데",
        "smartReframe": "스마트 리프레임",
        "followObject": "선택한 개체 따르기",
        "reframeSubject": "주제 재구성",
        "safeMargin": "안전마진",
        "note": "새 시퀀스는 소스 미디어를 공유합니다. 원본 편집 내용은 크기가 조정되거나 변경되지 않습니다."
      },
      "history": {
        "saveTypes": {
          "manual": "매뉴얼",
          "autosave": "자동",
          "restore": "복원"
        },
        "restoreVersionLabel": "복원 버전 {{version}}",
        "deleteVersionLabel": "버전 삭제 {{version}}",
        "restore": "복원",
        "delete": "삭제",
        "saveAction": "버전 저장",
        "restoreAction": "해당 버전을 복원하세요",
        "deleteAction": "해당 버전 삭제",
        "saving": "저장 중…",
        "saveVersion": "버전 저장",
        "title": "기록",
        "loading": "버전 로드 중",
        "loadError": "버전을 로드할 수 없습니다.",
        "loadErrorSummary": "타임라인 버전을 로드하지 못했습니다.",
        "emptyTitle": "아직 버전이 없습니다.",
        "emptyDescription": "다시 돌아올 수 있는 시퀀스의 스냅샷을 보려면 버전을 저장하세요.",
        "saveDialogTitle": "버전 저장",
        "nameLabel": "이름(선택사항)",
        "snapshotHelp": "현재 있는 그대로 시퀀스의 스냅샷을 찍습니다.",
        "restoreQuestion": "복원하시겠습니까?",
        "restoreVersionQuestion": "v{{version}}을(를) 복원하시겠습니까?",
        "restoreDescription": "그러면 현재 트랙, 클립 및 마커가 해당 스냅샷으로 대체됩니다.",
        "restoreHelp": "현재 상태의 스냅샷이 먼저 저장되므로 이 목록에서 복원을 실행 취소할 수 있습니다.",
        "deleteQuestion": "삭제하시겠습니까?",
        "deleteVersionQuestion": "v{{version}}을 삭제하시겠습니까?",
        "deleteWarning": "이 작업은 취소할 수 없습니다."
      },
      "tools": {
        "select": "선택",
        "cut": "컷",
        "ripple": {
          "label": "리플 편집",
          "description": "가장자리를 드래그합니다. 나중에 클립이 이어지므로 간격이 열리지 않습니다."
        },
        "rippleDescription": "다듬기와 삭제로 간격을 좁힙니다.",
        "dropMode": "드롭 모드",
        "overwrite": "덮어쓰기",
        "overwriteDescription": "한 방울이 그것이 덮는 것을 대체합니다.",
        "insert": "삽입",
        "insertDescription": "드롭하면 이후 클립을 오른쪽으로 밀어냅니다(또는 모든 모드에서 Ctrl+드래그).",
        "overlap": "중복",
        "overlapDescription": "드롭 스택 및 크로스 페이드",
        "snap": "스냅",
        "snapDescription": "우회하려면 Alt 키를 누른 채 드래그하세요.",
        "bars": "바",
        "barsDescription": "눈금자는 초가 아닌 마디와 비트를 계산합니다.",
        "gridDivision": "그리드 분할",
        "linked": "연결됨",
        "linkedDescription": "비디오와 오디오가 함께 움직입니다.",
        "follow": "팔로우",
        "followDescription": "재생 중에 재생 헤드가 계속 보이도록 트랙이 스크롤됩니다.",
        "trackSelect": {
          "label": "트랙 선택",
          "description": "그 이후의 모든 클립을 선택하려면 클릭하세요. Shift: 해당 트랙만"
        },
        "trackSelectBackward": {
          "label": "뒤로 트랙 선택",
          "description": "거기까지의 모든 클립을 선택하려면 클릭하세요. Shift: 해당 트랙만"
        },
        "roll": {
          "label": "롤링 편집",
          "description": "컷을 드래그합니다. 그것을 가로지르는 클립은 이것이 얻는 것을 포기합니다."
        },
        "rateStretch": {
          "label": "비율 확장",
          "description": "가장자리를 드래그합니다. 새로운 길이를 채우기 위해 클립의 속도가 변경됩니다."
        },
        "slip": {
          "label": "슬립",
          "description": "클립을 드래그하여 재생되는 소스 부분을 변경하세요."
        },
        "slide": {
          "label": "슬라이드",
          "description": "트랙을 따라 클립을 드래그합니다. 양쪽의 클립을 따라 다듬습니다."
        },
        "hand": {
          "label": "손",
          "description": "타임라인을 스크롤하려면 드래그하세요."
        },
        "zoom": {
          "label": "줌",
          "description": "해당 지점을 클릭하면 확대됩니다. Alt 키를 누른 채 클릭하면 축소됩니다."
        }
      }
    }
  },
  "i18n-next6": {
    "common": {
      "back": "뒤로",
      "cancel": "취소",
      "delete": "삭제",
      "save": "저장",
      "search": "검색"
    },
    "preview": {
      "autoQuality": "자동({{quality}})",
      "exitFullscreen": "전체 화면 종료",
      "framesPerSecond_one": "{{count}}fps",
      "framesPerSecond_other": "{{count}}fps",
      "full": "전체",
      "fullscreen": "전체 화면",
      "half": "절반",
      "goToStart": "시작으로 이동",
      "goToEnd": "끝으로 이동",
      "loop": "루프",
      "loopOnDescription": "루프 온(Loop on): 재생이 범위 내에서 범위 밖으로 반복됩니다.",
      "loopPlayback": "루프 재생",
      "mute": "음소거",
      "nextClipBoundary": "다음 클립 경계",
      "pause": "일시중지",
      "play": "플레이",
      "previewArea": "미리보기 영역",
      "previewQuality": "미리보기 품질",
      "previousClipBoundary": "이전 클립 경계",
      "quarter": "분기",
      "scrubTimeline": "스크럽 타임라인",
      "showMatte": "매트 표시",
      "showSubjectMatte": "프레임 대신 선택한 클립의 주제 매트 표시",
      "stepBackOneFrame": "한 프레임 뒤로 이동",
      "stepForwardOneFrame": "한 프레임 앞으로 이동",
      "stop": "중지",
      "stopAndReturnToStart": "중지하고 시작으로 돌아가기",
      "transport": "운송",
      "unmute": "음소거 해제",
      "volume": "볼륨"
    },
    "trackHeader": {
      "clickToRename": "이름을 바꾸려면 클릭하세요.",
      "deleteTrack": "트랙 삭제",
      "deleteTrackQuestion": "트랙을 삭제하시겠습니까?",
      "dragToReorder": "트랙을 재정렬하려면 드래그하세요.",
      "duplicateTrack": "중복된 트랙",
      "editInstrument": "악기 편집",
      "effectsChainEmpty": "효과 체인(비어 있음)",
      "effectsChain_one": "효과 체인({{count}} 효과)",
      "effectsChain_other": "효과 체인({{count}} 효과)",
      "hideEffectsChain": "효과 체인 숨기기",
      "hideTrack": "트랙 숨기기",
      "insertTrackAbove": "위에 {{type}} 트랙을 삽입하세요.",
      "insertTrackBelow": "아래에 {{type}} 트랙을 삽입하세요.",
      "instrumentFor": "{{name}}용 기기",
      "presetFor": "{{name}}에 대한 사전 설정",
      "lockTrack": "트랙 잠금",
      "moveToFolder": "{{name}}로 이동",
      "mute": "음소거",
      "newFolderWithTrack": "이 트랙이 포함된 새 폴더",
      "notTargetedDescription": "대상 지정되지 않음: 재생 헤드에서 편집하고 붙여넣으면 이 트랙을 건너뜁니다. 클릭하여 타겟팅하세요.",
      "removeFromFolder": "폴더에서 제거",
      "rename": "이름 바꾸기",
      "reorderTrack": "{{name}} 재정렬",
      "resizeTrackHeight": "트랙 높이 크기 조정",
      "showEffectsChain": "효과 체인 표시",
      "showTrack": "트랙 표시",
      "solo": "솔로",
      "syncLockOffDescription": "동기화 잠금 꺼짐: 다른 트랙의 잔물결이 이 트랙을 그대로 둡니다. 켜려면 클릭하세요.",
      "syncLockOnDescription": "동기화 잠금 켜기: 다른 트랙의 잔물결이 이 트랙을 이동합니다. 끄려면 클릭하세요.",
      "targetTrack": "대상 {{type}} 트랙 {{index}}",
      "targetedDescription": "대상: 재생 헤드 편집, 소스 편집 및 붙여넣기가 이 트랙을 사용합니다. 타겟팅을 해제하려면 클릭하세요.",
      "trackAndClipsDeleted": "\"{{name}}\" 트랙과 해당 클립이 모두 삭제됩니다.",
      "trackName": "트랙 이름: {{name}}",
      "trackTypeIndex": "{{type}} 트랙 {{index}}",
      "turnSyncLockOff": "동기화 잠금 끄기",
      "turnSyncLockOn": "동기화 잠금 켜기",
      "typeIndex": "{{type}} {{index}}",
      "unlockToDelete": "삭제하려면 트랙 \"{{name}}\" 및 해당 클립을 잠금 해제하세요.",
      "unlockTrack": "트랙 잠금 해제",
      "unmute": "음소거 해제",
      "unsolo": "언솔로"
    }
  },
  "i18n-next15": {
    "wavetable": {
      "decoding": "디코딩…",
      "decodeFailed": "디코딩 실패: {{error}}",
      "audioMetadata": "{{duration}}초 · {{sampleRate}}Hz · {{samples}} 샘플",
      "maxFrames_one": "최대 {{count}} 프레임",
      "maxFrames_other": "최대 {{count}} 프레임",
      "close": "닫기",
      "drawTab": "무승부",
      "importAudio": "오디오 가져오기",
      "name": "이름",
      "readOnlyHint": "읽기 전용(공장). 편집하려면 복제하세요.",
      "drawHint": "드래그하여 선택한 프레임을 그립니다. POS는 재생 중인 프레임을 통해 변형됩니다.",
      "seed": "종자",
      "sine": "사인",
      "saw": "톱",
      "square": "사각파",
      "triangle": "삼각형",
      "pen": "펜",
      "smooth": "부드러운",
      "snap": "스냅",
      "clear": "지우기",
      "updateTable": "테이블 업데이트",
      "createTable": "테이블 생성",
      "file": "파일",
      "singleCycle": "단일 사이클",
      "autoDetect": "자동 감지",
      "fixedLength": "고정 길이",
      "cycle": "주기",
      "samplesPerFrame": "샘플/프레임",
      "loadAudioToBegin": "시작하려면 오디오 파일을 로드하세요.",
      "audioModeHelp": "단일 주기: 전체 클립 = 1프레임. 자동 감지: 피치, 사이클당 슬라이스를 추정합니다. 고정 길이: N 샘플마다 슬라이스합니다. 최대 {{count}} 프레임.",
      "loadFrames": "프레임 로드 →",
      "previousPreset": "이전 사전 설정",
      "presetName": "프리셋 이름",
      "preset": "프리셋",
      "custom": "맞춤",
      "factory": "공장",
      "user": "사용자",
      "unsavedChanges": "저장되지 않은 변경사항",
      "nextPreset": "다음 프리셋",
      "browse": "찾아보기",
      "save": "저장",
      "scope": "범위",
      "spectrum": "스펙트럼",
      "midi": "미디",
      "voices_one": "음성",
      "voices_other": "목소리",
      "eqLabel": "4밴드 파라메트릭 이퀄라이저",
      "fourBand": "4밴드",
      "bypass": "우회",
      "autoEqTitle": "자동 EQ: 스펙트럼을 기준과 일치시킵니다.",
      "selectEqBand": "EQ 밴드 선택",
      "selectEqBandNumber": "EQ 밴드 {{count}} 선택",
      "eqResponseLabel": "EQ 응답. 노드를 드래그하여 주파수와 게인을 설정하세요.",
      "eqCorrectionTitle": "참조와 정확히 일치하는 수정",
      "bypassedSuffix": ", 우회",
      "eqBandDetails": "EQ 밴드 {{count}}, {{frequency}}, {{gain}}, Q {{q}}{{state}}",
      "eqBandInstructions": "밴드 {{count}}: 주파수 드래그 / 게인 · Q 스크롤 · 미세한 이동 · 재설정하려면 두 번 클릭",
      "enableEqBand": "EQ 밴드 활성화 {{count}}",
      "bandNumber": "밴드 {{count}}",
      "lowShelf": "낮은 선반",
      "bell": "벨",
      "highShelf": "높은 선반",
      "resetSelectedBand": "선택한 밴드 재설정",
      "reset": "재설정"
    },
    "progressionBrowser": {
      "label": "코드 진행 브라우저",
      "title": "코드 진행",
      "inKey": "{{key}}에서",
      "keyLabel": "열쇠",
      "searchLabel": "코드 진행 검색",
      "searchPlaceholder": "무드, 숫자, 코드 검색",
      "random": "무작위",
      "done": "완료",
      "familyLabel": "진행 가족",
      "all": "모두",
      "listLabel": "코드 진행",
      "barCount_one": "{{count}} 바",
      "barCount_other": "{{count}} 바",
      "chordCount_one": "{{count}} 코드",
      "chordCount_other": "{{count}} 코드",
      "noMatches": "진행 상황이 일치하지 않습니다.",
      "footer": "로드하려면 클릭하세요 · ↑ ↓ 목록을 통해 단계 · 로드하는 것은 {{target}} 대체 · Enter / Esc 닫기"
    }
  },
  "i18n-next20": {
    "chordEditor": {
      "selected": "선택됨",
      "root": "루트",
      "type": "유형",
      "previousInversion": "이전 반전",
      "inversion_one": "INV {{count}}",
      "inversion_other": "INV {{count}}",
      "nextInversion": "다음 반전",
      "delete": "삭제"
    },
    "bassPatchBrowser": {
      "title": "BL-1 패치",
      "glyphLegend": "웨이브 · 필터 · 환경 · lfo",
      "timelineAuditionHint": "타임라인이 패치를 재생합니다.",
      "shortAuditionHint": "선택 시 짧은 베이스 라인이 재생됩니다.",
      "keysAuditionHint": "패치를 들으려면 건반을 연주하세요.",
      "wave": "웨이브",
      "filter": "필터",
      "env": "환경",
      "lfo": "LFO",
      "reso": "레소",
      "sustain": "서스테인",
      "lfoDepth": "LFO 깊이",
      "off": "꺼짐",
      "envelope": "A / D / R"
    },
    "kitMixPanel": {
      "label": "키트 자동 혼합",
      "title": "키트 믹스",
      "listening": "듣는 중 {{percent}}%",
      "error": "오류 {{before}} → {{after}}dB",
      "needsTwoPads": "두 개의 사운드 패드가 필요합니다",
      "playThenLearn": "키트를 플레이하고 배워보세요",
      "reference": "키트 믹스 참조",
      "amountTitle": "장착된 레벨의 이동량은 얼마나 사용됩니까?",
      "amount": "키트 믹스량",
      "stop": "중지",
      "relearn": "다시 배우기",
      "learn": "학습",
      "apply": "신청",
      "undo": "실행 취소",
      "spectrumLabel": "참조에 대한 키트 스펙트럼",
      "padMovesLabel": "패드 레벨 이동",
      "kitEnergy": "키트 에너지의 {{percent}}%",
      "hold": "보류"
    }
  },
  "i18n-next24": {
    "presetBrowser": {
      "mode": {
        "kept": "유지",
        "audition": "오디션",
        "variant": "변형",
        "bKept": "B · 유지"
      },
      "dialogLabel": "사전 설정된 브라우저",
      "search": "검색",
      "searchPresets": "사전 설정 검색",
      "role": "역할",
      "character": "캐릭터",
      "collection": "컬렉션",
      "favorites": "즐겨찾기",
      "user": "사용자",
      "itemCount": "{{visible}}/{{total}}",
      "noMatches": "이 필터와 일치하는 항목이 없습니다. 더 많은 내용을 보려면 칩을 삭제하세요.",
      "removeFavorite": "즐겨찾기에서 {{name}} 제거",
      "addFavorite": "즐겨찾기에 {{name}} 추가",
      "untagged": "태그가 지정되지 않은",
      "keep": "유지",
      "revert": "되돌리기",
      "vary": "다양하다",
      "phrase": "문구",
      "close": "닫기",
      "trackDeviceStarting": "트랙 장치가 시작 중입니다.",
      "auditionPhraseOnSelect": "선택 시 짧은 문구가 재생됩니다.",
      "playKeysToHear": "프리셋을 들으려면 건반을 연주하세요.",
      "wave": "웨이브",
      "filter": "필터",
      "off": "꺼짐",
      "resonance": "레소",
      "sustain": "서스테인",
      "lfoDepth": "LFO 깊이"
    },
    "wavetable": {
      "library": "도서관",
      "tableCount_one": "{{count}} 테이블",
      "tableCount_other": "{{count}} 테이블",
      "new": "새로운",
      "searchTables": "검색 테이블",
      "factory": "공장",
      "user": "사용자",
      "duplicate": "중복",
      "rename": "이름 바꾸기",
      "delete": "삭제"
    },
    "reverb": {
      "return": "{{source}} 반환",
      "liveTail": "라이브 테일",
      "stereoLevel": "스테레오 레벨",
      "history": "3초 역사",
      "stereoCorrelationStatus": "스테레오 상관관계 {{status}}",
      "unavailableInSilence": "침묵으로는 불가능",
      "visualDescription": "{{source}} {{state}}. 왼쪽은 {{left}}을 반환하고 오른쪽은 {{right}}을 반환합니다. 스테레오 상관관계 {{correlation}}.",
      "active": "활성",
      "off": "꺼짐",
      "bypassed": "우회",
      "visualStereoReverb": "비주얼 스테레오 리버브{{context}}",
      "contextSuffix": ", {{context}}",
      "title": "리버브",
      "padSend": "패드 센드",
      "sendOff": "보내다",
      "stereo": "스테레오",
      "bypass": "바이패스",
      "stereoReverbTail": "스테레오 리버브 테일",
      "leftReturn": "엘 리턴",
      "rightReturn": "R 반환",
      "stereoCorrelation": "스테레오 상관관계",
      "correlationTooltip": "습식 L/R 상관 관계: +1은 모노, 0은 역상관, −1은 반대 극성",
      "correlation": "상관관계",
      "sharedBusNote": "공유 버스 반환 · 이 패드에 제어가 적용됩니다"
    }
  },
  "timeline": {
    "timecode": {
      "currentTime": "현재 시간",
      "editAria": "{{label}}. 시간이나 오프셋을 입력하려면 클릭하세요.",
      "editTitle": "클릭하여 시간 코드를 입력하거나 +/- 프레임을 이동하여 입력하세요."
    }
  },
  "i18n-next44-fablesynth-controls": {
    "controlMenu": {
      "actions": "제어 작업",
      "setModulationSource": "변조 소스 설정",
      "routePolarity": "경로 극성",
      "bipolar": "양극성",
      "remove": "{{route}} 제거"
    },
    "deviceTabs": {
      "pages": "{{device}} 페이지",
      "edit": "편집",
      "fx": "FX 체인",
      "lab": "연구실",
      "padFx": "패드 FX",
      "groupFx": "그룹 FX"
    },
    "knob": {
      "control": "{{label}} 제어"
    },
    "modSourceChip": {
      "dragToControl": "{{source}}을 컨트롤로 드래그"
    },
    "powerButton": {
      "power": "힘"
    },
    "stepper": {
      "previous": "이전",
      "next": "다음"
    },
    "vSlider": {
      "wavetablePosition": "웨이브테이블 위치",
      "position": "POS"
    },
    "dynamics": {
      "low": "낮음",
      "mid": "중간",
      "high": "높음",
      "active": "활성",
      "bypassed": "우회",
      "ottAria": "OTT {{state}}. 낮음, 중간, 높음 웨트 게인: {{gains}}dB.",
      "compressorAria": "압축기 {{state}}. {{input}}을 입력하고 {{output}} dBFS를 출력합니다. 게인 감소 {{reduction}}dB.",
      "audioActivity": "{{kind}} 오디오 활동",
      "input": "안으로",
      "output": "아웃",
      "auto": "자동",
      "autoCompensation": "측정된 자동 레벨 보상",
      "gainReduction": "자동 보상 전 게인 감소"
    },
    "autoComp": {
      "listening": "듣는 중 {{percent}}%",
      "fitStatus": "{{threshold}}dB · {{ratio}}:1 · {{attack}}/{{release}}ms · ≒{{gainReduction}}dB GR{{bpm}}{{estimate}}{{tooQuiet}}",
      "estimate": "동부 표준시",
      "tooQuiet": "이 스타일에는 너무 조용함",
      "playThenLearn": "플레이하고 배우세요",
      "style": "자동 완성 스타일",
      "depthHelp": "스타일의 게인 감소를 조정합니다.",
      "depth": "자동 보정 깊이",
      "histogram": "입력 레벨 히스토그램, 임계값 {{threshold}} dB",
      "stop": "중지",
      "relearn": "다시 배우기",
      "learn": "학습",
      "apply": "신청",
      "undo": "실행 취소",
      "styles": {
        "glue": "접착제",
        "glueHint": "부드러운 버스 응집력, 과도 통과",
        "punch": "펀치",
        "punchHint": "느린 공격으로 적중이 가능하고 빠른 회복이 가능합니다.",
        "level": "레벨",
        "levelHint": "시끄러움과 조용함을 오가는 부분까지 고르게",
        "peaks": "피크",
        "peaksHint": "가장 큰 히트작만 포착",
        "squash": "스쿼시",
        "squashHint": "조밀하고 확실한 펌핑"
      }
    },
    "autoEq": {
      "noSignalTap": "신호 탭 없음",
      "listening": "듣는 중 {{percent}}%",
      "moves": "{{change}} 이동의 dB",
      "playThenLearn": "플레이하고 배우세요",
      "reference": "자동 EQ 참조",
      "amountHelp": "측정된 차이 중 어느 정도를 수정해야 할까요?",
      "amount": "자동 EQ 양",
      "stop": "중지",
      "relearn": "다시 배우기",
      "learn": "학습",
      "apply": "신청",
      "undo": "실행 취소",
      "references": {
        "mix": "믹스 · 모던",
        "mixHint": "밸런스드 클럽/전자 마스터 틸트",
        "warm": "믹스 · 웜",
        "warmHint": "더 어두운 상단, 더 풍성한 로우엔드",
        "bright": "믹스 · 브라이트",
        "brightHint": "전방 존재감 및 공중",
        "dub": "믹스·더빙",
        "dubHint": "깊은 서브, 부드럽고 어두운 상단",
        "pink": "플랫 · 핑크",
        "pinkHint": "옥타브당 동일한 에너지",
        "drums": "파트 · 드럼",
        "drumsHint": "킥 웨이트, 타이트한 미드, 오픈 탑",
        "bass": "파트 · 베이스",
        "bassHint": "솔리드 로우엔드, 작은 탑",
        "lead": "부품 · 리드",
        "leadHint": "중간 초점, 저음 제거",
        "pad": "PART · 패드",
        "padHint": "부드럽고 넓으며 로우엔드가 얇아짐"
      }
    },
    "chorus": {
      "title": "코러스",
      "stereo": "스테레오",
      "dry": "건조",
      "bypass": "바이패스",
      "active": "활성",
      "bypassed": "우회",
      "aria": "합창 {{state}}. 라이브 미터가 아닌 2초 동안의 변조 미리보기입니다. 속도 {{rate}}Hz. 왼쪽 지연 12 플러스 또는 마이너스 {{left}} 밀리초; 오른쪽 지연 17 플러스 또는 마이너스 {{right}} 밀리초. {{mix}} 퍼센트를 혼합하세요.",
      "modulation": "변조",
      "delay": "지연"
    }
  },
  "i18n-next45-fablesynth-effects": {
    "common": {
      "active": "활성",
      "bright": "밝은",
      "bypass": "바이패스",
      "bypassed": "우회",
      "dark": "어두운",
      "neutral": "중립",
      "remove": "제거하다"
    },
    "drive": {
      "ariaLabel": "드라이브",
      "chartAriaLabel": "{{type}} 채도 {{state}}, 양 {{amount}} 퍼센트, 혼합 {{mix}} 퍼센트. 톤 {{tone}}. 전달 곡선 및 젖은 톤 응답.",
      "hardClipping": "하드 클리핑",
      "saturation": "4× 채도",
      "saturationType": "포화 유형",
      "smoothClipping": "부드럽고 부드러운 클리핑",
      "tapeSaturation": "둥근 테이프 스타일 채도",
      "transferMix": "전송 / 믹스",
      "wetTone": "젖은 톤"
    },
    "dynamics": {
      "autoCompTitle": "Auto-comp: 입력 레벨을 학습하고 압축기를 설정합니다.",
      "autoGainFootnote": "자동 이득 · 자동 전 GR · ~3초 기록",
      "compressorAriaLabel": "컴프레서",
      "input": "안으로",
      "keyedFootnote": "키 있음 · 자동 이득 없음 · 키에서 GR",
      "levelGain": "레벨 / ± 게인",
      "ottAriaLabel": "OTT 멀티밴드 다이내믹스",
      "ottFootnote": "120Hz / 2.5kHz · 자동 전 WET 게인 · ±24dB 보기",
      "output": "아웃",
      "sidechainOffline": "SQ-4만 해당 - 여기에는 열쇠가 없습니다",
      "sidechain": "사이드체인",
      "sidechainSource": "압축기 사이드체인 소스",
      "softKnee": "소프트니",
      "threeBand": "3밴드"
    },
    "envelope": {
      "pages": "{{title}} 페이지"
    },
    "filter": {
      "controls": "필터 컨트롤",
      "power": "{{filter}} 전원",
      "title": "필터"
    },
    "keyboard": {
      "legato": "레가토",
      "legatoTitle": "LEGATO: 모노 노트 변경으로 엔벨로프가 계속 작동합니다. 끄면 다시 트리거됩니다.",
      "monoMode": "모노 모드",
      "octaveDown": "옥타브 아래로",
      "octaveUp": "옥타브 위로"
    },
    "lab": {
      "ariaLabel": "실험실 효과",
      "chartAriaLabel": "{{name}} 매개변수 그림, 라이브 미터가 아님",
      "tagline": {
        "crush": "비트 + 속도 데시메이터, JITTERED CLOCK",
        "reso": "하나의 코드에 4개의 빗이 울립니다.",
        "shift": "주파수 이동, 나선형 1/16 에코",
        "spray": "피치 곡물 구름, 흩어져 + 반전",
        "glitch": "테이프 드리프트를 사용한 템포 동기화 비트 반복"
      }
    },
    "lfo": {
      "show": "LFO {{number}} 표시",
      "slot": "LFO 슬롯 {{slot}}"
    },
    "matrix": {
      "addRoute": "경로 추가",
      "empty": "아직 변조 경로가 없습니다.",
      "macros": "매크로",
      "polarityTitle": "UNI는 한쪽 방향으로 밀고 BI는 양쪽 방향으로 움직입니다.",
      "removeRoute": "{{route}} 경로 제거",
      "routeAmount": "경로 {{route}} 금액",
      "routeAuxSource": "{{route}} 보조 소스 라우팅",
      "routeDestination": "경로 {{route}} 목적지",
      "routePolarity": "경로 {{route}} 극성",
      "routeSource": "{{route}} 소스 경로",
      "routes": "변조 경로",
      "sources": "변조 소스",
      "title": "모드 매트릭스"
    },
    "osc": {
      "editWavetable": "웨이브테이블 편집",
      "importDrawWavetable": "웨이브테이블 가져오기 / 그리기"
    },
    "echo": {
      "beatDivision": "에코비트 분할",
      "chartAriaDelayLabel": "{{effect}} {{state}}. 시간 {{time}}. 왼쪽은 {{left}}을 반환하고 오른쪽은 {{right}}을 반환합니다.",
      "chartAriaTapeLabel": "{{effect}} {{state}}. 시간 {{time}}. 왼쪽은 {{left}}을 반환하고 오른쪽은 {{right}}을 반환합니다. 테이프 드리프트 {{drift}}.",
      "delay": "지연",
      "driftTitle": "와우 및 플러터의 실제 지연 헤드 변조",
      "drift": "드리프트",
      "history": "~3초 역사",
      "levelDrift": "레벨 / 드리프트",
      "liveReturn": "실시간 복귀",
      "pingPongReturn": "탁구 복귀",
      "returnAndDrift": "스테레오 테이프 에코 리턴 및 드리프트",
      "routing": "에코 라우팅",
      "pingPong": "탁구",
      "stereo": "스테레오",
      "stereoTapeEcho": "스테레오 테이프 에코",
      "sync": "동기화",
      "syncedTimeTitle": "시간은 선택한 비트 분할을 따릅니다.",
      "tapeEcho": "테이프 에코",
      "time": "시간",
      "visualizerAriaLabel": "{{name}} 시각화 장치"
    },
    "wavetable": {
      "frames": "프레임",
      "deleteFrame": "프레임 삭제",
      "addFrame": "프레임 추가"
    },
    "limiter": {
      "ariaLabel": "리미터",
      "caption": "천장 {{ceiling}}dB",
      "displayAria": "리미터: 입력 피크 {{input}} dB, 출력 피크 {{output}} dB, 게인 감소 {{reduction}} dB"
    }
  },
  "i18n-next48": {
    "common": {
      "audio": "오디오",
      "browse": "찾아보기",
      "off": "꺼짐",
      "output": "출력",
      "save": "저장",
      "scope": "범위",
      "unsavedChanges": "저장되지 않은 변경사항"
    },
    "knob": {
      "control": "{{label}} 제어"
    },
    "stepper": {
      "next": "다음",
      "previous": "이전"
    },
    "slider": {
      "wavetablePosition": "웨이브테이블 위치"
    },
    "filter": {
      "power": "필터 전력",
      "title": "필터"
    },
    "modulation": {
      "destination": "Mod {{route}} 대상",
      "envDecay": "모드 환경 12월 {{value}}",
      "routeHint": "소스를 모든 패드 매개변수로 라우팅",
      "source": "Mod {{route}} 소스",
      "title": "MOD"
    },
    "pads": {
      "hint": "들으려면 클릭하세요. 이름을 바꾸려면 이름을 두 번 클릭하세요.",
      "rename": "패드 이름 바꾸기 {{number}}",
      "selectedOutput": "선택된 패드 출력",
      "title": "패드"
    },
    "patch": {
      "label": "패치",
      "name": "패치 이름",
      "next": "다음 패치",
      "padPatch": "패드 패치",
      "previous": "이전 패치",
      "selection": "패치 선택"
    },
    "kit": {
      "label": "키트",
      "name": "키트 이름",
      "next": "다음 키트",
      "previous": "이전 키트",
      "selection": "키트 선택"
    },
    "fx": {
      "delay": "지연",
      "group": "그룹 FX",
      "groupChannelStrip": "DR-1 드럼 그룹 채널 스트립",
      "groupChannelStripTitle": "드럼 그룹 채널 스트립",
      "pad": "패드 FX",
      "padInsert": "패드 FX 인서트",
      "pingPong": "탁구",
      "postMix": "포스트 믹스",
      "power": "{{label}} 전원",
      "scope": "FX 범위",
      "selectedPadEffects": "DR-1 선택 패드 효과",
      "useGroupToLearn": "그룹 FX를 사용하여 학습하세요"
    },
    "bass": {
      "voiceMode": "MONO · 마지막 메모\n슬라이드가 ENV를 타고"
    },
    "keys": {
      "key": "키 {{number}}",
      "playingHint": "LEGATO = 슬라이드 · SHIFT = 악센트",
      "startHint": "장치를 시작하려면 키를 누르십시오",
      "title": "열쇠"
    }
  },
  "i18n-next59": {
    "tracks": {
      "addTrack": "트랙 추가",
      "track": "트랙",
      "newTrackFolder": "새 트랙 폴더",
      "types": {
        "video": "비디오",
        "audio": "오디오",
        "overlay": "오버레이",
        "subtitle": "자막",
        "midi": "미디",
        "chord": "코드 트랙"
      }
    },
    "rangeMenu": {
      "cut": "구간 잘라내기",
      "copy": "구간 복사",
      "paste": "재생 헤드에 구간 붙여넣기",
      "delete": "구간 삭제",
      "insertSilence": "무음 삽입",
      "duplicate": "구간 복제",
      "clear": "범위 지우기",
      "overlay": "모든 트랙의 선택된 범위",
      "splitAtEdges": "범위 경계에서 클립 분할",
      "setLocators": "인/아웃 지점을 범위로 설정"
    },
    "clipMenu": {
      "insertSilence": "선택 영역 앞에 무음 삽입",
      "deleteSection": "모든 트랙에서 구간 삭제",
      "duplicateSection": "모든 트랙에서 구간 복제",
      "splitAtPlayhead": "플레이헤드에서 분할",
      "editNotes": "메모 편집",
      "editVideo": "영상 편집…",
      "duplicate": "복제",
      "splitKeepNotes": "분할, 걸친 노트 유지",
      "repeat": "반복…",
      "repeatTitle": "클립 반복",
      "repeatConfirm": "반복",
      "renameConfirm": "이름 바꾸기",
      "copies": "복사본 수",
      "rename": "이름 바꾸기…",
      "renameTitle": "클립 이름 바꾸기",
      "name": "이름",
      "color": "색상…",
      "colorTitle": "클립 색상",
      "noColor": "색상 없음",
      "removeTransition": "전환 제거",
      "crossFadeIn": "크로스 페이드 인",
      "removeFades": "페이드 제거",
      "fadeInOut": "페이드 인 및 페이드 아웃",
      "detectBeats": "비트 감지",
      "regenerateClip": "새 클립으로 재생성",
      "unlock": "잠금 해제",
      "lock": "잠금",
      "enable": "활성화",
      "disable": "비활성화",
      "replaceClip": "클립 교체…",
      "sendToWorkflow": "워크플로로 보내기…",
      "sendClipsToWorkflow_one": "{{count}} 클립을 워크플로로 보내기…",
      "sendClipsToWorkflow_other": "{{count}} 클립을 워크플로로 보내기…",
      "openNodeEditor": "노드 편집기에서 열기",
      "unlink": "연결 해제",
      "delete": "삭제"
    },
    "fadeShapes": {
      "fadeIn": "페이드인 모양",
      "fadeOut": "페이드 아웃 모양",
      "labels": {
        "linear": "선형",
        "sCurve": "S자 곡선",
        "plus3dB": "+3dB",
        "minus3dB": "-3dB"
      },
      "hints": {
        "linear": "수평의 직선 경사로입니다.",
        "sCurve": "양쪽 끝을 완화하고 중앙을 직선으로 통과합니다.",
        "plus3dB": "중앙을 통해 더 크게 — 교차 페이드 전반에 걸쳐 레벨을 유지합니다.",
        "minus3dB": "중간을 통해 더 조용해집니다. 페이드의 부드러운 부분이 더 오래 지속됩니다."
      }
    },
    "script": {
      "add": "스크립트 추가",
      "remove": "스크립트 제거"
    },
    "controls": {
      "timelineView": "타임라인 보기",
      "timelineZoom": "타임라인 확대",
      "zoomOut": "타임라인 축소",
      "horizontalZoom": "수평 줌",
      "zoomIn": "타임라인 확대",
      "zoomToFit": "맞게 확대/축소",
      "trackHeight": "트랙 높이",
      "decreaseTrackHeight": "트랙 높이 감소",
      "verticalZoom": "수직 줌",
      "increaseTrackHeight": "트랙 높이 높이기"
    },
    "folder": {
      "expand": "{{name}} 폴더 확장",
      "collapse": "폴더 축소 {{name}}",
      "name": "폴더 이름: {{name}}",
      "renameHint": "폴더 이름을 바꾸려면 두 번 클릭하세요.",
      "trackCount_one": "{{count}} 트랙",
      "trackCount_other": "{{count}} 트랙",
      "options": "{{name}}에 대한 폴더 옵션",
      "rename": "폴더 이름 바꾸기",
      "ungroup": "트랙 그룹 해제"
    },
    "vst": {
      "desktopOnly": "VST 악기는 NodeTool 데스크탑 앱에서 재생됩니다. 브라우저에서 이 트랙은 소리가 나지 않습니다.",
      "checking": "VST 호스트를 찾고 있습니다",
      "hostMissing": "VST 호스트가 설치되지 않았습니다.",
      "plugin": "VST 악기",
      "choose": "플러그인을 선택하세요",
      "missingPlugin": "{{name}}(여기에는 설치되지 않음)",
      "scanning": "플러그인 폴더 검색 중",
      "none": "표준 플러그인 폴더에는 VST3 악기가 없습니다.",
      "openWindow": "플러그인 창 열기",
      "closeWindow": "플러그인 창 닫기",
      "rescan": "다시 스캔",
      "hint": "플러그인 창에서 변경된 사운드는 타임라인에 저장됩니다. 클립은 재생 시 플러그인을 통해 렌더링됩니다."
    }
  },
  "i18n-next73": {
    "keyframe": {
      "at": "{{time}}의 키프레임",
      "dragToMove": "이 키프레임을 이동하려면 드래그하세요."
    },
    "playhead": {
      "label": "플레이헤드"
    },
    "scrollbar": {
      "horizontal": "타임라인을 가로로 스크롤"
    },
    "ruler": {
      "marker": "마커",
      "markerSeekHint": "{{label}} — 검색하려면 클릭하세요.",
      "markerAt": "{{label}}({{time}})",
      "deleteMarker": "마커 삭제 {{label}}",
      "barsHint": "막대 눈금자 - 재생 헤드를 설정하려면 클릭하거나 드래그하세요.",
      "timeHint": "시간 눈금자 - 클릭하거나 드래그하여 플레이헤드 설정",
      "rangeStart": "범위 시작",
      "rangeEnd": "범위 끝"
    },
    "clip": {
      "fallbackName": "클립 {{id}}",
      "label": "{{name}}{{disabled}}",
      "disabled": "(비활성화)",
      "fadeIn": "{{seconds}}초 후에 페이드",
      "fadeOut": "페이드 아웃 {{seconds}}초",
      "transitionLength": "전환 길이",
      "openEntranceAnimation": "입구 애니메이션 컨트롤 열기",
      "openExitAnimation": "종료 애니메이션 컨트롤 열기",
      "openLoopAnimation": "개방형 루프 및 강조 애니메이션 컨트롤",
      "loopHandle": "드래그하여 클립 반복",
      "trimStart": "클립 시작 자르기",
      "trimEnd": "클립 끝 다듬기",
      "locked": "클립이 잠겼습니다."
    },
    "trackLane": {
      "locked": "이 트랙은 잠겨 있습니다.",
      "singleAsset": "한 번에 하나의 에셋을 트랙에 놓습니다.",
      "unsupportedMedia": "\"{{name}}\"을(를) 가져올 수 없습니다: 지원되지 않는 미디어 유형입니다.",
      "audio": "오디오",
      "videoOrOverlay": "비디오 또는 오버레이",
      "incompatibleMedia": "{{mediaType}} 에셋을 이 {{trackType}} 트랙에 놓을 수 없습니다. {{expected}} 트랙을 사용하세요.",
      "textClipName": "텍스트",
      "textClipContent": "텍스트",
      "label": "트랙: {{name}}"
    },
    "tracks": {
      "region": "트랙 지역",
      "undo": "실행 취소({{shortcut}})",
      "undoLabel": "실행 취소",
      "redo": "다시 실행({{shortcut}})",
      "redoLabel": "다시 실행",
      "generate": "생성",
      "keyboardShortcuts": "키보드 단축키(?)",
      "resizeHeaders": "트랙 헤더 크기 조정",
      "title": "트랙",
      "count": "{{count}} 트랙"
    }
  },
  "i18n-next79": {
    "clipTransform": {
      "transform": "변환",
      "reset": "재설정",
      "rotate180": "180° 회전",
      "rotate90CW": "시계 방향으로 90° 회전",
      "rotate90CCW": "CCW로 90° 회전",
      "flipHorizontal": "수평 뒤집기",
      "flipVertical": "수직 뒤집기"
    },
    "reframeFocus": {
      "focusPoint": "초점 포인트 리프레임"
    },
    "tracking": {
      "selectSubject": "추적 대상 선택",
      "trackedSubject": "추적된 주제",
      "instructions": "피사체 주위를 드래그하세요. Enter를 누르면 상자가 생성됩니다. 화살표 키로 이동합니다. Alt와 화살표 키를 누르면 크기가 조정됩니다. Shift는 더 큰 단계를 사용합니다. 삭제하면 지워집니다. 탈출은 선택을 중지합니다."
    },
    "transformGizmo": {
      "handlesLabel": "변환 핸들: 화살표 키로 클립 이동(10px만큼 Shift), 마침표 재설정"
    }
  },
  "i18n-next77": {
    "bl1": {
      "ariaLabel": "BL-1 베이스 신디사이저"
    },
    "wt1": {
      "ariaLabel": "WT-1 웨이브테이블 신디사이저",
      "notPlaying": "이 트랙은 WT-1을 재생하지 않습니다."
    },
    "wt1Body": {
      "pagesLabel": "WT-1 페이지",
      "tabs": {
        "edit": "편집",
        "fx": "FX 체인",
        "lab": "연구실"
      },
      "panels": {
        "oscA": "OSC A",
        "oscB": "OSC B",
        "ampEnv": "앰프 환경",
        "modEnv": "모드 환경"
      }
    },
    "fxDevice": {
      "ariaLabel": "{{name}} 장치"
    },
    "fxControls": {
      "power": "{{label}} 전원",
      "previous": "이전",
      "next": "다음"
    },
    "harmony": {
      "chordLane": {
        "ariaLabel": "코드 트랙 {{track}}: 코드를 추가하려면 빈 곳을 클릭하세요.",
        "chordAriaLabel": "{{chord}} 코드",
        "empty": "코드를 추가하거나 진행 상황을 로드하려면 클릭하세요.",
        "progression": "진행 상황",
        "snap": "코드 스냅",
        "bar": "바",
        "beat": "비트",
        "target": "보이는 바의 코드"
      },
      "scaleStrip": {
        "title": "규모",
        "modeLabel": "스케일 모드",
        "modes": {
          "off": "꺼짐",
          "key": "키",
          "chords": "코드"
        },
        "keyField": "키",
        "keyAriaLabel": "스케일 키",
        "homeField": "홈",
        "scaleField": "규모",
        "typeAriaLabel": "척도 유형",
        "autoOption": "자동",
        "keyHint": "재생 시 작성된 메모가 찰칵 소리가 납니다.",
        "chordsHint": "각 코드에 따라 음계가 설정됩니다. · 간격 사용 홈"
      },
      "chordRows": {
        "showNumerals": "로마 숫자로 표시",
        "preview": "미리 듣기",
        "tabHint": "Tab: 다음 코드, Shift-Tab: 이전 코드",
        "signature": "박자",
        "chord": "코드",
        "menu": "코드 작업",
        "applyProgression": "코드 진행 적용...",
        "detect": "선택 영역에서 코드 감지",
        "transpose": "코드 이조...",
        "clear": "코드 지우기",
        "empty": "아직 코드가 없습니다. 어시스턴트에게 코드 진행을 요청하거나 직접 고르세요.",
        "selectClip": "먼저 MIDI 또는 오디오 클립을 선택하세요.",
        "noTimeline": "열려 있는 타임라인이 없습니다.",
        "pickerMode": "코드 종류",
        "triads": "삼화음",
        "sevenths": "7th 코드",
        "symbol": "코드 기호",
        "semitones": "반음",
        "transposeApply": "이조",
        "target": "코드 트랙"
      }
    }
  },
  "i18n-next98": {
    "envelope": {
      "title": "환경",
      "note": "필터 광고 · AMP ADSR",
      "filter": "필터",
      "accent": "악센트",
      "amp": "앰프"
    },
    "filter": {
      "title": "필터",
      "responseLabel": "LFO + ENV → 컷"
    },
    "oscillator": {
      "title": "OSC"
    },
    "sub": {
      "title": "서브",
      "shape": "모양",
      "octave": "10월"
    }
  },
  "i18n-next107": {
    "drum": {
      "ampEnv": {
        "title": "앰프 환경",
        "note": "AHD · 원샷"
      },
      "devicePages": "DR-1 페이지",
      "tabs": {
        "edit": "편집",
        "padFx": "패드 FX",
        "groupFx": "그룹 FX"
      },
      "noise": {
        "title": "소음/링"
      },
      "oscillator": {
        "title": "OSC"
      },
      "pad": {
        "title": "패드"
      },
      "pitchEnv": {
        "title": "피치 환경"
      },
      "position": "POS",
      "sample": {
        "title": "샘플"
      },
      "fx": {
        "allPads": "패드 16개 모두"
      },
      "kitBrowser": {
        "title": "DR-1 키트",
        "glyphLegend": "킥 · 스네어 · 모자 · 탐스",
        "audioOff": "키트를 들으려면 타임라인 오디오를 시작하세요.",
        "timelinePlaying": "타임라인이 키트를 재생합니다.",
        "auditionPlaying": "선택 시 1마디 그루브가 재생됩니다.",
        "playPads": "패드를 연주하여 키트를 들어보세요.",
        "kick": "킥",
        "snare": "스네어",
        "hat": "모자",
        "toms": "탐스",
        "kickDecay": "킥 디케이",
        "snareDecay": "스네어 디케이",
        "hatDecay": "모자 부패",
        "tempo": "템포"
      },
      "padPatchBrowser": {
        "title": "DR-1 패드 패치",
        "glyphLegend": "피치 · 앰프 · 필터 · 소스",
        "audioOff": "패치를 들으려면 타임라인 오디오를 시작하세요.",
        "timelinePlaying": "타임라인이 패드를 재생합니다.",
        "auditionPlaying": "선택 시 선택한 패드의 세 번의 히트가 재생됩니다.",
        "playPad": "패드를 연주하여 패치를 들어보세요.",
        "pitch": "피치",
        "amp": "앰프",
        "filter": "필터",
        "source": "소스",
        "pitchEnv": "피치 환경",
        "ampDecay": "앰프 디케이",
        "oscSample": "Osc / 샘플",
        "noiseRing": "소음/링",
        "off": "꺼짐"
      }
    }
  },
  "i18n-next112-timeline": {
    "tracks": {
      "emptyHint": "라이브러리에서 미디어를 여기로 드래그하거나 트랙을 추가하여 시작하세요."
    },
    "preview": {
      "failureSummary": "타임라인 미리보기 실패",
      "retry": "미리보기 재시도",
      "automaticRecoveryFailed": "자동 복구에 실패했습니다. 귀하의 타임라인은 변경되지 않습니다.",
      "restarting": "미리보기를 다시 시작하는 중…",
      "videoFailure": "비디오 미리보기가 디코딩을 중지했습니다. 소스 비디오가 사용 가능하고 재생 가능한지 확인하세요.",
      "mediaFailure": "미리보기 미디어를 로드할 수 없습니다. 연결과 소스 에셋을 확인하세요.",
      "rendererFailure": "미리보기 렌더러의 작동이 중지되었습니다. 미리보기를 다시 시도하거나 이 탭을 새로고침하세요.",
      "stale": "부실한",
      "bakeUnplayable": "재생할 수 없는 베이킹 - 라이브 3D",
      "generating": "생성 중…",
      "renderingUnavailable": "미리보기 렌더링을 사용할 수 없습니다.",
      "noMediaAt": "{{seconds}}s에 미디어 없음"
    }
  },
  "i18n-next116": {
    "fableSynth": {
      "tabs": {
        "edit": "편집",
        "fxChain": "FX 체인"
      },
      "pages": "{{device}} 페이지",
      "controls": {
        "noise": "소음"
      },
      "wavetableEditor": {
        "title": "웨이브테이블 → {{oscillator}}"
      },
      "bass": {
        "lfo": "LFO",
        "lfoNote": "→ 차단 · 바 잠김",
        "accentSlide": "악센트 · 슬라이드",
        "accentHint": "VELOCITY ≥ ACC VEL = ACCENT · OVERLAP = 슬라이드"
      },
      "effects": {
        "drive": "드라이브",
        "chorus": "코러스"
      },
      "actions": {
        "ok": "알았어"
      },
      "presetBrowser": {
        "title": "WT-1 프리셋"
      }
    }
  },
  "i18n-next119": {
    "trackLane": {
      "addText": "텍스트 추가",
      "addMidiClip": "MIDI 클립 추가",
      "addGeneratedClipHere": "생성된 클립을 여기에 추가하세요...",
      "closeGap": "격차 해소",
      "addBlockoutSet": "블록아웃 세트 추가",
      "addBlockoutSetFailed": "블록아웃 세트를 추가하지 못했습니다: {{error}}"
    }
  },
  "transformWithWorkflow": {
    "open": "워크플로로 혁신…"
  },
  "timelineAutomation": {
    "groups": {
      "mixer": "믹서",
      "clips": "이 트랙의 클립"
    },
    "params": {
      "volume": "볼륨",
      "pan": "팬",
      "opacity": "불투명도",
      "scale": "스케일",
      "positionX": "위치 X",
      "positionY": "위치 Y",
      "rotation": "회전",
      "brightness": "밝기",
      "contrast": "대비",
      "saturation": "채도",
      "hue": "색조",
      "blur": "흐림"
    },
    "showLanes": "자동화 레인 표시",
    "hideLanes": "자동화 레인 숨기기",
    "addLane": "매개변수 자동화",
    "turnOff": "차선 끄기",
    "turnOn": "차선 켜기",
    "removeLane": "차선 삭제",
    "missingTarget": "제거된 장치",
    "laneLabel": "자동화 레인: {{name}}",
    "deletePoint": "포인트 삭제",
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
      "extendUp": "선택 영역 위로 확장",
      "extendDown": "선택 영역 아래로 확장"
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
      "moreOptions": "미리보기 옵션",
      "stepFrameHint": "←/→ 프레임 이동",
      "volume": "볼륨"
    },
    "toolbar": {
      "moreTools": "추가 도구",
      "view": "보기",
      "barsRuler": "마디 눈금자",
      "trackHeight": "트랙 높이"
    },
    "trackHeader": {
      "moreActions": "트랙 작업",
      "targetTrack": "대상 트랙",
      "syncLock": "동기화 잠금",
      "effectsChain": "이펙트 체인",
      "automation": "오토메이션"
    }
  }
};
