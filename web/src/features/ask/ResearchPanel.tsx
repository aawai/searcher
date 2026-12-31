import { useAiSubmission } from "../../lib/use-ai-submission.ts";
import { Checkbox } from "../../components/ui/checkbox.tsx";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AiSpace } from "@shared/ai/spaces.ts";
import type { AiConversationDto, AiModelDto } from "@shared/ai/types.ts";
import type {
    ResearchChannel,
    ResearchProgressSnapshot,
    ResearchRecord,
    ResearchScope,
    ResearchRequest,
} from "@shared/ai/research.ts";
import type { SourceVersion, SourceSelection } from "@shared/ai/sources.ts";
import type { EvidenceAnchor } from "@shared/ai/context.ts";
import { attemptUsage } from "./usage-display.ts";
import { isTaskActive, type TaskSnapshot } from "@shared/ai/tasks.ts";
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../../components/ui/alert-dialog.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import { Textarea } from "../../components/ui/textarea.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../../components/ui/select.tsx";
import { createRandomId } from "../../lib/random-id.ts";
import { api, ApiError, json } from "../../lib/api.ts";
import { SourcePicker, asSelection } from "./SourcePicker.tsx";
import { SourceViewer } from "./SourceViewer.tsx";
import "./research.css";

import { useAiAccess } from "./ai-access.tsx";

interface Props {
    conversation: AiConversationDto | null;
    initialTaskId?: string;
    onSubmitted?: (task: TaskSnapshot) => void;
    toolPreference?: AiSpace["toolPreference"];
    spaceId: string | null;
    sources: readonly SourceVersion[];
    models: readonly AiModelDto[];
    onOpen: (conversationId: string, messageId: string) => void;
}
const base = "/api/ai/research";
const status = {
    queued: "排队中",
    running: "研究中",
    partial: "部分完成",
    failed: "研究失败",
    cancelled: "已中止",
    cancel_requested: "正在中止",
    unknown: "结果未知，可能已执行，请勿重复提交",
    succeeded: "研究完成",
};
function toggle<T>(list: T[], value: T, checked: boolean) {
    return checked ? [...list, value] : list.filter((v) => v !== value);
}
export function ResearchPanel({ onClose, sourceError, ...props }: Props & {
    onClose: () => void;
    sourceError?: React.ReactNode;
}) {
    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent size="lg" scrollable className="research-panel">
                <DialogHeader className="research-line">
                    <DialogTitle>深度研究</DialogTitle>
                    <DialogClose>关闭</DialogClose>
                </DialogHeader>
                {sourceError}
                {props.conversation?.historyEnabled ? (
                    <Workspace
                        key={JSON.stringify([
                            props.conversation.userId,
                            props.conversation.id,
                            props.conversation.spaceId,
                            props.spaceId,
                        ])}
                        {...props}
                        conversation={props.conversation}
                    />
                ) : (
                    <p>请先打开已保存的对话，以便回看进度和报告。</p>
                )}
            </DialogContent>
        </Dialog>
    );
}
type Saved = Props & { conversation: AiConversationDto };
type History = { taskId: string; createdAt: number; plan: string };
function historyLabel(h: History) {
    return h.plan + " · " + new Date(h.createdAt).toLocaleString();
}
function Workspace(props: Saved) {
    const can = useAiAccess();
    const canStart =
        can("research", "send") &&
        (!(props.spaceId || props.conversation.spaceId) ||
            can("spaces", "send"));
    const [history, setHistory] = useState<History[]>([]);
    const [taskId, setTaskId] = useState<string | undefined>(props.initialTaskId);
    const [seed, setSeed] = useState<ResearchSeed>();
    const [error, setError] = useState("");
    const [epoch, setEpoch] = useState(0);
    useEffect(() => {
        const ac = new AbortController();
        api<History[]>(
            base + "/history/" + encodeURIComponent(props.conversation.id),
            { signal: ac.signal },
        )
            .then((rows) => {
                if (ac.signal.aborted) return;
                setHistory(rows);
                setTaskId((old) => old ?? rows[0]?.taskId ?? "");
            })
            .catch((e) => {
                if (!ac.signal.aborted) setError(e.message);
            });
        return () => ac.abort();
    }, [props.conversation.id, epoch]);
    const current = !canStart && taskId === "" ? history[0]?.taskId : taskId;
    return (
        <div className="research-stack">
            {error && (
                <p role="alert">
                    {error}{" "}
                    <Button
                        onClick={() => {
                            setError("");
                            setEpoch((v) => v + 1);
                        }}
                    >
                        重新加载
                    </Button>
                </p>
            )}
            {!!history.length && (
                <div className="flex flex-col gap-1">
                    <span className="text-sm font-medium">研究记录</span>
                    <Select
                        items={[
                            ...(canStart ? [{ value: "__new__", label: "新研究" }] : []),
                            ...history.map((h) => ({
                                value: h.taskId,
                                label: historyLabel(h),
                            })),
                        ]}
                        value={current || "__new__"}
                        onValueChange={(value) => {
                            setTaskId(value === "__new__" ? "" : (value ?? ""));
                            setSeed(undefined);
                        }}
                    >
                        <SelectTrigger aria-label="研究记录"><SelectValue /></SelectTrigger>
                        <SelectContent>
                            {canStart && <SelectItem value="__new__">新研究</SelectItem>}
                            {history.map((h) => (
                                <SelectItem key={h.taskId} value={h.taskId}>
                                    {historyLabel(h)}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
            )}
            {taskId === undefined ? (
                !error && "读取中…"
            ) : current ? (
                <AuthorizedRun
                    key={current}
                    {...props}
                    taskId={current}
                    restart={(record) => {
                        // Copy only the requested restart inputs, never the report or progress.
                        setSeed({ request: record.request, budget: record.task.budget });
                        setTaskId("");
                    }}
                />
            ) : !canStart ? (
                <p>暂无研究记录。</p>
            ) : (
                <Plan
                    {...props}
                    seed={seed}
                    start={(id) => {
                        setTaskId(id);
                        setEpoch((v) => v + 1);
                    }}
                />
            )}
        </div>
    );
}
function useCurrentResearch() {
    const mounted = useRef(false);
    useLayoutEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    return mounted;
}

type ResearchSeed = { request: ResearchRequest; budget: TaskSnapshot["budget"] };
function sameSource(a: SourceSelection, b: SourceSelection) {
    return a.sourceId === b.sourceId && a.versionId === b.versionId;
}
function sourceLabel(sources: readonly SourceVersion[], selection: SourceSelection) {
    const source = sources.find((s) => sameSource(s, selection) && s.revision === selection.revision);
    return source ? `${source.title} · 第 ${source.version} 版` : "历史或不可用版本";
}
function Plan({
    conversation,
    spaceId,
    sources,
    models,
    toolPreference,
    onSubmitted,
    seed,
    start,
}: Saved & { seed?: ResearchSeed; start: (id: string) => void }) {
    const can = useAiAccess();
    const canUseSources = can("knowledge", "send");
    const mounted = useCurrentResearch();
    const initial = seed?.request;
    const options = models.filter(
        (m) =>
            m.enabled &&
            m.visibleToUsers &&
            m.providerEnabled !== false &&
            m.supportsText &&
            m.configurationId,
    );
    const [pk, setPk] = useState(initial?.modelPk ?? options[0]?.id ?? "");
    const model = options.find((m) => m.id === pk);
    const [plan, setPlan] = useState(initial?.plan ?? "");
    const [urls, setUrls] = useState(initial?.pages.join("\n") ?? "");
    const [webChoice, setWeb] = useState(initial?.web);
    const [selected, setChosen] = useState<SourceSelection[]>(
        () => initial?.sources ?? [],
    );
    const chosen = canUseSources ? selected : [];
    const [calls, setCalls] = useState(seed?.budget.maxCalls ?? 6);
    const [minutes, setMinutes] = useState(
        (seed?.budget.maxDurationMs ?? 300000) / 60000,
    );
    const [channel, setChannel] = useState<ResearchChannel | null>();
    const [channelError, setChannelError] = useState("");
    const offline = toolPreference === "off";
    const pending = !offline && channel === undefined && webChoice !== false;
    const web = !offline && (webChoice ?? !!channel);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const key = useRef({ hash: "", id: "" });
    useEffect(() => {
        if (offline || channel !== undefined || channelError) return;
        const ac = new AbortController();
        api<{ search: ResearchChannel | null }>(base + "/channel", {
            signal: ac.signal,
        })
            .then((r) => {
                if (!ac.signal.aborted) setChannel(r.search);
            })
            .catch((e) => {
                if (ac.signal.aborted) return;
                setChannelError(e instanceof Error ? e.message : "无法读取全网搜索通道");
            });
        return () => ac.abort();
    }, [offline, channel, channelError]);
    const pages = offline ? [] : urls
        .split("\n")
        .map((t) => t.trim())
        .filter(Boolean);

    const payload: ResearchRequest = {
        plan,
        pages,
        web,
        search: web ? channel ?? null : null,
        sources: chosen.map(asSelection),
        approved: true,
        modelPk: pk,
        configurationId: model?.configurationId ?? "",
        conversationId: conversation.id,
        spaceId,
        revision: conversation.revision ?? 0,
        branchRevision: conversation.branchRevision ?? 0,
    };
    const budget = { maxCalls: calls, maxDurationMs: minutes * 60000 };
    const hash = JSON.stringify([payload, budget]);
    const submissionSignal = useAiSubmission(hash);
    async function submit() {
        if (busy || invalid) return;
        setBusy(true);
        setError("");
        if (key.current.hash !== hash)
            key.current = { hash, id: createRandomId() };
        try {
            const task = await api<TaskSnapshot>(
                "/api/ai/tasks",
                {
                    ...json("POST", {
                        kind: "research",
                        payload,
                        budget,
                        requestKey: key.current.id,
                    }),
                    signal: submissionSignal(),
                },
            );
            if (mounted.current) {
                onSubmitted?.(task);
                start(task.taskId);
            }
        } catch (e) {
            setError(e instanceof Error ? e.message : "无法开始研究");
            setBusy(false);
        }
    }
    const estimatedCalls = pages.length + Number(web) + 1;
    const invalidLimits = !Number.isInteger(calls) || calls < 1 || calls > 42 ||
        !Number.isInteger(minutes) || minutes < 1 || minutes > 10;
    const pageError = pages.length > 10
        ? "最多指定 10 个网页。"
        : new Set(pages).size !== pages.length
          ? "请移除重复的网址。"
          : pages.some((page) => {
                const url = URL.canParse(page) ? new URL(page) : null;
                return !url || page.length > 2048 || url.protocol !== "https:" || url.username || url.password;
            })
            ? "请输入不含账号密码的 HTTPS 地址，每行不超过 2048 个字符。"
            : "";
    const invalid =
        pending ||
        !model ||
        !plan.trim() ||
        !!pageError ||
        (!chosen.length && !pages.length && !web) ||
        chosen.length > 12 ||
        (web && !channel) ||
        invalidLimits;
    return (
        <fieldset className="research-stack" disabled={busy}>
            <label>
                研究计划
                <Textarea
                    rows={4}
                    maxLength={2000}
                    data-ask-field="research-plan"
                    placeholder="写下研究问题、要核对的结论和比较维度"
                    value={plan}
                    onInput={(e) => setPlan(e.currentTarget.value)}
                />
            </label>
            <p>至少选择一种来源。研究只核验以下范围，不发送对话历史。</p>
            {canUseSources && (
                <div>
                    <strong>资料 · {chosen.length}/12</strong>
                    <SourcePicker
                        uniqueVersions
                        spaceId={spaceId}
                        value={chosen}
                        onChange={setChosen}
                    />
                    {chosen.map((s) => (
                        <Button
                            key={`${s.sourceId}:${s.versionId}`}
                            variant="ghost"
                            onClick={() =>
                                setChosen(
                                    chosen.filter(
                                        (v) => !sameSource(v, s),
                                    ),
                                )
                            }
                        >
                            移除 · {sourceLabel(sources, s)}
                        </Button>
                    ))}
                </div>
            )}
            <label>
                指定网页 · 每行一个 HTTPS 地址
                <Textarea
                    rows={3}
                    placeholder="https://example.org/report"
                    disabled={offline}
                    value={offline ? "" : urls}
                    onInput={(e) => setUrls(e.currentTarget.value)}
                />
            </label>
            <label className="research-check">
                <Checkbox
                    disabled={offline}
                    indeterminate={pending && webChoice === undefined}
                    checked={web}
                    onCheckedChange={(next) => setWeb(next)}
                />
                允许全网搜索（不限指定站点）
            </label>
            {pageError && <p role="alert">{pageError}</p>}
            <p>
                {offline && "空间已关闭联网，请选择资料。"}
                {!!pages.length && "指定网页只允许同源重定向。"}
                {pending ? channelError ? null : "正在读取全网搜索通道…" : !offline && (web
                    ? channel
                        ? "仅研究计划发送给 " +
                          channel.name +
                          "，不发送文件或历史。"
                        : "没有可用的外部搜索通道，请关闭全网搜索。"
                    : pages.length ? "仅访问指定站点，不搜索全网。" : "不访问网页或搜索全网。")}
            </p>
            {pending && channelError && (
                <p role="alert">
                    {channelError} <Button onClick={() => setChannelError("")}>重试</Button>
                    <Button onClick={() => setWeb(false)}>不搜索全网</Button>
                </p>
            )}
            <div className="flex flex-col gap-1">
                <span className="text-sm font-medium">核验模型</span>
                <Select
                    items={options.map((m) => ({
                        value: m.id,
                        label: `${m.providerName ?? m.providerId} · ${m.displayName}`,
                    }))}
                    value={pk}
                    onValueChange={(value) => { if (value) setPk(value); }}
                >
                    <SelectTrigger aria-label="核验模型"><SelectValue placeholder="选择模型" /></SelectTrigger>
                    <SelectContent>
                        {options.map((m) => (
                            <SelectItem key={m.id} value={m.id}>
                                {`${m.providerName ?? m.providerId} · ${m.displayName}`}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </div>
            <p>
                核验模型将收到计划和所选资料、网页的标题与摘录。
                {!pending && <>预计 {estimatedCalls} 次调用（网页 {pages.length}、搜索 {Number(web)}、核验 1），每次重定向另计。</>}
                暂停计入时长。
            </p>
            <details>
                <summary>调整上限 · 最多 {calls} 次调用，{minutes} 分钟</summary>
                <div className="research-fields">
                    <label>
                        调用上限（1–42）
                        <Input
                            type="number"
                            min={1}
                            max={42}
                            value={calls}
                            onInput={(e) => setCalls(Number(e.currentTarget.value))}
                        />
                    </label>
                    <label>
                        分钟（1–10）
                        <Input
                            type="number"
                            min={1}
                            max={10}
                            value={minutes}
                            onInput={(e) =>
                                setMinutes(Number(e.currentTarget.value))
                            }
                        />
                    </label>
                </div>
            </details>
            {invalidLimits ? (
                <p role="alert">请展开调整上限，填写 1–42 次调用和 1–10 分钟的整数。</p>
            ) : !pending && calls < estimatedCalls && (
                <p role="status">调用上限低于预计次数，可能只能保留部分证据，无法完成核验。</p>
            )}
            {error && <p role="alert">{error}</p>}
            <Button
                variant="default"
                data-ask-action="research-submit"
                disabled={invalid}
                onClick={submit}
            >
                {busy ? "提交中…" : "开始研究"}
            </Button>
        </fieldset>
    );
}
export function StopResearch({ stop, setStop, onConfirm }: {
    stop: boolean;
    setStop: (open: boolean) => void;
    onConfirm: () => void;
}) {
    return (
        <AlertDialog open={stop} onOpenChange={setStop}>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>中止研究？</AlertDialogTitle>
                    <AlertDialogDescription>
                        保留已完成的证据。已发送的请求无法撤回，中止后无法恢复。
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel>取消</AlertDialogCancel>
                    <AlertDialogAction onClick={onConfirm}>
                        中止研究
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}

export function ResearchProgress({ taskId, onDetails }: {
    taskId: string;
    onDetails: (taskId: string) => void;
}) {
    const can = useAiAccess();
    const [snapshot, setSnapshot] = useState<ResearchProgressSnapshot>();
    const [busy, setBusy] = useState(false);
    const [stop, setStop] = useState(false);
    const [error, setError] = useState("");
    const [denied, setDenied] = useState(false);
    const [epoch, setEpoch] = useState(0);
    const [controlError, setControlError] = useState("");
    const path = base + "/" + encodeURIComponent(taskId);
    const controlSignal = useAiSubmission(JSON.stringify([
        taskId, can("research", "send"), can("spaces", "send"), can("knowledge", "send"),
    ]));
    useEffect(() => {
        if (busy || denied) return;
        const ac = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        async function refresh() {
            try {
                const next = await api<ResearchProgressSnapshot>(path + "?view=progress", { signal: ac.signal });
                if (ac.signal.aborted) return;
                setSnapshot(next);
                setError("");
                if (isTaskActive(next.status)) timer = setTimeout(refresh, 2000);
            } catch (e) {
                if (ac.signal.aborted) return;
                setSnapshot(undefined);
                setStop(false);
                setDenied(inaccessible(e));
                setError(e instanceof Error ? e.message : "无法读取研究进度");
            }
        }
        void refresh();
        return () => {
            ac.abort();
            clearTimeout(timer);
        };
    }, [path, busy, denied, epoch]);
    async function control(action: "pause" | "cancel") {
        if (busy || !snapshot) return;
        setBusy(true);
        setControlError("");
        try {
            if (action === "cancel") {
                await api("/api/ai/tasks/" + encodeURIComponent(taskId) + "/cancel", { method: "POST" });
            } else {
                await api(path + "/control", {
                    ...json("POST", { paused: !snapshot.paused, revision: snapshot.revision }),
                    signal: controlSignal(),
                });
            }
        } catch (e) {
            setDenied(inaccessible(e));
            setControlError(e instanceof Error ? e.message : "操作失败");
        } finally {
            setSnapshot(undefined);
            setBusy(false);
        }
    }
    if (snapshot && !isTaskActive(snapshot.status)) return null;
    const canResume = can("research", "send") && (!snapshot?.inSpace || can("spaces", "send")) &&
        (!snapshot?.hasSources || can("knowledge", "send"));
    return (
        <section className="research-progress" aria-label="深度研究">
            <span role="status">
                深度研究 · {snapshot ? (
                    <>{snapshot.status === "cancel_requested" ? status.cancel_requested
                        : snapshot.paused ? "已暂停" : snapshot.step || status[snapshot.status]}
                        {" · "}{snapshot.evidenceCount} 条证据</>
                ) : busy ? "更新中…" : error ? "未取得进度" : "读取进度中…"}
            </span>
            {!denied && <Button variant="ghost" onClick={() => onDetails(taskId)}>详情</Button>}
            {snapshot && snapshot.status !== "cancel_requested" && <>
                {(!snapshot.paused || canResume) && (
                    <Button variant="ghost" disabled={busy} onClick={() => control("pause")}>
                        {snapshot.paused ? "恢复" : "暂停"}
                    </Button>
                )}
                <Button variant="ghost-danger" disabled={busy} onClick={() => setStop(true)}>中止</Button>
                <StopResearch stop={stop} setStop={setStop} onConfirm={() => control("cancel")} />
            </>}
            {(error || controlError) && <span role="alert">{error || controlError}</span>}
            {error && !denied && (
                <Button variant="ghost" onClick={() => setEpoch((v) => v + 1)}>重试</Button>
            )}
        </section>
    );
}

function inaccessible(error: unknown) {
    return error instanceof ApiError && [401, 403, 404, 410, 423].includes(error.code);
}

type RunProps = Saved & { taskId: string; restart: (r: ResearchRecord) => void };
function AuthorizedRun(props: RunProps) {
    const [scope, setScope] = useState<readonly SourceSelection[]>();
    const [previous, setPrevious] = useState(props.sources);
    const [generation, setGeneration] = useState(0);
    // Until the first response identifies the scope, any change can revoke it.
    if (previous !== props.sources) {
        setPrevious(props.sources);
        const authorization = (sources: readonly SourceVersion[]) =>
            JSON.stringify(sources
                .filter((s) => !scope || scope.some((v) => v.versionId === s.versionId))
                .sort((a, b) => a.versionId.localeCompare(b.versionId))
                .map((s) => [s.sourceId, s.versionId, s.revision, s.available, s.current, s.spaceId]));
        if (authorization(previous) !== authorization(props.sources))
            setGeneration(generation + 1);
    }
    return <Run key={generation} {...props} onScope={setScope} />;
}
function Run({
    taskId,
    restart,
    spaceId,
    conversation,
    onOpen,
    sources,
    models,
    onScope,
}: RunProps & { onScope: (scope: readonly SourceSelection[]) => void }) {
    const can = useAiAccess();
    const mounted = useCurrentResearch();
    const [r, setRecord] = useState<ResearchRecord>();
    const [edit, setEdit] = useState<ResearchScope>();
    const editRevision = useRef(0);
    const [anchor, setAnchor] = useState<EvidenceAnchor>();
    const [stop, setStop] = useState(false);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [epoch, setEpoch] = useState(0);
    const path = base + "/" + encodeURIComponent(taskId);
    const deadline = r?.task.expiresAt;
    const [denied, setDenied] = useState(false);
    const controlSignal = useAiSubmission(JSON.stringify([
        taskId, can("research", "send"), can("spaces", "send"), can("knowledge", "send"),
    ]));
    useEffect(() => {
        if (deadline === undefined) return;
        const timer = setTimeout(() => {
            revoke();
            setError("研究记录已到期。已保存的报告仍可在对话中查看。");
        }, deadline - Date.now());
        return () => clearTimeout(timer);
    }, [deadline]);
    useEffect(() => {
        if (busy || denied) return;
        const ac = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        async function load() {
            try {
                const next = await api<ResearchRecord>(path, {
                    signal: ac.signal,
                });
                if (ac.signal.aborted) return;
                if (!next.paused || next.revision !== editRevision.current) setEdit(undefined);
                if (next.task.expiresAt !== undefined && next.task.expiresAt <= Date.now()) {
                    revoke();
                    setError("研究记录已到期。已保存的报告仍可在对话中查看。");
                    return;
                }
                onScope(next.request.sources);
                setRecord(next);
                if (isTaskActive(next.task.status))
                    timer = setTimeout(load, 1200);
            } catch (e) {
                if (!ac.signal.aborted) {
                    setRecord(undefined);
                    if (inaccessible(e)) {
                        setDenied(true);
                        revoke();
                    }
                    setError(e instanceof Error ? e.message : "无法读取报告");
                }
            }
        }
        void load();
        return () => {
            clearTimeout(timer);
            ac.abort();
        };
    }, [path, busy, denied, epoch, onScope]);
    function revoke() {
        setRecord(undefined);
        setEdit(undefined);
        setAnchor(undefined);
        setStop(false);
    }
    async function act(fn: () => Promise<void>) {
        setBusy(true);
        setError("");
        try {
            await fn();
        } catch (e) {
            if (inaccessible(e)) {
                setDenied(true);
                revoke();
            }
            setError(e instanceof Error ? e.message : "操作失败");
        } finally {
            setBusy(false);
            setEpoch((v) => v + 1);
        }
    }
    const warning = error && (
        <p role="alert">
            {error}{" "}
            {!denied && <Button
                onClick={() => {
                    setError("");
                    setEpoch((v) => v + 1);
                }}
            >
                刷新
            </Button>}
        </p>
    );
    if (!r) return warning || <p>读取中…</p>;
    const { request: p, task } = r;
    const provider = models.find((model) => model.providerId === task.providerId)?.providerName;
    const recipient = provider ? provider + " · " + task.modelId : task.modelId;
    const canSend =
        can("research", "send") &&
        (!(spaceId || p.spaceId || conversation.spaceId) ||
            can("spaces", "send")) &&
        (!p.sources.length || can("knowledge", "send"));
    const canSave = can("research", "write") && can("artifacts", "write");
    const active = isTaskActive(task.status);
    const attempts = task.attempts.filter((a) => a.status !== "released");
    const control = (paused: boolean, scope?: ResearchScope) =>
        act(async () => {
            await api(
                path + "/control",
                {
                    ...json("POST", {
                        paused,
                        scope,
                        requestKey: scope ? createRandomId() : undefined,
                        revision: scope ? editRevision.current : r.revision,
                    }),
                    signal: controlSignal(),
                },
            );
            setEdit(undefined);
        });
    const step = (task.progress as { step?: string } | null)?.step;
    return (
        <div className="research-stack">
            {warning}
            <strong role="status" data-research-status={task.status}>
                {active && r.paused ? "已暂停" : status[task.status]} ·{" "}
                {attempts.filter((a) => a.status !== "prepared").length}/{task.budget.maxCalls} 次（含可能派发） ·{" "}
                {r.evidence.length} 条证据
            </strong>
            <p>{p.plan}</p>
            <p>
                {step && `${step} · `}时限 {task.budget.maxDurationMs / 60000} 分钟
                {active && "，暂停仍计时。关闭面板不会中止研究。"}
            </p>
            {task.reason && <p>{task.reason}</p>}
            <section className="research-usage">
                <strong>授权范围与用量</strong>
                <p>
                    {recipient} ·{" "}
                    {p.web ? p.search?.name : "不搜索全网"}
                </p>
                {p.pages.map((url) => (
                    <p key={url}>{url}</p>
                ))}
                {p.sources.map((s) => (
                    <p key={`${s.sourceId}:${s.versionId}`}>
                        {sourceLabel(sources, s)}
                    </p>
                ))}
                {attempts.map((a) => (
                    <p key={a.attemptId}>
                        {a.providerId === task.providerId ? "模型调用"
                            : a.modelId === "web-search" ? "联网搜索"
                            : a.providerId} · {attemptUsage(a)}
                    </p>
                ))}
            </section>
            {active && task.status !== "cancel_requested" && (
                <fieldset className="research-stack" disabled={busy}>
                    <div className="research-line">
                        {canSend && !edit && (
                            <>
                                <Button onClick={() => control(!r.paused)}>
                                    {r.paused ? "恢复" : "暂停"}
                                </Button>
                                {r.paused && <Button
                                    onClick={() => {
                                        editRevision.current = r.revision;
                                        setEdit({
                                            plan: p.plan,
                                            sources: p.sources,
                                            pages: p.pages,
                                            web: p.web,
                                        });
                                    }}
                                >
                                    调整范围
                                </Button>}
                            </>
                        )}
                        <Button
                            variant="ghost-danger"
                            onClick={() => setStop(true)}
                        >
                            中止
                        </Button>
                    </div>
                    {canSend && !r.paused && <p>暂停后可以修改计划、收窄范围。已派发的请求无法撤回。</p>}
                    {canSend && r.paused && edit && (
                        <>
                            <label>
                                修改计划
                                <Textarea
                                    value={edit.plan}
                                    maxLength={2000}
                                    onInput={(e) =>
                                        setEdit({
                                            ...edit,
                                            plan: e.currentTarget.value,
                                        })
                                    }
                                />
                            </label>
                            {p.sources.map((s) => (
                                <label
                                    className="research-check"
                                    key={`${s.sourceId}:${s.versionId}`}
                                >
                                    <Checkbox
                                        checked={edit.sources.some(
                                            (x) => sameSource(x, s),
                                        )}
                                        onCheckedChange={(next) =>
                                            setEdit({
                                                ...edit,
                                                sources: next
                                                    ? [...edit.sources, s]
                                                    : edit.sources.filter(
                                                          (x) => !sameSource(x, s),
                                                      ),
                                            })
                                        }
                                    />
                                    {sourceLabel(sources, s)}
                                </label>
                            ))}
                            {p.pages.map((url) => (
                                <label key={url} className="research-check">
                                    <Checkbox
                                        checked={edit.pages.includes(url)}
                                        onCheckedChange={(next) =>
                                            setEdit({
                                                ...edit,
                                                pages: toggle(
                                                    edit.pages,
                                                    url,
                                                    next,
                                                ),
                                            })
                                        }
                                    />
                                    {url}
                                </label>
                            ))}
                            {p.web && (
                                <label className="research-check">
                                    <Checkbox
                                        checked={edit.web}
                                        onCheckedChange={(next) =>
                                            setEdit({
                                                ...edit,
                                                web: next,
                                            })
                                        }
                                    />
                                    允许全网搜索 · {p.search?.name}
                                </label>
                            )}
                            <p>
                                至少保留一种来源。继续后仅按以上范围取材，可能重新搜索或核验，不增加预算。
                                已派发的请求无法撤回。扩大范围需中止后重新研究并授权。
                            </p>
                            <div className="research-line">
                                <Button onClick={() => setEdit(undefined)}>
                                    放弃修改
                                </Button>
                                <Button
                                    variant="default"
                                    disabled={!edit.plan.trim() || (!edit.sources.length && !edit.pages.length && !edit.web)}
                                    onClick={() => control(false, edit)}
                                >
                                    确认范围并继续
                                </Button>
                            </div>
                        </>
                    )}
                </fieldset>
            )}
            <StopResearch stop={stop} setStop={setStop} onConfirm={() =>
                act(async () => {
                    await api("/api/ai/tasks/" + encodeURIComponent(taskId) + "/cancel", { method: "POST" });
                })
            } />
            {r.evidence.map((e) => (
                <details key={e.key}>
                    <summary>
                        [{e.key}] {e.title} ·{" "}
                        {e.anchor
                            ? e.anchor.location
                            : e.query
                              ? "搜索摘要"
                              : "网页"}
                    </summary>
                    <p>{e.text}</p>
                    {e.anchor ? (
                        <Button onClick={() => setAnchor(e.anchor)}>
                            查看资料原文
                        </Button>
                    ) : (
                        <a href={e.url} rel="noreferrer" target="_blank">
                            {e.url}
                        </a>
                    )}
                </details>
            ))}
            {anchor && (
                <SourceViewer
                    {...anchor}
                    onClose={() => setAnchor(undefined)}
                />
            )}
            {r.evidence.length > 0 && (
                <>
                    <strong>推断</strong>
                    <p>{r.analysis ?? "尚未完成交叉核验"}</p>
                    <strong>争议</strong>
                    <p>{r.disputes ?? "尚未核验"}</p>
                </>
            )}
            {(!!r.gaps.length || (!r.finished && !active)) && (
                <>
                    <strong>未覆盖</strong>
                    <p>
                        {r.gaps.join("\n")}
                        {!r.finished && "\n后续步骤未完成"}
                    </p>
                </>
            )}
            {!active && (
                <div className="research-line">
                    {canSend && (
                        <Button disabled={busy} onClick={() => restart(r)}>
                            重新研究
                        </Button>
                    )}
                    {!!r.evidence.length && (r.messageId || canSave) && (
                        <Button
                            variant="default"
                            disabled={busy}
                            data-ask-action="research-save"
                            onClick={() =>
                                act(async () => {
                                    const mid =
                                        r.messageId ??
                                        (
                                            await api<{ messageId: string }>(
                                                path + "/save",
                                                { method: "POST" },
                                            )
                                        ).messageId;
                                    if (mounted.current)
                                        onOpen(conversation.id, mid);
                                })
                            }
                        >
                            {r.messageId
                                ? "打开报告"
                                : task.status === "succeeded"
                                  ? "保存报告到对话"
                                  : "保存部分报告到对话"}
                        </Button>
                    )}
                </div>
            )}
        </div>
    );
}
