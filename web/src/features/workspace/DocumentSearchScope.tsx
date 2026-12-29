import { useState } from "react";
import type { DocumentNotebookNode } from "./document-notebooks.ts";
import type {
    DocumentSearchFilters,
    DocumentTagCountDto,
} from "@shared/documents.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../../components/ui/select.tsx";
import type { DocumentsScope } from "./workspace-state.ts";

interface RestorePoint {
    id: string;
    top: number;
    count: number;
}

function initialFilters(scope: DocumentsScope): DocumentSearchFilters {
    switch (scope.type) {
        case "favorite":
            return { favorite: true };
        case "tag":
            return { tag: scope.tag };
        case "tree":
            return {};
        default:
            return { scope: scope.type };
    }
}

/** Keep the search in the workspace: switching drawer layouts remounts its contents. */
export function useSidebarSearch(scope: DocumentsScope) {
    const [custom, setFilters] = useState<DocumentSearchFilters | null>(null);
    const [restore, setRestore] = useState<RestorePoint | null>(null);
    const [prior, setPrior] = useState<{ top: number; count: number } | null>(
        null,
    );
    return {
        filters: custom ?? initialFilters(scope),
        setFilters,
        restore,
        setRestore,
        prior,
        setPrior,
    };
}
export type SidebarSearch = ReturnType<typeof useSidebarSearch>;

export function searchParams(filters: DocumentSearchFilters, query: string) {
    const params = new URLSearchParams({ q: query });
    if (filters.scope) params.set("scope", filters.scope);
    if (filters.sort) params.set("sort", filters.sort);
    if (filters.favorite) params.set("favorite", "1");
    if (filters.tag) params.set("tag", filters.tag);
    if (filters.notebookId) {
        params.set("notebookId", filters.notebookId);
        if (filters.descendants) params.set("descendants", "1");
    }
    return params.toString();
}

function FilterSelect({
    label,
    value,
    options,
    change,
}: {
    label: string;
    value: string;
    options: [string, string][];
    change: (value: string) => void;
}) {
    const selected =
        options.find(([key]) => key === value)?.[1] ?? "范围不可用";
    return (
        <Select
            value={value}
            onValueChange={(next) => {
                if (next !== null) change(next);
            }}
        >
            <SelectTrigger
                size="sm"
                className="min-w-0 w-full"
                aria-label={label}
                title={selected}
            >
                <SelectValue className="min-w-0 truncate">
                    {selected}
                </SelectValue>
            </SelectTrigger>
            <SelectContent>
                {options.map(([id, name]) => (
                    <SelectItem key={id} value={id}>
                        {name}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}

export function DocumentSearchScope({
    search,
    notebooks,
    tags,
}: {
    search: SidebarSearch;
    notebooks: DocumentNotebookNode[];
    tags: DocumentTagCountDto[];
}) {
    const { filters, setFilters } = search;
    const change = (patch: DocumentSearchFilters) =>
        setFilters({ ...filters, ...patch });
    return (
        <div
            role="group"
            aria-label="搜索范围"
            className="grid min-w-0 grid-cols-2 gap-1 overflow-y-auto px-[var(--space-3)]"
        >
            <FilterSelect
                label="搜索视图"
                value={filters.scope ?? "all"}
                options={[
                    ["all", "全部文档"],
                    ["recent", "最近"],
                    ["tasks", "待办"],
                    ["snippets", "片段"],
                ]}
                change={(scope) =>
                    change({ scope: scope as DocumentSearchFilters["scope"] })
                }
            />
            <FilterSelect
                label="结果排序"
                value={filters.sort ?? "relevance"}
                options={[
                    ["relevance", "相关性"],
                    ["updated", "最近修改"],
                ]}
                change={(sort) =>
                    change({ sort: sort === "updated" ? sort : "relevance" })
                }
            />
            <FilterSelect
                label="搜索文件夹"
                value={filters.notebookId ?? ""}
                options={[
                    ["", "全部文件夹"],
                    ...notebooks.map(
                        ({ notebook, parentName }): [string, string] => [
                            notebook.id,
                            parentName
                                ? `${parentName} / ${notebook.name}`
                                : notebook.name,
                        ],
                    ),
                ]}
                change={(id) =>
                    change({ notebookId: id || undefined, descendants: false })
                }
            />
            <FilterSelect
                label="搜索标签"
                value={filters.tag ?? ""}
                options={[
                    ["", "全部标签"],
                    ...tags.map(({ tag }): [string, string] => [
                        tag,
                        `#${tag}`,
                    ]),
                ]}
                change={(tag) => change({ tag: tag || undefined })}
            />
            <Button
                size="sm"
                variant={filters.favorite ? "outline" : "ghost"}
                data-search-filter="favorite"
                aria-label="仅收藏"
                aria-pressed={Boolean(filters.favorite)}
                onClick={() => change({ favorite: !filters.favorite })}
            >
                {filters.favorite ? "已选收藏" : "仅收藏"}
            </Button>
            <Button
                size="sm"
                variant={filters.descendants ? "outline" : "ghost"}
                aria-label="含子目录"
                disabled={!filters.notebookId}
                aria-pressed={Boolean(filters.descendants)}
                onClick={() => change({ descendants: !filters.descendants })}
            >
                {filters.descendants ? "已含子目录" : "含子目录"}
            </Button>
            {((filters.scope && filters.scope !== "all") ||
                filters.tag ||
                filters.notebookId ||
                filters.favorite) && (
                <Button
                    size="sm"
                    variant="ghost"
                    className="col-span-2"
                    data-search-filter="all"
                    onClick={() => setFilters({ sort: filters.sort })}
                >
                    扩大到全部文档
                </Button>
            )}
        </div>
    );
}
