import { useEffect, useLayoutEffect, useMemo } from "react";
import { useAuiState } from "@assistant-ui/react";
import { ChevronDown, Slash, X } from "lucide-react";
import type { SourceVersion } from "@shared/ai/sources.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    Popover, PopoverClose, PopoverContent, PopoverTrigger,
} from "../../components/ui/popover.tsx";
import {
    AlertDialog,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogFooter,
    AlertDialogCancel,
    AlertDialogAction,
} from "../../components/ui/alert-dialog.tsx";
import type { AskSession } from "./useAskSession.ts";
import { DraftNotice } from "./draft-notice.tsx";
import { toAttachmentInputs } from "./assistant-runtime.tsx";
import { useSpaceResource } from "./space-resource.ts";
import { ContextInspector } from "./ContextInspector.tsx";
import { callSummary } from "./MessageEvidence.tsx";
import { ImageStudio } from "./ImageStudio.tsx";
import { ResearchPanel } from "./ResearchPanel.tsx";
import { ComparisonPanel } from "./ComparisonPanel.tsx";
import WorkbenchDialog from "./WorkbenchActions.tsx";
import { SideThreadActions } from "./SelectionActions.tsx";
import { chatProgress } from "./useChatTasks.ts";

interface Props {
    session: AskSession;
}
export function SessionImages({ session: s, entry, onReturn }: Props & { entry?: "generate" | "edit"; onReturn?: () => void }) {
    const { image, clearImage } = s;
    useEffect(() => { if (image) clearImage(); }, [image, clearImage]);
    return (
        <ImageStudio
            key={s.conversation?.id ?? s.editor.draft.imageDraftIdentity}
            entry={entry}
            inline={!!onReturn}
            onReturn={onReturn}
            command={image}
            sideThread={!!s.view.side}
            onManageModels={s.manageModels}
            onSurfaceChange={s.setImageSurface}
            imageDraft={s.imageDraft}
            conversation={s.conversation}
            historyEnabled={s.historyEnabled}
            spaceId={s.spaceId}
            onOpen={s.open}
        />
    );
}

export function SendMode({ session: s }: Props) {
    const d = s.delivery;
    if (!s.can("chat", "send") || d.inQueue) return null;
    return (
        <Popover>
            <PopoverTrigger render={<Button type="button" variant="ghost" size="icon"
                disabled={s.streaming || d.busy || s.view.reviewing}
                className="ask-send-mode" data-ask-action="send-mode" aria-label="发送方式" title="发送方式" />}>
                <ChevronDown aria-hidden="true" />
            </PopoverTrigger>
            <PopoverContent aria-label="发送方式" align="end" className="ask-send-choices">
                <p>{d.background ? "本轮在后台生成，可在任务中查看或停止。" : "即时生成，关闭对话或切换会停止。"}</p>
                {!s.historyEnabled && <p>临时对话关闭或到期后，后台内容也会清除。</p>}
                <PopoverClose render={<Button type="button" variant="outline" data-ask-action="background"
                    onClick={() => d.setBackground(!d.background)} />}>
                    {d.background ? "改为即时生成" : "本轮在后台生成"}
                </PopoverClose>
            </PopoverContent>
        </Popover>
    );
}

export type SessionTool = "workbench" | "research" | "compare";

export function SessionToolActions({ session: s, select, text }: Props & {
    select: (panel: SessionTool | null) => void;
    text: string;
}) {
    return (
        <div className="ask-advanced-tools">
            {s.can("images", "send") && (
                <Button variant="ghost" type="button" data-ask-action="image-create" disabled={!!s.view.side} onClick={() => {
                    select(null);
                    s.openImage("generate", text);
                }}>{s.view.side ? "返回主线后可生成图片" : "生成图片"}</Button>
            )}
            <Button type="button" variant="ghost" data-ask-action="workbench"
                aria-label="快捷操作与片段" title="快捷操作与片段（/）" onClick={() => select("workbench")}>
                <Slash size="1em" /> 模板与片段
            </Button>
            {s.conversation?.historyEnabled && (
                <>
                    <Button type="button" variant="ghost" data-ask-action="research" onClick={() => select("research")}>
                        深度研究
                    </Button>
                    <Button type="button" variant="ghost" data-ask-action="compare" onClick={() => select("compare")}>
                        比较回答
                    </Button>
                </>
            )}
            <DraftNotice draft={s.editor.draft} />
        </div>
    );
}

// Dialog ownership must outlive the menu that launched it. Keep comparison retry keys
// scoped to the conversation, including when the user closes and reopens the panel.
export function SessionToolPanel({ session: s, active, close, text }: Props & {
    active: SessionTool | null;
    close: () => void;
    text: string;
}) {
    const { conversation, spaceId } = s;
    const materials = useSpaceResource<SourceVersion[]>(
        conversation?.historyEnabled && (active === "research" || active === "compare") ? "/api/ai/sources" : null,
        s.spaces.epoch,
        s.owner ?? "",
    );
    const sources = useMemo(() => materials.data?.filter(
        (source) => !spaceId || source.spaceId === spaceId,
    ) ?? [], [materials.data, spaceId]);
    const retry = materials.error && (
        <Button type="button" variant="ghost" onClick={materials.refresh}>资料读取失败，重试</Button>
    );
    return (
        <>
            {active === "workbench" && (
                <WorkbenchDialog draft={text} spaceId={spaceId} lockedSpace={!!conversation}
                    notes={s.editor.mentions} toolsLocked={s.choice.saving}
                    onClose={close} onApply={(value) => { if (s.apply(value)) close(); }} />
            )}
            {conversation?.historyEnabled && (
                <>
                    {active === "research" && (
                        <ResearchPanel conversation={conversation} spaceId={spaceId} models={s.models}
                            sources={sources} sourceError={retry} onClose={close}
                            onOpen={(id, message) => { close(); s.open(id, message); }} />
                    )}
                    <ComparisonPanel open={active === "compare"} onClose={close}
                        conversation={conversation} messages={s.messages} models={s.models}
                        sources={sources} sourceError={retry}
                        onContinue={(row) => { close(); s.view.continueComparison(row); }} />
                </>
            )}
        </>
    );
}
function SendReview({ session: { delivery: d } }: Props) {
    const p = d.review;
    return (
        <AlertDialog
            open={!!p}
            onOpenChange={(v) => {
                if (!v) d.decide(false);
            }}
        >
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>核对发送范围</AlertDialogTitle>
                    <AlertDialogDescription>
                        {p && (p.expectedCalls === 0 ? callSummary(p) :
                            `${p.recipient} · ${p.model}，${p.batchInputTokens ? "累计输入" : "输入"}约 ${p.estimatedTokens} Token，${callSummary(p)}。${p.price ?? ""}`)}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                {p && (
                    <div className="ask-send-review">
                        {d.reviewReason && <p>{d.reviewReason}</p>}
                        {p.excerptBackground && <p className="whitespace-pre-wrap break-all">回答选段：{p.excerptBackground}</p>}
                        {p.references.map((r, i) => (
                            <p
                                key={`${r.type}:${r.id}:${r.versionId ?? r.version}:${i}`}
                            >
                                {r.title}
                                {r.version !== undefined &&
                                    ` · 版本 ${r.version}`}
                            </p>
                        ))}
                        {p.coverage.map((c) => (
                            <p key={c.versionId}>
                                {c.title} · {c.expected} 个片段{" "}
                                {c.gaps.join("、")}
                            </p>
                        ))}
                        {p.disclosure.map((line) => (
                            <p key={line}>{line}</p>
                        ))}
                    </div>
                )}
                <AlertDialogFooter>
                    <AlertDialogCancel onClick={() => d.decide(false)}>
                        取消
                    </AlertDialogCancel>
                    <AlertDialogAction
                        data-ask-action="confirm-send"
                        data-agent-confirm="确认将已核对的内容发给所选服务商，可能产生费用"
                        onClick={() => d.decide(true)}
                    >
                        确认发送
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
export function SessionContext({ session: s }: Props) {
    const text = useAuiState((state) => state.composer.text);
    const attachments = useAuiState((state) => state.composer.attachments);
    const inputs = useMemo(
        () => toAttachmentInputs(attachments),
        [attachments],
    );
    // The runtime detaches files from the editor while the adapter prepares them.
    const vision = useAuiState(({ composer }) =>
        (composer.submission?.attachments ?? composer.attachments).some(a => a.type === "image"),
    );
    useLayoutEffect(() => s.setVision(vision), [s.setVision, vision]);
    const { editor, delivery: d, view } = s;
    return (
        <ContextInspector
            conversation={s.conversation}
            messages={s.messages}
            request={d.build(text, inputs)}
            epoch={s.spaces.epoch}
            onPreview={(preview) => d.preview(preview, text)}
            onChange={editor.update}
            onRefresh={() => void view.refresh()}
            onOpenMessage={s.open}
            onOpenDocument={s.openDocument}
            onCarry={s.carry}
            onEnableWebSearch={s.enableWebSearch}
        />
    );
}

export function AskComposerTools({ session: s, onReturn }: Props & { onReturn: () => void }) {
    const { editor, delivery: d, tasks, choice } = s;
    const draft = editor.draft;
    const showDraft =
        draft.failed ||
        draft.invalid ||
        draft.missing ||
        draft.versions.length > (draft.current ? 1 : 0) ||
        draft.alternatives.length > 0;
    return (
        <div className="ask-composer-tools">
            <SessionImages session={s} onReturn={onReturn} />
            {choice.error && <div role="alert" className="ask-scope-status">
                {choice.error}
                {choice.conflicts && <span>另一端也修改了{choice.conflicts}。重试将覆盖这些项，其他改动保留。</span>}
                <Button variant="ghost" size="sm" disabled={s.view.loading} onClick={choice.retry}>重试保存</Button>
                <Button variant="ghost" size="sm" onClick={choice.discard}>使用最新设置</Button>
            </div>}
            {s.guard && !editor.checking && (
                <div role="status" className="ask-scope-status">
                    {s.guard}
                    {s.clearReasoning && (
                        <Button variant="ghost" size="sm" onClick={s.clearReasoning}>
                            清除推理档位
                        </Button>
                    )}
                    {editor.missingBackground && (
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={editor.dismissBackground}
                        >
                            不使用补充背景
                        </Button>
                    )}
                    {editor.referenceError && (
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                                editor.update({ ...editor.selection })
                            }
                        >
                            重新核对
                        </Button>
                    )}
                    {!s.conversation &&
                        s.spaceId &&
                        !s.space &&
                        !s.spaces.loading && (
                            <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => s.makeIndependent()}
                            >
                                改为独立对话
                            </Button>
                        )}
                </div>
            )}
            {showDraft && <DraftNotice draft={draft} />}
            {d.background && !d.inQueue && (
                <div className="ask-scope-status">
                    本轮在后台生成
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => d.setBackground(false)}
                    >
                        改为即时
                    </Button>
                </div>
            )}
            {d.inQueue && !s.streaming && (
                <div className="ask-scope-status">
                    <span role="status">
                        {tasks.running ? "后台生成中" : "等待上一轮完成"}
                    </span>
                    {d.canQueue && <span>输入追问后可直接加入队列。</span>}
                    {tasks.running && (
                        <Button
                            size="sm"
                            variant="ghost"
                            data-ask-action="cancel-task"
                            onClick={() =>
                                void tasks.cancel(tasks.running!.taskId)
                            }
                        >
                            停止生成
                        </Button>
                    )}
                </div>
            )}
            <SendReview session={s} />
        </div>
    );
}
export function SessionNavigation({ session: s }: Props) {
    const { view, conversation, space, messages, tasks } = s;
    const sides = useMemo(() => {
        const entries = new Map<string, string>();
        for (const item of messages)
            if (item.sideThreadId) entries.set(item.sideThreadId, item.id);
        return [...entries.values()];
    }, [messages]);
    const progress =
        tasks.running && !s.streaming ? chatProgress(tasks.running) : null;
    const side = view.side;
    if (
        !side &&
        !sides.length &&
        !space &&
        !view.notice &&
        !view.reviewing &&
        !view.loading &&
        !view.segmented &&
        !progress?.text
    )
        return null;
    return (
        <div className="ask-session-navigation">
            {space && (
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => s.setHome(space.id)}
                >
                    空间 · {space.name}
                </Button>
            )}
            {!view.loading && view.reading.previous && (
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => view.locate(view.reading.previous!)}
                >
                    上一段
                </Button>
            )}
            {!view.loading && view.reading.next && (
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => view.locate(view.reading.next!)}
                >
                    下一段
                </Button>
            )}
            {view.loading ? (
                <span role="status">正在载入…</span>
            ) : (
                view.segmented && (
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void view.refresh({ full: true })}
                    >
                        载入完整对话
                    </Button>
                )
            )}
            {view.reviewing && (
                <>
                    <span>仅查看此分支</span>
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={!view.leaf}
                        data-ask-action="continue-here"
                        onClick={() => void view.accept()}
                    >
                        从这里继续
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        data-ask-action="back-to-active"
                        onClick={view.back}
                    >
                        返回续写位置
                    </Button>
                </>
            )}
            {conversation && side ? (
                <SideThreadActions
                    key={side.id}
                    conclusions={messages
                        .filter(
                            (m) =>
                                m.sideThreadId === side.id &&
                                m.role === "assistant" &&
                                m.status === "complete" &&
                                !m.unloaded &&
                                (m.context?.mode !== "strict" ||
                                    m.context.verification === "verified"),
                        )
                        .map((m) => ({ id: m.id, text: m.content }))}
                    onReturn={view.back}
                    onDiscard={() => void view.discard()}
                    onBring={(ids) => {
                        view.back();
                        s.setBring(ids);
                    }}
                />
            ) : (
                !!sides.length && (
                    <select
                        aria-label="查看旁支"
                        value=""
                        onChange={(e) => {
                            if (e.target.value) view.locate(e.target.value);
                        }}
                    >
                        <option value="">旁支 · {sides.length}</option>
                        {sides.map((id, i) => (
                            <option key={id} value={id}>
                                旁支 {i + 1}
                            </option>
                        ))}
                    </select>
                )
            )}
            {view.notice && (
                <>
                    <span role="status">{view.notice}</span>
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label="关闭对话提示"
                        onClick={() => view.setNotice("")}
                    >
                        <X size="1em" />
                    </Button>
                </>
            )}
            {progress?.text && (
                <details className="ask-progress-text">
                    <summary>后台回答预览</summary>
                    <p>{progress.text}</p>
                </details>
            )}
        </div>
    );
}
