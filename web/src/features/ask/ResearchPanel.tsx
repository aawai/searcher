import { useAiSubmission } from "../../lib/use-ai-submission.ts";
import { Checkbox } from "../../components/ui/checkbox.tsx";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AiConversationDto, AiModelDto } from "@shared/ai/types.ts";
import type {
    ResearchChannel,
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
import { Textarea } from "../../components/ui/textarea.tsx";
import { Input } from "../../components/ui/input.tsx";
import { createRandomId } from "../../lib/random-id.ts";
import { api, ApiError, json } from "../../lib/api.ts";
import { SourcePicker, asSelection } from "./SourcePicker.tsx";
import { SourceViewer } from "./SourceViewer.tsx";
import "./research.css";

import { useAiAccess } from "./ai-access.tsx";

interface Props {
    conversation: AiConversationDto | null;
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
export function ResearchPanel(props: Props) {
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button
                variant="ghost"
                data-ask-action="research"
                onClick={() => setOpen(true)}
            >
                深度研究
            </Button>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent size="lg" scrollable className="research-panel">
                    <DialogHeader className="research-line">
                        <DialogTitle>深度研究</DialogTitle>
                        <DialogClose>关闭</DialogClose>
                    </DialogHeader>
                    {open &&
                        (props.conversation?.historyEnabled ? (
                            <Workspace
                                key={JSON.stringify([
                                    props.conversation.userId,
                                    props.conversation.id,
                                    props.conversation.spaceId,
                                    props.spaceId,
                                ])}
                                {...props}
                                conversation={props.conversation}
                                onOpen={(id, mid) => {
                                    setOpen(false);
                                    props.onOpen(id, mid);
                                }}
                            />
                        ) : (
                            <p>请先打开已保存的对话，以便回看进度和报告。</p>
                        ))}
                </DialogContent>
            </Dialog>
        </>
    );
}
type Saved = Props & { conversation: AiConversationDto };
type History = { taskId: string; createdAt: number };
function Workspace(props: Saved) {
    const can = useAiAccess();
    const canStart =
        can("research", "send") &&
        (!(props.spaceId || props.conversation.spaceId) ||
            can("spaces", "send"));
    const [history, setHistory] = useState<History[]>([]);
    const [taskId, setTaskId] = useState<string>();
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
                <label>
                    研究记录
                    <select
                        value={current ?? ""}
                        onChange={(e) => {
                            setTaskId(e.target.value);
                            setSeed(undefined);
                        }}
                    >
                        {canStart && <option value="">新研究</option>}
                        {history.map((h) => (
                            <option key={h.taskId} value={h.taskId}>
                                {new Date(h.createdAt).toLocaleString()} ·{" "}
                                {h.taskId.slice(0, 6)}
                            </option>
                        ))}
                    </select>
                </label>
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
function Plan({
    conversation,
    spaceId,
    sources,
    models,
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
    const [web, setWeb] = useState(initial?.web ?? false);
    const [selected, setChosen] = useState<SourceSelection[]>(
        () => initial?.sources ?? [],
    );
    const chosen = canUseSources ? selected : [];
    const [calls, setCalls] = useState(seed?.budget.maxCalls ?? 6);
    const [minutes, setMinutes] = useState(
        (seed?.budget.maxDurationMs ?? 300000) / 60000,
    );
    const [channel, setChannel] = useState<ResearchChannel | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [approved, setApproved] = useState("");
    const key = useRef({ hash: "", id: "" });
    useEffect(() => {
        const ac = new AbortController();
        api<{ search: ResearchChannel | null }>(base + "/channel", {
            signal: ac.signal,
        })
            .then((r) => {
                if (!ac.signal.aborted) setChannel(r.search);
            })
            .catch((e) => {
                if (!ac.signal.aborted) setError(e.message);
            });
        return () => ac.abort();
    }, []);
    const pages = urls
        .split("\n")
        .map((t) => t.trim())
        .filter(Boolean);

    const payload: ResearchRequest = {
        plan,
        pages,
        web,
        search: web ? channel : null,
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
        if (busy || approved !== hash) return;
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
            if (mounted.current) start(task.taskId);
        } catch (e) {
            setError(e instanceof Error ? e.message : "无法开始研究");
            setBusy(false);
        }
    }
    const invalid =
        !model ||
        !plan.trim() ||
        pages.length > 10 ||
        (!chosen.length && !pages.length && !web) ||
        chosen.length > 12 ||
        (web && !channel) ||
        !Number.isInteger(calls) ||
        calls < 1 ||
        calls > 42 ||
        !Number.isInteger(minutes) ||
        minutes < 1 ||
        minutes > 10;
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
            <p>按计划检索资料、读取网页，再交叉核验分歧。不会发送对话历史。</p>
            {canUseSources && (
                <div>
                    <strong>资料 · {chosen.length}/12</strong>
                    <SourcePicker
                        spaceId={spaceId}
                        value={chosen}
                        onChange={setChosen}
                    />
                    {chosen.map((s) => (
                        <Button
                            key={s.versionId}
                            variant="ghost"
                            onClick={() =>
                                setChosen(
                                    chosen.filter(
                                        (v) => v.versionId !== s.versionId,
                                    ),
                                )
                            }
                        >
                            移除 ·{" "}
                            {sources.find((v) => v.versionId === s.versionId)
                                ?.title ?? s.versionId}
                        </Button>
                    ))}
                </div>
            )}
            <label>
                指定网页 · 每行一个 HTTPS 地址
                <Textarea
                    rows={3}
                    placeholder="https://example.org/report"
                    value={urls}
                    onInput={(e) => setUrls(e.currentTarget.value)}
                />
            </label>
            <label className="research-check">
                <Checkbox
                    checked={web}
                    onCheckedChange={(next) => setWeb(next)}
                />
                同时允许全网搜索
            </label>
            <p>
                {web
                    ? channel
                        ? "仅研究计划发送给 " +
                          channel.name +
                          "，不发送文件或历史。"
                        : "没有可用的外部搜索通道，请关闭全网搜索。"
                    : "仅访问指定站点，重定向限同源。不调用原生搜索。"}
            </p>
            <label>
                交叉核验接收方
                <select value={pk} onChange={(e) => setPk(e.target.value)}>
                    <option value="">选择模型</option>
                    {options.map((m) => (
                        <option key={m.id} value={m.id}>
                            {m.providerName ?? m.providerId} · {m.displayName}
                        </option>
                    ))}
                </select>
            </label>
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
            <p>
                预计 {pages.length + Number(web) + 1} 次调用，每次重定向另计。
                {calls < pages.length + Number(web) + 1
                    ? "预算不足时可能只有部分证据。"
                    : ""}
                暂停计入时长。
            </p>
            <label className="research-check">
                <Checkbox
                    data-ask-action="research-approve"
                    checked={approved === hash}
                    onCheckedChange={(next) => setApproved(next ? hash : "")}
                />
                同意按此范围访问网络，并将计划和所选资料、网页的标题与摘录发送给{" "}
                {model?.providerName ?? model?.providerId ?? "所选服务商"}
                。
            </label>
            {error && <p role="alert">{error}</p>}
            <Button
                variant="default"
                data-ask-action="research-submit"
                data-agent-confirm="按计划检索和核验，可能产生费用"
                disabled={invalid || approved !== hash}
                onClick={submit}
            >
                {busy ? "提交中…" : "开始研究"}
            </Button>
        </fieldset>
    );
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
        if (busy) return;
        const ac = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        async function load() {
            try {
                const next = await api<ResearchRecord>(path, {
                    signal: ac.signal,
                });
                if (ac.signal.aborted) return;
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
                    if (e instanceof ApiError && (e.code === 403 || e.code === 404))
                        revoke();
                    setError(e instanceof Error ? e.message : "无法读取报告");
                }
            }
        }
        void load();
        return () => {
            clearTimeout(timer);
            ac.abort();
        };
    }, [path, busy, epoch, onScope]);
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
            if (e instanceof ApiError && (e.code === 403 || e.code === 404))
                revoke();
            setError(e instanceof Error ? e.message : "操作失败");
        } finally {
            setBusy(false);
            setEpoch((v) => v + 1);
        }
    }
    const warning = error && (
        <p role="alert">
            {error}{" "}
            <Button
                onClick={() => {
                    setError("");
                    setEpoch((v) => v + 1);
                }}
            >
                刷新
            </Button>
        </p>
    );
    if (!r) return warning || <p>读取中…</p>;
    const { request: p, task } = r;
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
            {active && (
                <p>
                    {step} · 暂停不会延长 {task.budget.maxDurationMs / 60000}{" "}
                    分钟时限。
                </p>
            )}
            {task.reason && <p>{task.reason}</p>}
            <details>
                <summary>授权范围与用量</summary>
                <p>
                    {task.providerId} · {task.modelId} ·{" "}
                    {p.web ? p.search?.name : "不搜索全网"}
                </p>
                {p.pages.map((url) => (
                    <p key={url}>{url}</p>
                ))}
                {p.sources.map((s) => (
                    <p key={s.versionId}>
                        {sources.find((v) => v.versionId === s.versionId)
                            ?.title ?? s.versionId}
                    </p>
                ))}
                {attempts.map((a) => (
                    <p key={a.attemptId}>
                        {a.providerId} · {a.modelId} · {attemptUsage(a)}
                    </p>
                ))}
            </details>
            {active && task.status !== "cancel_requested" && (
                <fieldset className="research-stack" disabled={busy}>
                    <div className="research-line">
                        {canSend && (
                            <>
                                <Button onClick={() => control(!r.paused)}>
                                    {r.paused ? "恢复" : "暂停"}
                                </Button>
                                <Button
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
                                </Button>
                            </>
                        )}
                        <Button
                            variant="ghost-danger"
                            onClick={() => setStop(true)}
                        >
                            中止
                        </Button>
                    </div>
                    {canSend && edit && (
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
                                    key={s.versionId}
                                >
                                    <Checkbox
                                        checked={edit.sources.some(
                                            (x) => x.versionId === s.versionId,
                                        )}
                                        onCheckedChange={(next) =>
                                            setEdit({
                                                ...edit,
                                                sources: next
                                                    ? [...edit.sources, s]
                                                    : edit.sources.filter(
                                                          (x) =>
                                                              x.versionId !==
                                                              s.versionId,
                                                      ),
                                            })
                                        }
                                    />
                                    {sources.find(
                                        (x) => x.versionId === s.versionId,
                                    )?.title ?? s.versionId}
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
                                已派发的请求无法撤回。新计划按以上范围发送，修改计划可能重新搜索，不增加预算。
                            </p>
                            <div className="research-line">
                                <Button onClick={() => setEdit(undefined)}>
                                    放弃修改
                                </Button>
                                <Button
                                    variant="default"
                                    onClick={() => control(false, edit)}
                                >
                                    确认范围并继续
                                </Button>
                            </div>
                        </>
                    )}
                </fieldset>
            )}
            <AlertDialog open={stop} onOpenChange={setStop}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>中止研究？</AlertDialogTitle>
                        <AlertDialogDescription>
                            保留已完成的证据。已发送的调用可能收费，中止后无法恢复。
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction
                            onClick={() =>
                                act(async () => {
                                    await api(
                                        "/api/ai/tasks/" + taskId + "/cancel",
                                        { method: "POST" },
                                    );
                                })
                            }
                        >
                            中止研究
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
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
