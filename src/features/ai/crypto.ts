import { CryptoVault } from "../../internal/crypto/vault.ts";

const VAULT_CACHE_MAX_ENTRIES = 16;
const vaultCache = new Map<string, CryptoVault>();

export function resolveEncryptionKey(explicitKey?: string): string {
    const key = explicitKey ??
        Deno.env.get("ENCRYPTION_KEY") ??
        Deno.env.get("APP_KEY") ??
        Deno.env.get("APP_SECRET");
    if (!key || key.trim().length === 0) {
        throw new Error("服务器未配置加密密钥，请联系管理员处理");
    }
    return key;
}

export function getCryptoVault(explicitKey?: string): CryptoVault {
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

export async function encryptApiKey(
    apiKey: string,
    explicitKey?: string,
): Promise<string> {
    const vault = getCryptoVault(explicitKey);
    const { cipher } = await vault.fields.encrypt(apiKey);
    return cipher;
}

export async function decryptApiKey(
    cipher: string,
    explicitKey?: string,
): Promise<string> {
    const vault = getCryptoVault(explicitKey);
    return await vault.fields.decrypt(cipher);
}

export function maskApiKey(apiKey: string): string {
    if (!apiKey) return "";
    const trimmed = apiKey.trim();
    if (trimmed.length <= 8) {
        return "********";
    }
    const prefix = trimmed.slice(0, 3);
    const suffix = trimmed.slice(-4);
    return `${prefix}...${suffix}`;
}
