import { useState } from "react";
import type {
    ContextEntry,
    ContextReference,
    ContextSelection,
    ContextPreview,
} from "@shared/ai/context.ts";
import type { HistoryPage } from "@shared/ai/search.ts";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import { Checkbox } from "../../components/ui/checkbox.tsx";
import {
    Select,
    SelectContent,
    SelectTrigger,
    SelectItem,
} from "../../components/ui/select.tsx";
import { useSpaceResource } from "./space-resource.ts";
import { kinds } from "./MessageEvidence.tsx";

export function Choice<T extends string>({
    label,
    options,
    value,
    change,
    disabled,
}: {
    label: string;
    options: Record<T, string>;
    value: T;
    change: (value: T) => void;
    disabled?: T;
}) {
    const items = (Object.keys(options) as T[]).map((key) => ({
        value: key,
        label: options[key],
    }));
    return (
        <div className="ask-context-row">
            <strong>{label}</strong>
            <Select
                items={items}
                value={value}
                onValueChange={(v) => {
                    if (v && v !== disabled) change(v as T);
                }}
            >
                <SelectTrigger aria-label={label}>
                    {options[value]}
                </SelectTrigger>
                <SelectContent>
                    {items.map((item) => (
                        <SelectItem
                            key={item.value}
                            value={item.value}
                            disabled={item.value === disabled}
                        >
                            {item.label}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
        </div>
    );
}
export function HistoryChoices({
    epoch,
    conversationId,
    items,
    onChange,
    onOpen,
}: {
    epoch: number;
    conversationId?: string;
    items: ContextReference[];
    onChange: (items: ContextReference[]) => void;
    onOpen: (id: string, mid?: string) => void;
}) {
    const [query, setQuery] = useState("");
    const [scope, setScope] = useState<"title" | "message">("title");
    const [cursor, setCursor] = useState("");
    const params = new URLSearchParams({ scope, query, limit: "15" });
    if (cursor) params.set("cursor", cursor);
    const page = useSpaceResource<HistoryPage>(
        "/api/ai/search?" + params,
        epoch,
    );
    return (
        <div className="ask-context-group">
            <Choice
                label="查找"
                options={{ title: "对话标题", message: "消息正文" }}
                value={scope}
                change={(v) => {
                    setCursor("");
                    setScope(v);
                }}
            />
            <Input
                aria-label="搜索历史"
                placeholder="搜索历史"
                maxLength={512}
                value={query}
                onValueChange={(value) => {
                    setCursor("");
                    setQuery(value);
                }}
            />
            {page.loading && <small>加载中…</small>}
            {page.error && (
                <Button onClick={page.refresh}>{page.error} · 重试</Button>
            )}
            {page.data?.total === 0 && <small>没有匹配结果</small>}
            {page.data?.items.map((hit) => {
                const id = hit.messageId || hit.conversationId;
                const type = hit.messageId ? "message" : "conversation";
                const selected = items.some(
                    (i) => i.type === type && i.id === id,
                );
                const current =
                    type === "conversation" && id === conversationId;
                return (
                    <div className="ask-context-row" key={id}>
                        <label>
                            <Checkbox
                                data-ask-history-reference={id}
                                checked={selected}
                                disabled={
                                    current || (!selected && items.length >= 40)
                                }
                                onCheckedChange={() =>
                                    onChange(
                                        selected
                                            ? items.filter(
                                                  (i) =>
                                                      i.type !== type ||
                                                      i.id !== id,
                                              )
                                            : [
                                                  ...items,
                                                  { type, id, policy: "once" },
                                              ],
                                    )
                                }
                            />
                            <span>
                                {hit.title} · {hit.spaceName || "独立对话"} ·{" "}
                                {new Date(hit.createdAt).toLocaleString("zh-CN")}
                                {current ? " · 当前对话" : ""}
                                {hit.messageId && (
                                    <small>
                                        {hit.role === "user" ? "提问" : "回答"}
                                        ：{hit.snippet}
                                    </small>
                                )}
                            </span>
                        </label>
                        <Button
                            variant="ghost"
                            onClick={() =>
                                onOpen(
                                    hit.conversationId,
                                    hit.messageId ?? undefined,
                                )
                            }
                        >
                            定位
                        </Button>
                    </div>
                );
            })}
            <div className="ask-context-row">
                {cursor && (
                    <Button variant="ghost" onClick={() => setCursor("")}>
                        回到首页
                    </Button>
                )}
                {page.data?.nextCursor && (
                    <Button
                        variant="ghost"
                        onClick={() => setCursor(page.data!.nextCursor!)}
                    >
                        下一页
                    </Button>
                )}
            </div>
        </div>
    );
}
export function matchEntry(r: ContextReference, preview?: { references: ContextEntry[] }) {
    return preview?.references.find(
        (e) => e === r || (
            e.id === r.id &&
            e.type === r.type &&
            (r.policy ?? "once") === (e.policy ?? "once") &&
            (r.versionId === undefined ||
                r.versionId === (e.selectedVersionId ?? e.versionId)) &&
            (r.type === "source" ||
                r.version === undefined ||
                r.version === (e.selectedVersion ?? e.version)) &&
            r.start === e.start &&
            r.end === e.end),
    );
}
export function referenceLabel(r: ContextReference, preview?: { references: ContextEntry[] }) {
    const entry = matchEntry(r, preview);
    const version = entry?.version ?? r.version;
    return `${kinds[r.type]} · ${entry?.title ?? "待核对"}${version !== undefined ? " v" + version : r.versionId && !entry ? " · 版本待核对" : ""}${r.start !== undefined && r.end !== undefined ? ` · 字符 ${r.start + 1}–${r.end}` : ""}${r.policy === "follow" ? " · 跟随更新" : r.policy === "snapshot" ? " · 固定版本" : ""}`;
}
export function CarryChoices({
    items,
    preview,
    background,
    excerptBackground,
    excerptMessageIds,
    onCarry,
}: {
    items: ContextReference[];
    preview?: ContextPreview;
    background?: string;
    excerptBackground?: string;
    excerptMessageIds?: string[];
    onCarry: (value: ContextSelection, temporary: boolean) => void;
}) {
    const [checked, setChecked] = useState<string[]>([]);
    const [include, setInclude] = useState(false);
    const [includeExcerpt, setIncludeExcerpt] = useState(false);
    const choices = Array.from(
        new Map(items.map((item) => [JSON.stringify(item), item])),
    );
    function staleSnapshot(r: ContextReference) {
        return r.type === "document" && r.policy === "snapshot" &&
            matchEntry(r, preview)?.updated !== false;
    }
    const selected = choices
        .filter(([key, r]) => checked.includes(key) && !staleSnapshot(r))
        .map(([, r]) => r);
    const allowed =
        selected.length <= 40 &&
        (!preview || selected.every((r) => matchEntry(r, preview))) &&
        (selected.length > 0 || (include && !!background?.trim()) || (includeExcerpt && !!excerptBackground));
    function carry(temporary: boolean) {
        const references = selected.map((r) => {
            const entry = matchEntry(r, preview);
            return {
                ...r,
                policy: "once" as const,
                version: entry?.version ?? r.version,
                revision: entry?.revision ?? r.revision,
                versionId: entry?.versionId ?? r.versionId,
            };
        });
        onCarry(
            {
                references,
                background: include ? background : undefined,
                excerptBackground: includeExcerpt ? excerptBackground : undefined,
                excerptMessageIds: includeExcerpt && excerptBackground ? excerptMessageIds : undefined,
                mode: "normal",
            },
            temporary,
        );
    }
    return (
        <div className="ask-context-group">
            <small>
                只带勾选项，不复制对话记录、摘要或附件。新对话采用常规模式，重新检查版本与权限。
            </small>
            {choices.map(([key, r]) => (
                <label key={key}>
                    <Checkbox
                        disabled={staleSnapshot(r)}
                        checked={checked.includes(key) && !staleSnapshot(r)}
                        onCheckedChange={(v) =>
                            setChecked(
                                v
                                    ? [...checked, key]
                                    : checked.filter((k) => k !== key),
                            )
                        }
                    />
                    {referenceLabel(r, preview)}
                    {staleSnapshot(r) && " · 无法跨对话携带旧快照，请重新选择当前文档"}
                </label>
            ))}
            {excerptBackground && (
                <label>
                    <Checkbox checked={includeExcerpt} onCheckedChange={(v) => setIncludeExcerpt(!!v)} />
                    回答选段
                </label>
            )}
            {background?.trim() && (
                <label>
                    <Checkbox
                        checked={include}
                        onCheckedChange={(v) => setInclude(!!v)}
                    />
                    本次补充背景
                </label>
            )}
            {!items.length && !background?.trim() && !excerptBackground && (
                <small>请先添加引用、资料或补充背景。</small>
            )}
            {selected.length > 40 && <small>最多携带 40 项</small>}
            <div className="ask-context-row">
                <Button disabled={!allowed} onClick={() => carry(false)}>
                    另开对话
                </Button>
                <Button
                    variant="ghost"
                    disabled={!allowed}
                    onClick={() => carry(true)}
                >
                    另开临时对话
                </Button>
            </div>
        </div>
    );
}
