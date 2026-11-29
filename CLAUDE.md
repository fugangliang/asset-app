# CLAUDE.md — 資産ダッシュボードPWA（asset-app）

iPhoneで使う個人資産管理PWA。銘柄・購入（日付/数量/単価）・毎月積立（NISA/iDeCo）を入力し、
時価の自動取得・チャート・損益・IRRを表示する。2026-11-24 新規作成（旧 `~/Documents/cfo-app/` は廃止・置換）。

## 構成（2リポジトリ）

| 場所 | 役割 | 公開範囲 |
|---|---|---|
| `~/Documents/asset-app/`（本repo・`docs/`=GitHub Pages） | アプリ本体（静的PWA・ビルドなし） | 公開可（個人データを含まない） |
| `~/Documents/asset-app-data/`（repo `asset-app-data`） | 銘柄一覧 `watchlist.json`・価格履歴 `prices/`・`status.json`・投信一覧 `funds_index.json`・暗号化バックアップ `backup.enc.json`・取得スクリプト `fetch_prices.py`＋Actions | **非公開**（保有銘柄が分かるため） |

- 入力データ（数量・金額）はiPhone内 localStorage のみ。パスフレーズ設定時のみ AES-256-GCM で暗号化して data repo にバックアップ。
- 時価は**定時取得なし・リクエストベース**（2026-11-29 RF指示）。アプリの「更新」ボタンが data repo の Actions（`fetch.yml`・workflow_dispatch）を起動し、`status.json` の `updated` が進むのを待って読み込む（実測約50秒）。ほかに `watchlist.json` 変更時（銘柄登録）も取得。iPhoneは Fine-grained PAT（**Contents RW＋Actions RW**・data repoのみ）を使う。アプリ起動時・復帰時は取得済みデータの読込のみ。
- 取得元: 投信=投資信託協会CSV（設定来）、米国株=Nasdaq API（過去約10年・失敗時Yahoo）、暗号資産=Coinbase Exchange公開API（米ドル建て日足・銘柄は `BTC-USD` 形式・差分取得）、為替=Frankfurter（ECB参照レート）。すべて終値。CryptoCompare・CoinGeckoはAPIキー必須／1年分のみで不採用。

## 絶対規則

- 金額計算は `docs/logic.js` のみ（純関数）。`app.js` で再実装しない。変更時は `node --test test/logic.test.js` を通す。
- 本repoに個人データ（保有銘柄・数量・金額・トークン）を入れない。デモデータは一般的な銘柄の架空数量のみ。
- 価格取得の失敗を握りつぶさない（`status.json` に記録し、アプリでバナー表示）。
- `docs/` を変更したら `sw.js` と `app.js` の `VERSION` を同時に上げる（キャッシュ優先のため上げないとiPhoneに反映されない）。
- data repo は非公開のまま。公開repoへの変更・remote追加はRF確認後。
- push後は必ず配信を確認する：`curl -s https://fugangliang.github.io/asset-app/sw.js | grep VERSION` が新バージョンになるまで「公開済み」と報告しない。ならない場合は `gh run list -R fugangliang/asset-app -L 3` を見て、失敗（`startup_failure` 等）なら `gh api -X POST repos/fugangliang/asset-app/pages/builds` で再ビルドする。

## コマンド

- テスト: `node --test test/logic.test.js`
- ローカル確認: `docs/` と data repo を同一サーバで配信し `index.html?demo=1&dev=/data/`（demo=架空データ・dev=GitHubの代わりに静的ファイルを読む・書込なし）
- 価格取得の手動実行: data repo で `python3 fetch_prices.py`（`--index` で投信一覧も再取得）

## 既知の制約・[要確認]

- 売却は対応済み（v1.2.0・entry `kind:'sell'`）。取得原価の減額は「銘柄×口座ごとの平均取得単価」（`Logic.applySells`）、IRRは受取額を入金として反映。保有超過・購入前の売却は unresolved として集計から外し画面に警告。受取金額は入力値をそのまま使う（税・手数料の自動計算なし）。
- 積立の「現在の保有数量（補正用）」は売却前の数量として扱われる（売却後の実数に書き換えると二重に減る）。`[要確認]` 売却後も補正を使う運用が必要かはRF未確認。
- 分配金・配当・税は未対応。
- ファンド出資（非上場）は時価の自動取得なし＝NAV手入力。報告の間の評価額は「直近NAV＋その後の払込−その後の分配」の推定（0未満にしない）。リコール可能分配・源泉税・管理報酬の内訳は区別しない。ダッシュボードの評価額合計・IRR・構成・推移チャートには含めない（別枠カード）。
- 積立の口数は「引落日以降の最初の営業日＋N営業日後の基準価額」での推定。実数は「現在の保有口数」で補正できる。
- `[要確認]` iDeCoの既定値（約定まで12営業日・手数料171円/月）は一般的な目安。RFの金融機関の実態で調整要。
- `[要確認]` 米国株の株式分割: 価格履歴は分割調整済みのため、分割前の購入は分割後の株数・単価で入力する必要がある。
- 米国株の価格履歴は約10年分。それ以前の購入は単価・為替の手入力が必要（空欄の自動適用不可）。

## 進捗（確定事項ログ）

- 2026-11-24: v1.0.0 作成。RF裁定=cfo-app廃止・置換／時価はGitHub Actions／対象は投信＋米国株／銘柄一覧は非公開。ロジックテスト14件通過、デモデータで全画面を確認。
- 2026-11-24: 公開（RF承認「コードのみの配信はOK」）。本体=github `fugangliang/asset-app`（public）・配信=https://fugangliang.github.io/asset-app/ 。データ=`fugangliang/asset-app-data`（private）。Actions初回実行で投信・米国株（Nasdaq）・為替とも取得成功を確認（ghに workflow スコープ追加済み）。RF残作業=iPhoneでFine-grained PAT作成→設定画面に登録→ホーム画面に追加。`[要確認]` iPhone実機での動作（入力・チャートのタッチ操作・バックアップ）。
- 2026-11-24（続き）: v1.0.1＝設定画面にトークン作成リンク（入力済みURL）を追加・公開済み。RFがiPhoneで初期設定（Fine-grained PAT登録・接続テスト・ホーム画面追加）を完了。銘柄の登録はこれから。
- 繰越: ①RFが最初の銘柄を登録後、Actionsが新銘柄の価格を取得するか（watchlist.json の自動更新→push→取得）を実機で確認 `[要確認]` ②iPhone実機でのチャートのタッチ操作・バックアップ往復 `[要確認]` ③iDeCo既定値・株式分割・米国株10年超の手入力（上記「既知の制約」）④ローカルの `asset-app-data` はアプリ/Actionsがリモートを更新するため、作業前に `git pull` すること。
- 2026-11-28: v1.1.0（RF指示3点）。①iDeCoの含む/除く切替（ダッシュボードの集計・チャート・構成・保有一覧のみ。銘柄詳細は常に全口座）②暗号資産の入力（type=`crypto`・口座「暗号資産」・入力は数量＋円の購入金額〔空欄=当日終値×為替〕・評価は米ドル価格×ECB為替）③ドル建て損益（円/ドル切替。元本=各購入日の為替、評価額=直近の為替で換算。`logic.js` の `ctx.cur`・イベントの `costUsd`）。表示設定は localStorage `asset-app:prefs`。テスト19件。
- `[要確認]` 暗号資産の円評価は「Coinbaseのドル価格×ECB参照レート」のため国内取引所の円建て価格と小幅にずれる／価格は「更新」を押した時点の取得（v1.3.0〜）／Coinbaseに米ドル建ての取扱いがない銘柄（BNB等）は取得不可。
- 2026-11-28 v1.2.0: 売却の入力（銘柄詳細「この銘柄を売却」／入力タブの「売却」）。実現損益・売却の受取額を表示、全量売却済み銘柄は「売却済み」表示。テスト25件。iPhone実機は未確認。
- 2026-11-29: 時価が古い件の調査。原因①Nasdaq `historical` は直近営業日の反映が1日以上遅れる（11/27終値が11/29朝も未掲載）→ data repo `fetch_prices.py` に `_nasdaq_recent` を追加し `chart`（日足）＋`info`（取引時間外の直近約定値）で最終日より後だけ補完（push済み）。原因②GitHub Actions の定時実行が5〜9時間遅延（cron UTC 12:30/14:30/22:30 → 実績 20:30/21:50/翌04:00頃＝JST 5:30/6:50/13:00）。②はRF裁定「自動更新ではなく更新ボタンによるリクエストベース」で解消（下記v1.3.0）。
- 2026-11-29 v1.3.0: 「更新」ボタン＝時価の取得起動（`Sync.dispatch`＋`fetchNow`）。data repo の cron は削除。取得停止バナー（30時間）は廃止し、ダッシュボードに「時価の最終取得」時刻を表示。トークンにActions権限がない場合は案内メッセージを出し、既存データの読込のみ行う。`[要確認]` RFがPATに Actions: Read and write を追加／iPhone実機での「更新」動作（Mac側はgh起動で51秒を実測・画面は未目視）。米国株は取引時間中に押しても前営業日終値（取引時間中の途中値は未対応）。
- 2026-11-29 v1.4.0: ファンド出資（非上場ファンド・PE/VC等）を追加。RF裁定=①評価額はNAV手入力 ②成績は自分の出資分（IRR・TVPI・DPI・RVPI・未払込コミットメント。ファンド全体の公表成績は扱わない）③円建て／米ドル建てをファンドごとに選択 ④ダッシュボードは別枠表示（評価額合計に含めない）。データ=`S.data.pfunds`（id→{name,cur,commitment}）＋`S.data.pfTx`（kind=`call`払込/`dist`分配/`nav`、amountはファンド通貨、fxは円/ドルの任意上書き）。旧データは `norm()` で補完。計算=`logic.js` の `pfState/pfSummary/pfTotal/pfSeries`（同日のNAVは当日の払込・分配を反映済み扱い）。ファンド名は `watchlist.json` に載せない（端末内＋暗号化バックアップのみ）。画面=`#/pf/<id>`・`#/pfnew`・`#/pfedit/<id>`・`#/pftx/<id>/<kind>`・`#/pftxedit/<txid>`。テスト35件。Macのヘッドレス表示でデモデータを目視確認。`[要確認]` iPhone実機での入力・表示／キャリー（成功報酬）を扱うか／分配の源泉税の扱い。
- 2026-11-29 v1.5.0: ファンド出資を「出資分」と「キャリー分」に分離（RF指示。対象は3号・4号・5号の3ファンド＝RFがiPhoneで登録）。`pfTx` に `part:'carry'` を追加（無印=出資分）。キャリー分は `nav`=未受取の見込み額（手入力）・`dist`=受取のみ（払込なし）。出資分のIRR・TVPI・DPI・チャートにキャリーは含めず、キャリーは見込み額・受取累計・合計（`pfSummary().gross`）を別表示。受取を記録すると次の見込み額更新まで同額を差し引く。画面=`#/pftx/<id>/<nav|dist>/carry`。テスト36件。`[要確認]` キャリー持分に払込（GP出資等）がある場合の扱い／キャリーの見込み額に税引前後どちらを入れるか／iPhone実機。
- 2026-11-29: v1.4.0・v1.5.0 のpush後、GitHub Pagesのビルドが2回とも `startup_failure` で失敗し、配信がv1.3.0のままだった（RF指摘で判明。push後の配信確認を怠ったのが原因）。再ビルド要求で v1.5.0 の配信を確認。上記「絶対規則」に配信確認を追加。iPhone側は、配信後にアプリを開く→閉じる→もう一度開くで新バージョンになる（1回目の起動で裏で取得、2回目から反映）。
