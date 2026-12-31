import { useSyncExternalStore } from "react";
import { useAppState } from "../../app/state.tsx";
import { StatusBanner } from "../../components/searcher/semantic.tsx";
import { Button } from "../../components/ui/button.tsx";
import { ApiError } from "../../lib/api.ts";
import { deleteDocumentAsset, listDocumentAssets } from "../documents/document-attachments-api.ts";

// Outlive the gallery and page, without persisting document metadata on disk.
interface Cleanup {
    owner: string;
    documentId: string;
    assetId?: string;
    busy?: boolean;
}
let pending: Cleanup[] = [];
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
function snapshot() {
    return pending;
}
function publish(next: Cleanup[]) {
    pending = next;
    for (const listener of listeners) listener();
}
function remove(item: Cleanup) {
    publish(pending.filter((entry) => entry !== item));
}

export function rememberImageCleanup(item: Cleanup) {
    if (!pending.some((entry) => entry.owner === item.owner && entry.documentId === item.documentId && entry.assetId === item.assetId)) {
        publish([...pending, item]);
    }
}

export async function cleanImageCopy(item: Cleanup, retry = false) {
    const { owner, documentId, assetId } = item;
    if (!assetId || item.busy || (retry && !pending.includes(item))) return;
    const busy = retry && { ...item, busy: true };
    if (busy) publish(pending.map((entry) => entry === item ? busy : entry));
    let cleared = false;
    try {
        await deleteDocumentAsset(documentId, assetId, owner);
        cleared = true;
    } catch (error) {
        // A 404 may mean either a lost DELETE receipt or an inaccessible document.
        // Only a fresh, authorized listing can establish that the upload is gone.
        if (error instanceof ApiError && error.code === 404) {
            const assets = await listDocumentAssets(documentId, undefined, owner).catch(() => null);
            cleared = !!assets && !assets.some(asset => asset.assetId === assetId);
        }
    }
    if (cleared) {
        if (busy) remove(busy);
    } else if (busy) publish(pending.map((entry) => entry === busy ? item : entry));
    else rememberImageCleanup(item);
}

export function ImageSaveCleanupNotice() {
    const { user } = useAppState();
    const items = useSyncExternalStore(subscribe, snapshot);
    return items.map((item) => item.owner === user?.id && (
        <StatusBanner key={JSON.stringify([item.owner, item.documentId, item.assetId])} tone="error" density="compact"
            data-ask-notice="image-cleanup" data-ask-scope="account">
            {item.assetId ? <>
                图片未插入正文，临时附件清理未完成，可能仍占用空间。
                <Button type="button" variant="link" data-ask-action="retry-image-cleanup" disabled={item.busy} onClick={() => cleanImageCopy(item, true)}>
                    {item.busy ? "清理中…" : "重试清理"}
                </Button>
            </> : <>
                图片未插入正文，上传结果未知。请检查目标文档的附件。
                <Button type="button" variant="link" onClick={() => remove(item)}>知道了</Button>
            </>}
        </StatusBanner>
    ));
}
