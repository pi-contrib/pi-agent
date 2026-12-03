import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AgentLivePanel,
  delegationHeader,
  formatBoundedDiffMarkdown,
  formatCostUsd,
  formatDiffBadge,
  formatDuration,
  formatTaskLines,
  formatTokenCount,
  getToolTimerText,
  promptPermissionSelect,
  renderMessageCard,
  renderToolCall,
  renderToolResult,
} from "../dist/index.js";

function createTheme() {
  return {
    fg: (_color, text) => text,
    bg: (_color, text) => text,
    bold: (text) => text,
    italic: (text) => text,
    underline: (text) => text,
    strikethrough: (text) => text,
  };
}

test("formatters and delegationHeader cover all adapter states", () => {
  assert.equal(formatDuration(1250), "1.3s");
  assert.equal(formatDuration(65_000), "1m 5s");
  assert.equal(
    formatTokenCount({
      totalTokens: 1500,
      inputTokens: 1000,
      cachedInputTokens: 0,
      outputTokens: 500,
    }),
    "1.5k tok",
  );
  assert.equal(formatCostUsd(0.01234), "$0.0123");
  assert.equal(formatCostUsd(2.5), "$2.50");
  assert.equal(
    formatDiffBadge({ diff: "", files: ["a.ts"], added: 3, removed: 1 }),
    "+3 -1",
  );
  assert.match(formatBoundedDiffMarkdown("a\nb\nc", 2), /1 more diff lines/);
  assert.deepEqual(delegationHeader("end_turn", false), {
    icon: "✓",
    label: "Completed",
    color: "success",
  });
  assert.deepEqual(delegationHeader("completed", false), {
    icon: "✓",
    label: "Completed",
    color: "success",
  });
  assert.deepEqual(delegationHeader("interrupted", false), {
    icon: "✗",
    label: "Cancelled",
    color: "error",
  });
  assert.deepEqual(delegationHeader("max_tokens", false), {
    icon: "◆",
    label: "Truncated",
    color: "warning",
  });
});

test("formatTaskLines formats structured question answers", () => {
  const lines = formatTaskLines("raw prompt", {
    answers: [
      { question: "Color?", answer: "Blue" },
      { question: "Size?", answer: "Large" },
    ],
    finished: true,
  });
  assert.deepEqual(lines, [
    "▸ Your answers",
    "  1. Color? → Blue",
    "  2. Size? → Large",
    "  (Finished questions early)",
  ]);
});

test("AgentLivePanel renders badges, plan, steps, ctrl+o expand, enter steer, and esc cancel", () => {
  const theme = createTheme();
  let renders = 0;
  let cancelled = false;
  let steered = false;
  const panel = new AgentLivePanel({
    tui: {
      requestRender: () => {
        renders += 1;
      },
    },
    theme,
    keybindings: {
      matches: (data, id) =>
        (data === "\x1b" && id === "tui.select.cancel") ||
        (data === "\x0f" && id === "app.tools.expand"),
    },
    agentName: "Codex",
    task: "Refactor parser",
    initial: { model: "gpt-5.4", effort: "high" },
    onCancel: () => {
      cancelled = true;
    },
    onSteer: () => {
      steered = true;
    },
  });

  panel.update({
    phase: "tool",
    text: "Running tests",
    model: "gpt-5.4",
    effort: "high",
    activities: ["● Step 1", "● Step 2", "● Step 3", "● Step 4", "● Step 5"],
    plan: [
      { step: "Read code", status: "completed" },
      { step: "Edit", status: "inProgress" },
    ],
    preview: "All 12 tests passed",
    steerable: true,
  });

  const collapsed = panel.render(100).join("\n");
  assert.match(collapsed, /Codex · gpt-5\.4 \(high\) · Running tests/);
  assert.match(collapsed, /✓ Read code/);
  assert.match(collapsed, /▸ Edit/);
  assert.doesNotMatch(collapsed, /● Step 1/);
  assert.match(
    collapsed,
    /enter to steer · ctrl\+o to expand steps · esc to cancel/,
  );

  panel.handleInput("\x0f");
  const expanded = panel.render(100).join("\n");
  assert.match(expanded, /● Step 1/);
  assert.match(expanded, /ctrl\+o to collapse steps/);

  panel.handleInput("\r");
  assert.equal(steered, true);

  panel.handleInput("\x1b");
  assert.equal(cancelled, true);
  assert.ok(renders > 0);
  panel.dispose();
});

test("renderMessageCard and renderToolResult render collapsed and expanded details", () => {
  const theme = createTheme();
  const details = {
    delegated: true,
    task: "Audit auth",
    model: "Sonnet",
    effort: "high",
    agent: "Explore",
    mode: "readOnly",
    status: "completed",
    activities: ["● Read (src/auth.ts)"],
    plan: [{ step: "Inspect", status: "completed" }],
    diff: {
      diff: "diff --git a/a.ts b/a.ts\n+added\n-removed",
      files: ["a.ts"],
      added: 1,
      removed: 1,
    },
    tokenUsage: {
      totalTokens: 2000,
      inputTokens: 1500,
      cachedInputTokens: 0,
      outputTokens: 500,
    },
    costUsd: 0.025,
    contextMessages: 2,
    responseText: "Looks good.",
    durationMs: 2400,
  };

  const collapsedCard = renderMessageCard(details, {
    agentName: "Claude",
    expanded: false,
    outputPad: 1,
    expandHint: "ctrl+o to view steps",
    theme,
  })
    .render(100)
    .join("\n");
  assert.match(
    collapsedCard,
    /✓ Claude · Sonnet \(high\) · @Explore · \[read-only\] · \+1 -1 · \+ctx · 2\.0k tok · 2\.4s/,
  );
  assert.match(collapsedCard, /1 step, 1 file diff/);

  const expandedCard = renderMessageCard(details, {
    agentName: "Claude",
    expanded: true,
    outputPad: 1,
    expandHint: "ctrl+o",
    theme,
  })
    .render(100)
    .join("\n");
  assert.match(expandedCard, /Estimated API cost: \$0\.0250/);
  assert.match(expandedCard, /Shared Pi context: 2 messages/);
  assert.match(expandedCard, /\+added/);

  const timerState = {};
  const callText = renderToolCall(
    "claude",
    { task: "Audit auth", model: "sonnet", readOnly: true },
    theme,
    {
      executionStarted: true,
      expanded: false,
      state: timerState,
    },
  )
    .render(100)
    .join("\n");
  assert.match(callText, /claude sonnet \[read-only\]/);

  const finalResult = renderToolResult(
    { content: [{ type: "text", text: "Looks good." }], details },
    { expanded: false, isPartial: false },
    theme,
    {
      state: timerState,
      isError: false,
      durationMs: 2400,
      invalidate: () => {},
      keyHint: (_a, desc) => `ctrl+o ${desc}`,
    },
  )
    .render(100)
    .join("\n");
  assert.match(finalResult, /✓ Completed/);
  assert.match(finalResult, /Took 2\.4s/);
});

test("getToolTimerText clears interval when partial call finishes or is abandoned", () => {
  const state = { startedAt: Date.now() };
  const elapsed = getToolTimerText(state, true, false, undefined, () => {});
  assert.match(elapsed ?? "", /^Elapsed /);
  assert.ok(state.interval);

  const done = getToolTimerText(state, false, false, 1500, () => {});
  assert.equal(done, "Took 1.5s");
  assert.equal(state.interval, undefined);
});

test("promptPermissionSelect declines in readOnly or headless mode and selects interactively", async () => {
  const choices = [
    { label: "Allow once", decision: "accept" },
    { label: "Decline", decision: "decline" },
  ];
  const denied = await promptPermissionSelect(
    {
      cwd: "/",
      hasUI: true,
      mode: "tui",
      ui: { select: async () => "Allow once" },
    },
    {
      title: "Approval",
      choices,
      signal: undefined,
      readOnly: true,
      onAborted: "cancel",
      onDenied: "decline",
    },
  );
  assert.equal(denied, "decline");

  const accepted = await promptPermissionSelect(
    {
      cwd: "/",
      hasUI: true,
      mode: "tui",
      ui: { select: async () => "Allow once" },
    },
    {
      title: "Approval",
      choices,
      signal: undefined,
      readOnly: false,
      onAborted: "cancel",
      onDenied: "decline",
    },
  );
  assert.equal(accepted, "accept");
});

test("renderMessageCard and renderToolResult display Plan line when planFiles are present", () => {
  const theme = createTheme();
  const planPath = ".agents/plans/2026-12-03-1405-claude-add-auth.md";

  const card = renderMessageCard(
    {
      delegated: true,
      task: "/plan Add auth",
      status: "completed",
      activities: [],
      planFiles: [planPath],
      responseText: "Plan ready.",
    },
    {
      agentName: "Claude",
      expanded: false,
      outputPad: 0,
      expandHint: "ctrl+o",
      theme,
    },
  )
    .render(100)
    .join("\n");
  assert.match(card, new RegExp(`Plan: ${planPath.replace(/\./g, "\\.")}`));

  const toolOut = renderToolResult(
    {
      content: [{ type: "text", text: "Plan ready." }],
      details: {
        delegated: true,
        task: "/plan Add auth",
        status: "completed",
        activities: [],
        planFiles: [planPath],
        responseText: "Plan ready.",
      },
    },
    { expanded: false, isPartial: false },
    theme,
    {
      state: {},
      isError: false,
      invalidate: () => {},
      keyHint: (_a, desc) => desc,
    },
  )
    .render(100)
    .join("\n");
  assert.match(toolOut, new RegExp(`Plan: ${planPath.replace(/\./g, "\\.")}`));
});
