# userscripts

Userscripts by hal1278, tested with Firefox + [Violentmonkey](https://violentmonkey.github.io/).

## Scripts

### ChatGPT Markdown Handoff

[`scripts/chatgpt-markdown-export.user.js`](scripts/chatgpt-markdown-export.user.js)
· [Specification (Japanese)](docs/chatgpt-markdown-export.md)

Copies the ChatGPT conversation that is open in the current tab to the clipboard as Markdown.
Only the branch shown on screen is exported (the path from the root to `current_node`).

- Install: open the [raw file](https://raw.githubusercontent.com/hal1278/userscripts/main/scripts/chatgpt-markdown-export.user.js) with Violentmonkey enabled.
- Use: on `https://chatgpt.com/c/<id>` (or a project chat, `/g/g-p-…/c/<id>`), open the Violentmonkey menu and choose **Copy conversation as Markdown**.
- It reads the conversation through the same endpoints the ChatGPT web app uses
  (`/api/auth/session`, then `/backend-api/conversation/<id>`). Nothing is sent anywhere else,
  and it does not read or modify the page DOM.
- Kept: user messages and final assistant messages (`text` / `multimodal_text`).
  Dropped: system, tool, custom-instruction context, reasoning, other non-final output and
  messages hidden from the conversation. Images and other non-text parts become `*[attachment]*`.
- Message text is copied as is, except `<Cite …/>` tags, which become links to their sources, and
  user messages sent from a ChatGPT form, which are headed `## User (form response)`.
- Each message body is wrapped in a `markdown` code fence, longer than any backtick run in the
  body, so headings and code blocks in a message do not mix with the section headings.

Output:

````
---
title: "<title>"
conversation_id: <id>
created: <ISO 8601>
exported: <ISO 8601>
url: https://chatgpt.com/c/<id>
---

## User

```markdown
...
```

## ChatGPT (<model_slug>)

```markdown
...
```
````

The ChatGPT API is unofficial and changes often, so the script is best effort: it skips what it
does not recognise and only fails when nothing useful can be produced. Check the output.

### Gemini Markdown Handoff

[`scripts/gemini-markdown-export.user.js`](scripts/gemini-markdown-export.user.js)
· [Specification (Japanese)](docs/gemini-markdown-export.md)

Copies the Gemini conversation that is open in the current tab to the clipboard as Markdown.

- Install: open the [raw file](https://raw.githubusercontent.com/hal1278/userscripts/main/scripts/gemini-markdown-export.user.js) with Violentmonkey enabled.
- Use: on `https://gemini.google.com/app/<id>`, open the Violentmonkey menu and choose
  **Copy conversation as Markdown**.
- It reads the conversation through the same internal RPC the Gemini web app uses
  (`batchexecute`, `hNvQHb`), with the tokens the page already holds. Nothing is sent anywhere
  else. The title is taken from the tab title; nothing else depends on the page DOM.
- Kept: user messages and the chosen draft of each Gemini response, as the Markdown the API
  returns. Dropped: other drafts and reasoning. Cited sources are listed after each response as
  `Sources:`, outside the fence.
- Message bodies are fenced the same way as in the ChatGPT script.

Output:

````
---
title: "<title>"
conversation_id: c_<id>
created: <ISO 8601>
exported: <ISO 8601>
url: https://gemini.google.com/app/<id>
---

## User

```markdown
...
```

## Gemini (<model>)

```markdown
...
```
````

The RPC returns positional arrays without keys and is not documented, so this script is more
fragile than the ChatGPT one. It reads only a few shallow positions and skips what does not fit.
Check the output.

### Claude Markdown Handoff

[`scripts/claude-markdown-export.user.js`](scripts/claude-markdown-export.user.js)
· [Specification (Japanese)](docs/claude-markdown-export.md)

Copies the claude.ai conversation that is open in the current tab to the clipboard as Markdown.
Only the branch shown on screen is exported (the path from the root to
`current_leaf_message_uuid`).

- Install: open the [raw file](https://raw.githubusercontent.com/hal1278/userscripts/main/scripts/claude-markdown-export.user.js) with Violentmonkey enabled.
- Use: on `https://claude.ai/chat/<uuid>`, open the Violentmonkey menu and choose
  **Copy conversation as Markdown**.
- It reads the conversation through the same endpoint the claude.ai web app uses
  (`/api/organizations/<org>/chat_conversations/<id>`), with the organization from the
  `lastActiveOrg` cookie. Nothing is sent anywhere else, and it does not read the page DOM.
- Kept: the text of user and Claude messages, choice prompts (`ask_user_input`) as `*[choices]*`,
  message drafts (`message_compose`) as `*[draft: …]*`, and pasted long text as `*[pasted text]*`.
  Dropped: thinking, other tool calls and their results. Uploaded files become `*[file: <name>]*`.
- Web search citations become `[n]` markers at the end of the cited sentence, with a numbered
  `Sources:` list after each response, outside the fence.
- The API has only the conversation's current model, so it goes in the front matter as
  `current_model` instead of in each heading. A response that did not end normally is headed
  `## Claude (stopped: <stop_reason>)`.
- Message bodies are fenced the same way as in the other scripts.

Output:

````
---
title: "<title>"
conversation_id: <uuid>
current_model: <model>
created: <ISO 8601>
exported: <ISO 8601>
url: https://claude.ai/chat/<uuid>
---

## User

```markdown
...
```

## Claude

```markdown
... [1]
```

Sources:
1. [<title>](<url>)
````

The claude.ai API is unofficial, so the script is best effort like the others. Check the output.

## Development

```bash
nix develop
```

```bash
node --test
```

```bash
biome check .
```

Tests use synthetic fixtures only (`tests/fixtures/`); do not commit real conversation data.
Each userscript exports its pure functions through `module.exports` when it is loaded by Node,
and registers its menu command when it runs in a userscript manager.

## License

[MIT](LICENSE)
