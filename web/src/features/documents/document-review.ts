import type { DocumentSession } from "./document-session-types.ts";

export interface DocumentReview {
    valid(): boolean;
    accept(apply: () => boolean): Promise<boolean>;
}

export async function prepareDocumentReview(
    session: DocumentSession,
): Promise<DocumentReview> {
    const { document, revision, editorEpoch } = session.getSnapshot();
    const id = document?.id;
    const version = document?.version;
    const valid = () => {
        const now = session.getSnapshot();
        return (
            now.document?.id === id &&
            now.document?.version === version &&
            now.revision === revision &&
            now.editorEpoch === editorEpoch &&
            !now.loading &&
            !now.document?.locked &&
            !now.draft &&
            !now.conflict &&
            now.saveStatus !== "saving"
        );
    };
    const basis = await session.reviewBasis();
    return {
        valid,
        async accept(apply) {
            if (!valid() || (await session.reviewBasis()) !== basis || !valid())
                return false;
            return session.applyReviewed(basis, apply);
        },
    };
}
