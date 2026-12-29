import { useLayoutEffect, useMemo, useState } from "react";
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
import { ImageStudio } from "./ImageStudio.tsx";
import { ResearchPanel } from "./ResearchPanel.tsx";
import { ComparisonPanel } from "./ComparisonPanel.tsx";
import { TaskTray } from "./TaskTray.tsx";
import { WorkbenchMenu } from "./WorkbenchActions.tsx";
import { SideThreadActions } from "./SelectionActions.tsx";
import { chatProgress } from "./useChatTasks.ts";

interface Props {
    session: AskSession;
}
export function SessionImages({ session: s }: Props) {
    return (
        <ImageStudio
            key={s.image?.id ?? s.conversation?.id ?? "new"}
            initialPrompt={s.image?.prompt}
            autoOpen={!!s.image}
            conversation={s.conversation}
            historyEnabled={s.historyEnabled}
            spaceId={s.spaceId}
            onOpen={s.open}
        />
    );
}
function Advanced({ session: s, close }: Props & { close: () => void }) {
    const { delivery: d, conversation, spaceId, view } = s;
    const materials = useSpaceResource<SourceVersion[]>(
        conversation?.historyEnabled ? "/api/ai/sources" : null,
        s.spaces.epoch,
        s.owner ?? "",
    );
    const sources =
        materials.data?.filter(
            (source) => !spaceId || source.spaceId === spaceId,
        ) ?? [];
    const open = (id: string, messageId: string) => {
        close();
        s.open(id, messageId);
    };
    return (
        <div className="ask-advanced-tools">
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
                        {p &&
                            `${p.recipient} · ${p.model}，${p.batchInputTokens ? "累计输入" : "输入"}约 ${p.estimatedTokens} Token，预计 ${p.expectedCalls} 次调用，费用未知。`}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                {p && (
                    <div className="ask-send-review">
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
export function AskComposerTools({ session: s }: Props) {
    const [advanced, setAdvanced] = useState(false);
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
    const showDraft =
        draft.failed ||
        draft.invalid ||
        draft.missing ||
        draft.versions.length > (draft.current ? 1 : 0) ||
        draft.alternatives.length > 0;
    return (
        <div className="ask-composer-tools">
            <div className="ask-composer-rail">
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
                />
                <SessionImages session={s} />
                <WorkbenchMenu
                    draft={text}
                    spaceId={s.spaceId}
                    lockedSpace={!!s.conversation}
                    notes={editor.mentions}
                    onApply={s.apply}
                />
                <TaskTray state={tasks} onOpen={s.open} />
                <Dialog open={advanced} onOpenChange={setAdvanced}>
                    <DialogTrigger
                        render={
                            <Button
                                variant="ghost"
                                size="icon"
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
                                close={() => setAdvanced(false)}
                            />
                        )}
                    </DialogContent>
                </Dialog>
                {s.model && (
                    <span className="ask-recipient">
                        {s.model.providerName && s.model.providerName + " · "}
                        {s.model.displayName} ·
                        费用未知，发送即确认
                    </span>
                )}
            </div>
            {s.guard && !editor.checking && (
                <div role="status" className="ask-scope-status">
                    {s.guard}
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
                                onClick={s.makeIndependent}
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
                <>
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => view.locate(view.reading.next!)}
                    >
                        下一段
                    </Button>
                    {view.leaf && (
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => view.locate(view.leaf!)}
                        >
                            返回续写位置
                        </Button>
                    )}
                </>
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
