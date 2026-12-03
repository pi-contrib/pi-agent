import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildContextContent,
  buildContextPreamble,
  ContextTracker,
  formatContextLine,
  isSlashCommandTask,
  truncateForLlm,
  withContext,
} from "../dist/index.js";

test("buildContextPreamble formats recent messages, excludes own tool/customType, and redacts secrets", () => {
  const messages = [
    {
      role: "user",
      content: "Inspect auth with key sk-ant-secret1234567890",
      timestamp: 10,
    },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Checking now." },
        { type: "toolCall", name: "read", arguments: { path: "src/auth.ts" } },
        { type: "toolCall", name: "myagent", arguments: { task: "skip me" } },
      ],
      timestamp: 20,
    },
    {
      role: "toolResult",
      toolName: "myagent",
      content: "skip result",
      timestamp: 25,
    },
    {
      role: "toolResult",
      toolName: "read",
      content: "Bearer token_abcdef12345",
      timestamp: 30,
    },
    {
      role: "custom",
      customType: "myagent-delegation",
      content: "skip custom",
      timestamp: 35,
    },
    {
      role: "custom",
      customType: "other-ext",
      content: "Useful note",
      timestamp: 40,
    },
    {
      role: "bashExecution",
      command: "npm test",
      exitCode: 0,
      output: "all good",
      timestamp: 50,
    },
  ];

  const preamble = buildContextPreamble(messages, {
    excludeToolName: "myagent",
    excludeCustomType: "myagent-delegation",
  });

  assert.ok(preamble);
  assert.equal(preamble.messageCount, 5);
  assert.equal(preamble.omittedCount, 0);
  assert.equal(preamble.latestTimestamp, 50);
  assert.match(preamble.text, /<pi_conversation>/);
  assert.match(preamble.text, /sk-ant-<redacted>/);
  assert.match(preamble.text, /Bearer <redacted>/);
  assert.doesNotMatch(preamble.text, /skip me|skip result|skip custom/);
  assert.match(preamble.text, /Useful note/);
  assert.match(preamble.text, /User ran \$ npm test \(exit 0\)/);
});

test("buildContextPreamble respects maxChars budget and sinceTimestamp watermark", () => {
  const messages = [
    { role: "user", content: "A".repeat(400), timestamp: 100 },
    { role: "user", content: "B".repeat(400), timestamp: 200 },
    { role: "user", content: "C".repeat(400), timestamp: 300 },
  ];

  const bounded = buildContextPreamble(messages, { maxChars: 500 });
  assert.ok(bounded);
  assert.equal(bounded.messageCount, 1);
  assert.equal(bounded.omittedCount, 2);
  assert.match(bounded.text, /\[2 earlier messages omitted\]/);
  assert.match(bounded.text, /CCC/);

  const incremental = buildContextPreamble(messages, { sinceTimestamp: 200 });
  assert.ok(incremental);
  assert.equal(incremental.messageCount, 1);
  assert.match(incremental.text, /continues the Pi context/);
  assert.doesNotMatch(incremental.text, /BBB/);
});

test("ContextTracker tracks shared watermarks per active session and resets when inactive", () => {
  let active = true;
  const session = {
    isActive: () => active,
    ensureConnected: async () => {},
    close: async () => {},
  };
  const tracker = new ContextTracker({
    excludeToolName: "codex",
    excludeCustomType: "codex-delegation",
  });
  const ctx = {
    sessionManager: {
      buildSessionProjection: () => ({
        messages: [
          { role: "user", content: "first", timestamp: 10 },
          { role: "user", content: "second", timestamp: 20 },
        ],
      }),
    },
  };

  const first = tracker.prepare(session, ctx, true);
  assert.equal(first?.messageCount, 2);
  tracker.markShared(session, first);

  const noneNew = tracker.prepare(session, ctx, true);
  assert.equal(noneNew, undefined);

  active = false;
  const afterCold = tracker.prepare(session, ctx, true);
  assert.equal(afterCold?.messageCount, 2);
});

test("buildContextContent, withContext, truncateForLlm, and formatContextLine", () => {
  const xml = buildContextContent({
    tagName: "codex_delegation",
    agentName: "Codex",
    task: "Fix tests",
    result: {
      text: "Done.",
      status: "completed",
      model: "gpt-5.4",
      effort: "high",
      readOnly: false,
      steeredNotes: ["keep it small"],
      planFiles: [".agents/plans/2026-12-03-1405-codex-fix-tests.md"],
      diff: { diff: "", files: ["a.ts", "b.ts"], added: 5, removed: 2 },
    },
  });
  assert.match(
    xml,
    /<codex_delegation model="gpt-5\.4" effort="high" status="completed">/,
  );
  assert.match(
    xml,
    /Plan file: \.agents\/plans\/2026-12-03-1405-codex-fix-tests\.md[\s\S]*Response:\nDone\./,
  );
  assert.match(xml, /Steering notes: keep it small/);
  assert.match(xml, /Changed files \(\+5 -2\): a\.ts, b\.ts/);
  assert.match(xml, /Response:\nDone\./);

  assert.equal(withContext("do x", undefined), "do x");
  const samplePreamble = {
    text: "<pi_conversation>hi</pi_conversation>",
    messageCount: 1,
    omittedCount: 0,
  };
  assert.equal(
    withContext("do x", samplePreamble),
    "<pi_conversation>hi</pi_conversation>\n\nTask:\ndo x",
  );
  assert.equal(isSlashCommandTask("/plan add auth"), true);
  assert.equal(isSlashCommandTask("/review-session"), true);
  assert.equal(isSlashCommandTask("/etc/hosts"), false);
  assert.equal(isSlashCommandTask("/src/index.ts check"), false);
  assert.equal(isSlashCommandTask("normal task"), false);
  assert.equal(
    withContext("/plan add auth", samplePreamble),
    "/plan add auth\n\n<pi_conversation>hi</pi_conversation>",
  );
  assert.equal(
    withContext("/review-session", samplePreamble),
    "/review-session\n\n<pi_conversation>hi</pi_conversation>",
  );
  assert.equal(
    withContext("/etc/hosts check", samplePreamble),
    "<pi_conversation>hi</pi_conversation>\n\nTask:\n/etc/hosts check",
  );
  assert.equal(
    formatContextLine({ contextMessages: 3, contextOmitted: 2 }),
    "Shared Pi context: 3 messages (2 older omitted)",
  );
  assert.equal(
    formatContextLine({ contextMessages: 1 }),
    "Shared Pi context: 1 message",
  );
  assert.equal(truncateForLlm("short"), "short");
});
