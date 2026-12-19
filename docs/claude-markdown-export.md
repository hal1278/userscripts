# Claude Markdown Handoff 仕様

対象: [`scripts/claude-markdown-export.user.js`](../scripts/claude-markdown-export.user.js)

画面に表示されている claude.ai の会話を、別の会話や別のサービスに引き継ぐために Markdown で
クリップボードにコピーする。Firefox + Violentmonkey で使う。ChatGPT 版・Gemini 版とは別の
スクリプトにし、共通部分（YAML のエスケープ、本文の囲み）はコピーする。

2 節以降の API の形は、2026-12-17 にユーザーが Firefox のコンソール（ページの context、ログイン済み）
で最近の会話 17 件を取得し、本文を除いた構造（JSON の位置ごとの型、`type` などの値、文字列の長さ）
だけを集計して確かめた。17 件中 5 件に分岐、4 件に Web 検索の引用、1 件に選択肢 UI があった。
選択肢 UI と引用の位置は、同じ日に分岐・引用・選択肢 UI を含む 1 件について、該当部分の本文
（300 字まで）を書き出して確かめた。未確認の点は 7 節にまとめる。それ以外の項目は実装済み。

## 1. 設計方針

- ChatGPT 版と同じく best effort。想定外の形は飛ばして出力を続ける。
- エラーで止めるのは次の場合だけ: 会話 ID が取れない、組織 ID が取れない、取得に失敗した、
  出力するメッセージが 1 件も無い。
- clean-room。外部依存なし。DOM には依存しない。

## 2. 起動と取得

- Violentmonkey のメニュー「Copy conversation as Markdown」から実行する。
- 会話 ID は `location.pathname` の `/chat/<uuid>` から取る。
- 組織 ID は cookie `lastActiveOrg` から取る。無ければ `GET /api/organizations` の先頭の `uuid`。
- `GET /api/organizations/<org>/chat_conversations/<id>?tree=True&rendering_mode=messages&render_all_tools=true`
  - `tree=True` で全分岐のメッセージが返る。
- リクエストは Gemini 版と同じくページの `fetch`（`unsafeWindow.fetch`、引数は `cloneInto`）で送る。
  確認したのはページの context からの取得だけなので、それに合わせる。
- 失敗時は段階（org / conversation）と HTTP status を通知する。

## 3. 抽出

会話の主なキー:

| 値         | 場所                                           |
| ---------- | ---------------------------------------------- |
| タイトル   | `name`                                         |
| 作成時刻   | `created_at`（ISO 8601 文字列）                |
| モデル     | `model`（会話に 1 つ。メッセージごとには無い） |
| 表示中の葉 | `current_leaf_message_uuid`                    |
| メッセージ | `chat_messages[]`                              |

メッセージのキー: `uuid`、`parent_message_uuid`、`sender`（`human` / `assistant`）、`content[]`、
`attachments[]`、`files[]`、`stop_reason`。`text` は空文字列だったので使わない。

- `current_leaf_message_uuid` から `parent_message_uuid` をたどり、見つからない親に着いたら止めて
  反転する（根の親は `00000000-0000-4000-8000-000000000000` だった）。ChatGPT 版と同じく、画面に出ている分岐だけを出す。
  `current_leaf_message_uuid` が無いか、会話に無い ID なら、`chat_messages[]` のうち `uuid` を持つ
  最後のメッセージからたどる。
- `content[]` のブロックの種類は `text`、`thinking`、`tool_use`、`tool_result` の 4 つだった。

| ブロック                        | 扱い                                                             |
| ------------------------------- | ---------------------------------------------------------------- |
| `text`                          | 本文。複数あれば空行で連結する                                   |
| `thinking`                      | 出力しない（`thinking` は空で、要約 `summaries[]` だけがあった） |
| `tool_use` / `tool_result`      | 出力しない。ただし下の 2 つは画面に出る UI なので出力する        |
| `tool_use` `ask_user_input_v0`  | 選択肢 UI。4.2 節                                                |
| `tool_use` `message_compose_v1` | メッセージの下書きカード。4.3 節                                 |

- 出力しないツールには、Web 検索・取得、`bash_tool`、`view`、メモリ、MCP などがあった。
  ツールで作ったファイルも出力しない（中身は会話 JSON に含まれない）。
- ユーザー側の添付は 2 種類あった。
  - `attachments[]`: 長文の貼り付け。`extracted_content` に本文がある（最大 8508 文字、
    `file_name` は空、`file_type` は `txt`）。4.4 節。
  - `files[]`: アップロードしたファイル（`file_kind` は `blob` / `image`、`file_name` あり）。
    中身は含まれないので `*[file: <file_name>]*` にする。

## 4. 出力

````
---
title: "<name>"
conversation_id: <uuid>
current_model: <model>
created: <created_at を ISO 8601 (UTC) にしたもの>
exported: <ISO 8601>
url: https://claude.ai/chat/<uuid>
---

## User

```markdown
...
```

## Claude

```markdown
... [1] ... [2][3]
```

Sources:
1. [<title>](<url>)
2. [<title>](<url>)
3. <url>
````

- 本文の囲みは他の 2 つと同じ規則（Gemini 版 4.1 節）。
- API がモデルを持つのは会話の `model` だけで、メッセージごとには無かった。これは会話の現在の
  モデルで、途中で切り替えた場合は古い回答のモデルと合わない。そのため見出しには入れず、
  front matter に `current_model` として置く。英数字・`.`・`-`・`_` 以外を含むときは title と同じく
  引用符で囲む。
- `stop_reason` が `end_turn` 以外（`user_canceled`、`refusal` があった）の回答は、見出しを
  `## Claude (stopped: <stop_reason>)` にする。途中で止めた回答だと分かるようにするため。

### 4.1 引用

- `text` ブロックの `citations[]` に、`start_index`、`end_index`、`url`、`title` があった
  （`origin_tool_name` は `web_search`）。本文には印が無く、画面では段落末にチップが出る
  （`citations_grouping_mode: "paragraph_end"`）。
- 位置は、その `text` ブロックの本文に対するもので、範囲は引用元に基づく文そのものだった
  （`end_index` は文末の `。` の直後）。範囲は重なることがある（同じ文に 2 つの出典など）。
- 回答ごとに、出典の URL に初出順（`citations[]` の並び順）で番号を振り、本文の `end_index` の位置に `[n]` を入れる。
  同じ位置に複数あれば `[2][3]` と並べ、同じ番号は 1 回だけにする。位置が本文の長さを超える
  引用は印を入れず、一覧にだけ載せる。位置がサロゲートペア（絵文字など）の間に当たる引用も同様に
  印を入れない（位置の単位が未確認のため、7 節）。
- 囲みの外に `Sources:` として番号付きで一覧を付ける。`[<title>](<url>)`、タイトルが無ければ URL
  だけ。URL に括弧や空白を含むときは、リンク先を `<…>` で囲む（`)` でリンク先が切れないように）。
- 画面のチップは段落末にまとめて出る（`citations_grouping_mode: "paragraph_end"`）が、出力では
  文末に入れる。どの文の出典かを残すため。

### 4.2 選択肢 UI（`ask_user_input_v0`）

- `input.questions[]` に `question` と `options[]`（文字列）があった。
- 回答の本文の、そのツールの位置に次の形で入れる（囲みの中）。

  ```
  *[choices]*
  - <question>
    - <option>
    - <option>
  ```
- 選んだ答えは、次のユーザー発言の本文として `Q: <question>\nA: <option>` の形で送られていた。
  `tool_result` には質問と選択肢がそのまま入っていただけ。ユーザー発言はそのまま出すので、
  見出しは `## User` のままにする。
- 選択肢 UI だけを出した回答には `text` ブロックが無かった。この場合も `*[choices]*` があるので
  回答として出力する。

### 4.3 メッセージの下書き（`message_compose_v1`）

- `input.variants[]` に `label`、`subject`（無いこともある）、`body` があった。
- 成果物なので、回答の本文のその位置に次の形で入れる（囲みの中）。

  ```
  *[draft: <label>]*
  Subject: <subject>

  <body>
  ```
- `subject` が無い下書きは、`Subject:` の行とその後の空行を省く。

### 4.4 貼り付けた長文（`attachments[]`）

- ユーザー発言の本文の後に、`*[pasted text]*` の行に続けて `extracted_content` をそのまま入れる
  （囲みの中）。引き継ぎ先にとっては会話の一部なので省かない。
- `files[]` は `*[file: <file_name>]*` だけ。

## 5. テスト

- 他の 2 つと同じく、合成 fixture で純粋関数（分岐の選択、ブロックの変換、引用、組み立て）を
  テストする。

## 6. 見送ったもの

- ツール呼び出しの経過（何を検索したか等）。画面では折りたたまれており、引き継ぎには不要と判断。

## 7. 未確認の点

- 引用の位置の単位（UTF-16 か code point か）。確かめた範囲は BMP の文字だけだった。絵文字など
  BMP 外の文字が前にあると、印の位置がずれうる（ペアの間に当たる場合だけは印を省く）。
- 1 つの回答に `text` ブロックが複数あるとき、空行で連結して正しいか（17 件では、メッセージ
  236 件に対して `text` ブロックが 235 個で、ほぼ 1 つずつだった）。
- `current_leaf_message_uuid` が、画面で分岐を切り替えたときに追従するか。
- Firefox + Violentmonkey からの取得（ページの `fetch` 経由）。
- sandbox の `document.cookie` から `lastActiveOrg` が読めるか（HttpOnly なら読めない）。読めない
  ときは `/api/organizations` の先頭を使うので、複数の組織に属するアカウントでは別の組織を選んで
  取得に失敗しうる。
- Artifacts、ウィジェット（`show_widget`）、画像生成を含む会話。17 件には無かった。
- Projects 内の会話の URL 形式。
