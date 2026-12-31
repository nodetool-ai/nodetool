export default {
  "i18n-cont-model-editor-11": {
    modelEditor: {
      title: "3D 模型",
      errors: {
        captureNotReady: "3D 视口尚未准备好，暂时无法捕获。",
        loadUnsupported: "无法加载 3D 模型。仅支持 .glb 和 .gltf 文件。",
        readModel: "无法读取模型。",
        chooseModelFile: "请选择 {{formats}} 文件以添加到场景。",
        notModelFile: "{{name}} 不是 {{formats}} 模型。",
        exportModel: "无法导出模型。",
        exportContext: "无法从 3D 编辑器导出 3D 模型。",
        loadContext: "无法在 3D 编辑器中加载 3D 模型。",
        saveContext: "无法从 3D 编辑器保存 3D 模型。",
        importFailed: "导入失败：{{error}}",
        exportFailed: "导出失败：{{error}}",
        saveFailed: "保存失败：{{error}}",
        openTitle: "无法打开此模型"
      },
      actions: {
        show: "显示",
        hide: "隐藏",
        rename: "重命名",
        showAll: "全部显示",
        add: "添加",
        addTooltip: "在视图中心添加对象",
        importModel: "导入模型…",
        importModelFile: "导入模型文件",
        duplicate: "复制",
        delete: "删除",
        shortcuts: "键盘快捷键",
        hideAiRender: "隐藏 AI 渲染",
        renderAi: "使用 AI 渲染此视图",
        hideAssistant: "隐藏助手",
        showAssistant: "显示助手",
        export: "导出",
        exportTooltip: "将场景或所选对象下载为文件",
        exportSelectionAs: "所选内容：{{format}}",
        exportSceneAs: "场景：{{format}}",
        saveChanges: "保存更改",
        noUnsavedChanges: "没有未保存的更改",
        save: "保存",
        close: "关闭编辑器",
        duplicateSelected: "复制所选对象",
        deleteSelected: "删除所选对象",
        keepEditing: "继续编辑",
        reload: "重新加载",
        undo: "撤销",
        undoNamed: "撤销：{{label}}",
        redo: "重做",
        redoNamed: "重做：{{label}}",
        renderBlender: "用 Blender 渲染",
        hideBlenderRender: "隐藏 Blender 渲染",
        render: "渲染"
      },
      tools: {
        move: "移动",
        rotate: "旋转",
        scale: "缩放"
      },
      space: {
        world: "世界",
        local: "局部",
        worldTooltip: "世界空间：操纵器沿场景坐标轴移动",
        localTooltip: "局部空间：操纵器沿对象坐标轴移动",
        ariaLabel: "变换空间：{{space}}"
      },
      snap: {
        on: "开启",
        off: "关闭",
        toggle: "切换吸附",
        tooltip:
          "吸附{{state}}：移动 {{translate}} 单位、旋转 {{rotate}}°、缩放 {{scale}}。按住 Ctrl 反转。"
      },
      primitives: {
        box: "立方体",
        sphere: "球体",
        plane: "平面",
        cylinder: "圆柱体",
        cone: "圆锥体",
        torus: "圆环",
        directionalLight: "方向光",
        pointLight: "点光源",
        spotLight: "聚光灯",
        empty: "空对象",
        figure: "人偶",
        camera: "摄像机"
      },
      loading: {
        saving: "正在保存…",
        importing: "正在导入模型…",
        exporting: "正在导出…",
        loading: "正在加载模型…"
      },
      unsavedChanges: "未保存的更改",
      scene: {
        title: "场景",
        objectCount_one: "{{formattedCount}} 个对象",
        objectCount_other: "{{formattedCount}} 个对象"
      },
      dropModel: "拖放模型以将其添加到场景",
      externalChange:
        "此模型已在编辑器外更改。重新加载可查看更改，但会丢失未保存的编辑；保存则会覆盖外部更改。",
      inspector: "检查器",
      resizeAiPanel: "调整 AI 渲染面板大小",
      aiDescription: "使用图像编辑模型将当前视图转换为完成的图像",
      resizeAssistant: "调整 3D 助手大小",
      assistant: "助手",
      closeConfirm: {
        title: "放弃未保存的更改？",
        content: "现在关闭编辑器将丢弃上次保存后所做的更改。",
        discard: "放弃并关闭"
      },
      hints: {
        animationPreview:
          "动画预览 · 操纵器已隐藏 · 停止预览以返回静止姿势并继续编辑",
        snapping: "吸附至 {{amount}} · 松开 Ctrl 可自由移动",
        holdCtrlToSnap: "按住 Ctrl 以吸附",
        selected:
          "{{tool}}（{{space}}）· 拖动操纵器，按住 Ctrl 吸附 · 按 F 取景 · Ctrl+D 复制 · Del 删除",
        navigation:
          "单击选择 · 拖动旋转视图 · 右键拖动平移 · 滚动缩放 · 按 ? 查看快捷键"
      },
      history: {
        add: "添加{{name}}",
        delete: "删除{{name}}",
        duplicate: "复制{{name}}",
        import: "导入{{name}}",
        parent: "将{{name}}设为子对象",
        transform: "{{verb}}{{name}}"
      },
      resizeBlenderPanel: "调整 Blender 渲染面板大小",
      blenderDescription: "用 Blender 以完整质量渲染场景",
      exportDialog: {
        title: "导出 3D 模型",
        what: "导出内容",
        scene: "整个场景",
        selection: "仅所选内容",
        format: "格式",
        open: "导出…"
      }
    },
    outliner: {
      objectLabel: "{{name}}（{{type}}）",
      renameObject: "重命名{{name}}",
      hideObject: "隐藏对象",
      showObject: "显示对象",
      filterPlaceholder: "筛选对象",
      filterLabel: "筛选场景对象",
      treeLabel: "场景对象",
      emptyTitle: "场景为空",
      emptyDescription: "使用“添加”创建对象。",
      noMatches: "没有匹配“{{query}}”的对象",
      actions: {
        rename: "重命名",
        duplicate: "复制",
        focus: "在视口中聚焦",
        show: "显示",
        hide: "隐藏",
        moveToRoot: "移至场景根节点",
        delete: "删除"
      }
    },
    aiRender: {
      maxReferences: "最多使用 {{count}} 个风格参考图。",
      errors: {
        upload: "无法上传图像。",
        notImage: "{{name}} 不是图像。",
        capture: "无法捕获视口。",
        render: "渲染失败。",
        context: "3D 编辑器视图的 AI 渲染失败"
      },
      dropReference: "拖放图像以用作风格参考",
      emptyTitle: "尚无渲染结果",
      emptyDescription: "在视口中调整镜头，然后使用图像模型进行渲染。",
      renderAlt: "AI 渲染：{{caption}}",
      viewCaption: "{{pass}}视图",
      referenceCount_one: "{{formattedCount}} 个风格参考图",
      referenceCount_other: "{{formattedCount}} 个风格参考图",
      promptPlaceholder: "描述最终图像，例如：月光下的卧室，带柔和的轮廓光",
      promptLabel: "渲染提示词",
      model: "模型",
      selectModel: "选择图像模型",
      sendModel: "提供给模型",
      passView: "{{pass}}视图",
      passes: {
        shaded: {
          label: "着色",
          hint: "与视口所见相同，包含颜色和灯光"
        },
        depth: {
          label: "深度",
          hint: "仅显示与相机的距离，由模型生成所有表面"
        },
        normal: {
          label: "法线",
          hint: "仅显示表面方向，由模型保留形状并生成材质"
        }
      },
      references: "风格参考图",
      uploadReference: "上传风格参考图",
      referenceHint:
        "在此拖放图像，或使用下方的渲染结果，让不同镜头保持一致风格。",
      referenceAlt: "风格参考图 {{name}}",
      removeReference: "移除参考图",
      removeReferenceNamed: "移除风格参考图 {{name}}",
      render: "渲染此视图",
      rendering: "正在渲染此视图…",
      useRenderReference: "将此渲染结果用作风格参考图",
      modelRequired: "请选择支持图像编辑的图像模型。",
      earlierRenders: "之前的渲染结果",
      showRender: "显示渲染结果：{{caption}}",
      failed: "失败",
      shot: {
        title: "镜头",
        frame: "画幅",
        aspectViewport: "整个视口",
        lens: "焦距",
        lensFree: "自由",
        lensFreeHint: "自由焦距，使用编辑器自身的视角",
        lensMm: "{{mm}} 毫米",
        views: {
          front: "前视",
          right: "侧视",
          top: "顶视"
        },
        frameAll: "显示全部",
        save: "保存镜头",
        savedName: "镜头 {{index}}",
        restore: "切换到 {{name}}"
      }
    },
    blenderRender: {
      emptyTitle: "还没有 Blender 渲染",
      emptyDescription: "设置好镜头和渲染参数，然后用 Blender 渲染场景。",
      rendering: "Blender 正在渲染场景…",
      cancel: "取消渲染",
      renderAlt: "Blender 渲染：{{caption}}",
      caption: "{{engine}} · {{width}} × {{height}} · {{samples}} 采样",
      sections: {
        render: "渲染",
        output: "输出",
        camera: "相机",
        lighting: "灯光",
        advanced: "高级"
      },
      fields: {
        engine: "引擎",
        samples: "采样数",
        denoise: "降噪",
        width: "宽度",
        height: "高度",
        resolutionPercentage: "缩放 %",
        transparent: "透明背景",
        backgroundColor: "背景",
        azimuth: "方位角",
        elevation: "仰角",
        fov: "视野",
        zoom: "缩放",
        lighting: "预设",
        lightIntensity: "强度",
        timeout: "超时（秒）"
      },
      engines: {
        eevee: "EEVEE",
        cycles: "Cycles"
      },
      engineHints: {
        eevee: "快速，实时画质",
        cycles: "路径追踪，更慢但更真实"
      },
      cameras: {
        view: "当前视图",
        scene: "场景相机",
        orbit: "环绕"
      },
      cameraHints: {
        view: "从你现在看到的视口相机渲染",
        scene: "从场景中的第一个相机渲染",
        orbit: "按下方设置的角度框住整个场景"
      },
      lighting: {
        studio: "影棚",
        soft: "柔和",
        flat: "平光"
      },
      lightingHint: "仅当场景没有自己的灯光时，Blender 才使用预设。",
      matchView: "匹配视图宽高比",
      formatHint: "渲染结果会以 PNG 图像保存到你的素材中。",
      render: "用 Blender 渲染",
      requirement: "运行 NodeTool 的机器上需要 Blender 5.2 或更高版本。",
      earlierRenders: "之前的渲染",
      showRender: "显示渲染：{{caption}}",
      failed: "失败",
      errors: {
        export: "无法导出场景。",
        render: "Blender 渲染失败。",
        context: "3D 编辑器场景的 Blender 渲染失败"
      }
    },
    properties: {
      change: "更改{{label}}",
      reset: "重置{{label}}",
      toggle: "切换{{label}}",
      emptyTitle: "未选择对象",
      emptyDescription: "单击视口或场景列表中的对象以检查其属性。",
      editGeometry: "编辑几何体",
      name: "名称",
      rename: "重命名",
      transform: "变换",
      position: "位置",
      rotation: "旋转",
      scale: "缩放",
      light: "灯光",
      color: "颜色",
      intensity: "强度",
      range: "范围",
      decay: "衰减",
      angle: "角度",
      penumbra: "半影",
      figure: "人偶",
      figureBody: "体型",
      figureBodies: {
        male: "男性",
        female: "女性",
        child: "儿童"
      },
      figurePose: "姿势",
      figurePoses: {
        stand: "站立",
        sit: "坐",
        walk: "行走",
        run: "奔跑",
        lie: "躺"
      },
      figureHeight: "身高",
      figureLabel: "标签",
      figureEntity: "角色实体 ID",
      camera: "摄像机",
      cameraFov: "视场角",
      cameraAspect: "宽高比",
      cameraNear: "近裁剪面",
      cameraFar: "远裁剪面",
      geometry: "几何体",
      material: "材质",
      slot: "插槽",
      materialSlot: "材质插槽",
      rendering: "渲染",
      visible: "可见",
      castShadow: "投射阴影",
      receiveShadow: "接收阴影",
      frustumCull: "视锥体剔除",
      renderOrder: "渲染顺序",
      opacity: "不透明度",
      alphaTest: "Alpha 测试",
      side: "面",
      sideOptions: {
        front: "正面",
        back: "背面",
        double: "双面"
      },
      materialNumbers: {
        metalness: "金属度",
        roughness: "粗糙度",
        emissiveIntensity: "自发光",
        ior: "折射率",
        reflectivity: "反射率",
        specularIntensity: "镜面强度",
        clearcoat: "清漆",
        clearcoatRoughness: "清漆粗糙度",
        sheen: "光泽",
        sheenRoughness: "光泽粗糙度",
        transmission: "透射率",
        thickness: "厚度",
        iridescence: "彩虹色",
        iridescenceIOR: "彩虹色折射率",
        dispersion: "色散"
      },
      materialColors: {
        color: "基础颜色",
        emissive: "自发光颜色",
        sheenColor: "光泽颜色",
        specularColor: "镜面颜色",
        attenuationColor: "衰减颜色"
      },
      materialFlags: {
        transparent: "透明",
        wireframe: "线框",
        flatShading: "平面着色",
        vertexColors: "顶点颜色",
        depthTest: "深度测试",
        depthWrite: "深度写入"
      },
      geometryParams: {
        width: "宽度",
        height: "高度",
        depth: "深度",
        widthSegments: "宽度分段",
        heightSegments: "高度分段",
        depthSegments: "深度分段",
        radius: "半径",
        phiStart: "Phi 起始角",
        phiLength: "Phi 长度",
        thetaStart: "Theta 起始角",
        thetaLength: "Theta 长度",
        radiusTop: "顶部半径",
        radiusBottom: "底部半径",
        radialSegments: "径向分段",
        tubularSegments: "管状分段",
        tube: "管半径",
        arc: "弧度"
      }
    }
  },
  common: {
    cancel: "取消"
  },
  transformWithWorkflow: {
    open: "用工作流转换…",
    sceneName: "3D 场景"
  },
  "i18n-next51": {
    model3d: {
      assetNotLoaded: "素材尚未加载。",
      saved: "已保存 {{name}}。",
      model: "3D 模型",
      asset: "3D 素材"
    }
  },
  "i18n-next38": {
    animation: {
      preview: "动画预览",
      pause: "暂停动画",
      play: "播放动画",
      stop: "停止并返回静止姿势",
      clip: "片段",
      clipNumber_one: "片段 {{count}}",
      clipNumber_other: "片段 {{count}}",
      defaultName: "动画",
      time: "动画时间",
      duration: "{{current}} / {{duration}} 秒"
    },
    contextMenu: {
      duplicate: "复制",
      frameSelection: "聚焦选择",
      hide: "隐藏",
      delete: "删除"
    },
    lightGizmo: {
      select: "选择 {{name}}"
    },
    shortcuts: {
      title: "3D 编辑器快捷键",
      groups: {
        General: "常规",
        Transform: "变换",
        Selection: "选择",
        View: "视图"
      },
      actions: {
        undo: "撤销",
        redo: "重做",
        save: "保存",
        showShortcuts: "键盘快捷键",
        translate: "移动工具",
        rotate: "旋转工具",
        scale: "缩放工具",
        toggleSpace: "切换局部 / 世界空间",
        toggleSnap: "切换吸附（按住 Ctrl 反转）",
        duplicate: "复制",
        delete: "删除",
        deselect: "取消选择",
        hide: "隐藏 / 显示所选对象",
        unhideAll: "显示全部",
        focusSelection: "聚焦选择",
        frameAll: "框选全部",
        viewFront: "前视图",
        viewBack: "后视图",
        viewRight: "右视图",
        viewLeft: "左视图",
        viewTop: "顶视图",
        viewBottom: "底视图",
        toggleGrid: "切换网格",
        toggleWireframe: "切换线框叠加层"
      },
      orbitPanZoom: "旋转 / 平移 / 缩放",
      orbitPanZoomHint: "左右拖动，滚轮",
      scrubValue: "调整数值",
      scrubValueHint: "拖动 X / Y / Z 标签"
    },
    statusBar: {
      noSelection: "未选择",
      sceneStatistics: "场景统计",
      stats:
        "对象 {{objects}}  ·  网格 {{meshes}}  ·  灯光 {{lights}}  ·  顶点 {{vertices}}  ·  三角形 {{triangles}}"
    },
    viewport: {
      front: "前",
      back: "后",
      right: "右",
      left: "左",
      top: "上",
      bottom: "下",
      view: "相机",
      cameraViews: "相机视图",
      frameAll: "框选全部",
      frameAllObjects: "框选所有对象",
      frameSelection: "聚焦选择",
      grid: "网格",
      wireframeOverlay: "线框叠加层",
      lightIcons: "灯光图标"
    }
  }
};
