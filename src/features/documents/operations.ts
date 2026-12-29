import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { SearchDatabase } from "../../db/database.ts";
import { documentOperations } from "../../db/schema.ts";
import type {
    DocumentOperationKind,
    DocumentOperationReceipt,
} from "../../shared/documents.ts";
import { DocumentValidationError } from "./errors.ts";

export type DocumentTx = Parameters<
    Parameters<SearchDatabase["transaction"]>[0]
>[0];

export class DocumentOperationConflictError extends Error {
    constructor() {
        super("本次请求与已提交的内容不一致，请核对原文档");
    }
}

// Object keys are not part of the intent; array order (including import mappings) is.
function orderedFields(_key: string, value: unknown): unknown {
    if (!value || typeof value !== "object" || Array.isArray(value))
        return value;
    const fields = value as Record<string, unknown>;
    return Object.fromEntries(
        Object.keys(fields)
            .sort()
            .map((key) => [key, fields[key]]),
    );
}

export function documentOperation(
    kind: DocumentOperationKind,
    requestId: string,
    rawInput: object,
): Operation {
    if (!/^[\w.-]{1,128}$/.test(requestId)) {
        throw new DocumentValidationError("请求标识无效");
    }
    const fingerprint = createHash("sha256")
        .update(JSON.stringify(rawInput, orderedFields))
        .digest("hex");
    return { kind, requestId, fingerprint };
}

interface Operation {
    kind: DocumentOperationKind;
    requestId: string;
    fingerprint: string;
}

export async function findDocumentReceipt(
    db: DocumentTx | SearchDatabase,
    userId: string,
    operation: Pick<Operation, "kind" | "requestId"> & { fingerprint?: string },
): Promise<DocumentOperationReceipt | null> {
    const { kind, requestId, fingerprint } = operation;
    const [row] = await db
        .select({
            documentId: documentOperations.documentId,
            version: documentOperations.version,
            fingerprint: documentOperations.fingerprint,
        })
        .from(documentOperations)
        .where(
            and(
                eq(documentOperations.userId, userId),
                eq(documentOperations.kind, kind),
                eq(documentOperations.requestId, requestId),
            ),
        )
        .limit(1);
    if (!row) return null;
    if (fingerprint !== undefined && row.fingerprint !== fingerprint) {
        throw new DocumentOperationConflictError();
    }
    return {
        kind,
        requestId,
        documentId: row.documentId,
        version: row.version,
    };
}

export async function recordDocumentReceipt(
    tx: DocumentTx,
    userId: string,
    operation: Operation,
    result: { id: string; version: number },
    now: number,
): Promise<DocumentOperationReceipt> {
    const receipt = {
        kind: operation.kind,
        requestId: operation.requestId,
        documentId: result.id,
        version: result.version,
    };
    await tx
        .insert(documentOperations)
        .values({
            ...receipt,
            userId,
            fingerprint: operation.fingerprint,
            createdAt: now,
        })
        .run();
    return receipt;
}
