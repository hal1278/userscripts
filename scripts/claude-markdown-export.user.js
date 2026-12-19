// ==UserScript==
// @name         Claude Markdown Handoff
// @namespace    https://github.com/hal1278/userscripts
// @version      0.1.0
// @description  Copy the claude.ai conversation shown on screen (current branch only) as Markdown.
// @author       hal1278
// @license      MIT
// @match        https://claude.ai/*
// @noframes
// @grant        GM_registerMenuCommand
// @grant        GM_setClipboard
// @grant        GM_notification
// @grant        unsafeWindow
// @updateURL    https://raw.githubusercontent.com/hal1278/userscripts/main/scripts/claude-markdown-export.user.js
// @downloadURL  https://raw.githubusercontent.com/hal1278/userscripts/main/scripts/claude-markdown-export.user.js
// ==/UserScript==

(() => {
  const SCRIPT_NAME = "Claude Markdown Handoff";
  const ORIGIN = "https://claude.ai";
  const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
  const CONVERSATION_PATH = new RegExp(`/chat/(${UUID})(?:/|$)`, "i");
  const ORG_COOKIE = new RegExp(`(?:^|;\\s*)lastActiveOrg=(${UUID})(?:;|$)`, "i");
  const YAML_ESCAPES = {
    "\\": "\\\\",
    '"': '\\"',
    "\n": "\\n",
    "\r": "\\r",
    "\t": "\\t",
  };

  // ---------------------------------------------------------------------
  // Pure functions (no I/O, no globals). Exported for tests; see bottom.
  // The API is unofficial, so unexpected shapes are skipped rather than
  // treated as errors (see docs/claude-markdown-export.md).
  // ---------------------------------------------------------------------

  /** Returns the conversation UUID in `pathname`, or null if there is none. */
  function extractConversationId(pathname) {
    const match = CONVERSATION_PATH.exec(pathname);
    return match ? match[1] : null;
  }

  /** Returns the organization UUID in the `lastActiveOrg` cookie, or null. */
  function orgIdFromCookie(cookie) {
    const match = ORG_COOKIE.exec(String(cookie ?? ""));
    return match ? match[1] : null;
  }

  /**
   * Walks from `current_leaf_message_uuid` up through `parent_message_uuid`
   * until a parent that is not in the conversation (the root's parent is a
   * zero UUID), and returns the messages in root-to-leaf order. Other
   * branches are ignored. Without a known leaf, the last message is used.
   */
  function buildLinearPath(conversation) {
    const messages = Array.isArray(conversation?.chat_messages)
      ? conversation.chat_messages.filter((m) => m !== null && typeof m === "object")
      : [];
    const byId = new Map(
      messages.filter((m) => typeof m.uuid === "string").map((m) => [m.uuid, m]),
    );
    let id = conversation?.current_leaf_message_uuid;
    if (!byId.has(id)) id = messages.findLast((m) => byId.has(m.uuid))?.uuid;
    const path = [];
    const visited = new Set();
    while (byId.has(id) && !visited.has(id)) {
      visited.add(id);
      const message = byId.get(id);
      path.push(message);
      id = message.parent_message_uuid;
    }
    return path.reverse();
  }

  /** URL and title of a citation, or null without a URL. */
  function citationSource(citation) {
    const url = citation?.url ?? citation?.sources?.[0]?.url;
    if (typeof url !== "string" || url === "") return null;
    const title = citation.title ?? citation.sources?.[0]?.title;
    return { url, title: typeof title === "string" ? title : "" };
  }

  /**
   * Inserts `[n]` markers at each citation's `end_index` in `text`. `sources`
   * maps URL to `{ number, title }` and is filled in first-seen order, so one
   * map numbers all citations of a response. Citations whose end lies outside
   * the text are only numbered (they still appear in the source list).
   */
  function insertCitations(text, citations, sources) {
    const markers = new Map();
    for (const citation of Array.isArray(citations) ? citations : []) {
      const source = citationSource(citation);
      if (source === null) continue;
      if (!sources.has(source.url)) {
        sources.set(source.url, { number: sources.size + 1, title: source.title });
      } else if (sources.get(source.url).title === "") {
        sources.get(source.url).title = source.title;
      }
      const end = citation.end_index;
      if (!Number.isInteger(end) || end < 0 || end > text.length) continue;
      // The unit of end_index (UTF-16 or code points) is unconfirmed; never
      // split a surrogate pair, so the text survives either way.
      if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? "") && /[\uDC00-\uDFFF]/.test(text[end] ?? "")) {
        continue;
      }
      const numbers = markers.get(end) ?? [];
      const number = sources.get(source.url).number;
      if (!numbers.includes(number)) numbers.push(number);
      markers.set(end, numbers);
    }
    let result = text;
    for (const end of [...markers.keys()].sort((a, b) => b - a)) {
      const marks = markers
        .get(end)
        .sort((a, b) => a - b)
        .map((n) => `[${n}]`)
        .join("");
      result = result.slice(0, end) + marks + result.slice(end);
    }
    return result;
  }

  /** `*[choices]*` block for an `ask_user_input` call, or null. */
  function choicesText(input) {
    const lines = [];
    for (const question of Array.isArray(input?.questions) ? input.questions : []) {
      if (typeof question?.question !== "string") continue;
      lines.push(`- ${question.question}`);
      for (const option of Array.isArray(question.options) ? question.options : []) {
        if (typeof option === "string") lines.push(`  - ${option}`);
      }
    }
    return lines.length > 0 ? `*[choices]*\n${lines.join("\n")}` : null;
  }

  /** `*[draft: …]*` blocks for a `message_compose` call, or null. */
  function draftText(input) {
    const drafts = [];
    for (const variant of Array.isArray(input?.variants) ? input.variants : []) {
      if (typeof variant?.body !== "string") continue;
      const label = typeof variant.label === "string" && variant.label ? `: ${variant.label}` : "";
      const subject =
        typeof variant.subject === "string" && variant.subject
          ? `Subject: ${variant.subject}\n\n`
          : "";
      drafts.push(`*[draft${label}]*\n${subject}${variant.body}`);
    }
    return drafts.length > 0 ? drafts.join("\n\n") : null;
  }

  /**
   * Text of one content block: text with citation markers, or the UI shown
   * for a choice or draft tool. Everything else (thinking, other tools,
   * tool results) gives null.
   */
  function blockToText(block, sources) {
    if (block?.type === "text" && typeof block.text === "string") {
      if (block.text.trim() === "") return null;
      return insertCitations(block.text, block.citations, sources);
    }
    if (block?.type === "tool_use" && typeof block.name === "string") {
      if (block.name.startsWith("ask_user_input")) return choicesText(block.input);
      if (block.name.startsWith("message_compose")) return draftText(block.input);
    }
    return null;
  }

  /**
   * Wraps a message body in a `markdown` code fence longer than any backtick
   * run inside it, so headings and code blocks in the body stay inside.
   */
  function fenceBody(text) {
    const longest = (text.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0);
    const marks = "`".repeat(Math.max(3, longest + 1));
    return `${marks}markdown\n${text.replace(/\n+$/, "")}\n${marks}`;
  }

  /** Converts one message to a Markdown section, or null when it has nothing to show. */
  function messageToSection(message) {
    const sender = message?.sender;
    if (sender !== "human" && sender !== "assistant") return null;
    const sources = new Map();
    const parts = (Array.isArray(message.content) ? message.content : [])
      .map((block) => blockToText(block, sources))
      .filter((text) => typeof text === "string" && text.trim() !== "");
    for (const attachment of Array.isArray(message.attachments) ? message.attachments : []) {
      const text = attachment?.extracted_content;
      if (typeof text === "string" && text.trim() !== "") parts.push(`*[pasted text]*\n${text}`);
    }
    for (const file of Array.isArray(message.files) ? message.files : []) {
      if (file === null || typeof file !== "object") continue;
      const name = typeof file?.file_name === "string" && file.file_name ? file.file_name : "file";
      parts.push(`*[file: ${name}]*`);
    }
    if (parts.length === 0) return null;
    const body = fenceBody(parts.join("\n\n"));

    if (sender === "human") return `## User\n\n${body}`;
    const stop = message.stop_reason;
    const heading =
      typeof stop === "string" && stop !== "" && stop !== "end_turn"
        ? `## Claude (stopped: ${stop})`
        : "## Claude";
    const list = [...sources].map(([url, { number, title }]) => {
      const label = title
        .trim()
        .replace(/\s+/g, " ")
        .replace(/[\\[\]]/g, "\\$&");
      // Angle brackets keep a URL with parentheses or spaces whole as a link target.
      const target = /[\s()]/.test(url) ? `<${url}>` : url;
      return `${number}. ${label ? `[${label}](${target})` : url}`;
    });
    const sourceList = list.length > 0 ? `\n\nSources:\n${list.join("\n")}` : "";
    return `${heading}\n\n${body}${sourceList}`;
  }

  /** Quotes `value` as a YAML double-quoted scalar. */
  function yamlQuote(value) {
    let quoted = "";
    for (const ch of value) {
      const code = ch.codePointAt(0);
      if (Object.hasOwn(YAML_ESCAPES, ch)) {
        quoted += YAML_ESCAPES[ch];
      } else if (
        code < 0x20 ||
        (code >= 0x7f && code <= 0x9f) ||
        code === 0x2028 ||
        code === 0x2029
      ) {
        quoted += `\\u${code.toString(16).padStart(4, "0")}`;
      } else {
        quoted += ch;
      }
    }
    return `"${quoted}"`;
  }

  /** Builds the whole Markdown document for a conversation JSON. */
  function buildMarkdown(conversation, conversationId, exportedAt) {
    const sections = buildLinearPath(conversation)
      .map(messageToSection)
      .filter((section) => section !== null);
    if (sections.length === 0) {
      throw new Error("conversation has no user or Claude messages");
    }

    const title = typeof conversation.name === "string" ? conversation.name : "";
    const model = conversation.model;
    const created = new Date(conversation.created_at ?? Number.NaN);
    const frontMatter = [
      "---",
      `title: ${yamlQuote(title)}`,
      `conversation_id: ${conversationId}`,
      typeof model === "string" && model
        ? `current_model: ${/^[\w.-]+$/.test(model) ? model : yamlQuote(model)}`
        : null,
      Number.isNaN(created.getTime()) ? null : `created: ${created.toISOString()}`,
      `exported: ${exportedAt.toISOString()}`,
      `url: ${ORIGIN}/chat/${conversationId}`,
      "---",
    ]
      .filter((line) => line !== null)
      .join("\n");

    return `${[frontMatter, ...sections].join("\n\n")}\n`;
  }

  // ---------------------------------------------------------------------
  // Side effects: network, clipboard, notifications.
  // ---------------------------------------------------------------------

  /** The page's own window (in Firefox, `unsafeWindow` from the sandbox). */
  function pageWindow() {
    return typeof unsafeWindow === "undefined" ? window : unsafeWindow;
  }

  async function fetchJson(path, stage) {
    const init = {
      credentials: "include",
      cache: "no-store",
      headers: { Accept: "application/json" },
    };
    // Sent with the page's fetch, the path checked from the page's console
    // (see the Gemini script for why the sandbox's own fetch is avoided).
    const page = pageWindow();
    const pageInit = typeof cloneInto === "function" ? cloneInto(init, page) : init;
    let response;
    try {
      response = await page.fetch(`${ORIGIN}${path}`, pageInit);
    } catch (error) {
      throw new Error(`${stage} request failed: network error (${error.message})`);
    }
    if (!response.ok) throw new Error(`${stage} request failed: HTTP ${response.status}`);
    try {
      // Re-parse in the sandbox so the result is a plain sandbox object.
      return JSON.parse(await response.text());
    } catch {
      throw new Error(`${stage} request failed: HTTP ${response.status} but body is not JSON`);
    }
  }

  async function fetchConversation(conversationId) {
    let orgId = orgIdFromCookie(document.cookie);
    if (orgId === null) {
      const orgs = await fetchJson("/api/organizations", "org");
      orgId = Array.isArray(orgs) && typeof orgs[0]?.uuid === "string" ? orgs[0].uuid : null;
      if (orgId === null) throw new Error("org request returned no organization (logged out?)");
    }
    return fetchJson(
      `/api/organizations/${orgId}/chat_conversations/${conversationId}` +
        "?tree=True&rendering_mode=messages&render_all_tools=true",
      "conversation",
    );
  }

  function notify(text) {
    GM_notification({ title: SCRIPT_NAME, text });
  }

  async function copyConversationAsMarkdown() {
    const conversationId = extractConversationId(location.pathname);
    if (conversationId === null) {
      notify("Failed: no conversation ID in this URL (expected /chat/<uuid>)");
      return;
    }
    try {
      const conversation = await fetchConversation(conversationId);
      let markdown;
      try {
        markdown = buildMarkdown(conversation, conversationId, new Date());
      } catch (error) {
        throw new Error(`unexpected API response: ${error.message}`);
      }
      try {
        await GM_setClipboard(markdown, "text/plain");
      } catch (error) {
        throw new Error(`clipboard write failed: ${error.message}`);
      }
      notify(`Copied as Markdown (${markdown.length} characters)`);
    } catch (error) {
      console.error(`[${SCRIPT_NAME}]`, error.message);
      notify(`Failed: ${error.message}`);
    }
  }

  // ---------------------------------------------------------------------
  // Entry point. In the userscript manager the GM_* API exists and the menu
  // command is registered; under Node (tests) the pure functions are exported.
  // ---------------------------------------------------------------------

  if (typeof GM_registerMenuCommand === "function") {
    GM_registerMenuCommand("Copy conversation as Markdown", copyConversationAsMarkdown);
  } else if (typeof module === "object" && module !== null && module.exports) {
    module.exports = {
      extractConversationId,
      orgIdFromCookie,
      buildLinearPath,
      citationSource,
      insertCitations,
      choicesText,
      draftText,
      blockToText,
      fenceBody,
      messageToSection,
      yamlQuote,
      buildMarkdown,
    };
  }
})();
