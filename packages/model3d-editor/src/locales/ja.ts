export default {
  "i18n-cont-model-editor-11": {
    modelEditor: {
      title: "3Dモデル",
      errors: {
        captureNotReady:
          "3D ビューポートはまだキャプチャする準備ができていません。",
        loadUnsupported:
          "3Dモデルの読み込みに失敗しました。 .glb および .gltf ファイルのみがサポートされます。",
        readModel: "モデルを読み取れませんでした。",
        chooseModelFile: "シーンに追加する {{formats}} ファイルを選択します。",
        notModelFile: "{{name}} は {{formats}} モデルではありません。",
        exportModel: "モデルをエクスポートできませんでした。",
        exportContext:
          "3D モデルを 3D エディターからエクスポートできませんでした。",
        loadContext: "3D モデルを 3D エディターにロードできませんでした。",
        saveContext: "3D エディターから 3D モデルを保存できませんでした。",
        importFailed: "インポートに失敗しました: {{error}}",
        exportFailed: "エクスポートに失敗しました: {{error}}",
        saveFailed: "保存に失敗しました: {{error}}",
        openTitle: "このモデルは開けませんでした"
      },
      actions: {
        show: "表示する",
        hide: "隠す",
        rename: "名前の変更",
        showAll: "すべて表示",
        add: "追加",
        addTooltip: "ビューの中央にオブジェクトを追加します",
        importModel: "モデルをインポート…",
        importModelFile: "モデルファイルをインポートする",
        duplicate: "重複",
        delete: "削除",
        shortcuts: "キーボードショートカット",
        hideAiRender: "AI レンダリングを非表示にする",
        renderAi: "このビューを AI でレンダリングする",
        hideAssistant: "アシスタントを隠す",
        showAssistant: "アシスタントを表示",
        export: "エクスポート",
        exportTooltip:
          "シーンまたは選択したオブジェクトをファイルとしてダウンロードします",
        exportSelectionAs: "{{format}} として選択",
        exportSceneAs: "{{format}} としてのシーン",
        saveChanges: "変更を保存する",
        noUnsavedChanges: "未保存の変更はありません",
        save: "保存",
        close: "エディタを閉じる",
        duplicateSelected: "選択したオブジェクトを複製します",
        deleteSelected: "選択したオブジェクトを削除します",
        keepEditing: "編集を続ける",
        reload: "リロード",
        undo: "元に戻す",
        undoNamed: "{{label}} を元に戻す",
        redo: "やり直し",
        redoNamed: "やり直し {{label}}",
        renderBlender: "Blenderでレンダリングする",
        hideBlenderRender: "Blender レンダリングを非表示にする",
        render: "レンダリング"
      },
      tools: {
        move: "移動",
        rotate: "回転",
        scale: "スケール"
      },
      space: {
        world: "世界",
        local: "ローカル",
        worldTooltip: "ワールド空間: ギズモはシーン軸に従います",
        localTooltip: "ローカル空間: ギズモはオブジェクトに従います",
        ariaLabel: "変換空間: {{space}}"
      },
      snap: {
        on: "に",
        off: "オフ",
        toggle: "スナップの切り替え",
        tooltip:
          "{{state}} のスナップ: {{translate}} 単位、{{rotate}}°、{{scale}} スケール。 Ctrl を押したままにすると反転します。"
      },
      primitives: {
        box: "ボックス",
        sphere: "球体",
        plane: "飛行機",
        cylinder: "シリンダー",
        cone: "コーン",
        torus: "トーラス",
        directionalLight: "指向性ライト",
        pointLight: "ポイントライト",
        spotLight: "スポットライト",
        empty: "空のオブジェクト",
        figure: "フィギュア",
        camera: "カメラ"
      },
      loading: {
        saving: "保存中…",
        importing: "モデルをインポート中…",
        exporting: "エクスポート中…",
        loading: "モデルを読み込み中…"
      },
      unsavedChanges: "未保存の変更",
      scene: {
        title: "シーン",
        objectCount_one: "{{formattedCount}} オブジェクト",
        objectCount_other: "{{formattedCount}} オブジェクト"
      },
      dropModel: "モデルをドロップしてシーンに追加します",
      externalChange:
        "このモデルはエディターの外で変更されました。再ロードして変更を確認し、未保存の編集内容を失うか、保存して置き換えます。",
      inspector: "インスペクター",
      resizeAiPanel: "AI レンダリング パネルのサイズ変更",
      aiDescription:
        "画像編集モデルを使用して現在のビューを完成画像に変換します",
      resizeAssistant: "3D アシスタントのサイズ変更",
      assistant: "アシスタント",
      closeConfirm: {
        title: "保存されていない変更を破棄しますか?",
        content:
          "ここでエディタを閉じると、最後の保存以降に加えられた変更が破棄されます。",
        discard: "破棄して閉じる"
      },
      hints: {
        animationPreview:
          "アニメーションのプレビュー · ギズモは非表示になります · 停止してレスト ポーズに戻り、編集します",
        snapping:
          "{{amount}} にスナップします。Ctrl キーを放して自由に移動します",
        holdCtrlToSnap: "Ctrl を押したままスナップします",
        selected:
          "{{tool}} ({{space}}) · ギズモをドラッグし、Ctrl キーを押したままスナップ · F でフレーム · Ctrl+D で複製 · Del で削除",
        navigation:
          "クリックして選択します · ドラッグしてオービットします · 右ドラッグしてパンします · スクロールしてズームします · ? を押しますショートカット用"
      },
      history: {
        add: "{{name}} を追加",
        delete: "{{name}} を削除",
        duplicate: "{{name}} が重複しています",
        import: "{{name}} をインポートする",
        parent: "親 {{name}}",
        transform: "{{verb}} {{name}}"
      },
      resizeBlenderPanel: "Blender レンダーパネルのサイズ変更",
      blenderDescription:
        "Blender を使用してシーンをフル品質でレンダリングする",
      exportDialog: {
        title: "3D モデルを書き出し",
        what: "書き出す対象",
        scene: "シーン全体",
        selection: "選択範囲のみ",
        format: "形式",
        open: "書き出し…"
      }
    },
    outliner: {
      objectLabel: "{{name}} ({{type}})",
      renameObject: "{{name}} の名前を変更します",
      hideObject: "オブジェクトを非表示にする",
      showObject: "オブジェクトを表示",
      filterPlaceholder: "オブジェクトのフィルタリング",
      filterLabel: "シーンオブジェクトをフィルタリングする",
      treeLabel: "シーンオブジェクト",
      emptyTitle: "シーンが空です",
      emptyDescription: "[追加] を使用してオブジェクトを作成します。",
      noMatches: "「{{query}}」に一致するオブジェクトはありません",
      actions: {
        rename: "名前の変更",
        duplicate: "重複",
        focus: "ビューポートでフォーカスする",
        show: "表示する",
        hide: "隠す",
        moveToRoot: "シーンルートに移動",
        delete: "削除"
      }
    },
    aiRender: {
      maxReferences: "最大 {{count}} スタイル参照を使用します。",
      errors: {
        upload: "画像をアップロードできませんでした。",
        notImage: "{{name}} は画像ではありません。",
        capture: "ビューポートをキャプチャできませんでした。",
        render: "レンダリングに失敗しました。",
        context: "3D エディター ビューの AI レンダリングに失敗しました"
      },
      dropReference: "画像をスタイル参照としてドロップします",
      emptyTitle: "まだレンダリングはありません",
      emptyDescription:
        "ビューポートでショットをフレームに収め、イメージ モデルを使用してレンダリングします。",
      renderAlt: "AI レンダリング: {{caption}}",
      viewCaption: "{{pass}} ビュー",
      referenceCount_one: "{{formattedCount}} スタイルリファレンス",
      referenceCount_other: "{{formattedCount}} スタイル参照",
      promptPlaceholder:
        "完成イメージを説明します。ソフトリム照明の月明かりに照らされた寝室",
      promptLabel: "レンダリングプロンプト",
      model: "モデル",
      selectModel: "画像モデルを選択してください",
      sendModel: "モデルを送信する",
      passView: "{{pass}} ビュー",
      passes: {
        shaded: {
          label: "影付き",
          hint: "見たままのビューポートとその色とライト"
        },
        depth: {
          label: "奥行き",
          hint: "カメラからの距離のみなので、モデルはあらゆる面を発明します"
        },
        normal: {
          label: "法線",
          hint: "面の方向のみなので、モデルは形状を維持し、材料を発明します"
        }
      },
      references: "スタイルリファレンス",
      uploadReference: "スタイル参照画像をアップロードする",
      referenceHint:
        "ここに画像をドロップするか、下のレンダリングを使用して、ショット全体の外観を維持します。",
      referenceAlt: "スタイルリファレンス {{name}}",
      removeReference: "参照の削除",
      removeReferenceNamed: "スタイル参照 {{name}} を削除します",
      render: "このビューをレンダリングする",
      rendering: "このビューをレンダリング中…",
      useRenderReference: "このレンダリングをスタイル参照として使用します",
      modelRequired: "画像編集が可能な画像モデルを選択してください。",
      earlierRenders: "以前のレンダリング",
      showRender: "レンダリングを表示: {{caption}}",
      failed: "失敗しました",
      shot: {
        title: "ショット",
        frame: "フレーム",
        aspectViewport: "ビューポート全体",
        lens: "レンズ",
        lensFree: "無料",
        lensFreeHint: "フリーレンズ、編集者独自の視点",
        lensMm: "{{mm}} mm",
        views: {
          front: "フロント",
          right: "側面",
          top: "上"
        },
        frameAll: "すべてをフレーム化する",
        save: "ショットを保存する",
        savedName: "ショット {{index}}",
        restore: "{{name}} に移動します"
      }
    },
    blenderRender: {
      emptyTitle: "Blender レンダリングはまだありません",
      emptyDescription:
        "ショットとレンダリング設定をセットアップし、Blender でシーンをレンダリングします。",
      rendering: "Blender がシーンをレンダリングしています…",
      cancel: "レンダリングをキャンセル",
      renderAlt: "Blender レンダリング: {{caption}}",
      caption: "{{engine}} · {{width}} × {{height}} · {{samples}} サンプル",
      sections: {
        render: "レンダリング",
        output: "出力",
        camera: "カメラ",
        lighting: "照明",
        advanced: "上級者向け"
      },
      fields: {
        engine: "エンジン",
        samples: "サンプル",
        denoise: "ノイズ除去",
        width: "幅",
        height: "高さ",
        resolutionPercentage: "スケール%",
        transparent: "透明な背景",
        backgroundColor: "背景",
        azimuth: "方位角",
        elevation: "標高",
        fov: "視野",
        zoom: "ズーム",
        lighting: "プリセット",
        lightIntensity: "強度",
        timeout: "タイムアウト (秒)"
      },
      engines: {
        eevee: "イーブイ",
        cycles: "サイクル"
      },
      engineHints: {
        eevee: "高速かつリアルタイムの品質",
        cycles: "パスのトレースが遅くなり、より現実的になります"
      },
      cameras: {
        view: "この景色",
        scene: "シーンカメラ",
        orbit: "軌道"
      },
      cameraHints: {
        view: "今見ているとおりにビューポート カメラからレンダリングします",
        scene: "シーン内の最初のカメラからレンダリングします",
        orbit: "以下に設定した角度からシーン全体をフレームに収めます"
      },
      lighting: {
        studio: "スタジオ",
        soft: "ソフト",
        flat: "フラット"
      },
      lightingHint:
        "Blender は、シーンに独自のライトがない場合にのみプリセットを使用します。",
      matchView: "ビューのアスペクトに一致",
      formatHint: "レンダリングは PNG 画像としてアセットに保存されます。",
      render: "Blenderでレンダリングする",
      requirement: "NodeTool を実行するマシンには Blender 5.2 以降が必要です。",
      earlierRenders: "以前のレンダリング",
      showRender: "レンダリングを表示: {{caption}}",
      failed: "失敗しました",
      errors: {
        export: "シーンをエクスポートできませんでした。",
        render: "Blender のレンダリングに失敗しました。",
        context:
          "Blender による 3D エディター シーンのレンダリングに失敗しました"
      }
    },
    properties: {
      change: "{{label}} を変更します",
      reset: "{{label}} をリセット",
      toggle: "{{label}} を切り替えます",
      emptyTitle: "何も選択されていません",
      emptyDescription:
        "ビューポートまたはシーン リスト内のオブジェクトをクリックして検査します。",
      editGeometry: "ジオメトリの編集",
      name: "名前",
      rename: "名前の変更",
      transform: "トランスフォーム",
      position: "ポジション",
      rotation: "回転",
      scale: "スケール",
      light: "ライト",
      color: "色",
      intensity: "強度",
      range: "範囲",
      decay: "ディケイ",
      angle: "角度",
      penumbra: "半影",
      figure: "フィギュア",
      figureBody: "体型",
      figureBodies: {
        male: "男性",
        female: "女性",
        child: "子ども"
      },
      figurePose: "ポーズ",
      figurePoses: {
        stand: "立つ",
        sit: "座る",
        walk: "歩く",
        run: "走る",
        lie: "横たわる"
      },
      figureHeight: "身長",
      figureLabel: "ラベル",
      figureEntity: "キャストエンティティ ID",
      camera: "カメラ",
      cameraFov: "視野角",
      cameraAspect: "アスペクト比",
      cameraNear: "ニア",
      cameraFar: "ファー",
      geometry: "ジオメトリ",
      material: "材質",
      slot: "スロット",
      materialSlot: "素材スロット",
      rendering: "レンダリング",
      visible: "見える",
      castShadow: "キャストシャドウ",
      receiveShadow: "シャドウ受信",
      frustumCull: "錐台の選別",
      renderOrder: "レンダリング順序",
      opacity: "不透明度",
      alphaTest: "アルファテスト",
      side: "側面",
      sideOptions: {
        front: "フロント",
        back: "戻る",
        double: "ダブル"
      },
      materialNumbers: {
        metalness: "金属性",
        roughness: "粗さ",
        emissiveIntensity: "放出",
        ior: "IOR",
        reflectivity: "反射率",
        specularIntensity: "鏡面反射",
        clearcoat: "クリアコート",
        clearcoatRoughness: "クリアコートの粗さ",
        sheen: "シーン",
        sheenRoughness: "光沢の粗さ",
        transmission: "送信",
        thickness: "厚さ",
        iridescence: "虹色",
        iridescenceIOR: "虹色 IOR",
        dispersion: "分散"
      },
      materialColors: {
        color: "ベースカラー",
        emissive: "放射性",
        sheenColor: "光沢のある色",
        specularColor: "鏡面反射",
        attenuationColor: "減衰色"
      },
      materialFlags: {
        transparent: "透明",
        wireframe: "ワイヤーフレーム",
        flatShading: "フラットシェーディング",
        vertexColors: "頂点カラー",
        depthTest: "深さテスト",
        depthWrite: "深度書き込み"
      },
      geometryParams: {
        width: "幅",
        height: "高さ",
        depth: "奥行き",
        widthSegments: "幅セグメント",
        heightSegments: "高さセグメント",
        depthSegments: "深度セグメント",
        radius: "半径",
        phiStart: "ファイスタート",
        phiLength: "ファイ長",
        thetaStart: "シータスタート",
        thetaLength: "シータ長",
        radiusTop: "上部半径",
        radiusBottom: "底部半径",
        radialSegments: "ラジアルセグメント",
        tubularSegments: "管状セグメント",
        tube: "チューブ",
        arc: "アーク"
      }
    }
  },
  common: {
    cancel: "キャンセル"
  },
  transformWithWorkflow: {
    open: "ワークフローで変革…",
    sceneName: "3Dシーン"
  },
  "i18n-next51": {
    model3d: {
      assetNotLoaded: "アセットがロードされていません。",
      saved: "{{name}} を保存しました。",
      model: "3Dモデル",
      asset: "3D アセット"
    }
  },
  "i18n-next38": {
    animation: {
      preview: "アニメーションのプレビュー",
      pause: "アニメーションを一時停止する",
      play: "アニメーションを再生する",
      stop: "立ち止まってレストポーズに戻る",
      clip: "クリップ",
      clipNumber_one: "クリップ {{count}}",
      clipNumber_other: "クリップ {{count}}",
      defaultName: "アニメーション",
      time: "アニメーション時間",
      duration: "{{current}} / {{duration}}"
    },
    contextMenu: {
      duplicate: "重複",
      frameSelection: "フレームの選択",
      hide: "隠す",
      delete: "削除"
    },
    lightGizmo: {
      select: "{{name}} を選択します"
    },
    shortcuts: {
      title: "3D エディターのショートカット",
      groups: {
        General: "一般",
        Transform: "トランスフォーム",
        Selection: "選択",
        View: "表示"
      },
      actions: {
        undo: "元に戻す",
        redo: "やり直し",
        save: "保存",
        showShortcuts: "キーボードショートカット",
        translate: "移動ツール",
        rotate: "回転ツール",
        scale: "スケールツール",
        toggleSpace: "ローカル/ワールド空間を切り替えます",
        toggleSnap: "スナップを切り替えます (Ctrl キーを押したまま反転します)",
        duplicate: "重複",
        delete: "削除",
        deselect: "選択を解除します",
        hide: "選択中の非表示/表示",
        unhideAll: "すべて表示",
        focusSelection: "フレームの選択",
        frameAll: "すべてをフレーム化する",
        viewFront: "正面図",
        viewBack: "背面図",
        viewRight: "右図",
        viewLeft: "左側面図",
        viewTop: "上面図",
        viewBottom: "底面図",
        toggleGrid: "グリッドの切り替え",
        toggleWireframe: "ワイヤーフレームオーバーレイの切り替え"
      },
      orbitPanZoom: "オービット/パン/ズーム",
      orbitPanZoomHint: "左右ドラッグ、ホイール",
      scrubValue: "値をスクラブする",
      scrubValueHint: "X / Y / Z ラベルをドラッグします"
    },
    statusBar: {
      noSelection: "選択なし",
      sceneStatistics: "シーンの統計",
      stats:
        "オブジェクト {{objects}} · メッシュ {{meshes}} · ライト {{lights}} · 頂点 {{vertices}} · トリス {{triangles}}"
    },
    viewport: {
      front: "フロント",
      back: "戻る",
      right: "右",
      left: "左",
      top: "上",
      bottom: "下",
      view: "カメラ",
      cameraViews: "カメラビュー",
      frameAll: "すべてをフレーム化する",
      frameAllObjects: "すべてのオブジェクトをフレームに収める",
      frameSelection: "フレームの選択",
      grid: "グリッド",
      wireframeOverlay: "ワイヤーフレームオーバーレイ",
      lightIcons: "ライトアイコン"
    }
  }
};
