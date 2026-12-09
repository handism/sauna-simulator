# 3D表示の失敗・期限・背景（src/components）

`SceneMode.tsx`・`TotonouSpace.tsx`・`3d/SaunaScene.tsx` に関わる契約。描画・材質・照明は `3d/CLAUDE.md`。

- 3Dの取得失敗・タイムアウト・コンテキスト喪失は `SaunaScene` 内で一度だけ失敗確定し、通信・描画を停止して2D音へ戻す。非同期取得／解析の完了時にも失敗・解除を判定し、遅着モデルは解放する。`SaunaScene.test.tsx` は模擬レンダラーでこの競合と解放を検証する（実GPUの検証ではない）。

- `SceneMode` の `ActiveScene` は遅延JavaScript取得も含む読み込み全体に、受信が途絶えてから30秒（`3d/loadDeadline.ts` の `LOAD_STALL_MS`）の期限を設ける。`SaunaScene` が取得の本文を受け取るたびに `onProgress` で期限を延ばすため、遅い回線でも届き続ける限り読み込みを続ける（2026-10-26までは開始から一律30秒で、約0.9 Mbps未満では3Dに入れなかった）。遅延JavaScriptの取得中は進捗がないので、開始から30秒のまま。`SaunaScene` も同じ基準の自分のタイマーを持ち、取得を終えた後の解析・コンパイルは最後の受信から30秒以内に終える。ステージ・画質・時間帯の変更で期限を延長せず、準備完了・失敗・2D切り替え時にタイマーを解除する。期限後にモジュールが届いても自動で3Dを開始しない。`scene-chunk.e2e.ts` は通常2Dで3D用JS／モデルを取得しないことと、JS取得保留中の期限切れ・遅着・手動再試行を本番ビルドで検証する。通信帯域の性能測定ではない。

- 3D用JavaScriptのimport拒否は `SceneModuleError` で通常のモデル／WebGL失敗と区別する。`React.lazy` とブラウザが失敗を保持するため、モードの再選択で復帰できるとは案内しない。2Dを継続しつつ「最初から再読み込み」を表示し、体験が初期化されることを明示する。ページ更新は利用者の押下時だけ。取得保留・タイムアウト・モデル失敗にはこの案内を出さず、従来の再試行を維持する。

- 外気浴の2D用 `.aurora-container` は、3Dの `data-load-ms` が付いた準備完了時だけ非表示にする。時間帯ごとの3D照明を濃紺の全画面背景で覆わない。読み込み中・2D切り替え・失敗後は従来の背景へ戻す。`scene-aurora.e2e.ts` でこの境界と実コンテキスト喪失後の操作継続を検証する。

- 読み込み中の状態表示は、`SaunaScene` の `onProgress`／`onGardenProgress` が渡す受信の割合を整数の%で出し、受信し終えた後は「準備中」にする。分母は `vite.config.ts` がビルド時に測った展開後のバイト数（`__MODEL_SIZES__`、`sceneAssets.ts` の `createDownloadProgress`）で、圧縮配信の `Content-Length` は使わない。取得するファイルを足したときは `sceneAssetFiles()` か庭の一覧（`SaunaScene.tsx`）にも足す。割合は `aria-hidden` で、状態の読み上げに含めない。
