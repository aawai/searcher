import { X } from "lucide-react";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import { Checkbox } from "../../components/ui/checkbox.tsx";
import type { SourceVersion } from "@shared/ai/sources.ts";
import { useAiSubmission } from "../../lib/use-ai-submission.ts";
import { AccountContext } from "../../app/confirmed-account.tsx";
import {
    useCallback,
    useContext,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import type { AiConversationDto } from "@shared/ai/types.ts";
import type {
    ImageRequest,
    ImageResultPart,
    ImageTarget,
} from "@shared/ai/image-studio.ts";
import type { TaskSnapshot } from "@shared/ai/tasks.ts";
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
import { api } from "../../lib/api.ts";
import { ImageSizes } from "./ImageSizes.tsx";
import { useImageInteraction, type StudioDraft } from "./ImageMessage.tsx";
import { imageScope, selectTarget, sendImage, supportsSize, targetLabel, targetOwner, useAuthorizeImage } from "./image-submission.ts";
import { ImageDetail, ImageGallery } from "./ImageGallery.tsx";
import { useAiAccess, useAiScope } from "./ai-access.tsx";
import { useEscapeLayer } from "../../components/ui/escape-layer-stack.tsx";
import { useWindowSurface } from "../../components/ui/window-surface.tsx";
import { subscribeAiCapabilitiesChanged } from "../omnibox/useAiModels.ts";
import {
    referenceUrl,
    type ImageActions,
    type ImageDraft,
} from "./image-ui.ts";
import "./image-studio.css";

export { ImageInteractionProvider, ImageMessage } from "./ImageMessage.tsx";

interface StudioProps {
    onSubmitted?: (task: TaskSnapshot, payload: ImageRequest) => void;
    entry?: "generate" | "edit";
    conversation: AiConversationDto | null;
    spaceId?: string | null;
    historyEnabled: boolean;
    onOpen: (conversationId: string, messageId: string) => void;
    initialPrompt?: string;
    autoOpen?: boolean;
    inline?: boolean;
    sideThread?: boolean;
    command?: { id: string; kind: "generate" | "gallery"; prompt?: string; draft?: ImageDraft };
    onManageModels?: () => void;
    onSurfaceChange?: (
        surface: "inline" | "generate" | "edit" | undefined,
    ) => void;
    onReturn?: () => void;
    imageDraft?: React.RefObject<boolean>;
}
const titles = {
    blocked: "请返回主线",
    gallery: "图库",
    detail: "查看图片",
};
export function ImageStudio(props: StudioProps) {
    const can = useAiAccess();
    const canSend = can("images", "send");
    const [mode, setMode] = useState<
        keyof typeof titles | StudioDraft | null
    >(props.autoOpen && props.sideThread ? "blocked" : null);
    const [submittedId, markSubmitted] = useState<string>();
    const [part, setPart] = useState<ImageResultPart>();
    const accountScope = useAiScope();
    const proposalKeys = useMemo(() => new Map<string, string>(), [accountScope, props.conversation?.id]);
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
        [canSend, props.sideThread, hasDraft],
    );
    const actions: ImageActions = {
        conversationId: props.conversation?.id ?? null,
        compose,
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
            compose(command.draft ?? {
                prompt: command.prompt ?? initialPrompt ?? "",
                edit: entry === "edit",
                count: 1,
            });
        }
    }, [command, initialPrompt, entry, compose, draft]);
    const { conversation, spaceId, historyEnabled, onSubmitted, sideThread } = props;
    const interaction = useMemo(() => ({
        scope: imageScope({ conversation, spaceId, historyEnabled }),
        blocked: !!sideThread || !canSend || !!mode,
        editingId: draft?.proposalId,
        submittedId,
        review(item: StudioDraft) {
            if (!draft && document.activeElement instanceof HTMLElement)
                trigger.current = document.activeElement;
            compose(item);
        },
        preview(item: ImageResultPart) {
            setPart(item);
            setMode("detail");
        },
        dismiss(id: string) {
            if (draft?.proposalId === id) closeCard();
            if (mode && typeof mode === "object" && mode.proposalId === id) setMode(null);
        },
        proposalKeys,
        submitted(task: TaskSnapshot, payload: ImageRequest, id?: string) {
            if (id) markSubmitted(id);
            onSubmitted?.(task, payload);
        },
    }), [conversation, spaceId, historyEnabled, sideThread, canSend, mode, draft, submittedId, compose, closeCard, onSubmitted, proposalKeys]);
    useImageInteraction(interaction);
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
                    proposalKeys={proposalKeys}
                    onSubmitted={(task, payload) => {
                        trigger.current = null;
                        // The parent can navigate synchronously, before the form unmounts.
                        hasDraft.current = false;
                        closeCard();
                        interaction.submitted(task, payload, draft.proposalId);
                    }}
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
                    {mode === "gallery" ? (
                        <ImageGallery
                            actions={actions}
                            title={<DialogTitle>{titles.gallery}</DialogTitle>}
                            close={
                                <DialogClose render={<Button variant="ghost" size="icon" aria-label="关闭图库" />}>
                                    <ChromeIcon name="close" fallback={X} className="icon-md" aria-hidden="true" />
                                </DialogClose>
                            }
                        />
                    ) : (
                        <DialogHeader className="image-studio-tools">
                            <DialogTitle>
                                {mode && (typeof mode === "string" ? titles[mode] : "替换图片草稿？")}
                            </DialogTitle>
                            <DialogClose>
                                {mode && typeof mode === "object" ? "保留原稿" : "关闭"}
                            </DialogClose>
                        </DialogHeader>
                    )}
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
                    {mode === "detail" && part && (
                        <ImageDetail
                            part={part}
                            actions={actions}
                            removed={() => setMode(null)}
                        />
                    )}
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
    onSubmitted,
    proposalKeys,
    close,
}: StudioProps & {
    draft: StudioDraft;
    onSubmitted: NonNullable<StudioProps["onSubmitted"]>;
    proposalKeys: Map<string, string>;
    promptField: React.RefObject<HTMLTextAreaElement | null>;
    hasDraft: React.RefObject<boolean>;
    covered: boolean;
    actions: ImageActions;
    close: () => void;
}) {
    const can = useAiAccess();
    const authorize = useAuthorizeImage();
    const owner = useContext(AccountContext)?.owner;
    const canSend = !sideThread && can("images", "send");
    const canUseSources = can("knowledge", "send");
    const initialConversation = useRef(conversation?.id);
    const [scope, setScope] = useState(() => imageScope({ conversation, spaceId, historyEnabled }));
    const [prompt, setPrompt] = useState(draft.prompt);
    const [editing, setEditing] = useState(draft.edit);
    const [source, setSource] = useState(draft.sourceId ?? null);
    const [pick, setPick] = useState(false);
    const [model, setModel] = useState(draft.modelPk ?? "");
    const [selection, setSelection] = useState(() => draft.items?.map((item) => item.size) ?? (draft.size ? Array<string>(draft.count).fill(draft.size) : null));
    const [targets, setTargets] = useState<ImageTarget[]>();
    const [sources, setSources] = useState<SourceVersion[]>([]);
    const [references, setReferences] = useState<
        { id: string; position: number | null }[]
    >([]);
    const [file, setFile] = useState<File>();
    const [preview, setPreview] = useState("");
    const [error, setError] = useState("");
    const [sending, setSending] = useState(false);
    const dirty =
        !!(
            prompt.trim() ||
            file ||
            source ||
            model ||
            selection ||
            draft.count !== 1 ||
            editing !== draft.edit
        );
    useLayoutEffect(() => {
        hasDraft.current = dirty;
        return () => {
            hasDraft.current = false;
        };
    }, [dirty, hasDraft]);
    const submitting = useRef(false);
    const foreground = useWindowSurface()?.active ?? true;
    useLayoutEffect(() => {
        if (covered || !foreground) return;
        if (!pick && !sending) promptField.current?.focus();
    }, [covered, foreground, pick, sending, promptField]);
    useEscapeLayer(foreground && !covered, () => {
        if (pick) setPick(false);
        else close();
    });
    const [keys] = useState(() => draft.proposalId === undefined ? new Map<string, string>() : proposalKeys);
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
            scope.conversationId ||
            scope.historyEnabled === historyEnabled
        )
            return;
        uploaded.current = undefined;
        setScope({ ...scope, historyEnabled, spaceId: spaceId ?? null });
    }, [conversation, historyEnabled, scope, spaceId]);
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
    const target = selectTarget(targets, editing, model);
    const invalidDefault = targets?.some((item) => item.invalidDefault);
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
    const [broken, setBroken] = useState("");
    const defaultSize = target?.sizes.includes("auto") ? "auto" : target?.sizes[0] ?? "auto";
    const sizes = selection ?? Array<string>(draft.count).fill(defaultSize);
    const count = sizes.length;
    const validSizes = target && sizes.every((size) => supportsSize(target, size));
    const items = sizes.map((size, index) => {
        if (!draft.items || prompt !== draft.prompt) return { size };
        let occurrence = 0;
        for (let i = 0; i < index; i++) if (sizes[i] === size) occurrence++;
        const item = draft.items.find((entry) => entry.size === size && occurrence-- === 0);
        return item?.prompt && item.prompt !== draft.prompt
            ? { size, prompt: item.prompt }
            : { size };
    });
    async function submit() {
        if (
            covered ||
            !canSend ||
            blockedSource ||
            scopeChanged ||
            !target ||
            submitting.current ||
            !validSizes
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
                size: sizes[0],
                items,
                modelPk: target.modelPk,
                configurationId: target.configurationId,
                sourceId: editing ? (file ? "upload" : source) : null,
            };
            await authorize(payload);
            signal.throwIfAborted();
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
            const result = await sendImage(payload, keys, signal, owner, draft.proposalId);
            if (!signal.aborted) onSubmitted(result, payload);
        } catch (e) {
            if (signal.aborted) setError("发送条件已变化，请重新核对。");
            else setError(e instanceof Error ? e.message : "提交失败");
        } finally {
            submitting.current = false;
            setSending(false);
        }
    }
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
            {sideThread ? (
                <p role="status">
                    单独讨论暂不支持生成或编辑图片，请返回主线后再试。
                </p>
            ) : !canSend ? (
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
            ) : (
                <fieldset
                    className="image-studio-panel"
                    disabled={sending}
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
                                    onClick={() => setPick(true)}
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
                                    onLoad={() => setBroken("")}
                                    onError={() => {
                                        setBroken(proof);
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
                            <div className="flex flex-col gap-1">
                                <span className="text-sm font-medium">模型</span>
                                <Select
                                    items={targets.map((t) => ({
                                        value: t.modelPk,
                                        label: `${targetLabel(t)}（${targetOwner(t)}）`,
                                    }))}
                                    value={target?.modelPk ?? null}
                                    onValueChange={(value) => { if (value) setModel(value); }}
                                >
                                    <SelectTrigger data-ask-field="image-model" aria-label="服务商与模型"><SelectValue placeholder="请选择模型" /></SelectTrigger>
                                    <SelectContent>
                                        {targets.map((t) => (
                                            <SelectItem value={t.modelPk} key={t.modelPk}>
                                                {`${targetLabel(t)}（${targetOwner(t)}）`}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </div>
                            {target && <ImageSizes target={target} sizes={sizes} change={setSelection} />}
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
                            onClick={onManageModels}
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
                    {items.map((item, index) => item.prompt && <p key={index}>{item.size === "auto" ? "自动" : item.size}：{item.prompt}</p>)}
                    {prompt !== draft.prompt && draft.items?.some((item) => item.prompt && item.prompt !== draft.prompt) && (
                        <p role="status">修改后的描述将用于所有图片。</p>
                    )}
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
                            !validSizes ||
                            !prompt.trim() ||
                            sending ||
                            (editing &&
                                (!proof ||
                                    broken === proof ||
                                    (!file && !source))) ||
                            (!!file &&
                                editing &&
                                file.size > 8 * 1024 * 1024)
                        }
                    >
                        {sending ? editing && file ? "正在上传参考图…" : "提交中…" : `${editing ? "编辑" : "生成"} ${count} 张`}
                    </Button>
                    {editing && file && file.size > 8 * 1024 * 1024 && (
                        <p role="alert">图片不能超过 8 MB</p>
                    )}
                </fieldset>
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
