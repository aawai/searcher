import type {
    SourceCitation,
    WebSearchProviderType,
} from "../types.ts";

export interface WebSearchResultItem {
    title: string;
    url: string;
    content: string;
}

export interface WebSearchExecutionResult {
    results: WebSearchResultItem[];
    sources: SourceCitation[];
}

export interface ResolvedExternalWebSearchConfig {
    source: "db" | "env";
    providerType: WebSearchProviderType;
    baseUrl?: string;
    apiKey?: string;
    googleCseCx?: string;
    preferNative: boolean;
}

export interface WebSearchCapabilitiesSummary {
    externalConfigured: boolean;
    externalProvider: WebSearchProviderType | null;
    preferNative: boolean;
}

export interface WebSearchAdapterOptions {
    maxResults: number;
    timeoutMs: number;
    fetchFn: typeof fetch;
    signal?: AbortSignal;
}

export interface WebSearchAdapter {
    readonly providerType: WebSearchProviderType;
    search(
        query: string,
        config: ResolvedExternalWebSearchConfig,
        options: WebSearchAdapterOptions,
    ): Promise<WebSearchResultItem[]>;
}
