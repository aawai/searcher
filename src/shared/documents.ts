export const DOCUMENT_TITLE_MAX_LENGTH = 200;
export const DOCUMENT_BODY_MAX_LENGTH = 1_000_000;
export const DOCUMENT_JSON_MAX_BYTES = 8 * 1024 * 1024;
export const DOCUMENT_ASSET_MAX_BYTES = 10 * 1024 * 1024;
export const DOCUMENT_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
export const DOCUMENT_MAX_ASSETS_PER_DOC = 50;
export const DOCUMENT_USER_ASSETS_QUOTA_BYTES = 1024 * 1024 * 1024;
export const DOCUMENT_PAGE_DEFAULT_LIMIT = 50;
export const DOCUMENT_PAGE_MAX_LIMIT = 100;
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
export interface DocumentSummaryDto {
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
    notebookName?: string;
    isFavorite: boolean;
    isHomeFixed: boolean;
    homeSortOrder: number;
    isLocked?: boolean;
    locked?: boolean;
    createdAt: number;
    updatedAt: number;
}
export interface DocumentDto extends DocumentSummaryDto {
    body: string;
    version: number;
}
export type DocumentLastOpenedDto = { id: string } | null;
export interface PositionDocumentInput {
    notebookId: string | null;
    beforeId?: string;
    afterId?: string;
}
export interface DocumentPageDto {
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
    title?: string | null;
    body?: string;
    kind?: MutableDocumentKind;
    notebookId?: string | null;
    isHomeFixed?: boolean;
    homeSortOrder?: number;
    isFavorite?: boolean;
}
export interface UpdateDocumentInput {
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
export interface DocumentVersionDto {
    id: string;
    documentId: string;
    version: number;
    title: string | null;
    body: string;
    reason: DocumentVersionReason;
    createdAt: number;
}
export interface DocumentNotebookDto {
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
