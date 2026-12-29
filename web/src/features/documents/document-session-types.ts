import type {
    DocumentVersionDetail,
    DocumentCleanupPreview,
    DocumentRestorePreview,
} from "@shared/documents.ts";
import type { DocumentDto, DocumentVersionDto } from "@shared/documents.ts";
import type { DocumentEventSubscriptions } from "./document-event-subscriptions.ts";
import type { DocumentLruCache } from "./document-cache.ts";
import type { DocumentSelfEchoRegistry } from "./document-self-echo.ts";

import type {
    CreateDocumentInput,
    DocumentContentSource,
} from "@shared/documents.ts";
import type { mutateLocal } from "../../lib/local.ts";

export interface DocumentLocalDraft {
    reviewFingerprint?: string;
    draftId?: string;
    revision?: number;
    writer?: string;
    source?: DocumentContentSource;
    target?: DocumentSessionOptions["target"];
    operation?: {
        kind: "create" | "copy";
        receiptOnly?: boolean;
        revision: number;
        writer?: string;
        input: CreateDocumentInput & { requestId: string };
    };
    branches?: DocumentLocalDraft[];
    userId: string;
    documentId: string;
    title: string;
    body: string;
    version: number;
    updatedAt: number;
}
export type DocumentSaveStatus =
    | "saved"
    | "dirty"
    | "saving"
    | "error"
    | "conflict";
export interface DocumentSessionSnapshot {
    editorEpoch: number;
    revision: number;
    rejectedInput?: string;
    loading: boolean;
    accessSuspended?: boolean;
    restrictionPending?: boolean;
    error: string | null;
    document: DocumentDto | null;
    title: string;
    body: string;
    saveStatus: DocumentSaveStatus;
    conflict: DocumentDto | null;
    draft: DocumentLocalDraft | null;
    localDraftError: string | null;
}
export interface DocumentSession {
    reviewBasis(): Promise<string | undefined>;
    applyReviewed(basis: string | undefined, apply: () => boolean): boolean;
    getSnapshot(): DocumentSessionSnapshot;
    subscribe(listener: () => void): () => void;
    load(options?: { force?: boolean }): Promise<void>;
    receiveLockReceipt(doc: Pick<DocumentDto, "id" | "version" | "isLocked">): void;
    verifyPasswordGrant(authorize: () => Promise<unknown>): Promise<void>;
    waitForPasswordGrant(): Promise<boolean>;
    edit(change: {
        title?: string;
        body?: string;
        source?: DocumentContentSource;
    }): void;
    beforeEdit(change: { body: string }): boolean;
    clearRejectedInput(): void;
    prepareReadOnly(): Promise<boolean>;
    relockPending(lock: () => Promise<boolean>): Promise<boolean>;
    discardPrivateChanges(): void;
    retryDraftCleanup(): Promise<void>;
    toggleTask(
        index: number,
        checked: boolean,
        sourceBody?: string,
        expectedText?: string,
    ): boolean;
    setComposing(composing: boolean): void;
    save(origin?: "autosave" | "manual"): Promise<boolean>;
    updatePresentation(
        change: {
            isFavorite?: boolean;
            isHomeFixed?: boolean;
            kind?: "doc" | "snippet";
        },
    ): Promise<boolean>;
    applyDraft(): void;
    discardDraft(): Promise<void>;
    resolveConflict(choice: "server" | "local" | "new"): Promise<string | null>;
    listVersions(before?: number): Promise<DocumentVersionDto[]>;
    versionDetail(target: number): Promise<DocumentVersionDetail>;
    previewRestore(
        target: number,
        version: number,
    ): Promise<DocumentRestorePreview>;
    previewCleanup(
        target: number,
        version: number,
    ): Promise<DocumentCleanupPreview>;
    cleanupVersion(
        plan: DocumentCleanupPreview,
        revision: number,
    ): Promise<void>;
    restoreVersion(
        plan: DocumentRestorePreview,
        revision: number,
    ): Promise<boolean>;
    trash(): Promise<boolean>;
    destroy(): Promise<void>;
}
export interface DocumentSessionOptions {
    resumeDraft?: DocumentLocalDraft;
    userId: string;
    documentId?: string;
    target?: {
        notebookId: string | null;
        isHomeFixed: boolean;
        kind?: "doc" | "snippet";
    };
    onCreated?: (id: string) => void;
    onDocumentUpdated?: (document: DocumentDto) => void;
    takePendingTasks?: (
        documentId: string,
    ) =>
        | Promise<readonly PendingTaskToggle[]>
        | readonly PendingTaskToggle[];
    restorePendingTasks?: (
        documentId: string,
        toggles: readonly PendingTaskToggle[],
    ) => void;
    onTaskConflict?: (document: DocumentDto) => void;
    onSessionLocked?: (documentId: string) => void;
    request?: <T>(path: string, init?: RequestInit) => Promise<T>;
    events?: DocumentEventSubscriptions;
    cache?: DocumentLruCache;
    selfEcho?: DocumentSelfEchoRegistry;
    drafts?: {
        mutate: typeof mutateLocal<DocumentLocalDraft>;
        read(key: string): Promise<unknown>;
        write(key: string, value: DocumentLocalDraft): Promise<void>;
        delete(key: string): Promise<void>;
    };
}
export interface DocumentEditorDraftSync {
    document: DocumentDto;
    title: string | null;
    displayTitle: string;
    body: string;
    dirty: boolean;
}
export interface DocumentEditorTaskBridge {
    documentId: string;
    toggleTask(
        index: number,
        checked: boolean,
        sourceBody?: string,
    ): boolean;
}
export interface PendingTaskToggle {
    index: number;
    text: string;
    checked: boolean;
}
