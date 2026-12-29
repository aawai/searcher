import { fork } from "node:child_process";
import { AiServiceError } from "./errors.ts";

// A JS heap limit alone does not bound WASM linear memory. Isolate each
// conversion and cap both heaps, wall time and simultaneous parsers.
function createVerifier() {
    let active = 0;
    return async function verifyExtraction(
        bytes: Uint8Array,
        extension: string,
        text: string,
    ) {
        if (active >= 2)
            throw new AiServiceError("文档解析繁忙，请稍后重试", 429);
        active++;
        try {
            const worker = fork(
                new URL(
                    import.meta.url.endsWith(".ts")
                        ? "./source-parser.ts"
                        : "./source-parser.js",
                    import.meta.url,
                ),
                {
                    serialization: "advanced",
                    stdio: ["ignore", "ignore", "ignore", "ipc"],
                    execArgv: [
                        "--max-old-space-size=96",
                        "--wasm-max-mem-pages=4096",
                    ],
                },
            );
            const { promise, resolve } = Promise.withResolvers<boolean>();
            let verified = false;
            const timer = setTimeout(() => worker.kill("SIGKILL"), 15_000);
            worker.once("message", (result) => {
                verified = result === true;
            });
            worker.once("error", () => worker.kill("SIGKILL"));
            worker.once("close", (code) => {
                clearTimeout(timer);
                resolve(code === 0 && verified);
            });
            worker.send({ bytes, extension, text });
            return await promise;
        } finally {
            active--;
        }
    };
}

export const verifyExtraction = createVerifier();
