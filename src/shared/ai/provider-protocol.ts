export const protocolChoices = ["auto", "openai-compatible", "gemini", "anthropic", "ollama"] as const;
export type ProtocolChoice = (typeof protocolChoices)[number];
export type ProviderProtocol = Exclude<ProtocolChoice, "auto">;
export type AuthMode = "key" | "none";

/** Only interpret a pasted directory endpoint when establishing a connection.
 * Do not silently retarget credentials already stored for an older root. */
export function providerApiRoot(baseUrl: string, choice: ProtocolChoice = "auto"): string {
    const url = URL.parse(baseUrl);
    if (!url || url.search || url.hash || url.username || url.password) return baseUrl.trim();
    const root = url.href.replace(/\/+$/, "");
    if (choice === "ollama") return root.replace(/\/api\/tags$/, "/api");
    return url.pathname === "/" ? root : root.replace(/\/models$/, "");
}

export function geminiModelId(value: string) {
    const id = value.replace(/^models\//, "");
    // Proxy IDs are opaque (the native client encodes them as one segment).
    // A second resource prefix would be stripped again on dispatch.
    if (id && !id.startsWith("models/") && id !== "." && id !== ".." && !/[\s\p{Cc}]/u.test(id)) return id;
}

/** Never infer a native protocol from a model name, hostname substring, or an arbitrary proxy path. */
export function resolveProviderProtocol(baseUrl: string, choice: ProtocolChoice = "auto"): ProviderProtocol {
    if (choice !== "auto") return choice;
    const root = providerApiRoot(baseUrl);
    if (root === "https://generativelanguage.googleapis.com/v1beta" || root === "https://generativelanguage.googleapis.com/v1") return "gemini";
    if (root === "https://api.anthropic.com/v1") return "anthropic";
    return "openai-compatible";
}

/** A local, keyless server must be selected explicitly. Network permission is checked separately. */
export function isLocalOllama(baseUrl: string): boolean {
    const url = URL.parse(baseUrl);
    return !!url && (url.protocol === "http:" || url.protocol === "https:") &&
        !url.username && !url.password && !url.search && !url.hash &&
        (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]");
}
