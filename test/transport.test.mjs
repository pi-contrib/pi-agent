import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AgentError,
  combineSignals,
  isCancelledError,
  PausableDeadline,
  parseUnifiedDiffSummary,
  redactSecrets,
  StdioJsonlProcess,
  sanitizeExcerpt,
  shortenPath,
} from "../dist/index.js";

test("redactSecrets, sanitizeExcerpt, shortenPath, and AgentError", () => {
  const input =
    "ya29.abc123 AIzaSyDummyKey12345 sk-ant-123456789012 sk-123456789012 Bearer my_secret_tok oauth_token=xyz";
  const redacted = redactSecrets(input);
  assert.doesNotMatch(
    redacted,
    /abc123|DummyKey|123456789012|my_secret_tok|xyz/,
  );
  assert.match(redacted, /ya29\.<redacted>/);
  assert.match(redacted, /AIza<redacted>/);
  assert.match(redacted, /sk-ant-<redacted>/);
  assert.match(redacted, /sk-<redacted>/);
  assert.match(redacted, /Bearer <redacted>/);

  assert.equal(sanitizeExcerpt("  hello\n   world  ", 10), "hello w...");
  assert.equal(shortenPath("/repo/src/index.ts", "/repo"), "src/index.ts");
  assert.equal(shortenPath("/other/file.ts", "/repo"), "/other/file.ts");

  const err = new AgentError("cancelled", { cancelled: true });
  assert.equal(isCancelledError(err), true);
  assert.equal(isCancelledError(new AgentError("boom")), false);
});

test("combineSignals aborts when any input signal aborts", () => {
  const a = new AbortController();
  const b = new AbortController();
  const combined = combineSignals(undefined, a.signal, b.signal);
  assert.ok(combined);
  assert.equal(combined.aborted, false);
  b.abort();
  assert.equal(combined.aborted, true);
});

test("PausableDeadline pauses while waiting and resumes afterward", async () => {
  const deadline = new PausableDeadline();
  let timedOut = false;
  deadline.start(60, () => {
    timedOut = true;
  });

  deadline.pause();
  deadline.pause(); // nested pause
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(timedOut, false);

  deadline.resume(); // still paused (depth 1)
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(timedOut, false);

  deadline.clear();
});

test("StdioJsonlProcess exchanges JSONL messages and closes cleanly", async () => {
  const received = [];
  let exited = false;
  const proc = new StdioJsonlProcess({
    command: process.execPath,
    args: [
      "-e",
      `
      const readline = require("node:readline");
      const rl = readline.createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        process.stdout.write(JSON.stringify({ echo: msg.ping }) + "\\n");
      });
      `,
    ],
    cwd: process.cwd(),
    onMessage: (msg) => received.push(msg),
    onError: (err) => {
      throw err;
    },
    onExit: () => {
      exited = true;
    },
  });

  assert.equal(proc.isRunning(), true);
  assert.equal(proc.write({ ping: "hello" }), true);
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(received, [{ echo: "hello" }]);
  await proc.close();
  assert.equal(proc.isRunning(), false);
  assert.equal(exited, false); // suppressed once closed explicitly
});

test("parseUnifiedDiffSummary extracts files and line counts", () => {
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,2 +1,3 @@",
    " keep",
    "-old",
    "+new1",
    "+new2",
  ].join("\n");
  const summary = parseUnifiedDiffSummary(diff);
  assert.deepEqual(summary, {
    diff,
    files: ["src/a.ts"],
    added: 2,
    removed: 1,
  });
  assert.equal(parseUnifiedDiffSummary("   "), undefined);
});
