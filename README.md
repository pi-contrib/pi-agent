# Pi Agent

> Build external coding-agent delegation extensions for [Pi](https://pi.dev) — shared lifecycle runtime, live TUI streaming panel, conversation context sharing, native persistent settings and `pi-tui` question panels, code review pickers, and stdio transport utilities.

[![CI](https://github.com/pi-contrib/pi-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/pi-contrib/pi-agent/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/pi-contrib/pi-agent)](https://github.com/pi-contrib/pi-agent/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Not to be confused with Pi's own core runtime (`@earendil-works/pi-agent-core`). `@pi-contrib/pi-agent` is a protocol-agnostic base library for **explicit co-agent delegation** — wire up any external CLI (ACP, JSON-RPC, NDJSON `stream-json`, or custom stdio) in a few hundred lines while inheriting Pi's full TUI and RPC experience.

## Used By

- [**pi-antigravity**](https://github.com/pi-contrib/pi-antigravity) — Google's Antigravity CLI (`agy`) over ACP v1
- [**pi-codex**](https://github.com/pi-contrib/pi-codex) — OpenAI's Codex CLI (`codex`) over `app-server`
- [**pi-claude**](https://github.com/pi-contrib/pi-claude) — Anthropic's Claude Code CLI (`claude`) over `stream-json`

## Quick Start

Implement a thin `AgentAdapter` around your CLI protocol client and pass it to `createAgentExtension()`:

```ts
import { createAgentExtension } from "@pi-contrib/pi-agent";

export default createAgentExtension({
  name: "MyAgent",
  commandName: "myagent",
  commandDescription: "Delegate a task to MyAgent CLI",
  customMessageType: "myagent-delegation",
  contextTagName: "myagent_delegation",
  tool: {
    name: "myagent",
    label: "MyAgent",
    description: "Delegate a task to MyAgent CLI.",
    promptSnippet: "Delegate a task to MyAgent when explicitly requested",
    promptGuidelines: ["Only call myagent when the user explicitly asks."],
    taskDescription: "The task to delegate to MyAgent.",
  },
  createInitialState: () => ({ readOnly: false, shareContext: false }),
  createSession: (cwd) => new MyAgentSession(cwd),
  describeStatus: ({ activeSession, state }) =>
    [
      "MyAgent",
      state.readOnly ? "Read-only" : "Ask",
      state.shareContext ? "+Pi context" : undefined,
      activeSession ? "active session" : "idle",
    ]
      .filter(Boolean)
      .join(" · "),
  async runTurn({ session, state, prompt, ctx, signal, onActivity }) {
    return session.runTurn(prompt, {
      readOnly: state.readOnly,
      signal,
      onActivity,
    });
  },
  settings: {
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
        onSelect(value, { state }) {
          state.readOnly = value === "readOnly";
        },
      },
    ],
    serialize: (state) => ({ readOnly: state.readOnly }),
    hydrate(state, data) {
      if (typeof data.readOnly === "boolean") state.readOnly = data.readOnly;
    },
  },
});
```

## What's Included

| Module | Key Exports | Purpose |
| --- | --- | --- |
| **Extension Runtime** | `createAgentExtension`, `SessionManager` | Wires `session_start` / `session_tree` / `session_shutdown`, lazy warm sessions, sequential Pi tool, strict 4-item `/cmd` menu, persistent settings, live streaming panel, print mode, and silent `CustomMessage` injection (`triggerTurn: false`). |
| **Agent Commands** | `CommandPickerPanel`, `showCommandPicker`, `filterAgentCommands`, `buildCommandCompletions`, `parseInlineCommand`, `DEFAULT_DENYLISTED_COMMANDS` | Shared `Commands...` searchable TUI picker (`Input` + `SelectList` + `fuzzyFilter`, RPC fallback), `/` and `$` command/skill normalization & denylisting, 4-way argument collection, first-class inline dispatch, and non-blocking `getArgumentCompletions`. |
| **Settings** | `AgentSettingsCapability`, `AgentSettingsPanel`, `LazySelectSubmenu`, `showAgentSettings` | Native list with inline toggles, lazy searchable submenus, and direct selection in RPC. Changes save immediately under the adapter namespace in `<agent-dir>/settings.json` (normally `~/.pi/agent/settings.json`). |
| **UI & Formatting** | `AgentLivePanel`, `renderMessageCard`, `renderToolCall`, `renderToolResult`, `getToolTimerText`, `MarkdownPreviewComponent`, `promptPermissionSelect`, `printDelegationResult` | Spinner + `Ctrl+O` step/plan expand + `Enter` steering + `Esc` cancel; single-box Markdown cards with diff stats, token badges, and USD cost; leak-safe live tool timers; RPC dialog fallbacks. |
| **Context Sharing** | `buildContextPreamble`, `ContextTracker`, `withContext`, `isSlashCommandTask`, `buildContextContent`, `truncateForLlm`, `formatContextLine` | Bounded (~24k chars), secret-redacted, incremental Pi conversation transcript sharing per warm session (with slash-command-safe ordering and `skipContext` support), plus 50 KB-safe LLM output truncation. |
| **Interactive Questions** | `collectAgentQuestions`, `buildQuestionField`, `runDelegationLoop`, `mergeDelegationRounds`, `formatQuestionAnswers` | Bottom-docked `@pi-contrib/pi-tui` question panels (including native `secret: true` masked inputs) with automatic RPC fallback, supporting both mid-turn callbacks and post-turn multi-round loops. |
| **Code Reviews** | `reviewTargetSchema`, `resolveToolReviewTarget`, `formatReviewTargetLabel`, `listGitBranches`, `listRecentCommits`, `showReviewPicker` | Shared git branch/commit discovery and interactive target picker (`uncommittedChanges`, `baseBranch`, `commit`, `custom`) for adapters that opt into `review`. |
| **Transport Utilities** | `AgentError`, `isCancelledError`, `redactSecrets`, `sanitizeExcerpt`, `shortenPath`, `combineSignals`, `PausableDeadline`, `StdioJsonlProcess`, `killChildGroup`, `waitForExit`, `parseUnifiedDiffSummary` | Protocol-agnostic subprocess lifecycle (`SIGTERM` → `SIGKILL` process-group teardown), ref-counted pausable turn timers (pause during user approval/question prompts), credential redaction, and unified diff summaries. |
| **`pi-tui` Re-exports** | `askQuestions`, `defineQuestions`, `question`, `splitRecommended`, `AskPanel` | Re-exported from `@pi-contrib/pi-tui` so adapter repos only need to depend on `@pi-contrib/pi-agent`. |

## Installation

Pin to a release tag on GitHub (no registry login required for `pi install git:...`):

```json
"dependencies": {
  "@pi-contrib/pi-agent": "github:pi-contrib/pi-agent#v0.1.0"
}
```

Or install from GitHub Packages after configuring npm auth for `npm.pkg.github.com` and the `@pi-contrib` scope:

```sh
npm install @pi-contrib/pi-agent
```

The compiled `dist/` is committed so git installs require no build step; CI fails if `dist/` is out of sync with `src/`. `@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, and `typebox` are peer dependencies provided by Pi at runtime.

## Development

Use Node.js 22 locally or enter the Nix dev shell with `nix develop`:

```sh
npm ci --ignore-scripts
npm run check
npm run lint
npm test
npm run check:dist
npm pack --dry-run
nix flake check
```

Commit the rebuilt `dist/` together with any `src/` change. Release Please opens release PRs from conventional commits on `main`; merging one updates the manifest and changelog, tags `vX.Y.Z`, creates a GitHub Release, and publishes `@pi-contrib/pi-agent` to GitHub Packages after CI passes.

## License

MIT.
