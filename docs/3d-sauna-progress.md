# 3Dサウナ試験実装の進捗

2026-12-30更新。3ステージの3D表示は試験版として利用できるが、既定は2Dのまま。**計画（[3d-sauna-plan.md](3d-sauna-plan.md)）の各フェーズの完了条件を満たした状態ではない。**

このファイルは現在の状態・未完了事項・再実行方法だけを短く保ち、状態が変わったら書き換える。経緯・数値・比較の詳細は [作業記録](3d-sauna-log.md)（月別）と各 [QA記録](3d-qa/) に置く。2026-12-10の整理前の詳細な一覧は [12月の記録](3d-sauna-log/2026-12.md) の末尾にある。

## 現在の状態

- **表示**：サウナ・水風呂・外気浴を同じモデル・描画ループのまま視点だけ切り替える。季節・時間帯・天気は設定から選ぶ。庭の木々（別GLB）、低木・草花・せせらぎ・灯籠・蝶、遠景の林・奥の森（インポスタ）・山並みを含む。草木はそよ風に揺れる（影は動かない、[記録](3d-qa/garden-breeze/README.md)）。昼は日光が葉を透かし、太陽の方ほど空気が暖かく光る（元にない演出、[記録](3d-qa/day-depth/README.md)）。画質は標準で、動的解像度が画素比を下げる。性能の低いPC向けに設定で「軽量」を選べる（影・水面の平面反射なし、画素比0.75以下、静止20fps、[記録](3d-qa/light-quality/README.md)）。描画・材質・照明は [src/components/3d/CLAUDE.md](../src/components/3d/CLAUDE.md)。
- **照明**：照度・反射プローブは夏の昼夕夜を焼き込み、春・秋・冬は屋外の2グリッドを焼き直して選んだときに取得する（室内・水中は比の近似）。影はPCSS、半解像度マスク、深度プリパス、見回し中のTAA。
- **水風呂・湯気**：水面の平面反射、側面の全反射、水底の部分反射、疑似コースティクス、水越しの吸収・散乱、注水口の水膜。ロウリュは点群の湯気と、室内に残る湯気・熱のゆらぎ（体積の描画ではない）。
- **入室直後と初回**：配置のレイを格子で絞り、入室直後のLong Taskは約1.0秒（[記録](3d-qa/regression-20261026/README.md)）。初回のシェーダー準備は分割を既定にし（`?warmup=off` で従来方式）、ページの停止は最長約1.2秒、標準の準備完了は約17秒（[記録](3d-qa/mirror-samples/README.md)）。読み込み中は受信の割合を出す。
- **失敗時**：取得失敗・受信の30秒の途絶・WebGLコンテキスト喪失・シェーダーのリンク失敗では3Dを解放して2Dで続ける（[src/components/CLAUDE.md](../src/components/CLAUDE.md)）。
- **配信量**：本体GLB 2.50MB、庭GLB 5.98MB（meshopt圧縮）、プローブ等 約1.8MB（準備完了までの取得はgzip後で約2.5MB）。2D入口のJSはgzip 73.80kB、遅延3Dチャンクは3D本体431.86kBとThree.js 575.31kB（警告なし）。季節のプローブ（各約1.3MB）は選んだときだけ取得する（[記録](3d-qa/network-loading-20261026/README.md)）。
- **検証の仕組み**：通常回帰・継続利用・静止画・回線制限・GPUの各Playwright設定（[e2e/CLAUDE.md](../e2e/CLAUDE.md)）、Cyclesとの同視点比較、全周216枚の撮影と集計スクリプト。

## 未完了事項

画質の変更の多くは静止画の前後比較と描画間隔の比までで確かめており、次は共通して未確認。

- **実環境**：モバイル実機（タッチ・発熱・性能）、Windows、遅い端末、非HDRの実機、実Safariでの継続確認、音の実聴（空間音響を含む）。Firefoxは起動障害で未確認（[記録](3d-qa/firefox-launch-20261010/README.md)）。
- **見回し中の見た目**：葉・細い縁のちらつきの知覚的な合否。残りは林の樹冠のカードの形そのものによる粒で、2026-12-22に絵柄を枝にした後も面の単位ではほぼ同じ（[記録](3d-qa/leaf-branches/README.md)）。TAAの制限幅を広げる方向は水面の残像が増えるため打ち切った（[記録](3d-qa/crown-grain/README.md)・[残像](3d-qa/taa-ghosting/README.md)）。
- **性能**：GPU単体時間・GPUの実確保量・実機のFPSは未計測（フレーム間隔の比での比較のみ）。
- **読み込み**：0.8 Mbpsで準備完了まで約37秒、庭の木々まで約1分15秒。形状の段階的な読み込みは未着手。
- **初回のシェーダー準備**：残りの約15秒は開始ステージの視点に必要なパイプラインで、減らすには材質の統合など画像が変わり得る変更が要る。WebKit・実機の初回は未確認。夜の最大2画素差（[記録](3d-qa/warmup-lighting/README.md)）は未解決。
- **画質の近似**：奥の森の光は焼いた法線からの近似で樹冠の間の影はない。水の反射像の形・部分遮蔽はCyclesと差が残る（[記録](3d-qa/glass-lights/README.md)）。
- **回帰の範囲**：通常のブラウザ回帰は2026-12-30に82件すべて成功（[記録](3d-qa/garden-breeze/README.md)）。最後の全件回帰は2026-12-14（[記録](3d-qa/regression-20261214/README.md)）。12月の見た目の変更5件の前との見回し中のちらつきの比較と実時間の録画を含む。目で見た連続再生の合否・継続利用・GPU時間は含まない。

## 試す

```sh
bun install --frozen-lockfile
bun run dev
```

`/sauna-simulator/?view=3d` を開いて入室する。または右上の「設定」で「3Dを試す」を押す。初期選択は2D。選択は保存され、`?view=2d` で明示的に戻せる。背景をドラッグ／スワイプ、または背景にフォーカスして矢印キーで見回す。UI非表示中も右上の表示復帰・音・設定の操作は残る。画質は設定の「標準／軽量」。計測用に `?quality=<low|standard|high>` でも指定できる。

## 書き出しを再実行する

元データは公開リポジトリに同梱しない。プロジェクト所有者からSUI元データ一式を受け取り、`blender/scene/SUI_Retreat.blend` と `blender/assets/textures/CREDITS.md` を配置する。正規ダウンロードURLは現時点でない。画像はblendへパック済みであることを前提とする。
入力の識別子は [export-report.json](3d-export/export-report.json) のファイル名・更新日時・SHA-256を照合する。異なるハッシュの入力は別バージョンとして扱う。

```sh
bun install
/Applications/Blender.app/Contents/MacOS/Blender \
  -b blender/scene/SUI_Retreat.blend \
  --python-exit-code 1 --python scripts/export_web_glb.py
cp blender/assets/textures/CREDITS.md public/models/CREDITS.md
bun run build
```

Blender 4.5.11 LTSで実行。別OSではBlender実行ファイルだけ置き換える。
スクリプトは自身の場所からリポジトリを解決する。元のblendを上書きしない。
比較用の別出力先は `SUI_WEB_EXPORT_DIR=/tmp/sui-web-export` のように指定できる（既定は `public/models/`。別出力先の指定時はレポートも同じ場所に出力する）。
配信物の `public/models/sauna.glb`・`sauna.scene.json` と、配信しない記録の `docs/3d-export/export-report.json`・`compression-report.json` を生成する。Node.jsもPATH上に必要。
座標はBlender `(x,y,z)` → glTF `(x,z,-y)`、単位メートル。
書き出し末尾で `scripts/compress_web_glb.mjs` を呼び、`KHR_meshopt_compression`（bitstream v1）で圧縮する。位置・法線・UVは許容誤差（0.1mm・0.1°・1/8192）内の最小ビット数のEXPONENTIALフィルター、インデックス・色・画像は復号一致を検査する（[記録](3d-qa/glb-filter/README.md)）。その後、本体法線を8bit octへ変換する（ローカル許容1.5°、[検証と採用記録](3d-qa/body-attributes/README.md)）。庭も8bit oct。Draco・位置やUVの整数化は未適用。
元シーン内に複数シーンがあるため `use_active_scene=True` は外さない。

材質はベイクしていない。木目／法線画像と簡略化PBRへ置換し、苔・シダ・石・デッキの色を明示補正した。地面の苔・シダの座標ノイズの色調ランプだけは設定を記録し、ブラウザで再現する（「庭の地面の模様」参照）。その他の色調ランプ、濡れ、体積蒸気、間接照明は書き出しでは再現していない（雨の濡れは `rainWetness.ts`、ロウリュ後の室内の湯気と熱のゆらぎは `steamHaze.ts`・`heatShimmer.ts` がブラウザ側の近似で描く）。省略したオブジェクトと手直し対象のプロシージャルノード数も出力記録に含む。
