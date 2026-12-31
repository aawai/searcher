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
    image: "图片任务",
    action: "",
} as const;

type Operation = keyof typeof operationLabels | "modelNotice" | "recovered";
type Messages = Partial<Record<Operation, string>>;

/** Each visit has its own identity, including A → B → A and successive drafts at /ask. */
export function useAskFeedback(owner: string | null, routeId?: string) {
    const [draft, setDraft] = useState(0);
    const scope = useMemo(() => ({ owner, routeId, draft }), [owner, routeId, draft]);
    const [state, setState] = useState<{ scope: typeof scope; messages: Messages }>({ scope, messages: {} });
    if (state.scope !== scope) setState({ scope, messages: {} });
    const channel = useMemo(() => {
        function report(operation: Operation, message: string | null) {
            setState((previous) => {
                if (previous.scope !== scope || previous.messages[operation] === (message || undefined))
                    return previous;
                const messages = { ...previous.messages };
                if (message) messages[operation] = message;
                else delete messages[operation];
                return { scope, messages };
            });
        }
        const forOperation = (name: Operation) => (message: string | null) => report(name, message);
        return {
            report,
            action: forOperation("action"),
            read: forOperation("read"),
            history: forOperation("history"),
            send(message: string | null) {
                if (!message) report("recovered", null);
                report("send", message);
            },
            modelNotice: forOperation("modelNotice"),
            newDraft: () => setDraft((current) => current + 1),
        };
    }, [scope]);
    return { channel, messages: state.scope === scope ? state.messages : {} };
}

export type AskFeedback = ReturnType<typeof useAskFeedback>;
