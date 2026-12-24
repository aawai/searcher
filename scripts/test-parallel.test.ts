import { assertEquals } from "@std/assert";
import {
    isEnvMutatingTestSource,
    parseTestSummary,
    planTestShards,
    type TestFileInfo,
} from "./test-parallel.ts";

Deno.test("isEnvMutatingTestSource detects Deno.env.set/delete only", () => {
    assertEquals(isEnvMutatingTestSource('Deno.env.set("A", "1")'), true);
    assertEquals(isEnvMutatingTestSource('Deno.env.delete("A")'), true);
    assertEquals(isEnvMutatingTestSource('Deno.env.get("A")'), false);
    assertEquals(isEnvMutatingTestSource('myEnv.set("A", "1")'), false);
});

Deno.test("planTestShards isolates env-mutating files in shard 0 and covers every file once", () => {
    const files: TestFileInfo[] = [
        { path: "src/env-b.test.ts", size: 500, mutatesEnv: true },
        { path: "src/env-a.test.ts", size: 400, mutatesEnv: true },
        { path: "src/heavy-1.test.ts", size: 5000, mutatesEnv: false },
        { path: "src/heavy-2.test.ts", size: 4500, mutatesEnv: false },
        { path: "src/heavy-3.test.ts", size: 4200, mutatesEnv: false },
        { path: "src/heavy-4.test.ts", size: 4000, mutatesEnv: false },
        { path: "src/small-1.test.ts", size: 100, mutatesEnv: false },
        { path: "src/small-2.test.ts", size: 200, mutatesEnv: false },
    ];
    const shards = planTestShards(files, 4);
    assertEquals(shards.length, 4);
    // All env-mutating files stay together in shard 0
    assertEquals(shards[0].includes("src/env-a.test.ts"), true);
    assertEquals(shards[0].includes("src/env-b.test.ts"), true);
    // Heavy clean files are spread across distinct shards (LPT)
    const heavyShards = [
        "src/heavy-1.test.ts",
        "src/heavy-2.test.ts",
        "src/heavy-3.test.ts",
        "src/heavy-4.test.ts",
    ].map((target) => shards.findIndex((s) => s.includes(target)));
    assertEquals(new Set(heavyShards).size, 4);
    // Exact 1x coverage
    const flat = shards.flat();
    assertEquals(flat.length, files.length);
    assertEquals(new Set(flat).size, files.length);
});

Deno.test("planTestShards handles empty, single, and zero-env inputs", () => {
    assertEquals(planTestShards([], 4), []);
    assertEquals(
        planTestShards([{ path: "src/a.test.ts", size: 10, mutatesEnv: false }], 4),
        [["src/a.test.ts"]],
    );
    const two = planTestShards(
        [
            { path: "src/a.test.ts", size: 100, mutatesEnv: false },
            { path: "src/b.test.ts", size: 90, mutatesEnv: false },
        ],
        4,
    );
    assertEquals(two, [["src/a.test.ts"], ["src/b.test.ts"]]);
});

Deno.test("parseTestSummary parses plain and ANSI-colored Deno test summaries", () => {
    const esc = String.fromCharCode(27);
    assertEquals(
        parseTestSummary(
            `noise\n${esc}[32mok${esc}[0m | 1302 passed (50 steps) | 0 failed (1m49s)\n`,
        ),
        { passed: 1302, steps: 50, failed: 0 },
    );
    assertEquals(
        parseTestSummary("FAILED | 12 passed | 2 failed (3s)\n"),
        { passed: 12, steps: 0, failed: 2 },
    );
    assertEquals(parseTestSummary("no summary here"), null);
});
