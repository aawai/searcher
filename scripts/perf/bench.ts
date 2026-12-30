import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs, promisify } from "node:util";
import type { BackendBenchResult } from "./backend-bench.ts";
import type { FrontendBenchResult } from "./frontend-bench.ts";
import type { runTasksBench } from "./tasks-bench.ts";

const execFileAsync = promisify(execFile);

export interface BenchMetadata {
    timestamp: string;
    gitSha: string;
    nodeVersion: string;
    platform: string;
}

export interface BenchReport {
    metadata: BenchMetadata;
    backend?: BackendBenchResult;
    frontend?: FrontendBenchResult;
    tasks?: Awaited<ReturnType<typeof runTasksBench>>;
}

const HELP_TEXT = `Searcher Performance Benchmark

Usage:
  pnpm run perf:bench [options]

Options:
  --backend      Run backend SQLite/HTTP/SSE benchmarks only
  --frontend     Run frontend Playwright benchmarks only
  --tasks        Measure task overview input, filtering and saving in Chromium
  --json         Print raw JSON report to stdout
  --out <path>   Write formatted JSON report to <path> (creates parent dirs)
  --help, -h     Show this help message

Default (no suite selected): runs both backend and frontend suites.
`;

async function readGitSha(): Promise<string> {
    try {
        const { stdout } = await execFileAsync(
            "git",
            ["rev-parse", "--short", "HEAD"],
            { encoding: "utf8" },
        );
        const sha = stdout.trim();
        return sha || "unknown";
    } catch {
        return "unknown";
    }
}

function fmtBytes(bytes: number): string {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(2)} KiB`;
    return `${bytes} B`;
}

function printRow(label: string, value: string, detail = ""): void {
    const col1 = label.padEnd(36);
    const col2 = value.padEnd(28);
    console.log(detail ? `  ${col1} ${col2} ${detail}` : `  ${col1} ${col2}`);
}

function printBackendSummary(b: BackendBenchResult): void {
    console.log("\n[Backend Benchmark]");
    printRow(
        "Home burst (8 concurrent) wall",
        `p50 ${b.homeBurst8Concurrent.burstWallMs.p50Ms} ms / p95 ${b.homeBurst8Concurrent.burstWallMs.p95Ms} ms`,
        `all200=${b.homeBurst8Concurrent.allStatus200}`,
    );
    printRow(
        "Home burst per-request",
        `p50 ${b.homeBurst8Concurrent.requestMs.p50Ms} ms / p95 ${b.homeBurst8Concurrent.requestMs.p95Ms} ms`,
        `${b.homeBurst8Concurrent.rounds} rounds`,
    );
    printRow(
        "Document auto-save PATCH (500 docs)",
        `p50 ${b.documentAutoSavePatch.stats.p50Ms} ms / p95 ${b.documentAutoSavePatch.stats.p95Ms} ms`,
        `v${b.documentAutoSavePatch.finalVersion}`,
    );
    printRow(
        "GET /api/documents/tags",
        `p50 ${b.documentTags.stats.p50Ms} ms / p95 ${b.documentTags.stats.p95Ms} ms`,
        `${b.documentTags.tagCount} tags`,
    );
    printRow(
        "GET /api/documents/:id/backlinks",
        `p50 ${b.documentBacklinks.stats.p50Ms} ms / p95 ${b.documentBacklinks.stats.p95Ms} ms`,
        `${b.documentBacklinks.backlinkCount} backlinks`,
    );
    printRow(
        "GET /api/documents/tasks/overview",
        `p50 ${b.documentTasksOverview.stats.p50Ms} ms / p95 ${b.documentTasksOverview.stats.p95Ms} ms`,
        `${b.documentTasksOverview.documentCount} docs`,
    );
    printRow(
        "AI chat stream w/ 2MB image TTFB",
        `p50 ${b.aiChatStreamWithImage.ttfbMs.p50Ms} ms / p95 ${b.aiChatStreamWithImage.ttfbMs.p95Ms} ms`,
        `total p95 ${b.aiChatStreamWithImage.totalMs.p95Ms} ms`,
    );
    printRow(
        "AI blob repeat visit",
        `${b.aiBlobRepeatVisit.status} (${fmtBytes(b.aiBlobRepeatVisit.bytes)}) -> ${b.aiBlobRepeatVisit.repeatStatus} (${fmtBytes(b.aiBlobRepeatVisit.repeatBytes)})`,
        `db=${fmtBytes(b.aiBlobRepeatVisit.dbFileBytes)}, blob=${fmtBytes(b.aiBlobRepeatVisit.aiBlobRowBytes)}, parts=${fmtBytes(b.aiBlobRepeatVisit.aiMessagePartsBytes)}`,
    );
    printRow(
        `Static cold CSS (${b.staticAssetsCold.css.filename})`,
        `${b.staticAssetsCold.css.ms} ms (${b.staticAssetsCold.css.contentEncoding ?? "identity"})`,
        `${fmtBytes(b.staticAssetsCold.css.transferBytes)} / raw ${fmtBytes(b.staticAssetsCold.css.rawBytes)}`,
    );
    printRow(
        `Static cold WASM (${b.staticAssetsCold.wasm.filename})`,
        `${b.staticAssetsCold.wasm.ms} ms (${b.staticAssetsCold.wasm.contentEncoding ?? "identity"})`,
        `${fmtBytes(b.staticAssetsCold.wasm.transferBytes)} / raw ${fmtBytes(b.staticAssetsCold.wasm.rawBytes)}`,
    );
}

function printFrontendSummary(f: FrontendBenchResult): void {
    console.log("\n[Frontend Benchmark]");
    printRow(
        "Initial bundle (JS-only)",
        `${fmtBytes(f.initialBundle.jsOnlyRawBytes)} / gz ${fmtBytes(f.initialBundle.jsOnlyGzipBytes)}`,
        `${f.initialBundle.jsOnlyRequests} requests`,
    );
    printRow(
        "Initial bundle (JS+CSS)",
        `${fmtBytes(f.initialBundle.jsCssRawBytes)} / gz ${fmtBytes(f.initialBundle.jsCssGzipBytes)}`,
        `${f.initialBundle.jsCssRequests} requests`,
    );
    printRow(
        "Home first load (cold)",
        `FCP ${f.homeFirstLoad.coldVisit.fcpMs ?? "n/a"} ms`,
        `input ready ${f.homeFirstLoad.coldVisit.searchInputReadyMs} ms`,
    );
    printRow(
        "Home first load (auth)",
        `FCP ${f.homeFirstLoad.authenticatedVisit.fcpMs ?? "n/a"} ms`,
        `input ready ${f.homeFirstLoad.authenticatedVisit.searchInputReadyMs} ms`,
    );
    printRow(
        `AI page WASM preload (${f.aiPageWasmPreload.waitMs}ms)`,
        f.aiPageWasmPreload.wasmRequested ? "requested" : "none",
        `${f.aiPageWasmPreload.wasmRequestCount} req, ${fmtBytes(f.aiPageWasmPreload.wasmTotalBytes)}`,
    );
    printRow(
        `AI streaming (${f.aiStreaming120Frames.chunksSent} chunks)`,
        `${f.aiStreaming120Frames.codeBlockAndTableUnmounts} unmounts`,
        `longtask=${f.aiStreaming120Frames.longTaskTotalMs} ms (${f.aiStreaming120Frames.longTaskCount}), dur=${f.aiStreaming120Frames.streamDurationMs} ms`,
    );
    printRow(
        "Doc continuous typing (50 chars)",
        `${f.documentContinuousTyping50.totalTypingMs} ms`,
        `layouts=+${f.documentContinuousTyping50.layoutCountDelta}, layoutDur=+${f.documentContinuousTyping50.layoutDurationMsDelta} ms`,
    );
    printRow(
        `Doc switch (${f.documentSwitch10.switches} switches)`,
        `avg ${f.documentSwitch10.avgSwitchMs} ms / p95 ${f.documentSwitch10.p95SwitchMs} ms`,
    );
    printRow(
        `Doc auto-save sidebar GET (${f.documentAutoSaveSidebarRequests.windowMs}ms)`,
        `${f.documentAutoSaveSidebarRequests.sidebarApiRequestCount} requests`,
        `patch=${f.documentAutoSaveSidebarRequests.patchStatus}`,
    );
    printRow(
        `Window drag (${f.windowDrag30Frames.frames} frames)`,
        `avg ${f.windowDrag30Frames.avgFrameMs} ms / p95 ${f.windowDrag30Frames.p95FrameMs} ms`,
        `layouts=+${f.windowDrag30Frames.layoutCountDelta}, layoutDur=+${f.windowDrag30Frames.layoutDurationMsDelta} ms`,
    );
}

function printSummary(report: BenchReport): void {
    console.log("============================================================");
    console.log("Searcher Performance Benchmark Summary");
    console.log("============================================================");
    console.log(`Timestamp: ${report.metadata.timestamp}`);
    console.log(`Git SHA:   ${report.metadata.gitSha}`);
    console.log(`Node:      ${report.metadata.nodeVersion}`);
    console.log(`Platform:  ${report.metadata.platform}`);
    if (report.backend) printBackendSummary(report.backend);
    if (report.frontend) printFrontendSummary(report.frontend);
    if (report.tasks) {
        const t = report.tasks;
        console.log(`\n[Tasks: ${t.docs} documents, ${t.open} open / ${t.total} total]`);
        printRow("Open overview (automation)", `${t.openMs.toFixed(2)} ms`, `${t.initialRequests} requests`);
        printRow("Click through rows mounted", `${t.rowsReadyMs.toFixed(2)} ms`);
        for (const [label, metric] of [
            ["Key round trip", t.keyWall],
            ["Script per key", t.keyScript],
            ["Main thread per key", t.keyTask],
            ["Filter: open to all", t.filterOpenToAll],
            ["Filter: all to open", t.filterAllToOpen],
        ] as const) {
            printRow(
                label,
                `p50 ${metric.p50.toFixed(2)} ms / p95 ${metric.p95.toFixed(2)} ms`,
                `n=${metric.samples.length}`,
            );
        }
        printRow("Toggle to PATCH response (automation)", `${t.toggleToPatchMs.toFixed(2)} ms`);
    }
    console.log("============================================================");
}

async function main(): Promise<void> {
    const { values: args } = parseArgs({
        args: process.argv.slice(2),
        options: {
            backend: { type: "boolean", default: false },
            frontend: { type: "boolean", default: false },
            tasks: { type: "boolean", default: false },
            json: { type: "boolean", default: false },
            help: { type: "boolean", short: "h", default: false },
            out: { type: "string" },
        },
        strict: true,
    });

    if (args.help) {
        console.log(HELP_TEXT);
        return;
    }

    const runBoth = !args.backend && !args.frontend && !args.tasks;
    const runBackend = runBoth || args.backend;
    const runFrontend = runBoth || args.frontend;

    const metadata: BenchMetadata = {
        timestamp: new Date().toISOString(),
        gitSha: await readGitSha(),
        nodeVersion: process.versions.node,
        platform: `${process.platform}-${process.arch}`,
    };

    const report: BenchReport = { metadata };

    if (runBackend) {
        const { runBackendBench } = await import("./backend-bench.ts");
        report.backend = await runBackendBench();
    }

    if (runFrontend) {
        const { runFrontendBench } = await import("./frontend-bench.ts");
        report.frontend = await runFrontendBench();
    }

    if (args.tasks) {
        const { runTasksBench } = await import("./tasks-bench.ts");
        report.tasks = await runTasksBench();
    }

    if (args.out) {
        const parentDir = dirname(args.out);
        if (parentDir && parentDir !== ".") {
            await mkdir(parentDir, { recursive: true });
        }
        await writeFile(
            args.out,
            `${JSON.stringify(report, null, 2)}\n`,
            "utf8",
        );
    }

    if (args.json) {
        console.log(JSON.stringify(report, null, 2));
    } else {
        printSummary(report);
    }
}

if (import.meta.main) {
    await main();
}
