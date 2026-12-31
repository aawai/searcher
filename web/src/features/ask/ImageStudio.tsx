import { Checkbox } from "../../components/ui/checkbox.tsx";
import type { SourceVersion } from "@shared/ai/sources.ts";
import { useAiSubmission } from "../../lib/use-ai-submission.ts";
import { useEffect, useRef, useState } from "react";
import type { AiConversationDto } from "@shared/ai/types.ts";
import type {
    ImageRequest,
    ImageProposalPart,
    ImageResultPart,
    ImageTarget,
} from "@shared/ai/image-studio.ts";
import { attemptUsage } from "./usage-display.ts";
import { isTaskActive, type TaskSnapshot } from "@shared/ai/tasks.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogClose,
} from "../../components/ui/dialog.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../../components/ui/select.tsx";
import { api, ApiError, json } from "../../lib/api.ts";
import { createRandomId } from "../../lib/random-id.ts";
import { ImageDetail, ImageGallery } from "./ImageGallery.tsx";
import { ImageSave } from "./ImageSave.tsx";
import { useAiAccess } from "./ai-access.tsx";
import { subscribeAiCapabilitiesChanged } from "../omnibox/useAiModels.ts";
import {
    imageUrl,
    referenceUrl,
    type ImageDraft,
    type ImageActions,
} from "./image-ui.ts";
import "./image-studio.css";

interface StudioProps {
    entry?: "generate" | "edit";
    conversation: AiConversationDto | null;
    spaceId?: string | null;
    historyEnabled: boolean;
    onOpen: (conversationId: string, messageId: string) => void;
    initialPrompt?: string;
    autoOpen?: boolean;
    triggers?: "inline" | "none";
}
type Part = ImageResultPart | ImageProposalPart;
function targetLabel(target: ImageTarget) {
    const owner = target.scope === "system" ? "共享" : "个人";
    return `${owner} · ${target.providerName} · ${target.modelId}（${target.origin}）`;
}

const selectPart = "searcher:image-part";
const openStudioEvent = "searcher:image-studio-open";
export function openImageStudio(
    mode: "compose" | "gallery",
    options?: { edit?: boolean; prompt?: string },
) {
    window.dispatchEvent(
        new CustomEvent(openStudioEvent, { detail: { mode, ...options } }),
    );
}
function show(part: Part) {
    window.dispatchEvent(new CustomEvent(selectPart, { detail: part }));
}
export function ImageMessage({ part }: { part: Part }) {
    const can = useAiAccess();
    const [dismissed, setDismissed] = useState(false);
    const [error, setError] = useState(false);
    if (part.type === "image-proposal")
        return dismissed ? (
            <p>已拒绝图片建议，未发送。</p>
        ) : (
            <div className="image-studio-panel">
                <p>
                    {part.edit ? "建议编辑图片" : "建议生成图片"} · {part.count}{" "}
                    张
                </p>
                <p>{part.prompt}</p>
                <div className="image-studio-tools">
                    {can("images", "send") && (
                        <Button
                            data-ask-action="image-review"
                            onClick={() => show(part)}
                        >
                            审阅并确认
                        </Button>
                    )}
                    <Button
                        variant="ghost"
                        data-ask-action="image-dismiss"
                        onClick={() => setDismissed(true)}
                    >
                        拒绝
                    </Button>
                </div>
            </div>
        );
    if (error)
        return (
            <p>
                图片已移除或加载失败。
                <Button onClick={() => setError(false)}>重新加载</Button>
            </p>
        );
    return (
        <Button
            className="image-studio-message"
            variant="content"
            onClick={() => show(part)}
        >
            <img
                src={imageUrl(part.imageId)}
                alt={part.prompt}
                loading="lazy"
                decoding="async"
                onError={() => setError(true)}
            />
            <span>
                第 {part.position} 张
                {part.requestedCount
                    ? " / 共请求 " + part.requestedCount + " 张"
                    : ""}{" "}
                · {part.modelId} · 查看或编辑
            </span>
        </Button>
    );
}
const titles = {
    compose: "生成图片",
    gallery: "图库",
    detail: "查看图片",
    save: "另存图片",
    saved: "已保存",
};
export function ImageStudio(props: StudioProps) {
    const can = useAiAccess();
    const canSend = can("images", "send");
    const [requestedMode, setMode] = useState<keyof typeof titles | null>(
        props.autoOpen ? "compose" : null,
    );
    const mode =
        requestedMode === "save" && !can("images", "write")
            ? "detail"
            : requestedMode;
    const [part, setPart] = useState<ImageResultPart>();
    const [draft, setDraft] = useState<ImageDraft>({
        prompt: props.initialPrompt ?? "",
        edit: false,
        count: 1,
    });
    const actions: ImageActions = {
        conversationId: props.conversation?.id ?? null,
        compose(next) {
            setDraft(next);
            setMode("compose");
        },
        save(item) {
            setPart(item);
            setMode("save");
        },
        open(id, message) {
            setMode(null);
            props.onOpen(id, message);
        },
    };
    useEffect(() => {
        function handle(e: Event) {
            const item = (e as CustomEvent<Part>).detail;
            if (item.type === "image-result") {
                setPart(item);
                setMode("detail");
            } else if (canSend) {
                setDraft(item);
                setMode("compose");
            }
        }
        function handleOpen(e: Event) {
            const detail = (
                e as CustomEvent<{
                    mode: "compose" | "gallery";
                    edit?: boolean;
                    prompt?: string;
                }>
            ).detail;
            if (detail.mode === "gallery") {
                setMode("gallery");
            } else if (canSend) {
                setDraft({
                    edit: detail.edit ?? false,
                    prompt: detail.prompt ?? props.initialPrompt ?? "",
                    count: 1,
                });
                setMode("compose");
            }
        }
        window.addEventListener(selectPart, handle);
        window.addEventListener(openStudioEvent, handleOpen);
        return () => {
            window.removeEventListener(selectPart, handle);
            window.removeEventListener(openStudioEvent, handleOpen);
        };
    }, [canSend, props.initialPrompt]);
    return (
        <>
            {props.triggers !== "none" && (
                <>
                    {canSend && (
                        <Button
                            variant={props.entry ? "default" : "ghost"}
                            data-ask-action="image-create"
                            onClick={() =>
                                actions.compose({
                                    edit: props.entry === "edit",
                                    prompt: props.initialPrompt ?? "",
                                    count: 1,
                                })
                            }
                        >
                            {props.entry === "edit" ? "编辑图片" : "生成图片"}
                        </Button>
                    )}
                    <Button
                        variant="ghost"
                        data-ask-action="image-gallery"
                        onClick={() => setMode("gallery")}
                    >
                        图库
                    </Button>
                </>
            )}
            <Dialog
                open={!!mode}
                onOpenChange={(open) => {
                    if (!open) setMode(null);
                }}
            >
                <DialogContent
                    size={mode === "gallery" ? "wide" : "lg"}
                    scrollable
                    className="image-studio"
                >
                    <DialogHeader className="image-studio-tools">
                        <DialogTitle>
                            {mode === "compose" && draft.edit
                                ? "编辑图片"
                                : mode
                                  ? titles[mode]
                                  : ""}
                        </DialogTitle>
                        <DialogClose>关闭</DialogClose>
                    </DialogHeader>
                    {mode === "compose" && (
                        <ImageForm {...props} draft={draft} actions={actions} />
                    )}
                    {mode === "gallery" && <ImageGallery actions={actions} />}
                    {mode === "detail" && part && (
                        <ImageDetail
                            part={part}
                            actions={actions}
                            removed={() => setMode(null)}
                        />
                    )}
                    {mode === "save" && part && (
                        <ImageSave part={part} done={() => setMode("saved")} />
                    )}
                    {mode === "saved" && <DialogClose>完成</DialogClose>}
                </DialogContent>
            </Dialog>
        </>
    );
}
function ImageForm({
    draft,
    actions,
    conversation,
    spaceId,
    historyEnabled,
}: StudioProps & { draft: ImageDraft; actions: ImageActions }) {
    const can = useAiAccess();
    const canSend = can("images", "send");
    const canUseSources = can("knowledge", "send");
    const [scope, setScope] = useState(() => ({
        conversationId: conversation?.id ?? null,
        spaceId: conversation
            ? (conversation.spaceId ?? null)
            : (spaceId ?? null),
        historyEnabled: conversation?.historyEnabled ?? historyEnabled,
        expectedRevision: conversation?.revision ?? 0,
        expectedBranchRevision: conversation?.branchRevision ?? 0,
        expectedActiveLeafMessageId: conversation?.activeLeafMessageId ?? null,
    }));
    const [prompt, setPrompt] = useState(draft.prompt);
    const [count, setCount] = useState(draft.count);
    const [editing, setEditing] = useState(draft.edit);
    const [source, setSource] = useState(draft.sourceId ?? null);
    const [pick, setPick] = useState(false);
    const [model, setModel] = useState(draft.modelPk ?? "");
    const [size, setSize] = useState(draft.size ?? "");
    const [targets, setTargets] = useState<ImageTarget[]>();
    const [sources, setSources] = useState<SourceVersion[]>([]);
    const [references, setReferences] = useState<
        { id: string; position: number | null }[]
    >([]);
    const [file, setFile] = useState<File>();
    const [preview, setPreview] = useState("");
    const [task, setTask] = useState<TaskSnapshot>();
    const [error, setError] = useState("");
    const [sending, setSending] = useState(false);
    const key = useRef({ fingerprint: "", key: "" });
    const uploaded = useRef<
        | {
              file: File;
              conversationId: string;
              sourceId: string;
          }
        | undefined
    >(undefined);
    const [refresh, setRefresh] = useState(0);
    useEffect(() => subscribeAiCapabilitiesChanged(() => setRefresh((n) => n + 1)), []);
    useEffect(() => {
        if (!canSend) return;
        const ctl = new AbortController();
        const param = scope.spaceId
            ? "&spaceId=" + encodeURIComponent(scope.spaceId)
            : "";
        setError("");
        setTargets(undefined);
        api<ImageTarget[]>("/api/ai/images/targets?edit=" + editing + param, {
            signal: ctl.signal,
        })
            .then((result) => {
                if (!ctl.signal.aborted) setTargets(result);
            })
            .catch((e) => {
                if (!ctl.signal.aborted) setError(e.message);
            });
        if (editing && canUseSources)
            api<SourceVersion[]>("/api/ai/sources", { signal: ctl.signal })
                .then((items) => {
                    if (!ctl.signal.aborted)
                        setSources(
                            items.filter(
                                (item) =>
                                    item.kind === "image" &&
                                    item.available &&
                                    (!scope.spaceId ||
                                        scope.spaceId === item.spaceId),
                            ),
                        );
                })
                .catch((e) => {
                    if (!ctl.signal.aborted) setError(e.message);
                });
        if (editing && scope.conversationId)
            api<{ id: string; position: number | null }[]>(
                "/api/ai/images/references?conversationId=" +
                    encodeURIComponent(scope.conversationId),
                { signal: ctl.signal },
            )
                .then(setReferences)
                .catch((e) => {
                    if (!ctl.signal.aborted) setError(e.message);
                });
        return () => ctl.abort();
    }, [editing, scope, refresh, canSend, canUseSources]);
    useEffect(() => {
        if (!file) {
            setPreview("");
            return;
        }
        const url = URL.createObjectURL(file);
        setPreview(url);
        return () => URL.revokeObjectURL(url);
    }, [file]);
    function forgetTask() {
        uploaded.current = undefined;
        key.current = { fingerprint: "", key: "" };
        setTask(undefined);
        setPrompt("");
        setSource(null);
        setFile(undefined);
        setError("任务已到期或不可访问，请重新核对图片和提示词。");
    }
    useEffect(() => {
        if (!task) return;
        if (!isTaskActive(task.status)) {
            if (task.expiresAt === undefined) return;
            const timer = setTimeout(forgetTask, task.expiresAt - Date.now());
            return () => clearTimeout(timer);
        }
        const ctl = new AbortController();
        const timer = setTimeout(() => {
            api<TaskSnapshot>("/api/ai/tasks/" + task.taskId, {
                signal: ctl.signal,
            })
                .then((next) => {
                    if (ctl.signal.aborted) return;
                    if (next.expiresAt !== undefined && next.expiresAt <= Date.now()) forgetTask();
                    else setTask(next);
                })
                .catch((e) => {
                    if (ctl.signal.aborted) return;
                    if (e instanceof ApiError && [401, 403, 404].includes(e.code)) forgetTask();
                    else setError(e.message);
                });
        }, 800);
        return () => {
            clearTimeout(timer);
            ctl.abort();
        };
    }, [task, refresh]);
    const target = targets?.find(
        (t) =>
            t.edit === editing && (model ? t.modelPk === model : t.preferred),
    ) ?? (!model ? targets?.find((t) => t.edit === editing) : undefined);
    const blockedSource =
        editing && source?.startsWith("source:") && !canUseSources;
    const submissionSignal = useAiSubmission(canSend && !blockedSource);
    const proof = source ? referenceUrl(source, scope) : preview;
    const [loaded, setLoaded] = useState("");
    const [broken, setBroken] = useState("");
    const actualSize = target?.sizes.includes(size)
        ? size
        : (target?.sizes[0] ?? "");
    async function submit() {
        if (!canSend || blockedSource || !target || sending || task) return;
        setSending(true);
        setError("");
        const signal = submissionSignal();
        try {
            const payload: ImageRequest = {
                ...scope,
                prompt: prompt.trim(),
                edit: editing,
                count,
                size: actualSize,
                modelPk: target.modelPk,
                configurationId: target.configurationId,
                sourceId: editing ? (file ? "upload" : source) : null,
            };
            if (editing && file) {
                if (uploaded.current?.file !== file) {
                    const body = new FormData();
                    body.append("file", file);
                    body.append("confirmed", "true");
                    body.append("payload", JSON.stringify(payload));
                    uploaded.current = {
                        file,
                        ...(await api<{
                            sourceId: string;
                            conversationId: string;
                        }>("/api/ai/images/references", {
                            method: "POST",
                            signal,
                            body,
                        })),
                    };
                    if (signal.aborted) return;
                }
                payload.sourceId = uploaded.current.sourceId;
                payload.conversationId = uploaded.current.conversationId;
            }
            const fingerprint = JSON.stringify(payload);
            if (key.current.fingerprint !== fingerprint)
                key.current = { fingerprint, key: createRandomId() };
            const result = await api<TaskSnapshot>(
                "/api/ai/tasks",
                {
                    ...json("POST", {
                        requestKey: key.current.key,
                        kind: editing ? "image-editing" : "image-generation",
                        payload,
                    }),
                    signal,
                },
            );
            setTask(result);
        } catch (e) {
            setError(e instanceof Error ? e.message : "提交失败");
        } finally {
            setSending(false);
        }
    }
    const retry = async () => {
        if (!task) return;
        if (task.conversationId) {
            const { conversation: current } = await api<{
                conversation: AiConversationDto;
            }>("/api/ai/conversations/" + task.conversationId);
            if (
                (current.activeLeafMessageId !== task.resultId &&
                    current.activeLeafMessageId !==
                        scope.expectedActiveLeafMessageId) ||
                (current.revision !== undefined &&
                    current.revision !== scope.expectedRevision)
            )
                throw new Error("分支已变化，请返回原消息");
            setScope({
                ...scope,
                conversationId: current.id,
                expectedBranchRevision: current.branchRevision ?? 0,
                expectedActiveLeafMessageId:
                    current.activeLeafMessageId ?? null,
            });
        }
        key.current = { fingerprint: "", key: "" };
        setCount(1);
        setTask(undefined);
        setError("");
    };
    if (!canSend && !task) return <ImageGallery actions={actions} />;
    if (pick)
        return (
            <>
                <Button onClick={() => setPick(false)}>返回编辑</Button>
                <ImageGallery
                    actions={actions}
                    pick={(item) => {
                        setFile(undefined);
                        setSource(item.imageId);
                        setPick(false);
                    }}
                />
            </>
        );
    const progress = task?.progress as {
        failed?: number[];
        saved?: number;
    } | null;
    const active = task && isTaskActive(task.status);
    return (
        <div className="image-studio-panel">
            {!task ? (
                <fieldset className="image-studio-panel" disabled={sending}>
                    <label>
                        图片描述
                        <textarea
                            maxLength={4000}
                            rows={4}
                            value={prompt}
                            placeholder="描述画面或希望修改的部分"
                            onInput={(e) => setPrompt(e.currentTarget.value)}
                        />
                    </label>
                    <label className="image-studio-tools">
                        <Checkbox
                            checked={editing}
                            onCheckedChange={(next) => {
                                setEditing(next);
                                setModel("");
                                setTargets(undefined);
                            }}
                        />
                        使用参考图编辑整张图片
                    </label>
                    {editing && (
                        <>
                            <div className="image-studio-tools">
                                <Button onClick={() => setPick(true)}>
                                    从图库选择
                                </Button>
                                <label>
                                    本地图片
                                    <input
                                        type="file"
                                        key={source}
                                        accept="image/png,image/jpeg,image/webp"
                                        onChange={(e) => {
                                            setFile(e.target.files?.[0]);
                                            setSource(null);
                                        }}
                                    />
                                </label>
                            </div>
                            {canUseSources && !!sources.length && (
                                <div className="flex flex-col gap-1">
                                    <span className="text-sm font-medium">空间参考图</span>
                                    <Select
                                        items={[
                                            { value: "__none__", label: "请选择参考图" },
                                            ...sources.map((item) => ({
                                                value: [
                                                    "source",
                                                    item.spaceId,
                                                    item.sourceId,
                                                    item.versionId,
                                                    item.revision,
                                                ].join(":"),
                                                label: `${item.title} · 第 ${item.version} 版`,
                                            })),
                                        ]}
                                        value={source?.startsWith("source:") ? source : "__none__"}
                                        onValueChange={(value) => {
                                            setFile(undefined);
                                            setSource(value && value !== "__none__" ? value : null);
                                        }}
                                    >
                                        <SelectTrigger aria-label="空间参考图"><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="__none__">请选择参考图</SelectItem>
                                            {sources.map((item) => {
                                                const value = [
                                                    "source",
                                                    item.spaceId,
                                                    item.sourceId,
                                                    item.versionId,
                                                    item.revision,
                                                ].join(":");
                                                return (
                                                    <SelectItem key={item.sourceId} value={value}>
                                                        {`${item.title} · 第 ${item.version} 版`}
                                                    </SelectItem>
                                                );
                                            })}
                                        </SelectContent>
                                    </Select>
                                </div>
                            )}
                            {!!references.length && (
                                <details>
                                    <summary>选择对话图片</summary>
                                    <div className="image-studio-grid">
                                        {references.map((r, index) => (
                                            <Button
                                                key={r.id}
                                                variant="content"
                                                onClick={() => {
                                                    setFile(undefined);
                                                    setSource(r.id);
                                                }}
                                            >
                                                <img
                                                    loading="lazy"
                                                    src={referenceUrl(
                                                        r.id,
                                                        scope,
                                                    )}
                                                    alt={
                                                        r.position
                                                            ? "原消息第 " +
                                                              r.position +
                                                              " 张"
                                                            : "附件 " +
                                                              (index + 1)
                                                    }
                                                />
                                            </Button>
                                        ))}
                                    </div>
                                </details>
                            )}
                            {(source || preview) && (
                                <img
                                    className="image-studio-proof"
                                    key={proof}
                                    src={proof}
                                    onLoad={() => {
                                        setLoaded(proof);
                                        setBroken("");
                                    }}
                                    onError={() => {
                                        setBroken(proof);
                                        setLoaded("");
                                    }}
                                    alt="将发送的参考图"
                                />
                            )}
                            <p>
                                {proof && broken === proof
                                    ? "参考图不可用，请重新选择。"
                                    : ""}
                                仅发送所选原图。整图编辑也可能改变其他区域。
                                {file ? "本地文件会作为对话附件保存。" : ""}
                            </p>
                        </>
                    )}
                    {targets?.length === 0 ? (
                        <p>
                            没有可用的{editing ? "图片编辑" : "图片生成"}
                            模型，请先在 AI 设置中配置。
                        </p>
                    ) : targets ? (
                        <div className="image-studio-fields">
                            <div className="flex flex-col gap-1">
                                <span className="text-sm font-medium">模型</span>
                                <Select
                                    items={targets.map((t) => ({
                                        value: t.modelPk,
                                        label: targetLabel(t),
                                    }))}
                                    value={target?.modelPk ?? ""}
                                    onValueChange={(value) => { if (value) setModel(value); }}
                                >
                                    <SelectTrigger data-ask-field="image-model" aria-label="服务商与模型"><SelectValue placeholder="请选择模型" /></SelectTrigger>
                                    <SelectContent>
                                        {targets.map((t) => (
                                            <SelectItem value={t.modelPk} key={t.modelPk}>
                                                {targetLabel(t)}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </div>
                            {target && (
                                <div className="flex flex-col gap-1">
                                    <span className="text-sm font-medium">尺寸比例</span>
                                    <Select
                                        items={target.sizes.map((s) => ({ value: s, label: s }))}
                                        value={actualSize}
                                        onValueChange={(value) => { if (value) setSize(value); }}
                                    >
                                        <SelectTrigger aria-label="尺寸或比例"><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                            {target.sizes.map((s) => (
                                                <SelectItem key={s} value={s}>{s}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>
                            )}
                            <div className="flex flex-col gap-1">
                                <span className="text-sm font-medium">张数</span>
                                <Select
                                    items={[1, 2, 3, 4].map((n) => ({ value: String(n), label: `${n} 张` }))}
                                    value={String(count)}
                                    onValueChange={(value) => { if (value) setCount(Number(value)); }}
                                >
                                    <SelectTrigger aria-label="张数"><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                        {[1, 2, 3, 4].map((n) => (
                                            <SelectItem key={n} value={String(n)}>{`${n} 张`}</SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </div>
                        </div>
                    ) : (
                        !error && <p>读取模型中…</p>
                    )}
                    {target && (
                        <p className="text-xs text-[var(--muted)]">
                            目标：{targetLabel(target)}
                            {editing ? "（发送描述与所选原图）" : "（仅发送图片描述）"}
                        </p>
                    )}
                    <Button
                        variant="default"
                        data-ask-action="image-submit"
                        onClick={submit}
                        disabled={
                            blockedSource ||
                            !target ||
                            !prompt.trim() ||
                            sending ||
                            (editing &&
                                (!proof ||
                                    loaded !== proof ||
                                    (!file && !source))) ||
                            (!!file && editing && file.size > 8 * 1024 * 1024)
                        }
                    >
                        {editing ? "编辑" : "生成"} {count} 张
                    </Button>
                    {editing && file && file.size > 8 * 1024 * 1024 && (
                        <p role="alert">图片不能超过 8 MB</p>
                    )}
                </fieldset>
            ) : (
                <>
                    <p role="status">
                        {active
                            ? "处理中"
                            : task.status === "succeeded"
                              ? "生成完成"
                              : task.status === "cancelled"
                                ? "已取消"
                                : (task.reason ?? "未完成")}{" "}
                        · 已保存 {progress?.saved ?? 0}/{count} 张
                    </p>
                    {(task.status === "unknown" || task.attempts.some((a) => a.status === "unknown")) && (
                        <p>结果未知，可能已执行，请勿重复提交。</p>
                    )}
                    {task.attempts.map((attempt) => (
                        <p key={attempt.attemptId}>{attemptUsage(attempt)}</p>
                    ))}
                    {active && (
                        <Button
                            disabled={task.status === "cancel_requested"}
                            onClick={() =>
                                api<TaskSnapshot>(
                                    "/api/ai/tasks/" + task.taskId + "/cancel",
                                    { method: "POST" },
                                )
                                    .then(setTask)
                                    .catch((e) => setError(e.message))
                            }
                        >
                            停止生成
                        </Button>
                    )}
                    {task.conversationId && progress?.saved ? (
                        <Button
                            variant="default"
                            data-ask-action="image-result"
                            onClick={() =>
                                actions.open(task.conversationId!, task.taskId)
                            }
                        >
                            查看已保存图片
                        </Button>
                    ) : null}
                    {canSend &&
                        !active &&
                        task.status !== "unknown" &&
                        !task.attempts.some((a) => a.status === "unknown") &&
                        progress?.failed?.map((position) => (
                            <Button
                                key={position}
                                onClick={() =>
                                    retry().catch((e) => setError(e.message))
                                }
                            >
                                重新确认第 {position} 张
                            </Button>
                        ))}

                </>
            )}
            {error && (
                <p role="alert">
                    {error}{" "}
                    <Button
                        variant="link"
                        onClick={() => setRefresh((v) => v + 1)}
                    >
                        刷新
                    </Button>
                </p>
            )}
        </div>
    );
}
