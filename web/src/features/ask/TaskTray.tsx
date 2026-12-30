import { useLayoutEffect, useRef, useState } from "react";
import type { AiConversationDto, AiMessageDto } from "@shared/ai/types.ts";
import type { ImageRecoveryScope, RecoveredImageDraft } from "@shared/ai/image-studio.ts";
import { api, json } from "../../lib/api.ts";
import { useAiAccess } from "./ai-access.tsx";
import { reusable } from "./image-ui.ts";
import { useSpaceResource } from "./space-resource.ts";
import {
    isTaskActive,
    type TaskSnapshot,
    type TaskControl,
    type TaskStatus,
} from "@shared/ai/tasks.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from "../../components/ui/dialog.tsx";
import { chatProgress, type ChatTaskState } from "./useChatTasks.ts";
import { attemptUsage } from "./usage-display.ts";
import "./task-tray.css";

interface Props {
    owner: string | null;
    conversation: AiConversationDto | null;
    viewedLeaf: string | null;
    spaceId: string | null;
    historyEnabled: boolean;
    imageResults?: readonly AiMessageDto[];
    state: ChatTaskState;
    onOpen: (conversationId: string, messageId?: string) => void;
}
const labels: Record<TaskStatus, string> = {
    queued: "排队中",
    running: "生成中",
    cancel_requested: "正在停止",
    succeeded: "已完成",
    partial: "回答中断",
    cancelled: "已停止",
    failed: "未完成",
    unknown: "结果未知",
};
const dates = new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
});
function uncertain(task: TaskSnapshot) {
    return task.status === "unknown" || task.attempts.some((a) => a.status === "unknown");
}
function notice(task: TaskSnapshot) {
    if (uncertain(task))
        return "请求可能已执行并产生费用。请核实原任务，不要重复发送。";
    if (task.kind !== "chat" && (task.status === "failed" || task.status === "partial"))
        return "请核对已保存的图片和用量。重新生成需要再次确认，可能再次收费。";
    if (task.status === "partial")
        return "已保留部分回答。回原分支查看，继续提问会发起新请求，可能再次收费。";
    if (task.status === "running" || task.status === "cancel_requested")
        return "停止后，已生成的内容仍可能计费。";
    if (task.status === "failed") {
        switch (task.reason) {
            case "上轮未推进分支，已暂停，请确认分支后重新提交":
                return "上轮未推进分支，续问已暂停。请回原分支核对后再发送。";
            case "并发额度为零，已暂停":
                return "并发额度为零，任务已暂停。";
            default:
                return "请核对分支、模型授权与预算。重新发送可能再次收费。";
        }
    }
    return null;
}
function Question({ id }: { id: string }) {
    const [open, setOpen] = useState(false);
    const question = useSpaceResource<{ message: string }>(
        open ? "/api/ai/tasks/" + encodeURIComponent(id) + "/question" : null,
        0,
    );
    return (
        <details onToggle={(e) => setOpen(e.currentTarget.open)}>
            <summary data-ask-action="recover-question">找回原问题</summary>
            {question.loading && <small role="status">正在读取…</small>}
            {question.error && (
                question.unavailable ? <p>原问题已到期或无权读取。</p> :
                    <Button onClick={question.refresh}>重新读取</Button>
            )}
            {question.data &&
                (question.data.message ? (
                    <>
                        <p>
                            只恢复提问文字。请复制到草稿，重新核对分支、附件与引用后再发。
                        </p>
                        <textarea
                            aria-label="原问题"
                            readOnly
                            rows={3}
                            value={question.data.message}
                            onFocus={(e) => e.currentTarget.select()}
                        />
                    </>
                ) : (
                    <p>没有提问文字，请重新选择附件或回到原消息。</p>
                ))}
        </details>
    );
}
function StopTask({ task, state }: { task: TaskSnapshot | TaskControl; state: ChatTaskState }) {
    const [stopping, setStopping] = useState(false),
        [error, setError] = useState(false);
    return <>
        {error && <p role="alert">未能确认停止，请刷新任务。</p>}
        <Button
            variant="ghost-danger"
            data-ask-action="cancel-task"
            disabled={stopping}
            onClick={async () => {
                setStopping(true);
                setError(false);
                try {
                    await state.cancel(task.taskId);
                } catch {
                    setError(true);
                } finally {
                    setStopping(false);
                }
            }}
        >
            {task.status === "queued" ? "取消排队" : "停止"}
        </Button>
    </>;
}
function Row({
    task,
    state,
    onOpen,
    imageResults,
    conversation,
    viewedLeaf,
    owner,
    spaceId,
    historyEnabled,
    close,
}: Props & {
    task: TaskSnapshot;
    close: () => void;
}) {
    const progress = chatProgress(task),
        meta = progress?.meta;
    const can = useAiAccess();
    const image = task.kind !== "chat";
    const counts = image ? task.progress as { saved: number; count: number; failed: number[] } | null : null;
    const message = task.resultId ?? (counts?.saved ? task.taskId : meta?.userMessageId);
    const failed = counts?.failed;
    const recoverable = !!failed?.length && (task.status === "failed" || task.status === "partial") &&
        !uncertain(task) && !task.attempts.some((a) => a.receiptConflict) && can("images", "send");
    const here = recoverable && owner && imageResults && (conversation?.id ?? null) === task.conversationId &&
        (!conversation || conversation.userId === owner);
    const result = here && counts?.saved
        ? imageResults?.find((m) => m.id === task.taskId && m.conversationId === task.conversationId &&
            m.role === "assistant" && !m.sideThreadId)
        : undefined;
    const question = result?.parentMessageId && imageResults?.find((m) =>
        m.id === result.parentMessageId && m.conversationId === task.conversationId &&
        m.role === "user" && !m.sideThreadId);
    // Locating the result changes the reading cursor, not the write destination.
    const leaf = conversation?.activeLeafMessageId ?? null;
    const original = question && (leaf === question.parentMessageId || leaf === task.taskId) &&
        (viewedLeaf === question.parentMessageId || viewedLeaf === task.taskId)
        ? result?.parts?.find((part) => part.type === "image-result" && part.taskId === task.taskId)
        : undefined;
    const retrieve = !!here && viewedLeaf === leaf && counts?.saved === 0 && task.status === "failed";
    const pending = useRef<AbortController | null>(null);
    const [reading, setReading] = useState(false);
    const [unavailable, setUnavailable] = useState(false);
    useLayoutEffect(() => {
        setReading(false);
        setUnavailable(false);
        return () => pending.current?.abort();
    }, [retrieve, owner, spaceId, historyEnabled, leaf, conversation?.revision, conversation?.branchRevision, task.seq]);
    const warning = notice(task);
    const reminder = state.reminders.has(task.taskId);
    const [requesting, setRequesting] = useState(false);
    const [denied, setDenied] = useState(false);
    const active = isTaskActive(task.status);
    return (
        <li data-ask-task={task.taskId} data-ask-task-status={task.status}>
            <div className="chat-task-line">
                <strong>
                    {image && (task.kind === "image-editing" ? "编辑图片 · " : "生成图片 · ")}
                    {meta?.title || task.modelId}
                </strong>
                <span>
                    {image && task.status === "partial" ? "部分完成" : labels[task.status]}
                    {image && ` · 已保存 ${counts?.saved ?? 0}/${counts?.count ?? task.budget.maxImages} 张`}
                    {active && progress?.text
                        ? " · " + progress.text.length + " 字符"
                        : ""}
                </span>
            </div>
            <div className="chat-task-info">
                {dates.format(task.createdAt)}
                {meta?.title ? " · " + task.modelId : ""}
                {meta?.temporaryLease &&
                    " · 临时对话，当前有效至 " + dates.format(meta.temporaryLease.expiresAt)}
            </div>
            {task.attempts.map((a) => (
                <div key={a.attemptId} className="chat-task-info">
                    {attemptUsage(a)}
                </div>
            ))}
            {warning && <p>{warning}</p>}
            {!!failed?.length && <p>未生成：第 {failed.join("、")} 张。
                {recoverable && !original && !retrieve && (counts?.saved
                    ? "请打开结果，在原图片分支选择「从这里继续」，再回任务列表核对。"
                    : task.conversationId ? "请回原对话的续写位置，再打开任务列表。" : "请在原空间新建对话，再打开任务列表。")}
            </p>}
            {unavailable && <p role="alert">无法取回原请求。请核对原空间、分支、有效期和模型权限。</p>}
            {!image && (task.status === "queued" || (!active && task.status !== "succeeded")) && (
                <Question id={task.taskId} />
            )}
            {active && denied && <p role="status">未开启通知，仍可在任务列表查看。</p>}
            <div className="chat-task-actions">
                {(original?.type === "image-result" || retrieve) && failed?.map((position) => (
                    <Button key={position} variant="ghost" data-ask-action="recover-image"
                        disabled={reading} onClick={async () => {
                            if (task.expiresAt !== undefined && task.expiresAt <= Date.now()) {
                                state.refresh();
                                return;
                            }
                            if (!owner) return;
                            const controller = new AbortController();
                            pending.current = controller;
                            setReading(true);
                            try {
                                const scope: ImageRecoveryScope = {
                                    conversationId: task.conversationId, spaceId, historyEnabled,
                                    expectedRevision: conversation?.revision ?? 0,
                                    expectedBranchRevision: conversation?.branchRevision ?? 0,
                                    expectedActiveLeafMessageId: leaf,
                                };
                                const detail = original?.type === "image-result" ? reusable(original) :
                                    await api<RecoveredImageDraft>("/api/ai/tasks/" + encodeURIComponent(task.taskId) + "/image-draft", {
                                        ...json("POST", scope), expectedUserId: owner, signal: controller.signal,
                                    });
                                if (controller.signal.aborted) return;
                                if (task.expiresAt !== undefined && task.expiresAt <= Date.now()) {
                                    state.refresh();
                                    return;
                                }
                                close();
                                window.dispatchEvent(new CustomEvent("searcher:image-part", { detail }));
                            } catch {
                                if (!controller.signal.aborted) setUnavailable(true);
                            } finally {
                                if (!controller.signal.aborted) setReading(false);
                            }
                        }}>
                        重新确认第 {position} 张
                    </Button>
                ))}
                {uncertain(task) && !active && (
                    <Button variant="ghost" onClick={() => state.invalidateTask(task.taskId)}>
                        核实原任务
                    </Button>
                )}
                {active && task.status !== "cancel_requested" && typeof Notification !== "undefined" && (
                    <Button
                        variant="ghost"
                        disabled={requesting}
                        aria-pressed={reminder}
                        onClick={async () => {
                            setRequesting(true);
                            try {
                                setDenied(!await state.setReminder(task.taskId, !reminder));
                            } catch {
                                setDenied(true);
                            } finally {
                                setRequesting(false);
                            }
                        }}
                    >
                        {reminder ? "取消通知" : "超过 30 秒时通知我"}
                    </Button>
                )}
                {task.conversationId && (
                    <Button
                        variant="ghost"
                        data-ask-action="open-task"
                        onClick={() => onOpen(task.conversationId!, message)}
                    >
                        {task.resultId || (image && message)
                            ? "打开结果"
                            : message
                              ? "回原分支"
                              : "打开对话"}
                    </Button>
                )}
                {active && task.status !== "cancel_requested" && (
                    <StopTask task={task} state={state} />
                )}
            </div>
        </li>
    );
}
export function TaskTray({ state, onOpen, ...scope }: Props) {
    const [open, setOpen] = useState(false);
    const count = state.tasks.reduce((n, t) => n + Number(isTaskActive(t.status)), state.controls.length);
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger
                render={
                    <Button
                        variant="ghost"
                        data-ask-action="tasks"
                        className="chat-task-trigger"
                    />
                }
            >
                任务{count ? " · 进行中 " + count : state.tasks.length ? " " + state.tasks.length : ""}
                {state.error ? " · 中断" : ""}
            </DialogTrigger>
            <DialogContent scrollable className="chat-task-tray">
                <DialogHeader className="chat-task-line">
                    <DialogTitle>对话和图片任务</DialogTitle>
                    <div className="chat-task-actions">
                        <Button variant="ghost" onClick={state.refresh}>
                            刷新任务
                        </Button>
                        <DialogClose render={<Button variant="ghost" />}>
                            关闭
                        </DialogClose>
                    </div>
                </DialogHeader>
                {state.error && <p role="alert">{state.error}</p>}
                {!state.tasks.length && !count && !state.error && (
                    <p role="status">暂无任务。后台对话和图片任务的进度与结果会显示在这里。</p>
                )}
                {count > 0 && (
                    <p className="chat-task-info">
                        关闭列表不会停止任务。{typeof Notification !== "undefined" &&
                            "通知仅在此 AI 窗口保留期间生效，任务结束时提醒一次，不显示正文。"}
                    </p>
                )}
                <ul>
                    {open && state.controls.map((task) => (
                        <li key={task.taskId} data-ask-task={task.taskId} data-ask-task-status={task.status}>
                            <div className="chat-task-line">
                                <strong>后台对话 · {task.taskId.slice(-6)}</strong>
                                <span>{labels[task.status]}</span>
                            </div>
                            <div className="chat-task-info">任务详情不可用，仍可停止任务。</div>
                            <div className="chat-task-actions"><StopTask state={state} task={task} /></div>
                        </li>
                    ))}
                    {open &&
                        state.tasks
                            .slice()
                            .sort(
                                (a, b) =>
                                    Number(isTaskActive(b.status)) -
                                        Number(isTaskActive(a.status)) ||
                                    b.createdAt - a.createdAt,
                            )
                            .map((task) => (
                                <Row
                                    key={task.taskId}
                                    task={task}
                                    state={state}
                                    {...scope}
                                    close={() => setOpen(false)}
                                    onOpen={(id, message) => {
                                        setOpen(false);
                                        onOpen(id, message);
                                    }}
                                />
                            ))}
                </ul>
            </DialogContent>
        </Dialog>
    );
}
