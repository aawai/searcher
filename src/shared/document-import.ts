export interface DocumentImportChoice {
    path: string;
    action: "skip" | "create" | "overwrite";
    targetId?: string;
}

export interface DocumentImportOptions {
    batchId: string;
    requestId?: string;
    previousPreviewId?: string;
    notebookId?: string | null;
    plain?: boolean;
    choices?: DocumentImportChoice[];
}

interface DocumentImportSnapshot {
    title: string | null;
    body: string;
    assets: { id: string; name: string; bytes: number }[];
}
export interface DocumentImportItem {
    path: string;
    title: string;
    emptyTitle?: boolean;
    directory: string;
    action: DocumentImportChoice["action"];
    targetId: string;
    conflicts: {
        id: string;
        title: string;
        version: number;
        sameBody: boolean;
    }[];
    conflictGroups?: number[];
    dependencies: string[];
    group: number;
    status: "ready" | "failed" | "skipped" | "success";
    message?: string;
    version?: number;
    attachments: number;
    review?: {
        before: DocumentImportSnapshot;
        after: DocumentImportSnapshot;
    };
}

export interface DocumentImportPreview {
    batchId: string;
    requestId?: string;
    previewId: string;
    executed?: boolean;
    notebookPath?: string;
    notebookId: string | null;
    manifest: "valid" | "absent" | "invalid" | "ignored";
    warnings: string[];
    conflictGroups?: DocumentImportItem["conflicts"][];
    items: DocumentImportItem[];
}

// Body groups precede title groups, so an overlapping candidate is
// reported once with the stronger match.
export function* importConflicts(
    preview: DocumentImportPreview,
    item: DocumentImportItem,
) {
    if (!item.conflictGroups) {
        yield* item.conflicts;
        return;
    }
    const seen = new Set<string>();
    for (const index of item.conflictGroups) {
        for (const match of preview.conflictGroups?.[index] ?? []) {
            if (seen.has(match.id)) continue;
            seen.add(match.id);
            yield match;
        }
    }
}
