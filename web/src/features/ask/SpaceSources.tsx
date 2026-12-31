import { Checkbox } from "../../components/ui/checkbox.tsx";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useAiAccess } from "./ai-access.tsx";
import {
    SOURCE_LIMITS as limits,
    type SourceCandidates,
    type SourceImport,
    type SourceItem,
    type SourceList,
    type SourceVersion,
} from "@shared/ai/sources.ts";
import type { SpaceSummary } from "@shared/ai/spaces.ts";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import { Textarea } from "../../components/ui/textarea.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../../components/ui/select.tsx";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogFooter,
} from "../../components/ui/dialog.tsx";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../../components/ui/alert-dialog.tsx";
import { api, json } from "../../lib/api.ts";
import { createRandomId } from "../../lib/random-id.ts";
import { spaceUrl, useSpaceResource } from "./space-resource.ts";
import { SourceViewer } from "./SourceViewer.tsx";
import { asSelection, downloadUrl, useSourceEpoch } from "./SourcePicker.tsx";
import { parseSourceFile, sendSource } from "./source-import.ts";
import "./sources.css";

const sizeLabel = (bytes: number) =>
    bytes < 1024 ? `${bytes} B` : `${(bytes / 1048576).toFixed(2)} MiB`;
const status: Record<string, string> = {
    queued: "等待索引",
    running: "索引中",
    failed: "索引失败",
    cancelled: "已取消",
    cancel_requested: "正在停止",
};
interface Draft {
    id: string;
    fingerprint?: string;
    input: SourceImport;
    file?: File;
    extractedBytes?: number;
    size: number;
    preview?: string;
    state: "parsing" | "ready" | "sending" | "queued" | "error";
    error?: string;
}

function attachmentPreview(a: SourceCandidates["attachments"][number]) {
    return `${a.conversation} · ${a.preview ? "仅保留文字：" + a.preview : "参考图"}`;
}

function ImportPanel({
    spaceId,
    list,
    onSaved,
}: {
    spaceId: string;
    list?: SourceList;
    onSaved: () => void;
}) {
    const base = spaceUrl(spaceId) + "/sources";
    const [mode, setMode] = useState("file");
    const [folder, setFolder] = useState("*");
    const [drafts, setDrafts] = useState<Draft[]>([]);
    const [error, setError] = useState("");
    const [title, setTitle] = useState("");
    const [text, setText] = useState("");
    const epoch = useSourceEpoch(true);
    const candidates = useSpaceResource<SourceCandidates>(
        mode === "document" || mode === "attachment" ||
        drafts.some((d) => d.input.kind === "document" || d.input.kind === "attachment")
            ? "/api/ai/sources/candidates"
            : null,
        epoch,
    );
    const reusable = useSpaceResource<
        (SourceVersion & { fingerprint: string })[]
    >(
        mode === "reuse" || drafts.some((d) => d.file || d.input.kind === "reuse")
            ? "/api/ai/sources"
            : null,
        epoch,
    );
    const spaces = useSpaceResource<SpaceSummary[]>(
        mode === "reuse" ? "/api/ai/spaces" : null,
        epoch,
    );
    function attachment(input: SourceImport) {
        return candidates.data?.attachments.find((a) =>
            a.messageId === input.messageId &&
            a.attachmentIndex === input.attachmentIndex &&
            a.title === input.title,
        );
    }
    function authorized({ input }: Draft) {
        if (input.replace) {
            if (!list) return undefined;
            const item = list.items.find((item) => item.id === input.replace?.sourceId);
            if (!item || item.pending || item.revision !== input.replace.revision ||
                item.current?.versionId !== input.replace.versionId) return false;
        }
        if (input.kind === "attachment")
            return candidates.data && !!attachment(input);
        if (input.kind === "document")
            return candidates.data?.documents.some((doc) =>
                doc.documentId === input.documentId &&
                doc.documentVersion === input.documentVersion &&
                doc.title === input.title,
            );
        if (input.kind === "reuse")
            return reusable.data?.some((v) =>
                v.sourceId === input.reuse?.sourceId &&
                v.versionId === input.reuse.versionId &&
                v.revision === input.reuse.revision && v.available,
            );
        return true;
    }
    const sending = useRef(new Map<string, AbortController>());
    const cancelled = useRef(new Set<string>());
    useEffect(() => {
        const controllers = sending.current;
        return () => {
            for (const c of controllers.values()) c.abort();
        };
    }, []);
    const folders = new Map(
        candidates.data?.documents
            .filter((d) => d.folderId)
            .map((d) => [d.folderId, d.folder]),
    );
    const total = drafts.reduce((n, d) => n + d.size, 0);
    function update(id: string, patch: Partial<Draft>) {
        setDrafts((prev) =>
            prev.map((d) => (d.id === id ? { ...d, ...patch } : d)),
        );
    }
    function remove(id: string) {
        cancelled.current.add(id);
        sending.current.get(id)?.abort();
        sending.current.delete(id);
        setDrafts((prev) => prev.filter((d) => d.id !== id));
    }
    async function parse(d: Draft) {
        if (!d.file || cancelled.current.has(d.id)) return;
        update(d.id, { state: "parsing", error: undefined });
        try {
            const { text, fingerprint } = await parseSourceFile(d.file);
            update(d.id, {
                fingerprint,
                input: { ...d.input, text },
                extractedBytes: new Blob([text]).size,
                state: "ready",
            });
        } catch (e) {
            update(d.id, {
                state: "error",
                error: e instanceof Error ? e.message : "解析失败",
            });
        }
    }
    function add(rows: Draft[]) {
        if (
            drafts.length + rows.length > limits.count ||
            total + rows.reduce((sum, d) => sum + d.size, 0) > limits.batch
        ) {
            setError("每批最多 20 份、48 MiB，请分批添加");
            return false;
        }
        for (const item of rows) cancelled.current.delete(item.id);
        setError("");
        setDrafts((prev) => [...prev, ...rows]);
        return true;
    }
    async function files(input: FileList) {
        const rows = Array.from(input, (file) => ({
            id: createRandomId(),
            input: { kind: "file" as const, title: file.name },
            file,
            size: file.size,
            state: "parsing" as const,
        }));
        if (add(rows)) for (const row of rows) await parse(row);
    }
    function submit(rows: Draft[]) {
        if (!list) return;
        for (const d of rows) {
            if (!authorized(d) || sending.current.has(d.id)) continue;
            if (d.file && !d.input.text) void parse(d);
            else update(d.id, { state: "queued" });
        }
    }
    const sendNext = useEffectEvent(async (d: Draft) => {
        const valid = authorized(d);
        if (valid === undefined || sending.current.size) return;
        if (!valid) {
            update(d.id, { state: "ready" });
            return;
        }
        const controller = new AbortController();
        sending.current.set(d.id, controller);
        update(d.id, { state: "sending", error: undefined });
        try {
            await sendSource(base, d.input, d.file, controller.signal);
            if (!controller.signal.aborted) {
                setDrafts((prev) => prev.filter((item) => item.id !== d.id));
                onSaved();
            }
        } catch (e) {
            if (!controller.signal.aborted)
                update(d.id, {
                    state: "error",
                    error: e instanceof Error ? e.message : "添加失败",
                });
        } finally {
            if (sending.current.get(d.id) === controller)
                sending.current.delete(d.id);
        }
    });
    useEffect(() => {
        if (!list || drafts.some((d) => d.state === "sending")) return;
        const next = drafts.find((d) => d.state === "queued");
        if (next) void sendNext(next);
    }, [drafts, list, candidates.data, reusable.data]);
    function candidate(
        input: SourceImport,
        size: number,
        preview: string,
        key: string,
    ) {
        const exists = drafts.some((d) => d.id === key);
        return (
            <label key={key} className="source-choice">
                <Checkbox
                    checked={exists}
                    onCheckedChange={() =>
                        exists
                            ? remove(key)
                            : add([
                                  {
                                      id: key,
                                      input,
                                      size,
                                      preview: input.kind === "attachment" ? undefined : preview,
                                      state: "ready",
                                  },
                              ])
                    }
                />
                <span>
                    {input.title}
                    <small>
                        {sizeLabel(size)} · {preview}
                    </small>
                </span>
            </label>
        );
    }
    const addedBytes = drafts.reduce(
        (sum, d) => d.input.kind === "reuse" ? sum : sum + d.size + (d.extractedBytes ?? 0),
        0,
    );
    const duplicate = drafts.some(
        (d) =>
            d.fingerprint &&
            reusable.data?.some((v) => v.fingerprint === d.fingerprint),
    );
    const full =
        !!list && (list.used + addedBytes > limits.account ||
        (!!list.storage && list.storage.used + addedBytes > list.storage.limit));
    return (
        <div
            className="source-stack"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
                e.preventDefault();
                void files(e.dataTransfer.files);
            }}
            onPaste={(e) => {
                if (e.clipboardData.files.length) {
                    e.preventDefault();
                    void files(e.clipboardData.files);
                }
            }}
        >
            {list && <strong>保存到「{list.name}」，供空间内对话复用</strong>}
            <small>
                单文件 16 MiB · 每批 20 份 / 48 MiB · 空间最多 {limits.space}{" "}
                份。确认后上传并核验，原件和提取文字都计入容量。
            </small>
            {list?.storage && (
                <small>
                    账户存储 {sizeLabel(list.storage.used)} /{" "}
                    {sizeLabel(list.storage.limit)} · 资料{" "}
                    {sizeLabel(list.used)} / {sizeLabel(limits.account)}
                </small>
            )}
            <Select
                items={[
                    { value: "file", label: "本地文件" },
                    { value: "text", label: "粘贴文字" },
                    { value: "document", label: "文档与文件夹" },
                    { value: "attachment", label: "已有附件" },
                    { value: "reuse", label: "复用其他空间资料" },
                ]}
                value={mode}
                onValueChange={(value) => { if (value) setMode(value); }}
            >
                <SelectTrigger data-ask-field="source-kind" aria-label="资料来源">
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem value="file">本地文件</SelectItem>
                    <SelectItem value="text">粘贴文字</SelectItem>
                    <SelectItem value="document">文档与文件夹</SelectItem>
                    <SelectItem value="attachment">已有附件</SelectItem>
                    <SelectItem value="reuse">复用其他空间资料</SelectItem>
                </SelectContent>
            </Select>
            {mode === "file" && (
                <label className="source-drop">
                    选择、拖入或粘贴文件
                    <input
                        type="file"
                        multiple
                        onChange={(e) => {
                            if (e.target.files) void files(e.target.files);
                            e.target.value = "";
                        }}
                    />
                    <small>
                        PDF、Office、开放文档、RTF、EPUB 和 UTF-8
                        文本。仅提取文字，不识别扫描页或执行公式。
                    </small>
                </label>
            )}
            {mode === "text" && (
                <>
                    <Input
                        data-ask-field="source-title"
                        aria-label="资料名称"
                        placeholder="资料名称"
                        maxLength={240}
                        value={title}
                        onValueChange={setTitle}
                    />
                    <Textarea
                        data-ask-field="source-body"
                        aria-label="粘贴文字"
                        placeholder="粘贴文字"
                        maxLength={limits.characters}
                        value={text}
                        onValueChange={setText}
                    />
                    <Button
                        data-ask-action="preview-source"
                        disabled={!text.trim() || !title.trim()}
                        onClick={() => {
                            if (
                                add([
                                    {
                                        id: createRandomId(),
                                        input: { kind: "text", title, text },
                                        size: new Blob([text]).size,
                                        state: "ready",
                                    },
                                ])
                            ) {
                                setTitle("");
                                setText("");
                            }
                        }}
                    >
                        加入预览
                    </Button>
                </>
            )}
            {mode === "document" && (
                <>
                    <Select
                        items={[
                            { value: "*", label: "全部文件夹" },
                            ...[...folders].map(([id, name]) => ({
                                value: id!,
                                label: name ?? "",
                            })),
                        ]}
                        value={folder}
                        onValueChange={(value) => { if (value) setFolder(value); }}
                    >
                        <SelectTrigger aria-label="候选文件夹">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="*">全部文件夹</SelectItem>
                            {[...folders].map(([id, name]) => (
                                <SelectItem key={id} value={id!}>
                                    {name ?? ""}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <small>文件夹只用于筛选。仅保存勾选版本的快照，不跟随原文更新，也不自动加入新文档。</small>
                </>
            )}
            {(candidates.loading || reusable.loading) && <small>读取中…</small>}
            {(candidates.error || reusable.error) && (
                <Button
                    onClick={() => {
                        candidates.refresh();
                        reusable.refresh();
                    }}
                >
                    读取失败，重试
                </Button>
            )}
            <div className="source-options">
                {mode === "document" &&
                    candidates.data?.documents
                        .filter((d) => folder === "*" || folder === d.folderId)
                        .map((d) =>
                            candidate(
                                {
                                    kind: "document",
                                    title: d.title,
                                    documentId: d.documentId,
                                    documentVersion: d.documentVersion,
                                },
                                d.size,
                                `${d.folder ?? "未分组"} · v${d.documentVersion} · ${d.preview}`,
                                `doc:${d.documentId}:${d.documentVersion}`,
                            ),
                        )}
                {mode === "attachment" &&
                    candidates.data?.attachments.map((a) =>
                        candidate(
                            {
                                kind: "attachment",
                                title: a.title,
                                messageId: a.messageId,
                                attachmentIndex: a.attachmentIndex,
                            },
                            a.size,
                            attachmentPreview(a),
                            `${a.messageId}:${a.attachmentIndex}`,
                        ),
                    )}
                {mode === "reuse" &&
                    reusable.data
                        ?.filter((v) => v.spaceId !== spaceId)
                        .map((v) =>
                            candidate(
                                {
                                    kind: "reuse",
                                    title: v.title,
                                    reuse: asSelection(v),
                                },
                                v.size,
                                `${spaces.data?.find((s) => s.id === v.spaceId)?.name ?? "其他空间"} · v${v.version}${v.generated ? " · AI 生成" : ""}`,
                                `reuse:${v.sourceId}:${v.versionId}:${v.revision}`,
                            ),
                        )}
            </div>
            {((mode === "document" &&
                candidates.data &&
                !candidates.data.documents.length) ||
                (mode === "attachment" &&
                    candidates.data &&
                    !candidates.data.attachments.length) ||
                (mode === "reuse" &&
                    reusable.data &&
                    !reusable.data.some((v) => v.spaceId !== spaceId))) && (
                <small>暂无可添加的资料。</small>
            )}
            {drafts.map((d) => {
                const valid = authorized(d);
                if (!valid) return (
                    <section key={d.id}>
                        <small role="status">
                            {valid === false ? "资料已变更或不可用，请移除后重新选择。" : "正在核对资料权限…"}
                        </small>
                        <Button onClick={() => remove(d.id)}>移除</Button>
                    </section>
                );
                const preview = d.input.kind === "attachment"
                    ? attachmentPreview(attachment(d.input)!)
                    : d.input.text ?? d.preview;
                const duplicate = d.fingerprint
                    ? reusable.data?.find(
                          (v) => v.fingerprint === d.fingerprint,
                      )
                    : undefined;
                return (
                    <section key={d.id}>
                        <div className="source-line">
                            <strong>{d.input.title}</strong>
                            <small>
                                {sizeLabel(d.size)} ·{" "}
                                {
                                    {
                                        parsing: "本地解析中",
                                        ready: "待确认",
                                        queued: "等待上传",
                                        sending: "上传中",
                                        error: "失败",
                                    }[d.state]
                                }
                            </small>
                        </div>
                        {preview && <pre>{preview.slice(0, 360)}</pre>}
                        {d.input.replace && (
                            <small>更新为新版本，索引完成前仍使用原可用版本。旧引用保留原版本。</small>
                        )}
                        {d.error && <p role="alert">{d.error}</p>}
                        {duplicate && (
                            <div className="source-line">
                                <small>
                                    已存在相同内容：{duplicate.title} · v
                                    {duplicate.version}
                                </small>
                                {duplicate.spaceId !== spaceId && (
                                    <Button
                                        onClick={() =>
                                            update(d.id, {
                                                file: undefined,
                                                fingerprint: undefined,
                                                input: {
                                                    kind: "reuse",
                                                    title: duplicate.title,
                                                    reuse: asSelection(
                                                        duplicate,
                                                    ),
                                                },
                                                preview:
                                                    "复用已授权版本，无需上传",
                                                state: "ready",
                                                error: undefined,
                                            })
                                        }
                                    >
                                        改为复用
                                    </Button>
                                )}
                                <Button onClick={() => remove(d.id)}>
                                    跳过重复项
                                </Button>
                            </div>
                        )}
                        <div className="source-line">
                            {d.state !== "sending" &&
                                d.state !== "queued" &&
                                d.state !== "parsing" && (
                                    <Select
                                        items={[
                                            { value: "__add__", label: "新增（同名时询问）" },
                                            { value: "new", label: "同名另存" },
                                            ...(d.input.kind !== "reuse"
                                                ? (list?.items
                                                      .filter((i) => i.current && !i.pending)
                                                      .map((i) => ({
                                                          value: i.id,
                                                          label: `更新 ${i.title} · v${i.current?.version}`,
                                                      })) ?? [])
                                                : []),
                                        ]}
                                        value={
                                            d.input.replace?.sourceId ??
                                            (d.input.separate ? "new" : "__add__")
                                        }
                                        onValueChange={(raw) => {
                                            const value = raw === "__add__" ? "" : (raw ?? "");
                                            const current = list?.items.find(
                                                (i) => i.id === value,
                                            )?.current;
                                            update(d.id, {
                                                input: {
                                                    ...d.input,
                                                    separate: value === "new",
                                                    replace: current
                                                        ? asSelection(current)
                                                        : undefined,
                                                },
                                            });
                                        }}
                                    >
                                        <SelectTrigger aria-label={`保存方式：${d.input.title}`}>
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="__add__">新增（同名时询问）</SelectItem>
                                            <SelectItem value="new">同名另存</SelectItem>
                                            {d.input.kind !== "reuse" &&
                                                list?.items
                                                    .filter(
                                                        (i) =>
                                                            i.current && !i.pending,
                                                    )
                                                    .map((i) => (
                                                        <SelectItem
                                                            key={i.id}
                                                            value={i.id}
                                                        >
                                                            {`更新 ${i.title} · v${i.current?.version}`}
                                                        </SelectItem>
                                                    ))}
                                        </SelectContent>
                                    </Select>
                                )}
                            {d.state === "error" && (
                                <Button disabled={!list} onClick={() => submit([d])}>
                                    {d.file && !d.input.text
                                        ? "重新解析"
                                        : "确认重试"}
                                </Button>
                            )}
                            <Button
                                variant="ghost"
                                onClick={() => remove(d.id)}
                            >
                                {d.state === "error" ? "跳过" : "取消"}
                            </Button>
                        </div>
                    </section>
                );
            })}
            {error && <p role="alert">{error}</p>}
            {full && (
                <p role="alert">容量不足，请减少文件或先清理不需要的资料。</p>
            )}
            {drafts.length > 0 && (
                <Button
                    variant="default"
                    data-ask-action="import-source"
                    disabled={
                        !list || drafts.some((d) => !authorized(d)) ||
                        full ||
                        duplicate ||
                        reusable.loading ||
                        !drafts.some((d) => d.state === "ready") ||
                        drafts.some((d) => d.state === "sending" || d.state === "queued")
                    }
                    onClick={() =>
                        submit(drafts.filter((d) => d.state === "ready"))
                    }
                >
                    确认添加 {drafts.filter((d) => d.state === "ready").length}{" "}
                    份 · {sizeLabel(total)}
                </Button>
            )}
        </div>
    );
}

function useCanImport() {
    const can = useAiAccess();
    return can("spaces", "write") && can("knowledge", "write");
}

export function SpaceSources({ spaceId, paused = false }: { spaceId: string; paused?: boolean }) {
    const epoch = useSourceEpoch();
    const base = spaceUrl(spaceId) + "/sources";
    const resource = useSpaceResource<SourceList>(base, epoch);
    const list = paused ? undefined : resource.data;
    const historical = useSpaceResource<SourceVersion[]>(
        list?.items.some((i) => i.current && !i.current.available && i.current.version > 1)
            ? "/api/ai/sources"
            : null,
        epoch,
    );
    const canImport = useCanImport() && !resource.unavailable;
    const [expanded, setAdding] = useState(false);
    const adding = canImport && expanded;
    const [view, setView] = useState<SourceVersion>();
    const [unlink, setUnlink] = useState<SourceItem>();
    const [error, setError] = useState("");
    const active = list?.items.some(
        (i) =>
            i.pending &&
            ["queued", "running", "cancel_requested"].includes(
                i.pending.status,
            ),
    );
    useEffect(() => {
        if (!active) return;
        const timer = setTimeout(resource.refresh, 1800);
        return () => clearTimeout(timer);
    }, [active, resource.refresh]);
    async function change(path: string, method: string, data: unknown) {
        setError("");
        try {
            await api(path, json(method, data));
        } catch (e) {
            setError(e instanceof Error ? e.message : "操作失败");
        } finally {
            resource.refresh();
        }
    }
    return (
        <div className="ask-sources source-stack">
            <small>仅本次提问用的文件，请在对话输入框添加附件。附件不会自动存为空间资料。</small>
            <div className="source-line">
                {canImport && (
                    <Button
                        data-ask-action="add-source"
                        onClick={() => setAdding(!adding)}
                        aria-expanded={adding}
                    >
                        {adding ? "收起添加" : "添加到空间资料"}
                    </Button>
                )}
                {list?.items.some((i) => i.current?.available) && (
                    <a download href={base + "/export"}>
                        导出当前版本
                    </a>
                )}
            </div>
            {adding && (
                <ImportPanel
                    key={spaceId}
                    spaceId={spaceId}
                    list={list}
                    onSaved={resource.refresh}
                />
            )}
            {resource.loading && <small>读取中…</small>}
            {historical.error && (
                <Button onClick={historical.refresh}>历史版本加载失败，重试</Button>
            )}
            {resource.error && (
                <Button onClick={resource.refresh}>加载失败，重试</Button>
            )}
            {error && <p role="alert">{error}</p>}
            {list && !list.items.length && !adding && (
                <small>还没有空间资料。</small>
            )}
            {list?.items.map((i) => {
                const p = i.pending;
                const current = i.current;
                const readable = current?.available
                    ? current
                    : historical.data?.find((v) =>
                          v.sourceId === i.id && v.revision === i.revision &&
                          v.available && !v.current,
                      );
                const action = {
                    sourceId: i.id,
                    versionId: p?.versionId,
                    revision: i.revision,
                };
                return (
                    <section key={i.id}>
                        <strong>{i.title}</strong>
                        {current && !current.available && current.gaps.length > 0 && (
                            <small role="status">{current.gaps.at(-1)}</small>
                        )}
                        {current?.available && (
                            <small>
                                资料 v{current.version} ·{" "}
                                {current.documentVersion != null &&
                                    `文档快照 v${current.documentVersion} · `}
                                {current.kind === "image"
                                    ? "参考图 · 未识别文字"
                                    : `${current.characters} 字`}
                                {current.generated ? " · AI 生成" : ""}
                                {current.kind === "attachment"
                                    ? " · 仅存文字"
                                    : ""}
                            </small>
                        )}
                        {canImport && current?.available && current.documentId && !p && (
                            <small>原文更新后，在「添加到空间资料」勾选新版，保存方式选「更新」即可重新索引。</small>
                        )}
                        {p && (
                            <small role="status">
                                {status[p.status] ?? p.status}
                                {current?.available ? "，仍可使用旧版" : ""}
                            </small>
                        )}
                        <div className="source-line">
                            {readable && (
                                <Button
                                    data-ask-action="view-source"
                                    onClick={() => setView(readable)}
                                >
                                    {readable.current ? "查看与比较" : `查看历史版本 v${readable.version}`}
                                </Button>
                            )}
                            {readable?.assetId && (
                                <a download href={downloadUrl(readable)}>
                                    {readable.current ? "下载原件" : `下载历史原件 v${readable.version}`}
                                </a>
                            )}
                            {p &&
                                (["failed", "cancelled"].includes(p.status) ? (
                                    <>
                                        {canImport && (
                                            <Button
                                                onClick={() =>
                                                    void change(
                                                        base + "/retry",
                                                        "POST",
                                                        action,
                                                    )
                                                }
                                            >
                                                重建索引
                                            </Button>
                                        )}
                                        <Button
                                            onClick={() =>
                                                void change(
                                                    base + "/pending",
                                                    "DELETE",
                                                    action,
                                                )
                                            }
                                        >
                                            放弃此版本
                                        </Button>
                                    </>
                                ) : (
                                    <Button
                                        disabled={
                                            p.status === "cancel_requested"
                                        }
                                        onClick={() =>
                                            void change(
                                                `/api/ai/tasks/${p.taskId}/cancel`,
                                                "POST",
                                                {},
                                            )
                                        }
                                    >
                                        取消索引
                                    </Button>
                                ))}
                            <Button
                                variant="ghost-danger"
                                onClick={() => setUnlink(i)}
                            >
                                解除关联
                            </Button>
                        </div>
                    </section>
                );
            })}
            {view && (
                <SourceViewer
                    sourceId={view.sourceId}
                    versionId={view.versionId}
                    onClose={() => setView(undefined)}
                    onRemoved={resource.refresh}
                />
            )}
            {unlink && (
                <AlertDialog
                    open
                    onOpenChange={(open) => {
                        if (!open) setUnlink(undefined);
                    }}
                >
                    <AlertDialogContent>
                        <AlertDialogHeader>
                            <AlertDialogTitle>
                                解除「{list?.items.find((i) => i.id === unlink.id)?.title ?? "资料不可用"}」关联？
                            </AlertDialogTitle>
                            <AlertDialogDescription>
                                这个空间将无法再读取任何版本。没有其他持有者的原件会被清理，其他空间和独立文档不受影响。
                            </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                            <AlertDialogCancel>取消</AlertDialogCancel>
                            <AlertDialogAction
                                onClick={() =>
                                    void change(
                                        base +
                                            "/" +
                                            encodeURIComponent(unlink.id),
                                        "DELETE",
                                        {
                                            revision: unlink.revision,
                                            pendingId: unlink.pending?.versionId ?? null,
                                        },
                                    )
                                }
                            >
                                解除关联
                            </AlertDialogAction>
                        </AlertDialogFooter>
                    </AlertDialogContent>
                </AlertDialog>
            )}
        </div>
    );
}

export function SaveAnswerSource({
    messageId,
    spaceId,
    text,
    onClose,
}: {
    messageId: string;
    spaceId?: string | null;
    text?: string;
    onClose?: () => void;
}) {
    const canImport = useCanImport();
    const [open, toggleOpen] = useState(!!onClose);
    function setOpen(value: boolean) {
        toggleOpen(value);
        if (!value) onClose?.();
    }
    const [title, setTitle] = useState("");
    const [target, setTarget] = useState(spaceId ?? "");
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const spaces = useSpaceResource<SpaceSummary[]>(
        canImport && open ? "/api/ai/spaces" : null,
        0,
    );
    if (!canImport) return null;
    async function save() {
        setSaving(true);
        setError("");
        try {
            await sendSource(spaceUrl(target) + "/sources", {
                kind: "answer",
                messageId,
                title,
                text,
                confirmed: true,
            });
            setSaved(true);
            setOpen(false);
        } catch (e) {
            setError(e instanceof Error ? e.message : "无法保存");
        } finally {
            setSaving(false);
        }
    }
    return (
        <>
            {!onClose && (
                <Button variant="ghost" onClick={() => setOpen(true)}>
                    {saved ? "已添加到资料" : "加入资料"}
                </Button>
            )}
            {open && (
                <Dialog
                    open
                    onOpenChange={(v) => {
                        if (!saving) setOpen(v);
                    }}
                >
                    <DialogContent>
                        <DialogHeader>
                            <DialogTitle>保存回答到空间</DialogTitle>
                            <DialogDescription>
                                会长期保存所选回答并标注 AI
                                来源，不会作为独立佐证。
                            </DialogDescription>
                        </DialogHeader>
                        <div className="ask-sources source-stack">
                            {spaces.loading && <small>读取中…</small>}
                            {spaces.error && (
                                <Button onClick={spaces.refresh}>
                                    读取失败，重试
                                </Button>
                            )}
                            {spaces.data && !spaces.data.length && (
                                <p>请先新建空间。</p>
                            )}
                            <Select
                                items={[
                                    { value: "__none__", label: "选择空间" },
                                    ...(spaces.data?.map((s) => ({
                                        value: s.id,
                                        label: s.name,
                                    })) ?? []),
                                ]}
                                value={target || "__none__"}
                                onValueChange={(value) =>
                                    setTarget(value === "__none__" ? "" : (value ?? ""))
                                }
                            >
                                <SelectTrigger aria-label="目标空间">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="__none__">选择空间</SelectItem>
                                    {spaces.data?.map((s) => (
                                        <SelectItem key={s.id} value={s.id}>
                                            {s.name}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                            <Input
                                aria-label="资料名称"
                                placeholder="资料名称"
                                value={title}
                                maxLength={240}
                                onChange={(e) => setTitle(e.target.value)}
                            />
                            {text && <pre>{text.slice(0, 360)}</pre>}
                            {error && <p role="alert">{error}</p>}
                        </div>
                        <DialogFooter>
                            <Button
                                disabled={saving}
                                onClick={() => setOpen(false)}
                            >
                                取消
                            </Button>
                            <Button
                                variant="default"
                                disabled={
                                    saving ||
                                    !title.trim() ||
                                    !spaces.data?.some((s) => s.id === target)
                                }
                                onClick={() => void save()}
                            >
                                确认保存
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            )}
        </>
    );
}
