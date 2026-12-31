import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAuiState } from "@assistant-ui/react";
import { Ellipsis, X } from "lucide-react";
import type { SourceVersion } from "@shared/ai/sources.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from "../../components/ui/dialog.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../../components/ui/select.tsx";
import type { AskSession } from "./useAskSession.ts";
import { DraftNotice } from "./draft-notice.tsx";
import { toAttachmentInputs } from "./assistant-runtime.tsx";
import { useSpaceResource } from "./space-resource.ts";
import { ContextInspector } from "./ContextInspector.tsx";
import { ImageStudio, openImageStudio } from "./ImageStudio.tsx";
import { ResearchPanel } from "./ResearchPanel.tsx";
import { ComparisonPanel } from "./ComparisonPanel.tsx";
import { TaskTray } from "./TaskTray.tsx";
import { WorkbenchMenu } from "./WorkbenchActions.tsx";
import { SideThreadActions } from "./SelectionActions.tsx";
import { chatProgress } from "./useChatTasks.ts";

interface Props {
    session: AskSession;
}
export function SessionImages({
    session: s,
    entry,
    triggers = "inline",
}: Props & { entry?: "generate" | "edit"; triggers?: "inline" | "none" }) {
    return (
        <ImageStudio
            key={s.image?.id ?? s.conversation?.id ?? "new"}
            entry={entry}
            triggers={triggers}
            initialPrompt={s.image?.prompt}
            autoOpen={!!s.image}
            conversation={s.conversation}
            historyEnabled={s.historyEnabled}
            spaceId={s.spaceId}
            onOpen={s.open}
        />
    );
}
function Advanced({
    session: s,
    close,
    text,
    inputs,
}: Props & {
    close: () => void;
    text: string;
    inputs: ReturnType<typeof toAttachmentInputs>;
}) {
    const { delivery: d, conversation, spaceId, view, editor, tasks } = s;
    const materials = useSpaceResource<SourceVersion[]>(
        conversation?.historyEnabled ? "/api/ai/sources" : null,
        s.spaces.epoch,
        s.owner ?? "",
    );
    const sources =
        materials.data?.filter(
            (source) => !spaceId || source.spaceId === spaceId,
        ) ?? [];
    const open = (id: string, messageId?: string) => {
        close();
        s.open(id, messageId);
    };
    return (
        <div className="ask-advanced-tools">
            <ContextInspector
                conversation={conversation}
                messages={s.messages}
                request={d.build(text, inputs)}
                epoch={s.spaces.epoch}
                onPreview={(preview) => d.preview(preview, text)}
                onChange={editor.update}
                onRefresh={() => void view.refresh()}
                onOpenMessage={open}
                onOpenDocument={(id) => {
                    close();
                    s.openDocument(id);
                }}
                onCarry={(selection, temporary) => {
                    close();
                    s.carry(selection, temporary);
                }}
            />
            {s.can("images", "send") && (
                <Button
                    variant="ghost"
                    data-ask-action="image-create"
                    onClick={() => {
                        close();
                        openImageStudio("compose", { prompt: s.image?.prompt });
                    }}
                >
                    生成图片
                </Button>
            )}
            <Button
                variant="ghost"
                data-ask-action="image-gallery"
                onClick={() => {
                    close();
                    openImageStudio("gallery");
                }}
            >
                图库
            </Button>
            <WorkbenchMenu
                draft={text}
                spaceId={spaceId}
                lockedSpace={!!conversation}
                notes={editor.mentions}
                onApply={(value) => {
                    s.apply(value);
                    close();
                }}
            />
            <TaskTray state={tasks} onOpen={open} />
            {s.can("chat", "send") && !d.inQueue && (
                <Button
                    variant="ghost"
                    disabled={s.streaming || d.busy || view.reviewing}
                    data-ask-action="background"
                    aria-pressed={d.background}
                    onClick={() => {
                        d.setBackground(!d.background);
                        close();
                    }}
                >
                    {d.background ? "改为即时生成" : "下次在后台生成"}
                </Button>
            )}
            {s.can("spaces", "write") && conversation && (
                <Button
                    variant="ghost"
                    disabled={s.streaming}
                    onClick={() => {
                        close();
                        s.move(conversation);
                    }}
                >
                    {s.space ? "更改所属空间" : "移入空间"}
                </Button>
            )}
            {s.space && (
                <Button
                    variant="ghost"
                    onClick={() => {
                        close();
                        s.setHome(s.space!.id);
                    }}
                >
                    查看空间
                </Button>
            )}
            {materials.error && (
                <Button variant="ghost" onClick={materials.refresh}>
                    资料读取失败，重试
                </Button>
            )}
            {conversation?.historyEnabled && (
                <>
                    <ResearchPanel
                        conversation={conversation}
                        spaceId={spaceId}
                        models={s.models}
                        sources={sources}
                        onOpen={open}
                    />
                    <ComparisonPanel
                        conversation={conversation}
                        messages={s.messages}
                        models={s.models}
                        sources={sources}
                        onOpen={open}
                    />
                </>
            )}
            <DraftNotice draft={s.editor.draft} />
            <p>
                即时生成会在离开时停止。后台生成可在任务中查看或停止；临时对话仍受租约限制。
            </p>
        </div>
    );
}
export function AskComposerTools({
    session: s,
    hasExternalImageStudio = false,
}: Props & { hasExternalImageStudio?: boolean }) {
    const [advanced, setAdvanced] = useState(false);
    const advancedTrigger = useRef<HTMLButtonElement>(null);
    const text = useAuiState((state) => state.composer.text);
    const attachments = useAuiState((state) => state.composer.attachments);
    const inputs = useMemo(
        () => toAttachmentInputs(attachments),
        [attachments],
    );
    const vision = inputs.some((input) => input.type === "image");
    useLayoutEffect(() => s.setVision(vision), [s.setVision, vision]);
    const { editor, delivery: d, view, tasks } = s;
    const draft = editor.draft;
    const contextCount =
        (editor.selection.references?.length ?? 0) +
        (editor.selection.sources?.length ?? 0) +
        Number(Boolean(editor.selection.background?.trim()));
    const showDraft =
        draft.failed ||
        draft.invalid ||
        draft.missing ||
        draft.versions.length > (draft.current ? 1 : 0) ||
        draft.alternatives.length > 0;
    return (
        <div className="ask-composer-tools">
            {!hasExternalImageStudio && (
                <SessionImages session={s} triggers="none" />
            )}
            {s.capabilityGap && (
                <div
                    role="status"
                    data-ask-notice="capability-gap"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--control-radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs"
                >
                    <span className="min-w-0 flex-1">{s.capabilityGap.reason}</span>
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
            )}
            <div className="flex flex-wrap items-center justify-end gap-1">
                <ContextInspector
                    hideTrigger={contextCount === 0}
                    fallbackFocus={advancedTrigger}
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
                />
                {tasks.running && <TaskTray state={tasks} onOpen={s.open} />}
                <Dialog open={advanced} onOpenChange={setAdvanced}>
                    <DialogTrigger
                        render={
                            <Button
                                variant="ghost"
                                size="icon"
                                ref={advancedTrigger}
                                data-ask-action="advanced"
                                aria-label="更多对话操作"
                            />
                        }
                    >
                        <Ellipsis size="1em" className="icon-sm" />
                    </DialogTrigger>
                    <DialogContent scrollable className="ask-message-menu">
                        <DialogHeader className="flex items-center justify-between gap-2">
                            <DialogTitle>对话操作</DialogTitle>
                            <DialogClose>关闭</DialogClose>
                        </DialogHeader>
                        {advanced && (
                            <Advanced
                                session={s}
                                text={text}
                                inputs={inputs}
                                close={() => setAdvanced(false)}
                            />
                        )}
                    </DialogContent>
                </Dialog>
            </div>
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
                    {s.can("chat", "send") && d.canQueue && (
                        <Button
                            variant="ghost"
                            size="sm"
                            data-ask-action="queue"
                            aria-pressed={d.background}
                            onClick={() => d.setBackground(!d.background)}
                        >
                            {d.background ? "取消排队模式" : "排队续问"}
                        </Button>
                    )}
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
