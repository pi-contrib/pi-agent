import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AgentError, createAgentExtension } from "../dist/index.js";

function createHarness(adapterOverrides = {}) {
  let tool;
  let command;
  let messageRenderer;
  const lifecycle = new Map();
  const sentMessages = [];
  const notifications = [];
  const sessionEvents = [];

  class FakeSession {
    constructor(cwd) {
      this.cwd = cwd;
      this.active = false;
      this.steered = [];
    }
    isActive() {
      return this.active;
    }
    async ensureConnected() {
      if (this.active) return;
      this.active = true;
      sessionEvents.push(["connect", this.cwd]);
    }
    async close() {
      this.active = false;
      sessionEvents.push(["close", this.cwd]);
    }
    canSteerActiveTurn() {
      return true;
    }
    async steerTurn(note) {
      this.steered.push(note);
    }
  }

  const adapter = {
    name: "Demo",
    commandName: "demo",
    commandDescription: "Delegate to Demo",
    customMessageType: "demo-delegation",
    contextTagName: "demo_delegation",
    tool: {
      name: "demo",
      label: "Demo",
      description: "Demo agent tool",
      promptSnippet: "Delegate to Demo",
      promptGuidelines: ["Call only when asked."],
      taskDescription: "Task for Demo",
    },
    createInitialState: () => ({ readOnly: false, shareContext: false }),
    createSession: (cwd) => new FakeSession(cwd),
    async runTurn({ session, prompt, onActivity }) {
      await session.ensureConnected();
      onActivity?.({
        phase: "message",
        text: "Responding",
        activities: ["● Read (README.md)"],
        preview: `Echo: ${prompt}`,
      });
      return {
        text: `Echo: ${prompt}`,
        status: "completed",
        model: "demo-1",
        activities: ["● Read (README.md)"],
        durationMs: 42,
      };
    },
    review: {
      async runReview({ session, target }) {
        await session.ensureConnected();
        return {
          text: `Reviewed ${target.type}`,
          status: "completed",
          model: "demo-1",
          readOnly: true,
          activities: [],
          durationMs: 10,
        };
      },
    },
    steering: { promptTitle: "Steer Demo:" },
    settings: {
      filePath: false,
      getItems: ({ state }) => [
        {
          kind: "cycle",
          id: "shareContext",
          label: "Share Pi conversation",
          currentValue: state.shareContext ? "On" : "Off",
          options: [
            { value: "off", label: "Off" },
            { value: "on", label: "On" },
          ],
          onSelect(value, { state: s }) {
            s.shareContext = value === "on";
          },
        },
      ],
      serialize: (state) => ({
        readOnly: state.readOnly,
        shareContext: state.shareContext,
      }),
      hydrate: (state, data) => {
        if (typeof data.readOnly === "boolean") state.readOnly = data.readOnly;
        if (typeof data.shareContext === "boolean") {
          state.shareContext = data.shareContext;
        }
      },
    },
    describeStatus: ({ activeSession, state }) =>
      `Demo · ${state.shareContext ? "+ctx" : "no-ctx"} · ${activeSession ? "active" : "idle"}`,
    ...adapterOverrides,
  };

  createAgentExtension(adapter)({
    on(event, handler) {
      lifecycle.set(event, handler);
      return () => {};
    },
    registerMessageRenderer(type, renderer) {
      messageRenderer = { type, renderer };
    },
    registerTool(registered) {
      tool = registered;
    },
    registerCommand(name, registered) {
      command = { name, ...registered };
    },
    sendMessage(message, options) {
      sentMessages.push({ message, options });
    },
  });

  return {
    tool,
    command,
    messageRenderer,
    lifecycle,
    sentMessages,
    notifications,
    sessionEvents,
  };
}

test("createAgentExtension registers tool, command, message renderer, and lifecycle hooks", async () => {
  const h = createHarness();
  assert.equal(h.tool.name, "demo");
  assert.equal(h.tool.executionMode, "sequential");
  assert.equal(h.command.name, "demo");
  assert.equal(h.messageRenderer.type, "demo-delegation");
  assert.deepEqual(
    [...h.lifecycle.keys()],
    ["session_start", "session_tree", "session_shutdown"],
  );

  const updates = [];
  const res = await h.tool.execute(
    "call-1",
    { task: "hello world" },
    undefined,
    (u) => updates.push(u),
    {
      cwd: "/tmp/proj",
      hasUI: true,
      mode: "tui",
      ui: { notify: () => {} },
    },
  );
  assert.equal(updates.length, 1);
  assert.equal(updates[0].details.partial, true);
  assert.equal(res.content[0].text, "Echo: hello world");
  assert.equal(res.details.status, "completed");

  await h.lifecycle.get("session_shutdown")();
  assert.deepEqual(h.sessionEvents, [
    ["connect", "/tmp/proj"],
    ["close", "/tmp/proj"],
  ]);
});

test("createAgentExtension handles tool reviews, context sharing, and cancellation errors", async () => {
  const h = createHarness();
  const reviewRes = await h.tool.execute(
    "call-2",
    { review: { target: "uncommittedChanges" } },
    undefined,
    undefined,
    { cwd: "/tmp/proj", hasUI: false, mode: "print", ui: { notify: () => {} } },
  );
  assert.equal(reviewRes.content[0].text, "Reviewed uncommittedChanges");

  const hCancel = createHarness({
    async runTurn() {
      throw new AgentError("Cancelled by user", { cancelled: true });
    },
  });
  const cancelledRes = await hCancel.tool.execute(
    "call-3",
    { task: "abort me" },
    undefined,
    undefined,
    { cwd: "/tmp/proj", hasUI: true, mode: "tui", ui: { notify: () => {} } },
  );
  assert.equal(cancelledRes.isError, true);
  assert.equal(cancelledRes.details.status, "interrupted");
});

test("createAgentExtension slash command publishes silent CustomMessage in RPC mode", async () => {
  const h = createHarness();
  await h.command.handler("check status", {
    cwd: "/tmp/proj",
    hasUI: true,
    mode: "rpc",
    ui: { notify: (msg, level) => h.notifications.push([level, msg]) },
    sessionManager: {
      buildSessionProjection: () => ({
        messages: [{ role: "user", content: "prior msg", timestamp: 1 }],
      }),
    },
  });
  assert.equal(h.sentMessages.length, 1);
  assert.equal(h.sentMessages[0].options.triggerTurn, false);
  assert.equal(h.sentMessages[0].message.customType, "demo-delegation");
  assert.match(h.sentMessages[0].message.content, /<demo_delegation /);
});

test("createAgentExtension renders strict 4-item top menu with lazy Commands... and auto /review", async () => {
  const seenPrompts = [];
  const customRuns = [];
  const h = createHarness({
    async runTurn({ session, prompt }) {
      await session.ensureConnected();
      seenPrompts.push(prompt);
      return {
        text: `Echo: ${prompt}`,
        status: "completed",
        model: "demo-1",
        activities: [],
        durationMs: 10,
      };
    },
    commands: {
      getBuiltinCommands: () => [
        {
          name: "plan",
          description: "Plan a task",
          argumentHint: "<task>",
          input: "required",
          async run(api, args) {
            customRuns.push(["plan", args, api.wasSessionActive]);
            await api.runSlashTask(`PLAN: ${args}`);
          },
        },
      ],
      getDiscoveredCommands: () => [
        { name: "exit", description: "Should be denylisted" },
        { name: "compact", description: "Compact thread", input: "none" },
        {
          name: "grill-me",
          description: "Interview me",
          input: "optional",
        },
      ],
    },
  });

  // Cold completions include built-ins without spawning the session
  const coldCompletions = h.command.getArgumentCompletions("/");
  assert.deepEqual(
    coldCompletions?.map((c) => c.value),
    ["/review", "/plan "],
  );
  assert.deepEqual(h.sessionEvents, []);

  // Open bare /demo menu -> verify 4-item top menu (no Reset session while idle, no Run code review...)
  const topMenus = [];
  let menuCalls = 0;
  let editorCalls = 0;
  let pickerOpens = 0;

  await h.command.handler("", {
    cwd: "/tmp/proj",
    hasUI: true,
    mode: "tui",
    ui: {
      notify: (msg, level) => h.notifications.push([level, msg]),
      select: async (_title, options) => {
        topMenus.push(options);
        menuCalls += 1;
        // First open: select Commands..., second time: exit menu
        return menuCalls === 1 ? "Commands..." : undefined;
      },
      custom: async (factory) => {
        pickerOpens += 1;
        // First time: CommandPickerPanel -> pick /plan, then Esc editor -> picker opens again -> pick /grill-me
        let resolved;
        const panel = factory(
          { requestRender: () => {} },
          {
            fg: (_c, t) => t,
            bg: (_c, t) => t,
            bold: (t) => t,
            italic: (t) => t,
            underline: (t) => t,
            strikethrough: (t) => t,
          },
          {
            matches: (d, id) =>
              (d === "\x1b" && id === "tui.select.cancel") ||
              (d === "\r" && id === "tui.select.confirm") ||
              (d === "\x1b[B" && id === "tui.select.down"),
          },
          (val) => {
            resolved = val;
          },
        );
        if (pickerOpens === 1) {
          // Index 0 = /review, Index 1 = /plan
          panel.handleInput("\x1b[B");
          panel.handleInput("\r");
          return resolved;
        }
        if (pickerOpens === 2) {
          // Index 3 = /grill-me (/review, /plan, /compact, /grill-me)
          panel.handleInput("\x1b[B");
          panel.handleInput("\x1b[B");
          panel.handleInput("\x1b[B");
          panel.handleInput("\r");
          return resolved;
        }
        // Live panel for runWithPanel
        await new Promise((r) => setTimeout(r, 10));
        return resolved;
      },
      editor: async () => {
        editorCalls += 1;
        // First editor call (for /plan): Esc -> loops back to picker
        if (editorCalls === 1) return undefined;
        // Second editor call (for /grill-me, input: "optional"): blank submit -> runs bare /grill-me
        return "";
      },
    },
  });

  assert.deepEqual(topMenus[0], [
    "Delegate task...",
    "Commands...",
    "Settings...",
  ]);
  // Opening Commands... lazily connected once
  assert.deepEqual(h.sessionEvents, [["connect", "/tmp/proj"]]);
  assert.equal(pickerOpens, 3); // 2 picker opens + 1 live panel
  assert.deepEqual(seenPrompts, ["/grill-me"]);

  // Warm completions now include discovered commands (minus denylisted /exit)
  const warmCompletions = h.command.getArgumentCompletions("/");
  assert.deepEqual(
    warmCompletions?.map((c) => c.value),
    ["/review", "/plan ", "/compact", "/grill-me "],
  );
});

test("createAgentExtension dispatches inline /cmd and $skill commands, falls back on paths, and skips context for /compact", async () => {
  const seenPrompts = [];
  const compactRuns = [];
  const skillRuns = [];

  const h = createHarness({
    createInitialState: () => ({ readOnly: false, shareContext: true }),
    async runTurn({ session, prompt }) {
      await session.ensureConnected();
      seenPrompts.push(prompt);
      return {
        text: `Echo: ${prompt}`,
        status: "completed",
        model: "demo-1",
        activities: [],
        durationMs: 10,
      };
    },
    commands: {
      getBuiltinCommands: () => [
        {
          name: "compact",
          description: "Compact session",
          input: "none",
          async run(api) {
            compactRuns.push(api.wasSessionActive);
          },
        },
      ],
      getDiscoveredCommands: () => [
        {
          name: "$deploy",
          description: "Deploy skill",
          input: "optional",
          async run(api, args) {
            skillRuns.push([args, api.wasSessionActive]);
            await api.runSlashTask(`SKILL deploy ${args}`);
          },
        },
        {
          name: "goal",
          description: "Run a goal",
          argumentHint: "<objective>",
          input: "required",
        },
      ],
    },
  });

  const makeCtx = () => ({
    cwd: "/tmp/proj",
    hasUI: true,
    mode: "rpc",
    ui: { notify: (msg, level) => h.notifications.push([level, msg]) },
    sessionManager: {
      buildSessionProjection: () => ({
        messages: [{ role: "user", content: "earlier context", timestamp: 10 }],
      }),
    },
  });

  // 1. Cold inline built-in /compact reports wasSessionActive: false and does not spawn
  await h.command.handler("/compact", makeCtx());
  assert.deepEqual(compactRuns, [false]);
  assert.deepEqual(h.sessionEvents, []);

  // 2. Cold inline discovered $deploy lazily connects and runs custom handler
  await h.command.handler("$deploy staging", makeCtx());
  assert.deepEqual(skillRuns, [["staging", false]]);
  assert.equal(h.sessionEvents.length, 1);

  // 3. Warm inline /compact reports wasSessionActive: true
  await h.command.handler("/compact", makeCtx());
  assert.deepEqual(compactRuns, [false, true]);

  // 4. Inline slash command with context enabled keeps /goal at index 0 and appends <pi_conversation>
  const ctxWithNewMsg = {
    cwd: "/tmp/proj",
    hasUI: true,
    mode: "rpc",
    ui: { notify: (msg, level) => h.notifications.push([level, msg]) },
    sessionManager: {
      buildSessionProjection: () => ({
        messages: [{ role: "user", content: "fresh context", timestamp: 20 }],
      }),
    },
  };
  await h.command.handler("/goal ship it", ctxWithNewMsg);
  const goalPrompt = seenPrompts.at(-1);
  assert.ok(goalPrompt?.startsWith("/goal ship it\n\n<pi_conversation>"));

  // 5. File path like /etc/hosts falls back verbatim without mistaking it for a slash command
  await h.command.handler("/etc/hosts inspect", makeCtx());
  assert.equal(seenPrompts.at(-1), "/etc/hosts inspect");

  // 6. Unmatched /unknown falls back verbatim
  await h.command.handler("/unknown arg", makeCtx());
  assert.equal(seenPrompts.at(-1), "/unknown arg");
});

test("createAgentExtension skips context and preserves watermark for /compact across slash and tool calls", async () => {
  const seenPrompts = [];
  const h = createHarness({
    createInitialState: () => ({ readOnly: false, shareContext: true }),
    async runTurn({ session, prompt }) {
      await session.ensureConnected();
      seenPrompts.push(prompt);
      return {
        text: "ok",
        status: "completed",
        model: "demo-1",
        activities: [],
        durationMs: 5,
      };
    },
    commands: {
      getDiscoveredCommands: () => [
        { name: "compact", description: "Compact conversation", input: "none" },
      ],
    },
  });

  const ctx = {
    cwd: "/tmp/proj",
    hasUI: false,
    mode: "print",
    ui: { notify: () => {} },
    sessionManager: {
      buildSessionProjection: () => ({
        messages: [
          { role: "user", content: "important context", timestamp: 42 },
        ],
      }),
    },
  };

  // Run /compact via tool call -> no <pi_conversation>, watermark NOT advanced
  await h.tool.execute("t1", { task: "/compact" }, undefined, undefined, ctx);
  assert.equal(seenPrompts[0], "/compact");

  // Next normal tool call still receives the unshared "important context"
  await h.tool.execute("t2", { task: "next task" }, undefined, undefined, ctx);
  assert.match(seenPrompts[1], /<pi_conversation>[\s\S]*important context/);
  assert.match(seenPrompts[1], /Task:\nnext task$/);
});

test("createAgentExtension materializes planArtifacts into .agents/plans/ for slash and tool turns", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-ext-plans-"));
  const extPlan = join(root, "external-plan.md");
  writeFileSync(extPlan, "# External Plan\n\nDo the thing.", "utf8");

  try {
    const h = createHarness({
      async runTurn({ session, task }) {
        await session.ensureConnected();
        if (task.includes("inline")) {
          return {
            text: "# Inline Plan\n\nStep A",
            status: "completed",
            model: "demo-1",
            activities: [],
            planArtifacts: [
              { kind: "inline", content: "# Inline Plan\n\nStep A" },
            ],
            durationMs: 10,
          };
        }
        return {
          text: `Saved at ${extPlan}`,
          status: "completed",
          model: "demo-1",
          activities: [],
          planArtifacts: [{ kind: "file", sourcePath: extPlan }],
          durationMs: 10,
        };
      },
    });

    const ctx = {
      cwd: root,
      hasUI: false,
      mode: "rpc",
      ui: { notify: () => {} },
    };

    // 1. Slash command with inline planArtifact
    await h.command.handler("inline plan", ctx);
    assert.equal(h.sentMessages.length, 1);
    const msg = h.sentMessages[0].message;
    assert.equal(msg.details.planFiles?.length, 1);
    const inlineRel = msg.details.planFiles[0];
    assert.ok(inlineRel.startsWith(".agents/plans/"));
    assert.equal(
      readFileSync(join(root, inlineRel), "utf8"),
      "# Inline Plan\n\nStep A",
    );
    assert.match(msg.content, new RegExp(`Plan file: ${inlineRel}`));

    // 2. Tool call with external file planArtifact
    const toolRes = await h.tool.execute(
      "t1",
      { task: "mirrored plan" },
      undefined,
      undefined,
      ctx,
    );
    assert.equal(toolRes.details.planFiles?.length, 1);
    const fileRel = toolRes.details.planFiles[0];
    assert.ok(fileRel.startsWith(".agents/plans/"));
    assert.equal(
      readFileSync(join(root, fileRel), "utf8"),
      "# External Plan\n\nDo the thing.",
    );
    assert.match(toolRes.content[0].text, new RegExp(`Plan file: ${fileRel}`));
    assert.match(
      toolRes.details.responseText,
      new RegExp(`Saved at ${fileRel}`),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("createAgentExtension persists namespaced Pi settings across restarts and session switches while resetting session-only state", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-ext-settings-"));
  const settingsFile = join(dir, "demo.json");

  try {
    const buildWithPersistence = () =>
      createHarness({
        createInitialState: () => ({
          readOnly: false,
          shareContext: false,
          sessionPersona: undefined,
        }),
        describeStatus: ({ activeSession, state }) =>
          [
            "Demo",
            state.sessionPersona ? `@${state.sessionPersona}` : undefined,
            state.readOnly ? "Read-only" : "Ask",
            state.shareContext ? "+ctx" : "no-ctx",
            activeSession ? "active" : "idle",
          ]
            .filter(Boolean)
            .join(" · "),
        settings: {
          filePath: settingsFile,
          getItems: ({ state }) => [
            {
              kind: "cycle",
              id: "permissions",
              label: "Permissions",
              currentValue: state.readOnly ? "Read-only" : "Ask",
              options: [
                { value: "ask", label: "Ask" },
                { value: "readOnly", label: "Read-only" },
              ],
              onSelect(value, { state: s }) {
                s.readOnly = value === "readOnly";
              },
            },
            {
              kind: "cycle",
              id: "persona",
              label: "Persona",
              currentValue: state.sessionPersona ?? "None",
              options: [
                { value: "none", label: "None" },
                { value: "explore", label: "Explore" },
              ],
              onSelect(value, { state: s }) {
                s.sessionPersona = value === "none" ? undefined : "Explore";
              },
            },
            {
              kind: "cycle",
              id: "shareContext",
              label: "Share Pi conversation",
              currentValue: state.shareContext ? "On" : "Off",
              options: [
                { value: "off", label: "Off" },
                { value: "on", label: "On" },
              ],
              onSelect(value, { state: s }) {
                s.shareContext = value === "on";
              },
            },
          ],
          serialize: (state) => ({
            permissions: state.readOnly ? "readOnly" : "ask",
            shareContext: state.shareContext,
          }),
          hydrate: (state, data) => {
            if (data.permissions === "readOnly" || data.permissions === "ask") {
              state.readOnly = data.permissions === "readOnly";
            }
            if (typeof data.shareContext === "boolean") {
              state.shareContext = data.shareContext;
            }
          },
        },
      });

    const h1 = buildWithPersistence();
    const menus1 = [];
    let openCount = 0;

    await h1.command.handler("", {
      cwd: "/tmp/proj",
      hasUI: true,
      mode: "tui",
      ui: {
        notify: () => {},
        select: async (title) => {
          menus1.push(title);
          openCount += 1;
          return openCount === 1 ? "Settings..." : undefined;
        },
        custom: async (factory) => {
          let resolved;
          const panel = factory(
            { requestRender: () => {} },
            {
              fg: (_c, t) => t,
              bg: (_c, t) => t,
              bold: (t) => t,
              italic: (t) => t,
              underline: (t) => t,
              strikethrough: (t) => t,
            },
            undefined,
            (val) => {
              resolved = val;
            },
          );
          panel.handleInput(" "); // Permissions -> Read-only
          panel.handleInput("\x1b[B"); // Persona
          panel.handleInput(" "); // Persona -> Explore (session-only)
          panel.handleInput("\x1b[B"); // Share Pi conversation
          panel.handleInput(" "); // Share Pi conversation -> On
          panel.handleInput("\x1b"); // Close settings
          return resolved;
        },
      },
    });

    // Opening Settings and toggling static rows never spawned the session!
    assert.deepEqual(h1.sessionEvents, []);
    assert.equal(menus1[0], "Demo · Ask · no-ctx · idle");
    assert.equal(menus1[1], "Demo · @Explore · Read-only · +ctx · idle");

    // On /new session_start, persisted settings remain while sessionPersona resets!
    await h1.lifecycle.get("session_start")({ reason: "new" });
    const menusAfterNew = [];
    await h1.command.handler("", {
      cwd: "/tmp/proj",
      hasUI: true,
      mode: "tui",
      ui: {
        notify: () => {},
        select: async (title) => {
          menusAfterNew.push(title);
          return undefined;
        },
      },
    });
    assert.equal(menusAfterNew[0], "Demo · Read-only · +ctx · idle");

    // Brand-new extension instance loads persisted settings from disk immediately.
    const h2 = buildWithPersistence();
    const menus2 = [];
    await h2.command.handler("", {
      cwd: "/tmp/proj",
      hasUI: true,
      mode: "tui",
      ui: {
        notify: () => {},
        select: async (title) => {
          menus2.push(title);
          return undefined;
        },
      },
    });
    assert.equal(menus2[0], "Demo · Read-only · +ctx · idle");

    // /reload notices changes written by another Pi instance.
    writeFileSync(
      settingsFile,
      JSON.stringify({
        demo: { permissions: "ask", shareContext: false },
      }),
    );
    await h2.lifecycle.get("session_start")({ reason: "reload" });
    await h2.command.handler("", {
      cwd: "/tmp/proj",
      hasUI: true,
      mode: "rpc",
      ui: {
        notify: () => {},
        select: async (title) => {
          menus2.push(title);
          return undefined;
        },
      },
    });
    assert.equal(menus2.at(-1), "Demo · Ask · no-ctx · idle");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
