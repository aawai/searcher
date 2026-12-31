import { useAiAccess, useAiScope } from "./ai-access.tsx";
import { type RefObject, useEffect, useEffectEvent, useRef, useState } from "react";
import { ScanText, X } from "lucide-react";
import type {
    AiConversationDto,
    AiMessageDto,
    AiModelDto,
    ChatStreamRequest,
} from "@shared/ai/types.ts";
import type {
    ContextReference,
    ContextEntry,
    ContextSelection,
    ContextPreview,
    ConversationBackground,
} from "@shared/ai/context.ts";
import { Button } from "../../components/ui/button.tsx";
import { Checkbox } from "../../components/ui/checkbox.tsx";
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import {
    AlertDialog,
    AlertDialogContent,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogAction,
    AlertDialogCancel,
} from "../../components/ui/alert-dialog.tsx";
import { Textarea } from "../../components/ui/textarea.tsx";
import { api, ApiError, json } from "../../lib/api.ts";
import { useSpaceResource } from "./space-resource.ts";
import { SourcePicker, useSourceEpoch } from "./SourcePicker.tsx";
import { MemoryPanel } from "./MemoryPanel.tsx";
import { NoteMentionPicker } from "./NoteMentionPicker.tsx";
import { ContextManifest, modes, readings } from "./MessageEvidence.tsx";
import {
    CarryChoices,
    Choice,
    HistoryChoices,
    matchEntry,
    referenceLabel,
} from "./ContextChoices.tsx";
import { ContextSummary, type SummaryInput } from "./ContextSummary.tsx";
import { selectContextReferences } from "@shared/ai/context.ts";
import type { SourceSelection } from "@shared/ai/sources.ts";
import { matchesInspection, previewFingerprint } from "./context-fingerprint.ts";
import { VersionChoices, useContextEntries } from "./VersionChoices.tsx";
import "./context-inspector.css";

interface Props {
    model?: AiModelDto | null;
    entries?: ContextEntry[];
    referenceError?: string;
    scopeError?: string;
    onReviewRequired?: (reason: string) => void;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    hideWhenEmpty?: boolean;
    fallbackFocus?: RefObject<HTMLElement | null>;
    conversation: AiConversationDto | null;
    messages: AiMessageDto[];
    request: ChatStreamRequest;
    epoch: number;
    onChange: (value: ContextSelection) => void;
    onRefresh: () => void;
    onCarry: (selection: ContextSelection, temporary: boolean) => void;
    onOpenMessage: (conversationId: string, messageId?: string) => void;
    onOpenDocument: (id: string) => void;
    onPreview: (preview: ContextPreview | null) => void;
    onEnableWebSearch?: () => void;
}
function PinnedLabel({ conversation, reference, epoch }: {
    conversation: AiConversationDto;
    reference: ContextReference;
    epoch: number;
}) {
    const sourceEpoch = useSourceEpoch(true);
    const can = useAiAccess();
    const owner = useAiScope();
    const state = useSpaceResource<ConversationBackground>(
        "/api/ai/conversations/" + encodeURIComponent(conversation.id) + "/context",
        epoch,
        JSON.stringify([owner, conversation.revision, conversation.branchRevision, sourceEpoch, can("chat", "send"), can("knowledge", "send")]),
    );
    const pin = state.data && state.data.revision === conversation.revision && !state.loading && !state.error
        ? state.data.references.find((r) => r.id === reference.id && r.type === reference.type && r.start === reference.start)
        : undefined;
    const body = pin && JSON.stringify({ conversationId: conversation.id, context: { references: [pin] } });
    const entries = useContextEntries(body, state.key);
    const entry = entries?.[0];
    if (!pin || !entry || entry.id !== pin.id || entry.type !== pin.type) return null;
    return <span data-ask-context-pin-title={pin.id}> · {referenceLabel(entry, { references: [entry] })}</span>;
}
function asReference(s: SourceSelection): ContextReference {
    return { type: "source", id: s.sourceId, versionId: s.versionId, revision: s.revision };
}
function switchingBranch(request: ChatStreamRequest) {
    return !!request.parentMessageId && request.parentMessageId !== request.expectedActiveLeafMessageId &&
        !request.sideThreadId && !request.editMessageId && !request.regenerateMessageId;
}
export function ContextInspector(props: Props) {
    const [visible, setVisible] = useState(false);
    const open = props.open ?? visible;
    const setOpen = props.onOpenChange ?? setVisible;
    const trigger = useRef<HTMLButtonElement>(null);
    const reviewed = useRef<Review | null>(null);
    const { request, conversation, referenceError, scopeError, model } = props;
    const { context = {} } = request;
    const access = useAiAccess();
    const owner = useAiScope();
    const [checked, setChecked] = useState<{
        key: string;
        fingerprint: string;
        attachments: ChatStreamRequest["attachments"];
        access: typeof access;
    }>();
    const fingerprint = open || checked ? previewFingerprint(request) : "";
    const key = JSON.stringify([
        owner, props.epoch, conversation?.id, conversation?.revision, conversation?.branchRevision,
        model?.displayName, model?.providerName, referenceError,
    ]);
    const invalidate = useEffectEvent(() => props.onPreview(null));
    useEffect(() => {
        reviewed.current = null;
    }, [owner, conversation?.id, request.spaceId, request.expectedBranchRevision, props.epoch, access]);
    useEffect(() => {
        if (checked && (checked.key !== key || checked.access !== access || !matchesInspection(checked, request, fingerprint))) {
            setChecked(undefined);
            invalidate();
        }
    }, [checked, key, request, fingerprint, access]);
    const refs = context.references ?? [];
    const sources = context.sources ?? [];
    const strict = context.mode === "strict";
    const pins = conversation?.pinnedReferences?.length ? selectContextReferences(context, conversation.pinnedReferences).saved : [];
    const selected = refs.find((r) => r.type !== "document");
    const first = selected ?? (sources[0] ? asReference(sources[0]) : undefined);
    const count = refs.filter((r) => r.type !== "document").length + sources.length;
    const problem = scopeError || referenceError;
    const firstLabel = first ? referenceLabel(first, !referenceError && props.entries ? { references: props.entries } : undefined) : "";
    const extras: string[] = [];
    if (strict) extras.push("严格引文");
    if (context.mode === "combined") extras.push(modes.combined);
    if (first) extras.push(firstLabel + (count > 1 ? ` 等 ${count} 项` : ""));
    if (context.background?.trim()) extras.push("补充背景");
    if (context.excerptBackground) extras.push("回答选段");
    if (pins.length) extras.push(`固定背景 ${pins.length} 项`);
    if (context.reading && context.reading !== "auto") extras.push(readings[context.reading]);
    if (!strict) {
        if (context.skipSummary) extras.push("不用摘要");
        if (context.excludeHistoricalImages) extras.push("排除历史图片");
        if (context.omittedIds?.length) extras.push(`排除固定背景 ${context.omittedIds.length} 项`);
        if (context.excludeMemoryIds?.length) extras.push(`排除记忆 ${context.excludeMemoryIds.length} 条`);
        if (context.excerptMessageIds?.length) extras.push("排除原回答");
    }
    const hideTrigger = props.hideWhenEmpty && !extras.length;
    const label = extras.join(" · ") || "发送范围";
    const remove = selected ? () => props.onChange({ ...context, references: refs.filter((r) => r !== selected) })
        : sources.length ? () => props.onChange({ ...context, sources: sources.slice(1) })
        : context.background?.trim() ? () => props.onChange({ ...context, background: undefined })
        : context.excerptBackground ? () => props.onChange({ ...context, excerptBackground: undefined })
        : pins.length ? () => props.onChange({ ...context, omittedIds: [...(context.omittedIds ?? []), pins[0].id] })
        : undefined;
    const removeLabel = first ? firstLabel
        : context.background?.trim() ? "补充背景" : context.excerptBackground ? "回答选段" : "首项固定背景（仅本次）";
    return (
        <>
            {!hideTrigger && (
                <div className="ask-range-summary" data-ask-range-summary="">
                    <Button
                        ref={trigger}
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="ask-range-trigger"
                        title={label}
                        aria-label={extras.length ? `发送范围，已选择，${label}` : label}
                        data-ask-action="context"
                        aria-haspopup="dialog"
                        aria-expanded={open}
                        onClick={() => setOpen(true)}
                    >
                        <ScanText aria-hidden="true" />
                        <span>{label}
                            {!!pins.length && conversation && !problem && <PinnedLabel
                                conversation={conversation} reference={pins[0]} epoch={props.epoch} />}
                        </span>
                    </Button>
                    {remove && <Button type="button" size="sm" variant="ghost"
                        aria-label={`移除${removeLabel}`} data-ask-remove={first?.id ?? removeLabel}
                        onClick={remove}>
                        <X aria-hidden="true" />
                    </Button>}
                </div>
            )}
            <Dialog open={open} onOpenChange={(next) => {
                setOpen(next);
                if (!next && hideTrigger) {
                    queueMicrotask(() => props.fallbackFocus?.current?.focus({ preventScroll: true }));
                }
            }}>
                <DialogContent
                    scrollable
                    className="ask-context-dialog"
                    finalFocus={hideTrigger ? false : trigger}
                >
                    <DialogHeader>
                        <div className="ask-context-row">
                            <DialogTitle>发送范围</DialogTitle>
                            <DialogClose render={<Button variant="ghost" />}>
                                完成
                            </DialogClose>
                        </div>
                    </DialogHeader>
                    {open && (
                        <Inspector
                            key={`${owner}:${props.conversation?.id ?? "new"}`}
                            reviewed={reviewed}
                            {...props}
                            fingerprint={fingerprint}
                            onPreview={(preview) => {
                                setChecked(preview ? { key, fingerprint, attachments: request.attachments, access } : undefined);
                                props.onPreview(preview);
                            }}
                            onOpenMessage={(id, mid) => {
                                setOpen(false);
                                props.onOpenMessage(id, mid);
                            }}
                            onOpenDocument={(id) => {
                                setOpen(false);
                                props.onOpenDocument(id);
                            }}
                            onCarry={(value, temporary) => {
                                setOpen(false);
                                props.onCarry(value, temporary);
                            }}
                        />
                    )}
                </DialogContent>
            </Dialog>
        </>
    );
}
function errorText(error: unknown) {
    if (error instanceof ApiError) {
        if (error.code === 409)
            return error.message + " 请重新核对，或移除后重新选择。";
        if (error.code === 404 || error.code === 423)
            return error.message + " 请移除失效引用或解锁后重试。";
    }
    return error instanceof Error ? error.message : "加载失败，请重试";
}
function reviewOf(request: ChatStreamRequest, preview: ContextPreview) {
    return {
        scope: JSON.stringify([
            request.conversationId, request.spaceId, request.sideThreadId,
            request.expectedBranchRevision, request.editMessageId, request.parentMessageId,
        ]),
        fields: {
            问题: request.message.trim(),
            资料与版本: JSON.stringify(preview.references),
            额外历史与背景: JSON.stringify([preview.historyIds, preview.summary, preview.memories, request.context?.background, request.context?.excerptBackground]),
            附件: JSON.stringify(request.attachments?.map(({ id, name, size }) => [id, name, size])),
            回答范围: preview.mode,
            读取方式: preview.reading,
            允许检索: preview.permitted.join("、"),
            已排除: preview.excluded.join("、"),
            接收方或模型: `${preview.recipient} / ${preview.model}`,
            预计调用次数: preview.expectedCalls,
        },
        id: preview.previewId,
    };
}
interface Review {
    scope: string;
    fields: Record<string, string | number>;
    id: string;
}
type Reviewed = { current: Review | null };
function differences(previous: Review | null, next: Review) {
    if (!previous || previous.scope !== next.scope) return [];
    const keys = Object.keys(next.fields);
    const changed = keys.filter((key) => previous.fields[key] !== next.fields[key]);
    return changed.length || previous.id === next.id ? changed : ["发送内容或授权"];
}
function usePreview(
    request: ChatStreamRequest,
    key: string,
    onPreview: Props["onPreview"],
    reviewed: Reviewed,
    fingerprint: string,
    blocked: boolean,
    loading: boolean,
) {
    const [inspection, setInspection] = useState(() => ({ fingerprint, attachments: request.attachments }));
    if (!matchesInspection(inspection, request, fingerprint))
        setInspection({ fingerprint, attachments: request.attachments });
    const serialize = useEffectEvent(() => JSON.stringify({ ...request, previewId: undefined }));
    const [snapshot, setSnapshot] = useState<{
        key: string;
        inspection: typeof inspection;
        value?: ContextPreview;
        changes?: string[];
        conflict?: boolean;
        error?: string;
    }>();
    const publish = useEffectEvent(onPreview);
    const record = useEffectEvent((value: ContextPreview) => {
        const next = reviewOf(request, value);
        const changes = differences(reviewed.current, next);
        reviewed.current = next;
        return changes;
    });
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        setSnapshot(undefined);
        if (blocked || loading) {
            if (blocked) publish(null);
            return;
        }
        const timer = setTimeout(() => {
            void api<ContextPreview>("/api/ai/context/preview", {
                method: "POST",
                body: serialize(),
                signal,
            }).then(
                (value) => {
                    if (signal.aborted) return;
                    setSnapshot({ key, inspection, value, changes: record(value) });
                    publish(value);
                },
                (error) => {
                    if (signal.aborted) return;
                    publish(null);
                    setSnapshot({ key, inspection, error: errorText(error), conflict: error instanceof ApiError && error.code === 409 });
                },
            );
        }, 180);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [inspection, key, blocked, loading]);
    return snapshot?.key === key && snapshot.inspection === inspection
        ? snapshot
        : undefined;
}
interface Patch {
    references?: ContextReference[];
    summary?: SummaryInput | null;
}
function Inspector({
    conversation,
    messages,
    request,
    epoch,
    onPreview,
    onChange,
    onOpenDocument,
    onOpenMessage,
    onRefresh,
    onCarry,
    onEnableWebSearch,
    reviewed,
    fingerprint,
    onReviewRequired,
    model,
    scopeError,
    referenceError,
}: Props & { reviewed: Reviewed; fingerprint: string }) {
    const can = useAiAccess();
    const sourceEpoch = useSourceEpoch();
    const url = conversation
        ? "/api/ai/conversations/" +
          encodeURIComponent(conversation.id) +
          "/context"
        : null;
    const state = useSpaceResource<ConversationBackground>(
        url,
        epoch,
        JSON.stringify([
            conversation?.revision,
            conversation?.branchRevision,
            sourceEpoch,
            can("chat", "send"),
            can("knowledge", "send"),
        ]),
    );
    const saved = state.data;
    const stale = !!saved && saved.revision !== conversation?.revision;
    const result = usePreview(
        request,
        JSON.stringify([state.key, referenceError, model?.displayName, model?.providerName]),
        onPreview,
        reviewed,
        fingerprint,
        stale || !!state.error || !!referenceError,
        state.loading,
    );
    const preview = stale || state.error || state.loading || referenceError ? undefined : result?.value;
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [pending, setPending] = useState<{
        patch: Patch;
        remove?: ContextReference;
        key: string;
    }>();
    const [history, setHistory] = useState(false);
    const [memory, setMemory] = useState(false);
    const [sourcesOpen, setSourcesOpen] = useState(false);
    const [summaryMounted, setSummaryMounted] = useState(false);
    const [summaryCommit, setSummaryCommit] = useState(0);
    const context = request.context ?? {};
    const refs = context.references ?? [];
    const sources = context.sources ?? [];
    const selected = refs.concat(sources.map(asReference));
    const pinned = saved?.references ?? [];
    const omitted = context.omittedIds ?? [];
    const strict = context.mode === "strict";
    const needsSource = (strict || context.mode === "combined") &&
        !selected.some((r) => r.type === "source") &&
        (strict || !pinned.some((r) => r.type === "source" && !omitted.includes(r.id)));
    const webEnabled = !!request.tools?.webSearch;
    const capacityTight = preview?.capacity && !preview.batchInputTokens &&
        preview.estimatedTokens + preview.reservedTokens >= preview.capacity * 0.9;
    const spaceId = conversation
        ? (conversation.spaceId ?? null)
        : (request.spaceId ?? null);
    const blocked =
        !can("chat", "write") ||
        state.loading ||
        !!state.error ||
        busy ||
        stale ||
        !saved ||
        conversation?.branchRevision === undefined;
    function change(next: ContextSelection) {
        onChange({ ...context, ...next });
    }
    function refresh() {
        setError("");
        state.refresh();
        onRefresh();
    }
    function removeItem(r: ContextReference) {
        if (refs.includes(r))
            change({ references: refs.filter((i) => i !== r) });
        else
            change({
                sources: sources.filter(
                    (s) => s.sourceId !== r.id || s.versionId !== r.versionId,
                ),
            });
    }
    async function save(patch: Patch, remove?: ContextReference) {
        if (!url || blocked) return;
        setError("");
        setBusy(true);
        try {
            await api<ConversationBackground>(
                url,
                json("PATCH", {
                    ...patch,
                    expectedRevision: saved.revision,
                    expectedBranchRevision: conversation.branchRevision,
                }),
            );
            if (patch.summary !== undefined) setSummaryCommit((n) => n + 1);
            if (remove) removeItem(remove);
            refresh();
        } catch (e) {
            setError(errorText(e));
        } finally {
            setBusy(false);
        }
    }
    function update(patch: Patch, remove?: ContextReference) {
        if (
            saved?.summary ||
            (patch.references && patch.references.length < pinned.length)
        )
            setPending({ patch, remove, key: state.key });
        else void save(patch, remove);
    }
    function pin(
        r: ContextReference,
        policy: "snapshot" | "follow",
        index?: number,
    ) {
        const e = matchEntry(r, preview);
        const next = {
            ...r,
            policy,
            version: e?.version ?? r.version,
            versionId: e?.versionId ?? r.versionId,
            revision: e?.revision ?? r.revision,
        };
        update(
            {
                references:
                    index === undefined
                        ? [...pinned, next]
                        : pinned.map((item, i) => (i === index ? next : item)),
            },
            index === undefined ? r : undefined,
        );
    }
    const notes = refs
        .filter((r) => r.type === "document")
        .map((r) => ({
            id: r.id,
            displayTitle: matchEntry(r, preview)?.title ?? "待核对文档",
        }));
    const switching = switchingBranch(request);
    const [webDenied, setWebDenied] = useState(false);
    const conflict = strict && (refs.some((r) => r.type !== "source") ||
        !!context.background || !!context.excerptBackground || !!request.attachments?.length);
    const denied = !onEnableWebSearch && !webEnabled && (webDenied || context.mode === "combined");
    const reviewFailure = state.error || result?.error || (stale && "对话已变化，请重新核对。");
    const requireReview = useEffectEvent((reason: string) => onReviewRequired?.(reason));
    useEffect(() => {
        if (reviewFailure) requireReview(reviewFailure);
    }, [reviewFailure]);
    const failure = reviewFailure || referenceError || scopeError;
    const problem = !!preview?.problems.length || needsSource || conflict ||
        (context.mode === "combined" && !webEnabled);
    const status = stale ? "stale" : failure || error ? "error" : problem ? "problem" : preview ? "ready" : "pending";
    const noCalls = preview?.expectedCalls === 0;
    const receiver = preview && preview.model !== model?.modelId ? preview.model : model?.displayName || request.modelId;
    const provider = preview?.recipient ?? model?.providerName;
    const materials = preview?.references ?? [];
    const extras: string[] = [];
    const pinCount = selectContextReferences(context, pinned).saved.length;
    if (pinCount) extras.push(`固定背景 ${pinCount} 项`);
    if (preview?.historyIds.length) extras.push(`历史消息 ${preview.historyIds.length} 条`);
    if (preview?.summary) extras.push("阶段摘要");
    if (preview?.memories.length) extras.push(`记忆 ${preview.memories.length} 条`);
    if (context.background?.trim()) extras.push("补充背景");
    if (context.excerptBackground) extras.push("回答选段");
    const invalidVersion = !!referenceError || result?.conflict || !!scopeError;
    return (
        <fieldset
            className="ask-context"
            aria-label="上下文选择"
            disabled={busy}
            aria-busy={busy}
        >
            <section className="ask-context-overview" data-ask-preview={status} aria-label="本次发送">
                <div className="ask-context-row">
                    <strong>本次发送</strong>
                    <span role="status">{{
                        ready: "已核对", pending: "核对中…", problem: "需调整", stale: "已过期", error: "未核对",
                    }[status]}</span>
                    <Button size="sm" variant="ghost" data-ask-action="context-recheck" disabled={busy} onClick={refresh}>
                        重新核对
                    </Button>
                </div>
                <p>{noCalls ? "仅本地核对，不调用模型" : [receiver, provider].filter(Boolean).join(" · ") || "接收方待核对"}</p>
                <p>{strict ? "严格引文" : modes[context.mode ?? "normal"]} · {webEnabled && !strict ? "请求联网" : "联网关闭"}
                    {preview && ` · ${readings[preview.reading]}`}
                </p>
                {materials.length > 0 && <p>
                    {materials.slice(0, 2).map((r, index) => (
                        <span key={index} data-ask-context-entry={r.id}>
                            {index > 0 && "、"}{referenceLabel(r, preview)}
                            {r.historical ? "（历史版本）" : r.updated && (r.policy === "follow" ? "（已跟随更新）" : "（版本有变更）")}
                        </span>
                    ))}
                    {materials.length > 2 && ` 等 ${materials.length} 项`}
                </p>}
                {!!request.attachments?.length && <p>附件：{request.attachments[0].name} · 共 {request.attachments.length} 个</p>}
                <p>额外历史与背景：{strict || noCalls ? "无" : !preview ? "待核对" : extras.join("、") || "无"}</p>
                {switching && <p>发送时将切换到所选分支并清空原阶段摘要，本次不使用原摘要。</p>}
                {invalidVersion && context.expectedSpaceRevision !== undefined && (
                    <Button onClick={() => change({ expectedSpaceRevision: undefined })}>重新核对当前空间版本</Button>
                )}
                {strict && <p>仅使用本轮选定的资料版本，不使用历史、固定背景、记忆、联网或全库工具。
                    {webEnabled && "切回常规后将恢复联网。"}</p>}
                {strict && (noCalls || preview?.verification === "insufficient") && <p>依据不足，未找到可核验的原文。</p>}
                {strict && preview?.verification === "invalid" && <p role="alert">引文核验失败，请检查资料原文。</p>}
                {context.reading === "analyze" && <p>全文分析将分批核对并汇总回答。请在清单中核对调用上限和缺口。</p>}
                {failure && <p role="alert">{failure}</p>}
                {error && <p role="alert">{error}</p>}
                {!!preview?.problems.length && <p role="alert">{preview.problems.join("；")}</p>}
                {conflict && <p role="alert">请移除其他引用、补充背景及输入区附件，或改用常规范围。</p>}
                {needsSource && <p>请在「添加内容」选择资料与版本，不会自动搜索整个空间。</p>}
                {!!result?.changes?.length && <p>与上次核对相比，{result.changes.join("、")}已变化。</p>}
                {invalidVersion && (refs.length > 0 || sources.length > 0) && <VersionChoices key={state.key} selection={context} conversationId={conversation?.id}
                    epoch={epoch} spaceId={spaceId} onChange={change} />}
            </section>
            <div className="ask-context-body">
                <details className="ask-context-manifest">
                    <summary data-ask-action="context-manifest">查看全部{preview ? "发送清单" : "已选择内容"}</summary>
                    {preview && <ContextManifest
                        context={preview}
                        webRequested={webEnabled && !strict}
                        showProblems={false}
                        onOpenDocument={onOpenDocument}
                        onOpenMessage={onOpenMessage}
                    />}
                    {request.attachments?.map((a) => <p key={a.id}>附件 · {a.name}</p>)}
                    {context.background?.trim() && <p>补充背景：{context.background}</p>}
                    {!!selected.length && <strong>本次选择 · {selected.length} 项</strong>}
                    {selected.map((r, i) => (
                        <div key={i} className="ask-context-item">
                            <span>{referenceLabel(r, preview)}</span>
                            <div className="ask-context-actions">
                                <Button
                                    variant="ghost"
                                    data-ask-remove={r.id}
                                    aria-label={`移除${referenceLabel(r, preview)}`}
                                    disabled={busy}
                                    onClick={() => removeItem(r)}
                                >
                                    移除
                                </Button>
                                {!strict && conversation &&
                                    can("chat", "write") &&
                                    (r.type !== "source" ||
                                        can("knowledge", "write")) && (
                                        <>
                                            <Button
                                                variant="ghost"
                                                data-ask-action="pin-context"
                                                disabled={
                                                    blocked ||
                                                    !matchEntry(r, preview) ||
                                                    pinned.length >= 40
                                                }
                                                onClick={() => pin(r, "snapshot")}
                                            >
                                                {r.type === "document"
                                                    ? "固定快照"
                                                    : "固定版本"}
                                            </Button>
                                            <Button
                                                variant="ghost"
                                                disabled={
                                                    blocked ||
                                                    !matchEntry(r, preview) ||
                                                    pinned.length >= 40
                                                }
                                                onClick={() => pin(r, "follow")}
                                            >
                                                固定并跟随
                                            </Button>
                                        </>
                                    )}
                            </div>
                        </div>
                    ))}
                </details>
                <div className="ask-context-group">
                    <Choice
                        label="回答范围"
                        options={modes}
                        value={context.mode ?? "normal"}
                        change={(mode) => {
                            setWebDenied(false);
                            if (mode === "combined" && !webEnabled) {
                                if (!onEnableWebSearch) {
                                    setWebDenied(true);
                                    return;
                                }
                                onEnableWebSearch();
                            }
                            change({ mode });
                        }}
                    />
                    {denied && <p role="alert">当前配置不允许联网搜索，无法结合联网。请核对模型、空间与工具权限。</p>}
                    {context.mode === "combined" && !webEnabled && onEnableWebSearch && (
                        <Button variant="ghost" onClick={onEnableWebSearch}>开启联网搜索</Button>
                    )}
                </div>
                <details>
                    <summary data-ask-action="context-add">添加内容</summary>
                    {!strict && <div className="ask-context-row">
                        <strong>添加文档</strong>
                        <NoteMentionPicker
                            selectedNotes={notes}
                            maxNotes={40 - refs.length + notes.length}
                            disabled={busy}
                            onToggleNote={(n) =>
                                change({
                                    references: notes.some((i) => i.id === n.id)
                                        ? refs.filter(
                                              (i) =>
                                                  i.type !== "document" ||
                                                  i.id !== n.id,
                                          )
                                        : [
                                              ...refs,
                                              {
                                                  type: "document",
                                                  id: n.id,
                                                  version: n.version,
                                                  start: n.start,
                                                  end: n.end,
                                                  policy: "once",
                                              },
                                          ],
                                })
                            }
                        />
                    </div>}
                    <details onToggle={(e) => setSourcesOpen(e.currentTarget.open)}>
                        <summary data-ask-action="select-sources">
                            选择资料与版本{sources.length > 0 && ` · ${sources.length}`}
                        </summary>
                        {sourcesOpen && (
                            <SourcePicker
                                spaceId={spaceId}
                                value={sources}
                                onChange={(items) => change({ sources: items })}
                            />
                        )}
                    </details>
                    {!strict && can("chat", "send") && (
                        <details onToggle={(e) => setHistory(e.currentTarget.open)}>
                            <summary>引用对话或消息</summary>
                            {history && (
                                <HistoryChoices
                                    epoch={epoch}
                                    conversationId={conversation?.id}
                                    items={refs}
                                    onChange={(references) =>
                                        change({ references })
                                    }
                                    onOpen={onOpenMessage}
                                />
                            )}
                        </details>
                    )}
                    {context.excerptBackground && <details>
                        <summary>回答选段 · 编辑或重答时保留</summary>
                        <p className="whitespace-pre-wrap break-all">{context.excerptBackground}</p>
                        <Button variant="ghost" onClick={() => change({ excerptBackground: undefined })}>
                            移除选段，仍排除原回答
                        </Button>
                    </details>}
                    {(!strict || !!context.background) && <details>
                        <summary>
                            补充背景{context.background?.trim() ? " · 已添加" : ""}
                        </summary>
                        <Textarea
                            aria-label="本次补充背景"
                            disabled={!can("chat", "send") && !context.background}
                            maxLength={20000}
                            rows={4}
                            value={context.background ?? ""}
                            onValueChange={(background) => change({ background })}
                        />
                    </details>}
                {conversation && (
                    <div className={strict ? undefined : "ask-context-group"} hidden={strict}>
                        {pinned.length > 0 && <strong>固定背景 · {pinned.length}</strong>}
                        {state.loading && <small>加载中…</small>}
                        {pinned.map((r, i) => (
                            <div className="ask-context-item" key={i} data-ask-context-pin={r.id}>
                                <span>{referenceLabel(r, preview)}</span>
                                <div className="ask-context-actions">
                                    <Button
                                        variant="ghost"
                                        disabled={busy}
                                        onClick={() =>
                                            change({
                                                omittedIds: omitted.includes(r.id)
                                                    ? omitted.filter(
                                                          (id) => id !== r.id,
                                                      )
                                                    : [...omitted, r.id],
                                            })
                                        }
                                    >
                                        {omitted.includes(r.id)
                                            ? "恢复使用"
                                            : "本次不用"}
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        disabled={
                                            blocked || !matchEntry(r, preview)
                                        }
                                        onClick={() =>
                                            pin(
                                                r,
                                                r.policy === "follow"
                                                    ? "snapshot"
                                                    : "follow",
                                                i,
                                            )
                                        }
                                    >
                                        {r.policy === "follow"
                                            ? r.type === "document"
                                                ? "固定快照"
                                                : "固定版本"
                                            : "跟随更新"}
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        disabled={blocked}
                                        onClick={() =>
                                            update({
                                                references: pinned.filter(
                                                    (item) => item !== r,
                                                ),
                                            })
                                        }
                                    >
                                        解除固定
                                    </Button>
                                </div>
                            </div>
                        ))}
                        {pinned.length > 1 && (
                            <Button
                                variant="ghost"
                                disabled={blocked}
                                onClick={() => update({ references: [] })}
                            >
                                解除全部固定
                            </Button>
                        )}
                        {pinned.length > 0 && (
                            <small>本次不用只影响这一轮。解除固定会撤销摘要，不会删除历史或收回已发送内容。</small>
                        )}
                    </div>
                )}
                </details>
                <details>
                    <summary data-ask-action="context-advanced">高级控制</summary>
                    <details>
                        <summary data-ask-action="reading">读取方式 · {readings[context.reading ?? "auto"]}</summary>
                        <Choice label="读取方式" options={readings} value={context.reading ?? "auto"}
                            change={(reading) => change({ reading })} />
                        <small>自动会根据容量选择完整内容或相关片段。完整内容放不下时，可减少资料、换更大容量的模型或分批分析。</small>
                    </details>
                    {conversation && !strict && <div className="ask-context-group">
                        {!!capacityTight && messages.length > 1 && (
                            <small>对话接近模型容量，可审阅阶段摘要，用它替代较早的消息。</small>
                        )}
                        <details
                            onToggle={(e) => {
                                if (e.currentTarget.open) setSummaryMounted(true);
                            }}
                        >
                            <summary>
                                阶段摘要
                                {saved?.summary
                                    ? saved.summary.valid
                                        ? " · 已保存"
                                        : " · 已失效"
                                    : ""}
                            </summary>
                            {summaryMounted && (
                                <ContextSummary
                                    key={summaryCommit}
                                    conversation={conversation}
                                    messages={messages}
                                    busy={blocked}
                                    switching={switching}
                                    summary={stale ? undefined : saved?.summary}
                                    epoch={epoch}
                                    save={(summary) => update({ summary })}
                                />
                            )}
                        </details>
                    </div>}
                    {!strict && (conversation?.historyEnabled ??
                        request.historyEnabled ??
                        true) && (
                        <details onToggle={(e) => setMemory(e.currentTarget.open)}>
                            <summary>
                                记忆{!!context.excludeMemoryIds?.length && ` · 本次排除 ${context.excludeMemoryIds.length} 条`}
                            </summary>
                            {memory && (
                                <MemoryPanel
                                    epoch={epoch}
                                    conversationId={conversation?.id}
                                    spaceId={spaceId}
                                    excludedIds={context.excludeMemoryIds}
                                    background={context.background}
                                    onBackgroundChange={can("chat", "send") ? (background) => change({ background }) : undefined}
                                    onExcludedChange={(excludeMemoryIds) =>
                                        change({ excludeMemoryIds })
                                    }
                                    onOpenConversation={onOpenMessage}
                                />
                            )}
                        </details>
                    )}
                    {!strict && <details>
                        <summary>排除规则</summary>
                        <div className="ask-context-group">
                            <label>
                                <Checkbox
                                    checked={switching || !!context.skipSummary}
                                    disabled={switching}
                                    onCheckedChange={(v) =>
                                        change({ skipSummary: !!v })
                                    }
                                />
                                本次不用阶段摘要
                            </label>
                            <label>
                                <Checkbox
                                    checked={!!context.excludeHistoricalImages}
                                    onCheckedChange={(v) =>
                                        change({ excludeHistoricalImages: !!v })
                                    }
                                />
                                排除历史图片
                            </label>
                            {omitted.length > 0 && (
                                <Button
                                    variant="ghost"
                                    onClick={() => change({ omittedIds: [] })}
                                >
                                    恢复全部固定背景
                                </Button>
                            )}
                            {!!context.excludeMemoryIds?.length && (
                                <Button
                                    variant="ghost"
                                    onClick={() => change({ excludeMemoryIds: [] })}
                                >
                                    恢复本次排除的记忆
                                </Button>
                            )}
                            {!invalidVersion && context.expectedSpaceRevision !== undefined && (
                                <Button
                                    variant="ghost"
                                    onClick={() =>
                                        change({ expectedSpaceRevision: undefined })
                                    }
                                >
                                    重新核对当前空间版本
                                </Button>
                            )}
                        </div>
                    </details>}
                    <details>
                        <summary>只带选定背景另开对话</summary>
                        <CarryChoices
                            key={state.key}
                            items={[
                                ...selected,
                                ...pinned.filter((r) => !omitted.includes(r.id)),
                            ]}
                            preview={preview}
                            background={context.background}
                            excerptBackground={context.excerptBackground}
                            excerptMessageIds={context.excerptMessageIds}
                            onCarry={onCarry}
                        />
                    </details>
                </details>
            </div>
            <AlertDialog
                open={!!pending}
                onOpenChange={(open) => {
                    if (!open) setPending(undefined);
                }}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>确认更改对话背景？</AlertDialogTitle>
                        <AlertDialogDescription>
                            {saved?.summary ? "当前摘要将被替换或撤销。" : ""}
                            已发送的消息不会改变。
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction
                            disabled={blocked || pending?.key !== state.key}
                            onClick={() => {
                                if (pending?.key === state.key)
                                    void save(pending.patch, pending.remove);
                            }}
                        >
                            确认更改
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </fieldset>
    );
}
