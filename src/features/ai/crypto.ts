import type { CryptoVault } from "../../internal/crypto/vault.ts";
import {
    getAppCryptoVault,
    resolveEncryptionKey,
} from "../../internal/crypto/app-vault.ts";

export { resolveEncryptionKey };

export function getCryptoVault(explicitKey?: string): CryptoVault {
    return getAppCryptoVault(explicitKey);
}

export async function encryptApiKey(
    apiKey: string,
    explicitKey?: string,
): Promise<string> {
    const vault = getAppCryptoVault(explicitKey);
    const { cipher } = await vault.fields.encrypt(apiKey);
    return cipher;
}

export async function decryptApiKey(
    cipher: string,
    explicitKey?: string,
): Promise<string> {
    const vault = getAppCryptoVault(explicitKey);
    return await vault.fields.decrypt(cipher);
}

export async function readProviderKey(
    provider: { encryptedApiKey: string; authMode?: string },
    encryptionKey?: string,
): Promise<string> {
    if (provider.authMode === "none") return "";
    return decryptApiKey(provider.encryptedApiKey, encryptionKey);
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
