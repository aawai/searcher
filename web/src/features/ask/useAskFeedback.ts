import { useMemo, useState } from "react";

export const operationLabels = {
    open: "打开对话",
    read: "更新对话",
    history: "更新历史",
    send: "发送",
    lease: "临时对话",
    stop: "停止生成",
    defaults: "个人检索设置",
    model: "读取模型",
    edit: "保存对话",
    remove: "删除对话",
    restore: "恢复对话",
    mode: "保留历史",
    preferences: "检索默认值",
    action: "",
} as const;

type Operation = keyof typeof operationLabels | "modelNotice" | "recovered";
type Messages = Partial<Record<Operation, string>>;

/** Each visit has its own identity, including A → B → A and successive drafts at /ask. */
export function useAskFeedback(owner: string | null, routeId?: string) {
    const [draft, setDraft] = useState(0);
    const scope = useMemo(() => ({ owner, routeId, draft }), [owner, routeId, draft]);
    const [state, setState] = useState<{ scope: typeof scope; messages: Messages; stopTaskId?: string }>({ scope, messages: {} });
    if (state.scope !== scope) setState({ scope, messages: {} });
    const channel = useMemo(() => {
        function update(operation: Operation, message: string | null, taskId?: string, checking = false) {
            setState((previous) => {
                if (previous.scope !== scope) return previous;
                if (operation === "stop" && (!message || checking) && previous.stopTaskId !== taskId) return previous;
                const stopTaskId = operation === "stop" ? (message ? taskId : undefined) : previous.stopTaskId;
                if (previous.messages[operation] === (message || undefined) && stopTaskId === previous.stopTaskId) return previous;
                const messages = { ...previous.messages };
                if (message) messages[operation] = message;
                else delete messages[operation];
                return { scope, messages, stopTaskId };
            });
        }
        const report = (name: Exclude<Operation, "stop">, message: string | null) => update(name, message);
        const forOperation = (name: Exclude<Operation, "stop">) => (message: string | null) => report(name, message);
        return {
            report,
            stop: (taskId: string, message: string | null) => update("stop", message, taskId),
            stopCheckFailed: (taskId: string, message: string) => update("stop", message, taskId, true),
            action: forOperation("action"),
            read: forOperation("read"),
            history: forOperation("history"),
            send: forOperation("send"),
            modelNotice: forOperation("modelNotice"),
            newDraft: () => setDraft((current) => current + 1),
        };
    }, [scope]);
    return { channel, messages: state.scope === scope ? state.messages : {},
        stopTaskId: state.scope === scope ? state.stopTaskId : undefined };
}

export type AskFeedback = ReturnType<typeof useAskFeedback>;
