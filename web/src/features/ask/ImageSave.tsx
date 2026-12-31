import { useState, useEffect, useLayoutEffect, useRef } from "react";
import { readFileAsDataUrl } from "../../lib/wallpaper-file.ts";
import type { DocumentPageDto, DocumentDto } from "@shared/documents.ts";
import { api, json, ApiError } from "../../lib/api.ts";
import { useAppState, useOptionalAppState } from "../../app/state.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../../components/ui/select.tsx";
import { uploadDocumentAsset } from "../documents/document-attachments-api.ts";
import { cleanImageCopy, rememberImageCleanup } from "./ImageSaveCleanupNotice.tsx";
import { WALLPAPER_MAX_BYTES } from "@shared/contracts.ts";
import type { ImageResultPart } from "@shared/ai/image-studio.ts";
import { imageUrl } from "./image-ui.ts";
import { useAiAccess } from "./ai-access.tsx";

interface Option {
    id: string;
    name: string;
}
async function listDocuments(signal: AbortSignal) {
    const options: Option[] = [];
    let cursor: string | null = null;
    do {
        const page: DocumentPageDto = await api(
            "/api/documents?limit=100" +
                (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
            { signal },
        );
        for (const doc of page.items)
            if (!doc.locked && !doc.isLocked)
                options.push({ id: doc.id, name: doc.displayTitle });
        cursor = page.nextCursor;
    } while (cursor);
    return options;
}
async function imageFile(imageId: string, view: "icon" | "original", maxBytes?: number) {
    const resp = await fetch(imageUrl(imageId, view), { credentials: "same-origin" });
    if (!resp.ok) throw new Error("原图已失效");
    const data = await resp.blob();
    if (maxBytes && data.size > maxBytes) throw new Error(wallpaperLimit);
    return new File([data], "image-" + imageId + "." + data.type.split("/")[1], { type: data.type });
}

const wallpaperLimit = `原图超过壁纸大小上限（${WALLPAPER_MAX_BYTES / 1024 / 1024} MiB）`;
export function useApplyImageAsWallpaper() {
    const app = useOptionalAppState();
    const canWrite = useAiAccess()("images", "write");
    const local = !app?.user || app.deviceLocalAppearanceOverride;
    const owner = app?.user?.id;
    const localRef = useRef<{ local: boolean; owner?: string } | null>(null);
    useLayoutEffect(() => {
        localRef.current = canWrite ? { local, owner } : null;
        return () => { localRef.current = null; };
    }, [local, owner, canWrite]);

    return async function applyImageAsWallpaper(imageId: string, bytes?: number): Promise<void> {
        if (!app) throw new Error("无法读取壁纸设置");
        if (bytes !== undefined && bytes > WALLPAPER_MAX_BYTES) throw new Error(wallpaperLimit);
        const scope = localRef.current;
        function checkScope() {
            if (!scope || localRef.current !== scope || scope.local !== local || scope.owner !== owner)
                throw new Error("壁纸存储设置已更改，请重新确认");
        }
        checkScope();
        const file = await imageFile(imageId, "original", WALLPAPER_MAX_BYTES);
        checkScope();
        let wallpaper: string;
        if (local) {
            wallpaper = await readFileAsDataUrl(file);
        } else {
            await app.settleAppearanceSync();
            checkScope();
            const form = new FormData();
            form.append("image", file);
            const result = await api<{ url: string }>("/api/wallpaper", {
                method: "POST",
                body: form,
                expectedUserId: owner,
            });
            wallpaper = result.url;
        }
        checkScope();
        await app.setAppearance({ wallpaper });
    };
}

const choices = {
    icon: "设为应用图标",
    document: "插入文档末尾",
    source: "另存为空间参考图",
};
export function ImageSave({
    part,
    kind,
    done,
    onSaving,
}: {
    part: ImageResultPart;
    kind: keyof typeof choices;
    done: () => void;
    onSaving?: () => void;
}) {
    const can = useAiAccess();
    const canSave = can("images", "write");
    const canSaveSource = canSave && can("spaces", "write") && can("knowledge", "write");
    const { loadWebApps, user } = useAppState();
    const owner = user?.id;
    const [options, setOptions] = useState<Option[]>([]);
    const [id, setId] = useState("");
    const [name, setName] = useState(
        part.prompt.slice(0, 80).replace(/[\r\n]/g, " "),
    );
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);
    const [reload, setReload] = useState(0);
    const previewKey = part.imageId + ":" + kind + ":" + reload;
    const [loaded, setLoaded] = useState("");
    const [broken, setBroken] = useState("");
    const allowed = canSave && (kind !== "source" || canSaveSource);
    const [targetsRetry, setTargetsRetry] = useState(0);
    const [targetsError, setTargetsError] = useState("");
    const [loading, setLoading] = useState(true);
    const active = useRef<object | null>(null);
    useLayoutEffect(() => {
        active.current = allowed ? {} : null;
        return () => { active.current = null; };
    }, [allowed, owner, kind, part.imageId]);
    useEffect(() => {
        if (!allowed) return;
        setLoading(true);
        setTargetsError("");
        const ctl = new AbortController();
        const signal = ctl.signal;
        const load =
            kind === "icon"
                ? loadWebApps()
                : kind === "source"
                  ? api<Option[]>("/api/ai/spaces", { signal })
                  : listDocuments(signal);
        load.then((values) => {
            if (!signal.aborted) setOptions(values);
        }).catch((e) => {
            if (!signal.aborted) setTargetsError(e.message || "保存目标加载失败");
        }).finally(() => {
            if (!signal.aborted) setLoading(false);
        });
        return () => ctl.abort();
    }, [kind, loadWebApps, allowed, targetsRetry]);
    if (!allowed) return null;
    async function save() {
        const scope = active.current;
        if (!scope || !owner) return;
        // Disabling a focused fieldset would send Escape past the save subview.
        onSaving?.();
        setSaving(true);
        setError("");
        try {
            const path = "/api/ai/images/" + part.imageId;
            if (kind === "source")
                await api(
                    path + "/source",
                    json("POST", {
                        confirmed: true,
                        title: name.trim(),
                        spaceId: id,
                    }),
                );
            else {
                const file = await imageFile(part.imageId, kind === "icon" ? "icon" : "original");
                if (scope !== active.current) return;
                if (kind === "document") {
                    const url = "/api/documents/" + encodeURIComponent(id);
                    const doc = await api<DocumentDto>(url, { expectedUserId: owner });
                    if (scope !== active.current) return;
                    const asset = await uploadDocumentAsset(id, file, "image", {
                        expectedUserId: owner,
                        onStaleUpload: (assetId) => rememberImageCleanup({ owner, documentId: id, assetId }),
                    }).catch((error) => {
                        // An account change can fence the receipt before we know its ID.
                        if ((error instanceof ApiError && error.code === 401) || error instanceof TypeError)
                            rememberImageCleanup({ owner, documentId: id });
                        throw error;
                    });
                    if (scope !== active.current) {
                        await cleanImageCopy({ owner, documentId: id, assetId: asset.assetId });
                        return;
                    }
                    try {
                        await api(
                            url,
                            json("PATCH", {
                                version: doc.version,
                                body:
                                    doc.body +
                                    "\n\n![图片](asset://" +
                                    asset.assetId +
                                    ")\n",
                                origin: "manual",
                            }),
                        );
                    } catch (e) {
                        if (e instanceof ApiError && e.code === 409)
                            await cleanImageCopy({ owner, documentId: id, assetId: asset.assetId });
                        throw e;
                    }
                } else {
                    const form = new FormData();
                    form.append("icon", file);
                    const icon = await api<{ id: string }>(
                        "/api/webapp-icons/upload",
                        { method: "POST", body: form },
                    );
                    if (scope !== active.current) return;
                    await api(
                        "/api/webapps/" + encodeURIComponent(id),
                        json("PATCH", { iconSource: "upload", iconAssetId: icon.id }),
                    );
                    await loadWebApps({ force: true });
                }
            }
            if (scope === active.current) done();
        } catch (e) {
            if (scope === active.current) setError(e instanceof Error ? e.message : "保存失败");
        } finally {
            setSaving(false);
        }
    }
    return (
        <fieldset disabled={saving} className="image-studio-panel">
            <h3>{choices[kind]}</h3>
            <img
                key={previewKey}
                className="image-studio-proof"
                onLoad={() => setLoaded(previewKey)}
                onError={() => {
                    setLoaded("");
                    setBroken(previewKey);
                }}
                src={imageUrl(part.imageId, kind === "icon" ? "icon" : "thumb")}
                alt={kind === "icon" ? "应用图标裁剪预览" : "另存预览"}
            />
            {broken === previewKey && <p role="alert">
                预览不可用，请检查原图是否仍保留。
                <Button variant="link" onClick={() => {
                    setReload((value) => value + 1);
                }}>重新加载</Button>
            </p>}
            {loaded !== previewKey && broken !== previewKey && <p role="status">预览加载中…</p>}
            {targetsError && <p role="alert">{targetsError}
                <Button variant="link" onClick={() => setTargetsRetry(v => v + 1)}>重试</Button>
            </p>}
                <div className="flex flex-col gap-1">
                    <span className="text-sm font-medium">保存到</span>
                    <Select
                        disabled={loading || !!targetsError || saving}
                        items={[
                            {
                                value: "__none__",
                                label: loading ? "加载中…" : options.length ? "请选择" : "暂无可选目标",
                            },
                            ...options.map((t) => ({ value: t.id, label: t.name })),
                        ]}
                        value={id || "__none__"}
                        onValueChange={(value) =>
                            setId(value === "__none__" ? "" : (value ?? ""))
                        }
                    >
                        <SelectTrigger data-ask-field="image-save-destination" aria-label="保存到">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="__none__">
                                {loading ? "加载中…" : options.length ? "请选择" : "暂无可选目标"}
                            </SelectItem>
                            {options.map((t) => (
                                <SelectItem value={t.id} key={t.id}>
                                    {t.name}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
            {kind === "source" && (
                <label>
                    资料名称
                    <input
                        value={name}
                        maxLength={200}
                        onChange={(e) => setName(e.target.value)}
                    />
                </label>
            )}
            <p>
                {kind === "source"
                    ? "仅保存图片，不提取文字。"
                    : "另存副本，不改变原图。"}
            </p>
            {error && <p role="alert">{error}</p>}
            <Button
                variant="default"
                data-ask-action="image-save-copy"
                data-agent-confirm={choices[kind]}
                disabled={
                    loaded !== previewKey || loading || !!targetsError || saving ||
                    !id ||
                    (kind === "source" && !name.trim())
                }
                onClick={save}
            >
                确认{choices[kind]}
            </Button>
        </fieldset>
    );
}
