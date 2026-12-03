# pi-agent

> Shared delegation runtime, TUI components, context sharing, code review pickers, and subprocess transport utilities for [Pi](https://pi.dev) external-agent extensions (`pi-antigravity`, `pi-codex`, `pi-claude`, and custom adapters).

## What It Provides

- **`createAgentExtension(adapter)`** — Opinionated extension factory that wires session lifecycle hooks (`session_start`, `session_tree`, `session_shutdown`), lazy warm `SessionManager`, tool registration, slash command + action menu loop, `pi-tui` `form`-layout settings, live streaming panel, print-mode output, and silent `CustomMessage` injection.
- **UI & formatting primitives** — `AgentLivePanel` (spinner, `ctrl+o` expand, optional plan checklist and `enter` mid-turn steering), `renderMessageCard`, `renderToolCall`, `renderToolResult` (with leak-safe `missedTicks` timer cleanup), `MarkdownPreviewComponent`, `printDelegationResult`, and `promptPermissionSelect`.
- **Conversation context sharing** — `buildContextPreamble`, `ContextTracker`, `withContext`, `buildContextContent`, `truncateForLlm`, and `formatContextLine`.
- **Interactive questions** — `collectAgentQuestions` (powered by `@pi-contrib/pi-tui`, including masked `secret: true` inputs) and `runDelegationLoop` for post-turn multi-round question flows.
- **Code review helpers** — `reviewTargetSchema`, `resolveToolReviewTarget`, `formatReviewTargetLabel`, `listGitBranches`, `listRecentCommits`, and `showReviewPicker`.
- **Transport utilities** — `AgentError`, `redactSecrets`, `sanitizeExcerpt`, `shortenPath`, `combineSignals`, `PausableDeadline`, `StdioJsonlProcess`, and `parseUnifiedDiffSummary`.
- **Re-exported `@pi-contrib/pi-tui` builders** — `askQuestions`, `defineQuestions`, `question`, `splitRecommended`, and `AskPanel` so adapter repos only need to depend on `@pi-contrib/pi-agent`.

## Installation

```json
"dependencies": {
  "@pi-contrib/pi-agent": "github:pi-contrib/pi-agent#v0.1.0"
}
```

The compiled `dist/` is committed so git installs require no build step; CI fails if `dist/` is out of sync with `src/`.

## Development

```bash
npm install
npm run check
npm run lint
npm test
npm run check:dist
npm pack --dry-run
```

## License

MIT.
