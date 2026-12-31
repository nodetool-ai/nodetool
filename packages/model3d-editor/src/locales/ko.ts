export default {
  "i18n-cont-model-editor-11": {
    modelEditor: {
      title: "3D 모델",
      errors: {
        captureNotReady: "3D 뷰포트는 아직 캡처할 준비가 되지 않았습니다.",
        loadUnsupported:
          "3D 모델을 로드하지 못했습니다. .glb 및 .gltf 파일만 지원됩니다.",
        readModel: "모델을 읽을 수 없습니다.",
        chooseModelFile: "장면에 추가할 {{formats}} 파일을 선택합니다.",
        notModelFile: "{{name}}은(는) {{formats}} 모델이 아닙니다.",
        exportModel: "모델을 내보낼 수 없습니다.",
        exportContext: "3D 편집기에서 3D 모델을 내보낼 수 없습니다.",
        loadContext: "3D 모델을 3D 편집기에서 로드할 수 없습니다.",
        saveContext: "3D 편집기에서 3D 모델을 저장할 수 없습니다.",
        importFailed: "가져오기 실패: {{error}}",
        exportFailed: "내보내기 실패: {{error}}",
        saveFailed: "저장 실패: {{error}}",
        openTitle: "이 모델을 열 수 없습니다."
      },
      actions: {
        show: "표시",
        hide: "숨기기",
        rename: "이름 바꾸기",
        showAll: "모두 표시",
        add: "추가",
        addTooltip: "뷰 중앙에 객체 추가",
        importModel: "수입모델…",
        importModelFile: "모델 파일 가져오기",
        duplicate: "복제",
        delete: "삭제",
        shortcuts: "키보드 단축키",
        hideAiRender: "AI 렌더링 숨기기",
        renderAi: "AI를 사용하여 이 뷰 렌더링",
        hideAssistant: "어시스턴트 숨기기",
        showAssistant: "어시스턴트 표시",
        export: "내보내기",
        exportTooltip: "장면이나 선택한 개체를 파일로 다운로드",
        exportSelectionAs: "{{format}}로 선택",
        exportSceneAs: "{{format}}로서의 장면",
        saveChanges: "변경사항 저장",
        noUnsavedChanges: "저장되지 않은 변경사항 없음",
        save: "저장",
        close: "편집기 닫기",
        duplicateSelected: "선택한 개체 복제",
        deleteSelected: "선택한 개체 삭제",
        keepEditing: "계속 수정하세요",
        reload: "새로고침",
        undo: "실행 취소",
        undoNamed: "실행 취소 {{label}}",
        redo: "다시 실행",
        redoNamed: "{{label}} 다시 실행",
        renderBlender: "블렌더로 렌더링",
        hideBlenderRender: "블렌더 렌더링 숨기기",
        render: "렌더링"
      },
      tools: {
        move: "이동",
        rotate: "회전",
        scale: "스케일"
      },
      space: {
        world: "세계",
        local: "로컬",
        worldTooltip: "월드 공간: 기즈모가 장면 축을 따릅니다.",
        localTooltip: "로컬 공간: 기즈모가 객체를 따릅니다.",
        ariaLabel: "변환 공간: {{space}}"
      },
      snap: {
        on: "에",
        off: "꺼짐",
        toggle: "스냅 전환",
        tooltip:
          "스냅핑 {{state}}: {{translate}} 단위, {{rotate}}°, {{scale}} 배율. Ctrl을 누르고 있으면 반전됩니다."
      },
      primitives: {
        box: "상자",
        sphere: "구체",
        plane: "비행기",
        cylinder: "실린더",
        cone: "콘",
        torus: "토러스",
        directionalLight: "방향성 조명",
        pointLight: "포인트 라이트",
        spotLight: "스포트라이트",
        empty: "빈 개체",
        figure: "피규어",
        camera: "카메라"
      },
      loading: {
        saving: "저장 중…",
        importing: "모델 가져오는 중…",
        exporting: "내보내는 중…",
        loading: "모델 로드 중…"
      },
      unsavedChanges: "저장되지 않은 변경사항",
      scene: {
        title: "장면",
        objectCount_one: "{{formattedCount}} 개체",
        objectCount_other: "{{formattedCount}} 개체"
      },
      dropModel: "모델을 끌어서 장면에 추가하세요.",
      externalChange:
        "이 모델은 편집기 외부에서 변경되었습니다. 변경 사항을 확인하고 저장하지 않은 편집 내용을 삭제하려면 새로고침하세요. 또는 저장하여 바꾸세요.",
      inspector: "인스펙터",
      resizeAiPanel: "AI 렌더링 패널 크기 조정",
      aiDescription:
        "이미지 편집 모델을 사용하여 현재 보기를 완성된 이미지로 변환",
      resizeAssistant: "3D 도우미 크기 조정",
      assistant: "어시스턴트",
      closeConfirm: {
        title: "저장되지 않은 변경사항을 삭제하시겠습니까?",
        content:
          "이제 편집기를 닫으면 마지막 저장 이후 변경 사항이 삭제됩니다.",
        discard: "삭제하고 닫습니다."
      },
      hints: {
        animationPreview:
          "애니메이션 미리보기 · 기즈모가 숨겨짐 · 중지하여 나머지 포즈로 돌아가서 편집",
        snapping: "{{amount}}에 스냅 · 자유롭게 이동하려면 Ctrl을 놓습니다.",
        holdCtrlToSnap: "스냅하려면 Ctrl을 누른 상태에서",
        selected:
          "{{tool}} ({{space}}) · 기즈모를 드래그하고 Ctrl을 누른 채 스냅하기 · F를 프레임으로 만들기 · Ctrl+D로 복제하기 · Del로 삭제하기",
        navigation:
          "클릭하여 선택 · 궤도로 드래그 · 오른쪽 버튼으로 드래그하여 이동 · 확대/축소하려면 스크롤 · ?를 누르십시오. 바로가기용"
      },
      history: {
        add: "{{name}} 추가",
        delete: "{{name}} 삭제",
        duplicate: "{{name}} 중복",
        import: "{{name}} 가져오기",
        parent: "상위 {{name}}",
        transform: "{{verb}} {{name}}"
      },
      resizeBlenderPanel: "블렌더 렌더링 패널 크기 조정",
      blenderDescription: "블렌더를 사용하여 최고 품질로 장면 렌더링",
      exportDialog: {
        title: "3D 모델 내보내기",
        what: "내보낼 대상",
        scene: "전체 장면",
        selection: "선택 항목만",
        format: "형식",
        open: "내보내기…"
      }
    },
    outliner: {
      objectLabel: "{{name}}({{type}})",
      renameObject: "{{name}} 이름 바꾸기",
      hideObject: "개체 숨기기",
      showObject: "개체 표시",
      filterPlaceholder: "객체 필터링",
      filterLabel: "장면 객체 필터링",
      treeLabel: "장면 객체",
      emptyTitle: "장면이 비어 있습니다.",
      emptyDescription: "추가를 사용하여 개체를 만듭니다.",
      noMatches: "“{{query}}”과(와) 일치하는 개체가 없습니다.",
      actions: {
        rename: "이름 바꾸기",
        duplicate: "복제",
        focus: "뷰포트에 초점",
        show: "표시",
        hide: "숨기기",
        moveToRoot: "장면 루트로 이동",
        delete: "삭제"
      }
    },
    aiRender: {
      maxReferences: "최대 {{count}} 스타일 참조를 사용합니다.",
      errors: {
        upload: "이미지를 업로드할 수 없습니다.",
        notImage: "{{name}}은(는) 이미지가 아닙니다.",
        capture: "뷰포트를 캡처할 수 없습니다.",
        render: "렌더링에 실패했습니다.",
        context: "3D 편집기 보기의 AI 렌더링이 실패했습니다."
      },
      dropReference: "이미지를 스타일 참조로 드롭",
      emptyTitle: "아직 렌더링이 없습니다.",
      emptyDescription:
        "뷰포트에서 샷의 구도를 잡은 다음 이미지 모델을 사용하여 렌더링합니다.",
      renderAlt: "AI 렌더링: {{caption}}",
      viewCaption: "{{pass}} 보기",
      referenceCount_one: "{{formattedCount}} 스타일 참조",
      referenceCount_other: "{{formattedCount}} 스타일 참조",
      promptPlaceholder:
        "완성된 이미지를 설명하세요. 부드러운 테두리 조명이 있는 달빛 침실",
      promptLabel: "렌더링 프롬프트",
      model: "모델",
      selectModel: "이미지 모델 선택",
      sendModel: "모델 보내기",
      passView: "{{pass}} 보기",
      passes: {
        shaded: {
          label: "음영처리됨",
          hint: "색상과 조명이 포함된 뷰포트"
        },
        depth: {
          label: "깊이",
          hint: "카메라와의 거리만 있으므로 모델이 모든 표면을 만들어냅니다."
        },
        normal: {
          label: "법선",
          hint: "표면 방향만 있으므로 모델이 모양을 유지하고 재료를 만들어냅니다."
        }
      },
      references: "스타일 참조",
      uploadReference: "스타일 참조 이미지 업로드",
      referenceHint:
        "여기에 이미지를 놓거나 아래 렌더를 사용하여 여러 장면을 살펴보세요.",
      referenceAlt: "스타일 참조 {{name}}",
      removeReference: "참조 삭제",
      removeReferenceNamed: "스타일 참조 {{name}} 제거",
      render: "이 뷰 렌더링",
      rendering: "이 뷰를 렌더링하는 중…",
      useRenderReference: "이 렌더링을 스타일 참조로 사용",
      modelRequired: "이미지를 편집할 수 있는 이미지 모델을 선택하세요.",
      earlierRenders: "이전 렌더링",
      showRender: "렌더링 표시: {{caption}}",
      failed: "실패",
      shot: {
        title: "샷",
        frame: "프레임",
        aspectViewport: "전체 뷰포트",
        lens: "렌즈",
        lensFree: "무료",
        lensFreeHint: "자유 렌즈, 편집기의 현재 시점",
        lensMm: "{{mm}}mm",
        views: {
          front: "전면",
          right: "측면",
          top: "위"
        },
        frameAll: "모두 프레임",
        save: "세이브샷",
        savedName: "샷 {{index}}",
        restore: "{{name}}로 이동"
      }
    },
    blenderRender: {
      emptyTitle: "아직 블렌더 렌더링이 없습니다.",
      emptyDescription:
        "샷과 렌더링 설정을 구성한 다음 블렌더를 사용하여 장면을 렌더링합니다.",
      rendering: "블렌더가 장면을 렌더링하고 있습니다…",
      cancel: "렌더링 취소",
      renderAlt: "블렌더 렌더링: {{caption}}",
      caption: "{{engine}} · {{width}} × {{height}} · {{samples}} 샘플",
      sections: {
        render: "렌더링",
        output: "출력",
        camera: "카메라",
        lighting: "조명",
        advanced: "고급"
      },
      fields: {
        engine: "엔진",
        samples: "샘플",
        denoise: "노이즈 제거",
        width: "너비",
        height: "높이",
        resolutionPercentage: "규모 %",
        transparent: "투명한 배경",
        backgroundColor: "배경",
        azimuth: "방위각",
        elevation: "고도",
        fov: "시야",
        zoom: "줌",
        lighting: "프리셋",
        lightIntensity: "강도",
        timeout: "시간 초과(초)"
      },
      engines: {
        eevee: "이브이",
        cycles: "사이클"
      },
      engineHints: {
        eevee: "빠른 실시간 품질",
        cycles: "경로 추적, 더 느리고 더 현실적"
      },
      cameras: {
        view: "이 보기",
        scene: "장면 카메라",
        orbit: "궤도"
      },
      cameraHints: {
        view: "지금 보이는 대로 뷰포트 카메라에서 렌더링합니다.",
        scene: "장면의 첫 번째 카메라에서 렌더링",
        orbit: "아래에 설정된 각도에서 전체 장면의 구도를 잡습니다."
      },
      lighting: {
        studio: "스튜디오",
        soft: "소프트",
        flat: "플랫"
      },
      lightingHint:
        "블렌더는 장면에 자체 조명이 없을 때만 사전 설정을 사용합니다.",
      matchView: "매치 뷰 측면",
      formatHint: "렌더링은 에셋에 PNG 이미지로 저장됩니다.",
      render: "블렌더로 렌더링",
      requirement:
        "NodeTool을 실행하는 시스템에는 Blender 5.2 이상이 필요합니다.",
      earlierRenders: "이전 렌더링",
      showRender: "렌더링 표시: {{caption}}",
      failed: "실패",
      errors: {
        export: "장면을 내보낼 수 없습니다.",
        render: "블렌더 렌더링에 실패했습니다.",
        context: "3D 편집기 장면의 블렌더 렌더링이 실패했습니다."
      }
    },
    properties: {
      change: "{{label}} 변경",
      reset: "{{label}} 재설정",
      toggle: "{{label}} 전환",
      emptyTitle: "선택한 항목이 없습니다.",
      emptyDescription: "뷰포트나 장면 목록에서 객체를 클릭하여 검사합니다.",
      editGeometry: "기하학 편집",
      name: "이름",
      rename: "이름 바꾸기",
      transform: "변환",
      position: "위치",
      rotation: "회전",
      scale: "스케일",
      light: "빛",
      color: "색상",
      intensity: "강도",
      range: "범위",
      decay: "디케이",
      angle: "각도",
      penumbra: "반그림자",
      figure: "피규어",
      figureBody: "체형",
      figureBodies: {
        male: "남성",
        female: "여성",
        child: "어린이"
      },
      figurePose: "포즈",
      figurePoses: {
        stand: "서기",
        sit: "앉기",
        walk: "걷기",
        run: "달리기",
        lie: "눕기"
      },
      figureHeight: "키",
      figureLabel: "레이블",
      figureEntity: "캐스트 엔티티 ID",
      camera: "카메라",
      cameraFov: "시야각",
      cameraAspect: "화면비",
      cameraNear: "근거리",
      cameraFar: "원거리",
      geometry: "기하학",
      material: "소재",
      slot: "슬롯",
      materialSlot: "재료 슬롯",
      rendering: "렌더링",
      visible: "보이는",
      castShadow: "그림자를 드리우다",
      receiveShadow: "그림자 받기",
      frustumCull: "절두체 선별",
      renderOrder: "렌더링 순서",
      opacity: "불투명도",
      alphaTest: "알파 테스트",
      side: "측면",
      sideOptions: {
        front: "전면",
        back: "뒤로",
        double: "더블"
      },
      materialNumbers: {
        metalness: "금속성",
        roughness: "거칠기",
        emissiveIntensity: "방출",
        ior: "IOR",
        reflectivity: "반사율",
        specularIntensity: "반사광",
        clearcoat: "클리어코트",
        clearcoatRoughness: "클리어코트 거칠기",
        sheen: "쉰",
        sheenRoughness: "광택 거칠기",
        transmission: "전송",
        thickness: "두께",
        iridescence: "무지개빛",
        iridescenceIOR: "무지개 빛깔의 IOR",
        dispersion: "분산"
      },
      materialColors: {
        color: "베이스 컬러",
        emissive: "방출",
        sheenColor: "광택 색상",
        specularColor: "반사광",
        attenuationColor: "감쇠 색상"
      },
      materialFlags: {
        transparent: "투명",
        wireframe: "와이어프레임",
        flatShading: "플랫 셰이딩",
        vertexColors: "정점 색상",
        depthTest: "깊이 테스트",
        depthWrite: "깊이 쓰기"
      },
      geometryParams: {
        width: "너비",
        height: "높이",
        depth: "깊이",
        widthSegments: "너비 세그먼트",
        heightSegments: "높이 세그먼트",
        depthSegments: "깊이 세그먼트",
        radius: "반경",
        phiStart: "파이 시작",
        phiLength: "파이 길이",
        thetaStart: "세타 시작",
        thetaLength: "세타 길이",
        radiusTop: "최고 반경",
        radiusBottom: "하단 반경",
        radialSegments: "방사형 세그먼트",
        tubularSegments: "관형 세그먼트",
        tube: "튜브",
        arc: "호"
      }
    }
  },
  common: {
    cancel: "취소"
  },
  transformWithWorkflow: {
    open: "워크플로로 혁신…",
    sceneName: "3D 장면"
  },
  "i18n-next51": {
    model3d: {
      assetNotLoaded: "에셋이 로드되지 않았습니다.",
      saved: "{{name}}에 저장되었습니다.",
      model: "3D 모델",
      asset: "3D 에셋"
    }
  },
  "i18n-next38": {
    animation: {
      preview: "애니메이션 미리보기",
      pause: "애니메이션 일시중지",
      play: "애니메이션 재생",
      stop: "멈추고 휴식 자세로 돌아갑니다.",
      clip: "클립",
      clipNumber_one: "클립 {{count}}",
      clipNumber_other: "클립 {{count}}",
      defaultName: "애니메이션",
      time: "애니메이션 시간",
      duration: "{{current}} / {{duration}} 초"
    },
    contextMenu: {
      duplicate: "복제",
      frameSelection: "프레임 선택",
      hide: "숨기기",
      delete: "삭제"
    },
    lightGizmo: {
      select: "{{name}}을 선택하세요."
    },
    shortcuts: {
      title: "3D 편집기 단축키",
      groups: {
        General: "일반",
        Transform: "변환",
        Selection: "선택",
        View: "보기"
      },
      actions: {
        undo: "실행 취소",
        redo: "다시 실행",
        save: "저장",
        showShortcuts: "키보드 단축키",
        translate: "도구 이동",
        rotate: "도구 회전",
        scale: "스케일 도구",
        toggleSpace: "로컬/월드 공간 전환",
        toggleSnap: "스냅 토글(Ctrl을 누르고 있으면 반전됨)",
        duplicate: "복제",
        delete: "삭제",
        deselect: "선택 취소",
        hide: "선택 항목 숨기기/표시",
        unhideAll: "모두 표시",
        focusSelection: "프레임 선택",
        frameAll: "모두 프레임",
        viewFront: "정면도",
        viewBack: "뒷모습",
        viewRight: "오른쪽 모습",
        viewLeft: "왼쪽 모습",
        viewTop: "평면도",
        viewBottom: "밑면",
        toggleGrid: "그리드 전환",
        toggleWireframe: "와이어프레임 오버레이 전환"
      },
      orbitPanZoom: "궤도/팬/줌",
      orbitPanZoomHint: "왼쪽/오른쪽 드래그, 휠",
      scrubValue: "값 스크러빙",
      scrubValueHint: "X / Y / Z 라벨을 드래그하세요."
    },
    statusBar: {
      noSelection: "선택사항 없음",
      sceneStatistics: "장면 통계",
      stats:
        "개체 {{objects}} · 메쉬 {{meshes}} · 조명 {{lights}} · 수직 {{vertices}} · 트리스 {{triangles}}"
    },
    viewport: {
      front: "전면",
      back: "뒤로",
      right: "오른쪽",
      left: "왼쪽",
      top: "위",
      bottom: "아래",
      view: "카메라",
      cameraViews: "카메라 뷰",
      frameAll: "모두 프레임",
      frameAllObjects: "모든 개체에 프레임 지정",
      frameSelection: "프레임 선택",
      grid: "그리드",
      wireframeOverlay: "와이어프레임 오버레이",
      lightIcons: "조명 아이콘"
    }
  }
};
