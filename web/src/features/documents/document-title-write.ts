import { ApiError, sessionConfirmGate } from "../../lib/api.ts";
import {
    captureDocumentWrite,
    READ_ONLY_MESSAGE,
    runDocumentWrite,
} from "./document-readonly.ts";

/** Capture before loading the version or setting up a password. Only a sent
 * mutation should keep the reader waiting when they enter read-only mode. */
export function prepareTitleWrite(
    session: { userId: string | null; isCurrent(): boolean },
    id: string,
) {
    const userId = session.userId;
    if (!userId || !session.isCurrent()) throw new ApiError(401, "未登录");
    const valid = captureDocumentWrite(userId, id);
    if (!valid()) throw new Error(READ_ONLY_MESSAGE);
    return async <T>(send: () => Promise<T>) => {
        while (sessionConfirmGate.isHeld()) {
            if (!(await sessionConfirmGate.wait()))
                throw new ApiError(401, "未登录");
        }
        if (!session.isCurrent()) throw new ApiError(401, "未登录");
        if (!valid()) throw new Error(READ_ONLY_MESSAGE);
        return runDocumentWrite(userId, id, send);
    };
}
