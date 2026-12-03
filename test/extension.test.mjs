import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentError, createAgentExtension, question } from "../dist/index.js";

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
      buildFields: (_session, state) => ({
        shareContext: question.confirm({
          prompt: "Share Pi conversation",
          default: state.shareContext,
        }),
      }),
      applyValues: async ({ values, state }) => {
        state.shareContext = Boolean(values.shareContext);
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
