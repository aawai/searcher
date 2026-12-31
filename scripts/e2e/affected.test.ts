import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { assertEquals, assertRejects } from "@std/assert";
import { test } from "vitest";

const execFileAsync = promisify(execFile);
import { collectAffectedPaths } from "./affected.ts";
import { expandExecutionShards, selectAffected, suiteFiles } from "./suites.ts";

test("affected: empty paths select no tests", () => {
    assertEquals(selectAffected([]), {
        paths: [],
        suites: [],
        files: [],
        reason: "No changed paths",
    });
});

test("affected: changelog alone skips E2E, mixed changes retain their selection", () => {
    const only = selectAffected(["CHANGELOG.md"]);
    assertEquals(only.suites, []);
    assertEquals(only.files, []);
    assertEquals(only.reason, "Only E2E-independent documentation changed");
    const code = "web/src/features/library/Library.tsx";
    assertEquals(
        selectAffected(["CHANGELOG.md", code]).files,
        selectAffected([code]).files,
    );
});

test("affected: documentation paths skip E2E without hiding other changes", () => {
    const docs = [
        "README.md",
        "AGENTS.md",
        "docs/testing.md",
        "docs/design/VISUAL_LANGUAGE.md",
        "docs/plans/new-plan.md",
        "scripts/e2e/README.md",
        "scripts/e2e/BENCHMARKS.md",
    ];
    assertEquals(selectAffected(docs).files, []);
    const code = "web/src/features/library/Library.tsx";
    assertEquals(
        selectAffected([...docs, code]).files,
        selectAffected([code]).files,
    );
    const mappedFixture = "web/src/features/library/fixture.md";
    assertEquals(
        selectAffected([...docs, mappedFixture]).suites,
        selectAffected([code]).suites,
    );
    for (
        const path of [
            "web/src/features/unmapped/fixture.md",
            "docs/example.json",
            "scripts/e2e/fixture.md",
            "new-root.md",
        ]
    ) {
        const selection = selectAffected([...docs, path]);
        assertEquals(selection.suites, ["full"]);
        assertEquals(
            selection.reason,
            `Unmapped/shared paths require full: ${JSON.stringify([path])}`,
        );
    }
});

test("affected: reports every unknown or shared path despite exempt documentation", () => {
    const selection = selectAffected([
        "CHANGELOG.md",
        "web/src/features/library/Library.tsx",
        "web/src/design-system/tokens.css",
        "unknown.txt",
        "web/src/components/ui/primitives.css",
    ]);
    assertEquals(selection.suites, ["full"]);
    assertEquals(selection.files, suiteFiles("full"));
    assertEquals(
        selection.reason,
        'Unmapped/shared paths require full: ["unknown.txt","web/src/components/ui/primitives.css","web/src/design-system/tokens.css"]',
    );
});

test("affected: unknown and shared paths override narrow matches", () => {
    for (
        const shared of [
            "unknown.txt",
            "web/src/components/Button.tsx",
            "web/src/design-system/themes/vivid.css",
            "package.json",
            "web/e2e/helpers/library.ts",
        ]
    ) {
        const selection = selectAffected([
            "web/src/features/library/Library.tsx",
            shared,
        ]);
        assertEquals(selection.suites, ["full"]);
        assertEquals(selection.files, suiteFiles("full"));
    }
});

test("affected: library includes documents and other known consumers without duplicate files", () => {
    const paths = [
        "web/src/features/library/model.ts",
        "web/src/features/documents/view.tsx",
    ];
    const selection = selectAffected(paths);
    assertEquals(selection.files, [
        ...new Set(selection.suites.flatMap(suiteFiles)),
    ]);
    assertEquals(selection, selectAffected([...paths, paths[0]].reverse()));
});

test("affected: explicit changed E2E files select containing suites", () => {
    const selection = selectAffected([
        "web/e2e/documents-focus.test.ts",
        "web/e2e/auth.test.ts",
    ]);
    assertEquals(selection.suites, ["routing", "documents"]);
    assertEquals(selection.files, [
        ...suiteFiles("routing"),
        ...suiteFiles("documents"),
    ]);
    assertEquals(selectAffected(["web/e2e/new-test.test.ts"]).suites, ["full"]);
});

test("affected: changes in any partition select the complete owning domain", () => {
    for (const domain of ["documents", "supplemental"] as const) {
        for (const shard of expandExecutionShards([domain])) {
            const selection = selectAffected(suiteFiles(shard));
            assertEquals(selection.suites, [domain]);
            assertEquals(selection.files, suiteFiles(domain));
        }
    }
});

test("affected: git intake includes committed, staged, unstaged, renamed, deleted and nonignored untracked paths", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "e2e-affected-"));
    async function git(...args: string[]): Promise<void> {
        await execFileAsync("git", args, { cwd });
    }
    const write = (name: string, content: string) =>
        writeFile(`${cwd}/${name}`, content, "utf8");
    try {
        await git("init", "--quiet");
        await git("config", "user.email", "fixture@example.invalid");
        await git("config", "user.name", "Affected fixture");
        for (
            const name of [
                "old\tname.txt",
                "deleted.txt",
                "staged.txt",
                "unstaged.txt",
            ]
        ) {
            await write(name, `original ${name}`);
        }
        await write(".gitignore", "ignored.txt\n");
        await git("add", ".");
        await git("commit", "--quiet", "-m", "base");
        await git("branch", "fixture-base");
        assertEquals(
            (await collectAffectedPaths("fixture-base", cwd)).paths,
            [],
        );
        await write("committed.txt", "committed change");
        await git("add", ".");
        await git("commit", "--quiet", "-m", "branch change");
        await git("mv", "old\tname.txt", "new\nname.txt");
        await rm(`${cwd}/deleted.txt`);
        await write("staged.txt", "staged change");
        await git("add", "staged.txt");
        await write("unstaged.txt", "unstaged change");
        await write("untracked\nname.txt", "untracked");
        await write("ignored.txt", "ignored");
        const result = await collectAffectedPaths("fixture-base", cwd);
        assertEquals(result.base, "fixture-base");
        assertEquals(
            result.paths,
            [
                "committed.txt",
                "deleted.txt",
                "new\nname.txt",
                "old\tname.txt",
                "staged.txt",
                "unstaged.txt",
                "untracked\nname.txt",
            ].sort(),
        );
        await assertRejects(
            () => collectAffectedPaths("missing-ref", cwd),
            Error,
            "--base <git-ref>",
        );
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test("expandExecutionShards: expands partitioned domains and deduplicates full", () => {
    assertEquals(expandExecutionShards([]), []);
    assertEquals(expandExecutionShards(["routing"]), ["routing"]);
    assertEquals(expandExecutionShards(["workspace", "documents", "supplemental", "routing"]), [
        "workspace-a",
        "workspace-b",
        "visual",
        "documents-a",
        "documents-b",
        "documents-c",
        "supplemental-a",
        "supplemental-b",
        "routing",
    ]);
    const full = expandExecutionShards(["routing", "full"]);
    assertEquals(full.flatMap(suiteFiles).sort(), suiteFiles("full").sort());
    assertEquals(full.filter((s) => s === "bundle"), ["bundle"]);
});
