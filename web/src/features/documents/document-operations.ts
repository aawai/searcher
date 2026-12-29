import type {
    CreateDocumentInput,
    DocumentDto,
    DocumentOperationKind,
    DocumentOperationReceipt,
    UpdateDocumentInput,
} from "@shared/documents.ts";
import { documentBodyIssue, documentJsonIssue } from "@shared/document-size.ts";
import { api, ApiError } from "../../lib/api.ts";

export type DocumentOperation =
    | {
          kind: "create" | "copy";
          input: CreateDocumentInput & { requestId: string };
      }
    | {
          kind: "update";
          documentId: string;
          input: UpdateDocumentInput & { requestId: string };
      };

export function readDocumentReceipt(
    userId: string,
    kind: DocumentOperationKind,
    requestId: string,
    request: typeof api = api,
): Promise<DocumentOperationReceipt | null> {
    return request<DocumentOperationReceipt | null>(
        `/api/document-operations/${kind}/${encodeURIComponent(requestId)}`,
        { cache: "no-store", expectedUserId: userId },
    );
}

/** Only a successful null lookup proves that the original request may be replayed. */
export async function submitDocumentOperation(
    userId: string,
    operation: DocumentOperation,
    reconcile = false,
    request: typeof api = api,
): Promise<DocumentDto> {
    const { kind, input } = operation;
    if (reconcile) {
        const receipt = await readDocumentReceipt(
            userId,
            kind,
            input.requestId,
            request,
        );
        if (receipt !== null) {
            if (
                operation.kind === "update" &&
                receipt.documentId !== operation.documentId
            ) {
                throw new ApiError(409, "请求目标已变化，请核对原文档");
            }
            const current = await request<DocumentDto>(
                `/api/documents/${encodeURIComponent(receipt.documentId)}`,
                { cache: "no-store", expectedUserId: userId },
            );
            if (current.locked) throw new ApiError(423, "文档已重新锁定");
            return { ...current, receipt };
        }
    }
    const body = JSON.stringify(input);
    const issue =
        documentBodyIssue(input.body ?? "") ?? documentJsonIssue(body);
    if (issue) throw new ApiError(413, issue);
    const update = operation.kind === "update";
    return await request<DocumentDto>(
        update
            ? `/api/documents/${encodeURIComponent(operation.documentId)}`
            : "/api/documents",
        {
            expectedUserId: userId,
            method: update ? "PATCH" : "POST",
            headers: { "Content-Type": "application/json" },
            body,
        },
    );
}
