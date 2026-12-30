import { priceSummary } from "@shared/ai/pricing.ts";
import { useAiAccess } from "./ai-access.tsx";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ScanText } from "lucide-react";
import type {
    AiConversationDto,
    AiMessageDto,
    ChatStreamRequest,
} from "@shared/ai/types.ts";
import type {
    ContextReference,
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
import "./context-inspector.css";

interface Props {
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
export function ContextInspector(props: Props) {
    const [open, setOpen] = useState(false);
    const reviewed = useRef<Review | null>(null);
    useEffect(() => {
        reviewed.current = null;
    }, [props.conversation?.id, props.request.spaceId, props.request.expectedBranchRevision, props.epoch]);
    const { context } = props.request;
    const count =
        (context?.references?.length ?? 0) +
        (context?.sources?.length ?? 0) +
        (props.request.attachments?.length ?? 0) +
        Number(!!context?.background?.trim()) +
        Number(!!context?.excerptBackground);
    return (
        <>
            <Button
                type="button"
                variant="ghost"
                size="icon"
                className="ask-composer__icon-btn ask-range-trigger"
                data-ask-action="context"
                title="发送范围"
                aria-label={count ? `发送范围，已添加资料 ${count}` : "发送范围"}
                aria-haspopup="dialog"
                aria-expanded={open}
                onClick={() => setOpen(true)}
            >
                <ScanText aria-hidden="true" />
                {count > 0 && <span aria-hidden="true">{count}</span>}
            </Button>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent scrollable className="ask-context-dialog">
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
                            key={props.conversation?.id ?? "new"}
                            reviewed={reviewed}
                            {...props}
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
            return error.message + " 请刷新核对版本，或移除后重新选择。";
        if (error.code === 404 || error.code === 423)
            return error.message + " 请移除失效引用或解锁后重试。";
    }
    return error instanceof Error ? error.message : "加载失败，请重试";
}
function reviewOf(request: ChatStreamRequest, preview: ContextPreview) {
    return {
        scope: JSON.stringify([
            request.conversationId, request.spaceId, request.sideThreadId,
            request.expectedBranchRevision, request.editMessageId,
        ]),
        fields: {
            问题: request.message.trim(),
            资料与版本: JSON.stringify(preview.references),
            附件: JSON.stringify(request.attachments?.map(({ name, size }) => [name, size])),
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
) {
    const body = JSON.stringify({ ...request, previewId: undefined });
    const [snapshot, setSnapshot] = useState<{
        key: string;
        body: string;
        value?: ContextPreview;
        changes?: string[];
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
        publish(null);
        const timer = setTimeout(() => {
            void api<ContextPreview>("/api/ai/context/preview", {
                method: "POST",
                body,
                signal,
            }).then(
                (value) => {
                    if (signal.aborted) return;
                    setSnapshot({ key, body, value, changes: record(value) });
                    publish(value);
                },
                (error) => {
                    if (!signal.aborted)
                        setSnapshot({ key, body, error: errorText(error) });
                },
            );
        }, 180);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [body, key]);
    return snapshot?.key === key && snapshot.body === body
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
}: Props & { reviewed: Reviewed }) {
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
        ]),
    );
    const saved = state.data;
    const stale = !!saved && saved.revision !== conversation?.revision;
    const result = usePreview(
        request,
        state.key + String(stale || !!state.error),
        (value) => onPreview(stale || state.error ? null : value),
        reviewed,
    );
    const preview = stale || state.error ? undefined : result?.value;
    const [authorizeWeb, setAuthorizeWeb] = useState(false);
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
    const selected = refs.concat(
        sources.map((s) => ({
            type: "source",
            id: s.sourceId,
            versionId: s.versionId,
            revision: s.revision,
        })),
    );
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
            displayTitle: matchEntry(r, preview)?.title ?? r.id,
        }));
    return (
        <fieldset
            className="ask-context"
            aria-label="上下文选择"
            disabled={busy}
            aria-busy={busy}
        >
            <div className="ask-context-group">
                <Choice
                    label="回答范围"
                    options={modes}
                    value={context.mode ?? "normal"}
                    disabled={webEnabled || onEnableWebSearch ? undefined : "combined"}
                    change={(mode) => {
                        if (mode === "combined" && !webEnabled) setAuthorizeWeb(true);
                        else change({ mode });
                    }}
                />
                {!webEnabled && !onEnableWebSearch && (
                    <small>当前配置不允许联网搜索，无法结合联网。请核对模型与工具权限。</small>
                )}
                {strict && (
                    <small>
                        仅使用本轮选定的资料版本，不使用历史、固定背景、记忆、联网或全库工具。
                        {webEnabled && "切回常规后，已开启的联网搜索将恢复可用。"}
                    </small>
                )}
                {strict && (refs.some((r) => r.type !== "source") ||
                    !!context.background || !!context.excerptBackground || !!request.attachments?.length) && (
                    <p role="alert">请移除其他引用、补充背景及输入区附件，或改用常规范围。</p>
                )}
                {needsSource && <p role="status">请先选择资料与版本，不会自动搜索整个空间。</p>}
                {context.mode === "combined" && !webEnabled && onEnableWebSearch && (
                    <Button variant="ghost" onClick={() => setAuthorizeWeb(true)}>
                        授权联网搜索
                    </Button>
                )}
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
                <details>
                    <summary data-ask-action="reading">读取方式 · {readings[context.reading ?? "auto"]}</summary>
                    <Choice
                        label="读取方式"
                        options={readings}
                        value={context.reading ?? "auto"}
                        change={(reading) => change({ reading })}
                    />
                    <small>自动会根据容量选择完整内容或相关片段。完整内容放不下时，可减少资料、换更大容量的模型或分批分析。</small>
                </details>
                {context.reading === "analyze" && (
                    <small>全文分析将分批核对，可能多次收费。扫描空页可能漏读，请核对下方调用上限和缺口。</small>
                )}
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
                {selected.map((r, i) => (
                    <div key={i} className="ask-context-item">
                        <span>{referenceLabel(r, preview)}</span>
                        <div className="ask-context-actions">
                            <Button
                                variant="ghost"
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
            </div>
            {conversation && (
                <div className={strict ? undefined : "ask-context-group"} hidden={strict}>
                    {pinned.length > 0 && <strong>固定背景 · {pinned.length}</strong>}
                    {state.loading && <small>加载中…</small>}
                    {pinned.map((r, i) => (
                        <div className="ask-context-item" key={i}>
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
                                summary={stale ? undefined : saved?.summary}
                                epoch={epoch}
                                save={(summary) => update({ summary })}
                            />
                        )}
                    </details>
                </div>
            )}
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
                <summary>高级设置</summary>
                <div className="ask-context-group">
                    <label>
                        <Checkbox
                            checked={!!context.skipSummary}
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
                    {context.expectedSpaceRevision !== undefined && (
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
            <div
                className="ask-context-group"
                data-ask-preview={preview ? "ready" : "pending"}
            >
                <div className="ask-context-row">
                    <strong>发送预览</strong>
                    <Button variant="ghost" disabled={busy} onClick={refresh}>
                        刷新核对
                    </Button>
                </div>
                {(error || state.error || result?.error || stale) && (
                    <p role="alert">
                        {error ||
                            state.error ||
                            result?.error ||
                            "对话已变化，请刷新核对。"}
                    </p>
                )}
                {!result && <small role="status">正在核对范围与容量…</small>}
                {preview && (
                    <>
                        {!!result?.changes?.length && (
                            <p role="status">与上次预览相比，{result.changes.join("、")}已变化，请重新核对。</p>
                        )}
                        {preview.expectedCalls !== 0 && <>
                            <strong>预计消耗</strong>
                            <small>{preview.price || priceSummary(null)}</small>
                        </>}
                        <ContextManifest
                            context={preview}
                            webRequested={webEnabled && !strict}
                            onOpenDocument={onOpenDocument}
                            onOpenMessage={onOpenMessage}
                        />
                    </>
                )}
            </div>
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
            <AlertDialog open={authorizeWeb} onOpenChange={setAuthorizeWeb}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>允许资料结合联网？</AlertDialogTitle>
                        <AlertDialogDescription>
                            开启本对话的联网搜索。模型可能根据问题和资料生成查询，发送给搜索服务或访问公开站点，可能额外收费。请在发送预览核对接收方和费用。
                            {strict && "离开严格范围后，历史、记忆和其他已授权工具也可能参与。"}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>保留原范围</AlertDialogCancel>
                        <AlertDialogAction
                            disabled={!onEnableWebSearch || busy}
                            onClick={() => {
                                if (!onEnableWebSearch) return;
                                onEnableWebSearch();
                                change({ mode: "combined" });
                            }}
                        >
                            允许联网并结合资料
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>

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
