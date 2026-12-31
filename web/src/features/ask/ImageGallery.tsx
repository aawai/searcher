import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
    GalleryItem,
    GalleryPage,
    ImageResultPart,
} from "@shared/ai/image-studio.ts";
import type { TaskSnapshot } from "@shared/ai/tasks.ts";
import { AccountContext } from "../../app/confirmed-account.tsx";
import { useImageBatches } from "./ImageBatchStatus.tsx";
import { imageCells, imageTask, projectImageBatch } from "./image-batch.ts";
import { uncertainOutcome } from "./GenerationStatus.tsx";
import type { ConversationFullData } from "./types.ts";
import { conversationUrl } from "./useConversationView.ts";
import { SearchField, StatusBanner } from "../../components/searcher/semantic.tsx";
import { ImageSave, useApplyImageAsWallpaper } from "./ImageSave.tsx";
import "./image-gallery.css";
import { api, ApiError, json } from "../../lib/api.ts";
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
import { useAiAccess, useAiScope } from "./ai-access.tsx";
import { imageUrl, fileName, generatedSource, reusable, useImageReadRevocations, type ImageActions, type ImageVersion } from "./image-ui.ts";
import type { RevokedImageIds } from "./useChatTasks.ts";

interface Impact {
    copies: number;
    children: number;
}
function storage(bytes: number) {
    return bytes < 1024 ** 2
        ? Math.ceil(bytes / 1024) + " KB"
        : (bytes / 1024 ** 2).toFixed(1) + " MB";
}
function revoked(item: { taskId?: string; messageId?: string }, blocked?: ReadonlySet<string>) {
    return !!blocked && (!!item.taskId && blocked.has(item.taskId) || !!item.messageId && blocked.has(item.messageId));
}

function inaccessible(e: unknown) {
    return e instanceof ApiError && [401, 403, 404, 410].includes(e.code);
}

function Prompt({ text }: { text: string }) {
    const p = useRef<HTMLParagraphElement>(null);
    const [expanded, setExpanded] = useState(false);
    const [overflow, setOverflow] = useState(false);
    useLayoutEffect(() => {
        const element = p.current;
        if (!element || expanded) return;
        const measure = () => setOverflow(element.scrollHeight > element.clientHeight);
        measure();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, [expanded, text]);
    return (
        <div>
            <p ref={p} data-ask-image-prompt="" className="image-detail__prompt"
                data-expanded={expanded} tabIndex={expanded ? 0 : undefined}>{text}</p>
            {overflow && <Button variant="link" data-ask-action="image-expand-prompt"
                aria-expanded={expanded} onClick={() => {
                    if (p.current) p.current.scrollTop = 0;
                    setExpanded(!expanded);
                }}>{expanded ? "收起提示词" : "展开提示词"}</Button>}
        </div>
    );
}

function ImageButton({ id, label, caption, view, onOpen, ordinal }: {
    id: string;
    label: string;
    caption: string;
    view: "grid" | "thumb";
    onOpen: (trigger: HTMLElement) => void;
    ordinal?: number;
}) {
    const [state, setState] = useState<"loading" | "ready" | "error">("loading");
    const failed = state === "error";
    const tile = ordinal !== undefined;
    return (
        <Button variant="content" className={tile ? "image-gallery__tile" : "image-detail__preview"}
            aria-label={failed ? `重新加载${tile ? `第 ${ordinal} 张` : caption}` : label}
            data-ask-action={failed ? "retry-thumbnail" : undefined}
            data-ask-gallery-image={tile ? id : undefined}
            data-ask-image-preview={tile ? undefined : id}
            aria-busy={state === "loading"}
            onClick={e => failed ? setState("loading") : onOpen(e.currentTarget)}>
            <span className="image-gallery__stage">
                {!failed && <img loading={tile ? "lazy" : "eager"} decoding="async"
                    src={imageUrl(id, view)} alt={caption}
                    onLoad={() => setState("ready")} onError={() => setState("error")} />}
                {state !== "ready" && <span className="image-gallery__status">
                    {failed ? <>加载失败<br /><u>重试</u></> : "加载中…"}
                </span>}
            </span>
            <span aria-hidden="true" className="image-gallery__caption">{caption}</span>
        </Button>
    );
}

function reuseProblem(task: TaskSnapshot, id: string, conversationId: string | null) {
    if (task.taskId !== id || !imageTask(task) || (conversationId && task.conversationId !== conversationId))
        return "图片任务已不可用。";
    if (task.expiresAt !== undefined && task.expiresAt <= Date.now()) return "任务记录已过期，无法核实。";
    if (uncertainOutcome(task)) return "结果未知，可能已计费。";
    if (!["succeeded", "partial", "cancelled", "failed"].includes(task.status) ||
        task.attempts.some(attempt => attempt.status !== "settled" && attempt.status !== "released") ||
        !task.attempts.some(attempt => attempt.status === "settled")) return "图片任务尚未确认。";
}

function useImageReuse(part: ImageResultPart, actions: ImageActions, origin: GalleryItem | undefined, enabled: boolean) {
    const conversationId = origin?.conversationId ?? actions.conversationId;
    const messageId = origin?.messageId ?? part.taskId;
    const owner = useContext(AccountContext)?.owner;
    const batches = useImageBatches();
    const id = part.taskId;
    const batch = batches?.byId.get(id);
    const recovering = batches?.recovering.has(id);
    let current = batch?.task;
    if (!current && !recovering) {
        for (const task of actions.tasks ?? []) {
            if (task.taskId !== id) continue;
            if (!current || task.generation > current.generation || (task.generation === current.generation && task.seq > current.seq))
                current = task;
        }
    }
    const eligible = enabled && !!id && !recovering && !batch?.unknown && !batch?.expired;
    const [attempt, setAttempt] = useState(0);
    const needsRead = eligible && (!current || (!batch?.cells.length && current.status !== "succeeded" && !reuseProblem(current, id, conversationId)));
    const lookup = useMemo(() => needsRead ? { id, conversationId, messageId, owner, current, attempt } : undefined,
        [needsRead, id, conversationId, messageId, owner, current, attempt]);
    const [checked, setChecked] = useState<{ lookup: NonNullable<typeof lookup>; task?: TaskSnapshot; batch?: ReturnType<typeof projectImageBatch>; error?: string; retry?: boolean; denied?: boolean }>();
    useEffect(() => {
        if (!lookup) return;
        const ctl = new AbortController();
        const options = { expectedUserId: lookup.owner, signal: ctl.signal };
        let readingConversation = false;
        async function verify(key: NonNullable<typeof lookup>) {
            const task = key.current ?? await api<TaskSnapshot>("/api/ai/tasks/" + encodeURIComponent(key.id), options);
            if (ctl.signal.aborted) return;
            // A frozen partial backup can have only settled attempts: the
            // undispatched slots carry the uncertainty on the message itself.
            if (reuseProblem(task, key.id, key.conversationId) || task.status === "succeeded" || !task.conversationId) {
                setChecked({ lookup: key, task });
                return;
            }
            const params = new URLSearchParams({ window: "60", anchor: key.messageId });
            readingConversation = true;
            const data = await api<ConversationFullData>(conversationUrl(task.conversationId) + "?" + params, options);
            if (ctl.signal.aborted) return;
            const message = data.messages.find(m => m.id === key.messageId && m.role === "assistant" &&
                m.conversationId === task.conversationId && !m.unloaded);
            const cells = message && imageCells(message);
            if (data.conversation.id !== task.conversationId || !message || !cells?.length) {
                setChecked({ lookup: key, error: "未能核实原图片消息。", retry: true });
                return;
            }
            setChecked({ lookup: key, task, batch: projectImageBatch(key.id, cells, task, message.uncertainOutcome) });
        }
        verify(lookup).catch(error => {
            if (ctl.signal.aborted) return;
            if (!inaccessible(error)) setChecked({ lookup, error: "未能核实图片任务。", retry: true });
            else if (!readingConversation && error instanceof ApiError && (error.code === 404 || error.code === 410))
                setChecked({ lookup, error: "图片任务已不可用，无法复用。" });
            else setChecked({ lookup, denied: true });
        });
        return () => ctl.abort();
    }, [lookup]);
    if (!enabled) return {};
    if (batch?.unknown) return { note: "结果未知，可能已计费。" };
    if (batch?.expired) return { note: "任务记录已过期，无法核实。" };
    const result = lookup && checked?.lookup === lookup ? checked : undefined;
    if (recovering || (lookup && !result)) return { note: "正在核实图片任务…" };
    const retry = () => setAttempt(n => n + 1);
    if (result?.denied) return { denied: true };
    if (result?.error) return { note: result.error, retry: result.retry ? retry : undefined };
    const task = current ?? result?.task;
    if (!task) return { note: "图片任务已不可用。" };
    const note = reuseProblem(task, id, conversationId);
    if (note) return { note };
    const verified = batch?.cells.length ? projectImageBatch(id, batch.cells, task, batch.uncertainMessage) : result?.batch;
    if (verified?.unknown) return { note: "结果未知，可能已计费。" };
    if (verified ? verified.syncing || !verified.cells.some(cell => cell.type === "image-result" && cell.taskId === id && cell.imageId === part.imageId)
        : task.status !== "succeeded") return { note: "未能核实原图片消息。", retry: lookup ? retry : undefined };
    return { task };
}

interface DetailProps {
    part: ImageResultPart;
    origin?: GalleryEntry;
    actions: ImageActions;
    removed: () => void;
    onDenied?: () => void;
    revokedImageIds?: RevokedImageIds;
}

export function ImageDetail(props: DetailProps) {
    const scope = useAiScope();
    const granted = props.origin?.[galleryGrant];
    if (!granted && revoked(props.origin ?? props.part, props.revokedImageIds)) return null;
    return <DetailView key={`${scope}:${props.origin?.conversationId ?? props.actions.conversationId}:${props.part.taskId}:${props.part.imageId}`} {...props} viewOnly={!!granted} />;
}

function DetailView({ part, origin, actions, removed, revokedImageIds, onDenied, viewOnly }: DetailProps & { viewOnly: boolean }) {
    const can = useAiAccess();
    const { task: reusableTask, note: reuseNote, retry: retryReuse, denied } =
        useImageReuse(part, actions, origin, !viewOnly && can("images", "send"));
    // Task snapshots expire independently of saved images. Require a fresh
    // asset identity on every gallery visit; it never authorizes replaying a task.
    const [versions, setVersions] = useState<ImageVersion[]>();
    const verifiedImage = versions?.some(v => v.id === part.imageId &&
        v.messageId === (origin?.messageId ?? part.taskId) &&
        v.conversationId === (origin?.conversationId ?? actions.conversationId));
    const restricted = viewOnly || !verifiedImage;
    const canWrite = !restricted && can("images", "write");
    const canReuse = () => !!reusableTask && (reusableTask.expiresAt === undefined || reusableTask.expiresAt > Date.now());
    const returnForAttachment = origin && part.sourceId?.startsWith("attachment:") && origin.conversationId !== actions.conversationId;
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
    const [versionError, setVersionError] = useState("");
    const [retry, setRetry] = useState(0);
    const [removedAccess, setUnavailable] = useState(false);
    const unavailable = removedAccess || denied;
    useLayoutEffect(() => {
        if (unavailable) onDenied?.();
    }, [unavailable, onDenied]);
    const [checking, setChecking] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const more = useRef<HTMLButtonElement>(null);
    const chooser = useRef<HTMLButtonElement>(null);
    const back = useRef<HTMLButtonElement>(null);
    const previewTrigger = useRef<HTMLElement | null>(null);
    const [choosing, setChoosing] = useState(false);
    const [comparison, setComparison] = useState<{ id: string; taskId?: string; messageId?: string }>();
    const compare = !restricted && comparison && !revoked(comparison, revokedImageIds) ? comparison.id : "";
    useLayoutEffect(() => {
        if (comparison && !compare) {
            setComparison(undefined);
            setPreview(-1);
        }
    }, [comparison, compare]);
    const [preview, setPreview] = useState(-1);
    const [impact, setImpact] = useState<Impact | null>(null);
    const [error, setError] = useState("");
    const path = "/api/ai/images/" + encodeURIComponent(part.imageId);
    const saving = save && canWrite && (save !== "source" || canSource) ? save : undefined;
    const returnTo = useRef<"more" | "chooser" | null>(null);
    useLayoutEffect(() => {
        if (save && !saving) setSave(undefined);
        if (choosing || saving) {
            back.current?.focus();
        } else if (returnTo.current) {
            (returnTo.current === "more" ? more : chooser).current?.focus();
            returnTo.current = null;
        }
    }, [choosing, saving, save]);
    function fail(e: unknown, fallback: string) {
        if (inaccessible(e)) setUnavailable(true);
        else setError(e instanceof Error ? e.message : fallback);
    }
    useEffect(() => {
        const ctl = new AbortController();
        api<ImageVersion[]>(path + "/versions", { signal: ctl.signal })
            .then((items) => {
                if (!ctl.signal.aborted) setVersions(items);
            })
            .catch((e) => {
                if (ctl.signal.aborted) return;
                if (inaccessible(e)) setUnavailable(true);
                else setVersionError(e.message || "版本加载失败");
            });
        return () => ctl.abort();
    }, [path, retry]);
    const names = useMemo(() => new Map(versions?.map((v, n) => [v.id, "版本 " + (n + 1)])), [versions]);
    const imageSource = generatedSource(part.sourceId);
    const sourceTaskId = imageSource ? versions?.find(v => v.id === part.sourceId)?.messageId : undefined;
    const canRegenerate = !returnForAttachment && (!imageSource || (sourceTaskId && !revokedImageIds?.has(sourceTaskId)));
    const externalComparison = compare && !names.has(compare);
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
        if (!impact || deleting) return;
        setDeleting(true);
        try {
            await api(
                path + "/remove",
                json("POST", { confirmed: true, ...impact }),
            );
            setImpact(null);
            removed();
        } catch (e) {
            setImpact(null);
            fail(e, "删除失败");
        } finally {
            setDeleting(false);
        }
    }
    if (unavailable) return <p role="alert">图片已不可用，请返回后重新加载。</p>;
    if (saving || (choosing && !restricted))
        return (
            <div className="image-detail-subview" onKeyDown={e => {
                if (e.key !== "Escape" || e.nativeEvent.isComposing || !e.currentTarget.contains(e.target as Node)) return;
                e.preventDefault();
                setSave(undefined);
                setChoosing(false);
            }}>
                <Button ref={back} onClick={() => { setSave(undefined); setChoosing(false); }}>返回当前图片</Button>
                {saving ? <ImageSave kind={saving} part={part} onSaving={() => back.current?.focus()} done={() => {
                    setSave(undefined);
                    setNotice("已保存");
                }} /> : <ImageGallery actions={actions} revokedImageIds={revokedImageIds}
                    pick={(item) => {
                        setComparison(item.imageId === part.imageId ? undefined : { id: item.imageId, taskId: item.taskId, messageId: item.messageId });
                        setChoosing(false);
                    }}
                />}
            </div>
        );
    function startSave(kind: NonNullable<typeof save>) {
        returnTo.current = "more";
        setSave(kind);
    }
    return (
        <div className="image-studio-panel image-detail" data-ask-image-detail={part.imageId}>
            <div className="image-studio-compare">
                {items.map((item, index) => {
                    const caption = names.get(item.id) ?? (index === 0 ? "当前图片" : "图库图片");
                    return <ImageButton key={item.id} id={item.id} view="grid" label={`预览原图，${caption}`}
                        caption={caption} onOpen={trigger => {
                            previewTrigger.current = trigger;
                            setPreview(index);
                        }} />;
                })}
            </div>
            <div className="image-studio-tools image-detail__tools">
                {!restricted && can("images", "send") && (
                    <Button variant="default" onClick={() => actions.compose({
                        edit: true, prompt: "", sourceId: part.imageId, sourceTaskId: part.taskId,
                        sourceLabel: names.get(part.imageId) ?? `第 ${part.position} 张`, count: 1,
                    })}>
                        编辑此图
                    </Button>
                )}
                <Button data-ask-action="image-download"
                    render={<a aria-label="下载原图" href={imageUrl(part.imageId, "download")} download={fileName(part)} />}>下载</Button>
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
                {!restricted && <DropdownMenu>
                    <DropdownMenuTrigger render={<Button ref={more} variant="ghost" data-ask-action="image-detail-more" aria-label="更多图片操作" />}>
                        更多
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="image-studio-menu" align="end" aria-label="图片操作">
                        {canReuse() && <>
                            {canRegenerate &&
                                <DropdownMenuItem data-ask-action="image-regenerate" onClick={() => { if (canReuse()) actions.compose(reusable(part, sourceTaskId)); }}>重新生成</DropdownMenuItem>}
                            <DropdownMenuItem data-ask-action="image-reuse-prompt" onClick={() => { if (canReuse()) actions.compose({ prompt: part.prompt, count: 1, edit: false }); }}>
                                仅复用提示词
                            </DropdownMenuItem>
                        </>}
                        {canWrite && <>
                            {canReuse() && <DropdownMenuSeparator />}
                            <DropdownMenuItem data-ask-action="image-save-document" onClick={() => startSave("document")}>插入文档</DropdownMenuItem>
                            {canSource && <DropdownMenuItem onClick={() => startSave("source")}>存为空间参考图</DropdownMenuItem>}
                            <DropdownMenuItem onClick={() => startSave("icon")}>设为应用图标</DropdownMenuItem>
                            <DropdownMenuSeparator />
                        </>}
                        <DropdownMenuItem variant="destructive" disabled={checking || deleting}
                            data-ask-action="image-remove" onClick={() => {
                                setChecking(true);
                                setError("");
                                api<Impact>(path + "/impact").then(setImpact)
                                    .catch(e => fail(e, "删除影响加载失败")).finally(() => setChecking(false));
                            }}>
                            删除
                        </DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>}
            </div>
            <StatusBanner presentation="floating" tone="success" open={!!notice}>{notice}</StatusBanner>
            {viewOnly && <p role="status">图片任务已不可用，仅可查看和下载。</p>}
            {reuseNote && <p role="status">{reuseNote}
                {retryReuse && <Button size="sm" variant="link" data-ask-action="verify-image-reuse" onClick={retryReuse}>重新核实</Button>}
            </p>}
            {checking && <p role="status">正在核对删除影响…</p>}
            {deleting && <p role="status">正在删除…</p>}
            {error && <p role="alert">{error}</p>}
            {!viewOnly && !versions && !versionError && <p role="status">加载版本中…</p>}
            {!viewOnly && (versionError || (versions && !verifiedImage)) && <p role="alert">
                {versionError || "未能核实图片版本。"}
                <Button variant="link" data-ask-action="image-version-retry" onClick={() => {
                    setVersionError("");
                    setVersions(undefined);
                    setRetry(v => v + 1);
                }}>重试</Button>
            </p>}
            {!restricted && <div className="image-studio-tools">
                <Button variant="ghost" data-ask-action="image-compare" aria-expanded={showVersions} onClick={() => {
                    if (showVersions) setComparison(undefined);
                    setShowVersions(!showVersions);
                }}>{showVersions ? "收起版本比较" : "版本比较"}</Button>
                {origin && <Button variant="ghost" data-ask-action="image-origin"
                    onClick={() => actions.open(origin.conversationId, origin.messageId)}>
                    {returnForAttachment && canReuse() ? "回原对话重新生成" : "回原对话"}
                </Button>}
            </div>}
            {!restricted && showVersions && (
                <div className="image-detail__versions">
                    <Button ref={chooser} data-ask-action="compare-gallery" onClick={() => {
                        if (externalComparison) setComparison(undefined);
                        else { returnTo.current = "chooser"; setChoosing(true); }
                    }}>{externalComparison ? "结束比较" : "与图库图片比较"}</Button>
                    {versions?.filter(v => !revoked(v, revokedImageIds)).map((version) => (
                        <div className="image-studio-tools" key={version.id} data-ask-image-version={version.id}>
                            <span>
                                {names.get(version.id)}
                                {version.sourceId
                                    ? " ← " +
                                      (names.get(version.sourceId) ?? "参考图")
                                    : ""}
                            </span>
                            {version.id !== part.imageId ? (
                                <Button
                                    data-ask-action="compare-version"
                                    aria-label={`与${names.get(version.id)}比较`}
                                    aria-pressed={compare === version.id}
                                    onClick={() =>
                                        setComparison(compare === version.id ? undefined : version)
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
                                    edit: true, sourceId: version.id, sourceTaskId: version.messageId, sourceLabel: names.get(version.id), prompt: "", count: 1,
                                })}>修改{names.get(version.id)}</Button>
                            )}
                            {(!origin || version.messageId !== origin.messageId || version.conversationId !== origin.conversationId) &&
                                <Button variant="link" onClick={() => actions.open(version.conversationId, version.messageId)}>
                                    回原消息
                                </Button>}
                        </div>
                    ))}
                </div>
            )}
            <Prompt text={part.prompt} />
            <p className="image-studio-meta">
                {part.providerName} · {part.modelId} · {part.size} · {storage(part.bytes)}
            </p>
            {!restricted && can("images", "send") && <p className="image-studio-meta">修改会保留原图并创建新版本。{canReuse() && canRegenerate && "重新生成是新任务，可能再次收费。"}</p>}
            <AlertDialog
                open={!restricted && !!impact}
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
                open={preview >= 0 && preview < items.length}
                onOpenChange={(open) => {
                    if (!open) setPreview(-1);
                }}
                finalFocus={previewTrigger}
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

// Only a list read started after a denial can independently authorize that image.
// A subsequent denial invalidates the grant even when the task id stays blocked.
const galleryGrant = Symbol("galleryGrant");
type GalleryEntry = GalleryItem & { [galleryGrant]?: RevokedImageIds };
function visibleEntry(item: GalleryEntry, blocked?: RevokedImageIds) {
    const grant = item[galleryGrant];
    if (!grant) return !revoked(item, blocked);
    if (grant === blocked) return true;
    if (!grant.revision || !blocked?.revision) return false;
    return grant.revision(item.taskId) === blocked.revision(item.taskId) &&
        grant.revision(item.messageId) === blocked.revision(item.messageId);
}

interface GalleryProps {
    actions: ImageActions;
    close?: React.ReactNode;
    pick?: (item: GalleryItem) => void;
    title?: React.ReactNode;
    revokedImageIds?: RevokedImageIds;
}

export function ImageGallery(props: GalleryProps) {
    const scope = useAiScope();
    return <GalleryBrowser key={scope} {...props} />;
}

function GalleryBrowser({ actions, close, pick, title, revokedImageIds }: GalleryProps) {
    const [input, setInput] = useState("");
    const [query, setQuery] = useState("");
    const [cursor, setCursor] = useState("");
    const [loadingMore, setLoadingMore] = useState(false);
    const [page, setPage] = useState<GalleryPage>();
    const [error, setError] = useState("");
    const [denied, setDenied] = useState(false);
    const [selectedId, setSelectedId] = useState<string>();
    const [version, setVersion] = useState(0);
    const more = useRef<HTMLButtonElement>(null);
    const back = useRef<HTMLButtonElement>(null);
    const scroll = useRef<HTMLDivElement>(null);
    const header = useRef<HTMLElement>(null);
    const anchor = useRef<{ button: HTMLElement; top: number } | null>(null);
    const pendingFocus = useRef<string | null>(null);
    const view = pick ? "thumb" : "grid";
    const pendingRevocations = useImageReadRevocations(revokedImageIds);
    const visible = useMemo(() => {
        if (!page) return;
        const items = page.items.filter(item => visibleEntry(item, revokedImageIds));
        if (items.length === page.items.length) return page;
        return { ...page, items, total: page.total - (page.items.length - items.length),
            bytes: page.bytes - page.items.reduce((sum, item) => sum + (visibleEntry(item, revokedImageIds) ? 0 : item.bytes), 0) };
    }, [page, revokedImageIds]);
    const selected = selectedId ? visible?.items.find(item => item.imageId === selectedId) : undefined;
    const days = useMemo(() => visible ? groupDays(visible.items) : [], [visible]);
    const today = new Date();
    useLayoutEffect(() => {
        if (page !== visible) setPage(visible);
        if (selectedId && !selected) setSelectedId(undefined);
    }, [page, visible, selected, selectedId]);
    useLayoutEffect(() => {
        if (selected) {
            back.current?.focus({ preventScroll: true });
        } else if (!selected && anchor.current && scroll.current) {
            const { button, top } = anchor.current;
            anchor.current = null;
            scroll.current.scrollTop = top;
            const target = button.isConnected ? button : header.current?.querySelector("input");
            target?.focus({ preventScroll: true });
        }
    }, [selected]);
    useEffect(() => {
        if (selected || input.trim() === query) return;
        const timer = setTimeout(() => {
            setDenied(false);
            setQuery(input.trim());
            setPage(undefined);
            setCursor("");
            setError("");
            setLoadingMore(false);
            if (scroll.current) scroll.current.scrollTop = 0;
        }, 250);
        return () => clearTimeout(timer);
    }, [input, query, selected]);
    useLayoutEffect(() => {
        if (denied) return;
        const ctl = new AbortController();
        const interrupted = new Set<string>();
        pendingRevocations.current = interrupted;
        setError("");
        const params = new URLSearchParams();
        if (query) params.set("q", query);
        if (cursor) params.set("cursor", cursor);
        api<GalleryPage>("/api/ai/images?" + params, { signal: ctl.signal })
            .then((next) => {
                if (ctl.signal.aborted) return;
                if (interrupted.size) {
                    next.items = next.items.filter(item => revoked(item, revokedImageIds) || !revoked(item, interrupted));
                }
                if (revokedImageIds?.size && !pick) {
                    const items: GalleryEntry[] = next.items;
                    for (const [index, item] of items.entries()) {
                        if (revoked(item, revokedImageIds)) items[index] = { ...item, [galleryGrant]: revokedImageIds };
                    }
                }
                if (cursor && more.current && document.activeElement === more.current)
                    pendingFocus.current = next.items[0]?.imageId ?? null;
                setPage(last => cursor && last
                    ? { ...next, items: last.items.concat(next.items) }
                    : next);
            })
            .catch((e) => {
                if (ctl.signal.aborted) return;
                if (inaccessible(e)) setPage(undefined);
                setError(inaccessible(e) ? "图库暂不可用" : e.message || "图片加载失败");
            })
            .finally(() => {
                if (!ctl.signal.aborted) {
                    pendingRevocations.current = null;
                    setLoadingMore(false);
                }
            });
        return () => {
            pendingRevocations.current = null;
            ctl.abort();
        };
    }, [query, cursor, version, denied]);
    useLayoutEffect(() => {
        const id = pendingFocus.current;
        pendingFocus.current = null;
        if (!id || selected || !scroll.current) return;
        const tile = scroll.current.querySelector<HTMLButtonElement>(`[data-ask-gallery-image=${JSON.stringify(id)}]`);
        (tile ?? more.current ?? header.current?.querySelector("input"))?.focus();
    }, [visible, selected]);
    const next = visible?.next;
    useEffect(() => {
        const button = more.current;
        if (!button || selected || !next || error || loadingMore || typeof IntersectionObserver === "undefined") return;
        const observer = new IntersectionObserver(([entry]) => {
            if (entry.isIntersecting && button.isConnected) button.click();
        }, { root: scroll.current });
        observer.observe(button);
        return () => observer.disconnect();
    }, [next, selected, error, loadingMore]);
    return <>
        <div className="image-gallery" data-ask-gallery={view} hidden={!!selected}>
            <header className="image-gallery__header" ref={header}>
                {!selected && (title ?? <h2>图库</h2>)}
                <span className="image-studio-meta">{visible && (revokedImageIds?.size
                    ? `已显示 ${visible.items.length} 张`
                    : `${visible.total} 张 · ${storage(visible.bytes)}`)}</span>
                <SearchField data-ask-field="gallery-search" wrapperClassName="image-gallery__search"
                    value={input} maxLength={200} onValueChange={setInput} clearLabel="清空搜索"
                    placeholder="搜索提示词或对话标题" aria-label="搜索提示词或对话标题" />
                {!selected && close}
            </header>
            <div ref={scroll} className="image-gallery__scroll" data-ask-gallery-scroll="">
                {!visible && !error && <p role="status">加载中…</p>}
                {visible && !days.length && !next && <p role="status">{query ? "没有匹配的图片" : "图库暂无图片"}</p>}
                {days.map(({ date, items, offset }) => (
                    <section key={date.toDateString()}>
                        <h3 className="image-gallery__day" data-ask-gallery-day={date.toDateString()}>
                            {dayLabel(date, today)} <span className="image-studio-meta">{items.length} 张</span>
                        </h3>
                        <div className="image-gallery__wall">
                            {items.map((item, index) => (
                                <ImageButton key={item.imageId} id={item.imageId} caption={item.prompt} view={view}
                                    ordinal={offset + index + 1} label={item.prompt.slice(0, 80) + "，第 " + (offset + index + 1) + " 张"}
                                    onOpen={button => {
                                        if (pick) return pick(item);
                                        anchor.current = { button, top: scroll.current!.scrollTop };
                                        setSelectedId(item.imageId);
                                    }} />
                            ))}
                        </div>
                    </section>
                ))}
                {error && <p role="alert">{error}</p>}
                {!visible && error && <Button onClick={() => { setDenied(false); setCursor(""); setVersion(v => v + 1); }}>重试</Button>}
                {next && <Button ref={more} data-ask-action="gallery-more" focusableWhenDisabled disabled={loadingMore}
                    onClick={() => {
                        setLoadingMore(true);
                        setCursor(next);
                        setVersion(v => v + 1);
                    }}>{loadingMore ? "加载中…" : error ? "重试加载更多" : "加载更多"}</Button>}
            </div>
        </div>
        {selected && <div className="image-gallery__detail" onKeyDown={e => {
            if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing || !e.currentTarget.contains(e.target as Node)) return;
            e.preventDefault();
            setSelectedId(undefined);
        }}>
            {title && <div className="sr-only">{title}</div>}
            <div className="image-studio-tools">
                <Button ref={back} data-ask-action="image-back" onClick={() => setSelectedId(undefined)}>返回图库</Button>
                {close}
            </div>
            <ImageDetail part={selected} origin={selected} actions={actions} revokedImageIds={revokedImageIds}
                onDenied={() => {
                    setDenied(true);
                    setSelectedId(undefined);
                    setPage(undefined);
                    setCursor("");
                    setLoadingMore(false);
                    setError("图片已不可用，请重新加载图库。");
                }}
                removed={() => {
                    setSelectedId(undefined);
                    setPage(undefined);
                    setCursor("");
                    setLoadingMore(false);
                    setVersion(v => v + 1);
                }} />
        </div>}
    </>;
}
