import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import type { ImageFailedPart, ImagePendingPart, ImageProposalPart, ImageRecoveryScope, ImageResultPart, ImageTarget } from "@shared/ai/image-studio.ts";
import { Button } from "../../components/ui/button.tsx";
import { AccountContext } from "../../app/confirmed-account.tsx";
import { api } from "../../lib/api.ts";
import { subscribeAiCapabilitiesChanged } from "../omnibox/useAiModels.ts";
import { useAiAccess, useAiScope } from "./ai-access.tsx";
import type { ImageDraft } from "./image-ui.ts";
import { selectTarget, supportsSize, targetLabel, targetOwner, targetsUrl } from "./image-submission.ts";
import { useImageBatches } from "./ImageBatchStatus.tsx";
import { ImageResultSlot } from "./ImageResultSlot.tsx";

export type StudioDraft = ImageDraft & { proposalId?: string; recoveryReason?: string; recoveredTaskId?: string };
interface Interaction {
    scope: ImageRecoveryScope;
    blocked: boolean;
    review: (draft: StudioDraft) => void;
    preview: (part: ImageResultPart) => void;
    dismiss: (id: string) => void;
    confirm: (draft: StudioDraft, target: ImageTarget) => void;
    submitted: ReadonlySet<string>;
    dismissed: ReadonlySet<string>;
    busy: boolean;
    dirty: boolean;
    pending: boolean;
    editing: boolean;
    editingProposal?: string;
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
    const owner = useContext(AccountContext)?.owner;
    const url = enabled ? targetsUrl(false, space ?? null) : null;
    const key = useMemo(() => ({ account, version, url }), [account, version, url]);
    const [catalog, setCatalog] = useState<{ key: typeof key; target?: ImageTarget }>();
    useEffect(() => {
        if (!url) return;
        const ctl = new AbortController();
        const unsubscribe = subscribeAiCapabilitiesChanged(() => setVersion((n) => n + 1));
        api<ImageTarget[]>(url, { expectedUserId: owner, signal: ctl.signal }).then((targets) => {
            if (!ctl.signal.aborted) setCatalog({ key, target: selectTarget(targets, false) });
        }).catch(() => {
            if (!ctl.signal.aborted) setCatalog(undefined);
        });
        return () => { ctl.abort(); unsubscribe(); };
    }, [key, url, owner]);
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
    const batches = useImageBatches();
    const canSend = useAiAccess()("images", "send");
    const submitted = studio?.submitted.has(id);
    const ignored = studio?.dismissed.has(id);
    const [dismissed, setDismissed] = useState(false);
    const observe = proposals?.observe;
    const active = !part.edit && canSend && !submitted && !ignored && !dismissed;
    useEffect(() => {
        if (active) return observe?.();
    }, [observe, active]);
    const target = !part.edit && !studio?.blocked ? proposals?.target : undefined;
    const items = part.items ?? Array.from({ length: part.count }, () => ({ size: part.size ?? "auto", prompt: undefined }));
    const sizes = new Map<string, number>();
    for (const { size } of items) sizes.set(size, (sizes.get(size) ?? 0) + 1);
    if (submitted || ignored || dismissed) return <p role="status">{submitted ? "已提交" : "已忽略"}</p>;
    const direct = canSend && studio && !studio.editing && !studio.dirty && !studio.pending && !batches?.unresolved && target && !!part.prompt.trim() &&
        items.length > 0 && items.length <= 4 && items.every(({ size }) => supportsSize(target, size) && (size === "auto") === (items[0].size === "auto"));
    const draft = { ...part, proposalId: id };
    const review = () => studio?.review(draft);
    return (
        <div className="image-studio-panel">
            <strong>{part.edit ? "建议编辑图片" : "建议生成图片"}</strong>
            <p>{part.prompt}</p>
            {items.map((item, i) => item.prompt && item.prompt !== part.prompt && <p key={i}>{item.size === "auto" ? "自动" : item.size}：{item.prompt}</p>)}
            <p>{[...sizes].map(([size, n]) => `${size === "auto" ? "自动" : size} ×${n}`).join(" · ")}</p>
            {target && <p>{targetLabel(target)}（{targetOwner(target)}）</p>}
            <div className="image-studio-tools">
                {canSend && studio && <>
                    {direct && <Button variant="default" disabled={studio.busy} data-ask-action="image-confirm"
                        data-agent-confirm="发送图片生成请求" onClick={() => studio.confirm(draft, target)}>确认生成</Button>}
                    <Button disabled={studio.busy} data-ask-action="image-review" onClick={review}>
                        {studio.editingProposal === id ? "返回编辑" : part.edit ? "选择原图并编辑" : "修改参数"}
                    </Button>
                </>}
                <Button disabled={studio?.busy || studio?.pending} variant="ghost" data-ask-action="image-dismiss" onClick={() => { if (studio) studio.dismiss(id); else setDismissed(true); }}>拒绝</Button>
            </div>
        </div>
    );
}

export function ImageMessage(props: { part: ImageResultPart | ImagePendingPart | ImageFailedPart; proposalId?: never } | { part: ImageProposalPart; proposalId: string }) {
    const studio = useContext(Studio);
    if (props.proposalId !== undefined) return <Proposal part={props.part} id={props.proposalId} />;
    const { part } = props;
    return <ImageResultSlot part={part} studio={studio} />;
}
