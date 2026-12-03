import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Type } from "typebox";
import { sanitizeExcerpt } from "./transport.js";
const execFileAsync = promisify(execFile);
export const reviewTargetSchema = Type.Object({
    target: Type.Union([
        Type.Literal("uncommittedChanges"),
        Type.Literal("baseBranch"),
        Type.Literal("commit"),
        Type.Literal("custom"),
    ]),
    branch: Type.Optional(Type.String({
        description: "Base branch name when target is 'baseBranch'.",
    })),
    sha: Type.Optional(Type.String({
        description: "Commit SHA when target is 'commit'.",
    })),
    title: Type.Optional(Type.String({
        description: "Optional commit subject/label when target is 'commit'.",
    })),
    instructions: Type.Optional(Type.String({
        description: "Custom review instructions when target is 'custom'.",
    })),
});
export function formatReviewTargetLabel(target) {
    switch (target.type) {
        case "uncommittedChanges":
            return "Code review: uncommitted changes";
        case "baseBranch":
            return `Code review: vs ${target.branch}`;
        case "commit":
            return target.title
                ? `Code review: ${target.sha.slice(0, 8)} (${sanitizeExcerpt(target.title, 60)})`
                : `Code review: commit ${target.sha.slice(0, 8)}`;
        case "custom":
            return `Code review: ${sanitizeExcerpt(target.instructions, 80)}`;
    }
}
export function resolveToolReviewTarget(review, fallbackTask) {
    if (review.target === "uncommittedChanges") {
        return { type: "uncommittedChanges" };
    }
    if (review.target === "baseBranch") {
        const branch = review.branch?.trim();
        if (!branch) {
            return {
                error: "review.branch is required when review.target is 'baseBranch'.",
            };
        }
        return { type: "baseBranch", branch };
    }
    if (review.target === "commit") {
        const sha = review.sha?.trim();
        if (!sha) {
            return {
                error: "review.sha is required when review.target is 'commit'.",
            };
        }
        return { type: "commit", sha, title: review.title ?? null };
    }
    const instructions = review.instructions?.trim() || fallbackTask?.trim();
    if (!instructions) {
        return {
            error: "review.instructions (or task) is required when review.target is 'custom'.",
        };
    }
    return { type: "custom", instructions };
}
export async function listGitBranches(cwd) {
    try {
        const [branchesRes, headRes] = await Promise.all([
            execFileAsync("git", ["branch", "--format=%(refname:short)"], {
                cwd,
                timeout: 3_000,
            }),
            execFileAsync("git", ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], { cwd, timeout: 3_000 }).catch(() => ({ stdout: "" })),
        ]);
        const defaultBranch = headRes.stdout.trim().replace(/^origin\//, "");
        const branches = branchesRes.stdout
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean);
        const unique = [...new Set(branches)];
        const priority = [defaultBranch, "main", "master"].filter(Boolean);
        unique.sort((a, b) => {
            const ia = priority.indexOf(a);
            const ib = priority.indexOf(b);
            if (ia !== -1 || ib !== -1) {
                if (ia === -1)
                    return 1;
                if (ib === -1)
                    return -1;
                return ia - ib;
            }
            return a.localeCompare(b);
        });
        return unique;
    }
    catch {
        return [];
    }
}
export async function listRecentCommits(cwd) {
    try {
        const { stdout } = await execFileAsync("git", ["log", "-n", "10", "--pretty=format:%h\t%s"], { cwd, timeout: 3_000 });
        return stdout
            .split("\n")
            .map((line) => {
            const [sha, ...rest] = line.split("\t");
            return { sha: sha?.trim() ?? "", title: rest.join("\t").trim() };
        })
            .filter((entry) => entry.sha.length > 0);
    }
    catch {
        return [];
    }
}
/** Interactively pick a code review target (uncommitted, branch, commit, or custom). */
export async function showReviewPicker(ctx, agentName) {
    const choice = await ctx.ui.select(`Select ${agentName} review target`, [
        "Uncommitted changes",
        "Against a base branch...",
        "Recent commit...",
        "Custom review instructions...",
    ]);
    if (!choice)
        return undefined;
    if (choice === "Uncommitted changes") {
        return { type: "uncommittedChanges" };
    }
    if (choice === "Against a base branch...") {
        const branches = await listGitBranches(ctx.cwd);
        let branch;
        if (branches.length > 0) {
            const manualOption = "Type branch name...";
            const picked = await ctx.ui.select("Select base branch", [
                ...branches,
                manualOption,
            ]);
            if (!picked)
                return undefined;
            branch =
                picked === manualOption
                    ? await ctx.ui.input("Base branch name:", "main")
                    : picked;
        }
        else {
            branch = await ctx.ui.input("Base branch name:", "main");
        }
        const trimmed = branch?.trim();
        return trimmed ? { type: "baseBranch", branch: trimmed } : undefined;
    }
    if (choice === "Recent commit...") {
        const commits = await listRecentCommits(ctx.cwd);
        let sha;
        let title = null;
        if (commits.length > 0) {
            const manualOption = "Enter commit SHA...";
            const entries = commits.map((c) => ({
                label: c.title ? `${c.sha} — ${c.title}` : c.sha,
                commit: c,
            }));
            const picked = await ctx.ui.select("Select commit to review", [
                ...entries.map((e) => e.label),
                manualOption,
            ]);
            if (!picked)
                return undefined;
            if (picked === manualOption) {
                sha = await ctx.ui.input("Commit SHA:", "HEAD");
            }
            else {
                const match = entries.find((e) => e.label === picked);
                sha = match?.commit.sha;
                title = match?.commit.title || null;
            }
        }
        else {
            sha = await ctx.ui.input("Commit SHA:", "HEAD");
        }
        const trimmed = sha?.trim();
        return trimmed ? { type: "commit", sha: trimmed, title } : undefined;
    }
    const drafted = await ctx.ui.editor(`Custom ${agentName} review instructions:`);
    const instructions = drafted?.trim();
    return instructions ? { type: "custom", instructions } : undefined;
}
