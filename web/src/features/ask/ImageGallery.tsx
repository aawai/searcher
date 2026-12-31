import { useEffect, useRef, useState } from "react";
import type {
    GalleryItem,
    GalleryPage,
    ImageResultPart,
} from "@shared/ai/image-studio.ts";
import type { AiSpace } from "@shared/ai/spaces.ts";
import { api, json } from "../../lib/api.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../../components/ui/select.tsx";
import {
    AlertDialog,
    AlertDialogContent,
    AlertDialogTitle,
    AlertDialogDescription,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogFooter,
} from "../../components/ui/alert-dialog.tsx";
import { ImagePreviewDialog } from "./ImagePreviewDialog.tsx";
import { useAiAccess } from "./ai-access.tsx";
import { imageUrl, fileName, reusable, type ImageActions } from "./image-ui.ts";

interface Version {
    id: string;
    sourceId: string | null;
    createdAt: number;
    messageId: string;
    conversationId: string;
}
interface Impact {
    copies: number;
    children: number;
}
function storage(bytes: number) {
    return bytes < 1024 ** 2
        ? Math.ceil(bytes / 1024) + " KB"
        : (bytes / 1024 ** 2).toFixed(1) + " MB";
}
export function ImageDetail({
    part,
    origin,
    actions,
    removed,
}: {
    part: ImageResultPart;
    origin?: GalleryItem;
    actions: ImageActions;
    removed: () => void;
}) {
    const can = useAiAccess();
    const [versions, setVersions] = useState<Version[]>([]);
    const [choosing, setChoosing] = useState(false);
    const [compare, setCompare] = useState("");
    const [preview, setPreview] = useState(-1);
    const [impact, setImpact] = useState<Impact | null>(null);
    const [error, setError] = useState("");
    const path = "/api/ai/images/" + part.imageId;
    useEffect(() => {
        const ctl = new AbortController();
        api<Version[]>(path + "/versions", { signal: ctl.signal })
            .then((items) => {
                if (!ctl.signal.aborted) setVersions(items);
            })
            .catch((e) => {
                if (!ctl.signal.aborted) setError(e.message);
            });
        return () => ctl.abort();
    }, [path]);
    const names = new Map(versions.map((v, n) => [v.id, "版本 " + (n + 1)]));
    const items = [
        {
            id: part.imageId,
            src: imageUrl(part.imageId, "original"),
            name: fileName(part),
        },
    ];
    if (compare)
        items.push({
            id: compare,
            src: imageUrl(compare, "original"),
            name: "image-" + compare,
        });
    async function remove() {
        try {
            await api(
                path + "/remove",
                json("POST", { confirmed: true, ...impact }),
            );
            setImpact(null);
            removed();
        } catch (e) {
            setImpact(null);
            setError(e instanceof Error ? e.message : "删除失败");
        }
    }
    if (choosing)
        return (
            <>
                <Button onClick={() => setChoosing(false)}>返回当前图片</Button>
                <ImageGallery
                    actions={actions}
                    pick={(item) => {
                        setCompare(
                            item.imageId === part.imageId ? "" : item.imageId,
                        );
                        setChoosing(false);
                    }}
                />
            </>
        );
    return (
        <div className="image-studio-panel">
            <div className="image-studio-compare">
                {items.map((item, index) => (
                    <Button
                        key={item.id}
                        variant="content"
                        onClick={() => setPreview(index)}
                    >
                        <img
                            src={imageUrl(item.id)}
                            alt={names.get(item.id) ?? "预览图片"}
                        />
                        {names.get(item.id)}
                    </Button>
                ))}
            </div>
            <p>{part.prompt}</p>
            <p className="image-studio-meta">
                {part.providerName} · {part.modelId} · {part.size} ·{" "}
                {storage(part.bytes)}
            </p>
            <div className="image-studio-tools">
                {can("images", "send") && <>
                <Button
                    variant="default"
                    onClick={() =>
                        actions.compose({
                            edit: true,
                            prompt: "",
                            sourceId: part.imageId,
                            sourceLabel: names.get(part.imageId) ?? `第 ${part.position} 张`,
                            count: 1,
                        })
                    }
                >
                    编辑此图
                </Button>
                {origin && part.sourceId?.startsWith("attachment:") &&
                origin.conversationId !== actions.conversationId ? (
                    <Button onClick={() => actions.open(origin.conversationId, origin.messageId)}>
                        回原对话重新生成
                    </Button>
                ) : (
                    <Button onClick={() => actions.compose(reusable(part))}>
                        重新生成
                    </Button>
                )}
                <Button
                    onClick={() =>
                        actions.compose({
                            prompt: part.prompt,
                            count: 1,
                            edit: false,
                        })
                    }
                >
                    仅复用提示词
                </Button>
                </>}
                <Button
                    onClick={() =>
                        compare ? setCompare("") : setChoosing(true)
                    }
                >
                    {compare ? "结束比较" : "与图库图片比较"}
                </Button>
                {can("images", "write") && (
                    <Button onClick={() => actions.save(part)}>另存</Button>
                )}
                <a
                    href={imageUrl(part.imageId, "download")}
                    download={fileName(part)}
                >
                    下载原图
                </a>
            </div>
            {can("images", "send") && <p className="image-studio-meta">修改会保留原图并创建新版本。重新生成是新任务，可能再次收费。</p>}
            {versions.length > 1 && (
                <details open>
                    <summary>版本关系与比较</summary>
                    {versions.map((version) => (
                        <div className="image-studio-tools" key={version.id}>
                            <span>
                                {names.get(version.id)}
                                {version.sourceId
                                    ? " ← " +
                                      (names.get(version.sourceId) ?? "参考图")
                                    : ""}
                            </span>
                            {version.id !== part.imageId ? (
                                <Button
                                    aria-pressed={compare === version.id}
                                    onClick={() =>
                                        setCompare(
                                            compare === version.id
                                                ? ""
                                                : version.id,
                                        )
                                    }
                                >
                                    {compare === version.id
                                        ? "取消比较"
                                        : "与此版比较"}
                                </Button>
                            ) : (
                                <span>当前</span>
                            )}
                            {version.id !== part.imageId && can("images", "send") && (
                                <Button onClick={() => actions.compose({
                                    edit: true, sourceId: version.id, sourceLabel: names.get(version.id), prompt: "", count: 1,
                                })}>修改{names.get(version.id)}</Button>
                            )}
                            <Button
                                variant="link"
                                onClick={() =>
                                    actions.open(
                                        version.conversationId,
                                        version.messageId,
                                    )
                                }
                            >
                                回原消息
                            </Button>
                        </div>
                    ))}
                </details>
            )}
            <Button
                variant="ghost-danger"
                data-ask-action="image-remove"
                onClick={() =>
                    api<Impact>(path + "/impact")
                        .then(setImpact)
                        .catch((e) => setError(e.message))
                }
            >
                删除图片
            </Button>
            {error && <p role="alert">{error}</p>}
            <AlertDialog
                open={!!impact}
                onOpenChange={(open) => {
                    if (!open) setImpact(null);
                }}
            >
                <AlertDialogContent>
                    <AlertDialogTitle>
                        从对话和图库删除这张图片？
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                        将移除原消息中的图片，不能撤销。保留 {impact?.children}{" "}
                        个衍生版本、{impact?.copies} 个共享引用及已另存的副本。
                        {impact?.copies
                            ? "原件仍被引用，不会释放占用。"
                            : "预计释放 " + storage(part.bytes) + "。"}
                    </AlertDialogDescription>
                    <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction
                            onClick={remove}
                            data-ask-action="image-remove-confirm"
                            data-agent-confirm="永久移除原图"
                        >
                            永久删除
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
            <ImagePreviewDialog
                open={preview >= 0}
                onOpenChange={(open) => {
                    if (!open) setPreview(-1);
                }}
                images={items}
                initialIndex={Math.max(0, preview)}
            />
        </div>
    );
}
export function ImageGallery({
    actions,
    pick,
}: {
    actions: ImageActions;
    pick?: (item: GalleryItem) => void;
}) {
    const filters = useRef<HTMLFieldSetElement>(null);
    function filter() {
        const q = new URLSearchParams();
        for (const field of filters.current!.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input,select")) {
            const key = field.name;
            const val = field.value.trim();
            if (!val) continue;
            if (key === "from" || key === "to") {
                const date = new Date(val + "T00:00");
                if (key === "to") date.setDate(date.getDate() + 1);
                q.set(key, String(date.getTime()));
            } else q.set(key, val);
        }
        setQuery(q.toString());
        refresh();
    }
    const [spaces, setSpaces] = useState<AiSpace[]>([]);
    const [spaceFilter, setSpaceFilter] = useState("");
    const [query, setQuery] = useState("");
    const [cursor, setCursor] = useState("");
    const [loadingMore, setLoadingMore] = useState(false);
    const [page, setPage] = useState<GalleryPage>();
    const [error, setError] = useState("");
    const [selected, setSelected] = useState<GalleryItem>();
    const [version, setVersion] = useState(0);
    useEffect(() => {
        const ctl = new AbortController();
        api<AiSpace[]>("/api/ai/spaces", { signal: ctl.signal })
            .then(setSpaces)
            .catch((e) => {
                if (!ctl.signal.aborted) setError(e.message);
            });
        return () => ctl.abort();
    }, []);
    useEffect(() => {
        const ctl = new AbortController();
        setError("");
        const params = new URLSearchParams(query);
        if (cursor) params.set("cursor", cursor);
        api<GalleryPage>("/api/ai/images?" + params, { signal: ctl.signal })
            .then((next) => {
                if (!ctl.signal.aborted)
                    setPage((last) =>
                        cursor && last
                            ? { ...next, items: last.items.concat(next.items) }
                            : next,
                    );
            })
            .catch((e) => {
                if (!ctl.signal.aborted) setError(e.message);
            })
            .finally(() => {
                if (!ctl.signal.aborted) setLoadingMore(false);
            });
        return () => ctl.abort();
    }, [query, cursor, version]);
    function refresh() {
        setPage(undefined);
        setSelected(undefined);
        setCursor("");
        setVersion((v) => v + 1);
    }
    if (selected)
        return (
            <>
                <div className="image-studio-tools">
                    <Button onClick={() => setSelected(undefined)}>
                        返回图库
                    </Button>
                    <Button
                        variant="link"
                        onClick={() =>
                            actions.open(
                                selected.conversationId,
                                selected.messageId,
                            )
                        }
                    >
                        回原消息 · {selected.title}
                    </Button>
                </div>
                <ImageDetail
                    part={selected}
                    origin={selected}
                    actions={actions}
                    removed={refresh}
                />
            </>
        );
    return (
        <div className="image-studio-panel">
            <fieldset className="image-studio-fields" ref={filters} aria-label="筛选图库"
                onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.nativeEvent.isComposing ||
                        !(event.target instanceof HTMLInputElement)) return;
                    event.preventDefault();
                    event.stopPropagation();
                    filter();
                }}>
                <label>
                    起始日期
                    <input type="date" name="from" />
                </label>
                <label>
                    结束日期
                    <input type="date" name="to" />
                </label>
                <label>
                    模型
                    <input name="model" maxLength={200} />
                </label>
                <label>
                    对话标题
                    <input name="conversation" maxLength={200} />
                </label>
                {!!spaces.length && (
                    <div className="flex flex-col gap-1">
                        <span className="text-sm font-medium">空间</span>
                        <input type="hidden" name="spaceId" value={spaceFilter} />
                        <Select
                            items={[
                                { value: "__all__", label: "全部空间" },
                                ...spaces.map((s) => ({ value: s.id, label: s.name })),
                            ]}
                            value={spaceFilter || "__all__"}
                            onValueChange={(value) =>
                                setSpaceFilter(value === "__all__" ? "" : (value ?? ""))
                            }
                        >
                            <SelectTrigger aria-label="空间">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="__all__">全部空间</SelectItem>
                                {spaces.map((s) => (
                                    <SelectItem key={s.id} value={s.id}>
                                        {s.name}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                )}
                <Button type="button" onClick={filter}>筛选</Button>
            </fieldset>
            {error && <p role="alert">{error}</p>}
            {page ? (
                <>
                    <p className="image-studio-meta">
                        {page.total
                            ? page.total + " 张 · 占用 " + storage(page.bytes)
                            : query ? "没有符合条件的图片，请调整筛选条件。" : "图库暂无图片。生成成功后可在这里查看。"}
                    </p>
                    <div className="image-studio-grid">
                        {page.items.map((item) => (
                            <Button
                                variant="content"
                                key={item.imageId}
                                onClick={() =>
                                    pick ? pick(item) : setSelected(item)
                                }
                            >
                                <img
                                    loading="lazy"
                                    decoding="async"
                                    src={imageUrl(item.imageId)}
                                    alt={item.prompt}
                                />
                                <span>
                                    {new Date(
                                        item.createdAt,
                                    ).toLocaleDateString()}{" "}
                                    · 第 {item.position} 张
                                </span>
                            </Button>
                        ))}
                    </div>
                    {page.next && (
                        <Button
                            disabled={loadingMore}
                            onClick={() => {
                                setLoadingMore(true);
                                setCursor(page.next!);
                                setVersion((v) => v + 1);
                            }}
                        >
                            加载更多
                        </Button>
                    )}
                </>
            ) : (
                !error && <p role="status">加载中…</p>
            )}
        </div>
    );
}
