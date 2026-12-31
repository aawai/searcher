import type { AttachmentInput, ChatStreamRequest } from "@shared/ai/types.ts";

// Keep attachment bytes by reference. Equal names and lengths do not identify a file.
export function previewFingerprint(request: ChatStreamRequest) {
    return JSON.stringify({
        ...request,
        previewId: undefined,
        requestKey: undefined,
        attachments: request.attachments?.map(({ data: _data, ...fields }) => fields),
    });
}

// Only authored inputs can retire a review without another check. Revisions,
// policy and recipient can all change on a different client or during a reload.
export function matchesDraft(previous: ChatStreamRequest, current: ChatStreamRequest) {
    if (previous.message !== current.message) return false;
    const inputs = ({ attachments, context }: ChatStreamRequest) => previewFingerprint({
        message: "", attachments, context: { ...context, expectedSpaceRevision: undefined },
    });
    return matchesInspection({ fingerprint: inputs(previous), attachments: previous.attachments }, current, inputs(current));
}

export function matchesInspection(
    inspection: { fingerprint: string; attachments?: AttachmentInput[] },
    request: ChatStreamRequest,
    fingerprint = previewFingerprint(request),
) {
    return inspection.fingerprint === fingerprint &&
        !inspection.attachments?.some((item, i) => item.data !== request.attachments?.[i]?.data);
}
