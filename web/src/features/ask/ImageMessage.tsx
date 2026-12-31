import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ImageFailedPart, ImagePendingPart, ImageProposalPart, ImageRecoveryScope, ImageRequest, ImageResultPart, ImageTarget } from "@shared/ai/image-studio.ts";
import type { TaskSnapshot } from "@shared/ai/tasks.ts";
import { Button } from "../../components/ui/button.tsx";
import { AccountContext } from "../../app/confirmed-account.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { useAiSubmission } from "../../lib/use-ai-submission.ts";
import { subscribeAiCapabilitiesChanged } from "../omnibox/useAiModels.ts";
import { useAiAccess, useAiScope } from "./ai-access.tsx";
import { useApplyImageAsWallpaper } from "./ImageSave.tsx";
import { fileName, imageUrl, type ImageDraft } from "./image-ui.ts";
import { selectTarget, sendImage, supportsSize, targetLabel, targetOwner, useAuthorizeImage } from "./image-submission.ts";

export type StudioDraft = ImageDraft & { proposalId?: string };
interface Interaction {
    scope: ImageRecoveryScope;
    blocked: boolean;
    review: (draft: StudioDraft) => void;
    preview: (part: ImageResultPart) => void;
    dismiss: (id: string) => void;
    proposalKeys: Map<string, string>;
    submitted: (task: TaskSnapshot, payload: ImageRequest, id?: string) => void;
    editingId?: string;
    submittedId?: string;
}
const Register = createContext<((value: Interaction | null) => void) | null>(null);
const Studio = createContext<Interaction | null>(null);
const Proposals = createContext<{ target?: ImageTarget; observe: () => () => void } | null>(null);

export function useImageInteraction(value: Interaction) {
    const register = useContext(Register);
    useLayoutEffect(() => {
        register?.(value);
        return () => register?.(null);
    }, [register, value]);
}

export function ImageInteractionProvider({ children }: { children: ReactNode }) {
    const [studio, register] = useState<Interaction | null>(null);
    const [count, setCount] = useState(0);
    const [version, setVersion] = useState(0);
    const account = useAiScope();
    const space = studio?.scope.spaceId;
    const enabled = !!studio && !studio.blocked && count > 0;
    const url = enabled ? "/api/ai/images/targets?edit=false" + (space ? "&spaceId=" + encodeURIComponent(space) : "") : null;
    const [catalog, setCatalog] = useState<{ key: string; target?: ImageTarget }>();
    const key = `${account}:${version}:${url}`;
    useEffect(() => {
        if (!url) return;
        const ctl = new AbortController();
        const unsubscribe = subscribeAiCapabilitiesChanged(() => setVersion((n) => n + 1));
        api<ImageTarget[]>(url, { signal: ctl.signal }).then((targets) => {
            if (!ctl.signal.aborted) setCatalog({ key, target: selectTarget(targets, false) });
        }).catch(() => {
            if (!ctl.signal.aborted) setCatalog(undefined);
        });
        return () => { ctl.abort(); unsubscribe(); };
    }, [key, url]);
    const target = catalog?.key === key ? catalog.target : undefined;
    const proposals = useMemo(() => ({
        target,
        observe() {
            setCount((n) => n + 1);
            return () => setCount((n) => n - 1);
        },
    }), [target]);
    return (
        <Register.Provider value={register}>
            <Studio.Provider value={studio}>
                <Proposals.Provider value={proposals}>{children}</Proposals.Provider>
            </Studio.Provider>
        </Register.Provider>
    );
}

function Proposal({ part, id }: { part: ImageProposalPart; id: string }) {
    const studio = useContext(Studio);
    const proposals = useContext(Proposals);
    const canSend = useAiAccess()("images", "send");
    const owner = useContext(AccountContext)?.owner;
    const account = useAiScope();
    const authorize = useAuthorizeImage();
    const [status, setStatus] = useState("");
    const [error, setError] = useState("");
    const lock = useRef(false);
    const submitted = studio?.submittedId === id;
    useEffect(() => { if (submitted) setStatus("已提交"); }, [submitted]);
    const observe = proposals?.observe;
    const active = !part.edit && canSend && (!status || status === "提交中…");
    useEffect(() => {
        if (active) return observe?.();
    }, [observe, active]);
    const target = !part.edit && !studio?.blocked ? proposals?.target : undefined;
    const items = part.items ?? Array.from({ length: part.count }, () => ({ size: part.size ?? "auto", prompt: undefined }));
    const sizes = new Map<string, number>();
    for (const { size } of items) sizes.set(size, (sizes.get(size) ?? 0) + 1);
    const direct = canSend && studio && studio.editingId !== id && target && items.every(({ size }) => supportsSize(target, size));
    const signalFor = useAiSubmission(direct ? JSON.stringify([account, studio.scope, target.modelPk, target.configurationId, part]) : false);
    if (submitted || (status && status !== "提交中…")) return <p role="status">{submitted ? "已提交" : status}</p>;
    const review = () => studio?.review({ ...part, proposalId: id });
    async function confirm() {
        if (!direct || !studio || !target) return review();
        if (lock.current) return;
        lock.current = true;
        setError("");
        setStatus("提交中…");
        const signal = signalFor();
        try {
            const payload = {
                ...studio.scope, modelPk: target.modelPk, configurationId: target.configurationId,
                prompt: part.prompt.trim(), size: items[0].size, count: items.length, sourceId: null, edit: false,
                items: items.map(({ size, prompt }) => prompt && prompt !== part.prompt ? { size, prompt } : { size }),
            };
            await authorize(payload);
            signal.throwIfAborted();
            const task = await sendImage(payload, studio.proposalKeys, signal, owner, id);
            signal.throwIfAborted();
            setStatus("已提交");
            studio.submitted(task, payload, id);
        } catch (e) {
            setStatus("");
            setError(signal.aborted ? "发送条件已变化，请重新核对。" : e instanceof Error ? e.message : "提交失败");
        } finally {
            lock.current = false;
        }
    }
    return (
        <div className="image-studio-panel">
            <strong>{part.edit ? "建议编辑图片" : "建议生成图片"}</strong>
            <p>{part.prompt}</p>
            {items.map((item, i) => item.prompt && item.prompt !== part.prompt && <p key={i}>{item.size === "auto" ? "自动" : item.size}：{item.prompt}</p>)}
            <p>{[...sizes].map(([size, n]) => `${size === "auto" ? "自动" : size} ×${n}`).join(" · ")}</p>
            {target && <p>{targetLabel(target)}（{targetOwner(target)}）</p>}
            <div className="image-studio-tools">
                {canSend && studio && <>
                    <Button variant="default" disabled={!!status} data-ask-action="image-confirm" data-agent-confirm={direct ? "发送图片生成请求" : undefined} onClick={confirm}>
                        {status || (direct ? "确认生成" : part.edit ? "选择原图并编辑" : "选择参数并生成")}
                    </Button>
                    <Button disabled={!!status} data-ask-action="image-review" onClick={review}>修改参数</Button>
                </>}
                <Button disabled={!!status} variant="ghost" data-ask-action="image-dismiss" onClick={() => { setStatus("已忽略"); studio?.dismiss(id); }}>拒绝</Button>
            </div>
            {error && <p role="alert">{error}</p>}
        </div>
    );
}

function ImageProgress({ part }: { part: ImagePendingPart | ImageFailedPart }) {
    const studio = useContext(Studio);
    const owner = useContext(AccountContext)?.owner;
    const canSend = useAiAccess()("images", "send");
    const [note, setNote] = useState("");
    const [busy, setBusy] = useState(false);
    const [blocked, setBlocked] = useState(false);
    const [unavailable, setUnavailable] = useState(false);
    const account = useAiScope();
    const pending = part.type === "image-pending";
    const uncertain = !pending && (part.uncertain || blocked);
    const signalFor = useAiSubmission(JSON.stringify([account, studio?.scope, studio?.blocked, part, canSend]));
    async function act() {
        const signal = signalFor();
        const path = "/api/ai/tasks/" + encodeURIComponent(part.taskId);
        setBusy(true);
        setNote("");
        try {
            if (pending) {
                await api(path + "/cancel", { method: "POST", signal, expectedUserId: owner });
                setNote("已请求停止");
                return;
            }
            const task = await api<TaskSnapshot>(path, { signal });
            if (signal.aborted) return;
            if (task.status === "unknown" || task.attempts.some((a) => a.status === "unknown" || a.receiptConflict)) {
                setBlocked(true);
                setNote("请向服务商核实扣费情况。");
            } else if (uncertain) {
                setNote(task.reason ?? (task.status === "succeeded" ? "已完成，请刷新对话。" : "请向服务商核实扣费情况。"));
            } else if (studio && task.conversationId === studio.scope.conversationId &&
                (task.status === "failed" || task.status === "partial" || task.status === "cancelled") &&
                (task.expiresAt === undefined || task.expiresAt > Date.now())) {
                studio.review({ prompt: part.prompt, size: part.size, modelPk: part.modelPk,
                    count: 1, edit: part.edit ?? !!part.sourceId, sourceId: part.sourceId });
            } else {
                setUnavailable(true);
                setNote("状态已变化，请刷新对话。");
            }
        } catch (e) {
            if (!signal.aborted) {
                if (!pending && e instanceof ApiError && (e.code === 404 || e.code === 410)) setUnavailable(true);
                setNote(e instanceof Error ? e.message : "无法读取状态");
            }
        } finally {
            setBusy(false);
        }
    }
    return (
        <div className={pending ? "image-progress image-progress-pending" : "image-progress"}
            style={{ aspectRatio: part.size === "auto" ? "1" : part.size.replace(/[:x]/, " / ") }}>
            <span role="status">{pending ? "正在生成…" : uncertain ? "结果未知，可能已计费" : part.reason || "生成失败"}</span>
            {!unavailable && (pending || uncertain || (studio && !studio.blocked && canSend)) && (
                <Button size="sm" variant="ghost" disabled={busy || (pending && note === "已请求停止")} onClick={act}>
                    {pending ? "停止" : uncertain ? "核实状态" : "重试"}
                </Button>
            )}
            {note && <span role="status">{note}</span>}
        </div>
    );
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

function Result({ part }: { part: ImageResultPart }) {
    const can = useAiAccess();
    const studio = useContext(Studio);
    const [error, setError] = useState(false);
    const [notice, setNotice] = useState<WallpaperNotice>(null);
    useEffect(() => {
        if (notice?.tone !== "status") return;
        const timer = globalThis.setTimeout(() => setNotice(null), 4000);
        return () => globalThis.clearTimeout(timer);
    }, [notice]);
    if (error) return <p>图片已移除或加载失败。<Button onClick={() => setError(false)}>重新加载</Button></p>;
    const preview = () => studio?.preview(part);
    return (
        <div className="image-studio-result">
            <Button className="image-studio-message" variant="content" onClick={preview} aria-label={`预览第 ${part.position} 张图片`}>
                <img src={imageUrl(part.imageId, "grid")} alt={part.prompt} loading="lazy" decoding="async" onError={() => setError(true)} />
            </Button>
            <div className="image-studio-tools image-result-actions">
                <Button size="sm" variant="ghost" onClick={preview}>预览</Button>
                {can("images", "send") && studio && (
                    <Button size="sm" variant="ghost" data-ask-action="image-edit" aria-label={`修改第 ${part.position} 张图片`}
                        onClick={() => studio.review({ edit: true, sourceId: part.imageId, sourceLabel: `第 ${part.position} 张`, prompt: "", count: 1 })}>编辑</Button>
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

export function ImageMessage(props: { part: ImageResultPart | ImagePendingPart | ImageFailedPart; proposalId?: never } | { part: ImageProposalPart; proposalId: string }) {
    if (props.proposalId !== undefined) return <Proposal part={props.part} id={props.proposalId} />;
    const { part } = props;
    return part.type === "image-result" ? <Result key={part.imageId} part={part} /> : <ImageProgress key={part.type + part.taskId + part.position} part={part} />;
}
