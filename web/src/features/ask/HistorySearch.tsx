import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useOptionalAppState } from "../../app/state.tsx";
import type { HistoryFacets, HistoryPage, HistoryQuery } from "@shared/ai/search.ts";
import { SlidersHorizontal, X } from "lucide-react";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import {
    NativeSelect,
    NativeSelectOption,
} from "../../components/ui/native-select.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { splitHighlightSegments } from "./ask-ui-helpers.ts";
import type { AiConversationDto } from "./types.ts";
import "./history-search.css";

const views = {
    all: "全部对话",
    recent: "最近对话",
    pinned: "置顶",
    favorite: "全部收藏",
    archived: "已归档",
    closed: "最近关闭",
};
export type HistoryView = keyof typeof views;
export interface HistorySearchState {
    view: HistoryView;
    controls: React.ReactNode;
    renderControls: (allowOpen: boolean, anchor?: HTMLElement | null) => React.ReactNode;
    closeFilters: () => void;
    remote: boolean;
    loadMore?: () => void;
    loadingMore: boolean;
    results: (
        locate: (id: string, message: string | null) => void,
        renderConversation?: (item: AiConversationDto) => React.ReactNode,
    ) => React.ReactNode;
}
type Filters = {
    role?: string;
    model?: string;
    from?: string;
    to?: string;
    hasAttachment?: string;
    hasDocument?: string;
    documentId?: string | null;
    scope?: string;
    spaceId?: string;
};
const choices = {
    role: { user: "我的提问", assistant: "助手回答" },
    scope: { title: "标题", message: "正文" },
    hasAttachment: { true: "有附件", false: "无附件" },
    hasDocument: { true: "有文档", false: "无文档" },
};
const labels = {
    role: "角色",
    scope: "位置",
    hasAttachment: "附件",
    hasDocument: "文档",
};

function distinctLabels(options: { label: string; value: string }[]) {
    const counts = new Map<string, number>();
    return options.map(({ value, label }) => {
        const number = (counts.get(label) ?? 0) + 1;
        counts.set(label, number);
        return (
            <NativeSelectOption key={value} value={value}>
                {number > 1 ? label + "（" + number + "）" : label}
            </NativeSelectOption>
        );
    });
}

function useHistoryScope(history: AiConversationDto[], setFilters: React.Dispatch<React.SetStateAction<Filters>>) {
    const app = useOptionalAppState();
    const session = !app ? undefined : app.authConfirmed && app.authSession.userId === app.user?.id &&
        app.authSession.isCurrent() ? app.authSession : null;
    const [previous, setPrevious] = useState(session);
    if (previous !== session) {
        setPrevious(session);
        setFilters({});
    }
    const [revision, setRevision] = useState(0);
    useLayoutEffect(() => {
        const events = session?.documentEvents;
        if (!events) return;
        const invalidate = ({ documentId }: { documentId?: string }) => {
            setRevision((n) => n + 1);
            // A revoked selection must not silently widen the search to every document.
            setFilters((prev) => prev.documentId && (!documentId || prev.documentId === documentId)
                ? { ...prev, documentId: null } : prev);
        };
        const updates = events.subscribeAll(invalidate);
        const locks = events.subscribeLock(invalidate);
        return () => { updates(); locks(); };
    }, [session, setFilters]);
    return useMemo(() => ({ history, session, revision }), [history, session, revision]);
}

type HistoryScope = ReturnType<typeof useHistoryScope>;

function useFacets(enabled: boolean, space: string, scope: HistoryScope) {
    const [attempt, retry] = useState(0);
    const [result, setResult] = useState<{
        space: string;
        scope: HistoryScope;
        data?: HistoryFacets;
        error?: string;
    }>();
    useEffect(() => {
        if (!enabled || scope.session === null) return;
        const controller = new AbortController();
        const suffix = space ? "?spaceId=" + encodeURIComponent(space) : "";
        setResult(undefined);
        void api<HistoryFacets>("/api/ai/search/facets" + suffix, {
            signal: controller.signal,
        }).then(
            (data) => {
                if (!controller.signal.aborted && scope.session?.isCurrent() !== false) setResult({ space, scope, data });
            },
            () => {
                if (!controller.signal.aborted && scope.session?.isCurrent() !== false)
                    setResult({ space, scope, error: "无法加载历史模型和文档" });
            },
        );
        return () => controller.abort();
    }, [enabled, space, scope, attempt]);
    const current = result?.space === space && result.scope === scope ? result : undefined;
    return { ...current, retry: () => retry((n) => n + 1) };
}

function day(value: string, next: boolean) {
    const d = new Date(`${value}T00:00:00`);
    if (next) d.setDate(d.getDate() + 1);
    return String(d.getTime());
}

export function useHistorySearch(
    filter: string,
    spaceId: string | null,
    spaces: ReadonlyMap<string, string> | undefined,
    history: AiConversationDto[],
) {
    const [view, setView] = useState<HistoryView>("recent");
    const [filters, setFilters] = useState<Filters>({});
    const [expanded, setExpanded] = useState(false);
    const [retry, setRetry] = useState(0);
    const [cursor, setCursor] = useState("");
    const [result, setResult] = useState<{
        key: string;
        scope: HistoryScope;
        page?: HistoryPage;
        error?: string;
        cursor: string;
    }>();
    const titleOnly = filters.scope === "title";
    const scope = useHistoryScope(history, setFilters);
    const revoked = !titleOnly && filters.hasDocument === "true" && filters.documentId === null;
    const facets = useFacets(expanded && !titleOnly, spaceId || filters.spaceId || "", scope);
    const models = facets.data?.models.map(({ modelId, providerId, label }) => ({
        value: JSON.stringify([modelId, providerId]), label,
    })) ?? [];
    const query = filter.trim();
    const params = new URLSearchParams();
    if (query) params.set("query", query);
    if (spaceId) params.set("spaceId", spaceId);
    let count = 0;
    for (const [key, value] of Object.entries(filters)) {
        if (
            !value ||
            (titleOnly && !["scope", "spaceId", "from", "to"].includes(key)) ||
            (key === "spaceId" && spaceId) ||
            (key === "documentId" && filters.hasDocument !== "true")
        )
            continue;
        count++;
        if (key === "model") {
            const [modelId, providerId] = JSON.parse(value) as [string, string | null];
            params.set("modelId", modelId);
            params.set("providerId", providerId ?? "");
            continue;
        }
        params.set(
            key,
            key === "from" || key === "to" ? day(value, key === "to") : value,
        );
    }
    const remote = !!query || count > 0 || view === "favorite";
    if (view !== "all" && view !== "recent")
        params.set("view", view satisfies HistoryQuery["view"]);
    const key = remote ? params.toString() : "";
    const current =
        !revoked && result?.key === key && result.scope === scope ? result : undefined;
    const next = current ? cursor : "";
    useEffect(() => {
        if (!remote || revoked || scope.session === null) return;
        const controller = new AbortController();
        const timeout = setTimeout(
            () => {
                if (scope.session?.isCurrent() === false) return;
                const path = `/api/ai/search?${key}${next ? `&cursor=${encodeURIComponent(next)}` : ""}`;
                void api<HistoryPage>(path, { signal: controller.signal }).then(
                    (page) => {
                        if (controller.signal.aborted || scope.session?.isCurrent() === false) return;
                        setResult((prev) => ({
                            key,
                            scope,
                            cursor: next,
                            page:
                                next && prev?.page
                                    ? {
                                          ...page,
                                          items: [
                                              ...prev.page.items,
                                              ...page.items,
                                          ],
                                      }
                                    : page,
                        }));
                    },
                    (error: unknown) => {
                        if (!controller.signal.aborted && scope.session?.isCurrent() !== false)
                            setResult((prev) => ({
                                key,
                                scope,
                                cursor: next,
                                page: next && prev?.key === key && prev.scope === scope &&
                                    (!(error instanceof ApiError) || error.code >= 500) ? prev.page : undefined,
                                error:
                                    error instanceof Error
                                        ? error.message
                                        : "搜索失败",
                            }));
                    },
                );
            },
            next ? 0 : 180,
        );
        return () => {
            clearTimeout(timeout);
            controller.abort();
        };
    }, [key, scope, next, remote, retry, revoked]);
    useEffect(() => {
        setCursor("");
        setResult(undefined);
    }, [key, scope, revoked]);
    const update = (name: keyof Filters, value: string) =>
        setFilters((prev) => ({ ...prev, ...(name === "hasDocument" ? { documentId: undefined } : {}), [name]: value }));
    const activeCount = count + Number(view !== "recent");
    function clearFilters() {
        setView("recent");
        setFilters({});
    }
    const renderControls: HistorySearchState["renderControls"] = (allowOpen, anchor) => (
        <div className="ask-history-tools">
            <Popover
                open={allowOpen && expanded}
                container={anchor?.parentElement}
                onOpenChange={(next) => setExpanded(allowOpen ? next : false)}
            >
                <PopoverTrigger render={
                    <Button variant="ghost" size="icon" className="ask-history-filter-trigger"
                        data-ask-action="history-filter"
                        aria-label={activeCount ? `筛选历史对话，已选 ${activeCount} 项` : "筛选历史对话"} />
                }>
                    <ChromeIcon name="sliders" fallback={SlidersHorizontal} size={16} aria-hidden="true" />
                    {activeCount > 0 && <span aria-hidden="true">{activeCount}</span>}
                </PopoverTrigger>
                <PopoverContent className="ask-history-filters" data-ask-history-filters=""
                    anchor={anchor} side="bottom" align="start" aria-label="筛选历史对话">
                    <label>
                        分类
                        <NativeSelect
                            aria-label="历史分类"
                            value={view}
                            onChange={(event) =>
                                setView(event.currentTarget.value as HistoryView)
                            }
                        >
                            {Object.entries(views).map(([id, label]) => (
                                <NativeSelectOption key={id} value={id}>
                                    {id === "recent" && remote ? "搜索全部历史" : label}
                                </NativeSelectOption>
                            ))}
                        </NativeSelect>
                    </label>
                    {!spaceId && !!spaces?.size && (
                        <label>
                            空间
                            <NativeSelect
                                value={filters.spaceId ?? ""}
                                onChange={(e) =>
                                    update("spaceId", e.currentTarget.value)
                                }
                            >
                                <NativeSelectOption value="">
                                    全部
                                </NativeSelectOption>
                                {distinctLabels(Array.from(spaces, ([value, label]) => ({ value, label })))}
                            </NativeSelect>
                        </label>
                    )}
                    {(Object.keys(choices) as (keyof typeof choices)[]).map(
                        (name) => titleOnly && name !== "scope" ? null : (
                            <label key={name}>
                                {name === "scope" && view === "favorite" ? "收藏对象" : labels[name]}
                                <NativeSelect
                                    value={filters[name] ?? ""}
                                    onChange={(e) =>
                                        update(name, e.currentTarget.value)
                                    }
                                >
                                    <NativeSelectOption value="">
                                        不限
                                    </NativeSelectOption>
                                    {Object.entries(choices[name]).map(
                                        ([id, label]) => (
                                            <NativeSelectOption
                                                key={id}
                                                value={id}
                                            >
                                                {name === "scope" && view === "favorite" ? id === "title" ? "对话" : "消息" : label}
                                            </NativeSelectOption>
                                        ),
                                    )}
                                </NativeSelect>
                            </label>
                        ),
                    )}
                    {!titleOnly && facets.error && (
                        <div role="alert">
                            {facets.error}
                            <Button variant="ghost" onClick={facets.retry}>重试</Button>
                        </div>
                    )}
                    {!titleOnly && filters.hasDocument === "true" && (
                        <label>
                            指定文档
                            <NativeSelect
                                value={revoked ? "" : filters.documentId ?? ""}
                                disabled={!filters.documentId && !facets.data?.documents.length}
                                onChange={(e) => update("documentId", e.currentTarget.value)}
                            >
                                <NativeSelectOption value="">
                                    {revoked ? "请重新选择文档" : facets.data ? facets.data.documents.length ? "全部文档" : "无可见文档" : facets.error ? "加载失败" : "加载中…"}
                                </NativeSelectOption>
                                {facets.data && distinctLabels(facets.data.documents.map(({ id, label }) => ({ value: id, label })))}
                                {filters.documentId && !facets.data?.documents.some((d) => d.id === filters.documentId) && (
                                    <NativeSelectOption value={filters.documentId}>已选文档不可用</NativeSelectOption>
                                )}
                            </NativeSelect>
                        </label>
                    )}
                    {!titleOnly && (
                        <label>
                            模型
                            <NativeSelect
                                value={filters.model ?? ""}
                                disabled={!filters.model && !models.length}
                                onChange={(e) => update("model", e.currentTarget.value)}
                            >
                                <NativeSelectOption value="">
                                    {facets.data ? models.length ? "全部模型" : "无历史模型" : facets.error ? "加载失败" : "加载中…"}
                                </NativeSelectOption>
                                {distinctLabels(models)}
                                {filters.model && !models.some((m) => m.value === filters.model) && (
                                    <NativeSelectOption value={filters.model}>已选模型不可用</NativeSelectOption>
                                )}
                            </NativeSelect>
                        </label>
                    )}
                    <label>
                        开始
                        <Input
                            type="date"
                            value={filters.from ?? ""}
                            onValueChange={(v) => update("from", v)}
                        />
                    </label>
                    <label>
                        结束
                        <Input
                            type="date"
                            value={filters.to ?? ""}
                            onValueChange={(v) => update("to", v)}
                        />
                    </label>
                    <Button variant="ghost" onClick={clearFilters} disabled={!activeCount}>
                        重置筛选
                    </Button>
                </PopoverContent>
            </Popover>
            {activeCount > 0 && (
                <Button variant="ghost" size="icon" onClick={clearFilters} aria-label="清除筛选">
                    <X size={16} aria-hidden="true" />
                </Button>
            )}
        </div>
    );
    const favorites = useMemo(() => {
        if (view !== "favorite") return;
        const items = new Map<string, AiConversationDto>();
        for (const item of history) {
            if (item.favoriteAt != null && item.historyEnabled !== false && item.deletedAt == null)
                items.set(item.id, item);
        }
        return items;
    }, [view, history]);
    const loadingMore = !!current?.page && next !== current.cursor;
    const nextCursor = current?.page?.nextCursor;
    const loadMore = nextCursor && !loadingMore && !current?.error
        ? () => setCursor(nextCursor) : undefined;
    const results: HistorySearchState["results"] = (locate, renderConversation) => {
        if (revoked) return <p role="status">文档已更改或不可用，请重新选择文档或重置筛选。</p>;
        if (current?.error && !current.page)
            return (
                <div role="alert">
                    {current.error}
                    <Button
                        variant="ghost"
                        onClick={() => {
                            setCursor("");
                            setResult(undefined);
                            setRetry((n) => n + 1);
                        }}
                    >
                        重新搜索
                    </Button>
                </div>
            );
        const page = current?.page;
        const pending = !page || loadingMore;
        return (
            <div className="ask-history-hits" aria-busy={pending}>
                <p role="status">
                    {!page
                        ? "搜索中…"
                        : page.total
                          ? `${page.total} 条结果`
                          : "无匹配对话"}
                </p>
                {page?.items.some((hit) => hit.messageId) && (
                    <p>打开消息只会定位，不改变续写位置。</p>
                )}
                {page?.items.map((hit) => {
                    const item = !hit.messageId && favorites?.get(hit.conversationId);
                    if (item && renderConversation)
                        return (
                            <div key={item.id}>
                                <p>收藏对话</p>
                                {renderConversation(item)}
                            </div>
                        );
                    return (
                        <Button
                            key={JSON.stringify([
                                hit.conversationId,
                                hit.messageId,
                            ])}
                            variant="content"
                            className="ask-history-hit ask-sidebar__item-title"
                            onClick={() =>
                                locate(hit.conversationId, hit.messageId)
                            }
                        >
                            <span>
                                {hit.spaceName && `${hit.spaceName} / `}
                                {view === "favorite" ? hit.messageId ? "收藏消息 · " + hit.title : "收藏对话" : hit.messageId ? hit.title : "标题"}
                            </span>
                            <span data-ask-history-snippet="">
                                {splitHighlightSegments(hit.snippet, query).map(
                                    (segment, index) =>
                                        segment.match ? (
                                            <mark key={index}>{segment.text}</mark>
                                        ) : (
                                            segment.text
                                        ),
                                )}
                            </span>
                            {hit.messageId && (
                                <span>
                                    {hit.role === "user" ? "提问" : "回答"} ·{" "}
                                    {new Date(hit.createdAt).toLocaleString("zh-CN")}
                                </span>
                            )}
                        </Button>
                    );
                })}
                {current?.error && (
                    <div role="alert">
                        {current.error}
                        <Button variant="ghost" onClick={() => {
                            setResult({ ...current, error: undefined, cursor: "" });
                            setRetry((n) => n + 1);
                        }}>重试加载更多</Button>
                    </div>
                )}
                {!current?.error && page?.nextCursor && (
                    <Button
                        variant="ghost"
                        disabled={pending}
                        onClick={loadMore}
                    >
                        {pending ? "加载中…" : "加载更多"}
                    </Button>
                )}
            </div>
        );
    };
    const closeFilters = () => setExpanded(false);
    const controls = renderControls(true);
    const favoriteRows = useMemo(() => favorites && current?.page?.items.filter(
        (hit) => !hit.messageId && favorites.has(hit.conversationId),
    ), [favorites, current?.page]);
    return { view, controls, renderControls, closeFilters, remote, results, favoriteRows, loadingMore, loadMore };
}
