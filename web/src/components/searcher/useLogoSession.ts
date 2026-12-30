import { useEffect, useMemo, useRef, useState } from "react";
import type { PurposeDefaults, PurposePolicy } from "@shared/ai/capability.ts";
import { useAiPolicy, useAiScope } from "../../features/ask/ai-access.tsx";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { subscribeAiCapabilitiesChanged } from "../../features/omnibox/useAiModels.ts";
import type {
    AiModelDto,
    AiProviderDto,
    ImageProtocol,
    LogoStyle,
} from "@shared/ai/types.ts";
import {
    buildIconPrompt,
    BUILTIN_ICON_STYLES,
    DEFAULT_ICON_STYLE_ID,
    ICON_CANDIDATE_COUNT_DEFAULT,
    type IconGenerationPreferences,
    resolveIconStyle,
} from "@shared/icon-prompts.ts";
import type { PreferencesDto } from "@shared/contracts.ts";
import { createRandomId } from "../../lib/random-id.ts";
import { type api, ApiError, json } from "../../lib/api.ts";
import { errorMessage } from "../../app/state.tsx";

const initialDefaults: {
    style: LogoStyle;
    count: 1 | 2 | 3;
} = {
    style: DEFAULT_ICON_STYLE_ID,
    count: ICON_CANDIDATE_COUNT_DEFAULT,
};

interface Candidate {
    dataUrl: string;
    style: LogoStyle;
}

export interface StyleOption {
    id: string;
    label: string;
    prompt: string;
    isCustom: boolean;
}

export interface ReferenceIconInfo {
    assetId: string;
    previewUrl: string;
}

interface ConfirmedRequestSnapshot {
    requestKey: string;
    configurationId: string;
    reviewedProtocol: boolean;
    providerId: string;
    providerName: string;
    baseUrl: string;
    modelId: string;
    imageProtocol: ImageProtocol;
    modelDisplayName: string;
    style: LogoStyle;
    styleLabel: string;
    count: 1 | 2 | 3;
    siteName: string;
    siteDomain?: string;
    description?: string;
    referenceIcon?: ReferenceIconInfo | null;
    prompts: string[];
    isPromptCustomized: boolean;
}

export interface LogoSessionOptions {
    sessionKey: string;
    enabled: boolean;
    readonly iconEpoch: number;
    request: typeof api;
    siteName: string;
    siteDomain?: string;
    currentIconAssetId?: string | null;
    currentIconPreviewUrl?: string | null;
    currentIconSource?: "website" | "upload" | "url" | "ai" | "default";
    onSelect: (asset: { id: string; url: string }) => void;
    onError: (message: string) => void;
    onClose: () => void;
}

export function useLogoSession(options: LogoSessionOptions) {
    const {
        sessionKey,
        enabled,
        siteName,
        siteDomain,
        currentIconAssetId,
        currentIconPreviewUrl,
        currentIconSource,
        onError,
        onClose,
        request,
    } = options;
    const latest = useCommittedRef(options);
    const scope = useAiScope();
    const scopedKey = scope + ":" + sessionKey;
    const { can, state } = useAiPolicy();
    const permissionHint = can("images", "send") ? "" : state === "loading"
        ? "正在获取图片权限…"
        : state === "failed" ? "无法获取图片权限，请刷新后重试。" : "当前账户或部署未开放图片生成和编辑。";
    const pendingReview = useRef<ConfirmedRequestSnapshot | null>(null);
    const unresolved = useRef<{ key: string; fingerprint: string } | null>(null);
    const [owner, setOwner] = useState<{ key: string | null }>({ key: null });
    const activeOwner = useCommittedRef(owner);
    const mounted = useRef(false);
    const [loadingModels, setLoadingModels] = useState(true);
    const [allModels, setModels] = useState<AiModelDto[]>([]);
    const [providers, setProviders] = useState<AiProviderDto[]>([]);
    const [iconPrefs, setIconPrefs] = useState<IconGenerationPreferences>({});
    const [preferred, setPreferred] = useState<PurposeDefaults>({});
    const [choices, setChoices] = useState<PurposeDefaults>({});
    const [style, setStyle] = useState<LogoStyle>(DEFAULT_ICON_STYLE_ID);
    const [count, setCount] = useState<1 | 2 | 3>(ICON_CANDIDATE_COUNT_DEFAULT);
    const [description, setDescription] = useState("");
    const [referenceIcon, setReferenceIcon] = useState<
        ReferenceIconInfo | null
    >(null);
    const [useReferenceIcon, setUseReferenceIcon] = useState(true);
    const [customPrompt, setCustomPrompt] = useState<string | null>(null);
    const [promptExpanded, setPromptExpanded] = useState(false);

    const [confirmOpen, setReviewOpen] = useState(false);
    function setConfirmOpen(open: boolean) {
        if (!open) pendingReview.current = null;
        setReviewOpen(open);
    }
    const [confirmSnapshot, setConfirmSnapshot] = useState<
        ConfirmedRequestSnapshot | null
    >(null);
    const [candidates, setCandidates] = useState<Candidate[]>([]);
    const [selectedCandidateIndex, setSelectedCandidateIndex] = useState<
        number | null
    >(null);
    const [busy, setBusy] = useState(false);
    const modelLoad = useRef<Promise<unknown> | null>(null);
    const initialized = useRef(false);
    const [modelError, setModelError] = useState("");
    const [revision, setRevision] = useState(0);
    function reloadModels() {
        modelLoad.current = null;
        pendingReview.current = null;
        setReviewOpen(false);
        setConfirmSnapshot(null);
        setLoadingModels(true);
        setRevision((current) => current + 1);
    }
    const busyRun = useRef<{
        iconEpoch: number;
        controller: AbortController;
    } | null>(null);
    const [defaults, setDefaults] = useState(initialDefaults);
    // A hidden Suspense subtree still owns its model load and candidate task.
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            modelLoad.current = null;
            initialized.current = false;
            unresolved.current = null;
            pendingReview.current = null;
            busyRun.current?.controller.abort();
            busyRun.current = null;
        };
    }, [owner]);

    if (owner.key !== scopedKey) {
        setOwner({ key: scopedKey });
        setDefaults(initialDefaults);
        setModelError("");
        setModels([]);
        setProviders([]);
        setIconPrefs({});
        setLoadingModels(true);
        setPreferred({});
        setChoices({});
        setStyle(DEFAULT_ICON_STYLE_ID);
        setCount(ICON_CANDIDATE_COUNT_DEFAULT);
        setDescription("");
        setReferenceIcon(null);
        setUseReferenceIcon(true);
        setCustomPrompt(null);
        setPromptExpanded(false);
        setReviewOpen(false);
        setConfirmSnapshot(null);
        setCandidates([]);
        setSelectedCandidateIndex(null);
        setBusy(false);
    }

    // An AI result must not replace the original used for regeneration.
    if (owner.key === scopedKey) {
        if (currentIconAssetId && currentIconPreviewUrl) {
            if ((!referenceIcon || currentIconSource !== "ai") &&
                (referenceIcon?.assetId !== currentIconAssetId ||
                    referenceIcon.previewUrl !== currentIconPreviewUrl)) {
                setReferenceIcon({
                    assetId: currentIconAssetId,
                    previewUrl: currentIconPreviewUrl,
                });
            }
        } else if (currentIconSource === "default" && referenceIcon) {
            setReferenceIcon(null);
        }
    }

    useEffect(() => {
        if (sessionKey) return subscribeAiCapabilitiesChanged(reloadModels);
    }, [sessionKey]);

    useEffect(() => {
        if (!enabled || !sessionKey || modelLoad.current) return;
        setLoadingModels(true);
        setModelError("");
        const { request } = latest.current;
        const load = Promise.all([
            request<PurposePolicy>("/api/ai/model-defaults"),
            request<AiProviderDto[]>("/api/ai/providers"),
            request<PreferencesDto>("/api/preferences"),
        ]);
        modelLoad.current = load;
        const isCurrent = () => activeOwner.current === owner && modelLoad.current === load;
        void load.then(([policy, availableProviders, prefs]) => {
            if (!isCurrent()) return;
            setProviders(availableProviders);
            setModels(policy.models.filter((item) =>
                item.enabled && item.visibleToUsers && item.providerEnabled !== false &&
                item.configurationId && item.imageProtocol &&
                availableProviders.some((provider) => provider.id === item.providerId && provider.enabled)
            ));
            setPreferred(policy.defaults);
            const ig = prefs?.aiGenerationDefaults?.iconGeneration ?? {};
            setIconPrefs(ig);
            const resolvedDefault = resolveIconStyle(
                ig.defaultStyle,
                ig.customStyles,
            );
            const nextStyle = resolvedDefault?.id ?? DEFAULT_ICON_STYLE_ID;
            const nextCount = ig.defaultCount ?? ICON_CANDIDATE_COUNT_DEFAULT;
            setDefaults({ style: nextStyle, count: nextCount });
            if (!initialized.current) {
                initialized.current = true;
                setStyle(nextStyle);
                setCount(nextCount);
            }
            setLoadingModels(false);
        }).catch((error) => {
            if (!isCurrent()) return;
            modelLoad.current = null;
            setModelError(errorMessage(error));
            setLoadingModels(false);
        });
    }, [sessionKey, enabled, revision, latest, activeOwner, owner]);

    const styleOptions: StyleOption[] = useMemo(() => [
        ...BUILTIN_ICON_STYLES.map((item) => ({
            id: item.id,
            label: item.label,
            prompt: item.prompt,
            isCustom: false,
        })),
        ...(iconPrefs.customStyles ?? []).map((item) => ({
            id: item.id,
            label: `${item.name}（自定义）`,
            prompt: item.prompt,
            isCustom: true,
        })),
    ], [iconPrefs.customStyles]);

    const resolvedStyle = useMemo(
        () =>
            resolveIconStyle(style, iconPrefs.customStyles) ??
                resolveIconStyle(DEFAULT_ICON_STYLE_ID)!,
        [style, iconPrefs.customStyles],
    );

    const effectiveReference = useReferenceIcon && referenceIcon
        ? referenceIcon
        : null;

    useEffect(() => {
        if (!confirmOpen || (enabled && !permissionHint &&
            confirmSnapshot?.referenceIcon?.assetId === effectiveReference?.assetId)) return;
        setConfirmOpen(false);
        setConfirmSnapshot(null);
    }, [enabled, permissionHint, confirmOpen, confirmSnapshot, effectiveReference]);

    const purpose = effectiveReference ? "imageEditing" : "imageGeneration";
    const models = useMemo(() => allModels.filter((item) => item.capabilityStates?.[purpose].effective), [allModels, purpose]);
    const requested = choices[purpose] ?? preferred[purpose];
    const selected = models.find((item) => item.id === requested);
    const selectedId = selected?.id ?? "";
    const imageProtocol = selected?.imageProtocol;
    const protocolConflict = !!imageProtocol && !!iconPrefs.defaultProtocol && iconPrefs.defaultProtocol !== imageProtocol;
    function setSelectedId(id: string) {
        setChoices((current) => ({ ...current, [purpose]: id }));
    }

    const autoPrompt = useMemo(() => {
        const name = siteName.trim().slice(0, 100) || "App";
        const domain = siteDomain?.trim().slice(0, 253) || undefined;
        const desc = description.trim().slice(0, 300) || undefined;
        const hasRef = Boolean(effectiveReference);
        return (candidateIndex: number) => buildIconPrompt({
            siteName: name,
            siteDomain: domain,
            description: desc,
            stylePrompt: resolvedStyle.prompt,
            hasReference: hasRef,
            template: hasRef
                ? iconPrefs.referenceTemplate
                : iconPrefs.textTemplate,
            candidateIndex,
            candidateCount: count,
        });
    }, [
        siteName,
        siteDomain,
        description,
        resolvedStyle.prompt,
        effectiveReference,
        iconPrefs.referenceTemplate,
        iconPrefs.textTemplate,
        count,
    ]);

    const isPromptCustomized = customPrompt !== null;
    const effectivePrompt = useMemo(() => customPrompt ?? autoPrompt(1), [customPrompt, autoPrompt]);

    function promptGenerateConfirm() {
        const model = selected;
        if (!enabled || loadingModels || !modelLoad.current || permissionHint || busy ||
            !model?.configurationId || !imageProtocol) return;
        const name = siteName.trim().slice(0, 100);
        if (!name) {
            onError("请先填写名称或网址");
            return;
        }
        if (isPromptCustomized && !customPrompt.trim()) {
            onError("提示词不能为空");
            return;
        }
        const provider = providers.find((item) => item.id === model.providerId);
        if (!provider) {
            onError("模型服务商不可用，请更换模型");
            return;
        }

        const trimmedDomain = siteDomain?.trim().slice(0, 253);
        const finalDomain = trimmedDomain ? trimmedDomain : undefined;

        const trimmedDesc = description.trim().slice(0, 300);
        const finalDesc = trimmedDesc ? trimmedDesc : undefined;

        const details = {
            configurationId: model.configurationId,
            reviewedProtocol: protocolConflict,
            providerId: model.providerId,
            providerName: provider.name,
            baseUrl: provider.baseUrl,
            modelId: model.modelId,
            imageProtocol,
            modelDisplayName: model.displayName || model.modelId,
            style: resolvedStyle.id,
            styleLabel: resolvedStyle.label,
            count,
            siteName: name,
            siteDomain: finalDomain,
            description: finalDesc,
            referenceIcon: effectiveReference,
            prompts: isPromptCustomized ? [customPrompt.trim()] :
                Array.from({ length: count }, (_, index) => index === 0 ? effectivePrompt : autoPrompt(index + 1)),
            isPromptCustomized,
        };

        const fingerprint = JSON.stringify(details);
        const snapshot = {
            ...details,
            requestKey: unresolved.current?.fingerprint === fingerprint ? unresolved.current.key : createRandomId(),
        };
        pendingReview.current = snapshot;
        setConfirmSnapshot(snapshot);
        setConfirmOpen(true);
    }

    async function runLogoTask(
        before: () => void,
        task: (check: {
            isCurrentRun: () => boolean;
            isActive: () => boolean;
            signal: AbortSignal;
        }) => Promise<void>,
        options?: {
            requireEnabledOnError?: boolean;
            onErrorCleanup?: () => void;
        },
    ) {
        if (!mounted.current || !sessionKey || busyRun.current || activeOwner.current !== owner) return;
        const operation = {
            controller: new AbortController(),
            iconEpoch: latest.current.iconEpoch,
        };
        const isCurrentRun = () =>
            activeOwner.current === owner && busyRun.current === operation;
        const isActive = (requireEnabled = true) =>
            isCurrentRun() &&
            latest.current.iconEpoch === operation.iconEpoch &&
            (!requireEnabled || latest.current.enabled);
        busyRun.current = operation;
        setBusy(true);
        try {
            before();
            await task({ isCurrentRun, isActive, signal: operation.controller.signal });
        } catch (error) {
            if (!isActive(options?.requireEnabledOnError ?? true)) return;
            latest.current.onError(error instanceof Error ? error.message : String(error));
            options?.onErrorCleanup?.();
        } finally {
            if (busyRun.current === operation) {
                busyRun.current = null;
                setBusy(false);
            }
        }
    }

    async function executeGenerate(snapshot: ConfirmedRequestSnapshot) {
        if (!enabled || !confirmOpen || permissionHint ||
            snapshot.referenceIcon?.assetId !== effectiveReference?.assetId ||
            pendingReview.current !== snapshot || snapshot !== confirmSnapshot) return;
        pendingReview.current = null;
        await runLogoTask(
            () => {
                setConfirmOpen(false);
                setConfirmSnapshot(null);
            },
            async ({ isCurrentRun, signal }) => {
                const { requestKey, ...details } = snapshot;
                const body = {
                    requestKey,
                    configurationId: snapshot.configurationId,
                    reviewedProtocol: snapshot.reviewedProtocol,
                    providerId: snapshot.providerId,
                    modelId: snapshot.modelId,
                    imageProtocol: snapshot.imageProtocol,
                    siteName: snapshot.siteName,
                    style: snapshot.style,
                    count: snapshot.count,
                    ...(snapshot.siteDomain
                        ? { siteDomain: snapshot.siteDomain }
                        : {}),
                    ...(snapshot.description
                        ? { description: snapshot.description }
                        : {}),
                    ...(snapshot.referenceIcon?.assetId
                        ? {
                            referenceIconAssetId:
                                snapshot.referenceIcon.assetId,
                        }
                        : {}),
                    ...(snapshot.isPromptCustomized
                        ? { customPrompt: snapshot.prompts[0] }
                        : { reviewedPrompts: snapshot.prompts }),
                };
                // A lost HTTP response must reconnect to the same paid operation.
                unresolved.current = { key: requestKey, fingerprint: JSON.stringify(details) };
                try {
                    const result = await request<{ images: Candidate[] }>(
                        "/api/ai/logo-candidates",
                        { ...json("POST", body), signal },
                    );
                    if (isCurrentRun()) {
                        unresolved.current = null;
                        setSelectedCandidateIndex(null);
                        setCandidates(result.images);
                    }
                } catch (error) {
                    if (isCurrentRun() && error instanceof ApiError && error.code < 500) {
                        unresolved.current = null;
                        if (error.code === 409) reloadModels();
                    }
                    throw error;
                }
            },
        );
    }

    async function choose(candidate: Candidate, index: number) {
        await runLogoTask(
            () => setSelectedCandidateIndex(index),
            async ({ isActive, signal }) => {
                const response = await fetch(candidate.dataUrl, { signal });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                if (!isActive()) return;
                const blob = await response.blob();
                if (!isActive()) return;
                const form = new FormData();
                form.append("icon", blob, "generated-icon.webp");
                form.append("fullBleed", "1");
                const asset = await request<{ id: string; url: string }>(
                    "/api/webapp-icons/upload",
                    { method: "POST", body: form },
                );
                if (!isActive()) return;
                latest.current.onSelect(asset);
            },
            {
                requireEnabledOnError: false,
                onErrorCleanup: () => setSelectedCandidateIndex(null),
            },
        );
    }

    return {
        loadingModels,
        modelError,
        reloadModels,
        permissionHint,
        protocolConflict,
        staleSelection: !!requested && !selected,
        models,
        providers,
        selectedId,
        style,
        styleOptions,
        count,
        imageProtocol,
        description,
        referenceIcon,
        useReferenceIcon,
        effectiveReference,
        effectivePrompt,
        isPromptCustomized,
        promptExpanded,
        confirmOpen,
        confirmSnapshot,
        candidates,
        selectedCandidateIndex,
        busy,
        hasDraft: Boolean(description.trim()) ||
            isPromptCustomized ||
            (choices.imageGeneration !== undefined && choices.imageGeneration !== preferred.imageGeneration) ||
            (choices.imageEditing !== undefined && choices.imageEditing !== preferred.imageEditing) ||
            style !== defaults.style ||
            count !== defaults.count ||
            candidates.length > 0 ||
            busy,
        setSelectedId,
        setStyle,
        setCount,
        setDescription,
        setUseReferenceIcon,
        setCustomPrompt,
        setPromptExpanded,
        setConfirmOpen,
        setConfirmSnapshot,
        setCandidates,
        setSelectedCandidateIndex,
        promptGenerateConfirm,
        executeGenerate,
        choose,
        siteName,
        onClose,
    };
}

export type LogoSession = ReturnType<typeof useLogoSession>;
