import { useAiAccess } from "./ai-access.tsx";
import { useState } from "react";
import type {
    ContextEntry,
    ContextPreview,
    EvidenceAnchor,
    MessageContext,
} from "@shared/ai/context.ts";
import type { MessageContentPart } from "@shared/ai/types.ts";
import type { SourceSelection } from "@shared/ai/sources.ts";
import { Button } from "../../components/ui/button.tsx";
import { SourceViewer } from "./SourceViewer.tsx";
import "./context-inspector.css";

export function callSummary(context: Pick<MessageContext, "batchInputTokens" | "expectedCalls">) {
    if (!context.expectedCalls) return "仅本地核对，不调用模型";
    return context.batchInputTokens
        ? `最多 ${context.expectedCalls} 次调用（含分批分析与综合）`
        : `预计 ${context.expectedCalls} 次调用`;
}

export const modes = {
    normal: "常规",
    strict: "仅依据所选资料",
    combined: "资料结合联网",
};
export const readings = {
    auto: "自动",
    relevant: "相关片段",
    full: "完整内容",
    analyze: "全文分析",
};
export const kinds = {
    document: "文档",
    conversation: "对话",
    message: "消息",
    source: "资料",
};
const verification = {
    pending: "待核验",
    verified: "引文已核验",
    insufficient: "依据不足",
    invalid: "引用核验失败",
    partial: "仅部分核验",
};
type Target = Pick<EvidenceAnchor, "sourceId" | "versionId"> & {
    chunkId?: string;
};
interface Props {
    context: MessageContext;
    parts?: MessageContentPart[];
    onOpenMessage: (conversationId: string, messageId?: string) => void;
    onOpenDocument: (id: string) => void;
    onReanalyze: (selection: SourceSelection) => void;
}
export function MessageEvidence(props: Props) {
    const { context: c } = props;
    const [expanded, setExpanded] = useState(false);
    const report = props.parts?.find((part) => part.type === "research-report");
    if (!c.citations.length && !c.references.length && !c.retrieved.length &&
        !c.coverage.length && !c.verification && !c.memories.length && !c.historyIds.length &&
        !c.excerptBackground && !props.parts?.some((p) => p.type === "tool-result" ||
            (p.type === "sources" && p.sources.length))) return null;
    return (
        <details
            className="ask-evidence"
            onToggle={(e) => setExpanded(e.currentTarget.open)}
            data-ask-evidence={c.verification ?? "manifest"}
        >
            <summary>
                {report ? "研究依据与覆盖范围" : "来源与依据"}
                {c.citations.length > 0 &&
                    " · " + c.citations.length + " 条引文"}
                {c.verification && (!report || c.verification !== "verified") && ` · ${verification[c.verification]}`}
                {c.coverage.some(
                    (row) =>
                        row.gaps.length ||
                        row.failed.length ||
                        (c.reading !== "relevant" &&
                            row.processed < row.expected),
                ) && " · 有缺口"}
            </summary>
            {expanded && <ContextManifest {...props} />}
        </details>
    );
}
const searches = { documents: "文档搜索", apps: "应用搜索", webSearch: "联网搜索" };

function SearchRecord({ parts }: Pick<Props, "parts">) {
    const results = parts?.filter((part) => part.type === "tool-result");
    const web = parts?.some((part) => part.type === "sources" &&
        part.sources.some((source) => source.type !== "document"));
    if (!results?.length && !web) return null;
    return (
        <details>
            <summary>实际检索{results?.length ? " · " + results.length + " 次工具返回" : ""}</summary>
            {results?.map((result) => (
                <p key={result.callId}>
                    {searches[result.toolName]} · {result.error ? "失败" : "已返回"}
                </p>
            ))}
            {web && <small>返回了网页来源，不代表每条都支持结论。</small>}
        </details>
    );
}

export function ContextManifest({
    context: c,
    parts,
    webRequested,
    showProblems = true,
    onOpenMessage,
    onOpenDocument,
    onReanalyze,
}: Omit<Props, "context" | "onReanalyze"> & {
    context: MessageContext | ContextPreview;
    webRequested?: boolean;
    showProblems?: boolean;
    onReanalyze?: Props["onReanalyze"];
}) {
    const can = useAiAccess();
    const [target, setTarget] = useState<Target>();
    const [showAnchors, setShowAnchors] = useState(false);
    const preview = "previewId" in c ? c : null;
    const history: Map<string, string> = new Map();
    if ("historyAnchors" in c && Array.isArray(c.historyAnchors)) {
        for (const { messageId, conversationId } of c.historyAnchors)
            history.set(messageId, conversationId);
    }
    function open(r: ContextEntry) {
        if (r.type === "source" && r.versionId)
            return () => setTarget({ sourceId: r.id, versionId: r.versionId! });
        if (r.type === "document") return () => onOpenDocument(r.id);
        if (r.type === "conversation") return () => onOpenMessage(r.id);
        if (r.type === "message" && r.conversationId)
            return () => onOpenMessage(r.conversationId!, r.id);
    }
    function anchors(items: EvidenceAnchor[]) {
        return items.map((a, i) => (
            <Button
                key={`${a.key}-${i}`}
                variant="ghost"
                data-ask-chunk={a.chunkId}
                onClick={() => setTarget(a)}
            >
                {a.key} · {a.title} v{a.version} ·{" "}
                {a.location && `${a.location} · `}字符 {a.start + 1}–{a.end}
                {a.generated ? " · AI 转述，不作独立佐证" : ""}
            </Button>
        ));
    }
    return (
        <div className="ask-manifest">
            <strong>
                {c.expectedCalls === 0 ? callSummary(c) :
                    <>{preview ? "将发送给" : "接收方"} {c.recipient} / {c.model}</>}
            </strong>
            <small>
                {modes[c.mode]} · {readings[c.reading]}
            </small>
            {c.excerptBackground && <p className="whitespace-pre-wrap break-all">回答选段：{c.excerptBackground}</p>}
            {preview && (
                <>
                    {c.expectedCalls === 0 ? <p>没有找到可核验的原文，不会外发本次提问或资料。</p> : <>
                        <strong>直接发送</strong>
                        <p>{["当前提问", ...preview.disclosure].join("、")}</p>
                    </>}
                    <strong>允许检索与工具</strong>
                    <span>{preview.permitted.join("、") || "未开放额外工具"}</span>
                    {preview.permitted.length > 0 && <small>允许调用不代表已经使用。</small>}
                    {webRequested && (
                        <small>联网时，搜索服务或公开站点可能收到由问题和资料生成的查询，可能另行收费。</small>
                    )}
                    <strong>已排除</strong>
                    <span>{preview.excluded.join("、") || "无额外排除项"}</span>
                    {showProblems && preview.problems.length > 0 && (
                        <p role="alert">
                            {preview.problems.join("；")}
                        </p>
                    )}
                </>
            )}
            {!preview && (
                <>
                    <strong>最终引用{c.citations.length ? " · " + c.citations.length : " · 无资料引文"}</strong>
                    {anchors(c.citations)}
                    <small>
                        仅核对引文和原文是否匹配，不证明推断正确。未标引文的内容不能视为资料事实。
                    </small>
                    <SearchRecord parts={parts} />
                </>
            )}
            {c.references.length > 0 && <strong>资料与引用范围</strong>}
            {c.references.map((r, i) => {
                const action = open(r);
                const label = `${kinds[r.type]} · ${r.title}${r.version !== undefined ? ` v${r.version}` : ""}${r.start !== undefined && r.end !== undefined ? ` · 字符 ${r.start + 1}–${r.end}` : ""}${r.historical ? " · 历史版本" : r.updated ? (r.policy === "follow" ? " · 已跟随更新" : " · 版本有变更") : ""}${r.reason ? " · " + r.reason : ""}`;
                return action ? (
                    <Button
                        key={i}
                        variant="ghost"
                        data-ask-reference={r.id}
                        onClick={action}
                    >
                        {label}
                        {r.type === "document" && r.version !== undefined && " · 打开当前文档"}
                    </Button>
                ) : (
                    <span key={i}>{label} · 无定位信息</span>
                );
            })}
            {c.memories.length > 0 && <strong>记忆 · {c.memories.length} 条</strong>}
            {c.memories.map((m) => (
                <span key={m.id}>
                    {m.topic} · v{m.revision}
                </span>
            ))}
            {c.historyIds.length > 0 && (
                <details>
                    <summary>历史消息 · {c.historyIds.length} 条</summary>
                    {c.historyIds.map((id) => {
                        const owner = history.get(id);
                        return owner ? (
                            <Button
                                variant="ghost"
                                key={id}
                                onClick={() => onOpenMessage(owner, id)}
                            >
                                定位消息 · {id}
                            </Button>
                        ) : (
                            <small key={id}>{id} · 无对话定位信息</small>
                        );
                    })}
                </details>
            )}
            {c.retrieved.length > 0 && (
                <details onToggle={(e) => setShowAnchors(e.currentTarget.open)}>
                    <summary>
                        {preview ? "计划读取" : c.reading === "relevant" ? "检索命中" : "原文范围"} ·{" "}
                        {c.retrieved.length} 个片段
                    </summary>
                    {showAnchors && anchors(c.retrieved)}
                </details>
            )}
            {c.coverage.map((row) => (
                <div key={[row.sourceId, row.versionId].join(":")}>
                    <Button variant="ghost" onClick={() => setTarget(row)}>
                        {row.title} ·{" "}
                        {preview
                            ? `计划读取 ${c.reading === "analyze" ? row.expected : row.processed}/${row.expected} 个片段`
                            : `已读取 ${row.processed}/${row.expected} 个片段`}
                    </Button>
                    {!preview && row.processed < row.expected && c.reading !== "relevant" && (
                        <small>仅部分完成，未处理的片段不能作为依据。</small>
                    )}
                    {row.failed.length > 0 && (
                        <p>失败区间：{row.failed.join("、")}</p>
                    )}
                    {row.gaps.length > 0 && <p>缺口：{row.gaps.join("；")}</p>}
                </div>
            ))}
            {c.reading === "relevant" && (
                <small>只核对相关片段，未命中不代表全文没有。</small>
            )}
            {preview && <ContextMetrics context={preview} />}
            {target && (
                <SourceViewer
                    key={[target.sourceId, target.versionId].join(":")}
                    sourceId={target.sourceId}
                    versionId={target.versionId}
                    chunkId={target.chunkId}
                    onClose={() => setTarget(undefined)}
                    onReanalyze={
                        can("knowledge", "send") ? onReanalyze : undefined
                    }
                />
            )}
        </div>
    );
}

export function ContextMetrics({ context: c }: { context: MessageContext }) {
    return (
        <div className="grid gap-1 text-[var(--muted)]">
            <small>
                {c.summary ? "使用阶段摘要" : "未用阶段摘要"}
                {c.spaceRevision !== undefined && ` · 空间修订 ${c.spaceRevision}`}
            </small>
            {c.expectedCalls !== 0 && <small>
                {c.batchInputTokens ? "累计输入估算" : "输入估算"}{" "}
                {c.estimatedTokens} Token · 单次容量 {c.capacity ?? "未知"} · 回答预留{" "}
                {c.reservedTokens} · {callSummary(c)}
                {c.batchInputTokens &&
                    `，其中分批核对输入约 ${c.batchInputTokens} Token`}
            </small>}
        </div>
    );
}
