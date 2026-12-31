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

export function matchesInspection(
    inspection: { fingerprint: string; attachments?: AttachmentInput[] },
    request: ChatStreamRequest,
    fingerprint = previewFingerprint(request),
) {
    return inspection.fingerprint === fingerprint &&
        !inspection.attachments?.some((item, i) => item.data !== request.attachments?.[i]?.data);
}
