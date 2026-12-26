import { CryptoVault } from "./vault.ts";

const VAULT_CACHE_MAX_ENTRIES = 16;
const vaultCache = new Map<string, CryptoVault>();

export class EncryptionKeyUnavailableError extends Error {
    constructor(message = "服务器未配置加密密钥，请联系管理员处理") {
        super(message);
        this.name = "EncryptionKeyUnavailableError";
    }
}

export function resolveEncryptionKey(explicitKey?: string): string {
    const key = explicitKey ??
        process.env.ENCRYPTION_KEY ??
        process.env.APP_KEY ??
        process.env.APP_SECRET;
    if (!key || key.trim().length === 0) {
        throw new EncryptionKeyUnavailableError();
    }
    return key;
}

export function isEncryptionKeyConfigured(explicitKey?: string): boolean {
    const key = explicitKey ??
        process.env.ENCRYPTION_KEY ??
        process.env.APP_KEY ??
        process.env.APP_SECRET;
    return Boolean(key && key.trim().length > 0);
}

export function getAppCryptoVault(explicitKey?: string): CryptoVault {
    const key = resolveEncryptionKey(explicitKey);
    const cached = vaultCache.get(key);
    if (cached) {
        vaultCache.delete(key);
        vaultCache.set(key, cached);
        return cached;
    }
    while (vaultCache.size >= VAULT_CACHE_MAX_ENTRIES) {
        const oldest = vaultCache.keys().next().value;
        if (oldest === undefined) break;
        vaultCache.delete(oldest);
    }
    const vault = new CryptoVault({ masterKey: key });
    vaultCache.set(key, vault);
    return vault;
}
