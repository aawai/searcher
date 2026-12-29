import { useEffect, useState } from "react";
import type { DocumentSummaryDto } from "@shared/documents.ts";
import { Input } from "../../components/ui/input.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
    RadioGroup,
    RadioGroupItem,
} from "../../components/ui/radio-group.tsx";
import { fetchRecentNotes, useArtifactSession } from "./save-to-note.ts";

export function ArtifactTarget({
    onChoose,
    value,
    disabled = false,
}: {
    onChoose: (id: string) => void;
    value: string;
    disabled?: boolean;
}) {
    const session = useArtifactSession();
    const [query, setQuery] = useState("");
    const [results, setResults] = useState<DocumentSummaryDto[]>();
    const [cursor, setCursor] = useState<string | null>(null);
    const [next, setNext] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(false);
    const [reload, setReload] = useState(0);
    useEffect(() => {
        if (session === null) return;
        const controller = new AbortController();
        const { signal } = controller;
        if (!cursor) setResults(undefined);
        setLoading(true);
        setError(false);
        const search = () =>
            void fetchRecentNotes(query, signal, cursor, session?.userId ?? undefined).then(
                ({ items, nextCursor }) => {
                    if (signal.aborted || (session && !session.isCurrent())) return;
                    setResults((prev) => cursor && prev ? prev.concat(items) : items);
                    setNext(nextCursor);
                    setLoading(false);
                },
                () => {
                    if (signal.aborted || (session && !session.isCurrent())) return;
                    setError(true);
                    setLoading(false);
                },
            );
        if (!query || cursor) {
            search();
            return () => controller.abort();
        }
        const timer = setTimeout(search, 220);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [query, cursor, reload, session]);
    if (session === null) return null;
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <Input
                type="search"
                placeholder="搜索文档"
                aria-label="搜索文档"
                value={query}
                disabled={disabled}
                onValueChange={(value) => {
                    setQuery(value);
                    setCursor(null);
                }}
            />
            {!results ? null : !results.length ? (
                <span>暂无可选文档</span>
            ) : (
                <div className="max-h-36 overflow-auto p-1">
                    <RadioGroup
                        variant="rows"
                        aria-label="选择目标文档"
                        value={value}
                        onValueChange={(id) => {
                            if (typeof id === "string") onChoose(id);
                        }}
                    >
                        {results.map((row) => (
                            <RadioGroupItem
                                className="ask-save-note-dialog__recent-item"
                                key={row.id}
                                value={row.id}
                                disabled={disabled}
                            >
                                <span className="flex min-w-0 flex-col">
                                    <strong className="truncate">
                                        {row.displayTitle}
                                    </strong>
                                    <span className="truncate text-[var(--muted)]">
                                        {[row.notebookName, row.snippet]
                                            .filter(Boolean)
                                            .join(" · ")}
                                    </span>
                                </span>
                            </RadioGroupItem>
                        ))}
                    </RadioGroup>
                </div>
            )}
            {loading ? (
                <span role="status">加载中…</span>
            ) : error || next ? (
                <Button
                    type="button"
                    variant="outline"
                    disabled={disabled}
                    onClick={() => error ? setReload((n) => n + 1) : setCursor(next)}
                >
                    {error ? "重新加载文档" : "加载更多文档"}
                </Button>
            ) : null}
        </div>
    );
}
