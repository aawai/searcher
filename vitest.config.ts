import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const internalDir = fileURLToPath(new URL("./src/internal", import.meta.url));
const loggerFile = fileURLToPath(
    new URL("./src/internal/logger/logger.ts", import.meta.url),
);
const sharedDir = fileURLToPath(new URL("./src/shared", import.meta.url));
const webSrcDir = fileURLToPath(new URL("./web/src", import.meta.url));

export default defineConfig({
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
        projects: [
            {
                extends: true,
                test: {
                    name: "web",
                    include: ["web/src/**/*.test.{ts,tsx}"],
                    exclude: ["web/e2e/**", "node_modules/**", "poc/**"],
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
                    include: ["web/e2e/**/*.test.ts"],
                    exclude: ["node_modules/**", "poc/**"],
                    testTimeout: 120000,
                },
            },
        ],
    },
});
