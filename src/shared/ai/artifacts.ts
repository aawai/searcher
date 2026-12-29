export function appendToNoteMarkdown(
    existingBody: string,
    addition: string,
): string {
    if (!existingBody.trim()) return addition.trim();
    if (!addition.trim()) return existingBody;
    return existingBody.trimEnd() + "\n\n---\n\n" + addition.trim();
}
export type ArtifactKind = "reference" | "answer" | "artifact" | "decision";
export interface ArtifactLink {
    id: string;
    kind: ArtifactKind;
    documentId: string;
    title: string;
    version: number;
    currentVersion: number;
    messageId: string | null;
    conversationId: string | null;
    conversationTitle: string | null;
    spaceId: string | null;
    createdAt: number;
}
export interface ArtifactWrite {
    source?: "ai" | "mixed";
    requestId: string;
    messageId: string;
    body: string;
    target:
        | {
              mode: "create";
              title: string;
              kind?: "snippet" | "doc";
              isHomeFixed?: boolean;
          }
        | {
              mode: "append" | "replace";
              documentId: string;
              expectedVersion: number;
          };
}
export interface ArtifactReceipt {
    receiptId: string;
    documentId: string;
    version: number;
}
export interface ArtifactUndo {
    receiptId: string;
    expectedVersion: number;
}
export interface ArtifactMark {
    documentId: string;
    expectedVersion: number;
    spaceId: string | null;
    kind: "artifact" | "decision";
}
