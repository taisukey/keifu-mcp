# keifu-mcp

<p align="center"><img src="assets/icon.png" alt="keifu-mcp icon" width="88"></p>

<p align="center">
  <a href="https://deepwiki.com/taisukey/keifu-mcp"><img src="https://devin.ai/assets/askdeepwiki.png" alt="Ask DeepWiki" height="20"></a>
</p>

[keifu](https://github.com/taisukey/keifu) の系譜データのための MCP サーバです。
エージェントに画面を運転させるのではなく、系譜へ質問させます。

keifu は系譜——部品表、家系図、依存グラフ——を JSON 1枚で宣言します。
keifu-tui はそれをターミナルで確かめる道具です。keifu-mcp は同じデータを
Model Context Protocol 経由で AI エージェントへ開きます。道具は19個——
読み取り専用の問いが11個、答えには根拠（深さと、辿った辺）が付き、
テキスト描画が2個、親子表を系譜図に変える表の入口が3個、
会議の文字起こしを系譜に変える入口が1個、描く前にデータの形から
一家のビューの候補を理由付きで返す相談の道具が1個、そして
描いた図その物を測る描画後チェックが1個。一家の公開見本は
MCP resources としても開かれており、来訪したエージェントは
文法だけでなく出来合いの手本からも形を学べます。
書き込みの動詞も画面運転もありません。

## 試す

```sh
npx @taisukey/keifu-mcp path/to/your-lineage.json
```

サーバは stdio で MCP を話します。エージェント側の設定にコマンドを
書いてください。Opencode の例です（`~/.config/opencode/opencode.jsonc`）。

```jsonc
"mcp": {
  "keifu": {
    "type": "local",
    "command": ["npx", "-y", "@taisukey/keifu-mcp", "/absolute/path/to/bom.json"],
    "enabled": true
  }
}
```

Claude Code や Cursor など、他の MCP クライアントでも同じコマンドを
それぞれの設定形式で書けます。

## 道具

| 道具 | 引数 | 答えること |
|---|---|---|
| `ancestors` | `id` | そのノードが依存する全て（深さと辺付き） |
| `descendants` | `id` | そのノードの下にある全て |
| `path` | `from`, `to` | 最短の有向パスと、他のパスの数 |
| `node` | `id` | 1ノードの詳細、親と子 |
| `search` | `term` | id・ラベル・コードの部分一致 |
| `roots` | — | 親のいないノード |
| `leaves` | — | 子のいないノード |
| `stats` | — | 件数、最大の深さ、多親ノード |
| `where_used` | `id` | 直接の使用者と数量 |
| `qty` | `id`、`of`（任意） | 1個あたりの数量ロールアップ。`of` で1部品だけも |
| `diff` | `other_file` | 追加・削除・変更されたノードと辺 |
| `to_mermaid` | — | 系譜を Mermaid フローチャートで（テキスト） |
| `to_dot` | — | 系譜を Graphviz DOT で（テキスト） |
| `sheet_from_table` | `text` または `file`、`mapping`（任意）、`sheet`（任意） | 親子表（CSV/TSV、または .xlsx/.sqlite ファイル）を1往復で系譜図に |
| `from_table` | `text` または `file`、`mapping`（任意）、`sheet`（任意） | 親子表を keifu JSON へ変換し、issues と一緒に |
| `render` | — | 読み込み中の系譜を図で（PNG、SVG、Mermaid） |
| `render_check` | — | 描いた図その物の計測：触れていないノードを横切る辺、ノードに重なる辺ラベル、画面からはみ出すラベル |
| `propose` | `nodes`、`edges`、`qty` / `missing_qty` / `days` / `depth` / `roots` / `revisions` / `goal`（任意） | データの形の申告に対して、一家のビューを理由付きで順位付けし、外れたビューも理由付きで名指しし、最上位候補には文法の下書きを付ける |
| `from_transcript` | `text` または `file`、`title`（任意） | 会議の文字起こし（WebVTT/SRT、Zoom・Meet・Teams の書き出し）を keifu JSON へ変換し、issues と一緒に |

データファイルは起動時に検証されます。重複 id、宙ぶらりんの辺、循環は
名前で報告され、サーバは起動を拒みます。黙って直すことはせず、
この道具から書き込むこともできません。リストの答えはページングされ
（`limit`/`offset`、既定 limit 200、答えに `total` と `truncated`）、
`diff` は配信データファイルと同じディレクトリ内のファイルしか読みません。

## 描く前と、描いた後

`render` の前後に、エージェントへ向けた道具が1つずつあります。

- `propose` は描く前の相談です。手元のデータの形——ノードと辺の
  数、辺に数量があるか、数量に未決定があるか、日付を持つか、
  深さはどれだけか、版はいくつあるか——を申告すると、一家の
  ビュー（sheet、tree、cards、matrix、flow、sankey、diff）を
  その形に合う順に並べて返します。候補には理由が付き、形に
  合わず外れたビューも理由付きで名指しされ、最上位の候補には
  そのビューが依る文法の特徴を示す下書きが付きます。規則は
  申告だけを読む決定式で、データは読まず、何も描きません。
  どのビューも合わない時は、その旨と何が足りないかを答えます。
- `render_check` は描いた後の計測です。`issues` が見るのは
  データと文法で、絵は見ません。辺の線が親でも子でもない
  ノードを横切る、辺のラベルがノードに重なる、ラベルが画面の
  外へはみ出す——描いて初めて現れる物を、`render` と同じ
  レイアウトと同じ文字幅の見積もりで測り、構造化して返します。
  一覧が空なら、絵はきれいだということです。

## Resources：見本をエージェントへ開く

一家の見本は、人に向けてページとして公開されてきました。
ここでは MCP resources としても開きます。エージェントが
自分の文法を書く前に、出来合いの手本を読めるようにするためです。
いずれも架空のデータで、各リソースの説明には、どのビューを
示す物か、どの文法の特徴が出るか、どの公開見本のデータかが
書いてあります。

| リソース | 示すもの |
|---|---|
| `keifu://samples/parts` | 小さな部品表——数量ロールアップ、kind、group、品番コード |
| `keifu://samples/coffee` | コーヒー1杯の来歴——生活の単位の量を meta に、辺にラベル |
| `keifu://samples/camp-gear` | キャンプ道具をグラムで——単位ノードへの数量と、`missing`（unweighed）の辺1本 |
| `keifu://samples/meeting-ledger` | 会議台帳——events と day、判断を運ぶ辺 |
| `keifu://samples/flow` | サポート窓口のリクエストの流れ——辺の qty と day の組（Flow ビュー向け） |
| `keifu://samples/fridge` | 冷蔵庫の中身——数量の無い、素の3層の入れ子 |
| `keifu://grammar` | このサーバの言葉での keifu 文法（repo のスキル文書） |

## 表から：最初の一枚

系譜データの多くは、keifu JSON ではなく表の形で手元にあります。
表を貼って、こう頼んでください。

> この CSV を系譜図にして。列は 親品番／子品番／数量／品名 です。
>
> （CSV を貼る）

- `sheet_from_table` は、列の対応付け→変換→検証→描画を1往復で
  済ませます。返答は一束です：PNG 画像（ホストが表示する顔）、
  SVG 原本、issues の一覧、変換した keifu JSON、Mermaid の保険。
- 列の対応付けは固定の見出し辞書（親／子／数量／品名、日英）で
  行います。親と子の列が一意に決まらない時は、対応付けの案を
  返して止まります——推測で変換はしません。`mapping` を渡せば
  決着できます。
- `from_table` は変換だけ（JSON と issues）、`render` は読み込み中の
  系譜を同じ PNG／SVG／Mermaid の束で描き直します。
- `file` の形は Excel ブック（`.xlsx`）と SQLite データベース
  （`.sqlite`／`.db`）も受けます。既定は最初のシート（または
  テーブル）で、答えに残りの一覧が付き（SQLite のビューも
  種別を付けて一覧に出ます）、`sheet` で名前や番号を指定して
  別の物を選べます。依存は足していません——ブックは
  小さな内蔵 zip／XML リーダで読み、SQLite は Node 内蔵の
  `node:sqlite`（Node 22.5 以降、読み取り専用で開く）を通します。
  古い Node では、SQLite の形はその要件を答え、代わりに
  CSV への書き出しを勧めます。読み手が解釈した所は、答えの
  warnings に必ず出します。日付書式のセルは Excel のシリアル
  値から ISO 日付へ変換し、結合セルは左上の値で埋め、SQLite の
  表が 10,000 行を超えたら上限まで読んで切り捨てを報告します。
  大きさの上限はメモリを使う前に効きます——展開すると内蔵の
  上限（1エントリ 16MiB、全体 64MiB）を超えるブックは断り、
  データベースファイルにも CSV と同じ 1MiB のファイル上限が
  掛かります。
- 変換した表はセッションの中だけに保持され、ファイル名
  `(session table)` で既定になります。上の道具で続けて質問
  できます。ディスクには何も書きません——読み取り専用の看板は
  文字どおりのままです。
- PNG の文字はシステムフォントで描かれます。日本語フォントの
  無い機械では、PNG だけ日本語が化けることがあります。
  SVG は影響を受けません。
- PNG 化の段だけ、依存がもう1つ入ります。`@resvg/resvg-js` が
  SVG をラスタ化します。MCP のホストは会話の中に raster 画像を
  表示しますが、SVG は表示しないためです。置き場所は
  `keifu-render.mjs` の中に隔離してあります。

## リモートモード（HTTP）

ローカルプロセスを起動できないホスト向けに、同じサーバが
stdio の代わりに MCP Streamable HTTP でも答えられます。

```sh
npx @taisukey/keifu-mcp path/to/your-lineage.json --http --root path/to/data-dir
# POST http://127.0.0.1:8377/mcp（ポートは --port または KEIFU_MCP_PORT）
```

- 既定は stdio のままです。`--http` は常に明示します。通信は
  セッション付きの MCP Streamable HTTP です。`initialize` の
  返答に `Mcp-Session-Id` ヘッダが付き、以降のリクエストは
  それを提示します（不明・期限切れの id は 404）。`DELETE` で
  セッションは終わり、30分使われないセッションは破棄され
  ます。POST への返答は素の JSON で、クライアントが
  `text/event-stream` だけを求めた時は SSE ストリームになり
  ます。セッション付きの `GET` はサーバからクライアントへの
  SSE ストリームを開きます（このサーバから能動的に送る
  メッセージは無いので、流れるのはキープアライブだけです）。
  変換した表はセッションごとに保持され、あるクライアントの
  表が別のクライアントの既定になることはありません。同時に
  開けるセッションは最大32で、それを超える `initialize` は
  断ります。
- ベアラートークンは localhost からでも**常に必須**です。
  `--token` または `KEIFU_MCP_TOKEN` で渡すか、無ければ
  サーバが起動時に生成して標準エラーへ表示します。空の
  `--token ""` は「トークン無し」とは扱わず、起動時に
  断ります。リクエストの `Host` ヘッダもバインド先の
  ホストでなければならず、Web ページが DNS リバインディング
  でこの受け口へ届く道を塞ぎます。
- バインド先の既定は `127.0.0.1` です。それ以外へ向けるには
  `--allow-nonlocalhost` が要ります。無ければサーバは
  起動を拒みます。
- ファイル読み取りは `--root` で渡した許可ルートの中だけに
  閉じます。表・文字起こし・`diff` のファイルは、その
  ディレクトリの外を読めません。`--root` 無しで起動すると、
  ファイルを読む道具はきっぱり断ります——貼り付けの `text`
  入力はそのまま使えます。配信するデータファイル自体は、
  コマンドラインで名指した物のままです。
- 道具の中身は何も変わりません。答えも、読み取り専用の
  保証も、変換データはメモリの中だけ、も同じです。

### 実務の事例

**実務の部品表を、そのままの形で質問できるようにした例**

- 実務で使っている部品表（BOM）を、keifu の文法（grammar 1）に
  変換して使っています
- 変換した実物の大きさ：ノード 57 件／辺 18 本（2026-12-15 時点）
- 変換は読み取り専用で行い、実データは手元のマシンの中だけに
  置いています（ファイルの権限は所有者のみ読み書き可、
  公開リポジトリには入れない運用）
- AI エージェント向けの入口（keifu-mcp）から、この部品表に
  質問できます。「この部品はどこに使われているか」
  「合計いくつ要るか」といった問いが、画面を開かずに返ってきます
- 部品名やカタログの中身は、この事例には含めていません。
  出しているのは形と数だけです

## 一家

- [keifu](https://github.com/taisukey/keifu) — 文法と2Dレンダラ（読む）
- [keifu-3d](https://github.com/taisukey/keifu-3d) — 3Dレンダラ（眺める）
- [keifu-tui](https://github.com/taisukey/keifu-tui) — ターミナルレンダラ（確かめる）
- keifu-mcp — エージェントの口（問う）*（この repo）*
- [keifu-balloon](https://github.com/taisukey/keifu-balloon) — 吹き出しの表現層（流す）
- [keifu-quicklook](https://github.com/taisukey/keifu-quicklook) — Finder の Quick Look（ひと目で見る）
- [ohgi](https://github.com/taisukey/ohgi) — 扇形の階層図
- [holon](https://github.com/taisukey/holon) — 階層の入れ子ズーム
- [chatmap](https://github.com/taisukey/chatmap) — チャットのスレッドを地図にするスキル
- 文法そのもの：[keifu 文法 1](https://taisukey.github.io/keifu/grammar.ja.md) — 言葉での仕様。JSON Schema と適合の案内もここから辿れます。

文法は1つ、読み手は複数。その読み手に、エージェントが加わりました。

## 開発

```sh
npm install
npm test        # node --test（テスト93件：stdio の実往復、ブックの標本、HTTP プローブ）
```

クエリエンジンの依存は `@taisukey/keifu-tui` で、`/core` サブパスから
読み込みます。図の描画には、SVG から PNG への変換に
`@resvg/resvg-js` が加わり、`keifu-render.mjs` の中に隔離してあります。
答えには全て `"schema": 1` が付き、不一致は黙って通さずエージェントへ
エラーとして返します。そのクエリエンジンを公開する形です。
MCP の通信自体も手書きです。stdio は改行区切り JSON-RPC 2.0、
HTTP はセッション付きの Streamable HTTP で、SDK は使っていません。

## ライセンス

MIT
