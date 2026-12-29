import { useState } from "react";
import { useSpaceResource } from "./space-resource.ts";
import {
    isTaskActive,
    type TaskAttempt,
    type TaskSnapshot,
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
import "./task-tray.css";

interface Props {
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
    unknown: "结果待核对",
};
const dates = new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
});
function cost(a: TaskAttempt) {
    const amount = (value: number) => value / 1_000_000 + " " + a.currency;
    if (a.costMicros === null && a.personalCostMicros != null)
        return "个人申报 " + amount(a.personalCostMicros);
    switch (a.status) {
        case "released":
            return "已释放预留";
        case "settled":
            return a.costMicros === null
                ? "费用未知"
                : "已结算 " +
                      amount(a.costMicros) +
                      (a.overLimit ? "（超出上限）" : "");
        case "unknown":
            return (
                "待对账" +
                (a.upperMicros === null
                    ? ""
                    : "，预留 " + amount(a.upperMicros))
            );
        default:
            return a.upperMicros === null
                ? "费用未知"
                : "已预留 " + amount(a.upperMicros);
    }
}
function notice(task: TaskSnapshot) {
    if (
        task.status === "unknown" ||
        task.attempts.some(
            (a) => a.status === "unknown" && a.personalCostMicros == null,
        )
    )
        return "调用可能已计费。请先核对用量和服务商账单，避免重复发送。";
    if (task.status === "failed") {
        switch (task.reason) {
            case "上轮未推进分支，已暂停，请确认分支后重新提交":
                return "上轮未推进分支，续问已暂停。请回原分支核对后再发送。";
            case "并发额度为零，已暂停":
                return "并发额度为零，任务已暂停。";
            default:
                return "请核对分支、模型授权与预算后再发送。";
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
function Row({
    task,
    cancel,
    onOpen,
}: {
    task: TaskSnapshot;
    cancel: ChatTaskState["cancel"];
    onOpen: Props["onOpen"];
}) {
    const [stopping, setStopping] = useState(false),
        [error, setError] = useState(false);
    const progress = chatProgress(task),
        meta = progress?.meta;
    const message = task.resultId ?? meta?.userMessageId;
    const warning = notice(task);
    const active = isTaskActive(task.status);
    return (
        <li data-ask-task={task.taskId} data-ask-task-status={task.status}>
            <div className="chat-task-line">
                <strong>{meta?.title || task.modelId}</strong>
                <span>
                    {labels[task.status]}
                    {active && progress?.text
                        ? " · " + progress.text.length + " 字符"
                        : ""}
                </span>
            </div>
            <div className="chat-task-info">
                {dates.format(task.createdAt)}
                {meta?.title ? " · " + task.modelId : ""}
                {meta?.temporaryLease ? " · 临时对话" : ""}
            </div>
            {task.attempts.map((a) => (
                <div key={a.attemptId} className="chat-task-info">
                    {cost(a)}
                    {a.outputTokens !== null
                        ? " · 输出 " + a.outputTokens + " token"
                        : ""}
                </div>
            ))}
            {warning && <p>{warning}</p>}
            {!active && task.status !== "succeeded" && (
                <Question id={task.taskId} />
            )}
            {error && active && <p role="alert">未能确认停止，请刷新任务。</p>}
            <div className="chat-task-actions">
                {task.conversationId && (
                    <Button
                        variant="ghost"
                        data-ask-action="open-task"
                        onClick={() => onOpen(task.conversationId!, message)}
                    >
                        {task.resultId
                            ? "打开结果"
                            : message
                              ? "回原分支"
                              : "打开对话"}
                    </Button>
                )}
                {active && task.status !== "cancel_requested" && (
                    <Button
                        variant="ghost-danger"
                        data-ask-action="cancel-task"
                        disabled={stopping}
                        onClick={async () => {
                            setStopping(true);
                            setError(false);
                            try {
                                await cancel(task.taskId);
                            } catch {
                                setError(true);
                            } finally {
                                setStopping(false);
                            }
                        }}
                    >
                        {task.status === "queued" ? "取消排队" : "停止"}
                    </Button>
                )}
            </div>
        </li>
    );
}
export function TaskTray({ state, onOpen }: Props) {
    const [open, setOpen] = useState(false);
    const count = state.tasks.filter((t) => isTaskActive(t.status)).length;
    if (!open && !state.tasks.length && !state.error) return null;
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
                任务{count ? " " + count : ""}
                {state.error ? " · 中断" : ""}
            </DialogTrigger>
            <DialogContent scrollable className="chat-task-tray">
                <DialogHeader className="chat-task-line">
                    <DialogTitle>对话任务</DialogTitle>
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
                {!state.tasks.length && !state.error && (
                    <p role="status">暂无可见任务</p>
                )}
                <ul>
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
                                    cancel={state.cancel}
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
