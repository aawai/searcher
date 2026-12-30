import type {
    DocumentAutoLockPolicy,
    DocumentDto,
    DocumentLockStatusDto,
} from "@shared/documents.ts";
import { api, json } from "../../lib/api.ts";
import { registerDocumentSessionCache } from "./document-session-caches.ts";

export const DOCUMENT_LOCK_POLICY_OPTIONS: ReadonlyArray<{
    value: DocumentAutoLockPolicy;
    label: string;
}> = [
    { value: "idle_10m", label: "10 分钟无操作" },
    { value: "idle_5m", label: "5 分钟无操作" },
    { value: "idle_30m", label: "30 分钟无操作" },
    { value: "on_leave", label: "每次离开文档立即锁定" },
];

type StatusListener = (status: DocumentLockStatusDto) => void;

const statusListeners = new Set<StatusListener>();
let currentStatus: DocumentLockStatusDto | null = null;
let inflightStatus: Promise<DocumentLockStatusDto> | null = null;
let generation = 0;

function setStatus(next: DocumentLockStatusDto): DocumentLockStatusDto {
    currentStatus = next;
    for (const listener of statusListeners) {
        listener(next);
    }
    return next;
}

export function getCachedDocumentLockStatus(): DocumentLockStatusDto | null {
    return currentStatus;
}

export function subscribeDocumentLockStatus(
    listener: StatusListener,
): () => void {
    statusListeners.add(listener);
    if (currentStatus) listener(currentStatus);
    return () => {
        statusListeners.delete(listener);
    };
}

export function clearCachedDocumentLockStatus(): void {
    generation++;
    inflightStatus = null;
    currentStatus = null;
}

registerDocumentSessionCache("lock", clearCachedDocumentLockStatus);

export async function fetchDocumentLockStatus(
    options?: { force?: boolean },
): Promise<DocumentLockStatusDto> {
    if (!options?.force && inflightStatus) return await inflightStatus;
    const issued = generation;
    const req: Promise<DocumentLockStatusDto> = api<DocumentLockStatusDto>(
        "/api/documents/lock/status",
        { cache: "no-store" },
    )
        .then((next) => {
            if (generation === issued && inflightStatus === req)
                return setStatus(next);
            if (currentStatus) return currentStatus;
            throw new Error("私密授权状态已失效");
        })
        .finally(() => {
            if (inflightStatus === req) inflightStatus = null;
        });
    inflightStatus = req;
    return await req;
}

async function applyLockChange(
    request: Promise<DocumentLockStatusDto>,
): Promise<DocumentLockStatusDto> {
    const issued = ++generation;
    inflightStatus = null;
    const next = await request;
    if (issued !== generation) throw new Error("私密授权状态已失效");
    generation++;
    inflightStatus = null;
    return setStatus(next);
}

export async function setupDocumentLockPassword(input: {
    password: string;
    autoLockPolicy?: DocumentAutoLockPolicy;
    unlockSession?: boolean;
    documentId?: string;
}): Promise<DocumentLockStatusDto> {
    return applyLockChange(
        api<DocumentLockStatusDto>(
            "/api/documents/lock/setup",
            json("POST", input),
        ),
    );
}

export async function changeDocumentLockPassword(input: {
    currentPassword: string;
    newPassword: string;
}): Promise<DocumentLockStatusDto> {
    return applyLockChange(
        api<DocumentLockStatusDto>(
            "/api/documents/lock/password",
            json("PUT", input),
        ),
    );
}

export async function resetDocumentLockPassword(input: {
    accountPassword: string;
    newPassword: string;
}): Promise<DocumentLockStatusDto> {
    return applyLockChange(
        api<DocumentLockStatusDto>(
            "/api/documents/lock/password",
            json("PUT", input),
        ),
    );
}

export async function updateDocumentLockPolicy(
    autoLockPolicy: DocumentAutoLockPolicy,
): Promise<DocumentLockStatusDto> {
    return applyLockChange(
        api<DocumentLockStatusDto>(
            "/api/documents/lock/policy",
            json("PATCH", { autoLockPolicy }),
        ),
    );
}

export async function unlockDocumentLockSession(input: {
    password: string;
    documentId?: string;
}): Promise<DocumentLockStatusDto> {
    return applyLockChange(
        api<DocumentLockStatusDto>(
            "/api/documents/lock/unlock",
            json("POST", input),
        ),
    );
}

export async function relockDocumentLockSession(): Promise<
    DocumentLockStatusDto
> {
    return applyLockChange(
        api<DocumentLockStatusDto>("/api/documents/lock/relock", {
            method: "POST",
        }),
    );
}

export function relockDocumentLockKeepalive(): void {
    generation++;
    inflightStatus = null;
    try {
        void fetch("/api/documents/lock/relock", {
            method: "POST",
            credentials: "same-origin",
            keepalive: true,
        });
    } catch {
        // Ignore teardown network failures on pagehide.
    }
    if (currentStatus) {
        setStatus({
            ...currentStatus,
            unlocked: false,
            expiresAt: null,
            unlockedDocumentId: null,
        });
    }
}

export async function lockDocument(
    documentId: string,
    input: { password?: string; title?: string | null; version?: number } = {},
): Promise<DocumentDto> {
    return await api<DocumentDto>(
        `/api/documents/${encodeURIComponent(documentId)}/lock`,
        json("POST", input),
    );
}

export async function unlockDocumentPermanently(
    documentId: string,
    input: { password?: string } = {},
): Promise<DocumentDto> {
    return await api<DocumentDto>(
        `/api/documents/${encodeURIComponent(documentId)}/lock`,
        json("DELETE", input),
    );
}
