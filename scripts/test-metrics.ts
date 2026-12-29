import { mkdir, writeFile } from "node:fs/promises";
import { availableParallelism, cpus } from "node:os";
import { join } from "node:path";
import type { Reporter, TestModule, TestRunEndReason } from "vitest/node";

export default class TestMetrics implements Reporter {
    private started = performance.now();
    private cpu = process.cpuUsage();

    onTestRunStart() {
        this.started = performance.now();
        this.cpu = process.cpuUsage();
    }

    async onTestRunEnd(
        modules: readonly TestModule[],
        errors: readonly unknown[],
        reason: TestRunEndReason,
    ) {
        const wallMs = performance.now() - this.started;
        const cpu = process.cpuUsage(this.cpu);
        let passed = 0;
        let failed = 0;
        const slow: { file: string; name: string; ms: number }[] = [];
        const files = modules.map((mod) => {
            const d = mod.diagnostic();
            const file = mod.relativeModuleId;
            for (const test of mod.children.allTests()) {
                const state = test.result().state;
                if (state === "failed") failed++;
                if (state === "passed") passed++;
                const ms = test.diagnostic()?.duration;
                if (ms !== undefined && ms >= 500) slow.push({ file, name: test.fullName, ms });
            }
            return {
                file,
                state: mod.state(),
                worker: d.concurrencyId,
                environmentMs: d.environmentSetupDuration,
                prepareMs: d.prepareDuration,
                setupMs: d.setupDuration,
                collectMs: d.collectDuration,
                testMs: d.duration,
            };
        });
        files.sort((a, b) => b.testMs - a.testMs);
        slow.sort((a, b) => b.ms - a.ms);
        const dir = (modules.some((mod) => mod.project.name === "e2e")
            ? process.env.E2E_REPORT_DIR
            : process.env.TEST_REPORT_DIR) ??
            `artifacts/tests/${Date.now()}-${process.pid}`;
        await mkdir(dir, { recursive: true });
        const path = join(dir, "metrics.json");
        await writeFile(path, JSON.stringify({
            reason,
            started: Date.now() - wallMs,
            profile: {
                ci: !!process.env.CI,
                platform: process.platform,
                arch: process.arch,
                cpu: cpus()[0]?.model,
                cores: availableParallelism(),
                node: process.version,
            },
            wallMs,
            passed,
            failed,
            failureRate: passed + failed ? failed / (passed + failed) : null,
            unhandledErrors: errors.length,
            // CI also captures the entire process tree with GNU time.
            coordinatorCpuMs: (cpu.user + cpu.system) / 1000,
            coordinatorMaxRssKiB: process.resourceUsage().maxRSS,
            files,
            slow,
        }, null, 2));
        console.log(`Test metrics: ${path}`);
    }
}
