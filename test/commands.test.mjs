import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildCommandCompletions,
  CommandPickerPanel,
  DEFAULT_DENYLISTED_COMMANDS,
  DEFAULT_SKIP_CONTEXT_COMMANDS,
  filterAgentCommands,
  normalizeAgentCommand,
  parseInlineCommand,
  shouldSkipContextForTask,
  showCommandPicker,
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

function createKeybindings() {
  return {
    matches: (data, id) => {
      if (id === "tui.select.cancel") return data === "\x1b";
      if (id === "tui.select.confirm") return data === "\r" || data === "\n";
      if (id === "tui.select.up") return data === "\x1b[A";
      if (id === "tui.select.down") return data === "\x1b[B";
      if (id === "tui.select.pageUp") return data === "\x1b[5~";
      if (id === "tui.select.pageDown") return data === "\x1b[6~";
      return false;
    },
  };
}

test("normalizeAgentCommand normalizes prefixes, defaults, and rejects invalid names", () => {
  const slash = normalizeAgentCommand({
    name: "/plan",
    description: "Build a plan",
    argumentHint: "<task>",
  });
  assert.ok(slash);
  assert.equal(slash.prefix, "/");
  assert.equal(slash.name, "plan");
  assert.equal(slash.token, "/plan");
  assert.equal(slash.group, "discovered");
  assert.equal(slash.input, "required");
  assert.equal(slash.skipContext, false);

  const skill = normalizeAgentCommand({
    name: "$review-pr",
    description: "Review pull request",
  });
  assert.ok(skill);
  assert.equal(skill.prefix, "$");
  assert.equal(skill.name, "review-pr");
  assert.equal(skill.token, "$review-pr");
  assert.equal(skill.input, "optional");

  const compact = normalizeAgentCommand({ name: "compact" });
  assert.ok(compact);
  assert.equal(compact.skipContext, true);
  assert.ok(DEFAULT_SKIP_CONTEXT_COMMANDS.has("compact"));

  assert.equal(normalizeAgentCommand({ name: "" }), undefined);
  assert.equal(normalizeAgentCommand({ name: "/etc/hosts" }), undefined);
  assert.equal(normalizeAgentCommand({ name: "two words" }), undefined);
});

test("filterAgentCommands applies denylist to discovered only, pins builtins, and resolves collisions", () => {
  assert.ok(DEFAULT_DENYLISTED_COMMANDS.has("exit"));
  assert.ok(DEFAULT_DENYLISTED_COMMANDS.has("model"));

  const filtered = filterAgentCommands(
    [
      { name: "exit", description: "Exit CLI" },
      { name: "model", description: "Switch model" },
      { name: "theme", description: "Change theme" },
      { name: "plan", description: "Discovered plan" },
      { name: "grill-me", description: "Interactive interview" },
      { name: "$deploy", description: "Deploy skill" },
      {
        name: "plan",
        description: "Built-in native plan",
        group: "builtin",
        input: "required",
      },
      {
        name: "status",
        description: "Explicit built-in status",
        group: "builtin",
        input: "none",
      },
    ],
    { extraDenylist: ["theme"] },
  );

  assert.deepEqual(
    filtered.map((c) => [c.token, c.group, c.description]),
    [
      ["/plan", "builtin", "Built-in native plan"],
      ["/status", "builtin", "Explicit built-in status"],
      ["/grill-me", "discovered", "Interactive interview"],
      ["$deploy", "discovered", "Deploy skill"],
    ],
  );

  const passthrough = filterAgentCommands(
    [{ name: "exit", description: "Exit CLI" }],
    { denylist: [] },
  );
  assert.deepEqual(
    passthrough.map((c) => c.token),
    ["/exit"],
  );
});

test("parseInlineCommand and shouldSkipContextForTask distinguish commands from file paths", () => {
  assert.deepEqual(parseInlineCommand("/plan Add OIDC auth"), {
    prefix: "/",
    name: "plan",
    token: "/plan",
    args: "Add OIDC auth",
  });
  assert.deepEqual(parseInlineCommand("  /compact  "), {
    prefix: "/",
    name: "compact",
    token: "/compact",
    args: "",
  });
  assert.deepEqual(parseInlineCommand("$my-skill inspect auth\nand tests"), {
    prefix: "$",
    name: "my-skill",
    token: "$my-skill",
    args: "inspect auth\nand tests",
  });
  assert.deepEqual(parseInlineCommand("/plugin:run foo"), {
    prefix: "/",
    name: "plugin:run",
    token: "/plugin:run",
    args: "foo",
  });

  assert.equal(parseInlineCommand("/etc/hosts"), undefined);
  assert.equal(parseInlineCommand("/etc/hosts check"), undefined);
  assert.equal(parseInlineCommand("/src/index.ts"), undefined);
  assert.equal(parseInlineCommand("fix the bug"), undefined);
  assert.equal(parseInlineCommand("   "), undefined);

  assert.equal(shouldSkipContextForTask("/compact"), true);
  assert.equal(shouldSkipContextForTask("/COMPACT focus on auth"), true);
  assert.equal(shouldSkipContextForTask("/plan add auth"), false);
  assert.equal(shouldSkipContextForTask("$compact"), false);
});

test("buildCommandCompletions completes / and $ prefixes non-blockingly with fuzzy matching", () => {
  const commands = filterAgentCommands([
    {
      name: "review",
      description: "Run a code review",
      group: "builtin",
      input: "custom",
    },
    {
      name: "plan",
      description: "Create a plan",
      argumentHint: "<task>",
      group: "builtin",
      input: "required",
    },
    {
      name: "compact",
      description: "Compact session history",
      input: "none",
    },
    {
      name: "$deploy-staging",
      description: "Deploy branch to staging",
      input: "optional",
    },
  ]);

  assert.equal(buildCommandCompletions(commands, ""), null);
  assert.equal(buildCommandCompletions(commands, "fix bug"), null);
  assert.equal(buildCommandCompletions(commands, "/plan already"), null);

  const allSlash = buildCommandCompletions(commands, "/");
  assert.deepEqual(
    allSlash?.map((i) => [i.value, i.label]),
    [
      ["/review", "/review"],
      ["/plan ", "/plan <task>"],
      ["/compact", "/compact"],
    ],
  );

  const fuzzyDesc = buildCommandCompletions(commands, "/hist");
  assert.deepEqual(
    fuzzyDesc?.map((i) => i.value),
    ["/compact"],
  );

  const dollar = buildCommandCompletions(commands, "$dep");
  assert.deepEqual(
    dollar?.map((i) => [i.value, i.label]),
    [["$deploy-staging ", "$deploy-staging"]],
  );
});

test("CommandPickerPanel filters across name and description, navigates, selects, and cancels", () => {
  const commands = filterAgentCommands([
    {
      name: "review",
      description: "Run a code review",
      group: "builtin",
      input: "custom",
    },
    {
      name: "plan",
      description: "Design architecture",
      argumentHint: "<task>",
      group: "builtin",
      input: "required",
    },
    {
      name: "grill-me",
      description: "Interactive interview before coding",
      input: "optional",
    },
  ]);

  let renders = 0;
  let picked;
  let cancelled = false;

  const panel = new CommandPickerPanel({
    tui: {
      requestRender: () => {
        renders += 1;
      },
    },
    theme: createTheme(),
    keybindings: createKeybindings(),
    title: "Demo commands",
    commands,
    onSelect: (cmd) => {
      picked = cmd;
    },
    onCancel: () => {
      cancelled = true;
    },
  });

  panel.focused = true;
  assert.equal(panel.focused, true);

  const initialRender = panel.render(100).join("\n");
  assert.match(initialRender, /Demo commands/);
  assert.match(initialRender, /\/review/);
  assert.match(initialRender, /\/plan <task>/);
  assert.match(initialRender, /\/grill-me/);

  // Filter by description word ("interview")
  for (const ch of "interview") {
    panel.handleInput(ch);
  }
  const filteredRender = panel.render(100).join("\n");
  assert.match(filteredRender, /\/grill-me/);
  assert.doesNotMatch(filteredRender, /\/review/);

  // Select filtered match
  panel.handleInput("\r");
  assert.equal(picked?.token, "/grill-me");

  // Clear filter and navigate down to second item (/plan)
  picked = undefined;
  for (let i = 0; i < "interview".length; i += 1) {
    panel.handleInput("\x7f");
  }
  panel.handleInput("\x1b[B");
  panel.handleInput("\r");
  assert.equal(picked?.token, "/plan");

  // Esc cancels
  panel.handleInput("\x1b");
  assert.equal(cancelled, true);
  assert.ok(renders > 0);
});

test("showCommandPicker falls back to ctx.ui.select in RPC mode and returns undefined on cancel", async () => {
  const commands = filterAgentCommands([
    { name: "plan", description: "Plan task", input: "required" },
    { name: "compact", description: "Compact thread", input: "none" },
  ]);

  let seenTitle;
  let seenOptions;
  const picked = await showCommandPicker(
    {
      cwd: "/tmp",
      hasUI: true,
      mode: "rpc",
      ui: {
        select: async (title, options) => {
          seenTitle = title;
          seenOptions = options;
          return options[1];
        },
      },
    },
    commands,
    { agentName: "Demo" },
  );
  assert.equal(seenTitle, "Demo commands");
  assert.deepEqual(seenOptions, [
    "/plan — Plan task",
    "/compact — Compact thread",
  ]);
  assert.equal(picked?.token, "/compact");

  const cancelled = await showCommandPicker(
    {
      cwd: "/tmp",
      hasUI: true,
      mode: "rpc",
      ui: { select: async () => undefined },
    },
    commands,
    { agentName: "Demo" },
  );
  assert.equal(cancelled, undefined);
});
