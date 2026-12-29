import { useEffect, useState } from "react";
import type { HistoryPage, HistoryQuery } from "@shared/ai/search.ts";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import {
    NativeSelect,
    NativeSelectOption,
} from "../../components/ui/native-select.tsx";
import { api } from "../../lib/api.ts";
import { splitHighlightSegments } from "./ask-ui-helpers.ts";
import type { AiConversationDto } from "./types.ts";
import "./history-search.css";

const views = {
    all: "全部对话",
    recent: "最近对话",
    pinned: "置顶",
    favorite: "收藏对话",
    messages: "收藏消息",
    archived: "已归档",
    closed: "最近关闭",
};
export type HistoryView = keyof typeof views;
export interface HistorySearchState {
    view: HistoryView;
    controls: React.ReactNode;
    remote: boolean;
    results: (
        locate: (id: string, message: string | null) => void,
    ) => React.ReactNode;
}
type Filters = {
    role?: string;
    modelId?: string;
    from?: string;
    to?: string;
    hasAttachment?: string;
    hasDocument?: string;
    documentId?: string;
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
        history: AiConversationDto[];
        page?: HistoryPage;
        error?: string;
        cursor: string;
    }>();
    const fixedScope = view === "favorite" ? "title" : view === "messages" ? "message" : undefined;
    const titleOnly = (fixedScope ?? filters.scope) === "title";
    const query = filter.trim();
    const params = new URLSearchParams();
    if (query) params.set("query", query);
    if (spaceId) params.set("spaceId", spaceId);
    let count = 0;
    for (const [key, value] of Object.entries(filters)) {
        if (
            !value ||
            (fixedScope && key === "scope") ||
            (titleOnly && !["scope", "spaceId", "from", "to"].includes(key)) ||
            (key === "spaceId" && spaceId) ||
            (key === "documentId" && filters.hasDocument !== "true")
        )
            continue;
        count++;
        params.set(
            key,
            key === "from" || key === "to" ? day(value, key === "to") : value,
        );
    }
    const remote = !!query || count > 0 || view === "messages";
    if (view === "messages" || view === "favorite") {
        params.set("view", "favorite");
        params.set("scope", fixedScope!);
    } else if (view !== "all" && view !== "recent")
        params.set("view", view satisfies HistoryQuery["view"]);
    const key = remote ? params.toString() : "";
    const current =
        result?.key === key && result.history === history ? result : undefined;
    const next = current ? cursor : "";
    useEffect(() => {
        if (!remote) return;
        const controller = new AbortController();
        const timeout = setTimeout(
            () => {
                const path = `/api/ai/search?${key}${next ? `&cursor=${encodeURIComponent(next)}` : ""}`;
                void api<HistoryPage>(path, { signal: controller.signal }).then(
                    (page) => {
                        if (controller.signal.aborted) return;
                        setResult((prev) => ({
                            key,
                            history,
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
                        if (!controller.signal.aborted)
                            setResult({
                                key,
                                history,
                                cursor: next,
                                error:
                                    error instanceof Error
                                        ? error.message
                                        : "搜索失败",
                            });
                    },
                );
            },
            next ? 0 : 180,
        );
        return () => {
            clearTimeout(timeout);
            controller.abort();
        };
    }, [key, history, next, remote, retry]);
    useEffect(() => {
        setCursor("");
        setResult(undefined);
    }, [key, history]);
    const update = (name: keyof Filters, value: string) =>
        setFilters((prev) => ({ ...prev, [name]: value }));
    const controls = (
        <>
            <div className="ask-history-tools">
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
                <Button
                    variant="ghost"
                    aria-expanded={expanded}
                    onClick={() => setExpanded(!expanded)}
                >
                    筛选{count ? ` (${count})` : ""}
                </Button>
            </div>
            {expanded && (
                <div className="ask-history-filters">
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
                                {Array.from(spaces, ([id, name]) => (
                                    <NativeSelectOption key={id} value={id}>
                                        {name}
                                    </NativeSelectOption>
                                ))}
                            </NativeSelect>
                        </label>
                    )}
                    {(Object.keys(choices) as (keyof typeof choices)[]).map(
                        (name) => titleOnly && name !== "scope" ? null : (
                            <label key={name}>
                                {labels[name]}
                                <NativeSelect
                                    disabled={
                                        name === "scope" && !!fixedScope
                                    }
                                    value={name === "scope" && fixedScope ? fixedScope : filters[name] ?? ""}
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
                                                {label}
                                            </NativeSelectOption>
                                        ),
                                    )}
                                </NativeSelect>
                            </label>
                        ),
                    )}
                    {!titleOnly && filters.hasDocument === "true" && (
                        <label>
                            文档
                            <Input
                                placeholder="文档 ID"
                                aria-label="指定文档 ID"
                                value={filters.documentId ?? ""}
                                onValueChange={(v) => update("documentId", v)}
                            />
                        </label>
                    )}
                    {!titleOnly && <label>
                        模型
                        <Input
                            value={filters.modelId ?? ""}
                            onValueChange={(v) => update("modelId", v)}
                            placeholder="模型 ID"
                        />
                    </label>}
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
                    <Button variant="ghost" onClick={() => setFilters({})}>
                        重置筛选
                    </Button>
                </div>
            )}
        </>
    );
    const results = (locate: (id: string, message: string | null) => void) => {
        if (current?.error)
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
        const pending = !page || next !== current?.cursor;
        return (
            <div className="ask-history-hits" aria-busy={pending}>
                <p role="status">
                    {!page
                        ? "搜索中…"
                        : page.total
                          ? `${page.total} 条结果`
                          : "无匹配对话"}
                </p>
                {page?.items.map((hit) => (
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
                            {hit.messageId ? hit.title : "标题"}
                        </span>
                        <span>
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
                                {new Date(hit.createdAt).toLocaleDateString()}
                            </span>
                        )}
                    </Button>
                ))}
                {page?.nextCursor && (
                    <Button
                        variant="ghost"
                        disabled={pending}
                        onClick={() => setCursor(page.nextCursor!)}
                    >
                        {pending ? "加载中…" : "加载更多"}
                    </Button>
                )}
            </div>
        );
    };
    return { view, controls, remote, results };
}
