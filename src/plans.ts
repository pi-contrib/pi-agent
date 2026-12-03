import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const PLANS_DIR_REL = ".agents/plans";
export const MAX_PLAN_FILE_BYTES = 1024 * 1024; // 1 MiB

export type PlanArtifactInput =
  | {
      kind: "file";
      /** External file path (absolute or ~/...) to mirror into .agents/plans/. */
      sourcePath: string;
      /** Optional inline fallback content if sourcePath is missing or unreadable. */
      fallbackContent?: string;
      /** Optional extra stem/label for filename generation. */
      label?: string;
    }
  | {
      kind: "inline";
      /** Markdown plan content to persist into .agents/plans/. */
      content: string;
      /** Optional extra stem/label for filename generation. */
      label?: string;
      /** Optional per-session key to update an inline plan in place. */
      sourceKey?: string;
    };

export type MaterializePlansOptions = {
  session: object;
  cwd: string;
  agentSlug: string;
  task: string;
  text: string;
  artifacts: readonly PlanArtifactInput[];
  now?: Date;
};

export type MaterializePlansResult = {
  planFiles: string[];
  rewrittenText: string;
};

const excludedCwds = new Set<string>();
const excludeInFlight = new Map<string, Promise<void>>();

/**
 * Lazily append `<relToRepo>/.agents/plans/` to `.git/info/exclude` if `cwd` is
 * inside a git repository and the directory is neither tracked nor already
 * ignored. Never throws.
 */
export async function ensurePlansGitExclude(cwd: string): Promise<void> {
  const resolvedCwd = resolve(cwd);
  if (excludedCwds.has(resolvedCwd)) return;
  const existing = excludeInFlight.get(resolvedCwd);
  if (existing) {
    await existing;
    return;
  }

  const run = (async () => {
    try {
      const [{ stdout: topOut }, { stdout: excludeOut }] = await Promise.all([
        execFileAsync("git", ["rev-parse", "--show-toplevel"], {
          cwd: resolvedCwd,
          timeout: 3_000,
        }),
        execFileAsync("git", ["rev-parse", "--git-path", "info/exclude"], {
          cwd: resolvedCwd,
          timeout: 3_000,
        }),
      ]);
      const repoRoot = topOut.trim();
      const rawExcludePath = excludeOut.trim();
      if (!repoRoot || !rawExcludePath) return;

      const plansAbs = resolve(resolvedCwd, PLANS_DIR_REL);
      const relToRepo = relative(repoRoot, plansAbs).replace(/\\/g, "/");
      if (!relToRepo || relToRepo.startsWith("..") || isAbsolute(relToRepo)) {
        return;
      }

      // Skip if anything under .agents/plans is already tracked.
      const { stdout: trackedOut } = await execFileAsync(
        "git",
        ["ls-files", "--", relToRepo],
        { cwd: repoRoot, timeout: 3_000 },
      );
      if (trackedOut.trim().length > 0) {
        excludedCwds.add(resolvedCwd);
        return;
      }

      // Skip if .agents/plans/ is already ignored by .gitignore or global/info exclude.
      const alreadyIgnored = await execFileAsync(
        "git",
        ["check-ignore", "-q", "--", `${relToRepo}/`],
        { cwd: repoRoot, timeout: 3_000 },
      )
        .then(() => true)
        .catch(() => false);
      if (alreadyIgnored) {
        excludedCwds.add(resolvedCwd);
        return;
      }

      const excludeFile = isAbsolute(rawExcludePath)
        ? rawExcludePath
        : resolve(resolvedCwd, rawExcludePath);
      const pattern = `/${relToRepo}/`;
      let current = "";
      try {
        current = await readFile(excludeFile, "utf8");
      } catch {
        current = "";
      }

      const lines = current.split(/\r?\n/).map((line) => line.trim());
      if (
        lines.includes(pattern) ||
        lines.includes(`${relToRepo}/`) ||
        lines.includes(relToRepo) ||
        lines.includes(`/${relToRepo}`)
      ) {
        excludedCwds.add(resolvedCwd);
        return;
      }

      await mkdir(dirname(excludeFile), { recursive: true });
      const prefix = current.length === 0 || current.endsWith("\n") ? "" : "\n";
      await writeFile(excludeFile, `${current}${prefix}${pattern}\n`, "utf8");
      excludedCwds.add(resolvedCwd);
    } catch {
      // Best-effort only: non-git dirs or read-only .git dirs should never fail a turn.
    }
  })();

  excludeInFlight.set(resolvedCwd, run);
  try {
    await run;
  } finally {
    excludeInFlight.delete(resolvedCwd);
  }
}

function formatTimestamp(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}

function slugify(value: string, maxLength = 48): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned) return "";
  if (cleaned.length <= maxLength) return cleaned;
  const sliced = cleaned.slice(0, maxLength).replace(/-+$/g, "");
  return sliced || cleaned.slice(0, maxLength);
}

function stripLeadingCommand(task: string): string {
  return task
    .trim()
    .replace(/^(?:\/|\$)[^\s/]+(?:\s+|$)/, "")
    .trim();
}

/**
 * Build a deterministic, human-readable plan filename:
 * `YYYY-MM-DD-HHMM-<agentSlug>-<slug>.md`.
 */
export function buildPlanFilename(options: {
  agentSlug: string;
  task: string;
  sourceBasename?: string;
  now?: Date;
}): string {
  const timestamp = formatTimestamp(options.now ?? new Date());
  const agent = slugify(options.agentSlug, 20) || "agent";
  const taskSlug = slugify(stripLeadingCommand(options.task), 48);

  const rawStem = options.sourceBasename
    ? options.sourceBasename.replace(/\.md$/i, "")
    : "";
  const stemSlug = slugify(rawStem, 32);

  let combined = taskSlug;
  if (stemSlug && stemSlug !== "plan") {
    if (!combined || combined === "plan") {
      combined = stemSlug;
    } else if (!combined.includes(stemSlug)) {
      combined = slugify(`${combined}-${stemSlug}`, 64);
    }
  }
  if (!combined) combined = "plan";

  return `${timestamp}-${agent}-${combined}.md`;
}

function expandHome(filePath: string): string {
  if (filePath === "~") return homedir();
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
    return resolve(homedir(), filePath.slice(2));
  }
  return filePath;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Rewrite mirrored out-of-repo file paths and `file://` URLs in `text` to point
 * to the repo-relative `.agents/plans/...` copy.
 */
export function rewritePlanPathsInText(
  text: string,
  cwd: string,
  replacements: ReadonlyArray<{ sourcePath: string; repoRelPath: string }>,
): string {
  if (!text || replacements.length === 0) return text;

  const home = homedir();
  type Candidate = {
    source: string;
    repoRelPath: string;
    absDest: string;
  };
  const candidates: Candidate[] = [];
  const seen = new Set<string>();

  for (const item of replacements) {
    const absDest = resolve(cwd, item.repoRelPath);
    const expanded = expandHome(item.sourcePath);
    const resolved = isAbsolute(expanded) ? expanded : resolve(cwd, expanded);
    const forms = new Set<string>([item.sourcePath, expanded, resolved]);
    if (resolved.startsWith(`${home}/`)) {
      forms.add(`~/${resolved.slice(home.length + 1)}`);
    }
    for (const form of forms) {
      if (!form) continue;
      const key = `${form}\0${item.repoRelPath}`;
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push({
        source: form,
        repoRelPath: item.repoRelPath,
        absDest,
      });
    }
  }

  // Replace longest paths first to avoid partial prefix matches.
  candidates.sort((a, b) => b.source.length - a.source.length);

  let updated = text;
  for (const { source, repoRelPath, absDest } of candidates) {
    const encoded = encodeURI(source);
    const urlVariants = encoded === source ? [source] : [source, encoded];
    for (const variant of urlVariants) {
      const fileUrlRe = new RegExp(
        `file://${escapeRegExp(variant)}(#L\\d+(?:-L?\\d+)?)?`,
        "g",
      );
      updated = updated.replace(
        fileUrlRe,
        (_match, anchor: string | undefined) =>
          `file://${absDest}${anchor ?? ""}`,
      );
    }

    const rawPathRe = new RegExp(
      `(?<![A-Za-z0-9_./~-])${escapeRegExp(source)}(?![A-Za-z0-9_./-])`,
      "g",
    );
    updated = updated.replace(rawPathRe, repoRelPath);
  }

  return updated;
}

function pickUniquePlanRelPath(
  cwd: string,
  baseFilename: string,
  reserved: ReadonlySet<string>,
): string {
  const stem = baseFilename.replace(/\.md$/i, "");
  for (let index = 1; index < 1000; index += 1) {
    const candidateName = index === 1 ? `${stem}.md` : `${stem}-${index}.md`;
    const relPath = `${PLANS_DIR_REL}/${candidateName}`;
    if (!reserved.has(relPath) && !existsSync(resolve(cwd, relPath))) {
      return relPath;
    }
  }
  return `${PLANS_DIR_REL}/${stem}-${Date.now()}.md`;
}

/**
 * Per-session store that mirrors external plan/artifact files and persists
 * inline plans into `<cwd>/.agents/plans/`, keeping revisions in place within
 * the same warm session.
 */
export class PlanStore {
  private readonly sessionMaps = new WeakMap<object, Map<string, string>>();

  private getSessionMap(session: object): Map<string, string> {
    let map = this.sessionMaps.get(session);
    if (!map) {
      map = new Map<string, string>();
      this.sessionMaps.set(session, map);
    }
    return map;
  }

  async materialize(
    options: MaterializePlansOptions,
  ): Promise<MaterializePlansResult> {
    if (options.artifacts.length === 0) {
      return { planFiles: [], rewrittenText: options.text };
    }

    const sessionMap = this.getSessionMap(options.session);
    const plansAbsDir = resolve(options.cwd, PLANS_DIR_REL);
    const reserved = new Set<string>(sessionMap.values());
    const planFiles: string[] = [];
    const seenPlanFiles = new Set<string>();
    const replacements: Array<{ sourcePath: string; repoRelPath: string }> = [];
    let dirPrepared = false;

    const addPlanFile = (relPath: string) => {
      if (!seenPlanFiles.has(relPath)) {
        seenPlanFiles.add(relPath);
        planFiles.push(relPath);
      }
    };

    const prepareDir = async (): Promise<boolean> => {
      if (dirPrepared) return true;
      try {
        await ensurePlansGitExclude(options.cwd);
        await mkdir(plansAbsDir, { recursive: true });
        dirPrepared = true;
        return true;
      } catch {
        return false;
      }
    };

    for (const artifact of options.artifacts) {
      if (artifact.kind === "file") {
        const expanded = expandHome(artifact.sourcePath.trim());
        if (!expanded) continue;
        const resolvedSource = isAbsolute(expanded)
          ? expanded
          : resolve(options.cwd, expanded);

        // If the file is already inside <cwd>/.agents/plans/, record it without copying.
        const relToPlans = relative(plansAbsDir, resolvedSource);
        if (
          relToPlans &&
          !relToPlans.startsWith("..") &&
          !isAbsolute(relToPlans) &&
          /\.md$/i.test(resolvedSource)
        ) {
          try {
            const info = await stat(resolvedSource);
            if (
              info.isFile() &&
              info.size > 0 &&
              info.size <= MAX_PLAN_FILE_BYTES
            ) {
              addPlanFile(`${PLANS_DIR_REL}/${relToPlans.replace(/\\/g, "/")}`);
            }
          } catch {
            // ignore missing file
          }
          continue;
        }

        if (!/\.md$/i.test(resolvedSource)) continue;

        let content: string | undefined;
        let canonicalSource = resolvedSource;
        try {
          const info = await stat(resolvedSource);
          if (info.isFile() && info.size <= MAX_PLAN_FILE_BYTES) {
            const raw = await readFile(resolvedSource, "utf8");
            if (raw.trim()) content = raw;
          }
          canonicalSource = await realpath(resolvedSource).catch(
            () => resolvedSource,
          );
        } catch {
          content = undefined;
        }

        if (!content && artifact.fallbackContent?.trim()) {
          content = artifact.fallbackContent;
        }
        if (!content) continue;

        if (!(await prepareDir())) continue;

        const sourceKey = `file:${canonicalSource}`;
        let repoRelPath = sessionMap.get(sourceKey);
        if (!repoRelPath) {
          const filename = buildPlanFilename({
            agentSlug: options.agentSlug,
            task: options.task,
            sourceBasename: artifact.label ?? basename(resolvedSource),
            now: options.now,
          });
          repoRelPath = pickUniquePlanRelPath(options.cwd, filename, reserved);
          sessionMap.set(sourceKey, repoRelPath);
          reserved.add(repoRelPath);
        }

        try {
          await writeFile(resolve(options.cwd, repoRelPath), content, "utf8");
          addPlanFile(repoRelPath);
          replacements.push({ sourcePath: artifact.sourcePath, repoRelPath });
          if (canonicalSource !== artifact.sourcePath) {
            replacements.push({ sourcePath: canonicalSource, repoRelPath });
          }
        } catch {
          // Best-effort only
        }
        continue;
      }

      // kind === "inline"
      if (!artifact.content.trim()) continue;
      if (!(await prepareDir())) continue;

      const sourceKey =
        artifact.sourceKey ?? `inline:${artifact.label ?? "plan"}`;
      let repoRelPath = sessionMap.get(sourceKey);
      if (!repoRelPath) {
        const filename = buildPlanFilename({
          agentSlug: options.agentSlug,
          task: options.task,
          sourceBasename: artifact.label,
          now: options.now,
        });
        repoRelPath = pickUniquePlanRelPath(options.cwd, filename, reserved);
        sessionMap.set(sourceKey, repoRelPath);
        reserved.add(repoRelPath);
      }

      try {
        await writeFile(
          resolve(options.cwd, repoRelPath),
          artifact.content,
          "utf8",
        );
        addPlanFile(repoRelPath);
      } catch {
        // Best-effort only
      }
    }

    const rewrittenText = rewritePlanPathsInText(
      options.text,
      options.cwd,
      replacements,
    );
    return { planFiles, rewrittenText };
  }
}
