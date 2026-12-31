import { ChevronDown, X } from "lucide-react";
import { Textarea } from "@ui-sdk/react/textarea";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import type { SourceVersion } from "@shared/ai/sources.ts";
import { AccountContext } from "../../app/confirmed-account.tsx";
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AiConversationDto, AiMessageDto } from "@shared/ai/types.ts";
import type { ImageRecoveryScope, ImageRequest, ImageResultPart, ImageTarget } from "@shared/ai/image-studio.ts";
import type { TaskSnapshot } from "@shared/ai/tasks.ts";
import { Button } from "../../components/ui/button.tsx";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogClose } from "../../components/ui/dialog.tsx";
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup,
    DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import { api } from "../../lib/api.ts";
import { ImageSizes } from "./ImageSizes.tsx";
import { useImageInteraction, type StudioDraft } from "./ImageMessage.tsx";
import { imageItems, imageScope, sameScope, selectTarget, targetLabel, targetOwner, targetsUrl, useImageSubmission } from "./image-submission.ts";
import { creativeDraft, useImageWorkspace, type CreativeDraft, type ImageWorkspace } from "./useImageWorkspace.ts";
import { ImageDetail, ImageGallery } from "./ImageGallery.tsx";
import type { RevokedImageIds } from "./useChatTasks.ts";
import { uncertainOutcome } from "./GenerationStatus.tsx";
import { useAiPolicy, useAiScope } from "./ai-access.tsx";
import { useEscapeLayer } from "../../components/ui/escape-layer-stack.tsx";
import { useWindowSurface } from "../../components/ui/window-surface.tsx";
import { subscribeAiCapabilitiesChanged } from "../omnibox/useAiModels.ts";
import { referenceUrl, type ImageActions } from "./image-ui.ts";
import "./image-studio.css";

export { ImageInteractionProvider, ImageMessage } from "./ImageMessage.tsx";

interface StudioProps {
    adopting?: boolean;
    bindingChat?: boolean;
    messages?: readonly AiMessageDto[];
    tasks?: readonly TaskSnapshot[];
    workspace?: ImageWorkspace;
    revokedImageIds?: RevokedImageIds;
    onVerify?: (id: string, kind: "image") => Promise<TaskSnapshot>;
    onSubmitted?: (task: TaskSnapshot, payload: ImageRequest, sourceTaskId?: string) => void;
    entry?: "generate" | "edit";
    conversation: AiConversationDto | null;
    spaceId?: string | null;
    historyEnabled: boolean;
    onOpen: (conversationId: string, messageId: string) => void;
    initialPrompt?: string;
    autoOpen?: boolean;
    inline?: boolean;
    sideThread?: boolean;
    command?: { id: string; kind: "generate" | "gallery"; prompt?: string; draft?: StudioDraft };
    onManageModels?: () => void;
    onSurfaceChange?: (
        surface: "inline" | "generate" | "edit" | undefined,
    ) => void;
    onReturn?: () => void;
    imageDraft?: React.RefObject<boolean>;
}
type Overlay = "blocked" | "gallery" | "pick" | "discard" | StudioDraft | ImageResultPart;

export function ImageStudio(props: StudioProps) {
    return props.workspace ? <StudioSurface key={props.workspace.store.id} {...props} workspace={props.workspace} /> : <IndependentStudio {...props} />;
}
function IndependentStudio(props: StudioProps) {
    const workspace = useImageWorkspace(props.conversation?.id ?? "new");
    return <StudioSurface key={workspace.store.id} {...props} workspace={workspace} />;
}

function useReloadWarning(workspace: ImageWorkspace, scope: ImageRecoveryScope) {
    const owner = useContext(AccountContext)?.owner;
    const { store } = workspace;
    useLayoutEffect(() => {
        if (!owner) return;
        const key = "ask-image-loss:" + JSON.stringify([owner, scope.conversationId]);
        try {
            const marker = window.sessionStorage.getItem(key);
            window.sessionStorage.removeItem(key);
            const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
            if (marker && navigation?.type === "reload" && !store.snapshot().draft) {
                const file = marker.includes("file");
                store.replace(creativeDraft({ edit: file, prompt: "", count: 1 }, scope));
                store.update({ lost: { file, pending: marker.includes("pending") } });
            }
        } catch {
            // Storage may be disabled. No image or request material is persisted.
        }
        function pageHide(event: PageTransitionEvent) {
            if (event.persisted) return;
            const { draft, pending, lost } = store.snapshot();
            const marker = (draft?.file || lost?.file ? "file" : "") + (pending || lost?.pending ? "pending" : "");
            if (!marker) return;
            try { window.sessionStorage.setItem(key, marker); } catch { /* Private storage unavailable. */ }
        }
        window.addEventListener("pagehide", pageHide);
        return () => window.removeEventListener("pagehide", pageHide);
    }, [store, owner, scope.conversationId]);
}

function StudioSurface(props: StudioProps & { workspace: ImageWorkspace }) {
    const { workspace, conversation, spaceId, historyEnabled, onSurfaceChange, imageDraft, command,
        inline, entry, sideThread, onSubmitted, onVerify, revokedImageIds } = props;
    const { store, draft, editing, pending, phase, dirty } = workspace;
    const { can, state: access } = useAiPolicy();
    const binding = props.adopting ? "image" : props.bindingChat ? "chat" : undefined;
    const canSend = can("images", "send");
    const sourceAllowed = can("knowledge", "send");
    const scope = useMemo(() => imageScope({ conversation, spaceId, historyEnabled }), [conversation, spaceId, historyEnabled]);
    const [overlay, setOverlay] = useState<Overlay>();
    const [epoch, setEpoch] = useState(0);
    const catalogRevision = useRef(0);
    const prompt = useRef<HTMLTextAreaElement>(null);
    const standalone = useRef<HTMLButtonElement>(null);
    const restore = useRef(false);
    const foreground = useWindowSurface()?.active ?? true;
    const revoked = (id?: string) => !!id && !!revokedImageIds?.has(id);
    const preview = overlay && typeof overlay === "object" && "imageId" in overlay ? overlay : undefined;
    const replacement = overlay && typeof overlay === "object" && !("imageId" in overlay) ? overlay : undefined;
    const revokedReference = (item?: CreativeDraft) => !!item?.edit && revoked(item.sourceTaskId);
    const deniedSource = (item?: CreativeDraft) => !!item?.edit && !!item.source?.startsWith("source:") && !sourceAllowed;
    const invalid = revokedReference(draft) || deniedSource(draft);
    const authorized = canSend && (!scope.spaceId || can("spaces", "send"));
    const maySend = !sideThread && authorized;
    const blockedIntent = revoked(pending?.taskId) || revokedReference(pending?.draft) ||
        (access === "ready" && (!authorized || deniedSource(pending?.draft)));
    const active = editing && !sideThread;
    useReloadWarning(workspace, scope);
    const { submit, verify, accept } = useImageSubmission({
        workspace, scope, allowed: maySend && !invalid && !blockedIntent && (!binding || !!pending?.taskId),
        epoch, catalogRevision, onVerify, onSubmitted,
        returned() {
            if (imageDraft) imageDraft.current = false;
            restore.current = true;
            store.trigger = null;
        },
    });
    useLayoutEffect(() => {
        if (phase || !authorized || blockedIntent || !pending?.taskId || pending.blocked) return;
        const latest = props.tasks?.find(task => task.taskId === pending.taskId);
        if (latest && !uncertainOutcome(latest) && (!latest.expiresAt || latest.expiresAt > Date.now())) accept(pending, latest);
    }, [props.tasks, pending, phase, authorized, blockedIntent]);
    useLayoutEffect(() => {
        if (imageDraft) imageDraft.current = dirty;
    }, [dirty, imageDraft]);
    const mounted = editing || dirty;
    useLayoutEffect(() => {
        if (!mounted || !onSurfaceChange) return;
        onSurfaceChange(inline ? "inline" : (entry ?? "generate"));
        return () => onSurfaceChange(undefined);
    }, [mounted, entry, inline, onSurfaceChange]);
    function refresh() {
        setEpoch(++catalogRevision.current);
    }
    useLayoutEffect(() => subscribeAiCapabilitiesChanged(refresh), []);
    const overlayBlocked = revoked(preview?.taskId) || revoked(replacement?.sourceTaskId) || (overlay === "pick" && !maySend);
    useLayoutEffect(() => {
        if (overlayBlocked) setOverlay(undefined);
    }, [overlayBlocked]);
    useLayoutEffect(() => {
        if (sideThread && editing) store.update({ editing: false });
        if (workspace.binding && ((access === "ready" && !authorized) || !sameScope(workspace.binding.scope, scope))) store.update({ binding: undefined });
        if (draft && !sameScope(scope, draft.scope) && !scope.conversationId && !draft.scope.conversationId && !phase)
            store.modify({ scope });
        // A known task only needs a GET after reauthorization. Never reopen a blocked POST.
        if (pending && !pending.taskId && !pending.blocked && (blockedIntent || !sameScope(scope, pending.draft.scope, false)))
            store.update({ pending: { ...pending, blocked: true } });
    }, [sideThread, editing, store, workspace.binding, access, authorized, scope, draft, pending, phase, blockedIntent]);

    function close(discard = false) {
        restore.current = true;
        const field = prompt.current;
        if (field) store.selection = [field.selectionStart, field.selectionEnd, field.selectionDirection];
        if (discard || !dirty) { store.update({ lost: undefined }); store.replace(); }
        else store.update({ editing: false });
    }
    function compose(next?: StudioDraft, replace = false) {
        if (sideThread) return setOverlay("blocked");
        if ((!canSend && !dirty) || phase) return;
        if (!editing) store.trigger = next && document.activeElement instanceof HTMLElement ? document.activeElement : null;
        if (workspace.lost || pending || draft && (!next || next.proposalId && next.proposalId === draft.initial.proposalId)) {
            store.update({ editing: true });
            prompt.current?.focus();
        } else if (dirty && !replace) {
            setOverlay(next);
            return;
        } else {
            const initial = next ?? { prompt: props.initialPrompt ?? "", edit: entry === "edit", count: 1 };
            store.replace(creativeDraft(initial, scope));
        }
        setOverlay(undefined);
    }
    useLayoutEffect(() => {
        if (command && store.handled !== command.id) {
            store.handled = command.id;
            if (command.kind === "gallery") setOverlay("gallery");
            else {
                const resume = draft && (!command.prompt?.trim() || command.prompt === draft.prompt);
                compose(command.draft ?? (resume ? undefined : { prompt: command.prompt ?? props.initialPrompt ?? "", edit: entry === "edit", count: 1 }));
                store.trigger = null;
            }
        } else if (props.autoOpen && !store.opened) compose();
        store.opened = true;
    }, [command, store, props.autoOpen]);
    const actions: ImageActions = {
        conversationId: scope.conversationId,
        tasks: props.tasks,
        compose,
        open(id, message) {
            setOverlay(undefined);
            props.onOpen(id, message);
        },
    };
    useImageInteraction({
        scope, blocked: !maySend || !!overlay,
        busy: !!phase, dirty, pending: !!pending || !!binding, editing: active,
        editingProposal: active ? draft?.initial.proposalId : undefined,
        submitted: workspace.submitted, dismissed: workspace.dismissed,
        review: compose,
        preview: setOverlay,
        confirm(item, target) {
            if (!maySend || binding || overlay || dirty || sideThread) return compose(item);
            const next = creativeDraft(item, scope);
            next.model = target.modelPk;
            void submit(next, target).then(() => {
                const state = store.snapshot();
                if (state.draft === next && (state.pending || state.error)) store.update({ editing: true });
            });
        },
        dismiss(id) {
            if (phase || sideThread || pending?.draft.initial.proposalId === id) return;
            store.update({ dismissed: new Set(workspace.dismissed).add(id) });
            if (draft?.initial.proposalId === id) close(true);
            if (replacement?.proposalId === id) setOverlay(undefined);
        },
    });
    useLayoutEffect(() => {
        if (!foreground || overlay) return;
        if (active && prompt.current) {
            prompt.current.focus({ preventScroll: true });
            if (store.selection) prompt.current.setSelectionRange(...store.selection);
        } else if (restore.current) {
            restore.current = false;
            const previous = store.trigger;
            store.trigger = null;
            if (previous?.isConnected && previous !== document.body) {
                previous.focus({ preventScroll: true });
                if (document.activeElement === previous) return;
            }
            if (standalone.current) standalone.current.focus();
            else props.onReturn?.();
        }
    }, [active, foreground, overlay, draft?.initial, store]);
    useEscapeLayer(active && foreground && !overlay, () => close(), "window-overlay");
    const gallery = overlay === "gallery" || overlay === "pick";
    return <>
        {active && draft ? <ImageForm key={store.generation}
            draft={draft} workspace={workspace} scope={scope} canSend={maySend} binding={binding} sourceAllowed={sourceAllowed}
            messages={props.messages} revokedImageIds={revokedImageIds}
            invalid={invalid} blockedIntent={blockedIntent} epoch={epoch} prompt={prompt} submit={submit} verify={verify}
            close={() => close()} discard={() => setOverlay("discard")} pick={() => setOverlay("pick")}
            refresh={refresh} manage={props.onManageModels}
        /> : !inline && <div className="image-studio-tools">
            {(canSend || dirty) && <Button variant={entry ? "default" : "ghost"} ref={standalone}
                data-ask-action="image-create" onClick={() => compose()}>
                {dirty ? "继续创作" : entry === "edit" ? "编辑图片" : "生成图片"}
            </Button>}
            <Button variant="ghost" data-ask-action="image-gallery" onClick={() => setOverlay("gallery")}>图库</Button>
        </div>}
        <Dialog open={!!overlay && !overlayBlocked} onOpenChange={open => { if (!open) setOverlay(undefined); }}>
            <DialogContent size={gallery ? "wide" : "lg"} finalFocus={active ? prompt : undefined} scrollable className="image-studio">
                {gallery ? <ImageGallery actions={actions} revokedImageIds={revokedImageIds} title={<DialogTitle>图库</DialogTitle>}
                    close={<DialogClose render={<Button variant="ghost" size="icon" data-ask-action="close-gallery" aria-label="关闭图库" />}>
                        <ChromeIcon name="close" fallback={X} className="icon-md" aria-hidden="true" />
                    </DialogClose>}
                    pick={overlay === "pick" ? item => {
                        if (!maySend) return;
                        if (workspace.lost?.file) store.update({ lost: workspace.lost.pending ? { ...workspace.lost, file: false } : undefined });
                        store.modify({ file: undefined, source: item.imageId, sourceLabel: "第 " + item.position + " 张", sourceTaskId: item.taskId });
                        setOverlay(undefined);
                    } : undefined}
                /> : <DialogHeader className="image-studio-tools">
                    <DialogTitle>{replacement ? "替换图片草稿？" : overlay === "discard" ? "清空图片草稿？" : preview ? "查看图片" : "请返回主线"}</DialogTitle>
                    <DialogClose>{replacement || overlay === "discard" ? "保留原稿" : "关闭"}</DialogClose>
                </DialogHeader>}
                {overlay === "blocked" && <p>单独讨论暂不支持生成或编辑图片，请返回主线后再试。</p>}
                {replacement && <>
                    <p>当前未提交的描述、参考图和参数将被替换。新内容不会自动发送。</p>
                    <Button variant="default" data-agent-confirm="替换未提交的图片草稿" onClick={() => compose(replacement, true)}>替换草稿</Button>
                </>}
                {overlay === "discard" && <Button variant="destructive" data-agent-confirm="丢弃图片描述、参考图和参数"
                    onClick={() => { setOverlay(undefined); close(true); }}>确认清空</Button>}
                {preview && !revoked(preview.taskId) && <ImageDetail part={preview} actions={actions} revokedImageIds={revokedImageIds} removed={() => setOverlay(undefined)} />}
            </DialogContent>
        </Dialog>
    </>;
}
interface ConversationImage { id: string; position: number | null }
function useCatalog<T>(url: string | undefined, epoch: number) {
    const owner = useContext(AccountContext)?.owner;
    const account = useAiScope();
    const key = useMemo(() => ({ url, epoch, account }), [url, epoch, account]);
    const [result, setResult] = useState<{ key: typeof key; items?: T[]; error?: string }>();
    useEffect(() => {
        if (!url) return;
        const ctl = new AbortController();
        api<T[]>(url, { expectedUserId: owner, signal: ctl.signal }).then(items => {
            if (!ctl.signal.aborted) setResult({ key, items });
        }).catch(error => {
            if (!ctl.signal.aborted) setResult({ key, error: error.message });
        });
        return () => ctl.abort();
    }, [key, url, owner]);
    return result?.key === key ? result : undefined;
}

function ModelChooser({ targets, selected, change, manage, disabled, prompt }: {
    targets?: ImageTarget[];
    selected?: ImageTarget;
    change: (model: string) => void;
    manage?: () => void;
    disabled: boolean;
    prompt: React.RefObject<HTMLTextAreaElement | null>;
}) {
    const managing = useRef(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const label = (item: ImageTarget) => targetLabel(item) + "（" + targetOwner(item) + "）";
    function openSettings() {
        managing.current = true;
        prompt.current?.focus({ preventScroll: true });
        manage?.();
    }
    if (!targets?.length) return manage ? <Button disabled={disabled} variant="ghost" data-ask-action="manage-image-models"
        onClick={openSettings}>管理图片模型</Button> : <span>{disabled ? "不可发送" : targets ? "无可用模型" : "读取模型中…"}</span>;
    return <DropdownMenu onOpenChange={open => { if (open) managing.current = false; }}>
        <DropdownMenuTrigger ref={trigger} disabled={disabled} className="button button--ghost image-studio-model touch-target"
            data-hit-axis="y" data-ask-field="image-model" aria-label="服务商与模型" title={selected && label(selected)}>
            {selected ? <>
                <span>{selected.modelId}</span> · <span>{selected.providerName}</span>
                <span className="image-studio-owner">（{targetOwner(selected)}）</span>
            </> : <span>请选择模型</span>}
            <ChromeIcon name="chevron-down" fallback={ChevronDown} className="icon-sm" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" className="image-studio-menu" aria-label="可用图片模型"
            finalFocus={() => managing.current ? prompt.current : trigger.current}>
            <DropdownMenuRadioGroup aria-label="选择图片模型" value={selected?.modelPk ?? ""} onValueChange={change}>
                {targets.map(item => <DropdownMenuRadioItem className="touch-target" data-hit-axis="y" key={item.modelPk}
                    value={item.modelPk} closeOnSelect><span>{label(item)}</span></DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
            {manage && <><DropdownMenuSeparator /><DropdownMenuItem className="touch-target" data-hit-axis="y"
                data-ask-action="manage-image-models" onClick={openSettings}>管理图片模型</DropdownMenuItem></>}
        </DropdownMenuContent>
    </DropdownMenu>;
}

function versionId(item: SourceVersion) {
    return ["source", item.spaceId, item.sourceId, item.versionId, item.revision].join(":");
}
function versionLabel(item: SourceVersion) {
    return item.title + " · 第 " + item.version + " 版";
}
const formats = ["image/png", "image/jpeg", "image/webp"];
function selectionError(files: FileList) {
    if (files.length !== 1) return "一次只能选择一张参考图。";
    const file = files[0];
    if (!formats.includes(file.type)) return "请选择 PNG、JPEG 或 WebP 图片。";
    if (!file.size) return "图片文件为空，请重新选择。";
    if (file.size > 8 * 1024 * 1024) return "图片不能超过 8 MB。";
}

interface FormProps {
    draft: CreativeDraft;
    workspace: ImageWorkspace;
    scope: ImageRecoveryScope;
    canSend: boolean;
    binding?: "image" | "chat";
    messages?: readonly AiMessageDto[];
    revokedImageIds?: RevokedImageIds;
    sourceAllowed: boolean;
    invalid: boolean;
    blockedIntent: boolean;
    epoch: number;
    prompt: React.RefObject<HTMLTextAreaElement | null>;
    submit: (draft: CreativeDraft, target: ImageTarget) => Promise<void>;
    verify: () => Promise<void>;
    close: () => void;
    discard: () => void;
    pick: () => void;
    refresh: () => void;
    manage?: () => void;
}

function ImageForm({ draft, workspace, scope, canSend, binding, messages, revokedImageIds, sourceAllowed, invalid, blockedIntent, epoch, prompt,
    submit, verify, close, discard, pick, refresh, manage }: FormProps) {
    const { store, pending, phase, preview, error, lost } = workspace;
    const { initial, edit, file, source, sourceLabel, model } = draft;
    const catalog = useCatalog<ImageTarget>(canSend ? targetsUrl(edit, scope.spaceId) : undefined, epoch);
    const sources = useCatalog<SourceVersion>(edit && canSend && sourceAllowed ? "/api/ai/sources" : undefined, epoch);
    const references = useCatalog<ConversationImage>(edit && canSend && scope.conversationId ?
        "/api/ai/images/references?conversationId=" + encodeURIComponent(scope.conversationId) : undefined, epoch);
    const choices = useMemo(() => {
        if (!references?.items?.length) return;
        const origins = new Map<string, string>();
        let unloaded = false;
        for (const message of messages ?? []) {
            if (message.conversationId !== scope.conversationId || message.role !== "assistant") continue;
            if (message.unloaded) {
                unloaded = true;
                continue;
            }
            for (const part of message.parts ?? []) {
                if (part.type === "image-result") origins.set(part.imageId, part.taskId);
            }
        }
        let more = false;
        const items = references.items.filter(item => {
            if (item.id.startsWith("attachment:")) return true;
            const task = origins.get(item.id);
            if (!task && unloaded) more = true;
            return task && !revokedImageIds?.has(task);
        });
        return { items, origins, more };
    }, [references, messages, scope.conversationId, revokedImageIds]);
    const versions = sources?.items?.filter(item => item.kind === "image" && item.available && (!scope.spaceId || item.spaceId === scope.spaceId));
    const targets = catalog?.items;
    const target = selectTarget(targets, edit, model);
    const { items, sizes, valid } = imageItems(draft, target);
    const promptHelp = useId();
    const [inputError, setInputError] = useState("");
    const blockedTask = pending?.taskId && (pending.blocked || blockedIntent);
    const [changing, setChanging] = useState(false);
    const [broken, setBroken] = useState("");
    const proof = !invalid && canSend && edit && (source ? referenceUrl(source, scope) : preview);
    const unavailable = invalid || (!!proof && broken === proof) ||
        (source?.startsWith("source:") && !versions?.some(item => versionId(item) === source)) ||
        (source?.startsWith("attachment:") && !references?.items?.some(item => item.id === source));
    const stale = !sameScope(draft.scope, scope);
    const locked = !!phase || !canSend || !!pending?.taskId;
    useLayoutEffect(() => {
        if (!phase && edit && catalog?.items && workspace.binding && (!target || target.modelPk !== workspace.binding.modelPk ||
            target.configurationId !== workspace.binding.configurationId)) store.update({ binding: undefined });
    }, [phase, edit, catalog, workspace.binding, target, store]);
    const failed = catalog?.error || sources?.error || references?.error;
    const canSubmit = !binding && !locked && !lost && !pending && !stale && valid && !!draft.prompt.trim() && (!edit || proof && !unavailable);
    function reference(patch: Partial<CreativeDraft>) {
        setInputError("");
        setBroken("");
        setChanging(false);
        if (lost?.file && (patch.file || patch.source)) store.update({ lost: lost.pending ? { ...lost, file: false } : undefined });
        store.modify({ file: undefined, source: null, sourceLabel: undefined, sourceTaskId: undefined,
            ...(edit ? {} : { edit: true, model: "" }), ...patch });
    }
    function receive(files: FileList) {
        if (!files.length || locked || pending) return;
        const problem = selectionError(files);
        if (problem) {
            if (!edit) store.modify({ edit: true, model: "" });
            return setInputError(problem);
        }
        reference({ file: files[0] });
    }
    function remember(field: HTMLTextAreaElement) {
        store.selection = [field.selectionStart, field.selectionEnd, field.selectionDirection];
    }
    const progress = phase === "uploading" ? "正在上传参考图…" : phase === "submitting" ? "正在提交生成任务…"
        : phase === "verifying" ? "正在核实…" : phase ? "正在核对权限…" : undefined;
    return <section className="image-studio image-studio-card image-studio-panel" aria-label={edit ? "编辑图片" : "生成图片"}
        onPaste={event => {
            if (!event.clipboardData.files.length) return;
            event.stopPropagation();
            event.preventDefault();
            receive(event.clipboardData.files);
        }} onDragOver={event => {
            if (event.dataTransfer.types.includes("Files")) { event.stopPropagation(); event.preventDefault(); }
        }} onDrop={event => {
            if (!event.dataTransfer.files.length) return;
            event.stopPropagation();
            event.preventDefault();
            receive(event.dataTransfer.files);
        }}>
        <div className="image-studio-head">
            <strong>{edit ? "改图" : "创作"}</strong>
            <ModelChooser targets={targets} selected={target} disabled={locked} manage={canSend ? manage : undefined}
                change={model => store.modify({ model })} prompt={prompt} />
            <Button variant="ghost" data-ask-action="image-close" onClick={close}>退出</Button>
        </div>
        <div className="image-studio-body">
            <Textarea aria-label="图片描述" data-ask-field="image-prompt" aria-describedby={promptHelp}
                ref={prompt} value={draft.prompt} maxLength={4000} rows={2} readOnly={!canSend || !!pending?.taskId}
                placeholder={edit ? "描述希望修改的部分" : "描述想生成的画面"}
                onValueChange={value => store.modify({ prompt: value })}
                onSelect={event => remember(event.currentTarget)} onBlur={event => remember(event.currentTarget)} />
            <div id={promptHelp} className="image-studio-notes">
                {!canSend && <p role="alert">当前不能发送此图片请求。请检查图片和空间权限。</p>}
                {binding && <p role="status">{binding === "image" ? "首张图片的对话尚未载入。" : "正在创建对话。"}可继续编辑，载入后才能提交。</p>}
                {lost?.file && <p role="alert">刷新后本地参考图无法恢复，请重新选择。</p>}
                {inputError && <p role="alert">{inputError}</p>}
                {error && <p role="alert" data-ask-notice="image">{error}
                    {error === initial.recoveryReason && <Button type="button" variant="ghost" size="icon" aria-label="关闭图片任务提示"
                        onClick={() => store.update({ error: undefined })}><X size="1em" /></Button>}
                </p>}
                {failed && <p role="alert">{failed} <Button variant="link" onClick={refresh}>刷新</Button></p>}
                {targets?.length === 0 && <p role="status">没有可用的{edit ? "图片编辑" : "图片生成"}模型。{edit ? "原图会保留，不会改用文生图。" : "请先在 AI 设置中配置。"}</p>}
                {!!targets?.length && !target && (model || targets.some(item => item.invalidDefault)) &&
                    <p role="status">{model ? "上次使用的模型" : "指定的默认模型"}已不可用，请重新选择。</p>}
                {stale && !pending && <p role="alert">对话或分支已变化。<Button variant="link" disabled={locked}
                    onClick={() => store.modify({ scope })}>按当前对话继续编辑</Button></p>}
                {edit && unavailable && <p role="alert">参考图不可用，请重新选择。</p>}
                {items.map((item, index) => item.prompt && <p key={index}>{item.size === "auto" ? "自动" : item.size}：{item.prompt}</p>)}
                {draft.prompt !== initial.prompt && initial.items?.some(item => item.prompt && item.prompt !== initial.prompt) &&
                    <p role="status">修改后的描述将用于所有图片。</p>}
            </div>
            {edit && <div className="image-studio-reference">
                {proof && <img className="image-studio-proof" key={proof} src={proof} alt="将发送的参考图"
                    onError={() => setBroken(proof)} onLoad={() => setBroken("")} />}
                <div>
                    {(proof || source || file) && <div className="image-studio-tools">
                        {!invalid && <span>{file?.name ?? sourceLabel ?? "已选原图"}</span>}
                        <Button size="sm" variant="ghost" data-ask-action="image-change-reference" disabled={locked || !!pending}
                            onClick={() => setChanging(!changing)} aria-expanded={changing}>更换</Button>
                        <Button size="sm" variant="ghost" data-ask-action="image-remove-reference" disabled={locked || !!pending}
                            onClick={() => reference({})}>移除</Button>
                    </div>}
                    {(!source && !file || changing) && <div className="image-studio-tools">
                        <label>本地图片<input type="file" aria-describedby={promptHelp} disabled={locked || !!pending} accept={formats.join(",")}
                            onChange={event => {
                                if (event.currentTarget.files) receive(event.currentTarget.files);
                                event.currentTarget.value = "";
                            }} /></label>
                        <Button size="sm" data-ask-action="pick-gallery" disabled={locked || !!pending} onClick={() => { setChanging(false); pick(); }}>从图库选择</Button>
                        {!!versions?.length && <DropdownMenu>
                            <DropdownMenuTrigger className="button button--subtle" disabled={locked || !!pending}>空间参考图</DropdownMenuTrigger>
                            <DropdownMenuContent side="top" aria-label="空间参考图" className="image-studio-menu">
                                {versions.map(item => <DropdownMenuItem key={versionId(item)} onClick={() => reference({
                                    source: versionId(item), sourceLabel: versionLabel(item),
                                })}>{versionLabel(item)}</DropdownMenuItem>)}
                            </DropdownMenuContent>
                        </DropdownMenu>}
                        {choices?.more && <span>较早的图片请从图库选择，或先载入原消息。</span>}
                        {!!choices?.items.length && <details>
                            <summary className="touch-target" data-hit-axis="y">选择对话图片</summary>
                            <div className="image-studio-grid">{choices.items.map((item, i) => {
                                const label = item.position ? "原消息第 " + item.position + " 张" : "附件 " + (i + 1);
                                return <Button variant="content" key={item.id} disabled={locked || !!pending}
                                    onClick={() => reference({ source: item.id, sourceLabel: label, sourceTaskId: choices.origins.get(item.id) })}>
                                    <img loading="lazy" src={referenceUrl(item.id, scope)} alt={label} />
                                </Button>;
                            })}</div>
                        </details>}
                    </div>}
                    <p className="image-studio-meta">仅发送所选原图。整图编辑也可能改变其他区域。{file && "本地文件会作为对话附件保存。"}</p>
                </div>
            </div>}
        </div>
        <div className="image-studio-foot">
            {lost?.pending && <div className="image-studio-risk">
                <p role="alert">刷新前的提交未核实，可能已计费。请先查看会话任务，无法恢复原请求。</p>
                <Button data-ask-action="image-new-intent" onClick={() => store.update({ lost: lost.file ? { ...lost, pending: false } : undefined })}>另起新请求</Button>
            </div>}
            {pending && !phase && <div className="image-studio-risk">
                <p role="alert">{pending.taskId ? "结果未知，可能已计费。" : "未确认提交，可能已计费。"}
                    {blockedIntent || pending.blocked ? "当前无法核实原请求。" : !pending.taskId && "继续原提交将使用原参数，若尚未提交则会发起生成。"}</p>
                {blockedTask && <Button data-ask-action="image-new-intent" disabled={!canSend}
                    data-agent-confirm="无法核实原任务，清空旧参数后另起创作" onClick={() => {
                        store.update({ pending: undefined });
                        store.replace(creativeDraft({ prompt: "", count: 1, edit }, scope));
                    }}>另起空白创作</Button>}
                {pending.taskId ? null : <Button variant="ghost" data-ask-action="image-new-intent" disabled={!canSend}
                    data-agent-confirm="放弃核实，独立创建可能再次计费的图片请求" onClick={() => {
                        store.update({ pending: undefined, error: undefined });
                        store.modify({ scope, initial: { ...initial, proposalId: undefined } });
                    }}>另起新请求</Button>}
                <Button data-ask-action="image-verify-intent" disabled={pending.blocked || blockedIntent || !canSend || invalid || (!!binding && !pending.taskId)}
                    data-agent-confirm={pending.taskId ? undefined : "按原参数继续提交并核实，可能计费"}
                    onClick={verify}>{pending.taskId || pending.blocked ? "核实状态" : "继续原提交并核实"}</Button>
            </div>}
            {!pending?.taskId && (!pending || !phase) && !lost?.pending && <>
                <fieldset className="image-studio-controls" disabled={locked}>
                    {target && <ImageSizes target={target} sizes={sizes} change={sizes => store.modify({ sizes })} />}
                    {!pending && <Button size="sm" variant="ghost" data-ask-action="image-reference" aria-pressed={edit} disabled={!!lost?.file}
                        onClick={() => { setInputError(""); store.modify({ edit: !edit, model: "" }); }}>{edit ? "切换文生图" : "参考图"}</Button>}
                </fieldset>
                {!pending && <Button size="sm" variant="ghost" disabled={!!phase} data-ask-action="image-discard" onClick={discard}>清空</Button>}
            </>}
            {((!pending && !lost?.pending) || !!phase) && <Button variant="default" data-ask-action="image-submit" disabled={!canSubmit}
                data-agent-confirm={edit && file ? "将本地图片作为附件上传到对话并生成图片" : "发送图片生成请求"}
                onClick={() => { if (canSubmit && target) void submit(draft, target); }}>
                {progress ?? (edit ? "编辑 " : "生成 ") + sizes.length + " 张"}
            </Button>}
        </div>
    </section>;
}
