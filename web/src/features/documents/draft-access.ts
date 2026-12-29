import type { DocumentDto } from "@shared/documents.ts";
import { api, ApiError } from "../../lib/api.ts";
import type { DocumentLocalDraft } from "./document-session-types.ts";
import { readDocumentReceipt } from "./document-operations.ts";
import { clearRestrictedDraft } from "./local-drafts.ts";

export type DraftAccess =
    | { allowed: true; documentId?: string }
    | { allowed: false; error?: string };

const unverified: DraftAccess = {
    allowed: false,
    error: "暂时无法核对草稿权限，部分草稿已隐藏",
};

// Retain only operation identities when an IndexedDB transaction aborts. A
// retry must still remove the plaintext even if the document is unlocked again.
const restricted = new Set<string>();
export async function checkDraftAccess(
    draft: DocumentLocalDraft,
    options: {
        restricted?: boolean;
        onReceipt?: (documentId: string) => void;
    } = {},
): Promise<DraftAccess> {
    const { userId, draftId, operation } = draft;
    if (!operation) return { allowed: true };
    const requestId = operation.input.requestId;
    if (!draftId || !requestId || operation.kind !== "create") return unverified;
    const key = JSON.stringify([userId, draftId, requestId]);
    if (!restricted.has(key) && !options.restricted) {
        try {
            const receipt = await readDocumentReceipt(userId, "create", requestId);
            if (receipt === null) return { allowed: true };
            if (receipt.kind !== "create" || receipt.requestId !== requestId || !receipt.documentId)
                return unverified;
            options.onReceipt?.(receipt.documentId);
            const doc = await api<DocumentDto>(
                `/api/documents/${encodeURIComponent(receipt.documentId)}`,
                { cache: "no-store", expectedUserId: userId },
            );
            if (doc.id !== receipt.documentId) return unverified;
            if (!doc.isLocked && !doc.locked)
                return { allowed: true, documentId: doc.id };
        } catch (error) {
            if (!(error instanceof ApiError) || ![403, 404, 423].includes(error.code))
                return unverified;
        }
    }
    restricted.add(key);
    try {
        await clearRestrictedDraft(userId, draftId, requestId);
        restricted.delete(key);
        return { allowed: false };
    } catch {
        return { allowed: false, error: "受保护的本机草稿未能清除" };
    }
}
