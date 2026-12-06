import { nextAppSortOrder } from "../../features/app-library/library-order.ts";
import {
    type ChangeEvent,
    type FormEvent,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { api, json } from "../../lib/api.ts";
import { errorMessage } from "../../app/state.tsx";
import type { Appearance } from "../../app/state.tsx";
import type {
    ExtendedWebApp,
    WebAppGroup,
} from "../../features/app-library/library-types.ts";
import { useLogoSession } from "./useLogoSession.ts";
import {
    WEBAPP_ICON_UPLOAD_MAX_BYTES,
    WEBAPP_ICON_UPLOAD_MAX_MIB,
} from "../../../../src/shared/webapp-icon-limits.ts";

export interface AppSessionOptions {
    sessionKey: string;
    editingApp: ExtendedWebApp | null;
    defaultGroupId: string;
    /** A new app starts pinned to home from every create entry. */
    defaultHomeFixed: boolean;
    groups: WebAppGroup[];
    appearance: Appearance;
    existingApps: ExtendedWebApp[];
    expandIcon?: boolean;
    onSaved: (app: ExtendedWebApp, isEdit: boolean) => void;
    onClose: () => void;
}

interface IconOperation {
    revision: number;
    version: number;
    controller: AbortController;
}

type IconTab = "auto" | "upload" | "url" | "ai";
type IconSource = "website" | "upload" | "url" | "ai" | "default";

function parseHttpUrl(input: string): URL | null {
    const raw = input.trim();
    if (!raw) return null;
    try {
        const parsed = new URL(
            /^https?:\/\//i.test(raw) ? raw : `https://${raw}`,
        );
        return parsed.protocol === "http:" || parsed.protocol === "https:"
            ? parsed
            : null;
    } catch {
        return null;
    }
}

function normalizeUrl(input: string): string | null {
    const parsed = parseHttpUrl(input);
    return parsed?.hostname.includes(".") ? parsed.href : null;
}

export function useAppSession(options: AppSessionOptions) {
    const { sessionKey, groups, appearance, existingApps, expandIcon = false } =
        options;
    const entry = useRef({
        key: sessionKey,
        revision: 0,
        app: options.editingApp,
        group: options.defaultGroupId,
    });
    if (entry.current.key !== sessionKey) {
        entry.current = {
            key: sessionKey,
            revision: entry.current.revision + 1,
            app: options.editingApp,
            group: options.defaultGroupId,
        };
    }
    const editingApp = entry.current.app;
    const defaultGroupId = entry.current.group;
    const latest = useRef(options);
    latest.current = options;
    const alive = useRef(true);
    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
        };
    }, []);
    function isCurrent(revision: number) {
        return alive.current && entry.current.revision === revision &&
            Boolean(latest.current.sessionKey);
    }
    const controllers = useMemo(() => new Set<AbortController>(), [sessionKey]);
    const request = useCallback(async <T>(
        path: string,
        init: RequestInit = {},
        controller = new AbortController(),
    ): Promise<T> => {
        controllers.add(controller);
        try {
            return await api<T>(path, { ...init, signal: controller.signal });
        } finally {
            controllers.delete(controller);
        }
    }, [controllers]);
    useEffect(() => () => {
        for (const controller of controllers) controller.abort();
        controllers.clear();
    }, [controllers]);

    // Form fields
    const [iconExpanded, setIconExpanded] = useState(false);
    const [iconError, setIconError] = useState("");
    const [urlValidationError, setUrlValidationError] = useState("");
    const [appUrl, setAppUrl] = useState("");
    const [appName, setAppName] = useState("");
    const [appGroupId, setAppGroupId] = useState("");
    const [appHomeFixed, setAppHomeFixed] = useState(false);
    const [appOpenMode, setAppOpenMode] = useState<
        "global" | "current" | "new_tab"
    >("global");

    // Icon fields
    const [iconTab, setIconTabState] = useState<IconTab>("auto");
    const [appIconAssetId, setAppIconAssetId] = useState<string | null>(null);
    const [appIconSource, setAppIconSource] = useState<IconSource>("website");
    const [iconPreviewUrl, setIconPreviewUrl] = useState<string | null>(null);
    const [iconImageUrl, setIconImageUrlState] = useState("");
    const [imageLoadError, setImageLoadError] = useState(false);

    // Operation / UI states
    const [urlFetchStatus, setUrlFetchStatus] = useState<
        "idle" | "loading" | "success" | "error"
    >("idle");
    const [urlFetchMessage, setUrlFetchMessage] = useState("");
    const [formError, setFormError] = useState("");
    const [, setIsSubmitting] = useState(false);
    const [isUploadingIcon, setIsUploadingIcon] = useState(false);
    const [isFetchingUrlIcon, setIsFetchingUrlIcon] = useState(false);

    const [confirmDialog, setConfirmDialog] = useState<
        { type: "duplicate" | "icon_update"; parsedHref: string } | null
    >(null);
    const lastConfirmTypeRef = useRef<"duplicate" | "icon_update">("duplicate");
    if (confirmDialog) lastConfirmTypeRef.current = confirmDialog.type;
    const activeConfirmType = confirmDialog?.type ?? lastConfirmTypeRef.current;
    const submitTriggerRef = useRef<HTMLElement | null>(null);
    const lastFetchedUrlRef = useRef("");
    const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
        undefined,
    );

    const latestFields = useRef({ appUrl, appName, iconTab });
    latestFields.current = { appUrl, appName, iconTab };
    const urlRevision = useRef(0);
    const iconRevision = useRef(0);
    const urlPending = useRef<
        { url: string; revision: number; controller: AbortController } | null
    >(null);
    const uploadPending = useRef<IconOperation | null>(null);
    const imagePending = useRef<IconOperation | null>(null);
    const savePending = useRef<number | null>(null);

    function applyIconAsset(
        assetId: string | null,
        source: IconSource,
        previewUrl: string | null,
    ) {
        setAppIconAssetId(assetId);
        setAppIconSource(source);
        setIconPreviewUrl(previewUrl);
        setImageLoadError(false);
    }

    function setIconTab(tab: IconTab) {
        if (tab !== iconTab) {
            iconRevision.current++;
            uploadPending.current?.controller.abort();
            imagePending.current?.controller.abort();
            uploadPending.current = null;
            imagePending.current = null;
            setIsUploadingIcon(false);
            setIsFetchingUrlIcon(false);
        }
        setIconTabState(tab);
    }
    function isCurrentIcon(operation: IconOperation) {
        return isCurrent(operation.revision) &&
            iconRevision.current === operation.version;
    }
    function setIconImageUrl(value: string) {
        if (value !== iconImageUrl) {
            iconRevision.current++;
            imagePending.current?.controller.abort();
            imagePending.current = null;
            setIsFetchingUrlIcon(false);
        }
        setIconImageUrlState(value);
    }

    const siteDomain = useMemo(() => {
        const parsed = parseHttpUrl(appUrl);
        return parsed?.hostname.includes(".") ? parsed.hostname : undefined;
    }, [appUrl]);

    // Only a domain session transition initializes the draft.
    const [initializedKey, setInitializedKey] = useState<string | null>(null);
    if (initializedKey !== sessionKey) {
        setInitializedKey(sessionKey);
        iconRevision.current++;
        urlPending.current = null;
        uploadPending.current = null;
        imagePending.current = null;
        savePending.current = null;

        setFormError("");
        setUrlValidationError("");
        setIconError("");
        setIconExpanded(expandIcon);
        setIsSubmitting(false);
        setIsUploadingIcon(false);
        setIsFetchingUrlIcon(false);
        setConfirmDialog(null);
        setImageLoadError(false);
        setIconImageUrlState("");
        setUrlFetchStatus("idle");
        setUrlFetchMessage("");

        const initialSource = editingApp?.iconSource || "website";
        setAppUrl(editingApp?.url ?? "");
        setAppName(editingApp?.name ?? "");
        setAppGroupId(editingApp ? editingApp.groupId || "" : defaultGroupId);
        setAppHomeFixed(
            editingApp
                ? Boolean(editingApp.isHomeFixed)
                : options.defaultHomeFixed,
        );
        setAppOpenMode(editingApp?.openMode ?? "global");
        setAppIconAssetId(editingApp?.iconAssetId || null);
        setAppIconSource(initialSource);
        setIconPreviewUrl(
            editingApp
                ? (editingApp.iconUrl ||
                    (editingApp.iconAssetId
                        ? `/api/webapp-icons/${editingApp.iconAssetId}`
                        : null))
                : null,
        );
        lastFetchedUrlRef.current = editingApp?.url ?? "";
        setIconTabState(
            initialSource === "upload" || initialSource === "url" ||
                initialSource === "ai"
                ? initialSource
                : "auto",
        );
    }

    useEffect(() => () => clearTimeout(debounceTimerRef.current), [sessionKey]);

    const isDirty = useMemo(() => {
        if (editingApp) {
            return (
                appUrl !== editingApp.url ||
                appName !== editingApp.name ||
                appGroupId !== (editingApp.groupId || "") ||
                appOpenMode !== (editingApp.openMode ?? "global") ||
                appIconAssetId !== (editingApp.iconAssetId || null) ||
                appIconSource !== (editingApp.iconSource || "website") ||
                Boolean(iconImageUrl)
            );
        }
        return (
            Boolean(appUrl.trim()) ||
            Boolean(appName.trim()) ||
            appGroupId !== defaultGroupId ||
            appHomeFixed !== options.defaultHomeFixed ||
            appOpenMode !== "global" ||
            appIconAssetId !== null ||
            Boolean(iconImageUrl)
        );
    }, [
        editingApp,
        appUrl,
        appName,
        appGroupId,
        appOpenMode,
        appIconAssetId,
        appIconSource,
        iconImageUrl,
        defaultGroupId,
        appHomeFixed,
        options.defaultHomeFixed,
    ]);

    function clearDebounce() {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = undefined;
    }

    // Perform URL detection
    async function doDetectUrl(targetUrl: string) {
        const operationKey = entry.current.revision;
        if (
            urlPending.current?.url === targetUrl &&
            urlPending.current.revision === operationKey
        ) return;
        urlPending.current?.controller.abort();
        const pending = {
            url: targetUrl,
            revision: operationKey,
            controller: new AbortController(),
        };
        urlPending.current = pending;
        const iconVersion = iconRevision.current;
        const requestRevision = ++urlRevision.current;
        setUrlFetchStatus("loading");
        setUrlFetchMessage("正在获取网站信息…");
        lastFetchedUrlRef.current = targetUrl;
        const isStillMatching = () =>
            isCurrent(operationKey) &&
            urlRevision.current === requestRevision &&
            normalizeUrl(latestFields.current.appUrl) === targetUrl;
        try {
            const found = await request<
                { id: string; url: string; siteName: string | null }
            >(
                "/api/webapp-icons/fetch",
                json("POST", { url: targetUrl }),
                pending.controller,
            );
            if (!isStillMatching()) return;
            if (
                latestFields.current.iconTab === "auto" &&
                iconRevision.current === iconVersion
            ) {
                applyIconAsset(found.id, "website", found.url);
            }
            if (!latestFields.current.appName.trim() && found.siteName) {
                setAppName(found.siteName);
            }
            setUrlFetchStatus("success");
            setUrlFetchMessage(
                found.siteName
                    ? "已获取应用名称和网站图标"
                    : "已获取网站图标，名称可手动填写",
            );
        } catch (cause) {
            if (!isStillMatching()) return;
            console.error("Application metadata detection failed", cause);
            setUrlFetchStatus("error");
            setUrlFetchMessage(
                editingApp
                    ? "自动获取失败，已保留原信息，可直接保存"
                    : "自动获取失败，可手动填写名称后添加",
            );
        } finally {
            if (urlPending.current === pending) urlPending.current = null;
        }
    }

    function handleUrlChange(val: string) {
        setAppUrl(val);
        setFormError("");
        setUrlValidationError("");
        const normalized = normalizeUrl(val);
        if (normalized && normalized === normalizeUrl(appUrl)) return;
        if (urlPending.current) {
            urlPending.current.controller.abort();
            if (lastFetchedUrlRef.current === urlPending.current.url) {
                lastFetchedUrlRef.current = "";
            }
            urlPending.current = null;
        }
        urlRevision.current++;
        setUrlFetchStatus("idle");
        setUrlFetchMessage("");
        clearDebounce();

        if (normalized && normalized !== lastFetchedUrlRef.current) {
            const scheduledRevision = entry.current.revision;
            debounceTimerRef.current = setTimeout(() => {
                if (isCurrent(scheduledRevision)) void doDetectUrl(normalized);
            }, 750);
        }
    }

    function handleUrlBlur() {
        const normalized = normalizeUrl(appUrl);
        if (
            normalized &&
            normalized !== lastFetchedUrlRef.current &&
            urlFetchStatus !== "loading"
        ) {
            clearDebounce();
            void doDetectUrl(normalized);
        }
    }

    function handleRetryFetch() {
        clearDebounce();
        const normalized = normalizeUrl(appUrl);
        if (normalized) void doDetectUrl(normalized);
        else setUrlValidationError("请先输入有效的网址");
    }

    async function runIconOperation(params: {
        slot: { current: IconOperation | null };
        setBusy: (busy: boolean) => void;
        source: "upload" | "url";
        errorPrefix: string;
        fetchAsset: (
            controller: AbortController,
        ) => Promise<{ id: string; url: string }>;
        onFinally?: () => void;
    }) {
        if (params.slot.current) return;
        const operation: IconOperation = {
            revision: entry.current.revision,
            version: ++iconRevision.current,
            controller: new AbortController(),
        };
        params.slot.current = operation;
        params.setBusy(true);
        setIconError("");
        try {
            const asset = await params.fetchAsset(operation.controller);
            if (!isCurrentIcon(operation)) return;
            applyIconAsset(asset.id, params.source, asset.url);
        } catch (err) {
            if (!isCurrentIcon(operation)) return;
            setIconError(`${params.errorPrefix}${errorMessage(err)}`);
        } finally {
            if (params.slot.current === operation) {
                params.slot.current = null;
                if (isCurrent(operation.revision)) {
                    params.setBusy(false);
                    params.onFinally?.();
                }
            }
        }
    }

    async function handleFileUpload(e: ChangeEvent<HTMLInputElement>) {
        if (uploadPending.current) return;
        const file = e.target.files?.[0];
        if (!file) return;
        if (file.size > WEBAPP_ICON_UPLOAD_MAX_BYTES) {
            setIconError(`图标文件不能超过 ${WEBAPP_ICON_UPLOAD_MAX_MIB} MB`);
            e.target.value = "";
            return;
        }
        const fd = new FormData();
        fd.append("icon", file);
        await runIconOperation({
            slot: uploadPending,
            setBusy: setIsUploadingIcon,
            source: "upload",
            errorPrefix: "上传图标失败：",
            fetchAsset: (controller) =>
                request<{ id: string; url: string }>(
                    "/api/webapp-icons/upload",
                    { method: "POST", body: fd },
                    controller,
                ),
            onFinally: () => {
                e.target.value = "";
            },
        });
    }

    async function handleUseImageUrl() {
        const raw = iconImageUrl.trim();
        if (!raw) return;
        await runIconOperation({
            slot: imagePending,
            setBusy: setIsFetchingUrlIcon,
            source: "url",
            errorPrefix: "获取图片失败：",
            fetchAsset: (controller) =>
                request<{ id: string; url: string }>(
                    "/api/webapp-icons/url",
                    json("POST", { imageUrl: raw }),
                    controller,
                ),
        });
    }

    async function executeSave(opts?: {
        overrideIconAssetId?: string | null;
        overrideIconSource?: IconSource;
        overrideIconPreviewUrl?: string | null;
    }) {
        const operationKey = entry.current.revision;
        // Persist the current draft immediately; missing icons are filled after
        // creation by the workspace queue, not by awaiting remote metadata here.
        clearDebounce();
        urlRevision.current++;
        urlPending.current?.controller.abort();
        urlPending.current = null;
        const parsed = parseHttpUrl(appUrl);
        if (!parsed) throw new Error("只支持 HTTP 或 HTTPS 地址");

        const name = appName.trim() || parsed.hostname;
        const groupId = appGroupId || null;
        const payload = {
            name,
            url: parsed.href,
            groupId,
            iconAssetId: opts && "overrideIconAssetId" in opts
                ? opts.overrideIconAssetId
                : appIconAssetId,
            iconSource: opts && "overrideIconSource" in opts
                ? opts.overrideIconSource!
                : appIconSource,
            openMode: appOpenMode,
        };
        const nextIconPreviewUrl = opts && "overrideIconPreviewUrl" in opts
            ? opts.overrideIconPreviewUrl
            : iconPreviewUrl;

        if (editingApp) {
            const updated = await request<ExtendedWebApp>(
                `/api/webapps/${editingApp.id}`,
                json("PATCH", payload),
            );
            if (!isCurrent(operationKey)) return;
            latest.current.onSaved(
                {
                    ...editingApp,
                    ...updated,
                    iconUrl: nextIconPreviewUrl || updated.iconUrl,
                },
                true,
            );
        } else {
            const created = await request<ExtendedWebApp>(
                "/api/webapps",
                json("POST", {
                    ...payload,
                    isHomeFixed: appHomeFixed,
                    sortOrder: nextAppSortOrder(existingApps, groups, groupId),
                }),
            );
            if (!isCurrent(operationKey)) return;
            latest.current.onSaved(
                { ...created, iconUrl: nextIconPreviewUrl || created.iconUrl },
                false,
            );
        }
    }

    async function runSave(
        task: (operationKey: number) => Promise<void>,
        clearConfirm = false,
    ) {
        const operationKey = entry.current.revision;
        savePending.current = operationKey;
        setIsSubmitting(true);
        setFormError("");
        try {
            await task(operationKey);
            if (clearConfirm && isCurrent(operationKey)) setConfirmDialog(null);
        } catch (err) {
            if (!isCurrent(operationKey)) return;
            setFormError(`保存失败：${errorMessage(err)}`);
            if (clearConfirm) setConfirmDialog(null);
        } finally {
            if (isCurrent(operationKey)) {
                savePending.current = null;
                setIsSubmitting(false);
            }
        }
    }

    function handleCancelConfirm() {
        if (savePending.current !== null) return;
        setConfirmDialog(null);
        requestAnimationFrame(() => submitTriggerRef.current?.focus());
    }

    async function handleConfirmDuplicate() {
        if (
            confirmDialog?.type !== "duplicate" || savePending.current !== null
        ) return;
        await runSave(() => executeSave(), true);
    }

    async function handleConfirmIconUpdate() {
        if (
            confirmDialog?.type !== "icon_update" ||
            savePending.current !== null
        ) return;
        const targetHref = confirmDialog.parsedHref;
        await runSave(async (operationKey) => {
            const found = await request<{ id: string; url: string }>(
                "/api/webapp-icons/fetch",
                json("POST", { url: targetHref }),
            );
            if (!isCurrent(operationKey)) return;
            await executeSave({
                overrideIconAssetId: found.id,
                overrideIconSource: "website",
                overrideIconPreviewUrl: found.url,
            });
        }, true);
    }

    async function handleSubmit(e: FormEvent) {
        const operationKey = entry.current.revision;
        e.preventDefault();
        if (savePending.current !== null) return;
        setFormError("");

        const raw = appUrl.trim();
        let parsed: URL;
        try {
            parsed = new URL(
                /^https?:\/\//i.test(raw) ? raw : `https://${raw}`,
            );
        } catch {
            if (isCurrent(operationKey)) {
                setUrlValidationError("请输入有效的网址");
            }
            return;
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            if (isCurrent(operationKey)) {
                setUrlValidationError("只支持 HTTP 或 HTTPS 网址");
            }
            return;
        }

        submitTriggerRef.current = (document.activeElement as HTMLElement) ??
            null;

        if (
            !editingApp && existingApps.some((app) => app.url === parsed.href)
        ) {
            setConfirmDialog({ type: "duplicate", parsedHref: parsed.href });
            return;
        }
        if (
            editingApp &&
            editingApp.url !== parsed.href &&
            editingApp.iconAssetId === appIconAssetId
        ) {
            setConfirmDialog({ type: "icon_update", parsedHref: parsed.href });
            return;
        }

        await runSave(() => executeSave());
    }

    const displayDomain = useMemo(() => {
        const raw = appUrl.trim();
        if (!raw) return "";
        try {
            return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
                .hostname;
        } catch {
            return "";
        }
    }, [appUrl]);

    const previewName = appName.trim() || displayDomain || "未命名应用";
    const previewDomain = displayDomain || "example.com";
    const previewInitial = (previewName.slice(0, 1) || "W").toUpperCase();

    useEffect(() => {
        if (iconError) setIconExpanded(true);
    }, [iconError]);
    const logo = useLogoSession({
        sessionKey: sessionKey ? `${sessionKey}:${entry.current.revision}` : "",
        enabled: iconTab === "ai",
        get iconEpoch() {
            return iconRevision.current;
        },
        request,
        siteName: appName.trim() || siteDomain || "",
        siteDomain,
        currentIconAssetId: appIconAssetId,
        currentIconPreviewUrl: iconPreviewUrl,
        currentIconSource: appIconSource,
        onSelect: (asset) => applyIconAsset(asset.id, "ai", asset.url),
        onError: setIconError,
        onClose: () => latest.current.onClose(),
    });
    const onClose = options.onClose;
    const draftDirty = isDirty || logo.hasDraft || Boolean(iconImageUrl);
    return {
        editingApp,
        groups,
        appearance,
        appUrl,
        appName,
        appGroupId,
        appHomeFixed,
        appOpenMode,
        iconTab,
        appIconSource,
        iconPreviewUrl,
        iconImageUrl,
        imageLoadError,
        urlFetchStatus,
        urlFetchMessage,
        urlValidationError,
        formError,
        get isSubmitting() {
            return savePending.current !== null;
        },
        isUploadingIcon,
        isFetchingUrlIcon,
        confirmDialog,
        hasDialog: Boolean(confirmDialog || logo.confirmOpen),
        dismissDialog: () => {
            if (logo.confirmOpen) {
                if (!logo.busy) logo.setConfirmOpen(false);
            } else {
                handleCancelConfirm();
            }
        },
        activeConfirmType,
        siteDomain,
        previewName,
        previewDomain,
        previewInitial,
        iconExpanded,
        iconError,
        logo,
        setIconExpanded,
        setAppName,
        setAppGroupId,
        setAppHomeFixed,
        setAppOpenMode,
        setIconTab,
        setAppIconAssetId,
        setAppIconSource,
        setIconPreviewUrl,
        setImageLoadError,
        setIconImageUrl,
        setConfirmDialog,
        handleUrlChange,
        handleUrlBlur,
        handleRetryFetch,
        handleFileUpload,
        handleUseImageUrl,
        handleSubmit,
        handleCancelConfirm,
        handleConfirmDuplicate,
        handleConfirmIconUpdate,
        onClose,
        isDirty: draftDirty,
    };
}

export type AppSession = ReturnType<typeof useAppSession>;
