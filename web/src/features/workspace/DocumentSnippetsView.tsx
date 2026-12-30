import {
    type ReactNode,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { Check, Copy, Plus } from "lucide-react";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import {
    DOCUMENT_PAGE_MAX_LIMIT,
    type DocumentPageDto,
    type DocumentSnippetLangCountDto,
    type DocumentSnippetLangsDto,
    type DocumentSummaryDto,
} from "@shared/documents.ts";
import { normalizeCodeLang } from "@shared/command-preview.ts";
import { api } from "../../lib/api.ts";
import { HighlightedCode } from "../../components/searcher/HighlightedCode.tsx";
import {
    EmptyState,
    LoadingState,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import type { DocumentEventSubscriptions } from "../documents/document-event-subscriptions.ts";
import { errorText } from "./workspace-dialogs.tsx";

export interface DocumentSnippetsViewProps {
    leading?: ReactNode;
    revision: number;
    eventSubscriptions?: DocumentEventSubscriptions;
    onOpenDocument: (id: string) => void;
    onNewSnippet: () => void;
}

export default function DocumentSnippetsView({
    leading,
    revision,
    eventSubscriptions,
    onOpenDocument,
    onNewSnippet,
}: DocumentSnippetsViewProps) {
    const [result, setResult] = useState<DocumentPageDto & {
        lang: string;
        revision: number;
        reloadTick: number;
        signal: AbortSignal;
    }>();
    const [langCounts, setLangCounts] = useState<DocumentSnippetLangCountDto[]>(
        [],
    );
    const [loadingMore, setLoadingMore] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
    const [selectedLang, setSelectedLang] = useState<string>("all");
    const [copiedId, setCopiedId] = useState<string | null>(null);
    const [reloadTick, setReloadTick] = useState(0);
    const page = result?.lang === selectedLang ? result : undefined;
    const items = page?.items ?? [];
    const fresh = page?.revision === revision && page.reloadTick === reloadTick;
    const loading = !error && !fresh && items.length === 0;
    const nextCursor = fresh ? page.nextCursor : null;
    const copyRequest = useRef(0);
    const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const refresh = useCallback(() => {
        setReloadTick((value) => value + 1);
    }, []);

    useEffect(() => eventSubscriptions?.subscribeAll(refresh), [
        eventSubscriptions,
        refresh,
    ]);
    useEffect(() => {
        return () => {
            copyRequest.current++;
            if (copyTimerRef.current !== null) {
                clearTimeout(copyTimerRef.current);
            }
        };
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        api<DocumentSnippetLangsDto>("/api/documents/snippets/langs", {
            signal: controller.signal,
        })
            .then((data) => {
                if (controller.signal.aborted) return;
                const nextLangs = data.items ?? [];
                setLangCounts(nextLangs);
                setSelectedLang((cur) =>
                    cur !== "all" && !nextLangs.some((entry) =>
                            entry.lang === cur
                        )
                        ? "all"
                        : cur
                );
            })
            .catch(() => {});
        return () => controller.abort();
    }, [reloadTick, revision]);

    useEffect(() => {
        const controller = new AbortController();
        setError(null);
        setLoadMoreError(null);
        setLoadingMore(false);
        // A refresh can keep its rows, but switching back must not revive a cancelled cursor.
        setResult((current) =>
            current?.lang === selectedLang ? current : undefined
        );
        const params = new URLSearchParams({
            scope: "snippets",
            limit: String(DOCUMENT_PAGE_MAX_LIMIT),
        });
        if (selectedLang !== "all") params.set("lang", selectedLang);
        api<DocumentPageDto>(`/api/documents?${params}`, {
            signal: controller.signal,
        })
            .then((data) => {
                if (controller.signal.aborted) return;
                setResult({
                    items: data.items,
                    nextCursor: data.nextCursor,
                    lang: selectedLang,
                    revision,
                    reloadTick,
                    signal: controller.signal,
                });
            })
            .catch((cause: unknown) => {
                if (
                    controller.signal.aborted ||
                    (cause instanceof DOMException &&
                        cause.name === "AbortError")
                ) return;
                setError(errorText(cause, "加载片段失败"));
            });
        return () => controller.abort();
    }, [revision, reloadTick, selectedLang]);

    const handleLoadMore = async () => {
        if (!page || !nextCursor || loadingMore || page.signal.aborted) return;
        setLoadingMore(true);
        setLoadMoreError(null);
        try {
            const params = new URLSearchParams({
                scope: "snippets",
                limit: String(DOCUMENT_PAGE_MAX_LIMIT),
                cursor: nextCursor,
            });
            if (selectedLang !== "all") params.set("lang", selectedLang);
            const data = await api<DocumentPageDto>(
                `/api/documents?${params}`,
                { signal: page.signal },
            );
            if (page.signal.aborted) return;
            const seen = new Set(page.items.map((entry) => entry.id));
            setResult({
                ...page,
                items: [
                    ...page.items,
                    ...data.items.filter((entry) => !seen.has(entry.id)),
                ],
                nextCursor: data.nextCursor,
            });
        } catch (cause) {
            if (!page.signal.aborted) {
                setLoadMoreError(errorText(cause, "加载更多片段失败"));
            }
        } finally {
            if (!page.signal.aborted) setLoadingMore(false);
        }
    };

    const totalCount = useMemo(
        () =>
            selectedLang === "all"
                ? items.length
                : (langCounts.find((entry) => entry.lang === selectedLang)
                    ?.count ?? items.length),
        [items.length, langCounts, selectedLang],
    );

    const handleCopy = async (item: DocumentSummaryDto) => {
        const command = item.primaryCommand?.trim();
        if (!command) return;
        const request = ++copyRequest.current;
        try {
            await navigator.clipboard.writeText(command);
            if (request !== copyRequest.current) return;
            setCopiedId(item.id);
            if (copyTimerRef.current !== null) {
                clearTimeout(copyTimerRef.current);
            }
            copyTimerRef.current = setTimeout(() => {
                setCopiedId((cur) => (cur === item.id ? null : cur));
                copyTimerRef.current = null;
            }, 1500);
        } catch {
            // Clipboard permission failure should not break navigation.
        }
    };

    return (
        <section
            className="documents-overview flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
            data-documents-overview="snippets"
            aria-label="片段库"
        >
            <header className="documents-overview__header flex flex-none items-center gap-[var(--space-2)] px-[var(--space-5)] pb-[var(--space-3)]">
                {leading && <div className="flex-none">{leading}</div>}
                <div className="flex min-w-0 flex-1 items-baseline gap-[var(--space-2)]">
                    <h2 className="m-0 text-[length:var(--font-title-size)] leading-[var(--font-title-line-height)] font-semibold text-[var(--foreground)]">
                        片段
                    </h2>
                    {!loading && totalCount > 0 && (
                        <span className="text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)] tabular-nums">
                            {totalCount}
                        </span>
                    )}
                </div>
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={onNewSnippet}
                    data-snippets-action="create"
                >
                    <ChromeIcon
                        name="plus"
                        fallback={Plus}
                        className="icon-sm"
                        aria-hidden="true"
                    />
                    <span>新建片段</span>
                </Button>
            </header>

            {langCounts.length > 0 && (
                <div
                    className="documents-overview__filters flex flex-none flex-wrap gap-[var(--space-1)] px-[var(--space-5)] pb-[var(--space-3)]"
                    role="group"
                    aria-label="按语言筛选"
                >
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="documents-tag-chip"
                        aria-pressed={selectedLang === "all"}
                        onClick={() => setSelectedLang("all")}
                    >
                        全部
                    </Button>
                    {langCounts.map(({ lang, count }) => (
                        <Button
                            key={lang}
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="documents-tag-chip"
                            aria-pressed={selectedLang === lang}
                            onClick={() => setSelectedLang(lang)}
                        >
                            <span>{lang}</span>
                            <span className="tabular-nums opacity-72">
                                {count}
                            </span>
                        </Button>
                    ))}
                </div>
            )}

            <div className="documents-overview__scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-[var(--space-5)] pb-[var(--space-6)]">
                {loading && (
                    <LoadingState density="compact">加载中…</LoadingState>
                )}
                {error && (
                    <StatusBanner tone="error" density="compact">
                        <div className="flex w-full min-w-0 items-center justify-between gap-2">
                            <span>{error}</span>
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={refresh}
                            >
                                重试
                            </Button>
                        </div>
                    </StatusBanner>
                )}
                {!loading && !error && items.length === 0 && (
                    <EmptyState
                        illustration="empty-documents"
                        illustrationSize="sm"
                        title={items.length === 0 ? "暂无片段" : "该语言下暂无片段"}
                        description={items.length === 0
                            ? "将常用命令或代码文档设为片段，即可在此和快捷搜索中一键复制。"
                            : undefined}
                        headingLevel={3}
                        density="compact"
                        action={items.length === 0
                            ? (
                                <Button
                                    type="button"
                                    variant="default"
                                    size="sm"
                                    onClick={onNewSnippet}
                                >
                                    新建片段
                                </Button>
                            )
                            : undefined}
                    />
                )}
                {!error && items.length > 0 && (
                    <div className="documents-snippets-grid">
                        {items.map((item) => {
                            const command = item.primaryCommand?.trim() ?? "";
                            const lang = normalizeCodeLang(
                                item.primaryCommandLang,
                            );
                            const isCopied = copiedId === item.id;
                            return (
                                <article
                                    key={item.id}
                                    className="documents-snippet-card"
                                    data-snippet-id={item.id}
                                >
                                    <div className="documents-snippet-card__head flex min-w-0 items-center gap-[var(--space-1-5)]">
                                        <button
                                            type="button"
                                            className="documents-snippet-card__title min-w-0 flex-1 truncate border-0 bg-transparent p-0 text-start text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] font-medium text-[var(--foreground)] cursor-pointer"
                                            onClick={() =>
                                                onOpenDocument(item.id)}
                                            aria-label={`打开片段：${item.displayTitle}`}
                                        >
                                            {item.displayTitle}
                                        </button>
                                        {lang && (
                                            <span className="documents-snippet-card__lang flex-none font-[family-name:var(--font-mono)] text-[length:var(--font-metadata-size)] leading-none text-[var(--muted)]">
                                                {lang}
                                            </span>
                                        )}
                                        {command && (
                                            <Tooltip>
                                                <TooltipTrigger
                                                    render={
                                                        <Button
                                                            type="button"
                                                            variant="ghost"
                                                            size="icon"
                                                            className="documents-snippet-card__copy flex-none"
                                                            aria-label={isCopied
                                                                ? `已复制：${item.displayTitle}`
                                                                : `复制命令：${item.displayTitle}`}
                                                            onClick={() =>
                                                                void handleCopy(
                                                                    item,
                                                                )}
                                                        />
                                                    }
                                                >
                                                    {isCopied
                                                        ? (
                                                            <ChromeIcon
                                                                name="check"
                                                                fallback={Check}
                                                                className="icon-sm text-[var(--accent)]"
                                                                aria-hidden="true"
                                                            />
                                                        )
                                                        : (
                                                            <ChromeIcon
                                                                name="copy"
                                                                fallback={Copy}
                                                                className="icon-sm"
                                                                aria-hidden="true"
                                                            />
                                                        )}
                                                </TooltipTrigger>
                                                <TooltipContent>
                                                    {isCopied ? "已复制" : "复制"}
                                                </TooltipContent>
                                            </Tooltip>
                                        )}
                                    </div>
                                    <div className="documents-snippet-card__body block w-full text-start">
                                        {command
                                            ? (
                                                <pre className="documents-snippet-card__code m-0 font-[family-name:var(--font-mono)] text-[length:var(--font-code-size)] leading-[var(--font-code-line-height)]">
                                                    <HighlightedCode
                                                        lang={lang ?? ""}
                                                        code={command}
                                                    />
                                                </pre>
                                            )
                                            : (
                                                <p className="m-0 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                                                    {item.snippet ||
                                                        "点击添加命令或代码块"}
                                                </p>
                                            )}
                                    </div>
                                </article>
                            );
                        })}
                    </div>
                )}
                {loadMoreError && (
                    <div className="pt-[var(--space-3)]">
                        <StatusBanner tone="error" density="compact">
                            <div className="flex w-full min-w-0 items-center justify-between gap-2">
                                <span>{loadMoreError}</span>
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => void handleLoadMore()}
                                >
                                    重试
                                </Button>
                            </div>
                        </StatusBanner>
                    </div>
                )}
                {nextCursor && !error && (
                    <div className="flex justify-center pt-[var(--space-4)]">
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={loadingMore}
                            onClick={() => void handleLoadMore()}
                        >
                            {loadingMore ? "加载中…" : "加载更多"}
                        </Button>
                    </div>
                )}
            </div>
        </section>
    );
}
