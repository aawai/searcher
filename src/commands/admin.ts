import { readSync } from "node:fs";
import { parseArgs } from "node:util";
import { eq } from "drizzle-orm";
import { openDatabase } from "../db/database.ts";
import { preferences, sessions, users } from "../db/schema.ts";
import { AuthService } from "../features/auth/service.ts";
import {
    AUTH_CREDENTIAL_RULES,
    AUTH_USERNAME_PATTERN,
    DEFAULT_BOTANICAL_SCENE,
} from "../shared/contracts.ts";

const decoder = new TextDecoder("utf-8");

const usernameRules = AUTH_CREDENTIAL_RULES.username;
const passwordRules = AUTH_CREDENTIAL_RULES.password;
const usernamePattern = new RegExp(AUTH_USERNAME_PATTERN);
const passwordLengthMessage =
    `密码长度须为 ${passwordRules.minLength}–${passwordRules.maxLength} 个字符`;

function readStdinSync(buf: Uint8Array): number | null {
    try {
        const n = readSync(0, buf, 0, buf.length, null);
        return n === 0 ? null : n;
    } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "EAGAIN") return 0;
        throw err;
    }
}

function createHiddenInputReader(): (prompt: string) => string {
    let pipedRemainder = "";
    return function readHiddenInput(prompt: string): string {
        const encoder = new TextEncoder();
        process.stdout.write(encoder.encode(prompt));

        const isTerminal = Boolean(process.stdin.isTTY);

        if (!isTerminal) {
            // Non-interactive / piped input (e.g. CI, scripts, pipe): read single byte or buffered chunks until newline or EOF
            const buf = new Uint8Array(1);
            while (true) {
                const nlIdx = pipedRemainder.indexOf("\n");
                if (nlIdx !== -1) {
                    let line = pipedRemainder.slice(0, nlIdx);
                    pipedRemainder = pipedRemainder.slice(nlIdx + 1);
                    if (line.endsWith("\r")) {
                        line = line.slice(0, -1);
                    }
                    return line;
                }

                const n = readStdinSync(buf);
                if (n === null) {
                    let line = pipedRemainder;
                    pipedRemainder = "";
                    if (line.endsWith("\r")) {
                        line = line.slice(0, -1);
                    }
                    return line;
                }
                if (n === 0) continue;
                pipedRemainder += decoder.decode(buf.subarray(0, n), {
                    stream: true,
                });
            }
        }

        let rawEnabled = false;
        try {
            process.stdin.setRawMode?.(true);
            rawEnabled = true;
        } catch {
            rawEnabled = false;
        }

        const buf = new Uint8Array(32);
        let result = "";

        try {
            outer: while (true) {
                const n = readStdinSync(buf);
                if (n === null) break;
                if (n === 0) continue;
                const decoded = decoder.decode(buf.subarray(0, n), {
                    stream: true,
                });

                for (const char of decoded) {
                    if (char === "\r" || char === "\n") {
                        break outer;
                    } else if (char === "\u0003") { // Ctrl+C
                        process.stdout.write(encoder.encode("\n"));
                        process.exit(130);
                    } else if (char === "\u0004") { // Ctrl+D (EOF)
                        break outer;
                    } else if (char === "\u007f" || char === "\b") { // Backspace
                        if (result.length > 0) {
                            result = Array.from(result).slice(0, -1).join("");
                        }
                    } else if (char >= " " || char === "\t") {
                        result += char;
                    }
                }
            }
        } finally {
            if (rawEnabled) {
                try {
                    process.stdin.setRawMode?.(false);
                } catch {
                    // Ignore
                }
            }
            process.stdout.write(encoder.encode("\n"));
        }

        return result;
    };
}
function normalizeUsername(raw: string): string {
    const trimmed = raw.trim().toLowerCase();
    if (!usernamePattern.test(trimmed)) {
        throw new Error(
            `用户名格式不正确：须为 ${usernameRules.minLength}–${usernameRules.maxLength} 位字母、数字或下划线`,
        );
    }
    return trimmed;
}

function validatePassword(password: string): void {
    if (
        password.length < passwordRules.minLength ||
        password.length > passwordRules.maxLength
    ) {
        throw new Error(passwordLengthMessage);
    }
}

/** Non-interactive admin creation helper shared by CLI and tests. */
export async function insertAdminAccount(
    store: ReturnType<typeof openDatabase>,
    params: {
        username: string;
        passwordHash: string;
        now?: number;
        userId?: string;
    },
): Promise<string> {
    const currentTime = params.now ?? Date.now();
    const userId = params.userId ?? crypto.randomUUID();
    await store.run(async (db) => {
        await db.transaction(async (tx) => {
            await tx.insert(users).values({
                id: userId,
                username: params.username,
                displayName: params.username,
                passwordHash: params.passwordHash,
                role: "admin",
                disabled: false,
                authVersion: 1,
                createdAt: currentTime,
                updatedAt: currentTime,
            });

            await tx.insert(preferences).values({
                userId,
                defaultEngine: "bing",
                theme: "system",
                botanicalScene: DEFAULT_BOTANICAL_SCENE,
            });
        });
    });
    return userId;
}

async function handleCreateAdmin(
    dbPath: string,
    usernameArg: string,
    origin: string,
) {
    const username = normalizeUsername(usernameArg);
    const store = openDatabase(dbPath);

    try {
        const existing = await store.run(async (db) => {
            const rows = await db
                .select({ id: users.id })
                .from(users)
                .where(eq(users.username, username))
                .limit(1)
                .all();
            return rows[0] ?? null;
        });

        if (existing) {
            console.error(
                `错误：用户 '${username}' 已存在，无法重复创建或直接设为管理员`,
            );
            process.exit(1);
        }

        const readHiddenInput = createHiddenInputReader();
        const pass1 = readHiddenInput(
            `请输入管理员密码（${passwordRules.minLength}–${passwordRules.maxLength} 个字符）：`,
        );
        validatePassword(pass1);

        const pass2 = readHiddenInput("请再次输入管理员密码确认：");
        if (pass1 !== pass2) {
            console.error("错误：两次输入的密码不一致");
            process.exit(1);
        }

        const authService = new AuthService({ store, origin });
        const passwordHash = await authService.hashPassword(pass1);
        await insertAdminAccount(store, { username, passwordHash });

        console.log(`管理员账户 '${username}' 创建成功`);
    } finally {
        await store.close();
    }
}

async function handleResetAdmin(
    dbPath: string,
    usernameArg: string,
    origin: string,
) {
    const username = normalizeUsername(usernameArg);
    const store = openDatabase(dbPath);

    try {
        const target = await store.run(async (db) => {
            const rows = await db
                .select({
                    id: users.id,
                    role: users.role,
                    authVersion: users.authVersion,
                })
                .from(users)
                .where(eq(users.username, username))
                .limit(1)
                .all();
            return rows[0] ?? null;
        });

        if (!target) {
            console.error(`错误：用户 '${username}' 不存在`);
            process.exit(1);
        }

        const readHiddenInput = createHiddenInputReader();
        const pass1 = readHiddenInput(
            `请输入新密码（${passwordRules.minLength}–${passwordRules.maxLength} 个字符）：`,
        );
        validatePassword(pass1);

        const pass2 = readHiddenInput("请再次输入新密码确认：");
        if (pass1 !== pass2) {
            console.error("错误：两次输入的密码不一致");
            process.exit(1);
        }

        const authService = new AuthService({ store, origin });
        const passwordHash = await authService.hashPassword(pass1);
        const currentTime = Date.now();

        await store.run(async (db) => {
            await db.transaction(async (tx) => {
                const [current] = await tx
                    .select({ authVersion: users.authVersion })
                    .from(users)
                    .where(eq(users.id, target.id))
                    .limit(1)
                    .all();

                if (!current) {
                    throw new Error(`用户 '${username}' 不存在`);
                }

                // Optimistic concurrency check: verify authVersion has not changed while entering password
                if (current.authVersion !== target.authVersion) {
                    throw new Error("用户凭据已被其他操作更新，请重试");
                }

                await tx
                    .update(users)
                    .set({
                        passwordHash,
                        authVersion: current.authVersion + 1,
                        updatedAt: currentTime,
                    })
                    .where(eq(users.id, target.id));

                await tx.delete(sessions).where(eq(sessions.userId, target.id));
            });
        });

        console.log(`用户 '${username}' 密码已重置，已撤销该用户全部会话`);
    } finally {
        await store.close();
    }
}

async function main() {
    const { values: args, positionals } = parseArgs({
        args: process.argv.slice(2),
        allowPositionals: true,
        options: {
            db: {
                type: "string",
                default: process.env.DATABASE_PATH ?? "./data/searcher.sqlite",
            },
            origin: {
                type: "string",
                default: process.env.APP_ORIGIN ?? "http://localhost:34567",
            },
        },
    });

    const command = positionals[0];
    const targetUsername = positionals[1];

    if (
        !command || !targetUsername ||
        (command !== "create" && command !== "reset")
    ) {
        console.error("用法:");
        console.error("  pnpm run admin:create -- <username>");
        console.error("  pnpm run admin:reset -- <username>");
        process.exit(1);
    }

    try {
        if (command === "create") {
            await handleCreateAdmin(args.db, targetUsername, args.origin);
        } else if (command === "reset") {
            await handleResetAdmin(args.db, targetUsername, args.origin);
        }
    } catch (err) {
        console.error(
            `执行失败: ${err instanceof Error ? err.message : String(err)}`,
        );
        process.exit(1);
    }
}

if (import.meta.main) {
    await main();
}
