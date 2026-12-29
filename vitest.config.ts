import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const internalDir = fileURLToPath(new URL("./src/internal", import.meta.url));
const loggerFile = fileURLToPath(
    new URL("./src/internal/logger/logger.ts", import.meta.url),
);
const sharedDir = fileURLToPath(new URL("./src/shared", import.meta.url));
const webSrcDir = fileURLToPath(new URL("./web/src", import.meta.url));

// Only audited, stateless modules may share a worker's module cache.
const pureWeb = [
    "web/src/lib/calculator.test.ts",
    "web/src/design-system/theme.test.ts",
    "web/src/features/home-layouts/home-viewport.test.ts",
    "web/src/features/ask/composer-layout.test.ts",
    "web/src/features/ask/timing.test.ts",
    "web/src/features/omnibox/split-label.test.ts",
    "web/src/features/documents/editor-overlay-position.test.ts",
    "web/src/features/home-calm/calm-clock.test.ts",
];

export default defineConfig({
    plugins: [{
        name: "test-native-singletons",
        enforce: "pre",
        // Vite adds ?v= to direct imports, but Node loads transitive imports
        // without it. Keep exception classes and editor context keys identical.
        resolveId: {
            filter: { id: /^(?:\/node_modules\/(?:.*\/node_modules\/)?)?(?:hono(?:\/|$)|@milkdown\/)/ },
            handler(id) {
                // Cached transforms reference root-relative URLs, not bare imports.
                return fileURLToPath(id.startsWith("/")
                    ? new URL(`.${id}`, import.meta.url)
                    : import.meta.resolve(id));
            },
        },
    }],
    resolve: {
        alias: {
            "@": webSrcDir,
            "@shared": sharedDir,
            "@internal": internalDir,
            "@logger": loggerFile,
        },
    },
    test: {
        environment: "node",
        pool: "threads",
        maxWorkers: Math.max(1, Math.min(availableParallelism() - 1, 8)),
        // Prebundle high-fan-out packages once, not once per isolated file.
        // Keep React and its renderer external so hooks share one dispatcher.
        deps: {
            optimizer: {
                ssr: {
                    enabled: true,
                    include: [
                        "drizzle-orm",
                        "drizzle-orm/sqlite-core",
                        "drizzle-orm/sqlite-proxy",
                        "drizzle-orm/sqlite-proxy/migrator",
                        "openai",
                        "openai/streaming",
                        "happy-dom",
                        "lucide-react",
                        "@std/assert",
                    ],
                    exclude: ["react-dom"],
                },
            },
        },
        reporters: ["default", "./scripts/test-metrics.ts"],
        forceRerunTriggers: [
            "**/package.json", "**/vitest.config.*", "**/vite.config.*",
            "**/pnpm-lock.yaml", "**/drizzle/**", "**/web/src/testing/**",
        ],
        projects: [
            {
                extends: true,
                test: {
                    name: "web-pure",
                    include: pureWeb,
                    isolate: false,
                    testTimeout: 15000,
                },
            },
            {
                extends: true,
                test: {
                    name: "web",
                    include: ["web/src/**/*.test.{ts,tsx}"],
                    exclude: [...pureWeb, "web/e2e/**", "node_modules/**", "poc/**"],
                    setupFiles: ["./web/src/testing/vitest-setup.ts"],
                    testTimeout: 15000,
                },
            },
            {
                extends: true,
                test: {
                    name: "backend",
                    include: ["src/**/*.test.ts"],
                    exclude: ["node_modules/**", "poc/**"],
                    testTimeout: 30000,
                },
            },
            {
                extends: true,
                test: {
                    name: "scripts",
                    include: ["scripts/**/*.test.ts"],
                    exclude: ["node_modules/**", "poc/**"],
                },
            },
            {
                extends: true,
                test: {
                    name: "e2e",
                    maxConcurrency: Number(process.env.E2E_CASES_PER_WORKER ?? 1),
                    // Share the driver and loaded modules, never contexts or stores.
                    environment: "./scripts/e2e/browser-pool.ts",
                    pool: "forks",
                    isolate: false,
                    include: ["web/e2e/**/*.test.ts"],
                    exclude: ["node_modules/**", "poc/**"],
                    testTimeout: 120000,
                },
            },
        ],
    },
});
