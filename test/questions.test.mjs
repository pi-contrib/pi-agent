import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildQuestionField,
  collectAgentQuestions,
  formatQuestionAnswers,
  mergeDelegationRounds,
  runDelegationLoop,
} from "../dist/index.js";

test("buildQuestionField maps secret text, single-select, and multi-select questions", () => {
  const secretField = buildQuestionField({
    id: "api_key",
    question: "Enter API key",
    options: [],
    secret: true,
  });
  assert.equal(secretField.kind, "text");
  assert.equal(secretField.secret, true);

  const selectField = buildQuestionField({
    id: "db",
    header: "Database",
    question: "Pick a database",
    options: [
      { label: "Postgres (Recommended)", description: "Relational" },
      { label: "SQLite" },
    ],
  });
  assert.equal(selectField.kind, "select");
  assert.equal(selectField.badge, "Database");
  assert.equal(selectField.options[0].recommended, true);
  assert.equal(selectField.options[0].label, "Postgres");

  const multiField = buildQuestionField({
    id: "feats",
    question: "Pick features",
    multiSelect: true,
    options: [{ label: "Auth" }, { label: "Billing" }],
  });
  assert.equal(multiField.kind, "multiselect");
});

test("collectAgentQuestions runs via RPC fallback and returns structured answers", async () => {
  const rpcCtx = {
    mode: "rpc",
    hasUI: true,
    ui: {
      select: async (_title, options) => options[0],
      input: async () => "my-value",
      editor: async () => "my-value",
      confirm: async () => true,
      notify: () => {},
    },
  };

  const collected = await collectAgentQuestions(
    [
      {
        id: "q1",
        question: "Which mode?",
        options: [{ label: "Fast (Recommended)" }, { label: "Thorough" }],
      },
      {
        id: "q2",
        question: "Project name?",
        options: [],
      },
    ],
    rpcCtx,
    { agentName: "Codex", signal: undefined },
  );

  assert.ok(collected);
  assert.equal(collected.status, "completed");
  assert.equal(collected.answersById.q1, "Fast");
  assert.equal(collected.answersById.q2, "my-value");
  assert.match(collected.prompt, /1\. Which mode\?\n {3}Answer: Fast/);
});

test("formatQuestionAnswers indents multiline answers and runDelegationLoop merges rounds", async () => {
  const formatted = formatQuestionAnswers([
    { question: "Notes?", answer: "line 1\nline 2" },
  ]);
  assert.equal(
    formatted,
    "Answers to your questions:\n1. Notes?\n   Answer: line 1\n           line 2",
  );

  const rpcCtx = {
    mode: "rpc",
    hasUI: true,
    ui: {
      select: async (_title, options) => options[0],
      input: async () => "",
      editor: async () => "",
      confirm: async () => true,
      notify: () => {},
    },
  };

  let calls = 0;
  const loop = await runDelegationLoop({
    agentName: "Antigravity",
    initialTask: "Build login",
    ctx: rpcCtx,
    signal: undefined,
    allowQuestions: true,
    runTurn: async ({ roundIndex }) => {
      calls += 1;
      if (roundIndex === 0) {
        return {
          text: "Need one detail.",
          status: "end_turn",
          activities: ["● Asking questions"],
          durationMs: 100,
          questions: [
            {
              id: "q1",
              question: "OAuth provider?",
              options: [{ label: "Google" }, { label: "GitHub" }],
            },
          ],
        };
      }
      return {
        text: "Implemented Google OAuth.",
        status: "end_turn",
        activities: ["● Edited (auth.ts)"],
        durationMs: 250,
        questions: [],
      };
    },
  });

  assert.equal(calls, 2);
  assert.equal(loop.dismissedQuestions, false);
  const merged = mergeDelegationRounds(loop.rounds, loop.answerPrompts);
  assert.equal(merged.durationMs, 350);
  assert.deepEqual(merged.activities, [
    "● Asking questions",
    "● Edited (auth.ts)",
  ]);
  assert.match(merged.text, /Need one detail\./);
  assert.match(merged.text, /User answered:/);
  assert.match(merged.text, /Implemented Google OAuth\./);
});
