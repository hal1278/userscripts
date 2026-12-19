const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const {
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
} = require("../scripts/claude-markdown-export.user.js");

const conversation = require("./fixtures/claude-conversation.json");

const UUID = "00000000-0000-4000-8000-0000000000aa";
const ORG = "00000000-0000-4000-8000-0000000000bb";
const EXPORTED_AT = new Date("2026-01-02T03:04:05.000Z");

// The fixture is shared via the require cache, so mutate copies only.
const clone = (value) => structuredClone(value);

/** Message `n` of the fixture (UUIDs end in a two-digit number). */
const message = (n) =>
  conversation.chat_messages.find((m) => m.uuid.endsWith(String(n).padStart(12, "0")));

/** A message body as the script fences it (no backtick run of 3+ inside). */
const fenced = (text) => `\`\`\`markdown\n${text}\n\`\`\``;

const citedText = "Option A is faster.[1][2] Option B is cheaper.[1] Both are synthetic.[3]";
const sourcesList = [
  "Sources:",
  "1. [Page A](https://example.com/a)",
  "2. [Page B](https://example.org/b)",
  "3. https://example.net/c",
  "4. [Page D](https://example.net/d)",
].join("\n");
const choices = "*[choices]*\n- Which option?\n  - Option A\n  - Option B";
const drafts =
  "*[draft: Formal]*\nSubject: Option B\n\nDear team,\n\nWe chose Option B.\n\n" +
  "*[draft: Casual]*\nHey, going with B.";
const snippet = 'Here is a snippet:\n\n```js\nconsole.log("B");\n```';
const userWithAttachments =
  "Please review the pasted notes.\n\n*[pasted text]*\nNote line 1\nNote line 2\n\n" +
  "*[file: synthetic-report.pdf]*\n\n*[file: diagram.png]*";

describe("extractConversationId", () => {
  it("reads /chat/<uuid>", () => {
    assert.equal(extractConversationId(`/chat/${UUID}`), UUID);
  });

  it("accepts a trailing slash", () => {
    assert.equal(extractConversationId(`/chat/${UUID}/`), UUID);
  });

  it("returns null without a conversation", () => {
    for (const pathname of [
      "/",
      "/new",
      "/recents",
      "/chat/",
      `/project/${UUID}`,
      `/share/${UUID}`,
      "/chat/not-a-uuid",
      `/chat/${UUID}extra`,
    ]) {
      assert.equal(extractConversationId(pathname), null, pathname);
    }
  });
});

describe("orgIdFromCookie", () => {
  it("reads lastActiveOrg among other cookies", () => {
    assert.equal(orgIdFromCookie(`a=1; lastActiveOrg=${ORG}; b=2`), ORG);
    assert.equal(orgIdFromCookie(`lastActiveOrg=${ORG}`), ORG);
  });

  it("returns null without the cookie", () => {
    assert.equal(orgIdFromCookie("a=1; b=2"), null);
    assert.equal(orgIdFromCookie(`xlastActiveOrg=${ORG}`), null);
    assert.equal(orgIdFromCookie(""), null);
    assert.equal(orgIdFromCookie(undefined), null);
  });
});

describe("buildLinearPath", () => {
  const ids = (path) => path.map((m) => Number(m.uuid.slice(-2)));

  it("follows the current leaf only, from root to leaf", () => {
    assert.deepEqual(ids(buildLinearPath(conversation)), [1, 2, 5, 6, 7, 8, 9, 10]);
  });

  it("falls back to the last message without a known leaf", () => {
    const noLeaf = clone(conversation);
    delete noLeaf.current_leaf_message_uuid;
    noLeaf.chat_messages = noLeaf.chat_messages.slice(0, 4);
    assert.deepEqual(ids(buildLinearPath(noLeaf)), [1, 2, 3, 4]);

    const unknownLeaf = clone(noLeaf);
    unknownLeaf.current_leaf_message_uuid = "00000000-0000-4000-8000-0000000000ff";
    assert.deepEqual(ids(buildLinearPath(unknownLeaf)), [1, 2, 3, 4]);
  });

  it("stops at a cycle", () => {
    const cyclic = {
      current_leaf_message_uuid: "a",
      chat_messages: [
        { uuid: "a", parent_message_uuid: "b" },
        { uuid: "b", parent_message_uuid: "a" },
      ],
    };
    assert.deepEqual(
      buildLinearPath(cyclic).map((m) => m.uuid),
      ["b", "a"],
    );
  });

  it("falls back to the last message with a uuid", () => {
    const path = buildLinearPath({
      chat_messages: [{ uuid: "a" }, { uuid: "b", parent_message_uuid: "a" }, {}],
    });
    assert.deepEqual(
      path.map((m) => m.uuid),
      ["a", "b"],
    );
  });

  it("ignores messages without a string uuid", () => {
    const path = buildLinearPath({
      current_leaf_message_uuid: "b",
      chat_messages: [{ sender: "human" }, { uuid: "b" }],
    });
    assert.deepEqual(
      path.map((m) => m.uuid),
      ["b"],
    );
  });

  it("returns nothing for unexpected shapes", () => {
    assert.deepEqual(buildLinearPath({}), []);
    assert.deepEqual(buildLinearPath(null), []);
    assert.deepEqual(buildLinearPath({ chat_messages: [null, "x"] }), []);
  });
});

describe("citationSource", () => {
  it("returns URL and title", () => {
    assert.deepEqual(citationSource({ url: "https://example.com/a", title: "Page A" }), {
      url: "https://example.com/a",
      title: "Page A",
    });
  });

  it("uses an empty title when there is none", () => {
    assert.deepEqual(citationSource({ url: "https://example.net/c" }), {
      url: "https://example.net/c",
      title: "",
    });
  });

  it("returns null without a URL", () => {
    assert.equal(citationSource({ title: "No URL" }), null);
    assert.equal(citationSource({ url: "" }), null);
    assert.equal(citationSource(null), null);
  });
});

describe("insertCitations", () => {
  const cite = (url, end) => ({ url, title: url.slice(-1), start_index: 0, end_index: end });

  it("puts markers at end_index, several at one position in order", () => {
    const sources = new Map();
    const citations = message(2).content.at(-1).citations;
    const text = message(2).content.at(-1).text;
    assert.equal(insertCitations(text, citations, sources), citedText);
    assert.deepEqual(
      [...sources].map(([url, { number }]) => [number, url]),
      [
        [1, "https://example.com/a"],
        [2, "https://example.org/b"],
        [3, "https://example.net/c"],
        [4, "https://example.net/d"],
      ],
    );
  });

  it("puts the same number at one position only once", () => {
    const text = "One. Two.";
    const citations = [cite("https://example.com/a", 4), cite("https://example.com/a", 4)];
    assert.equal(insertCitations(text, citations, new Map()), "One.[1] Two.");
  });

  it("numbers but does not mark citations outside the text", () => {
    const sources = new Map();
    const citations = [
      cite("https://example.com/a", 99),
      cite("https://example.com/b", -1),
      cite("https://example.com/c", 9),
    ];
    assert.equal(insertCitations("One. Two.", citations, sources), "One. Two.[3]");
    assert.equal(sources.size, 3);
  });

  it("continues numbering across text blocks of one response", () => {
    const sources = new Map();
    insertCitations("A.", [cite("https://example.com/a", 2)], sources);
    assert.equal(
      insertCitations(
        "B. A.",
        [cite("https://example.com/b", 2), cite("https://example.com/a", 5)],
        sources,
      ),
      "B.[2] A.[1]",
    );
  });

  it("does not split a surrogate pair", () => {
    const sources = new Map();
    const citations = [cite("https://example.com/a", 1), cite("https://example.com/b", 3)];
    assert.equal(insertCitations("😀x", citations, sources), "😀x[2]");
    assert.equal(sources.size, 2);
  });

  it("sorts numbers at one position", () => {
    const citations = [
      cite("https://example.com/a", 2),
      cite("https://example.com/b", 5),
      cite("https://example.com/a", 5),
    ];
    assert.equal(insertCitations("A. B.", citations, new Map()), "A.[1] B.[1][2]");
  });

  it("takes the title from a later citation when the first has none", () => {
    const sources = new Map();
    const citations = [
      { url: "https://example.com/a", end_index: 2 },
      { url: "https://example.com/a", title: "Later", end_index: 2 },
    ];
    insertCitations("A.", citations, sources);
    assert.equal(sources.get("https://example.com/a").title, "Later");
  });

  it("skips citations without a URL and tolerates no citations", () => {
    assert.equal(insertCitations("A.", [{ end_index: 2 }], new Map()), "A.");
    assert.equal(insertCitations("A.", undefined, new Map()), "A.");
  });
});

describe("choicesText", () => {
  it("lists questions and options", () => {
    assert.equal(choicesText(message(6).content[1].input), choices);
  });

  it("returns null without questions", () => {
    assert.equal(choicesText({}), null);
    assert.equal(choicesText({ questions: [{ options: ["x"] }] }), null);
  });
});

describe("draftText", () => {
  it("shows each variant, with Subject only when there is one", () => {
    assert.equal(draftText(message(8).content[1].input), drafts);
  });

  it("leaves out an empty subject", () => {
    assert.equal(
      draftText({ variants: [{ label: "L", subject: "", body: "Body" }] }),
      "*[draft: L]*\nBody",
    );
  });

  it("returns null without variants", () => {
    assert.equal(draftText({}), null);
    assert.equal(draftText({ variants: [{ label: "No body" }] }), null);
  });
});

describe("blockToText", () => {
  it("drops thinking, other tools and tool results", () => {
    const [thinking, search, result] = message(2).content;
    for (const block of [thinking, search, result, message(6).content[2], null, "x"]) {
      assert.equal(blockToText(block, new Map()), null);
    }
  });

  it("converts text, choices and drafts", () => {
    assert.equal(blockToText({ type: "text", text: "Hi" }, new Map()), "Hi");
    assert.equal(blockToText(message(6).content[1], new Map()), choices);
    assert.equal(blockToText(message(8).content[1], new Map()), drafts);
  });
});

describe("fenceBody", () => {
  it("uses three backticks when the body has no code block", () => {
    assert.equal(fenceBody("Text with `inline` code"), "```markdown\nText with `inline` code\n```");
  });

  it("makes the fence longer than any backtick run inside", () => {
    const body = "## Heading\n\n```c\nint x;\n```\n\n````\nnested\n````";
    assert.equal(fenceBody(body), `\`\`\`\`\`markdown\n${body}\n\`\`\`\`\``);
  });

  it("drops trailing newlines only", () => {
    assert.equal(fenceBody("\n  indented\n\n"), "```markdown\n\n  indented\n```");
  });
});

describe("messageToSection", () => {
  it("appends pasted text and files to a user message", () => {
    assert.equal(messageToSection(message(1)), `## User\n\n${fenced(userWithAttachments)}`);
  });

  it("keeps cited text, drops thinking and search, lists sources outside the fence", () => {
    assert.equal(
      messageToSection(message(2)),
      `## Claude\n\n${fenced(citedText)}\n\n${sourcesList}`,
    );
  });

  it("outputs a response that only shows choices", () => {
    assert.equal(messageToSection(message(6)), `## Claude\n\n${fenced(choices)}`);
  });

  it("keeps the answer to choices as a plain user message", () => {
    assert.equal(
      messageToSection(message(7)),
      `## User\n\n${fenced("Q: Which option?\nA: Option B")}`,
    );
  });

  it("joins blocks with a blank line and lengthens the fence for code", () => {
    const body = `${snippet}\n\n${drafts}\n\nLet me know if you want changes.`;
    assert.equal(messageToSection(message(8)), `## Claude\n\n\`\`\`\`markdown\n${body}\n\`\`\`\``);
  });

  it("marks a stopped response", () => {
    assert.equal(
      messageToSection(message(10)),
      `## Claude (stopped: user_canceled)\n\n${fenced("The essay begins")}`,
    );
  });

  it("uses a plain heading without stop_reason", () => {
    const noStop = clone(message(10));
    delete noStop.stop_reason;
    assert.equal(messageToSection(noStop), `## Claude\n\n${fenced("The essay begins")}`);
  });

  it("escapes brackets and backslashes in source titles", () => {
    const m = {
      sender: "assistant",
      content: [
        {
          type: "text",
          text: "A.",
          citations: [{ url: "https://example.com/a", title: "[x] C:\\dir\\", end_index: 2 }],
        },
      ],
    };
    assert.equal(
      messageToSection(m),
      `## Claude\n\n${fenced("A.[1]")}\n\nSources:\n1. [\\[x\\] C:\\\\dir\\\\](https://example.com/a)`,
    );
  });

  it("wraps a source URL with parentheses in angle brackets", () => {
    const m = {
      sender: "assistant",
      content: [
        {
          type: "text",
          text: "A.",
          citations: [{ url: "https://example.org/a)b", title: "Example", end_index: 2 }],
        },
      ],
    };
    assert.match(messageToSection(m), /^1\. \[Example\]\(<https:\/\/example\.org\/a\)b>\)$/m);
  });

  it("skips files that are not objects and empty cited text", () => {
    const m = {
      sender: "human",
      content: [
        { type: "text", text: "", citations: [{ url: "https://example.com/a", end_index: 0 }] },
        { type: "text", text: "Hi" },
      ],
      files: [null, 3, { file_name: "a.png" }],
    };
    assert.equal(messageToSection(m), `## User\n\n${fenced("Hi\n\n*[file: a.png]*")}`);
  });

  it("returns null for empty messages and unknown senders", () => {
    const thinkingOnly = clone(message(2));
    thinkingOnly.content = thinkingOnly.content.slice(0, 3);
    const blank = { sender: "human", content: [{ type: "text", text: "  \n" }] };
    const system = clone(message(1));
    system.sender = "system";
    for (const m of [thinkingOnly, blank, system, { sender: "assistant" }, null]) {
      assert.equal(messageToSection(m), null);
    }
  });
});

describe("yamlQuote", () => {
  it("escapes quotes, backslashes, newlines and control characters", () => {
    const title = 'He said "hi"\nsecond line\\path\ttab\u0007bell end';
    const quoted = yamlQuote(title);
    assert.equal(quoted, '"He said \\"hi\\"\\nsecond line\\\\path\\ttab\\u0007bell\\u2028end"');
    assert.equal(JSON.parse(quoted), title);
  });

  it("leaves non-ASCII text as is", () => {
    assert.equal(yamlQuote("研究方針の議論"), '"研究方針の議論"');
  });
});

describe("buildMarkdown", () => {
  it("assembles front matter and the current branch", () => {
    assert.equal(
      buildMarkdown(conversation, UUID, EXPORTED_AT),
      [
        "---",
        'title: "A \\"synthetic\\" chat"',
        `conversation_id: ${UUID}`,
        "current_model: claude-synthetic-1",
        "created: 2025-01-01T00:00:00.000Z",
        "exported: 2026-01-02T03:04:05.000Z",
        `url: https://claude.ai/chat/${UUID}`,
        "---",
        "",
        `## User\n\n${fenced(userWithAttachments)}`,
        "",
        `## Claude\n\n${fenced(citedText)}\n\n${sourcesList}`,
        "",
        `## User\n\n${fenced("Ask me which option I prefer.")}`,
        "",
        `## Claude\n\n${fenced(choices)}`,
        "",
        `## User\n\n${fenced("Q: Which option?\nA: Option B")}`,
        "",
        "## Claude",
        "",
        "````markdown",
        `${snippet}\n\n${drafts}\n\nLet me know if you want changes.`,
        "````",
        "",
        `## User\n\n${fenced("Now write a long essay.")}`,
        "",
        `## Claude (stopped: user_canceled)\n\n${fenced("The essay begins")}`,
        "",
      ].join("\n"),
    );
  });

  it("leaves out excluded branches, thinking and tool calls", () => {
    const markdown = buildMarkdown(conversation, UUID, EXPORTED_AT);
    for (const hidden of ["EXCLUDED", "THINKING", "WEB SEARCH", "TOOL RESULT"]) {
      assert.ok(!markdown.includes(hidden), `${hidden} should be excluded`);
    }
  });

  it("quotes current_model only when it is not a plain id", () => {
    const odd = clone(conversation);
    odd.model = "a: b";
    assert.match(buildMarkdown(odd, UUID, EXPORTED_AT), /^current_model: "a: b"$/m);
  });

  it("omits created and current_model when missing", () => {
    const bare = clone(conversation);
    delete bare.name;
    delete bare.model;
    delete bare.created_at;
    const markdown = buildMarkdown(bare, UUID, EXPORTED_AT);
    assert.ok(markdown.startsWith(`---\ntitle: ""\nconversation_id: ${UUID}\nexported: `));
    assert.doesNotMatch(markdown, /^(created|current_model):/m);
  });

  it("fails when nothing can be output", () => {
    assert.throws(
      () => buildMarkdown({ chat_messages: [] }, UUID, EXPORTED_AT),
      /no user or Claude messages/,
    );
    const thinkingOnly = clone(message(2));
    thinkingOnly.content = thinkingOnly.content.slice(0, 3);
    assert.throws(
      () => buildMarkdown({ chat_messages: [thinkingOnly] }, UUID, EXPORTED_AT),
      /no user or Claude/,
    );
  });
});
