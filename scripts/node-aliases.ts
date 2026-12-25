import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = fileURLToPath(new URL("..", import.meta.url));
const internalDir = resolve(rootDir, "src/internal");
const sharedDir = resolve(rootDir, "src/shared");
const loggerFile = resolve(rootDir, "src/internal/logger/logger.ts");

registerHooks({
    resolve(specifier, context, nextResolve) {
        if (specifier === "@logger") {
            return {
                url: pathToFileURL(loggerFile).href,
                shortCircuit: true,
            };
        }
        if (specifier.startsWith("@internal/")) {
            const target = resolve(
                internalDir,
                specifier.slice("@internal/".length),
            );
            return {
                url: pathToFileURL(target).href,
                shortCircuit: true,
            };
        }
        if (specifier.startsWith("@shared/")) {
            const target = resolve(
                sharedDir,
                specifier.slice("@shared/".length),
            );
            return {
                url: pathToFileURL(target).href,
                shortCircuit: true,
            };
        }
        return nextResolve(specifier, context);
    },
});
