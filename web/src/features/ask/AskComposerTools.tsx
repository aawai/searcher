import { type RefObject, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useAuiState } from "@assistant-ui/react";
import { ScanText, Slash, X } from "lucide-react";
import type { SourceVersion } from "@shared/ai/sources.ts";
import { Button } from "../../components/ui/button.tsx";
import { StatusBanner } from "../../components/searcher/semantic.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../../components/ui/select.tsx";
import type { AskSession } from "./useAskSession.ts";
import { DraftNotice } from "./draft-notice.tsx";
import { useOnline } from "../../app/online.ts";
import { toAttachmentInputs } from "./assistant-runtime.tsx";
import { useSpaceResource } from "./space-resource.ts";
import { ContextInspector } from "./ContextInspector.tsx";
import { ImageStudio } from "./ImageStudio.tsx";
import { ImageBatchStatus } from "./ImageBatchStatus.tsx";
import { ResearchPanel } from "./ResearchPanel.tsx";
import { ComparisonPanel } from "./ComparisonPanel.tsx";
import WorkbenchDialog from "./WorkbenchActions.tsx";
import { SideThreadActions } from "./SelectionActions.tsx";

interface Props {
    session: AskSession;
}
export function SessionImages({ session: s, entry, onReturn }: Props & { entry?: "generate" | "edit"; onReturn?: () => void }) {
    const { image, clearImage } = s;
    useEffect(() => { if (image) clearImage(); }, [image, clearImage]);
    return <>
        <ImageBatchStatus session={s} />
        <ImageStudio
            workspace={s.studio}
            adopting={!!s.adoptingImage}
            bindingChat={s.bindingChat}
            messages={s.messages}
            tasks={s.tasks.tasks}
            onVerify={s.tasks.verify}
            revokedImageIds={s.tasks.revokedImageIds}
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
            onSubmitted={s.imageSubmitted}
        />
    </>;
}

export type SessionTool = "workbench" | "research" | "compare" | "context";

export function SessionToolActions({ session: s, select, text }: Props & {
    select: (panel: SessionTool | null) => void;
    text: string;
}) {
    return (
        <div className="ask-advanced-tools">
            {(s.can("images", "send") || s.studio.dirty) && (
                <Button variant="ghost" type="button" data-ask-action="image-create" disabled={!!s.view.side} onClick={() => {
                    select(null);
                    s.openImage("generate", s.studio.dirty ? undefined : text);
                }}>{s.view.side ? "返回主线后可生成图片" : s.studio.dirty ? "继续创作" : "生成图片"}</Button>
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
            <Button type="button" variant="ghost" data-ask-action="context" onClick={() => select("context")}>
                <ScanText size="1em" /> 发送范围
            </Button>
            <DraftNotice draft={s.editor.draft} mode="action" onClear={() => select(null)} />
        </div>
    );
}

function useSessionSources(s: AskSession, open: boolean) {
    const { conversation, spaceId } = s;
    const materials = useSpaceResource<SourceVersion[]>(
        conversation?.historyEnabled && open ? "/api/ai/sources" : null,
        s.spaces.catalogEpoch,
        s.owner ?? "",
    );
    const sources = useMemo(() => materials.data?.filter(
        (source) => !spaceId || source.spaceId === spaceId,
    ) ?? [], [materials.data, spaceId]);
    const retry = materials.error && (
        <Button type="button" variant="ghost" onClick={materials.refresh}>资料读取失败，重试</Button>
    );
    return { sources, sourceError: retry };
}

export function SessionResearch({ session: s, onClose }: Props & { onClose: () => void }) {
    const materials = useSessionSources(s, true);
    return <ResearchPanel conversation={s.conversation} spaceId={s.spaceId} models={s.models}
        initialTaskId={s.researchId} toolPreference={s.space?.toolPreference} onSubmitted={s.tasks.track}
        {...materials} onClose={onClose}
        onOpen={(id, message) => { onClose(); s.open(id, message); }} />;
}

// Dialog ownership must outlive the menu that launched it. Keep comparison retry keys
// scoped to the conversation, including when the user closes and reopens the panel.
export function SessionToolPanel({ session: s, active, close, text, returnFocus }: Props & {
    active: SessionTool | null;
    close: (toComposer?: boolean) => void;
    returnFocus: RefObject<HTMLTextAreaElement | null>;
    text: string;
}) {
    const { conversation, spaceId } = s;
    const materials = useSessionSources(s, active === "compare");
    return (
        <>
            {active === "workbench" && (
                <WorkbenchDialog draft={text} spaceId={spaceId} lockedSpace={!!conversation}
                    notes={s.editor.mentions} toolsLocked={s.choice.saving}
                    onClose={close} onApply={(value) => { if (s.apply(value)) close(); }} />
            )}
            {conversation?.historyEnabled && (
                <>
                    {active === "research" && !s.researchId && <SessionResearch session={s} onClose={close} />}
                    <ComparisonPanel open={active === "compare"} onClose={close}
                        conversation={conversation} messages={s.messages} models={s.models}
                        {...materials} authorizationEpoch={s.spaces.epoch} onSubmitted={s.tasks.track}
                        readingLeaf={s.view.leaf} returnFocus={returnFocus}
                        onContinue={(id) => { close(true); void s.view.readComparison(id); }} />
                </>
            )}
        </>
    );
}
export function SessionContext({ session: s, open, onOpenChange, fallbackFocus, readingAttachments }: Props & {
    readingAttachments: boolean;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    fallbackFocus: RefObject<HTMLElement | null>;
}) {
    const text = useAuiState((state) => state.composer.text);
    const attachments = useAuiState((state) => state.composer.attachments);
    const inputs = useMemo(
        () => toAttachmentInputs(attachments),
        [attachments],
    );
    // The runtime detaches files from the editor while the adapter prepares them.
    const detached = useAuiState(({ composer }) => !!composer.submission);
    const vision = useAuiState(({ composer }) =>
        (composer.submission?.attachments ?? composer.attachments).some(a => a.type === "image"),
    );
    useLayoutEffect(() => s.setVision(vision), [s.setVision, vision]);
    const { editor, delivery: d, view } = s;
    const request = d.build(text, inputs);
    return (
        <ContextInspector
            open={open} onOpenChange={onOpenChange} hideWhenEmpty fallbackFocus={fallbackFocus}
            conversation={s.conversation}
            messages={s.messages}
            request={request} detached={detached || d.busy || readingAttachments}
            model={s.model} entries={editor.entries} referenceError={editor.referenceError}
            scopeError={d.reviewRequired ? s.feedback.messages.send : undefined}
            epoch={s.spaces.epoch}
            onReviewRequired={d.requireReview}
            onPreview={(preview) => d.preview(preview, request)}
            onChange={editor.update}
            onRefresh={() => {
                if (editor.referenceError) editor.update({ ...editor.selection });
                void view.refresh();
            }}
            onOpenMessage={s.open}
            onOpenDocument={s.openDocument}
            onCarry={s.carry}
            onEnableWebSearch={s.enableWebSearch}
        />
    );
}

export function AskComposerTools({ session: s, onReturn, onReview }: Props & { onReturn: () => void; onReview: () => void }) {
    return (
        <div className="ask-composer-tools">
            <SessionImages session={s} onReturn={onReturn} />
            {!s.studio.editing && <ChatNotices session={s} onReview={onReview} />}
        </div>
    );
}

function RecoveredNotice({ session: s }: Props) {
    const online = useOnline();
    return <div className="ask-scope-status" data-ask-notice="recovered" data-offline={!online || undefined}>
        <span role="status">{online ? s.feedback.messages.recovered : "仅找回提问文字，请核对附件与引用，联网后再发送。"}</span>
        <Button type="button" variant="ghost" size="icon" aria-label="关闭找回提示"
            onClick={() => s.feedback.channel.report("recovered", null)}><X size="1em" /></Button>
    </div>;
}

function ChatNotices({ session: s, onReview }: Props & { onReview: () => void }) {
    const { editor, choice } = s;
    const draft = editor.draft;
    const showDraft =
        draft.canUndoClear ||
        draft.failed ||
        draft.invalid ||
        draft.missing ||
        draft.versions.length > (draft.current ? 1 : 0) ||
        draft.alternatives.length > 0;
    return (
        <>
            {s.feedback.messages.send && !s.guard && (
                <StatusBanner tone="error" density="compact" data-ask-notice="send" className="ask-scope-status">
                    <span>{s.feedback.messages.send}</span>
                    {s.delivery.reviewRequired && <Button type="button" variant="ghost" size="sm"
                        data-ask-action="recheck-scope" onClick={onReview}>重新核对</Button>}
                </StatusBanner>
            )}
            {s.feedback.messages.recovered && <RecoveredNotice session={s} />}
            {s.capabilityGap && (
                <div
                    role="status"
                    data-ask-notice="capability-gap"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--control-radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs"
                >
                    <span className="min-w-0 flex-1">{s.capabilityGap.reason}</span>
                    <div className="flex flex-wrap items-center gap-1.5">
                        {s.clearReasoning && (
                            <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                data-ask-action="clear-reasoning"
                                onClick={s.clearReasoning}
                            >
                                清除推理档位
                            </Button>
                        )}
                        {s.capabilityGap.disableIncompatibleTools && (
                            <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                data-ask-action="disable-incompatible-tools"
                                disabled={s.choice.saving}
                                onClick={s.capabilityGap.disableIncompatibleTools}
                            >
                                {s.capabilityGap.disableToolsLabel ?? "关闭不兼容工具"}
                            </Button>
                        )}
                        {s.capabilityGap.excludeHistoricalImages && (
                            <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                data-ask-action="exclude-historical-images"
                                onClick={s.capabilityGap.excludeHistoricalImages}
                            >
                                忽略历史图片
                            </Button>
                        )}
                        {s.capabilityGap.openModelSettings && (
                            <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                data-ask-action="open-model-settings"
                                onClick={s.capabilityGap.openModelSettings}
                            >
                                管理模型
                            </Button>
                        )}
                        {s.capabilityGap.suggestedModel && s.capabilityGap.switchToSuggested && (
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                data-ask-action="switch-capable-model"
                                onClick={s.capabilityGap.switchToSuggested}
                            >
                                切换为 {s.capabilityGap.suggestedModel.displayName}
                            </Button>
                        )}
                    </div>
                </div>
            )}
            {choice.error && <div role="alert" className="ask-scope-status">
                {choice.error}
                {choice.conflicts && <span>另一端也修改了{choice.conflicts}。重试将覆盖这些项，其他改动保留。</span>}
                <Button variant="ghost" size="sm" disabled={s.view.loading} onClick={choice.retry}>重试保存</Button>
                <Button variant="ghost" size="sm" onClick={choice.discard}>使用最新设置</Button>
            </div>}
            {s.guard && !editor.checking && !s.guardIsCapabilityGap && (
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
                            data-ask-action="recheck-references"
                            onClick={() => {
                                editor.update({ ...editor.selection });
                                onReview();
                            }}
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
            {showDraft && <DraftNotice draft={draft} mode="status" />}
        </>
    );
}
export function SessionNavigation({ session: s }: Props) {
    const { view, conversation, space, messages } = s;
    const sides = useMemo(() => {
        const entries = new Map<string, string>();
        for (const item of messages)
            if (item.sideThreadId) entries.set(item.sideThreadId, item.id);
        return [...entries.values()];
    }, [messages]);
    const [dismissed, dismiss] = useState<typeof view.focus>();
    const showBottom = view.focus && !view.focus.restore && !view.focus.image && !view.side && view.leaf &&
        view.focus.messageId !== view.leaf && view.focus !== dismissed;
    const side = view.side;
    if (
        !side &&
        !sides.length &&
        !space &&
        !view.reviewing &&
        !view.locatingLeaf &&
        !view.notice &&
        !showBottom &&
        !view.loading &&
        !view.segmented
    )
        return null;
    return (
        <div className="ask-session-navigation">
            {view.locatingLeaf && !side && <Button size="sm" variant="ghost" data-ask-action="cancel-leaf" onClick={view.back}>取消选择</Button>}
            {view.reviewing && <>
                <span data-ask-reading-leaf={view.leaf} role="status">{s.can("chat", "write")
                    ? "已选此回答，发送时切换分支" + (conversation?.summaryThroughId ? "并清除阶段摘要" : "")
                    : "正在阅读其他分支，仅可在原分支发送"}</span>
                <Button size="sm" variant="ghost" data-ask-action="return-branch" onClick={view.back}>返回原分支</Button>
            </> }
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
            {showBottom && (
                <>
                    <Button variant="ghost" size="sm" data-ask-action="return-latest"
                        onClick={() => view.locate(view.leaf!, "end")}>回到底部</Button>
                    <Button variant="ghost" size="icon" aria-label="关闭定位提示" onClick={() => dismiss(view.focus)}>
                        <X size="1em" />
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
                    <Select
                        items={sides.map((id, i) => ({ value: id, label: `旁支 ${i + 1}` }))}
                        value=""
                        onValueChange={(value) => {
                            if (value) view.locate(value);
                        }}
                    >
                        <SelectTrigger aria-label="查看旁支" className="w-auto min-w-24">
                            <SelectValue placeholder={`旁支 · ${sides.length}`} />
                        </SelectTrigger>
                        <SelectContent>
                            {sides.map((id, i) => (
                                <SelectItem key={id} value={id}>
                                    {`旁支 ${i + 1}`}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                )
            )}
            {view.notice && (
                <>
                    <span role="status">{view.notice}</span>
                    {!view.locatingLeaf && (
                        <Button
                            variant="ghost"
                            size="icon"
                            aria-label="关闭对话提示"
                            onClick={() => view.setNotice("")}
                        >
                            <X size="1em" />
                        </Button>
                    )}
                </>
            )}
        </div>
    );
}
