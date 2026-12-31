import { useEffect, useMemo, useRef, useState } from "react";
import type {
    GalleryItem,
    GalleryPage,
    ImageResultPart,
} from "@shared/ai/image-studio.ts";
import { SearchField, StatusBanner } from "../../components/searcher/semantic.tsx";
import { ImageSave, useApplyImageAsWallpaper } from "./ImageSave.tsx";
import "./image-gallery.css";
import { api, json } from "../../lib/api.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import {
    AlertDialog,
    AlertDialogContent,
    AlertDialogTitle,
    AlertDialogDescription,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogFooter,
} from "../../components/ui/alert-dialog.tsx";
import { ImagePreviewDialog } from "./ImagePreviewDialog.tsx";
import { useAiAccess } from "./ai-access.tsx";
import { imageUrl, fileName, reusable, type ImageActions } from "./image-ui.ts";

interface Version {
    id: string;
    sourceId: string | null;
    createdAt: number;
    messageId: string;
    conversationId: string;
}
interface Impact {
    copies: number;
    children: number;
}
function storage(bytes: number) {
    return bytes < 1024 ** 2
        ? Math.ceil(bytes / 1024) + " KB"
        : (bytes / 1024 ** 2).toFixed(1) + " MB";
}
export function ImageDetail({
    part,
    origin,
    actions,
    removed,
}: {
    part: ImageResultPart;
    origin?: GalleryItem;
    actions: ImageActions;
    removed: () => void;
}) {
    const can = useAiAccess();
    const canWrite = can("images", "write");
    const canSource = canWrite && can("spaces", "write") && can("knowledge", "write");
    const [save, setSave] = useState<"source" | "icon" | "document">();
    const [showVersions, setShowVersions] = useState(false);
    const [applying, setApplying] = useState(false);
    const applyImageAsWallpaper = useApplyImageAsWallpaper();
    const [notice, setNotice] = useState("");
    useEffect(() => {
        if (!notice) return;
        const timer = setTimeout(() => setNotice(""), 3000);
        return () => clearTimeout(timer);
    }, [notice]);
    const [versions, setVersions] = useState<Version[]>([]);
    const [choosing, setChoosing] = useState(false);
    const [compare, setCompare] = useState("");
    const [preview, setPreview] = useState(-1);
    const [impact, setImpact] = useState<Impact | null>(null);
    const [error, setError] = useState("");
    const path = "/api/ai/images/" + part.imageId;
    useEffect(() => {
        const ctl = new AbortController();
        api<Version[]>(path + "/versions", { signal: ctl.signal })
            .then((items) => {
                if (!ctl.signal.aborted) setVersions(items);
            })
            .catch((e) => {
                if (!ctl.signal.aborted) setError(e.message);
            });
        return () => ctl.abort();
    }, [path]);
    const names = new Map(versions.map((v, n) => [v.id, "版本 " + (n + 1)]));
    const items = [
        {
            id: part.imageId,
            src: imageUrl(part.imageId, "original"),
            name: fileName(part),
        },
    ];
    if (compare)
        items.push({
            id: compare,
            src: imageUrl(compare, "original"),
            name: "image-" + compare,
        });
    async function remove() {
        try {
            await api(
                path + "/remove",
                json("POST", { confirmed: true, ...impact }),
            );
            setImpact(null);
            removed();
        } catch (e) {
            setImpact(null);
            setError(e instanceof Error ? e.message : "删除失败");
        }
    }
    if (save && canWrite && (save !== "source" || canSource))
        return (
            <div className="image-studio-panel">
                <Button onClick={() => setSave(undefined)}>返回当前图片</Button>
                <ImageSave kind={save} part={part} done={() => {
                    setSave(undefined);
                    setNotice("已保存");
                }} />
            </div>
        );
    if (choosing)
        return (
            <>
                <Button onClick={() => setChoosing(false)}>返回当前图片</Button>
                <ImageGallery
                    actions={actions}
                    pick={(item) => {
                        setCompare(
                            item.imageId === part.imageId ? "" : item.imageId,
                        );
                        setChoosing(false);
                    }}
                />
            </>
        );
    return (
        <div className="image-studio-panel">
            <div className="image-studio-compare">
                {items.map((item, index) => (
                    <Button
                        key={item.id}
                        variant="content"
                        onClick={() => setPreview(index)}
                    >
                        <img
                            src={imageUrl(item.id, "grid")}
                            alt={names.get(item.id) ?? "预览图片"}
                        />
                        {names.get(item.id)}
                    </Button>
                ))}
            </div>
            <p>{part.prompt}</p>
            <p className="image-studio-meta">
                {part.providerName} · {part.modelId} · {part.size} ·{" "}
                {storage(part.bytes)}
            </p>
            <div className="image-studio-tools">
                {can("images", "send") && (
                    <Button variant="default" onClick={() => actions.compose({
                        edit: true, prompt: "", sourceId: part.imageId,
                        sourceLabel: names.get(part.imageId) ?? `第 ${part.position} 张`, count: 1,
                    })}>
                        编辑此图
                    </Button>
                )}
                <a href={imageUrl(part.imageId, "download")} download={fileName(part)}>下载</a>
                {canWrite && (
                    <Button disabled={applying} data-agent-confirm="设为壁纸" onClick={async () => {
                        setApplying(true);
                        setError("");
                        setNotice("");
                        try {
                            await applyImageAsWallpaper(part.imageId, part.bytes);
                            setNotice("已设为壁纸");
                        } catch (e) {
                            setError(e instanceof Error ? e.message : "设置壁纸失败");
                        } finally {
                            setApplying(false);
                        }
                    }}>
                        {applying ? "设置中…" : "设为壁纸"}
                    </Button>
                )}
                <DropdownMenu>
                    <DropdownMenuTrigger render={<Button variant="ghost" data-ask-action="image-detail-more" aria-label="更多图片操作" />}>
                        更多
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" aria-label="图片操作">
                        {canWrite && <>
                            <DropdownMenuItem onClick={() => setSave("icon")}>设为应用图标</DropdownMenuItem>
                            <DropdownMenuItem onClick={() => setSave("document")}>插入文档</DropdownMenuItem>
                            {canSource && <DropdownMenuItem onClick={() => setSave("source")}>存为空间参考图</DropdownMenuItem>}
                        </>}
                        {can("images", "send") && <>
                            {origin && part.sourceId?.startsWith("attachment:") && origin.conversationId !== actions.conversationId ? (
                                <DropdownMenuItem onClick={() => actions.open(origin.conversationId, origin.messageId)}>
                                    回原对话重新生成
                                </DropdownMenuItem>
                            ) : (
                                <DropdownMenuItem onClick={() => actions.compose(reusable(part))}>重新生成</DropdownMenuItem>
                            )}
                            <DropdownMenuItem onClick={() => actions.compose({ prompt: part.prompt, count: 1, edit: false })}>
                                仅复用提示词
                            </DropdownMenuItem>
                        </>}
                        <DropdownMenuItem data-ask-action="image-versions" onClick={() => {
                            if (showVersions) setCompare("");
                            setShowVersions(!showVersions);
                        }}>
                            {showVersions ? "收起版本比较" : "版本比较"}
                        </DropdownMenuItem>
                        {origin && <DropdownMenuItem onClick={() => actions.open(origin.conversationId, origin.messageId)}>
                            回原对话
                        </DropdownMenuItem>}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" data-ask-action="image-remove" onClick={() =>
                            api<Impact>(path + "/impact").then(setImpact).catch((e) => setError(e.message))
                        }>
                            删除
                        </DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
            <StatusBanner presentation="floating" tone="success" open={!!notice}>{notice}</StatusBanner>
            {can("images", "send") && <p className="image-studio-meta">修改会保留原图并创建新版本。重新生成是新任务，可能再次收费。</p>}
            {showVersions && (
                <div className="image-studio-panel">
                    <Button onClick={() => compare ? setCompare("") : setChoosing(true)}>
                        {compare ? "结束比较" : "与图库图片比较"}
                    </Button>
                    {versions.map((version) => (
                        <div className="image-studio-tools" key={version.id}>
                            <span>
                                {names.get(version.id)}
                                {version.sourceId
                                    ? " ← " +
                                      (names.get(version.sourceId) ?? "参考图")
                                    : ""}
                            </span>
                            {version.id !== part.imageId ? (
                                <Button
                                    aria-pressed={compare === version.id}
                                    onClick={() =>
                                        setCompare(
                                            compare === version.id
                                                ? ""
                                                : version.id,
                                        )
                                    }
                                >
                                    {compare === version.id
                                        ? "取消比较"
                                        : "与此版比较"}
                                </Button>
                            ) : (
                                <span>当前</span>
                            )}
                            {version.id !== part.imageId && can("images", "send") && (
                                <Button onClick={() => actions.compose({
                                    edit: true, sourceId: version.id, sourceLabel: names.get(version.id), prompt: "", count: 1,
                                })}>修改{names.get(version.id)}</Button>
                            )}
                            <Button
                                variant="link"
                                onClick={() =>
                                    actions.open(
                                        version.conversationId,
                                        version.messageId,
                                    )
                                }
                            >
                                回原消息
                            </Button>
                        </div>
                    ))}
                </div>
            )}
            {error && <p role="alert">{error}</p>}
            <AlertDialog
                open={!!impact}
                onOpenChange={(open) => {
                    if (!open) setImpact(null);
                }}
            >
                <AlertDialogContent>
                    <AlertDialogTitle>
                        从对话和图库删除这张图片？
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                        将移除原消息中的图片，不能撤销。保留 {impact?.children}{" "}
                        个衍生版本、{impact?.copies} 个共享引用及已另存的副本。
                        {impact?.copies
                            ? "原件仍被引用，不会释放占用。"
                            : "预计释放 " + storage(part.bytes) + "。"}
                    </AlertDialogDescription>
                    <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction
                            onClick={remove}
                            data-ask-action="image-remove-confirm"
                            data-agent-confirm="永久移除原图"
                        >
                            永久删除
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
            <ImagePreviewDialog
                open={preview >= 0}
                onOpenChange={(open) => {
                    if (!open) setPreview(-1);
                }}
                images={items}
                initialIndex={Math.max(0, preview)}
            />
        </div>
    );
}
function groupDays(items: GalleryItem[]) {
    const days = new Map<string, { date: Date; items: GalleryItem[]; offset: number }>();
    for (const item of items) {
        const date = new Date(item.createdAt);
        const key = date.toDateString();
        const group = days.get(key);
        if (group) group.items.push(item);
        else days.set(key, { date, items: [item], offset: 0 });
    }
    let offset = 0;
    for (const day of days.values()) {
        day.offset = offset;
        offset += day.items.length;
    }
    return Array.from(days.values());
}

function dayLabel(date: Date, today: Date) {
    if (date.toDateString() === today.toDateString()) return "今天";
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return "昨天";
    const year = date.getFullYear() === today.getFullYear() ? "" : date.getFullYear() + " 年 ";
    return year + (date.getMonth() + 1) + " 月 " + date.getDate() + " 日";
}

function GalleryTile({ item, ordinal, select }: {
    item: GalleryItem;
    ordinal: number;
    select: (item: GalleryItem) => void;
}) {
    const [actual, setActual] = useState<number>();
    const dimensions = /^(\d+)[x:](\d+)$/.exec(item.size);
    const ratio = actual ?? (dimensions ? Number(dimensions[1]) / Number(dimensions[2]) : 1);
    return (
        <Button
            variant="content"
            className="image-gallery__tile"
            aria-label={item.prompt + "，第 " + ordinal + " 张"}
            onClick={() => select(item)}
        >
            <img
                loading="lazy"
                decoding="async"
                src={imageUrl(item.imageId, "grid")}
                alt={item.prompt}
                style={{ aspectRatio: String(ratio) }}
                onLoad={({ currentTarget }) => {
                    const { naturalWidth, naturalHeight } = currentTarget;
                    if (naturalHeight && naturalWidth / naturalHeight !== ratio)
                        setActual(naturalWidth / naturalHeight);
                }}
            />
            <span aria-hidden="true">{item.prompt}</span>
        </Button>
    );
}

export function ImageGallery({
    actions,
    close,
    pick,
    title,
}: {
    actions: ImageActions;
    close?: React.ReactNode;
    pick?: (item: GalleryItem) => void;
    title?: React.ReactNode;
}) {
    const [input, setInput] = useState("");
    const [query, setQuery] = useState("");
    const [cursor, setCursor] = useState("");
    const [loadingMore, setLoadingMore] = useState(false);
    const [page, setPage] = useState<GalleryPage>();
    const [error, setError] = useState("");
    const [selected, setSelected] = useState<GalleryItem>();
    const [version, setVersion] = useState(0);
    const more = useRef<HTMLButtonElement>(null);
    const days = useMemo(() => page ? groupDays(page.items) : [], [page]);
    const today = new Date();
    useEffect(() => {
        if (input.trim() === query) return;
        const timer = setTimeout(() => {
            setQuery(input.trim());
            setPage(undefined);
            setCursor("");
        }, 250);
        return () => clearTimeout(timer);
    }, [input, query]);
    useEffect(() => {
        const ctl = new AbortController();
        setError("");
        const params = new URLSearchParams();
        if (query) params.set("q", query);
        if (cursor) params.set("cursor", cursor);
        api<GalleryPage>("/api/ai/images?" + params, { signal: ctl.signal })
            .then((next) => {
                if (!ctl.signal.aborted)
                    setPage((last) => cursor && last
                        ? { ...next, items: last.items.concat(next.items) }
                        : next);
            })
            .catch((e) => {
                if (!ctl.signal.aborted) setError(e.message);
            })
            .finally(() => {
                if (!ctl.signal.aborted) setLoadingMore(false);
            });
        return () => ctl.abort();
    }, [query, cursor, version]);
    const next = page?.next;
    useEffect(() => {
        const button = more.current;
        if (!button || selected || !next || error || loadingMore || typeof IntersectionObserver === "undefined") return;
        const observer = new IntersectionObserver(([entry]) => {
            if (entry.isIntersecting) button.click();
        });
        observer.observe(button);
        return () => observer.disconnect();
    }, [next, selected, error, loadingMore]);
    if (selected)
        return (
            <div className="image-studio-panel">
                {title && <div className="sr-only">{title}</div>}
                <div className="image-studio-tools">
                    <Button onClick={() => setSelected(undefined)}>返回图库</Button>
                    {close}
                </div>
                <ImageDetail
                    part={selected}
                    origin={selected}
                    actions={actions}
                    removed={() => {
                        setSelected(undefined);
                        setPage(undefined);
                        setCursor("");
                        setVersion((v) => v + 1);
                    }}
                />
            </div>
        );
    return (
        <div className="image-gallery">
            <header className="image-gallery__header">
                {title ?? <h2>图库</h2>}
                {page && <span className="image-studio-meta">{page.total} 张 · {storage(page.bytes)}</span>}
                <SearchField
                    wrapperClassName="image-gallery__search"
                    value={input}
                    maxLength={200}
                    onValueChange={setInput}
                    clearLabel="清空搜索"
                    placeholder="搜索提示词或对话标题"
                    aria-label="搜索提示词或对话标题"
                />
                {close}
            </header>
            {!page && !error && <p role="status">加载中…</p>}
            {page?.total === 0 && <p role="status">{query ? "没有匹配的图片" : "图库暂无图片"}</p>}
            {days.map(({ date, items, offset }) => (
                <section key={date.toDateString()}>
                    <h3 className="image-gallery__day">
                        {dayLabel(date, today)} <span className="image-studio-meta">{items.length} 张</span>
                    </h3>
                    <div className="image-gallery__wall">
                        {items.map((item, index) => (
                            <GalleryTile key={item.imageId} item={item} ordinal={offset + index + 1} select={pick ?? setSelected} />
                        ))}
                    </div>
                </section>
            ))}
            {error && <p role="alert">{error}</p>}
            {!page && error && <Button onClick={() => setVersion((v) => v + 1)}>重试</Button>}
            {next && (
                <Button ref={more} disabled={loadingMore} onClick={() => {
                    setLoadingMore(true);
                    setCursor(next);
                    setVersion((v) => v + 1);
                }}>
                    {loadingMore ? "加载中…" : "加载更多"}
                </Button>
            )}
        </div>
    );
}
