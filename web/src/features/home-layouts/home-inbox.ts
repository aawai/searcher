import type { DocumentDto } from "@shared/documents.ts";
import { runDocumentWrite } from "../documents/document-readonly.ts";
import { fetchInboxNote, quickAddTask } from "./home-notes-api.ts";

// The protected inbox cannot be deleted. An earlier GET may predate its
// creation or return the same version as a local optimistic checkbox edit.
export function mergeInboxFetch(
    current: DocumentDto | null,
    fetched: DocumentDto | null,
): DocumentDto | null {
    return fetched && (!current || fetched.version > current.version)
        ? fetched
        : current;
}

export async function submitHomeTask(
    userId: string,
    targetId: string | undefined,
    text: string,
    currentInboxId: () => string | undefined,
    stillWritable: (id: string | undefined) => boolean,
) {
    const resolved = targetId ?? currentInboxId() ?? (await fetchInboxNote())?.id ??
        currentInboxId();
    if (!stillWritable(resolved)) return null;
    // Only a confirmed absent inbox may use the server's create-and-add path.
    if (!resolved) return quickAddTask(userId, { text });
    return runDocumentWrite(userId, resolved, () =>
        quickAddTask(userId, { text, targetDocumentId: resolved })
    );
}
