import { useAiAccess } from "./ai-access.tsx";
import { useState } from "react";
import type {
    ContextEntry,
    ContextPreview,
    EvidenceAnchor,
    MessageContext,
} from "@shared/ai/context.ts";
import type { SourceSelection } from "@shared/ai/sources.ts";
import { Button } from "../../components/ui/button.tsx";
import { SourceViewer } from "./SourceViewer.tsx";
import "./context-inspector.css";

export function callSummary(context: Pick<MessageContext, "batchInputTokens" | "expectedCalls">) {
    return context.batchInputTokens
        ? `最多 ${context.expectedCalls} 次调用（含分批分析与综合）`
        : `预计 ${context.expectedCalls} 次调用`;
}

export const modes = {
    normal: "常规",
    strict: "仅依据所选资料",
    combined: "资料与联网结合",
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
    onOpenMessage: (conversationId: string, messageId?: string) => void;
    onOpenDocument: (id: string) => void;
    onReanalyze: (selection: SourceSelection) => void;
}
export function MessageEvidence(props: Props) {
    const { context: c } = props;
    const [expanded, setExpanded] = useState(false);
    return (
        <details
            className="ask-evidence"
            onToggle={(e) => setExpanded(e.currentTarget.open)}
            data-ask-evidence={c.verification ?? "manifest"}
        >
            <summary>
                本次使用 ·{" "}
                {c.references.length
                    ? c.references.length + " 项来源"
                    : c.recipient}
                {c.retrieved.length > 0 &&
                    " · " + c.retrieved.length + " 个片段"}
                {c.citations.length > 0 &&
                    " · " + c.citations.length + " 条引文"}
                {c.verification && ` · ${verification[c.verification]}`}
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
export function ContextManifest({
    context: c,
    onOpenMessage,
    onOpenDocument,
    onReanalyze,
}: Omit<Props, "context" | "onReanalyze"> & {
    context: MessageContext | ContextPreview;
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
                {preview ? "将发送给" : "接收方"} {c.recipient} / {c.model}
            </strong>
            <small>
                {modes[c.mode]} · {readings[c.reading]}
                {c.spaceRevision !== undefined &&
                    ` · 空间修订 ${c.spaceRevision}`}
            </small>
            {preview && (
                <>
                    <p>{["当前提问", ...preview.disclosure].join("、")}</p>
                    {preview.problems.length > 0 && (
                        <p role="alert">
                            {preview.problems.join("；")}{" "}
                            请减少材料、调整读取方式或更换模型。
                        </p>
                    )}
                </>
            )}
            {!preview && (
                <>
                    <strong>最终引用 · {c.citations.length}</strong>
                    {anchors(c.citations)}
                    <small>
                        仅核对引文和原文是否匹配，不证明推断正确。未标引文的内容不能视为资料事实。
                    </small>
                </>
            )}
            <strong>直接引用与资料范围</strong>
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
                    </Button>
                ) : (
                    <span key={i}>{label} · 无定位信息</span>
                );
            })}
            <small>
                {c.summary ? "使用阶段摘要" : "未用阶段摘要"} · 检索历史{" "}
                {c.historyIds.length} 条 · 记忆 {c.memories.length} 条
            </small>
            {c.memories.map((m) => (
                <span key={m.id}>
                    {m.topic} · v{m.revision}
                </span>
            ))}
            {c.historyIds.length > 0 && (
                <details>
                    <summary>历史消息</summary>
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
                        {preview ? "计划读取" : "检索与读取"} ·{" "}
                        {c.retrieved.length} 个片段
                    </summary>
                    {showAnchors && anchors(c.retrieved)}
                </details>
            )}
            {c.coverage.map((row) => (
                <div key={row.versionId}>
                    <Button variant="ghost" onClick={() => setTarget(row)}>
                        {row.title} ·{" "}
                        {preview
                            ? `计划读取 ${c.reading === "analyze" ? row.expected : row.processed}/${row.expected} 个片段`
                            : `已处理 ${row.processed}/${row.expected} 个片段`}
                    </Button>
                    {row.failed.length > 0 && (
                        <p>失败区间：{row.failed.join("、")}</p>
                    )}
                    {row.gaps.length > 0 && <p>缺口：{row.gaps.join("；")}</p>}
                </div>
            ))}
            {c.reading === "relevant" && (
                <small>只核对相关片段，未命中不代表全文没有。</small>
            )}
            {preview && (
                <>
                    <strong>允许检索与工具</strong>
                    <span>
                        {preview.permitted.join("、") || "未开放额外工具"}
                    </span>
                    <strong>已排除</strong>
                    <span>{preview.excluded.join("、") || "无额外排除项"}</span>
                </>
            )}
            <small>
                {!preview && (
                    <>
                        {c.batchInputTokens ? "累计输入估算" : "输入估算"}{" "}
                        {c.estimatedTokens} Token · 单次容量{" "}
                        {c.capacity ?? "未知"} · 回答预留 {c.reservedTokens}{" "}
                        ·{" "}
                    </>
                )}
                {callSummary(c)}
                {c.batchInputTokens &&
                    `，其中分批核对输入约 ${c.batchInputTokens} Token`}
            </small>
            {target && (
                <SourceViewer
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
