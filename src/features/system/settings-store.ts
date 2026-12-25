import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { SystemSettingsDto } from "./types.ts";
import { DEFAULT_THEME, isThemeId } from "../../shared/contracts.ts";

export const DEFAULT_SYSTEM_SETTINGS: SystemSettingsDto = {
    auditRetentionDays: 90,
    allowRegistration: true,
    defaultEngine: "bing",
    defaultTheme: DEFAULT_THEME,
    defaultSearchTarget: "same",
};

export class SystemSettingsStore {
    readonly #configPath: string;
    #current: SystemSettingsDto;
    #loaded: boolean;
    #lockTail: Promise<void> = Promise.resolve();

    constructor(configPath?: string) {
        if (configPath) {
            this.#configPath = configPath;
        } else {
            const dbPath = process.env.DATABASE_PATH ??
                "./data/searcher.sqlite";
            if (dbPath === ":memory:" || process.env.NODE_ENV === "test") {
                this.#configPath = ":memory:";
            } else {
                this.#configPath = join(
                    dirname(dbPath),
                    "system-settings.json",
                );
            }
        }
        this.#current = { ...DEFAULT_SYSTEM_SETTINGS };
        this.#loaded = this.#configPath === ":memory:";
    }

    async #withLock<T>(fn: () => Promise<T>): Promise<T> {
        const prev = this.#lockTail;
        const { promise, resolve } = Promise.withResolvers<void>();
        this.#lockTail = promise;
        await prev;
        try {
            return await fn();
        } finally {
            resolve();
        }
    }

    async get(): Promise<SystemSettingsDto> {
        if (this.#loaded) {
            return { ...this.#current };
        }
        return await this.#withLock(async () => {
            if (!this.#loaded) {
                this.#current = await this.#readUnsafe();
                this.#loaded = true;
            }
            return { ...this.#current };
        });
    }

    async update(
        patch: Partial<SystemSettingsDto>,
    ): Promise<SystemSettingsDto> {
        return await this.#withLock(async () => {
            if (!this.#loaded) {
                this.#current = await this.#readUnsafe();
                this.#loaded = true;
            }
            const current = this.#current;
            const next: SystemSettingsDto = {
                auditRetentionDays:
                    typeof patch.auditRetentionDays === "number" &&
                        patch.auditRetentionDays >= 1 &&
                        patch.auditRetentionDays <= 3650
                        ? Math.floor(patch.auditRetentionDays)
                        : current.auditRetentionDays,
                allowRegistration: typeof patch.allowRegistration === "boolean"
                    ? patch.allowRegistration
                    : current.allowRegistration,
                defaultEngine: patch.defaultEngine &&
                        ["google", "bing", "baidu", "duckduckgo"].includes(
                            patch.defaultEngine,
                        )
                    ? patch.defaultEngine
                    : current.defaultEngine,
                defaultTheme: isThemeId(patch.defaultTheme)
                    ? patch.defaultTheme
                    : current.defaultTheme,
                defaultSearchTarget: patch.defaultSearchTarget &&
                        ["same", "new"].includes(patch.defaultSearchTarget)
                    ? patch.defaultSearchTarget
                    : current.defaultSearchTarget,
            };

            await this.#writeUnsafe(next);
            this.#current = next;
            this.#loaded = true;
            return { ...next };
        });
    }

    async #readUnsafe(): Promise<SystemSettingsDto> {
        if (this.#configPath === ":memory:") {
            return { ...this.#current };
        }
        try {
            const text = await readFile(this.#configPath, "utf8");
            const parsed = JSON.parse(text) as Partial<SystemSettingsDto>;
            return {
                auditRetentionDays:
                    typeof parsed.auditRetentionDays === "number" &&
                        parsed.auditRetentionDays >= 1 &&
                        parsed.auditRetentionDays <= 3650
                        ? Math.floor(parsed.auditRetentionDays)
                        : DEFAULT_SYSTEM_SETTINGS.auditRetentionDays,
                allowRegistration: typeof parsed.allowRegistration === "boolean"
                    ? parsed.allowRegistration
                    : DEFAULT_SYSTEM_SETTINGS.allowRegistration,
                defaultEngine: parsed.defaultEngine &&
                        ["google", "bing", "baidu", "duckduckgo"].includes(
                            parsed.defaultEngine,
                        )
                    ? parsed.defaultEngine
                    : DEFAULT_SYSTEM_SETTINGS.defaultEngine,
                defaultTheme: isThemeId(parsed.defaultTheme)
                    ? parsed.defaultTheme
                    : DEFAULT_SYSTEM_SETTINGS.defaultTheme,
                defaultSearchTarget: parsed.defaultSearchTarget &&
                        ["same", "new"].includes(parsed.defaultSearchTarget)
                    ? parsed.defaultSearchTarget
                    : DEFAULT_SYSTEM_SETTINGS.defaultSearchTarget,
            };
        } catch {
            return { ...this.#current };
        }
    }

    async #writeUnsafe(settings: SystemSettingsDto): Promise<void> {
        if (this.#configPath === ":memory:") {
            return;
        }
        await mkdir(dirname(this.#configPath), { recursive: true });
        const tmp =
            `${this.#configPath}.tmp.${Date.now()}.${crypto.randomUUID()}`;
        try {
            await writeFile(tmp, JSON.stringify(settings, null, 2), "utf8");
            await rename(tmp, this.#configPath);
        } catch (error) {
            try {
                await rm(tmp);
            } catch {
                // Ignore temp file cleanup failure
            }
            throw error;
        }
    }
}
