import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  AgentSettingsPanel,
  loadAgentSettings,
  resolveAgentSettingsPath,
  saveAgentSettings,
  showAgentSettings,
} from "../dist/index.js";

const UP = "\x1b[A";
const DOWN = "\x1b[B";
const ENTER = "\r";
const SPACE = " ";
const ESC = "\x1b";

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

test("resolveAgentSettingsPath honors absolute XDG_CONFIG_HOME and falls back to ~/.config", () => {
  assert.equal(
    resolveAgentSettingsPath("codex", {
      env: { XDG_CONFIG_HOME: "/custom/xdg" },
      home: "/home/alice",
    }),
    "/custom/xdg/pi/codex.json",
  );
  assert.equal(
    resolveAgentSettingsPath("claude", {
      env: { XDG_CONFIG_HOME: "relative/xdg" },
      home: "/home/alice",
    }),
    "/home/alice/.config/pi/claude.json",
  );
  assert.equal(
    resolveAgentSettingsPath("agy", {
      env: {},
      home: "/home/alice",
    }),
    "/home/alice/.config/pi/agy.json",
  );
});

test("saveAgentSettings and loadAgentSettings round-trip atomically and tolerate missing or invalid files", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-agent-settings-"));
  try {
    const target = join(dir, "nested", "codex.json");
    assert.equal(loadAgentSettings(target), undefined);

    saveAgentSettings(target, {
      model: "gpt-5.4",
      effort: undefined,
      permissions: "readOnly",
      shareContext: true,
    });
    assert.deepEqual(loadAgentSettings(target), {
      model: "gpt-5.4",
      permissions: "readOnly",
      shareContext: true,
    });

    writeFileSync(target, "{ broken json", "utf8");
    assert.equal(loadAgentSettings(target), undefined);

    writeFileSync(target, '["not-an-object"]', "utf8");
    assert.equal(loadAgentSettings(target), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AgentSettingsPanel jumps directly to last row via Up, cycles inline, and lazily loads searchable submenus", async () => {
  const state = {
    model: undefined,
    effort: undefined,
    readOnly: false,
    shareContext: false,
  };
  let connectCalls = 0;
  let persistCalls = 0;
  let closed = false;
  const errors = [];

  const models = [
    { id: "gpt-5.4", name: "GPT-5.4", efforts: ["low", "medium", "high"] },
    { id: "gpt-5.4-mini", name: "GPT-5.4 Mini", efforts: ["low"] },
  ];
  let connected = false;
  let connectionSignal;

  const getItems = () => {
    const activeModel = models.find((m) => m.id === (state.model ?? "gpt-5.4"));
    return [
      {
        kind: "select",
        id: "model",
        label: "Model",
        description: "Select a model.",
        searchable: true,
        currentValue: state.model
          ? (models.find((m) => m.id === state.model)?.name ?? state.model)
          : connected
            ? "Default (GPT-5.4)"
            : "Default",
        currentOptionValue: state.model ?? "default",
        getCachedOptions: () =>
          connected
            ? [
                { value: "default", label: "Default (GPT-5.4)" },
                ...models.map((m) => ({
                  value: m.id,
                  label: m.name,
                  description: m.id,
                })),
              ]
            : undefined,
        async loadOptions({ ensureSession }) {
          await ensureSession();
          return [
            { value: "default", label: "Default (GPT-5.4)" },
            ...models.map((m) => ({
              value: m.id,
              label: m.name,
              description: m.id,
            })),
          ];
        },
        onSelect(value) {
          state.model = value === "default" ? undefined : value;
          const nextInfo = models.find(
            (m) => m.id === (state.model ?? "gpt-5.4"),
          );
          if (state.effort && !nextInfo?.efforts.includes(state.effort)) {
            state.effort = undefined;
          }
        },
      },
      {
        kind: "select",
        id: "effort",
        label: "Reasoning effort",
        currentValue: state.effort ?? "Default",
        currentOptionValue: state.effort ?? "default",
        getCachedOptions: () => [
          { value: "default", label: "Default" },
          ...(activeModel?.efforts ?? ["low", "high"]).map((e) => ({
            value: e,
            label: e,
          })),
        ],
        async loadOptions() {
          return [];
        },
        onSelect(value) {
          state.effort = value === "default" ? undefined : value;
        },
      },
      {
        kind: "cycle",
        id: "permissions",
        label: "Permissions",
        currentValue: state.readOnly ? "Read-only" : "Ask",
        options: [
          { value: "ask", label: "Ask" },
          { value: "readOnly", label: "Read-only" },
        ],
        onSelect(value) {
          state.readOnly = value === "readOnly";
        },
      },
      {
        kind: "cycle",
        id: "shareContext",
        label: "Share Pi conversation",
        description: "Prepend recent Pi messages.",
        currentValue: state.shareContext ? "On" : "Off",
        options: [
          { value: "off", label: "Off" },
          { value: "on", label: "On" },
        ],
        onSelect(value) {
          state.shareContext = value === "on";
        },
      },
    ];
  };

  const panel = new AgentSettingsPanel({
    tui: { requestRender: () => {} },
    theme: createTheme(),
    agentName: "Codex",
    title: "Codex settings",
    description: "Saved globally",
    getItems,
    getChangeContext: (signal) => ({
      state,
      activeSession: undefined,
      lastKnownSession: undefined,
      signal,
      async ensureSession() {
        connectCalls += 1;
        connectionSignal = signal;
        await new Promise((r) => setTimeout(r, 15));
        signal.throwIfAborted();
        connected = true;
        return {};
      },
      async resetSession() {},
      notifyError: (msg) => errors.push(msg),
    }),
    persist: () => {
      persistCalls += 1;
    },
    onClose: () => {
      closed = true;
    },
  });

  // 1. Opening the panel does NOT connect the session.
  assert.equal(connectCalls, 0);
  const initialScreen = panel.render(100).join("\n");
  assert.match(initialScreen, /Codex settings/);
  assert.match(initialScreen, /Share Pi conversation\s+Off/);

  // 2. Press Up once to wrap straight to the last row ("Share Pi conversation") and Space to toggle On.
  panel.handleInput(UP);
  panel.handleInput(SPACE);
  assert.equal(state.shareContext, true);
  assert.equal(persistCalls, 1);
  assert.equal(connectCalls, 0);
  assert.match(panel.render(100).join("\n"), /Share Pi conversation\s+On/);

  // 3. Set effort to "high" (cached submenu, still 0 connects).
  panel.handleInput(DOWN); // wrap to Model (0)
  panel.handleInput(DOWN); // Reasoning effort (1)
  panel.handleInput(ENTER); // open effort submenu
  assert.equal(connectCalls, 0);
  panel.handleInput(UP); // wrap to "high"
  panel.handleInput(ENTER);
  assert.equal(state.effort, "high");
  assert.equal(persistCalls, 2);

  // 4. Open Model submenu (cold -> shows spinner, connects lazily), filter for "mini", pick it -> clamps effort!
  panel.handleInput(UP); // Model (0)
  panel.handleInput(ENTER);
  assert.match(panel.render(100).join("\n"), /Connecting to Codex\.\.\./);
  await Promise.resolve();
  panel.handleInput(ESC);
  assert.equal(connectionSignal.aborted, true);
  assert.match(panel.render(100).join("\n"), /Reasoning effort\s+high/);
  panel.handleInput(ENTER);
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(connectCalls, 2);
  assert.match(panel.render(100).join("\n"), /GPT-5\.4 Mini/);

  for (const ch of "mini") panel.handleInput(ch);
  panel.handleInput(ENTER);
  assert.equal(state.model, "gpt-5.4-mini");
  // "high" is unsupported by gpt-5.4-mini -> clamped back to undefined ("Default")!
  assert.equal(state.effort, undefined);
  const afterModelPick = panel.render(100).join("\n");
  assert.match(afterModelPick, /Model\s+GPT-5\.4 Mini/);
  assert.match(afterModelPick, /Reasoning effort\s+Default/);

  // 5. Esc closes the settings panel.
  panel.handleInput(ESC);
  assert.equal(closed, true);
  assert.deepEqual(errors, []);
  panel.dispose();
});

test("showAgentSettings provides a direct-jump loop in RPC mode without spawning session for cycle toggles", async () => {
  const state = { readOnly: false, model: undefined };
  let connects = 0;
  let persists = 0;
  const selects = [];
  const queue = [
    (opt) => opt.startsWith("Permissions:"),
    (opt) => opt.startsWith("Model:"),
    (opt) => opt.includes("Sonnet"),
    undefined,
  ];

  await showAgentSettings(
    {
      cwd: "/tmp",
      hasUI: true,
      mode: "rpc",
      signal: undefined,
      ui: {
        notify: () => {},
        select: async (title, choices) => {
          selects.push([title, choices]);
          const next = queue.shift();
          return next ? choices.find(next) : undefined;
        },
      },
    },
    {
      agentName: "Claude",
      title: "Claude settings",
      getItems: () => [
        {
          kind: "select",
          id: "model",
          label: "Model",
          currentValue: state.model ?? "Default",
          currentOptionValue: state.model ?? "default",
          async loadOptions({ ensureSession }) {
            await ensureSession();
            return [
              { value: "default", label: "Default" },
              { value: "sonnet", label: "Sonnet", description: "Fast" },
            ];
          },
          onSelect(val) {
            state.model = val === "default" ? undefined : val;
          },
        },
        {
          kind: "cycle",
          id: "permissions",
          label: "Permissions",
          currentValue: state.readOnly ? "Read-only" : "Ask",
          options: [
            { value: "ask", label: "Ask" },
            { value: "readOnly", label: "Read-only" },
          ],
          onSelect(val) {
            state.readOnly = val === "readOnly";
          },
        },
      ],
      getChangeContext: () => ({
        state,
        activeSession: undefined,
        lastKnownSession: undefined,
        signal: undefined,
        async ensureSession() {
          connects += 1;
          return {};
        },
        async resetSession() {},
        notifyError: () => {},
      }),
      persist: () => {
        persists += 1;
      },
    },
  );

  assert.equal(state.readOnly, true);
  assert.equal(state.model, "sonnet");
  assert.equal(connects, 1);
  assert.equal(persists, 2);
  assert.deepEqual(selects.at(-1)[1], [
    "Model: sonnet",
    "Permissions: Read-only",
  ]);
});
