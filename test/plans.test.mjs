import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import {
  buildPlanFilename,
  ensurePlansGitExclude,
  PLANS_DIR_REL,
  PlanStore,
  rewritePlanPathsInText,
} from "../dist/index.js";

const execFileAsync = promisify(execFile);

test("buildPlanFilename formats timestamp, agent, slug, and strips leading slash/skill tokens", () => {
  const now = new Date(2026, 11, 3, 14, 5); // 2026-12-03 14:05 local time
  assert.equal(
    buildPlanFilename({
      agentSlug: "codex",
      task: "/plan Add OAuth2 login!",
      now,
    }),
    "2026-12-03-1405-codex-add-oauth2-login.md",
  );
  assert.equal(
    buildPlanFilename({
      agentSlug: "agy",
      task: "/plan Add OAuth",
      sourceBasename: "implementation_plan.md",
      now,
    }),
    "2026-12-03-1405-agy-add-oauth-implementation-plan.md",
  );
  assert.equal(
    buildPlanFilename({
      agentSlug: "claude",
      task: "/plan",
      sourceBasename: "plan.md",
      now,
    }),
    "2026-12-03-1405-claude-plan.md",
  );
});

test("rewritePlanPathsInText rewrites file:// URLs (preserving anchors), raw paths, and ~/ paths", () => {
  const cwd = "/repo/project";
  const sourcePath =
    "/Users/dev/.gemini/antigravity-cli/brain/123/implementation_plan.md";
  const repoRelPath =
    ".agents/plans/2026-12-03-1405-agy-implementation-plan.md";
  const text = [
    `See [plan](file://${sourcePath}#L10-L25) and`,
    `raw ${sourcePath} for details.`,
  ].join(" ");

  const rewritten = rewritePlanPathsInText(text, cwd, [
    { sourcePath, repoRelPath },
  ]);
  assert.equal(
    rewritten,
    `See [plan](file://${cwd}/${repoRelPath}#L10-L25) and raw ${repoRelPath} for details.`,
  );
});

test("ensurePlansGitExclude adds /.agents/plans/ once, skips .gitignore'd or tracked dirs, and tolerates non-git dirs", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-plans-git-"));
  try {
    // 1. Non-git directory is a safe no-op
    const nonGit = join(root, "non-git");
    mkdirSync(nonGit, { recursive: true });
    await ensurePlansGitExclude(nonGit);

    // 2. Normal git repo: adds /.agents/plans/ to .git/info/exclude once
    const repo = join(root, "repo");
    mkdirSync(repo, { recursive: true });
    await execFileAsync("git", ["init"], { cwd: repo });
    await ensurePlansGitExclude(repo);
    const excludePath = join(repo, ".git", "info", "exclude");
    const first = readFileSync(excludePath, "utf8");
    assert.match(first, /^\/\.agents\/plans\/$/m);

    await ensurePlansGitExclude(repo);
    const second = readFileSync(excludePath, "utf8");
    assert.equal(second, first);

    // 3. Repo already ignoring .agents/plans/ in .gitignore: leaves info/exclude untouched
    const ignoredRepo = join(root, "ignored-repo");
    mkdirSync(ignoredRepo, { recursive: true });
    await execFileAsync("git", ["init"], { cwd: ignoredRepo });
    writeFileSync(join(ignoredRepo, ".gitignore"), ".agents/plans/\n", "utf8");
    await ensurePlansGitExclude(ignoredRepo);
    const ignoredExclude = readFileSync(
      join(ignoredRepo, ".git", "info", "exclude"),
      "utf8",
    );
    assert.doesNotMatch(ignoredExclude, /\.agents\/plans/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("PlanStore mirrors external files, updates in-place per session, handles collisions, and skips invalid files", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-plan-store-"));
  const repo = join(root, "repo");
  const extDir = join(root, "external");
  mkdirSync(repo, { recursive: true });
  mkdirSync(extDir, { recursive: true });
  await execFileAsync("git", ["init"], { cwd: repo });

  try {
    const store = new PlanStore();
    const sessionA = {};
    const sessionB = {};
    const now = new Date(2026, 11, 3, 15, 30);

    const extPlan = join(extDir, "implementation_plan.md");
    writeFileSync(extPlan, "# Plan v1\n\nStep 1", "utf8");
    const nonMd = join(extDir, "notes.txt");
    writeFileSync(nonMd, "ignore me", "utf8");
    const emptyMd = join(extDir, "empty.md");
    writeFileSync(emptyMd, "   \n", "utf8");

    // 1. First materialization in sessionA
    const first = await store.materialize({
      session: sessionA,
      cwd: repo,
      agentSlug: "agy",
      task: "/plan Add caching",
      text: `Done: [plan](file://${extPlan}#L1-L3) (${extPlan})`,
      artifacts: [
        { kind: "file", sourcePath: extPlan },
        { kind: "file", sourcePath: nonMd },
        { kind: "file", sourcePath: emptyMd },
        { kind: "file", sourcePath: join(extDir, "missing.md") },
      ],
      now,
    });

    assert.equal(first.planFiles.length, 1);
    const expectedRel = `${PLANS_DIR_REL}/2026-12-03-1530-agy-add-caching-implementation-plan.md`;
    assert.equal(first.planFiles[0], expectedRel);
    assert.equal(
      readFileSync(join(repo, expectedRel), "utf8"),
      "# Plan v1\n\nStep 1",
    );
    assert.match(
      first.rewrittenText,
      new RegExp(`file://${join(repo, expectedRel)}#L1-L3`),
    );
    assert.match(first.rewrittenText, new RegExp(`\\(${expectedRel}\\)`));

    // 2. Revision in same sessionA updates the same file in place
    writeFileSync(extPlan, "# Plan v2\n\nUpdated", "utf8");
    const revised = await store.materialize({
      session: sessionA,
      cwd: repo,
      agentSlug: "agy",
      task: "Revise plan",
      text: `Updated ${extPlan}`,
      artifacts: [{ kind: "file", sourcePath: extPlan }],
      now,
    });
    assert.deepEqual(revised.planFiles, [expectedRel]);
    assert.equal(
      readFileSync(join(repo, expectedRel), "utf8"),
      "# Plan v2\n\nUpdated",
    );

    // 3. New sessionB with the same task/timestamp gets a -2 suffix instead of overwriting
    const secondSession = await store.materialize({
      session: sessionB,
      cwd: repo,
      agentSlug: "agy",
      task: "/plan Add caching",
      text: `New ${extPlan}`,
      artifacts: [{ kind: "file", sourcePath: extPlan }],
      now,
    });
    const expectedRel2 = `${PLANS_DIR_REL}/2026-12-03-1530-agy-add-caching-implementation-plan-2.md`;
    assert.deepEqual(secondSession.planFiles, [expectedRel2]);
    assert.ok(existsSync(join(repo, expectedRel2)));

    // 4. File already inside .agents/plans/ is recorded without copying
    const inRepo = await store.materialize({
      session: sessionB,
      cwd: repo,
      agentSlug: "claude",
      task: "Already in repo",
      text: "ok",
      artifacts: [{ kind: "file", sourcePath: join(repo, expectedRel) }],
      now,
    });
    assert.deepEqual(inRepo.planFiles, [expectedRel]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("PlanStore gracefully handles unwritable cwd", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-plan-ro-"));
  const readOnlyDir = join(root, "ro");
  mkdirSync(readOnlyDir, { recursive: true });
  chmodSync(readOnlyDir, 0o555);
  try {
    const store = new PlanStore();
    const res = await store.materialize({
      session: {},
      cwd: readOnlyDir,
      agentSlug: "codex",
      task: "/plan test",
      text: "# Plan",
      artifacts: [{ kind: "inline", content: "# Plan" }],
    });
    assert.deepEqual(res, { planFiles: [], rewrittenText: "# Plan" });
  } finally {
    chmodSync(readOnlyDir, 0o755);
    rmSync(root, { recursive: true, force: true });
  }
});
