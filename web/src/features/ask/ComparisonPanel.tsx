import { useAiSubmission } from "../../lib/use-ai-submission.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
    AiConversationDto,
    AiMessageDto,
    AiModelDto,
} from "@shared/ai/types.ts";
import type { SourceVersion } from "@shared/ai/sources.ts";
import { modelCapacity } from "@shared/ai/model-capabilities.ts";
import {
    comparisonModes,
    type ComparisonMode,
    type ComparisonRequest,
    type ComparisonProgress,
    type ComparisonView,
} from "@shared/ai/comparison.ts";
import { visibleMessageText } from "@shared/ai/projection.ts";
import { attemptUsage } from "./usage-display.ts";
import { isTaskActive, type TaskSnapshot } from "@shared/ai/tasks.ts";
import { api, ApiError, json } from "../../lib/api.ts";
import { createRandomId } from "../../lib/random-id.ts";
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
    Select,
    SelectContent,
    SelectTrigger,
    SelectItem,
} from "../../components/ui/select.tsx";
import { Tabs, TabsList, TabsTrigger } from "../../components/ui/tabs.tsx";
import "./comparison-panel.css";

import { useAiAccess } from "./ai-access.tsx";

interface Props {
    conversation: AiConversationDto;
    models: readonly AiModelDto[];
    messages: readonly AiMessageDto[];
    sources: readonly SourceVersion[];
    onOpen: (conversationId: string, messageId: string) => void;
}
export function ComparisonPanel(props: Props) {
    const [open, setOpen] = useState(false);
    const [retryKeys] = useState(() => new Map<string, string>());
    const [denial, setDenial] = useState<Denial>();
    function dismissDenial() {
        // Keep the generation stable: acknowledging an error must not reset a new selection.
        setDenial((last) => last?.message ? { ...last, message: "" } : last);
    }
    return (
        <>
            <Button
                variant="ghost"
                size="sm"
                data-ask-action="compare"
                onClick={() => setOpen(true)}
            >
                比较回答
            </Button>
            <Dialog open={open} onOpenChange={(next) => {
                setOpen(next);
                if (!next) dismissDenial();
            }}>
                <DialogContent scrollable className="ask-comparison">
                    <DialogHeader className="flex items-center justify-between gap-2">
                        <DialogTitle>比较回答</DialogTitle>
                        <DialogClose>关闭</DialogClose>
                    </DialogHeader>
                    {open && (
                        <Questions
                            key={JSON.stringify([props.conversation.userId, props.conversation.id, props.conversation.spaceId])}
                            {...props}
                            retryKeys={retryKeys}
                            denial={denial}
                            dismissDenial={dismissDenial}
                            onDenied={(questionId, message) => setDenial((last) => ({
                                questionId, message, generation: (last?.generation ?? 0) + 1,
                            }))}
                            onOpen={(id, mid) => {
                                setOpen(false);
                                props.onOpen(id, mid);
                            }}
                        />
                    )}
                </DialogContent>
            </Dialog>
        </>
    );
}
type Denial = { questionId: string; message: string; generation: number };
type ComparisonSession = Props & {
    retryKeys: Map<string, string>;
    denial?: Denial;
    dismissDenial: () => void;
    onDenied: (questionId: string, message: string) => void;
};
function Questions(props: ComparisonSession) {
    const questions = props.messages.filter(
        (m) =>
            m.role === "user" &&
            !m.excluded &&
            !m.sideThreadId &&
            m.status === "complete",
    );
    const active = props.messages.find(
        (m) => m.id === props.conversation.activeLeafMessageId,
    );
    const [selected, setId] = useState<string>();
    const activeId =
        active?.role === "user" ? active.id : active?.parentMessageId;
    const id =
        questions.find((q) => q.id === selected)?.id ??
        questions.find((q) => q.id === activeId)?.id ??
        questions.at(-1)?.id;
    if (id !== selected) setId(id);
    if (!id) return <p>先在对话中提出一个问题，再选择模型比较回答。</p>;
    const snapshotKey = JSON.stringify([
        props.denial?.questionId === id ? props.denial.generation : 0,
        id, props.conversation.spaceId, props.conversation.revision, props.conversation.branchRevision,
        props.messages.filter((m) => m.parentMessageId === id && m.excluded).map((m) => m.id),
        props.sources.map((s) => [s.sourceId, s.versionId, s.revision, s.available, s.current, s.spaceId]),
    ]);
    const items = questions.map((q, i) => ({
        value: q.id,
        label: `第 ${i + 1} 问 · ${visibleMessageText(q).slice(0, 56) || new Date(q.createdAt).toLocaleString()}`,
    }));
    return (
        <>
            <Select
                items={items}
                value={id}
                onValueChange={(value) => {
                    if (value) setId(value);
                }}
            >
                <SelectTrigger aria-label="选择问题">
                    {items.find((item) => item.value === id)?.label}
                </SelectTrigger>
                <SelectContent>
                    {items.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                            {item.label}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
            <Comparison key={snapshotKey} {...props} questionId={id} />
        </>
    );
}
function toggle(ids: string[], id: string) {
    return ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id];
}
function failure(e: unknown) {
    return e instanceof Error ? e.message : "请求失败，请刷新核对";
}
const states = {
    queued: "等待中",
    running: "生成中",
    cancel_requested: "正在停止",
    failed: "失败",
    cancelled: "已停止",
    partial: "部分完成",
    succeeded: "已完成",
    unknown: "结果未知，可能已执行，请勿重复提交",
};
function TaskDetails({
    task,
    cancel,
}: {
    task: TaskSnapshot;
    cancel: () => void;
}) {
    const progress = task.progress as ComparisonProgress | null;
    return (
        <section>
            <strong>
                {progress ? comparisonModes[progress.mode] : "比较"} ·{" "}
                {states[task.status]}
            </strong>
            {isTaskActive(task.status) && (
                <Button
                    size="sm"
                    variant="ghost"
                    disabled={task.status === "cancel_requested"}
                    onClick={cancel}
                >
                    停止
                </Button>
            )}
            {task.reason && <p>{task.reason}</p>}
            {progress?.children.map((child) => (
                <p key={child.providerId + ":" + child.modelId}>
                    {child.providerName} / {child.modelId} ·{" "}
                    {child.error ??
                        (child.messageId
                            ? "已保存"
                            : isTaskActive(task.status)
                              ? "等待结果"
                              : "缺席")}
                </p>
            ))}
            {task.attempts.map((attempt) => (
                <p key={attempt.attemptId}>
                    {attempt.providerId} / {attempt.modelId} · {attemptUsage(attempt)}
                </p>
            ))}
        </section>
    );
}
function Comparison({
    conversation,
    models,
    sources,
    onOpen,
    questionId,
    retryKeys,
    denial,
    dismissDenial,
    onDenied,
}: ComparisonSession & { questionId: string }) {
    const mounted = useRef(false);
    useLayoutEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    const [view, setView] = useState<ComparisonView>();
    const can = useAiAccess();
    const canSend =
        can("comparison", "send") &&
        (!conversation.spaceId || can("spaces", "send"));
    const submissionSignal = useAiSubmission(canSend);
    const canContinue = can("chat", "write");
    const [requestedMode, setMode] = useState<ComparisonMode | "local">(
        "local",
    );
    const mode = canSend ? requestedMode : "local";
    const [targets, setTargets] = useState<string[]>([]);
    const [answers, setAnswers] = useState<string[]>([]);
    const [selection, setSelected] = useState<string[]>([]);
    const canUseSources = can("knowledge", "send");
    const selected = canUseSources ? selection : [];
    const [consent, setConsent] = useState("");
    const [actionError, setActionError] = useState("");
    const [loadError, setLoadError] = useState("");
    const error = actionError || (denial?.questionId === questionId ? denial.message : "");
    function clearActionError() {
        setActionError("");
        if (denial?.questionId === questionId && denial.message) dismissDenial();
    }
    const [busy, setBusy] = useState(false);
    const [refresh, setRefresh] = useState(0);
    const path = `/api/ai/comparisons/${encodeURIComponent(conversation.id)}/${encodeURIComponent(questionId)}`;
    const active = view?.tasks.find((t) => isTaskActive(t.status));
    const deadline = view?.tasks.reduce((earliest, task) =>
        Math.min(earliest, task.expiresAt ?? Infinity), Infinity);
    useEffect(() => {
        if (deadline === undefined || deadline === Infinity) return;
        const timer = setTimeout(() => {
            setView((current) => current && ({
                ...current,
                tasks: current.tasks.filter((t) => t.expiresAt === undefined || t.expiresAt > deadline),
            }));
        }, deadline - Date.now());
        return () => clearTimeout(timer);
    }, [deadline]);
    useEffect(() => {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        async function load() {
            try {
                const next = await api<ComparisonView>(path, {
                    signal: controller.signal,
                });
                if (controller.signal.aborted) return;
                setLoadError("");
                const now = Date.now();
                next.tasks = next.tasks.filter((t) => t.expiresAt === undefined || t.expiresAt > now);
                setView(next);
                if (next.tasks.some((t) => isTaskActive(t.status)))
                    timer = setTimeout(load, 1500);
            } catch (e) {
                if (!controller.signal.aborted) {
                    setView(undefined);
                    reset();
                    setLoadError(failure(e));
                }
            }
        }
        void load();
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [path, refresh]);
    async function act(fn: () => Promise<void>) {
        setBusy(true);
        clearActionError();
        try {
            await fn();
        } catch (e) {
            if (e instanceof ApiError && (e.code === 403 || e.code === 404))
                onDenied(questionId, failure(e));
            else setActionError(failure(e));
        } finally {
            setBusy(false);
        }
    }
    function renderTask(task: TaskSnapshot) {
        return (
            <TaskDetails
                key={task.taskId}
                task={task}
                cancel={() =>
                    void act(async () => {
                        await api(
                            `/api/ai/tasks/${task.taskId}/cancel`,
                            json("POST", {}),
                        );
                        setRefresh((n) => n + 1);
                    })
                }
            />
        );
    }
    const reload = (
        <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
                clearActionError();
                setLoadError("");
                setConsent("");
                setRefresh((n) => n + 1);
            }}
        >
            刷新
        </Button>
    );
    if (!view)
        return loadError || error ? (
            <p role="alert">
                {error} {loadError !== error && loadError} {reload}
            </p>
        ) : (
            <p>加载中…</p>
        );
    const { question } = view;
    const forwarding = mode === "review" || mode === "synthesis";
    const options = models.filter(
        (m) =>
            m.configurationId &&
            m.enabled &&
            m.visibleToUsers &&
            m.providerEnabled !== false &&
            m.supportsText &&
            m.supportsStreaming &&
            m.capabilityStates?.chat.effective !== false,
    );
    const recipients = options.filter((m) => targets.includes(m.id));
    const material = !canUseSources
        ? []
        : sources.filter(
              (s) =>
                  s.available &&
                  s.current &&
                  s.chunks > 0 &&
                  !s.gaps.length &&
                  (!conversation.spaceId || s.spaceId === conversation.spaceId),
          );
    const chosen = material.filter((s) => selected.includes(s.sourceId));
    const included = view.answers.filter((a) => answers.includes(a.id));
    const payload: ComparisonRequest | null =
        mode === "local"
            ? null
            : {
                  conversationId: conversation.id,
                  expectedRevision: view.revision,
                  expectedBranchRevision: view.branchRevision,
                  mode,
                  question: { id: question.id, digest: question.digest },
                  targets: recipients.map((m) => ({
                      modelPk: m.id,
                      configurationId: m.configurationId!,
                  })),
                  answers: forwarding
                      ? included.map(({ id, digest }) => ({ id, digest }))
                      : [],
                  sources: chosen.map(({ sourceId, versionId, revision }) => ({
                      sourceId,
                      versionId,
                      revision,
                  })),
                  allowForwarding: forwarding,
              };
    const signature = JSON.stringify(payload);
    const ready =
        recipients.length >= (mode === "parallel" ? 2 : 1) &&
        recipients.length === targets.length &&
        chosen.length === selected.length &&
        (!forwarding ||
            (included.length > 0 && included.length === answers.length));
    function reset() {
        setTargets([]);
        setAnswers([]);
        setSelected([]);
        setConsent("");
    }
    async function send() {
        if (!payload || !ready || consent !== signature) return;
        const requestKey = retryKeys.get(signature) ?? createRandomId();
        retryKeys.set(signature, requestKey);
        const task = await api<TaskSnapshot>(
            "/api/ai/tasks",
            {
                ...json("POST", { kind: "comparison", requestKey, payload }),
                signal: submissionSignal(),
            },
        );
        if (retryKeys.get(signature) === requestKey) retryKeys.delete(signature);
        reset();
        setMode("local");
        setView((current) => current && ({
            ...current,
            tasks: [task, ...current.tasks.filter((t) => t.taskId !== task.taskId)],
        }));
        setRefresh((n) => n + 1);
    }
    return (
        <div className="comparison-scroll">
            <details>
                <summary>查看完整问题</summary>
                <p className="comparison-text">{question.text}</p>
            </details>
            {canSend && (
                <Tabs
                    value={mode}
                    onValueChange={(next) => {
                        reset();
                        setMode(next as ComparisonMode | "local");
                    }}
                >
                    <TabsList aria-label="比较方式">
                        <TabsTrigger value="local" data-comparison-mode="local">
                            并排查看
                        </TabsTrigger>
                        {Object.entries(comparisonModes).map(
                            ([value, label]) => (
                                <TabsTrigger
                                    key={value}
                                    value={value}
                                    data-comparison-mode={value}
                                >
                                    {label}
                                </TabsTrigger>
                            ),
                        )}
                    </TabsList>
                </Tabs>
            )}
            {mode === "local" && (
                <p>
                    仅查看同一问题的回答，不发送给模型。
                    {canContinue && "选定后，下一轮沿该分支继续。"}
                    {reload}
                </p>
            )}
            {view.tasks[0] && renderTask(view.tasks[0])}
            {view.tasks.length > 1 && (
                <details>
                    <summary>此前调用与消耗</summary>
                    {view.tasks.slice(1).map(renderTask)}
                </details>
            )}
            {mode !== "parallel" && (
                <div className="comparison-answers">
                    {!view.answers.length && (
                        <p>
                            还没有可比较的文字回答。
                            {canSend && "选择「并行回答」生成候选。"}
                        </p>
                    )}
                    {view.answers.map((a, i) => (
                        <article key={a.id} data-comparison-answer={a.id}>
                            <label>
                                {forwarding && (
                                    <Checkbox
                                        aria-label={`转发回答 ${i + 1}`}
                                        checked={answers.includes(a.id)}
                                        disabled={
                                            busy ||
                                            (answers.length >= 12 &&
                                                !answers.includes(a.id))
                                        }
                                        onCheckedChange={() => {
                                            setConsent("");
                                            setAnswers(toggle(answers, a.id));
                                        }}
                                    />
                                )}
                                <strong>
                                    回答 {i + 1} ·{" "}
                                    {a.providerName ?? "原服务商"} /{" "}
                                    {a.modelId ?? "未知模型"}
                                </strong>
                            </label>
                            <p>
                                {a.mode && comparisonModes[a.mode]} 输入{" "}
                                {a.inputTokens ?? "未知"} / 输出{" "}
                                {a.outputTokens ?? "未知"} token
                            </p>
                            {!!a.used?.length && (
                                <p>
                                    引用顺序：
                                    {a.used
                                        .map((id) => {
                                            const n = view.answers.findIndex(
                                                (x) => x.id === id,
                                            );
                                            return n < 0
                                                ? "不可用"
                                                : `回答 ${n + 1}`;
                                        })
                                        .join("、")}
                                </p>
                            )}
                            {!!a.missing?.length && (
                                <p>缺席：{a.missing.join("、")}</p>
                            )}
                            <p className="comparison-text">{a.text}</p>
                            {canContinue && !forwarding && (
                                <Button
                                    data-ask-action="comparison-continue"
                                    disabled={busy}
                                    onClick={() =>
                                        void act(async () => {
                                            await api(
                                                `/api/ai/conversations/${encodeURIComponent(conversation.id)}`,
                                                json("PATCH", {
                                                    activeLeafMessageId: a.id,
                                                    expectedBranchRevision:
                                                        view.branchRevision,
                                                }),
                                            );
                                            if (mounted.current)
                                                onOpen(conversation.id, a.id);
                                        })
                                    }
                                >
                                    沿回答 {i + 1} 继续
                                </Button>
                            )}
                        </article>
                    ))}
                </div>
            )}
            {payload && (
                <>
                    <fieldset disabled={busy}>
                        <legend>
                            接收模型（
                            {mode === "parallel"
                                ? "2 至 4 个"
                                : mode === "review"
                                  ? "1 至 4 个"
                                  : "1 个"}
                            ）
                        </legend>
                        {!options.length && (
                            <p>
                                没有可用的对话模型，请在设置中检查服务商和模型。
                            </p>
                        )}
                        {options.map((m) => (
                            <label key={m.id} data-comparison-target={m.id}>
                                <Checkbox
                                    checked={targets.includes(m.id)}
                                    disabled={
                                        targets.length >= 4 &&
                                        !targets.includes(m.id)
                                    }
                                    onCheckedChange={() => {
                                        setConsent("");
                                        setTargets(
                                            mode === "synthesis" &&
                                                !targets.includes(m.id)
                                                ? [m.id]
                                                : toggle(targets, m.id),
                                        );
                                    }}
                                />
                                {m.providerName ?? m.providerId} /{" "}
                                {m.displayName}（{m.modelId}）
                            </label>
                        ))}
                    </fieldset>
                    {!!material.length && (
                        <fieldset disabled={busy}>
                            <legend>额外资料（仅本次，发送全部文字）</legend>
                            {material.map((s) => (
                                <label key={s.sourceId}>
                                    <Checkbox
                                        checked={selected.includes(s.sourceId)}
                                        disabled={
                                            selected.length >= 20 &&
                                            !selected.includes(s.sourceId)
                                        }
                                        onCheckedChange={() => {
                                            setConsent("");
                                            setSelected(
                                                toggle(selected, s.sourceId),
                                            );
                                        }}
                                    />
                                    {s.title} · 第 {s.version} 版 ·{" "}
                                    {s.characters} 字符
                                </label>
                            ))}
                        </fieldset>
                    )}
                    <section>
                        <strong>发送范围</strong>
                        <p>
                            不附带其他历史、附件、记忆或空间背景。超限请减少所选内容。
                        </p>
                        {recipients.map((m) => (
                            <p key={m.id}>
                                {m.providerName ?? m.providerId} / {m.modelId}{" "}
                                接收：本次问题
                                {forwarding &&
                                    included.map(
                                        (a) =>
                                            `、回答 ${view.answers.indexOf(a) + 1}`,
                                    )}
                                {chosen.map(
                                    (s) => `、${s.title}（第 ${s.version} 版）`,
                                )}
                                。模型容量：
                                {modelCapacity(m.metadataJson) ?? "未知"}
                                。独立调用 1 次，最多 120 秒。
                            </p>
                        ))}
                        <label>
                            <Checkbox
                                data-ask-action="comparison-approve"
                                disabled={!ready || busy || !!active}
                                checked={ready && consent === signature}
                                onCheckedChange={(yes) =>
                                    setConsent(yes ? signature : "")
                                }
                            />
                            {forwarding
                                ? "允许将所选回答转发给上述模型（可能跨服务商）"
                                : "确认上述发送范围"}
                        </label>
                        <Button
                            variant="default"
                            disabled={
                                !ready ||
                                consent !== signature ||
                                busy ||
                                !!active
                            }
                            data-ask-action="comparison-send"
                            data-agent-confirm="向上述模型发送所选内容，可能产生费用"
                            onClick={() => void act(send)}
                        >
                            开始{comparisonModes[payload.mode]}
                        </Button>
                    </section>
                </>
            )}
            {error && (
                <p role="alert">
                    {error} {reload}
                </p>
            )}
        </div>
    );
}
