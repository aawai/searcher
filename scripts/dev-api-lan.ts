import { spawn } from "node:child_process";
import { networkInterfaces } from "node:os";

interface NetworkIfaceLike {
    family: string | number;
    address: string;
}

// Keep pure helper local so Node scripts/tests do not pull backend aliases from src/main.ts.
function isPrivateLanOriginHost(hostname: string): boolean {
    const normalized = hostname.trim().toLowerCase();
    if (!normalized) return false;

    const ipv4Parts = normalized.split(".");
    if (ipv4Parts.length === 4 && ipv4Parts.every((p) => /^\d+$/.test(p))) {
        const nums = ipv4Parts.map(Number);
        if (nums.some((n) => n < 0 || n > 255)) return false;
        const [a, b] = nums;
        if (a === 10) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && b === 168) return true;
        if (a === 100 && b >= 64 && b <= 127) return true;
        if (a === 169 && b === 254) return true;
        return false;
    }

    if (normalized.startsWith("[") && normalized.endsWith("]")) {
        const ipv6 = normalized.slice(1, -1);
        return /^f[cd][0-9a-f]{0,2}:/.test(ipv6) ||
            /^fe[89ab][0-9a-f]?:/.test(ipv6);
    }

    return /\.(localhost|local|lan|internal)$/.test(normalized);
}

/**
 * Collects exact HTTP development origins for loopback and local private IPv4
 * network interfaces so Vite LAN sessions pass API origin checks.
 */
export function collectLanDevOrigins(
    interfaces: ReadonlyArray<NetworkIfaceLike>,
    port = 5173,
): string[] {
    const origins = [`http://localhost:${port}`, `http://127.0.0.1:${port}`];
    const lanAddresses = new Set<string>();
    for (const iface of interfaces) {
        if (iface.family !== "IPv4") continue;
        if (!isPrivateLanOriginHost(iface.address)) continue;
        lanAddresses.add(iface.address);
    }
    for (const addr of Array.from(lanAddresses).sort()) {
        origins.push(`http://${addr}:${port}`);
    }
    return origins;
}

/**
 * Resolves `APP_ORIGIN` for `dev:api:lan`, respecting an explicit override.
 */
export function resolveLanDevOriginEnv(
    existingAppOrigin: string | undefined,
    interfaces: ReadonlyArray<NetworkIfaceLike>,
    port = 5173,
): string {
    if (existingAppOrigin && existingAppOrigin.trim().length > 0) {
        return existingAppOrigin;
    }
    return collectLanDevOrigins(interfaces, port).join(",");
}

if (import.meta.main) {
    const flatInterfaces = Object.values(networkInterfaces()).flatMap(
        (list) => list ?? [],
    );
    const origin = resolveLanDevOriginEnv(
        process.env.APP_ORIGIN,
        flatInterfaces,
        5173,
    );
    console.log(`[dev:api:lan] APP_ORIGIN=${origin}`);

    const child = spawn(
        process.execPath,
        ["--import", "./scripts/node-aliases.ts", "--watch", "src/main.ts"],
        {
            env: {
                ...process.env,
                ENCRYPTION_KEY: process.env.ENCRYPTION_KEY ?? "abc",
                APP_ORIGIN: origin,
            },
            stdio: "inherit",
        },
    );

    const forwardSignal = (sig: NodeJS.Signals) => {
        try {
            child.kill(sig);
        } catch {
            // Child process may have already exited.
        }
    };
    process.on("SIGINT", () => forwardSignal("SIGINT"));
    process.on("SIGTERM", () => forwardSignal("SIGTERM"));

    child.once("close", (code, signal) => {
        process.exit(code ?? (signal ? 1 : 0));
    });
}
