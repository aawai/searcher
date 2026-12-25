#!/usr/bin/env -S node
// Fails when AGENTS.md names paths, scripts, env variables, a Node version or
// anchors that the repository no longer has, so drift surfaces in the same PR.

import { execFile } from "node:child_process";
import { glob, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import {
    checkGuide,
    checkLinks,
    extractEnvNamesFromDockerfile,
    extractEnvNamesFromDotEnv,
    extractEnvNamesFromScripts,
    extractEnvNamesFromSource,
    isActiveDocPath,
    parseMarkdown,
    pinnedNodeVersions,
    type Problem,
    type RepoFacts,
    resolveRelative,
} from "./agents-guard/guard.ts";

const GUIDE = "AGENTS.md";

const execFileAsync = promisify(execFile);

async function listFiles(root: string, patterns: string[]): Promise<string[]> {
    const { stdout } = await execFileAsync(
        "git",
        [
            "ls-files",
            "--cached",
            "--others",
            "--exclude-standard",
            "--",
            ...patterns,
        ],
        { cwd: root, maxBuffer: 16 * 1024 * 1024 },
    );
    return stdout.split("\n").filter(Boolean);
}

async function readOrNull(path: string): Promise<string | null> {
    try {
        return await readFile(path, "utf8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
        throw error;
    }
}

async function exists(root: string, pattern: string): Promise<boolean> {
    if (pattern.includes("*")) {
        for await (const _ of glob(pattern, { cwd: root })) return true;
        return false;
    }
    try {
        await stat(join(root, pattern));
        return true;
    } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if (code === "ENOENT" || code === "ENOTDIR") return false;
        throw error;
    }
}

async function loadFacts(root: string): Promise<RepoFacts> {
    const config = JSON.parse(
        await readFile(join(root, "package.json"), "utf8"),
    ) as unknown;
    const tasks = new Set<string>();
    const envNames = new Set<string>();
    if (config && typeof config === "object" && !Array.isArray(config)) {
        const declared = (config as Record<string, unknown>).scripts;
        if (declared && typeof declared === "object" && !Array.isArray(declared)) {
            Object.keys(declared).forEach((task) => tasks.add(task));
            for (
                const name of extractEnvNamesFromScripts(
                    declared as Record<string, unknown>,
                )
            ) {
                envNames.add(name);
            }
        }
    }

    const example = await readOrNull(join(root, ".env.example")) ?? "";
    for (const name of extractEnvNamesFromDotEnv(example)) {
        envNames.add(name);
    }

    const sources = (await listFiles(root, ["*.ts", "*.tsx"]))
        .filter((file) =>
            !file.startsWith("scripts/agents-guard/") &&
            !/\.(test|spec)\.tsx?$/.test(file)
        );
    for (const file of sources) {
        const text = await readOrNull(join(root, file)) ?? "";
        for (const name of extractEnvNamesFromSource(text)) {
            envNames.add(name);
        }
    }

    const pinnedNode = [];
    for (
        const file of await listFiles(root, [
            "Dockerfile*",
            ".github/workflows/*",
        ])
    ) {
        const text = await readOrNull(join(root, file)) ?? "";
        pinnedNode.push(...pinnedNodeVersions(file, text));
        if (file.startsWith("Dockerfile")) {
            for (const name of extractEnvNamesFromDockerfile(text)) {
                envNames.add(name);
            }
        }
    }

    return {
        exists: (pattern) => exists(root, pattern),
        tasks,
        envNames,
        pinnedNode,
        anchorsOf: async (path) => {
            const text = await readOrNull(join(root, path));
            return text === null ? null : parseMarkdown(text).anchors;
        },
    };
}

/** Checks all relative links and anchors inside active documentation files. */
async function checkActiveDocLinks(
    root: string,
    facts: RepoFacts,
    mdFiles: readonly string[],
): Promise<Problem[]> {
    const problems: Problem[] = [];
    for (const file of mdFiles) {
        if (!isActiveDocPath(file)) continue;
        const text = await readOrNull(join(root, file));
        if (text === null) continue;
        const refs = parseMarkdown(text);
        problems.push(
            ...await checkLinks(file, refs.links, refs.anchors, facts),
        );
    }
    return problems;
}

/** Links from non-active Markdown files into the guide must keep resolving. */
async function checkInboundLinks(
    root: string,
    facts: RepoFacts,
    mdFiles: readonly string[],
): Promise<Problem[]> {
    const problems: Problem[] = [];
    for (const file of mdFiles) {
        if (file === GUIDE || isActiveDocPath(file)) continue;
        const text = await readOrNull(join(root, file));
        if (text === null) continue;
        const refs = parseMarkdown(text);
        const inbound = refs.links.filter(({ value }) => {
            const path = value.split("#", 1)[0];
            return path !== "" && resolveRelative(file, path) === GUIDE;
        });
        problems.push(
            ...await checkLinks(file, inbound, refs.anchors, facts),
        );
    }
    return problems;
}

if (import.meta.main) {
    const root = process.cwd();
    const facts = await loadFacts(root);
    const guide = await readFile(join(root, GUIDE), "utf8");
    const mdFiles = await listFiles(root, ["*.md"]);
    const problems = [
        ...await checkGuide(GUIDE, guide, facts),
        ...await checkActiveDocLinks(root, facts, mdFiles),
        ...await checkInboundLinks(root, facts, mdFiles),
    ];
    for (const { file, line, message } of problems) {
        console.error(`${file}:${line}: ${message}`);
    }
    if (problems.length > 0) {
        console.error(
            `\n${problems.length} stale reference(s). Update ${GUIDE} (see “AGENTS.md 自身维护”) or the referencing file.`,
        );
        process.exit(1);
    }
    console.log(`${GUIDE} and active doc references match the repository.`);
}
