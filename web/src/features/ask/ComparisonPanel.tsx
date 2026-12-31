import { useAiSubmission } from "../../lib/use-ai-submission.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useArtifactSession } from "./save-to-note.ts";
import { answerIdentity, ComparisonReader } from "./ComparisonReader.tsx";
import type {
    AiConversationDto,
    AiMessageDto,
    AiModelDto,
} from "@shared/ai/types.ts";
import type { SourceVersion } from "@shared/ai/sources.ts";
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
    authorizationEpoch?: number;
    readingLeaf?: string | null;
    returnFocus?: React.RefObject<HTMLTextAreaElement | null>;
    sourceError?: React.ReactNode;
    onContinue: (answerId: string) => void;
    onSubmitted?: (task: TaskSnapshot) => void;
}
export function ComparisonPanel({ open, onClose, returnFocus, ...props }: Props & {
    open: boolean;
    onClose: () => void;
}) {
    const continuing = useRef(false);
    useEffect(() => {
        if (open) continuing.current = false;
    }, [open]);
    const [retryKeys] = useState(() => new Map<string, string>());
    const [denial, setDenial] = useState<Denial>();
    function dismissDenial() {
        // Keep the generation stable: acknowledging an error must not reset a new selection.
        setDenial((last) => last?.message ? { ...last, message: "" } : last);
    }
    return (
        <Dialog open={open} onOpenChange={(next) => {
            if (!next) {
                dismissDenial();
                onClose();
            }
        }}>
            <DialogContent scrollable className="ask-comparison"
                finalFocus={() => continuing.current ? returnFocus?.current : undefined}>
                <DialogHeader className="flex items-center justify-between gap-2">
                    <DialogTitle>比较回答</DialogTitle>
                    <DialogClose>关闭</DialogClose>
                </DialogHeader>
                {open && (
                    <Questions
                        key={JSON.stringify([props.conversation.userId, props.conversation.id, props.conversation.spaceId])}
                        {...props}
                        onContinue={(id) => {
                            continuing.current = true;
                            props.onContinue(id);
                        }}
                        retryKeys={retryKeys}
                        denial={denial}
                        dismissDenial={dismissDenial}
                        onDenied={(questionId, message) => setDenial((last) => ({
                            questionId, message, generation: (last?.generation ?? 0) + 1,
                        }))}
                    />
                )}
            </DialogContent>
        </Dialog>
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
        (m) => m.id === (props.readingLeaf ?? props.conversation.activeLeafMessageId),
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
    const generation = props.denial?.questionId === id ? props.denial.generation : 0;
    const items = questions.map((q, i) => ({
        value: q.id,
        label: `第 ${i + 1} 问 · ${visibleMessageText(q).slice(0, 56) || new Date(q.createdAt).toLocaleString("zh-CN")}`,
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
                <SelectTrigger className="touch-target" data-hit-axis="y" aria-label="选择问题">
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
            <Comparison key={JSON.stringify([id, generation])} {...props} questionId={id} />
        </>
    );
}
type QuestionProps = ComparisonSession & { questionId: string };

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
function uncertain(task: TaskSnapshot) {
    return task.status === "unknown" || task.attempts.some((a) => a.status === "unknown" || a.receiptConflict);
}
function TaskDetails({ task }: { task: TaskSnapshot }) {
    const progress = task.progress as ComparisonProgress | null;
    return (
        <section>
            <strong>
                {progress ? comparisonModes[progress.mode] : "比较"} ·{" "}
                {states[uncertain(task) ? "unknown" : task.status]}
            </strong>
            {task.reason && <p>{task.reason}</p>}
            {task.status === "partial" && (
                <p>部分模型未完成。可在并排查看中沿已保存的回答继续，不会自动重试。</p>
            )}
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
            {task.attempts.map((attempt) => {
                const target = progress?.children.find((child) =>
                    child.providerId === attempt.providerId && child.modelId === attempt.modelId);
                return (
                    <p key={attempt.attemptId}>
                        {target?.providerName ?? "原服务商"} / {attempt.modelId} · {attemptUsage(attempt)}
                        {attempt.receiptConflict ? " · 回执冲突" : attempt.status === "unknown" && " · 结果未知"}
                    </p>
                );
            })}
        </section>
    );
}
function Comparison({
    conversation,
    authorizationEpoch,
    messages,
    models,
    sources,
    sourceError,
    readingLeaf,
    onContinue,
    onSubmitted,
    questionId,
    retryKeys,
    denial,
    dismissDenial,
    onDenied,
}: QuestionProps) {
    const session = useArtifactSession();
    const documents = session?.documentEvents;
    const [documentEpoch, setDocumentEpoch] = useState(0);
    useLayoutEffect(() => {
        if (!documents) return;
        const invalidate = () => setDocumentEpoch((n) => n + 1);
        const locks = documents.subscribeLock(invalidate);
        // Ordinary saves can invalidate transitive document references not exposed by ComparisonView.
        const updates = documents.subscribeAll(invalidate);
        return () => { locks(); updates(); };
    }, [documents]);
    // ReplayAccess can redact linked conversations and documents without changing this branch.
    // Withdraw the snapshot, not the reader's position, setup choices or pending submission.
    const snapshotKey = JSON.stringify([
        authorizationEpoch, documentEpoch, session?.generation, conversation.revision, conversation.branchRevision,
        messages.filter((m) => m.parentMessageId === questionId && m.excluded).map((m) => m.id),
    ]);
    const [loadedKey, setLoadedKey] = useState(snapshotKey);
    const [view, setView] = useState<ComparisonView>();
    const [positions] = useState(() => new Map<string, number>());
    const [pair, setPair] = useState<string[]>([]);
    const can = useAiAccess();
    const canSend =
        can("comparison", "send") &&
        (!conversation.spaceId || can("spaces", "send"));
    const submissionSignal = useAiSubmission(canSend);
    const [requestedMode, setMode] = useState<ComparisonMode | "local">(
        "local",
    );
    const mode = canSend ? requestedMode : "local";
    const canUseSources = can("knowledge", "send");
    const [actionError, setActionError] = useState("");
    const [loadError, setLoadError] = useState("");
    if (loadedKey !== snapshotKey) {
        setLoadedKey(snapshotKey);
        setView(undefined);
        setLoadError("");
    }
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
    useLayoutEffect(() => {
        if (session === null) return;
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        async function load() {
            try {
                const next = await api<ComparisonView>(path, {
                    expectedUserId: conversation.userId,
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
                    setLoadError(failure(e));
                }
            }
        }
        // The window can mount and dispose an initial render in the same commit.
        queueMicrotask(() => { if (!controller.signal.aborted) void load(); });
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [conversation.userId, path, refresh, session, snapshotKey]);
    async function act(fn: () => Promise<void>) {
        setBusy(true);
        clearActionError();
        try {
            await fn();
        } catch (e) {
            if (e instanceof ApiError && (e.code === 403 || e.code === 404 || e.code === 409))
                onDenied(questionId, failure(e));
            else setActionError(failure(e));
        } finally {
            setBusy(false);
        }
    }
    const reload = (
        <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
                clearActionError();
                setLoadError("");
                setRefresh((n) => n + 1);
            }}
        >
            刷新
        </Button>
    );
    const unknown = view?.tasks.some(uncertain) ?? false;
    const setup = mode !== "local" && (
        <ComparisonSetup key="setup" view={view} conversation={conversation} sources={sources} sourceError={sourceError}
            models={models} mode={mode} setMode={setMode} busy={busy} canUseSources={canUseSources}
            blocked={!!active || unknown} onSubmit={(payload) => void act(() => submit(payload))} />
    );
    if (!view)
        return <>{loadError || error ? (
            <p role="alert">
                {error} {loadError !== error && loadError} {reload}
            </p>
        ) : (
            <p>加载中…</p>
        )}{setup}</>;
    const { question, tasks, answers } = view;
    const latest = tasks[0];
    const progress = latest?.progress as ComparisonProgress | null;
    const missing = progress?.children.filter((child) => !child.messageId && !active) ?? [];
    async function submit(payload: ComparisonRequest) {
        if (busy || active || unknown || !canSend) return;
        const signature = JSON.stringify(payload);
        const requestKey = retryKeys.get(signature) ?? createRandomId();
        retryKeys.set(signature, requestKey);
        const task = await api<TaskSnapshot>("/api/ai/tasks", {
            ...json("POST", { kind: "comparison", requestKey, payload }),
            signal: submissionSignal(),
        });
        if (retryKeys.get(signature) === requestKey) retryKeys.delete(signature);
        onSubmitted?.(task);
        setMode("local");
        setPair([]);
        setView((current) => current && ({
            ...current,
            tasks: [task, ...current.tasks.filter((t) => t.taskId !== task.taskId)],
        }));
        setRefresh((n) => n + 1);
    }
    return (
        <>
            <div className="comparison-actions">
                <details>
                    <summary className="touch-target" data-hit-axis="y">完整问题</summary>
                    <p className="comparison-text">{question.text}</p>
                </details>
                {reload}
                {canSend && (
                    <Button disabled={busy || (!setup && unknown)} data-ask-action={setup ? "compare-read" : "compare-setup"}
                        onClick={() => setMode(setup ? "local" : "parallel")}>
                        {setup ? "返回阅读" : "发起比较"}
                    </Button>
                )}
            </div>
            {(active || unknown || error || (latest && latest.status !== "succeeded") || !!missing.length) && (
                <div className="comparison-notices">
                    {unknown && <p role="alert">{tasks.some((task) => task.attempts.some((a) => a.receiptConflict)) && "回执冲突。"}
                        {states.unknown}，请核实调用详情。</p>}
                    {active && <p role="status">{states[active.status]}{" "}
                        <Button size="sm" disabled={busy || active.status === "cancel_requested"}
                            onClick={() => void act(async () => {
                                await api(`/api/ai/tasks/${active.taskId}/cancel`, json("POST", {}));
                                setRefresh((n) => n + 1);
                            })}>停止</Button>
                    </p>}
                    {latest && !isTaskActive(latest.status) && !uncertain(latest) && latest.status !== "succeeded" && (
                        <p role="status">{progress && comparisonModes[progress.mode]} · {states[latest.status]} {latest.reason}</p>
                    )}
                    {!!missing.length && <p>缺席：{missing.map((child) => child.providerName + " / " + child.modelId).join("、")}</p>}
                    {error && <p role="alert">{error}</p>}
                </div>
            )}
            {setup || (answers.length ? (
                <ComparisonReader answers={answers} models={models} positions={positions} pair={pair} onPair={setPair}
                    readingLeaf={readingLeaf ?? conversation.activeLeafMessageId} onContinue={onContinue} />
            ) : (
                <p>还没有可比较的完整文字回答。{canSend && !active && !unknown && "可发起比较，让多个模型独立回答。"}</p>
            ))}
            {!!tasks.length && (
                <details className="comparison-history">
                    <summary className="touch-target" data-hit-axis="y">调用详情（{tasks.length}）</summary>
                    {tasks.map((task) => <TaskDetails key={task.taskId} task={task} />)}
                </details>
            )}
        </>
    );
}

function ComparisonSetup({
    view, mode, setMode, busy, blocked, onSubmit, conversation, models, canUseSources, sources, sourceError,
}: Pick<Props, "conversation" | "models" | "sources" | "sourceError"> & {
    view: ComparisonView | undefined;
    mode: ComparisonMode;
    setMode: (value: ComparisonMode) => void;
    busy: boolean;
    blocked: boolean;
    canUseSources: boolean;
    onSubmit: (payload: ComparisonRequest) => void;
}) {
    const forwarding = mode !== "parallel";
    const [targets, setTargets] = useState<string[]>([]);
    const [answers, setAnswers] = useState<string[]>([]);
    const [selected, setSelected] = useState<string[]>([]);
    const [changed, setChanged] = useState(false);
    const [questionDigest, setQuestionDigest] = useState(view?.question.digest);
    if (!view) return null;
    const { question } = view;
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
    function recipientKey(m: AiModelDto) {
        return JSON.stringify([m.id, m.providerId, m.providerName, m.modelId, m.displayName, m.configurationId]);
    }
    function sourceKey(s: SourceVersion) {
        return JSON.stringify([s.sourceId, s.versionId, s.revision, s.spaceId, s.title]);
    }
    function answerKey(a: ComparisonView["answers"][number]) {
        return JSON.stringify([a.id, a.digest, a.providerName]);
    }
    const recipients = options.filter((m) => targets.includes(recipientKey(m)));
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
    const chosen = material.filter((s) => selected.includes(sourceKey(s)));
    const included = view.answers.filter((a) => answers.includes(answerKey(a)));
    const payload: ComparisonRequest = {
        conversationId: conversation.id,
        expectedRevision: view.revision,
        expectedBranchRevision: view.branchRevision,
        mode,
        question: { id: question.id, digest: question.digest },
        targets: recipients.map((m) => ({ modelPk: m.id, configurationId: m.configurationId! })),
        answers: forwarding ? included.map(({ id, digest }) => ({ id, digest })) : [],
        sources: chosen.map(({ sourceId, versionId, revision }) => ({ sourceId, versionId, revision })),
        allowForwarding: forwarding,
    };
    if (questionDigest !== question.digest || recipients.length !== targets.length ||
        chosen.length !== selected.length || included.length !== answers.length) {
        setQuestionDigest(question.digest);
        setChanged(true);
        reset();
    }
    const ready = recipients.length >= (mode === "parallel" ? 2 : 1) && (!forwarding || included.length > 0);
    function reset() {
        setTargets([]);
        setAnswers([]);
        setSelected([]);
    }
    return (
        <div className="comparison-scroll">
            <p className="comparison-text">{question.text}</p>
            <Tabs value={mode} onValueChange={(next) => {
                if (!next || next === mode) return;
                reset();
                setChanged(false);
                setMode(next as ComparisonMode);
            }}>
                <TabsList aria-label="比较方式">
                    {Object.entries(comparisonModes).map(([value, label]) => (
                        <TabsTrigger key={value} value={value} data-comparison-mode={value} disabled={busy}>
                            {label}
                        </TabsTrigger>
                    ))}
                </TabsList>
            </Tabs>
            {changed && <p role="alert">发送范围有变化，已清除原选择。请重新核对。</p>}
            {sourceError}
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
                            checked={targets.includes(recipientKey(m))}
                            disabled={
                                targets.length >= 4 &&
                                !targets.includes(recipientKey(m))
                            }
                            onCheckedChange={() => {
                                setChanged(false);
                                setTargets(
                                    mode === "synthesis" &&
                                        !targets.includes(recipientKey(m))
                                        ? [recipientKey(m)]
                                        : toggle(targets, recipientKey(m)),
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
                        <label key={s.sourceId} data-comparison-source={s.sourceId}>
                            <Checkbox
                                checked={selected.includes(sourceKey(s))}
                                disabled={
                                    selected.length >= 20 &&
                                    !selected.includes(sourceKey(s))
                                }
                                onCheckedChange={() => {
                                    setSelected(
                                        toggle(selected, sourceKey(s)),
                                    );
                                }}
                            />
                            {s.title} · 第 {s.version} 版 ·{" "}
                            {s.characters} 字符
                        </label>
                    ))}
                </fieldset>
            )}
            {forwarding ? (
                <fieldset disabled={busy}>
                    <legend>转发回答（最多 12 份）</legend>
                    {!view.answers.length && <p>没有可转发的回答，请先使用并行回答。</p>}
                    {view.answers.map((answer, i) => {
                        const key = answerKey(answer);
                        const checked = answers.includes(key);
                        return (
                            <div key={answer.id}>
                                <label>
                                    <Checkbox aria-label={`转发回答 ${i + 1}`} data-comparison-forward={answer.id}
                                        checked={checked} disabled={!checked && answers.length >= 12}
                                        onCheckedChange={() => setAnswers(toggle(answers, key))} />
                                    回答 {i + 1} · {answerIdentity(answer, models)}
                                </label>
                                <details>
                                    <summary className="touch-target" data-hit-axis="y">查看转发原文</summary>
                                    <p className="comparison-text">{answer.text}</p>
                                </details>
                            </div>
                        );
                    })}
                </fieldset>
            ) : <p>各模型独立回答本次问题，不转发已有回答。</p>}
            <section data-comparison-scope="">
                <strong aria-live="polite">
                    发送范围 · 预计调用 {recipients.length} 次
                    {forwarding && ` · 转发 ${included.length} 份回答`}
                </strong>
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
                                    `、回答 ${view.answers.indexOf(a) + 1}（${a.providerName ?? "原服务商"} / ${a.modelId ?? "未知模型"}）`,
                            )}
                        {chosen.map(
                            (s) => `、${s.title}（第 ${s.version} 版）`,
                        )}
                    </p>
                ))}
                {forwarding && <p>所选回答将转发给上述模型，可能跨服务商。</p>}
                <Button
                    variant="default"
                    disabled={!ready || busy || blocked}
                    data-ask-action="comparison-send"
                    data-agent-confirm={forwarding ? "向所选模型转发回答（可能跨服务商）" : "向所选模型发送问题和资料"}
                    onClick={() => onSubmit(payload)}
                >
                    {busy ? "提交中…" : (forwarding ? "转发并开始" : "开始") + comparisonModes[mode]}
                </Button>
            </section>
        </div>
    );
}
