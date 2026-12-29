export const DOCUMENT_TITLE_MAX_LENGTH = 200;
export const DOCUMENT_BODY_MAX_LENGTH = 1_000_000;
export const DOCUMENT_JSON_MAX_BYTES = 8 * 1024 * 1024;
export const DOCUMENT_ASSET_MAX_BYTES = 10 * 1024 * 1024;
export const DOCUMENT_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
export const DOCUMENT_MAX_ASSETS_PER_DOC = 50;
export const DOCUMENT_USER_ASSETS_QUOTA_BYTES = 1024 * 1024 * 1024;
export const DOCUMENT_PAGE_DEFAULT_LIMIT = 50;
export const DOCUMENT_PAGE_MAX_LIMIT = 100;
export const DOCUMENT_MOVE_MAX_ITEMS = 100;
export const DOCUMENT_SNAPSHOT_INTERVAL_MS = 10 * 60 * 1000;
export const DOCUMENT_SNAPSHOT_RETENTION = 100;
export const DOCUMENT_LOCK_PASSWORD_MIN_LENGTH = 6;
export const DOCUMENT_LOCK_PASSWORD_MAX_LENGTH = 128;
export const DOCUMENT_LOCK_POLICIES = [
    "on_leave",
    "idle_5m",
    "idle_10m",
    "idle_30m",
] as const;
export type DocumentAutoLockPolicy = (typeof DOCUMENT_LOCK_POLICIES)[number];
export const DEFAULT_DOCUMENT_AUTO_LOCK_POLICY: DocumentAutoLockPolicy =
    "idle_10m";
export const LOCKED_DOCUMENT_FALLBACK_TITLE = "无标题文档";

export interface DocumentLockStatusDto {
    hasPassword: boolean;
    autoLockPolicy: DocumentAutoLockPolicy;
    unlocked: boolean;
    expiresAt: number | null;
    unlockedDocumentId: string | null;
    encryptionAvailable: boolean;
}

export interface DocumentLockUpdatedEvent {
    documentId?: string;
    type: "relocked" | "policy_changed";
    updatedAt: number;
}

export interface UpdateHomeOrderInput {
    ids: string[];
}
export interface HomeOrderDto {
    items: Array<{ id: string; homeSortOrder: number }>;
}
export interface DocumentUpdatedEvent {
    positionRevision?: number;
    restricted?: boolean;
    documentId: string;
    version: number;
    updatedAt: number;
}

export type DocumentKind = "doc" | "inbox" | "snippet";
export type MutableDocumentKind = "doc" | "snippet";

export type DocumentScope =
    | {
        readonly type:
            | "all"
            | "recent"
            | "favorite"
            | "home"
            | "uncategorized"
            | "tasks";
    }
    | { readonly type: "snippets"; readonly lang?: string }
    | { readonly type: "notebook"; readonly notebookId: string }
    | { readonly type: "tag"; readonly tag: string };
export interface DocumentTagCountDto {
    tag: string;
    count: number;
}
export interface DocumentTagsDto {
    items: DocumentTagCountDto[];
}
export interface DocumentLinkItemDto {
    id: string;
    displayTitle: string;
    snippet: string;
    updatedAt: number;
}
export interface DocumentBacklinksDto {
    tags: string[];
    outlinks: DocumentLinkItemDto[];
    backlinks: DocumentLinkItemDto[];
}
export interface DocumentSearchFilters {
    notebookId?: string;
    descendants?: boolean;
    favorite?: boolean;
    tag?: string;
    scope?: "all" | "tasks" | "snippets" | "recent";
    sort?: "relevance" | "updated";
}
export interface DocumentSearchMatch {
    version: number;
    title: boolean;
    bodyTerms: string[];
    excerpts: string[];
}
export interface DocumentSummaryDto {
    version?: number;
    match?: DocumentSearchMatch;
    id: string;
    title: string | null;
    displayTitle: string;
    snippet: string;
    kind: DocumentKind;
    openTaskCount: number;
    totalTaskCount: number;
    primaryCommand: string | null;
    primaryCommandLang: string | null;
    notebookId: string | null;
    positionRevision: number;
    notebookName?: string;
    isFavorite: boolean;
    isHomeFixed: boolean;
    homeSortOrder: number;
    isLocked?: boolean;
    locked?: boolean;
    createdAt: number;
    updatedAt: number;
}
export const DOCUMENT_OPERATION_KINDS = [
    "create",
    "copy",
    "update",
    "import",
] as const;
export type DocumentOperationKind = (typeof DOCUMENT_OPERATION_KINDS)[number];
export type DocumentOperationReceipt = {
    requestId: string;
    kind: DocumentOperationKind;
    documentId: string;
    version: number;
};
export type DocumentContentSource = "manual" | "ai" | "mixed";
export interface DocumentDto extends DocumentSummaryDto {
    receipt?: DocumentOperationReceipt;
    body: string;
    version: number;
}
export type DocumentLastOpenedDto = { id: string } | null;
export type NotebookPath = { id: string; hierarchyRevision: number }[];

export interface DocumentPosition {
    notebookId: string | null;
    positionRevision: number;
    path: NotebookPath;
}

export interface PositionDocumentInput {
    source: DocumentPosition;
    notebookId: string | null;
    targetPath: NotebookPath;
    beforeId?: string;
    afterId?: string;
    anchorRevision?: number;
}

export interface MoveDocumentsInput {
    items: { id: string; source: DocumentPosition }[];
    notebookId: string | null;
    targetPath: NotebookPath;
}

export type DocumentMoveResult =
    | { id: string; status: "moved"; positionRevision: number }
    | { id: string; status: "skipped" | "failed"; message: string };

export function getNotebookPath(
    notebooks: readonly DocumentNotebookDto[],
    notebookId: string | null,
): NotebookPath {
    const path: NotebookPath = [];
    while (notebookId !== null) {
        const node = notebooks.find((item) => item.id === notebookId);
        if (!node || path.length >= 2)
            throw new Error("文件夹已变化，请刷新后重试");
        path.unshift({
            id: node.id,
            hierarchyRevision: node.hierarchyRevision,
        });
        notebookId = node.parentId;
    }
    return path;
}

export function getDocumentPosition(
    doc: DocumentSummaryDto,
    notebooks: readonly DocumentNotebookDto[],
): DocumentPosition {
    return {
        notebookId: doc.notebookId,
        positionRevision: doc.positionRevision,
        path: getNotebookPath(notebooks, doc.notebookId),
    };
}
export interface DocumentPageDto {
    /** Filtered document count on the first search page. */
    total?: number;
    items: DocumentSummaryDto[];
    nextCursor: string | null;
}
export interface DocumentWithBodyPageDto {
    items: DocumentDto[];
    nextCursor: string | null;
}
export interface DocumentListInput {
    scope?: DocumentScope;
    limit?: number;
    cursor?: string;
    includeBody?: boolean;
}
export interface CreateDocumentInput {
    requestId?: string;
    copyFromId?: string;
    source?: DocumentContentSource;
    title?: string | null;
    body?: string;
    kind?: MutableDocumentKind;
    notebookId?: string | null;
    isHomeFixed?: boolean;
    homeSortOrder?: number;
    isFavorite?: boolean;
}
export interface UpdateDocumentInput {
    reviewFingerprint?: string;
    position?: DocumentPosition;
    requestId?: string;
    source?: DocumentContentSource;
    version: number;
    title?: string | null;
    body?: string;
    kind?: MutableDocumentKind;
    isFavorite?: boolean;
    isHomeFixed?: boolean;
    homeSortOrder?: number;
    origin?: "autosave" | "manual" | "conflict_resolution" | "restore";
}
export interface QuickAddTaskInput {
    text: string;
    targetDocumentId?: string;
}
export interface QuickAddTaskResultDto {
    document: DocumentDto;
}
export interface DocumentTasksOverviewDto {
    inbox: DocumentDto | null;
    items: DocumentDto[];
}
export interface DocumentTasksSummaryDto {
    inboxId: string | null;
    inboxTitle: string | null;
    inboxOpenCount: number;
    totalOpenCount: number;
}
export interface DocumentSnippetLangCountDto {
    lang: string;
    count: number;
}
export interface DocumentSnippetLangsDto {
    items: DocumentSnippetLangCountDto[];
}
export type DocumentVersionReason =
    | "snapshot"
    | "manual"
    | "conflict_resolution"
    | "restore"
    | "system";
export const DOCUMENT_VERSION_PAGE_SIZE = 50;
export interface DocumentVersionDto {
    id: string;
    documentId: string;
    version: number;
    reason: DocumentVersionReason;
    source: DocumentContentSource | null;
    protected: boolean;
    createdAt: number;
}
export interface DocumentVersionDetail extends DocumentVersionDto {
    title: string | null;
    body: string;
}
export interface DocumentRestorePreview {
    documentId: string;
    version: number;
    targetVersion: number;
    fingerprint: string;
    missing: string[];
    overLimit: boolean;
}
export interface DocumentCleanupPreview {
    documentId: string;
    version: number;
    targetVersion: number;
    fingerprint: string;
    protected: boolean;
    historyBytes: number;
    releaseBytes: number;
    files: { assetId: string; originalName: string; byteSize: number }[];
}
export interface DocumentNotebookDto {
    hierarchyRevision: number;
    id: string;
    parentId: string | null;
    name: string;
    sortOrder: number;
    createdAt: number;
    updatedAt: number;
}
export interface DocumentSettingsDto {
    paperSize: "a4" | "letter";
    orientation: "portrait" | "landscape";
    marginTopMm: number;
    marginRightMm: number;
    marginBottomMm: number;
    marginLeftMm: number;
    updatedAt: number;
}
export type UpdateDocumentSettingsInput = Omit<
    DocumentSettingsDto,
    "updatedAt"
>;
export type DocumentAssetKind = "image" | "file";
export interface DocumentAssetDto {
    assetId: string;
    documentId: string;
    kind: DocumentAssetKind;
    mimeType: string;
    byteSize: number;
    sha256: string;
    originalName: string;
    referencedInBody?: boolean;
    createdAt: number;
}
export interface DocumentAssetListDto {
    items: DocumentAssetDto[];
}
