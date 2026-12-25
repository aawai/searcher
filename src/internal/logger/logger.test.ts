import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { assertEquals, assertStringIncludes } from "@std/assert";
import { test } from "vitest";

const execFileAsync = promisify(execFile);

test("双输出遵循 logger 级别，支持运行时调整与自定义级别", async () => {
    const directory = await mkdtemp(join(tmpdir(), "searcher-logger-"));
    const moduleUrl = new URL("./logger.ts", import.meta.url).href;
    const aliasHook = new URL(
        "../../../scripts/node-aliases.ts",
        import.meta.url,
    ).href;
    try {
        // 子进程隔离模块的应用 logger、轮转计时器及文件句柄。
        const { stdout, stderr } = await execFileAsync(
            process.execPath,
            [
                "--import",
                aliasHook,
                "--input-type=module",
                "-e",
                `
                import { createLogger, flushLogger } from ${
                    JSON.stringify(moduleUrl)
                };
                const logger = createLogger({
                    output: "consoleAndfile",
                    filename: "levels.log",
                    rotate: { path: ${JSON.stringify(directory)} },
                    level: "debug",
                    customLevels: { verbose: 5 },
                    consolePrettyOptions: { colorize: false, sync: true },
                });
                logger.trace("filtered");
                logger.debug("debug-record");
                logger.level = "verbose";
                logger.verbose("verbose-record");
                logger.trace("trace-record");
                await flushLogger();
                process.exit(0);
                `,
            ],
        );
        const records = (
            await readFile(join(directory, "levels.log"), "utf8")
        ).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
        assertEquals(records.map((record) => record.msg), [
            "debug-record",
            "verbose-record",
            "trace-record",
        ]);
        for (const record of records) {
            assertStringIncludes(stdout, record.msg);
        }
        assertEquals(stdout.includes("filtered"), false);
        assertEquals(stderr.includes("Error"), false);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});
