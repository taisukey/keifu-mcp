# keifu-mcp

<p align="center"><img src="assets/icon.png" alt="keifu-mcp icon" width="88"></p>

<p align="center">
  <a href="https://deepwiki.com/taisukey/keifu-mcp"><img src="https://devin.ai/assets/askdeepwiki.png" alt="Ask DeepWiki" height="20"></a>
</p>

[keifu](https://github.com/taisukey/keifu) の系譜データのための MCP サーバです。
エージェントに画面を運転させるのではなく、系譜へ質問させます。

keifu は系譜——部品表、家系図、依存グラフ——を JSON 1枚で宣言します。
keifu-tui はそれをターミナルで確かめる道具です。keifu-mcp は同じデータを
Model Context Protocol 経由で AI エージェントへ開きます。読み取り専用の
道具が11個、答えには根拠（深さと、辿った辺）が付き、書き込みの動詞も
画面運転もありません。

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

データファイルは起動時に検証されます。重複 id、宙ぶらりんの辺、循環は
名前で報告され、サーバは起動を拒みます。黙って直すことはせず、
この道具から書き込むこともできません。リストの答えはページングされ
（`limit`/`offset`、既定 limit 200、答えに `total` と `truncated`）、
`diff` は配信データファイルと同じディレクトリ内のファイルしか読みません。

## 一家

- [keifu](https://github.com/taisukey/keifu) — 文法と2Dレンダラ（読む）
- [keifu-3d](https://github.com/taisukey/keifu-3d) — 3Dレンダラ（眺める）
- [keifu-tui](https://github.com/taisukey/keifu-tui) — ターミナルレンダラ（確かめる）
- keifu-mcp — エージェントの口（問う）*（この repo）*
- [keifu-quicklook](https://github.com/taisukey/keifu-quicklook) — Finder の Quick Look（ひと目で見る）
- [ohgi](https://github.com/taisukey/ohgi) — 扇形の階層図
- [holon](https://github.com/taisukey/holon) — 階層の入れ子ズーム
- [chatmap](https://github.com/taisukey/chatmap) — チャットのスレッドを地図にするスキル
- 文法そのもの：[keifu 文法 1](https://taisukey.github.io/keifu/grammar.ja.md) — 言葉での仕様。JSON Schema と適合の案内もここから辿れます。

文法は1つ、読み手は複数。その読み手に、エージェントが加わりました。

## 開発

```sh
npm install
npm test        # node --test（テスト11件、stdio の実往復）
```

依存は `@taisukey/keifu-tui` のみで、`/core` サブパスから読み込みます。
答えには全て `"schema": 1` が付き、不一致は黙って通さずエージェントへ
エラーとして返します。そのクエリエンジンを公開する形です。
MCP の通信自体は手書きの改行区切り JSON-RPC 2.0 で、SDK は使っていません。

## ライセンス

MIT
