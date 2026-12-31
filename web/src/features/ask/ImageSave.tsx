import { useState, useEffect, useLayoutEffect, useRef } from "react";
import { readFileAsDataUrl } from "../../lib/wallpaper-file.ts";
import type { DocumentPageDto, DocumentDto } from "@shared/documents.ts";
import { api, json, ApiError } from "../../lib/api.ts";
import { useAppState } from "../../app/state.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../../components/ui/select.tsx";
import {
    uploadDocumentAsset,
    deleteDocumentAsset,
} from "../documents/document-attachments-api.ts";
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
const choices = {
    wallpaper: "设为壁纸",
    icon: "设为应用图标",
    document: "插入文档末尾",
    source: "另存为空间参考图",
};
export function ImageSave({
    part,
    done,
}: {
    part: ImageResultPart;
    done: () => void;
}) {
    const can = useAiAccess();
    const canSave = can("images", "write");
    const canSaveSource = canSave && can("spaces", "write") && can("knowledge", "write");
    const app = useAppState();
    const { loadWebApps } = app;
    const localWallpaper = !app.user || app.deviceLocalAppearanceOverride;
    const localRef = useRef(localWallpaper);
    useLayoutEffect(() => {
        localRef.current = localWallpaper;
    }, [localWallpaper]);
    const [kind, setKind] = useState<keyof typeof choices>("wallpaper");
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
    const active = useRef(true);
    useEffect(() => {
        active.current = true;
        return () => {
            active.current = false;
        };
    }, []);
    useEffect(() => {
        if (!canSave) return;
        if (kind === "source" && !canSaveSource) {
            setKind("wallpaper");
            setId("");
            setOptions([]);
            return;
        }
        const ctl = new AbortController();
        const signal = ctl.signal;
        const load =
            kind === "icon"
                ? loadWebApps()
                : kind === "source"
                  ? api<Option[]>("/api/ai/spaces", { signal })
                  : kind === "document"
                    ? listDocuments(signal)
                    : Promise.resolve([]);
        load.then((values) => {
            if (!signal.aborted) setOptions(values);
        }).catch((e) => {
            if (!signal.aborted) setError(e.message);
        });
        return () => ctl.abort();
    }, [kind, loadWebApps, canSave, canSaveSource]);
    if (!canSave || (kind === "source" && !canSaveSource)) return null;
    const tooLarge = kind === "wallpaper" && part.bytes > WALLPAPER_MAX_BYTES;
    async function save() {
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
                const resp = await fetch(
                    imageUrl(
                        part.imageId,
                        kind === "icon" ? "icon" : "original",
                    ),
                    { credentials: "same-origin" },
                );
                if (!resp.ok) throw new Error("原图已失效");
                const data = await resp.blob();
                const file = new File(
                    [data],
                    "image-" + part.imageId + "." + data.type.split("/")[1],
                    { type: data.type },
                );
                if (!active.current) return;
                if (kind === "document") {
                    const url = "/api/documents/" + encodeURIComponent(id);
                    const doc = await api<DocumentDto>(url);
                    if (!active.current) return;
                    const asset = await uploadDocumentAsset(id, file, "image");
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
                            await deleteDocumentAsset(id, asset.assetId);
                        throw e;
                    }
                } else if (kind === "wallpaper" && localWallpaper) {
                    const wallpaper = await readFileAsDataUrl(file);
                    if (!active.current) return;
                    if (!localRef.current) throw new Error("壁纸存储设置已更改，请重新确认");
                    await app.setAppearance({ wallpaper });
                } else {
                    const form = new FormData();
                    form.append(kind === "icon" ? "icon" : "image", file);
                    if (kind === "icon") {
                        const icon = await api<{ id: string }>(
                            "/api/webapp-icons/upload",
                            { method: "POST", body: form },
                        );
                        if (!active.current) return;
                        await api(
                            "/api/webapps/" + encodeURIComponent(id),
                            json("PATCH", {
                                iconSource: "upload",
                                iconAssetId: icon.id,
                            }),
                        );
                        await loadWebApps({ force: true });
                    } else {
                        await app.settleAppearanceSync();
                        if (!active.current) return;
                        if (localRef.current) throw new Error("壁纸存储设置已更改，请重新确认");
                        const result = await api<{ url: string }>(
                            "/api/wallpaper",
                            { method: "POST", body: form },
                        );
                        if (!active.current) return;
                        if (localRef.current) throw new Error("壁纸存储设置已更改，请重新确认");
                        await app.setAppearance({ wallpaper: result.url });
                    }
                }
            }
            if (active.current) done();
        } catch (e) {
            setError(e instanceof Error ? e.message : "保存失败");
        } finally {
            setSaving(false);
        }
    }
    return (
        <fieldset disabled={saving} className="image-studio-panel">
            <div className="flex flex-col gap-1">
                <span className="text-sm font-medium">另存方式</span>
                <Select
                    items={Object.entries(choices)
                        .filter(([key]) => key !== "source" || canSaveSource)
                        .map(([key, label]) => ({ value: key, label }))}
                    value={kind}
                    onValueChange={(value) => {
                        if (!value || value === kind) return;
                        setReload((current) => current + 1);
                        setKind(value as keyof typeof choices);
                        setId("");
                        setOptions([]);
                        setError("");
                    }}
                >
                    <SelectTrigger aria-label="另存方式">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {Object.entries(choices).map(([key, label]) =>
                            key !== "source" || canSaveSource ? (
                                <SelectItem key={key} value={key}>
                                    {label}
                                </SelectItem>
                            ) : null,
                        )}
                    </SelectContent>
                </Select>
            </div>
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
            {kind !== "wallpaper" && (
                <div className="flex flex-col gap-1">
                    <span className="text-sm font-medium">保存到</span>
                    <Select
                        items={[
                            {
                                value: "__none__",
                                label: options.length ? "请选择" : "暂无可选目标",
                            },
                            ...options.map((t) => ({ value: t.id, label: t.name })),
                        ]}
                        value={id || "__none__"}
                        onValueChange={(value) =>
                            setId(value === "__none__" ? "" : (value ?? ""))
                        }
                    >
                        <SelectTrigger aria-label="保存到">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="__none__">
                                {options.length ? "请选择" : "暂无可选目标"}
                            </SelectItem>
                            {options.map((t) => (
                                <SelectItem value={t.id} key={t.id}>
                                    {t.name}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
            )}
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
                {kind === "wallpaper" && !tooLarge && "将替换当前常规壁纸。"}
            </p>
            {tooLarge && (
                <p role="status">
                    原图超过壁纸大小上限（{WALLPAPER_MAX_BYTES / 1024 / 1024} MiB），请选择其他另存方式。
                </p>
            )}
            {error && <p role="alert">{error}</p>}
            <Button
                variant="default"
                data-agent-confirm={choices[kind]}
                disabled={
                    loaded !== previewKey || saving ||
                    tooLarge ||
                    (kind !== "wallpaper" && !id) ||
                    (kind === "source" && !name.trim())
                }
                onClick={save}
            >
                确认{choices[kind]}
            </Button>
        </fieldset>
    );
}
