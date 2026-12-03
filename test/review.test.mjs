import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatReviewTargetLabel,
  resolveToolReviewTarget,
  showReviewPicker,
} from "../dist/index.js";

test("resolveToolReviewTarget validates all target variants", () => {
  assert.deepEqual(
    resolveToolReviewTarget({ target: "uncommittedChanges" }, undefined),
    { type: "uncommittedChanges" },
  );
  assert.deepEqual(
    resolveToolReviewTarget(
      { target: "baseBranch", branch: "main" },
      undefined,
    ),
    { type: "baseBranch", branch: "main" },
  );
  assert.ok(
    "error" in resolveToolReviewTarget({ target: "baseBranch" }, undefined),
  );
  assert.deepEqual(
    resolveToolReviewTarget(
      { target: "commit", sha: "abc12345", title: "fix" },
      undefined,
    ),
    { type: "commit", sha: "abc12345", title: "fix" },
  );
  assert.ok(
    "error" in resolveToolReviewTarget({ target: "commit" }, undefined),
  );
  assert.deepEqual(
    resolveToolReviewTarget({ target: "custom" }, "Check security"),
    { type: "custom", instructions: "Check security" },
  );
  assert.ok("error" in resolveToolReviewTarget({ target: "custom" }, ""));
});

test("formatReviewTargetLabel produces clean single-line labels", () => {
  assert.equal(
    formatReviewTargetLabel({ type: "uncommittedChanges" }),
    "Code review: uncommitted changes",
  );
  assert.equal(
    formatReviewTargetLabel({ type: "baseBranch", branch: "main" }),
    "Code review: vs main",
  );
  assert.equal(
    formatReviewTargetLabel({
      type: "commit",
      sha: "1234567890abcdef",
      title: "Add tests",
    }),
    "Code review: 12345678 (Add tests)",
  );
});

test("showReviewPicker handles uncommitted changes and custom instructions", async () => {
  const uncommitted = await showReviewPicker(
    {
      cwd: process.cwd(),
      ui: {
        select: async () => "Uncommitted changes",
        input: async () => undefined,
        editor: async () => undefined,
      },
    },
    "Codex",
  );
  assert.deepEqual(uncommitted, { type: "uncommittedChanges" });

  const custom = await showReviewPicker(
    {
      cwd: process.cwd(),
      ui: {
        select: async () => "Custom review instructions...",
        input: async () => undefined,
        editor: async () => "Audit error handling",
      },
    },
    "Claude",
  );
  assert.deepEqual(custom, {
    type: "custom",
    instructions: "Audit error handling",
  });
});
