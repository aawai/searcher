import { useEffect, useRef, useState } from "react";
import { useAiAccess } from "./ai-access.tsx";
import type {
    SourceDetail,
    SourceImpact,
    SourceSelection,
    SourceVersion,
} from "@shared/ai/sources.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../../components/ui/select.tsx";
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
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
import { spaceUrl, useSpaceResource } from "./space-resource.ts";
import { asSelection, downloadUrl, useSourceEpoch } from "./SourcePicker.tsx";
import "./sources.css";

function Comparison({
    before,
    after,
}: {
    before: SourceDetail;
    after: SourceDetail;
}) {
    const a = before.chunks.map((c) => c.text).join(""),
        b = after.chunks.map((c) => c.text).join("");
    if (a === b) return <p>两个版本的提取文字一致。</p>;
    let start = 0,
        end = 0;
    const length = Math.min(a.length, b.length);
    while (start < length && a[start] === b[start]) start++;
    while (
        end < length - start &&
        a[a.length - end - 1] === b[b.length - end - 1]
    )
        end++;
    return (
        <section>
            <strong>变化范围 · 从字符 {start + 1} 开始</strong>
            <p>v{before.version.version}</p>
            <pre>
                <del>{a.slice(start, a.length - end) || "（空）"}</del>
            </pre>
            <p>v{after.version.version}</p>
            <pre>
                <ins>{b.slice(start, b.length - end) || "（空）"}</ins>
            </pre>
        </section>
    );
}
export function SourceViewer({
    sourceId,
    versionId,
    chunkId,
    onClose,
    onRemoved,
    onReanalyze,
}: {
    sourceId: string;
    versionId: string;
    chunkId?: string;
    onClose: () => void;
    onRemoved?: () => void;
    onReanalyze?: (selection: SourceSelection) => void;
}) {
    const can = useAiAccess();
    const canAnalyze = can("knowledge", "send") && can("chat", "send");
    const [selected, setSelected] = useState(versionId);
    const [compare, setCompare] = useState("");
    const [impact, setImpact] = useState<{
        v: SourceVersion;
        data: SourceImpact;
    }>();
    const [error, setError] = useState("");
    const epoch = useSourceEpoch();
    const path = "/api/ai/sources/" + encodeURIComponent(sourceId) + "/";
    const source = useSpaceResource<SourceDetail>(
        path + encodeURIComponent(selected),
        epoch,
    );
    const other = useSpaceResource<SourceDetail>(
        compare ? path + encodeURIComponent(compare) : null,
        epoch,
    );
    const matches = (value: SourceDetail | null | undefined, id: string) =>
        value?.version.sourceId === sourceId && value.version.versionId === id;
    const detail = matches(source.data, selected) ? source.data : undefined;
    const comparison = matches(other.data, compare) ? other.data : undefined;
    const anchor = selected === versionId ? chunkId : undefined;
    const version = detail?.version;
    const latest = detail?.history.find((v) => v.current && v.available);
    const target = useRef<HTMLElement>(null);
    useEffect(() => {
        if (detail && anchor)
            target.current?.scrollIntoView?.({ block: "center" });
    }, [detail, anchor]);
    async function remove(v: SourceVersion, token?: string) {
        const base = spaceUrl(v.spaceId) + "/sources";
        setError("");
        try {
            if (!token) {
                setImpact({
                    v,
                    data: await api<SourceImpact>(
                        base + "/impact",
                        json("POST", asSelection(v)),
                    ),
                });
                return;
            }
            await api(
                base + "/original",
                json("DELETE", { ...asSelection(v), token }),
            );
            onClose();
            onRemoved?.();
        } catch (e) {
            setError(e instanceof Error ? e.message : "无法删除原件");
            source.refresh();
        }
    }
    return (
        <Dialog
            open
            onOpenChange={(open) => {
                if (!open) onClose();
            }}
        >
            <DialogContent>
                <DialogHeader>
                    <div className="source-line source-heading">
                        <DialogTitle>{version?.title ?? "资料"}</DialogTitle>
                        <DialogClose render={<Button variant="ghost" />}>
                            关闭
                        </DialogClose>
                    </div>
                    <DialogDescription>
                        {version
                            ? `版本 ${version.version} · ${new Date(version.createdAt).toLocaleString()}`
                            : source.loading
                              ? "读取中…"
                              : "此版本已不可用"}
                    </DialogDescription>
                </DialogHeader>
                <div className="ask-sources source-scroll">
                    {source.data && !detail && <p role="alert">返回的资料或版本不匹配，无法展示原文。</p>}
                    {source.error && (
                        <Button onClick={source.refresh}>重试</Button>
                    )}
                    {error && <p role="alert">{error}</p>}
                    {detail && version && (
                        <>
                            {chunkId && selected !== versionId && (
                                <p>当前查看的不是引用版本。{" "}
                                    <Button variant="ghost" onClick={() => {
                                        setSelected(versionId);
                                        setCompare("");
                                    }}>返回引用片段</Button>
                                </p>
                            )}
                            {!version.current && (
                                <p>
                                    资料已有新版本。
                                    {canAnalyze && latest && onReanalyze && (
                                        <Button
                                            onClick={() => {
                                                onReanalyze(
                                                    asSelection(latest),
                                                );
                                                onClose();
                                            }}
                                        >
                                            用新版重新分析
                                        </Button>
                                    )}
                                </p>
                            )}
                            {detail.history.length > 1 && (
                                <div className="source-line">
                                    <div className="flex items-center gap-2">
                                        <span className="text-sm font-medium">查看版本</span>
                                        <Select
                                            items={detail.history.map((v) => ({
                                                value: v.versionId,
                                                label: `v${v.version}${v.current ? " 当前" : ""}${!v.available ? " 不可用" : ""}`,
                                            }))}
                                            value={selected}
                                            onValueChange={(value) => {
                                                if (!value) return;
                                                setSelected(value);
                                                setCompare("");
                                            }}
                                        >
                                            <SelectTrigger aria-label="查看版本">
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                {detail.history.map((v) => (
                                                    <SelectItem
                                                        key={v.versionId}
                                                        disabled={!v.available}
                                                        value={v.versionId}
                                                    >
                                                        {`v${v.version}${v.current ? " 当前" : ""}${!v.available ? " 不可用" : ""}`}
                                                    </SelectItem>
                                                ))}
                                            </SelectContent>
                                        </Select>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <span className="text-sm font-medium">比较</span>
                                        <Select
                                            items={[
                                                { value: "__none__", label: "不比较" },
                                                ...detail.history
                                                    .filter(
                                                        (v) =>
                                                            v.versionId !== selected &&
                                                            v.available,
                                                    )
                                                    .map((v) => ({
                                                        value: v.versionId,
                                                        label: `v${v.version}`,
                                                    })),
                                            ]}
                                            value={compare || "__none__"}
                                            onValueChange={(value) =>
                                                setCompare(
                                                    value === "__none__" ? "" : (value ?? ""),
                                                )
                                            }
                                        >
                                            <SelectTrigger aria-label="比较版本">
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                <SelectItem value="__none__">不比较</SelectItem>
                                                {detail.history
                                                    .filter(
                                                        (v) =>
                                                            v.versionId !== selected &&
                                                            v.available,
                                                    )
                                                    .map((v) => (
                                                        <SelectItem
                                                            key={v.versionId}
                                                            value={v.versionId}
                                                        >
                                                            {`v${v.version}`}
                                                        </SelectItem>
                                                    ))}
                                            </SelectContent>
                                        </Select>
                                    </div>
                                </div>
                            )}
                            {version.generated && (
                                <details>
                                    <summary>AI 生成 · 不作为独立佐证</summary>
                                    <p>
                                        {version.generated.modelId}
                                        {version.generated.messageId
                                            ? " · 原消息 " +
                                              version.generated.messageId
                                            : " · 原消息不可用"}
                                    </p>
                                    {version.generated.evidence.map((e, i) => (
                                        <small key={i}>
                                            依据 {e.id}{" "}
                                            {e.version && `v${e.version}`}{" "}
                                            {e.chunkId}
                                        </small>
                                    ))}
                                </details>
                            )}
                            {version.documentId && (
                                <small>
                                    文档引用 · 原文版本{" "}
                                    {version.documentVersion}
                                </small>
                            )}
                            {version.kind === "attachment" && (
                                <small>旧附件只保留了文字，无原件。</small>
                            )}
                            {version.gaps.map((g) => (
                                <small key={g}>{g}</small>
                            ))}
                            {version.assetId && (
                                <a href={downloadUrl(version)} download>
                                    下载原件
                                </a>
                            )}
                            {version.kind === "image" && (
                                <>
                                    <small>仅作参考图，未识别图片文字。</small>
                                    <img
                                        src={downloadUrl(version)}
                                        alt={version.title}
                                    />
                                </>
                            )}
                            {other.loading && <small>正在比较…</small>}
                            {other.error && (
                                <p role="alert">无法读取对比版本</p>
                            )}
                            {other.data && !comparison && <p role="alert">对比版本不匹配。</p>}
                            {comparison && (
                                <Comparison
                                    before={detail}
                                    after={comparison}
                                />
                            )}
                            {chunkId &&
                                selected === versionId &&
                                !detail.chunks.some(
                                    (c) => c.chunkId === anchor,
                                ) && <p role="alert">引用片段不可用</p>}
                            {detail.chunks.map((c) => (
                                <section
                                    key={c.chunkId}
                                    ref={
                                        c.chunkId === anchor
                                            ? target
                                            : undefined
                                    }
                                    data-highlight={c.chunkId === anchor}
                                >
                                    <small>{c.location}</small>
                                    <pre>{c.text}</pre>
                                </section>
                            ))}
                            <Button
                                variant="ghost-danger"
                                onClick={() => void remove(version)}
                            >
                                {version.assetId
                                    ? "删除资料原件"
                                    : "删除资料版本"}
                            </Button>
                        </>
                    )}
                </div>
                {impact && (
                    <AlertDialog
                        open
                        onOpenChange={(open) => {
                            if (!open) setImpact(undefined);
                        }}
                    >
                        <AlertDialogContent>
                            <AlertDialogHeader>
                                <AlertDialogTitle>
                                    删除此版本？
                                </AlertDialogTitle>
                                <AlertDialogDescription>
                                    {impact.data.rows
                                        .map(
                                            (r) =>
                                                r.name +
                                                (r.current
                                                    ? "（含此资料的全部历史版本）"
                                                    : "（仅此版本）"),
                                        )
                                        .join("、")}{" "}
                                    将失去访问权。此操作无法撤销，不删除独立文档或对话附件。
                                </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                                <AlertDialogCancel>取消</AlertDialogCancel>
                                <AlertDialogAction
                                    onClick={() =>
                                        void remove(impact.v, impact.data.token)
                                    }
                                >
                                    确认删除
                                </AlertDialogAction>
                            </AlertDialogFooter>
                        </AlertDialogContent>
                    </AlertDialog>
                )}
            </DialogContent>
        </Dialog>
    );
}
