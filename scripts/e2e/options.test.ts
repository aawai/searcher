import { test } from "vitest";
import { balance } from "./balance.ts";
import { assertEquals, assertThrows } from "@std/assert";
import { parseRunOptions, parseSuiteRequest, type RunOptions } from "./options.ts";
import { expandExecutionShards, selectedFiles, type Suite, suiteFiles } from "./suites.ts";

const run = (
    suite: Suite,
    parallel: boolean,
    failFast: boolean,
    timeoutMs: number | null = null,
    skipBuild = false,
): RunOptions => ({
    kind: "run",
    suite,
    parallel,
    failFast,
    skipBuild,
    timeoutMs,
});

test("large suites run in parallel by default and still support serial diagnosis", () => {
    assertEquals(parseRunOptions(["workspace"]), run("workspace", true, false));
    for (const suite of ["full", "functional", "visual"] as const) {
        assertEquals(parseRunOptions([suite]), run(suite, true, suite === "full"));
        assertEquals(
            parseRunOptions([suite, "--serial"]),
            run(suite, false, suite === "full"),
        );
    }
    assertEquals(
        parseRunOptions(["documents"]),
        run("documents", false, false),
    );
    assertEquals(parseRunOptions(["check"]), { kind: "check" });
});

test("partition selectors preserve execution defaults and allow explicit parallelism", () => {
    for (const suite of expandExecutionShards(["documents", "supplemental"])) {
        assertEquals(parseRunOptions([suite]), run(suite, false, false));
        assertEquals(
            parseRunOptions([suite, "--parallel"]),
            run(suite, true, false),
        );
    }
});

test("partitions cover each domain exactly once and full retains every file once", () => {
    const full = suiteFiles("full");
    assertEquals(full.length, new Set(full).size);
    for (const domain of ["documents", "supplemental"] as const) {
        const partitions = expandExecutionShards([domain]).map(suiteFiles);
        assertEquals(partitions.every((files) => files.length > 0), true);
        const files = partitions.flat();
        assertEquals(files.length, new Set(files).size);
        assertEquals(files.toSorted(), suiteFiles(domain).toSorted());
        assertEquals(files.every((file) => full.includes(file)), true);
    }
});

test("workspace shards cover workspace exactly once, in workspace order", () => {
    const shards = [suiteFiles("workspace-a"), suiteFiles("workspace-b"), suiteFiles("visual")];
    const files = shards.flat();
    assertEquals(files.length, new Set(files).size);
    assertEquals(files.toSorted(), suiteFiles("workspace").toSorted());
    for (const shard of shards) {
        assertEquals(shard.length > 0, true);
        assertEquals(
            shard,
            suiteFiles("workspace").filter((file) => shard.includes(file)),
        );
    }
    // Shards keep the Workspace merge-gate default: explicit parallel only.
    assertEquals(
        parseRunOptions(["workspace-a", "--parallel"]),
        run("workspace-a", true, false),
    );
});

test("overlapping suite requests retain explicit files even with no affected files", () => {
    const workspace = suiteFiles("workspace");
    assertEquals(selectedFiles(["workspace", "apps", "layout"], []), workspace);
    assertEquals(selectedFiles(["affected", "workspace"], []), workspace);
    assertEquals(selectedFiles(["affected", "layout"], workspace), workspace);
    assertEquals(selectedFiles(["full", "documents"], []), suiteFiles("full"));
    assertEquals(
        [...suiteFiles("functional"), ...suiteFiles("visual")].sort(),
        suiteFiles("full").sort(),
    );
    const { requested, options } = parseSuiteRequest(["layout,affected,layout", "--base", "HEAD"]);
    assertEquals(requested, ["layout", "affected"]);
    assertEquals(options.kind === "run" && options.base, "HEAD");
    assertThrows(() => parseSuiteRequest(["workspace,check"]));
    assertThrows(() => parseSuiteRequest(["workspace,"]));
    assertThrows(() => parseSuiteRequest(["full,unknown"]));
});

test("shard recommendations wait for enough samples and resist one slow run", () => {
    const times = (a: number) => [
        { file: "a", testMs: a }, { file: "b", testMs: 6 }, { file: "c", testMs: 4 },
    ];
    const files = ["a", "b", "c"];
    assertEquals(balance(files, [times(1), times(2)], 2), { insufficientSamples: files });
    const samples = [times(1000), times(2), times(1)];
    assertEquals(balance(files, samples, 2), {
        shards: [{ files: ["b"], ms: 6 }, { files: ["c", "a"], ms: 6 }],
    });
    assertEquals(balance(files, samples, 3), {
        shards: [{ files: ["b"], ms: 6 }, { files: ["c"], ms: 4 }, { files: ["a"], ms: 2 }],
    });
});

test("full can run in parallel and report every failure", () => {
    assertEquals(
        parseRunOptions(["full", "--parallel", "--no-fail-fast"]),
        run("full", true, false),
    );
    assertEquals(
        parseRunOptions(["workspace", "--serial"]),
        run("workspace", false, false),
    );
    assertEquals(
        parseRunOptions(["full", "--", "--parallel", "--no-fail-fast"]),
        run("full", true, false),
    );
});

test("triage timeout comes from --timeout, else E2E_TIMEOUT_MS", () => {
    assertEquals(
        parseRunOptions(["full", "--timeout", "5000"]),
        run("full", true, true, 5000),
    );
    assertEquals(
        parseRunOptions(["full", "--timeout=3000"], "9000"),
        run("full", true, true, 3000),
    );
    assertEquals(
        parseRunOptions(["documents"], "4000"),
        run("documents", false, false, 4000),
    );
});

test("affected accepts base/list and existing execution options", () => {
    assertEquals(parseRunOptions(["affected"]), {
        kind: "run",
        suite: "affected",
        parallel: true,
        failFast: true,
        skipBuild: false,
        timeoutMs: null,
        base: "origin/main",
        list: false,
    });
    assertEquals(
        parseRunOptions([
            "affected",
            "--",
            "--base",
            "HEAD~2",
            "--list",
            "--parallel",
            "--no-fail-fast",
            "--skip-build",
            "--timeout",
            "5000",
        ]),
        {
            kind: "run",
            suite: "affected",
            parallel: true,
            failFast: false,
            skipBuild: true,
            timeoutMs: 5000,
            base: "HEAD~2",
            list: true,
        },
    );
    const options = parseRunOptions(["affected", "--base=HEAD", "--serial"]);
    assertEquals(options.kind === "run" && options.base, "HEAD");
});

test("skip-build works on normal suites and with leading --", () => {
    assertEquals(
        parseRunOptions(["layout", "--parallel", "--skip-build"]),
        run("layout", true, false, null, true),
    );
    assertEquals(
        parseRunOptions(["layout", "--", "--skip-build", "--timeout", "5000"]),
        run("layout", false, false, 5000, true),
    );
});

test("conflicting, unknown or malformed options are rejected", () => {
    for (
        const args of [
            [],
            ["nope"],
            ["full", "--serial", "--parallel"],
            ["workspace", "--no-fail-fast"],
            ["full", "--retry"],
            ["full", "extra"],
            ["full", "--timeout", "0"],
            ["full", "--timeout", "1.5"],
            ["full", "--timeout"],
            ["full", "--fail-fast", "--no-fail-fast"],
            ["full", "--timeout", "5000", "--timeout", "6000"],
            ["full", "--timeout", "Infinity"],
            ["full", "--timeout", "9007199254740992"],
            ["full", "--parallel=false"],
            ["check", "--parallel"],
            ["check", "--skip-build"],
            ["layout", "--skip-build=true"],
            ["layout", "--skip-build", "--skip-build"],
            ["full", "--base", "HEAD"],
            ["documents", "--list"],
            ["affected", "--base"],
            ["affected", "--base="],
            ["affected", "--base", "--list"],
            ["affected", "--base=-bad"],
            ["affected", "--base", "HEAD", "--base", "main"],
            ["affected", "--list=false"],
        ]
    ) {
        assertThrows(
            () => parseRunOptions(args),
            Error,
            undefined,
            args.join(" "),
        );
    }
    assertThrows(() => parseRunOptions(["full"], "abc"));
});
