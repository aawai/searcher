import { builtinEnvironments, type Environment } from "vitest/runtime";

// One local Playwright driver per worker. Avoid relaying every browser event
// through a shared WebSocket server in the Vitest coordinator.
export default {
    name: "e2e",
    viteEnvironment: "ssr",
    async setup(global: typeof globalThis, options) {
        const node = await builtinEnvironments.node.setup(global, options);
        global.e2eWorker = {};
        return {
            async teardown() {
                const worker = global.e2eWorker;
                global.e2eWorker = undefined;
                try {
                    await (await worker?.browser)?.close();
                } finally {
                    await node.teardown(global);
                }
            },
        };
    },
} satisfies Environment;
