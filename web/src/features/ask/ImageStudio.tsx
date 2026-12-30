import { Checkbox } from "../../components/ui/checkbox.tsx";
import type { SourceVersion } from "@shared/ai/sources.ts";
import { useAiSubmission } from "../../lib/use-ai-submission.ts";
import { AccountContext } from "../../app/confirmed-account.tsx";
import {
    useCallback,
    useContext,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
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
import { api, ApiError, json } from "../../lib/api.ts";
import { createRandomId } from "../../lib/random-id.ts";
import { ImageDetail, ImageGallery } from "./ImageGallery.tsx";
import { ImageSave } from "./ImageSave.tsx";
import { useAiAccess, useAiPolicy, useAiScope } from "./ai-access.tsx";
import { AiCostSummary } from "../../app/AiCostDialog.tsx";
import type { Pending } from "../../lib/ai-confirmation.ts";
import { useEscapeLayer } from "../../components/ui/escape-layer-stack.tsx";
import { useWindowSurface } from "../../components/ui/window-surface.tsx";
import { subscribeAiCapabilitiesChanged } from "../omnibox/useAiModels.ts";
import {
    imageUrl,
    referenceUrl,
    reusable,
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
    inline?: boolean;
    sideThread?: boolean;
    command?: { id: string; kind: "generate" | "gallery"; prompt?: string };
    onManageModels?: () => void;
    onSurfaceChange?: (
        surface: "inline" | "generate" | "edit" | undefined,
    ) => void;
    onReturn?: () => void;
    imageDraft?: React.RefObject<boolean>;
}
type StudioDraft = ImageDraft & { proposalId?: string };
type ImageIntent =
    | ImageResultPart
    | StudioDraft
    | "gallery"
    | { type: "dismiss"; proposalId: string };
const selectPart = "searcher:image-part";
function show(part: ImageIntent) {
    window.dispatchEvent(new CustomEvent(selectPart, { detail: part }));
}
export function ImageMessage(
    props:
        | { part: ImageResultPart; proposalId?: never }
        | { part: ImageProposalPart; proposalId: string },
) {
    const can = useAiAccess();
    const [dismissed, setDismissed] = useState(false);
    const [error, setError] = useState(false);
    if (props.proposalId !== undefined) {
        const { part, proposalId } = props;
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
                            onClick={() => show({ ...part, proposalId })}
                        >
                            查看并修改
                        </Button>
                    )}
                    <Button
                        variant="ghost"
                        data-ask-action="image-dismiss"
                        onClick={() => {
                            setDismissed(true);
                            show({ type: "dismiss", proposalId });
                        }}
                    >
                        拒绝
                    </Button>
                </div>
            </div>
        );
    }
    const { part } = props;
    if (error)
        return (
            <p>
                图片已移除或加载失败。
                <Button onClick={() => setError(false)}>重新加载</Button>
            </p>
        );
    return (
        <div className="image-studio-result">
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
                    · {part.modelId} · 查看详情
                </span>
            </Button>
            <div className="image-studio-tools">
                {can("images", "send") && (
                    <Button
                        size="sm"
                        data-ask-action="image-edit"
                        aria-label={`修改第 ${part.position} 张图片`}
                        onClick={() =>
                            show({
                                edit: true,
                                sourceId: part.imageId,
                                sourceLabel: `第 ${part.position} 张`,
                                prompt: "",
                                count: 1,
                            })
                        }
                    >
                        修改这张
                    </Button>
                )}
                {can("images", "send") && (
                    <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`重新生成第 ${part.position} 张图片`}
                        onClick={() => show(reusable(part))}
                    >
                        重新生成这张
                    </Button>
                )}
                <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => show("gallery")}
                >
                    打开图库
                </Button>
            </div>
        </div>
    );
}
const titles = {
    blocked: "请返回主线",
    gallery: "图库",
    detail: "查看图片",
    save: "另存图片",
    saved: "已保存",
};
export function ImageStudio(props: StudioProps) {
    const can = useAiAccess();
    const canSend = can("images", "send");
    const [requestedMode, setMode] = useState<
        keyof typeof titles | StudioDraft | null
    >(props.autoOpen && props.sideThread ? "blocked" : null);
    const mode =
        requestedMode === "save" && !can("images", "write")
            ? "detail"
            : requestedMode;
    const [part, setPart] = useState<ImageResultPart>();
    const accountScope = useAiScope();
    const [generation, setGeneration] = useState(0);
    const promptField = useRef<HTMLTextAreaElement>(null);
    const trigger = useRef<HTMLElement | null>(null);
    const restoreAfterClose = useRef(false);
    const standalone = useRef<HTMLButtonElement | null>(null);
    const handled = useRef<string | undefined>(undefined);
    const { command, inline, entry, initialPrompt } = props;
    const [draft, setDraft] = useState<StudioDraft | null>(
        props.autoOpen && !props.sideThread
            ? {
                  prompt: initialPrompt ?? "",
                  edit: entry === "edit",
                  count: 1,
              }
            : null,
    );
    // A catalog refresh may add or remove the last chat model. Keep the
    // mounted image form (including local files) until this card is closed.
    const { onSurfaceChange } = props;
    const editingCard = !!draft;
    useLayoutEffect(() => {
        if (!editingCard || !onSurfaceChange) return;
        onSurfaceChange(inline ? "inline" : (entry ?? "generate"));
        return () => onSurfaceChange(undefined);
    }, [editingCard, entry, inline, onSurfaceChange]);
    const localDraft = useRef(false);
    const hasDraft = props.imageDraft ?? localDraft;
    const closeCard = useCallback(() => {
        restoreAfterClose.current = true;
        setDraft(null);
    }, []);
    const compose = useCallback(
        (next: StudioDraft, replace = false) => {
            if (props.sideThread) {
                setMode("blocked");
                return;
            }
            if (!canSend) return;
            if (hasDraft.current && !replace) {
                setMode(next);
                return;
            }
            setDraft(next);
            setGeneration((n) => n + 1);
            setMode(null);
        },
        [canSend, props.sideThread],
    );
    const actions: ImageActions = {
        conversationId: props.conversation?.id ?? null,
        compose,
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
        if (!command || handled.current === command.id) return;
        handled.current = command.id;
        if (command.kind === "gallery") setMode("gallery");
        else {
            // A command can run while the tools popover is still closing. Its
            // transient button is not the place to continue typing afterwards.
            if (!draft) trigger.current = null;
            compose({
                prompt: command.prompt ?? initialPrompt ?? "",
                edit: entry === "edit",
                count: 1,
            });
        }
    }, [command, initialPrompt, entry, compose, draft]);
    useEffect(() => {
        function handle(e: Event) {
            const item = (e as CustomEvent<ImageIntent>).detail;
            if (
                item !== "gallery" &&
                "type" in item &&
                item.type === "dismiss"
            ) {
                if (draft?.proposalId === item.proposalId) closeCard();
                return;
            }
            if (item === "gallery") setMode("gallery");
            else if ("type" in item && item.type === "image-result") {
                setPart(item);
                setMode("detail");
            } else {
                if (!draft && document.activeElement instanceof HTMLElement)
                    trigger.current = document.activeElement;
                compose(item);
            }
        }
        window.addEventListener(selectPart, handle);
        return () => window.removeEventListener(selectPart, handle);
    }, [compose, draft, closeCard]);
    // The text composer is display:none for the lifetime of an inline card.
    // Restore focus only after React has removed it, never on a timer from an old draft.
    useLayoutEffect(() => {
        if (editingCard || !restoreAfterClose.current) return;
        restoreAfterClose.current = false;
        const previous = trigger.current;
        trigger.current = null;
        if (previous?.isConnected && previous !== document.body) {
            previous.focus();
            if (document.activeElement === previous) return;
        }
        if (standalone.current) standalone.current.focus();
        else props.onReturn?.();
    }, [editingCard, props.onReturn]);
    return (
        <>
            {draft ? (
                <ImageForm
                    key={accountScope + ":" + generation}
                    {...props}
                    draft={draft}
                    actions={actions}
                    promptField={promptField}
                    hasDraft={hasDraft}
                    covered={!!mode}
                    close={closeCard}
                />
            ) : (
                !inline && (
                    <div className="image-studio-tools">
                        {canSend && (
                            <Button
                                variant={entry ? "default" : "ghost"}
                                ref={standalone}
                                data-ask-action="image-create"
                                onClick={() =>
                                    actions.compose({
                                        edit: entry === "edit",
                                        prompt: initialPrompt ?? "",
                                        count: 1,
                                    })
                                }
                            >
                                {entry === "edit" ? "编辑图片" : "生成图片"}
                            </Button>
                        )}
                        <Button
                            variant="ghost"
                            data-ask-action="image-gallery"
                            onClick={() => setMode("gallery")}
                        >
                            图库
                        </Button>
                    </div>
                )
            )}
            <Dialog
                open={!!mode}
                onOpenChange={(open) => {
                    if (!open) setMode(null);
                }}
            >
                <DialogContent
                    size={mode === "gallery" ? "wide" : "lg"}
                    finalFocus={draft ? promptField : undefined}
                    scrollable
                    className="image-studio"
                >
                    <DialogHeader className="image-studio-tools">
                        <DialogTitle>
                            {mode
                                ? typeof mode === "string"
                                    ? titles[mode]
                                    : "替换图片草稿？"
                                : ""}
                        </DialogTitle>
                        <DialogClose>
                            {mode && typeof mode === "object"
                                ? "保留原稿"
                                : "关闭"}
                        </DialogClose>
                    </DialogHeader>
                    {mode === "blocked" && (
                        <p>
                            单独讨论暂不支持生成或编辑图片，请返回主线后再试。
                        </p>
                    )}
                    {mode && typeof mode === "object" && (
                        <>
                            <p>
                                当前未提交的描述、参考图和参数将被替换。新内容不会自动发送。
                            </p>
                            <Button
                                data-agent-confirm="替换未提交的图片草稿"
                                onClick={() => compose(mode, true)}
                            >
                                替换草稿
                            </Button>
                        </>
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
    promptField,
    hasDraft,
    covered,
    sideThread,
    actions,
    conversation,
    spaceId,
    historyEnabled,
    onManageModels,
    close,
}: StudioProps & {
    draft: ImageDraft;
    promptField: React.RefObject<HTMLTextAreaElement | null>;
    hasDraft: React.RefObject<boolean>;
    covered: boolean;
    actions: ImageActions;
    close: () => void;
}) {
    const { can, refresh: refreshPolicy } = useAiPolicy();
    const owner = useContext(AccountContext)?.owner;
    const canSend = !sideThread && can("images", "send");
    const canUseSources = can("knowledge", "send");
    const initialConversation = useRef(conversation?.id);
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
    const [pending, setPending] = useState<Pending | null>(null);
    const dirty =
        !task &&
        !!(
            prompt.trim() ||
            file ||
            source ||
            model ||
            size ||
            count !== 1 ||
            editing !== draft.edit
        );
    useLayoutEffect(() => {
        hasDraft.current = dirty;
        return () => {
            hasDraft.current = false;
        };
    }, [dirty, hasDraft]);
    const submitting = useRef(false);
    const review = useRef<HTMLDivElement>(null);
    const foreground = useWindowSurface()?.active ?? true;
    useLayoutEffect(() => {
        if (covered || !foreground) return;
        if (pending) review.current?.focus();
        else if (!pick && !task && !sending) promptField.current?.focus();
    }, [covered, foreground, pick, pending, task, sending, promptField]);
    useEscapeLayer(foreground && !covered, () => {
        if (pending) pending.decide(false);
        else if (pick) setPick(false);
        else close();
    });
    const key = useRef({ fingerprint: "", key: "" });
    const uploaded = useRef<
        | {
              file: File;
              conversationId: string;
              sourceId: string;
          }
        | undefined
    >(undefined);
    useLayoutEffect(() => {
        if (
            conversation ||
            initialConversation.current ||
            task ||
            scope.conversationId ||
            scope.historyEnabled === historyEnabled
        )
            return;
        uploaded.current = undefined;
        key.current = { fingerprint: "", key: "" };
        setScope({ ...scope, historyEnabled, spaceId: spaceId ?? null });
    }, [conversation, historyEnabled, scope, spaceId, task]);
    const [refresh, setRefresh] = useState(0);
    useEffect(
        () => subscribeAiCapabilitiesChanged(() => setRefresh((n) => n + 1)),
        [],
    );
    useEffect(() => {
        if (!canSend) return;
        const ctl = new AbortController();
        const param = scope.spaceId
            ? "&spaceId=" + encodeURIComponent(scope.spaceId)
            : "";
        setError("");
        setTargets(undefined);
        setSources([]);
        setReferences([]);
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
                .then((items) => {
                    if (!ctl.signal.aborted) setReferences(items);
                })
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
                    if (
                        next.expiresAt !== undefined &&
                        next.expiresAt <= Date.now()
                    )
                        forgetTask();
                    else setTask(next);
                })
                .catch((e) => {
                    if (ctl.signal.aborted) return;
                    if (
                        e instanceof ApiError &&
                        [401, 403, 404].includes(e.code)
                    )
                        forgetTask();
                    else setError(e.message);
                });
        }, 800);
        return () => {
            clearTimeout(timer);
            ctl.abort();
        };
    }, [task, refresh]);
    const only = targets?.length === 1 ? targets[0] : undefined;
    const invalidDefault = targets?.some((item) => item.invalidDefault);
    const target = targets?.find(
        (t) =>
            t.edit === editing &&
            (model
                ? t.modelPk === model
                : !invalidDefault && (t.preferred || t === only)),
    );
    const blockedSource =
        editing && source?.startsWith("source:") && !canUseSources;
    const scopeChanged =
        conversation?.id !== initialConversation.current ||
        (conversation ? (conversation.spaceId ?? null) : (spaceId ?? null)) !==
            scope.spaceId ||
        (conversation?.historyEnabled ?? historyEnabled) !==
            scope.historyEnabled ||
        (!!conversation &&
            ((conversation.revision ?? 0) !== scope.expectedRevision ||
                (conversation.branchRevision ?? 0) !==
                    scope.expectedBranchRevision ||
                (conversation.activeLeafMessageId ?? null) !==
                    scope.expectedActiveLeafMessageId));
    const submissionSignal = useAiSubmission(
        !covered && canSend && !blockedSource && !scopeChanged
            ? refresh + ":" + target?.configurationId
            : false,
    );
    const proof = source ? referenceUrl(source, scope) : preview;
    const [loaded, setLoaded] = useState("");
    const [broken, setBroken] = useState("");
    const actualSize = target?.sizes.includes(size)
        ? size
        : (target?.sizes[0] ?? "");
    async function submit() {
        if (
            covered ||
            !canSend ||
            blockedSource ||
            scopeChanged ||
            !target ||
            submitting.current ||
            task
        )
            return;
        submitting.current = true;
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
                    const binding = await api<{
                        sourceId: string;
                        conversationId: string;
                    }>("/api/ai/images/references", {
                        method: "POST",
                        expectedUserId: owner,
                        signal,
                        body,
                    });
                    if (signal.aborted) return;
                    uploaded.current = { file, ...binding };
                }
                payload.sourceId = uploaded.current.sourceId;
                payload.conversationId = uploaded.current.conversationId;
            }
            const fingerprint = JSON.stringify(payload);
            if (key.current.fingerprint !== fingerprint)
                key.current = { fingerprint, key: createRandomId() };
            const result = await api<TaskSnapshot>("/api/ai/tasks", {
                ...json("POST", {
                    requestKey: key.current.key,
                    kind: editing ? "image-editing" : "image-generation",
                    payload,
                }),
                signal,
                presentAiConfirmation: setPending,
                verifyAiPermission: async () => {
                    const next = await refreshPolicy();
                    return (
                        next.state === "ready" &&
                        next.policy.images === "send" &&
                        (!payload.sourceId?.startsWith("source:") ||
                            next.policy.knowledge === "send")
                    );
                },
            });
            if (!signal.aborted) setTask(result);
        } catch (e) {
            if (signal.aborted) setError("发送条件已变化，请重新核对。");
            else if (!(e instanceof ApiError && e.code === 428 && !e.data))
                setError(e instanceof Error ? e.message : "提交失败");
        } finally {
            submitting.current = false;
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
    const progress = task?.progress as {
        failed?: number[];
        saved?: number;
    } | null;
    const active = task && isTaskActive(task.status);
    return (
        <section
            className="image-studio image-studio-card image-studio-panel"
            aria-label={editing ? "编辑图片" : "生成图片"}
        >
            <div className="image-studio-tools">
                <strong>{editing ? "编辑图片" : "生成图片"}</strong>
                <Button variant="ghost" onClick={close}>
                    关闭
                </Button>
            </div>
            {sideThread && !task ? (
                <p role="status">
                    单独讨论暂不支持生成或编辑图片，请返回主线后再试。
                </p>
            ) : !canSend && !task ? (
                <p role="status">
                    当前账户不能发送图片请求。你仍可从图库查看已保存的图片。
                </p>
            ) : pick ? (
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
            ) : !task ? (
                <fieldset
                    className="image-studio-panel"
                    disabled={sending && !pending}
                    onChangeCapture={() => pending?.decide(false)}
                    onInputCapture={() => pending?.decide(false)}
                >
                    <label>
                        图片描述
                        <textarea
                            maxLength={4000}
                            ref={promptField}
                            rows={2}
                            value={prompt}
                            placeholder="描述画面或希望修改的部分"
                            onInput={(e) => setPrompt(e.currentTarget.value)}
                        />
                    </label>
                    <label className="image-studio-tools">
                        <Checkbox
                            checked={editing}
                            onCheckedChange={(next) => {
                                pending?.decide(false);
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
                                <Button
                                    onClick={() => {
                                        pending?.decide(false);
                                        setPick(true);
                                    }}
                                >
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
                                <label>
                                    空间参考图
                                    <select
                                        value={
                                            source?.startsWith("source:")
                                                ? source
                                                : ""
                                        }
                                        onChange={(e) => {
                                            setFile(undefined);
                                            setSource(e.target.value || null);
                                        }}
                                    >
                                        <option value="">请选择参考图</option>
                                        {sources.map((item) => (
                                            <option
                                                key={item.sourceId}
                                                value={[
                                                    "source",
                                                    item.spaceId,
                                                    item.sourceId,
                                                    item.versionId,
                                                    item.revision,
                                                ].join(":")}
                                            >
                                                {item.title} · 第 {item.version}{" "}
                                                版
                                            </option>
                                        ))}
                                    </select>
                                </label>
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
                                                    pending?.decide(false);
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
                                {source === draft.sourceId &&
                                    draft.sourceLabel &&
                                    `已选原图：${draft.sourceLabel}。`}
                                仅发送所选原图。整图编辑也可能改变其他区域。
                                {file ? "本地文件会作为对话附件保存。" : ""}
                            </p>
                        </>
                    )}
                    {targets?.length === 0 ? (
                        <p>
                            没有可用的{editing ? "图片编辑" : "图片生成"}
                            模型。
                            {editing
                                ? "原图会保留，不会改用文生图。"
                                : "请先在 AI 设置中配置。"}
                        </p>
                    ) : targets ? (
                        <div className="image-studio-fields">
                            <label>
                                服务商与模型
                                <select
                                    value={target?.modelPk ?? ""}
                                    onChange={(e) => setModel(e.target.value)}
                                >
                                    <option value="" disabled>
                                        请选择模型
                                    </option>
                                    {targets.map((t) => (
                                        <option
                                            value={t.modelPk}
                                            key={t.modelPk}
                                        >
                                            {t.providerName} · {t.modelId}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            {target && (
                                <label>
                                    尺寸或比例
                                    <select
                                        value={actualSize}
                                        onChange={(e) =>
                                            setSize(e.target.value)
                                        }
                                    >
                                        {target.sizes.map((s) => (
                                            <option key={s}>{s}</option>
                                        ))}
                                    </select>
                                </label>
                            )}
                            <label>
                                张数
                                <select
                                    value={count}
                                    onChange={(e) =>
                                        setCount(Number(e.target.value))
                                    }
                                >
                                    {[1, 2, 3, 4].map((n) => (
                                        <option key={n}>{n}</option>
                                    ))}
                                </select>
                            </label>
                        </div>
                    ) : (
                        !error && <p>读取模型中…</p>
                    )}
                    {targets &&
                        targets.length > 0 &&
                        !target &&
                        (model || invalidDefault) && (
                            <p role="status">
                                {model ? "上次使用的模型" : "指定的默认模型"}
                                已不可用，请重新选择。
                            </p>
                        )}
                    {targets && onManageModels && (
                        <Button
                            variant="link"
                            data-ask-action="manage-image-models"
                            onClick={() => {
                                pending?.decide(false);
                                onManageModels();
                            }}
                        >
                            管理图片模型
                        </Button>
                    )}
                    {scopeChanged && (
                        <p role="alert">
                            对话或分支已变化，请返回原对话或重新打开图片编辑区。
                        </p>
                    )}
                    {blockedSource && (
                        <p role="alert">当前不能发送空间参考图，请重新选择。</p>
                    )}
                    {target && (
                        <p>
                            {!model &&
                                (target.preferred
                                    ? "按用途默认选择。"
                                    : "推荐唯一可用模型，仅本次使用。")}
                            将向 {target.origin} 发送描述、参数
                            {editing ? "和所选原图" : ""}
                            ，不发送对话历史。最多调用 {count} 次。
                        </p>
                    )}
                    {!pending && (
                        <Button
                            variant="default"
                            data-ask-action="image-submit"
                            data-agent-confirm={
                                editing && file
                                    ? "将本地图片作为附件上传到对话"
                                    : undefined
                            }
                            onClick={submit}
                            disabled={
                                blockedSource ||
                                !!scopeChanged ||
                                !target ||
                                !prompt.trim() ||
                                sending ||
                                (editing &&
                                    (!proof ||
                                        loaded !== proof ||
                                        (!file && !source))) ||
                                (!!file &&
                                    editing &&
                                    file.size > 8 * 1024 * 1024)
                            }
                        >
                            {sending
                                ? "提交中…"
                                : editing
                                  ? "核对编辑"
                                  : "核对生成"}
                        </Button>
                    )}
                    {pending && (
                        <div
                            ref={review}
                            tabIndex={-1}
                            className="image-studio-review"
                        >
                            <AiCostSummary details={pending.details} />
                            <div className="image-studio-tools">
                                <Button
                                    data-ask-action="decline-cost"
                                    onClick={() => pending.decide(false)}
                                >
                                    取消
                                </Button>
                                <Button
                                    variant="default"
                                    data-ask-action="approve-cost"
                                    data-agent-confirm="将上述内容发送给所列服务商，可能产生费用"
                                    onClick={() => pending.decide(true)}
                                >
                                    确认{editing ? "编辑" : "生成"} {count} 张
                                </Button>
                            </div>
                        </div>
                    )}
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
                    {(task.status === "unknown" ||
                        task.attempts.some((a) => a.status === "unknown")) && (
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
                            onClick={() => {
                                close();
                                actions.open(task.conversationId!, task.taskId);
                            }}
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
        </section>
    );
}
