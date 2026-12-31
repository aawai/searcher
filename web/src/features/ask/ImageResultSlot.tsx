import { useContext, useEffect, useState } from "react";
import { AccountContext } from "../../app/confirmed-account.tsx";
import { api } from "../../lib/api.ts";
import type { ImageFailedPart, ImageRecoveryScope, ImageResultPart } from "@shared/ai/image-studio.ts";
import { Button } from "../../components/ui/button.tsx";
import { useAiSubmission } from "../../lib/use-ai-submission.ts";
import { useAiAccess, useAiScope } from "./ai-access.tsx";
import { sanitizeFailureReason } from "./assistant-message-adapter.ts";
import { imageSlotState, projectImageBatch, type ImageBatch, type ImageSlot } from "./image-batch.ts";
import { imageReadFailure, useImageBatches } from "./ImageBatchStatus.tsx";
import { useApplyImageAsWallpaper } from "./ImageSave.tsx";
import { fileName, generatedSource, imageUrl, useImageReadRevocations, type ImageDraft, type ImageVersion } from "./image-ui.ts";
import "./image-results.css";

interface Studio {
    blocked: boolean;
    scope: ImageRecoveryScope;
    review: (draft: ImageDraft) => void;
    preview: (part: ImageResultPart) => void;
}

function FailedAction({ part, batch, studio }: { part: ImageFailedPart; batch: ImageBatch; studio: Studio | null }) {
    const batches = useImageBatches();
    const account = useAiScope();
    const owner = useContext(AccountContext)?.owner;
    const pendingRevocations = useImageReadRevocations(batches?.revoked);
    const canSend = useAiAccess()("images", "send");
    const [note, setNote] = useState("");
    const [busy, setBusy] = useState(false);
    const signalFor = useAiSubmission(JSON.stringify([account, studio?.scope, studio?.blocked, part, canSend, batch.unknown]));
    const retry = batch.checkpointFailed?.includes(part.position);
    const lookup = !batch.task && !batches?.recovering.has(batch.id) && !batch.cells.some(cell => cell.type === "image-pending") &&
        batch.cells.find(cell => cell.type === "image-failed")?.position === part.position;
    if (!batches || batch.active || batch.unknown || batch.expired) return null;
    if (!lookup && (!batch.settled || !canSend || !studio || studio.blocked)) return null;
    const { verify, byId, revoked } = batches;
    async function act() {
        const signal = signalFor();
        setBusy(true);
        setNote("");
        try {
            let sourceTaskId: string | undefined;
            if (!lookup && generatedSource(part.sourceId)) {
                pendingRevocations.current = new Set();
                for (const candidate of byId.values()) {
                    if (candidate.cells.some(cell => cell.type === "image-result" && cell.imageId === part.sourceId && cell.taskId === candidate.id)) {
                        sourceTaskId = candidate.id;
                        break;
                    }
                }
                if (!sourceTaskId) {
                    const versions = await api<ImageVersion[]>("/api/ai/images/" + encodeURIComponent(part.sourceId) + "/versions",
                        { signal, expectedUserId: owner });
                    if (signal.aborted) return;
                    sourceTaskId = versions.find(version => version.id === part.sourceId)?.messageId;
                }
                if (!sourceTaskId || revoked.has(sourceTaskId) || pendingRevocations.current.has(sourceTaskId)) {
                    setNote("原图已不可用，请重新选择参考图。");
                    return;
                }
            }
            const task = await verify(part.taskId, "image");
            if (signal.aborted) return;
            const next = projectImageBatch(part.taskId, batch.cells, task, batch.uncertainMessage);
            if (task.taskId !== part.taskId || (studio && task.conversationId !== studio.scope.conversationId)) {
                setNote("图片任务已不可用。");
            } else if (lookup) {
                setNote("已核实任务状态。");
            } else if (sourceTaskId && pendingRevocations.current?.has(sourceTaskId)) {
                setNote("原图已不可用，请重新选择参考图。");
            } else if (studio && next.settled &&
                next.checkpointFailed?.includes(part.position) === retry &&
                imageSlotState(part, next) === imageSlotState(part, batch)) {
                studio.review({ prompt: part.prompt, size: part.size, modelPk: part.modelPk, count: 1,
                    edit: part.edit ?? !!part.sourceId, sourceId: part.sourceId, sourceTaskId });
            } else if (!next.unknown) setNote("任务状态已变化，请重新核实。");
        } catch (error) {
            if (!signal.aborted) setNote(imageReadFailure(error));
        } finally {
            pendingRevocations.current = null;
            setBusy(false);
        }
    }
    return <>
        <Button size="sm" variant="ghost" disabled={busy} onClick={act}
            data-ask-action={lookup ? "verify-image-batch" : retry ? "image-retry" : "image-reedit"}>
            {busy ? "正在核实" : lookup ? "核实状态" : retry ? "重试该张" : "重新编辑"}
        </Button>
        {note && <span role="alert">{note}</span>}
    </>;
}

function Outline({ size }: { size: string }) {
    const [w, h] = size.split(/[:x]/).map(Number);
    const ratio = w && h ? Math.max(1 / 8, Math.min(8, w / h)) : 1;
    return <span className="image-slot-outline" data-auto={size === "auto" || undefined} aria-hidden="true"
        style={{ width: Math.min(1, ratio) * 100 + "%", height: Math.min(1, 1 / ratio) * 100 + "%" }} />;
}

export function ImageResultSlot({ part, studio }: { part: ImageSlot; studio: Studio | null }) {
    const batches = useImageBatches();
    if (batches?.revoked.has(part.taskId)) return null;
    if (part.type === "image-result") return <Result key={part.imageId} part={part} studio={studio} />;
    const batch = batches?.byId.get(part.taskId);
    const state = batches?.cancelling.has(part.taskId) && part.type === "image-pending" && !batch?.unknown
        ? "syncing" : imageSlotState(part, batch);
    const pending = part.type === "image-pending";
    const label = state === "unknown" ? "结果未知" : state === "stopped" ? "已停止" :
        state === "generating" ? "生成中" : state === "waiting" ? "等待" : state === "syncing" ? "同步中" :
        !pending && part.reason ? sanitizeFailureReason(part.reason) :
        batch?.task?.reason ? sanitizeFailureReason(batch.task.reason) : "生成失败";
    return <div className={pending ? "image-progress image-progress-pending" : "image-progress"}
        data-ask-image-state={state} data-ask-position={part.position}>
        {pending && <div className="image-slot-frame"><Outline size={part.size} /></div>}
        <span>{part.position} · {label}</span>
        <span className="image-slot-size">{part.size === "auto" ? "自动" : part.size}</span>
        {!pending && batch && <FailedAction key={part.taskId + ":" + part.position} part={part} batch={batch} studio={studio} />}
    </div>;
}

type WallpaperNotice = { tone: "status" | "error"; text: string } | null;

function WallpaperAction({ part, onNotice }: { part: ImageResultPart; onNotice: (notice: WallpaperNotice) => void }) {
    const apply = useApplyImageAsWallpaper();
    const [applying, setApplying] = useState(false);
    return (
        <Button size="sm" variant="ghost" disabled={applying} data-agent-confirm="设为壁纸" onClick={async () => {
            try {
                setApplying(true);
                onNotice(null);
                await apply(part.imageId, part.bytes);
                onNotice({ tone: "status", text: "已设为壁纸" });
            } catch (e) {
                onNotice({ tone: "error", text: e instanceof Error ? e.message : "设置失败" });
            } finally {
                setApplying(false);
            }
        }}>{applying ? "设置中…" : "设为壁纸"}</Button>
    );
}

function Result({ part, studio }: { part: ImageResultPart; studio: Studio | null }) {
    const can = useAiAccess();
    const [error, setError] = useState(false);
    const [notice, setNotice] = useState<WallpaperNotice>(null);
    useEffect(() => {
        if (notice?.tone !== "status") return;
        const timer = globalThis.setTimeout(() => setNotice(null), 4000);
        return () => globalThis.clearTimeout(timer);
    }, [notice]);
    if (error) return <p className="image-progress" data-ask-image-state="saved" data-ask-position={part.position}>图片已移除或加载失败。<Button onClick={() => setError(false)}>重新加载</Button></p>;
    const preview = () => studio?.preview(part);
    const [width, height] = part.size.split(/[:x]/).map(Number);
    const framing = width && height ? Math.max(0.65, Math.min(2.4, width / height)) : 1;
    return (
        <div className="image-studio-result" data-ask-image-state="saved" data-ask-position={part.position}>
            <Button className="image-studio-message" style={{ aspectRatio: framing }} variant="content" disabled={!studio} onClick={preview} aria-label={`预览第 ${part.position} 张图片`}>
                <img src={imageUrl(part.imageId, "grid")} alt={part.prompt} loading="lazy" decoding="async" onError={() => setError(true)} />
            </Button>
            <div className="image-result-actions">
                {can("images", "send") && studio && !studio.blocked && (
                    <Button size="sm" variant="ghost" data-ask-action="image-edit" aria-label={`修改第 ${part.position} 张图片`}
                        onClick={() => studio.review({ edit: true, sourceId: part.imageId, sourceTaskId: part.taskId, sourceLabel: `第 ${part.position} 张`, prompt: "", count: 1 })}>编辑</Button>
                )}
                <a href={imageUrl(part.imageId, "download")} download={fileName(part)}>下载</a>
                {can("images", "write") && <WallpaperAction part={part} onNotice={setNotice} />}
            </div>
            {notice && (
                <p className="image-wallpaper-note" role={notice.tone === "error" ? "alert" : "status"}>
                    {notice.text}
                </p>
            )}
        </div>
    );
}
