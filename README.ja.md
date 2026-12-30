# keifu-mcp

<p align="center"><img src="assets/icon.png" alt="keifu-mcp icon" width="88"></p>

<p align="center">
  <a href="README.md">English</a> · <b>日本語</b>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@taisukey/keifu-mcp"><img src="https://img.shields.io/npm/v/@taisukey/keifu-mcp" alt="npm version"></a>
  <a href="https://github.com/taisukey/keifu-mcp/actions/workflows/ci.yml"><img src="https://github.com/taisukey/keifu-mcp/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/taisukey/keifu-mcp/blob/main/LICENSE"><img src="https://img.shields.io/github/license/taisukey/keifu-mcp" alt="License: MIT"></a> <a href="https://deepwiki.com/taisukey/keifu-mcp"><img src="https://devin.ai/assets/askdeepwiki.png" alt="Ask DeepWiki" height="20"></a>
</p>

[keifu](https://github.com/taisukey/keifu) の系譜データのための MCP サーバです。
エージェントに画面を運転させるのではなく、系譜へ質問させます。

## できること

- **表が、1往復で図になります** — 親子表（CSV/TSV、または Excel `.xlsx` / SQLite ファイル）を貼って、「この表を系譜図にして」と頼むだけです。PNG、SVG、そして keifu JSON が返ります。同じ変換をブラウザで見せる[見本](https://taisukey.github.io/keifu/sample-convert.html)もあります。
- **会議の文字起こしが、図になります** — Zoom、Meet、Teams から書き出した WebVTT/SRT を渡して、「この会議を順番に図にして」と頼めます。発話が1つずつノードになり、発話の間の沈黙は辺に残ります。同じ文字起こしは、[吹き出しで再生する keifu-balloon のデモ](https://taisukey.github.io/keifu-balloon/)でも流せます。
  ![同じ会議の文字起こしを、keifu-balloon で吹き出し再生した様子](assets/balloon-playback.gif)
- **系譜への質問に、根拠付きで答えます** — 「この部品はどこに使われている？」「合計いくつ要る？」「この2つの版の違いは？」といった問いに、深さと辿った辺を添えて答えます。
- **どのビューが合うか、描く前に相談できます** — `propose` が、データの形に合わせて一家のビュー（sheet、tree、cards、matrix、flow、sankey、diff）を理由付きで順位付けし、最上位の候補には文法の下書きを付けます。
- **描いた図その物を、測ってもらえます** — `render_check` が、絵にして初めて見える物を報告します。触れていないノードを横切る辺、ノードに重なるラベル、画面からはみ出すラベルです。一覧が空なら、絵はきれいだということです。
- **出来合いの見本から始められます** — 見本データ6件と文法その物を MCP resources として開いています（下記）。動く形を写すところから始められます。見本の一部は公開ページにもあります：[会議の発話検索](https://taisukey.github.io/chatmap/sample-meeting-search.html)、[量の流れ（Flow）](https://taisukey.github.io/keifu/sample-flow.html)、[冷蔵庫の中身](https://taisukey.github.io/holon/sample-fridge.html)。
- **実務でも使っています** — 実務の部品表（ノード57件／辺18本、2026-12-15 時点）が、このサーバ経由で読まれています。実データは持ち主のマシンの外に出ず、部品名が公開の場に出ることもありません。

## 導入 — 最初の一枚まで、およそ5分

- Node.js 18 以降が必要です。
- **1. 系譜ファイルを用意します。** 自分の keifu JSON でも、同梱の見本でも構いません。

```sh
curl -O https://raw.githubusercontent.com/taisukey/keifu-mcp/main/examples/sample-parts.json
```

- **2. MCP クライアントに、サーバの場所を教えます。** 多くのクライアント（Claude Code、Cursor など）は、この形です。

```json
{
  "mcpServers": {
    "keifu": {
      "command": "npx",
      "args": ["-y", "@taisukey/keifu-mcp", "/absolute/path/to/sample-parts.json"]
    }
  }
}
```

- Opencode では、同じコマンドを `mcp` の設定形式で書きます。違うのは設定の形だけで、コマンドはどこでも同じです。
- **3. 図を頼みます。** クライアントを再起動して、「この系譜を図にして」と頼んでください。`render` が PNG、SVG 原本、Mermaid の3点で返します。
- **JSON ファイルがまだ無い時は** — サーバが動いていれば、表を貼って「系譜図にして」と頼めます。

```csv
parent,child,qty,name
ENG,PST,1,Piston
ENG,CRK,1,Crankshaft
PST,RING,2,Piston ring
```

- **ローカルでなくリモートで使う時は** — `npx @taisukey/keifu-mcp your-lineage.json --http --root path/to/data-dir` で、同じ道具が MCP Streamable HTTP（`127.0.0.1:8377`）でも答えます。ベアラートークンは常に必須で、ファイル読み取りは `--root` の中だけに閉じます。

## 道具（19個）

**系譜へ問う**

- `ancestors` — そのノードが依存する全て（深さと辺付き）
- `descendants` — そのノードの下にある全て
- `path` — 2ノード間の最短の有向パスと、他のパスの数
- `node` — 1ノードの詳細、親と子
- `search` — id・ラベル・コードの部分一致
- `roots` — 親のいないノード
- `leaves` — 子のいないノード
- `stats` — 件数、最大の深さ、多親ノード
- `where_used` — 直接の使用者と数量
- `qty` — 1個あたりの数量ロールアップ（`of` で1部品だけも）
- `diff` — 別のファイルとの、追加・削除・変更されたノードと辺

**データを取り込む**

- `sheet_from_table` — 親子表（CSV/TSV、`.xlsx`、`.sqlite`）を1往復で系譜図に：PNG、SVG、issues、keifu JSON、Mermaid
- `from_table` — 同じ表を keifu JSON だけに変換し、issues と一緒に
- `from_transcript` — 会議の文字起こし（WebVTT/SRT）を keifu JSON へ変換し、issues と一緒に

**描く**

- `render` — 読み込み中の系譜を図で（PNG、SVG、Mermaid）
- `to_mermaid` — 系譜を Mermaid フローチャートで（テキスト）
- `to_dot` — 系譜を Graphviz DOT で（テキスト）

**描く前と、描いた後**

- `propose` — データの形の申告に対して、一家のビューを理由付きで順位付け。どのビューも合わない時は、その旨と何が足りないかを答えます
- `render_check` — 描いた図その物の計測：辺の横切り、ラベルの重なり、画面からのはみ出し

どの道具でも、次は共通です。

- リストの答えはページングされ（`limit`/`offset`、既定 200）、答えに `total` と `truncated` が付きます。
- データファイルは起動時に検証されます。重複 id、宙ぶらりんの辺、循環は名前で報告され、サーバは起動を拒みます。

## Resources（7件）

- `keifu://samples/parts` — 小さな部品表：数量ロールアップ、kind、group、品番コード
- `keifu://samples/coffee` — コーヒー1杯の来歴：生活の単位の量を meta に、辺にラベル
- `keifu://samples/camp-gear` — キャンプ道具をグラムで：単位ノードへの数量と、`missing`（unweighed）の辺1本
- `keifu://samples/meeting-ledger` — 会議台帳：events と day、判断を運ぶ辺
- `keifu://samples/flow` — サポート窓口のリクエストの流れ：辺の qty と day の組（Flow ビュー向け）
- `keifu://samples/fridge` — 冷蔵庫の中身：数量の無い、素の3層の入れ子
- `keifu://grammar` — このサーバの言葉での keifu 文法（repo のスキル文書）
- 見本はいずれも架空のデータです。各リソースの説明には、どのビューを示す物か、どの公開見本のデータかが書いてあります。

## 知っておくとよいこと

- **読み取り専用が設計です** — 書き込みの動詞はありません。変換した表はセッションのメモリの中だけに保持され、ディスクには何も書きません。手元のファイルが書き換わることはありません。
- **データは手元のマシンの中だけにあります** — stdio の形はローカルのプロセスです。リモートの形は明示の選択で、既定は localhost へのバインド、トークンは常に必須、ファイル読み取りは名指したルートの中だけです。
- **推測で進めません** — 表の親と子の列が一意に決まらない時は、対応付けの案を返して止まります。どのビューもデータに合わない時は、`propose` がその旨と、足りない物を名指しします。
- **仕組みは小さく保っています** — MCP の通信は手書きで、MCP の SDK は使っていません。Excel ブックは小さな内蔵 zip／XML リーダで読み、SQLite は Node 内蔵の `node:sqlite`（Node 22.5 以降）を通します。古い Node では、その要件を答え、代わりに CSV への書き出しを勧めます。ラスタ化の段（SVG から PNG）だけ、`@resvg/resvg-js` を使います。
- **PNG の文字について** — PNG の文字はシステムフォントで描かれます。日本語フォントの無い機械では、PNG だけ日本語が化けることがあります。SVG は影響を受けません。
- **個人の実験的な道具です** — 1人の実務の道具を、そのまま公開しています。答えには全て `"schema": 1` が付き、不一致は黙って通さずエラーとして返します。
- **セキュリティ** — 問題の報告の仕方は [SECURITY.md](SECURITY.md) にあります。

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

## ライセンス

MIT

保守は [Studio Tico](https://studiotico.com/) が行っています。
