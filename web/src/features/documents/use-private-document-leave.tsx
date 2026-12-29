import {
    useCallback,
    useContext,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import type { DocumentLockStatusDto } from "@shared/documents.ts";
import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../../components/ui/alert-dialog.tsx";
import { Button } from "../../components/ui/button.tsx";
import { StatusBanner } from "../../components/searcher/semantic.tsx";
import { createDeferred } from "../../lib/deferred.ts";
import { useWindowManager } from "../windowing/window-context.tsx";
import { WorkspaceActivity } from "../workspace/WorkspaceActivity.ts";
import type { DocumentEventSubscriptions } from "./document-event-subscriptions.ts";
import {
    fetchDocumentLockStatus,
    getCachedDocumentLockStatus,
    relockDocumentLockKeepalive,
    relockDocumentLockSession,
    subscribeDocumentLockStatus,
} from "./document-lock-api.ts";
import type { DocumentSession } from "./document-session-types.ts";

export interface PrivateDocumentLeave {
    id: string;
    leave(): Promise<boolean>;
}
export type RegisterPrivateLeave = (guard: PrivateDocumentLeave | null) => void;

type Choice = "stay" | "discard" | "retry";

/** The guard owns no copy of the plaintext. Revocation invalidates even an open confirmation. */
export function usePrivateDocumentLeave({
    session,
    unlockedId: loadedId,
    restrictedId,
    register,
    events,
    purge,
}: {
    session: DocumentSession;
    unlockedId: string | null;
    restrictedId?: string | null;
    register?: RegisterPrivateLeave;
    events?: DocumentEventSubscriptions;
    purge: () => void;
}) {
    const unlockedId = loadedId ?? restrictedId;
    const active = useContext(WorkspaceActivity);
    const manager = useWindowManager();
    const activateNotes = manager?.activate;
    const pending = useRef(false);
    const question = useRef<((choice: Choice) => void) | null>(null);
    const [asking, setAsking] = useState(false);
    const [relocking, setRelocking] = useState(false);
    const [lockFailed, setLockFailed] = useState(false);
    const [status, setStatus] = useState<DocumentLockStatusDto | null>(null);

    const answer = useCallback((choice: Choice) => {
        const resolve = question.current;
        question.current = null;
        setAsking(false);
        resolve?.(choice);
    }, []);
    const revoke = useCallback(() => {
        answer("stay");
        const { document: doc, conflict } = session.getSnapshot();
        if ((!doc?.isLocked && !conflict?.isLocked) || doc?.locked) return;
        session.discardPrivateChanges();
        purge();
    }, [session, answer, purge]);
    const lockServer = useCallback(async () => {
        try {
            await relockDocumentLockSession();
            setLockFailed(false);
            return true;
        } catch {
            setLockFailed(true);
            return false;
        }
    }, []);
    const request = useCallback(
        async (manual: boolean) => {
            if (pending.current || !unlockedId) return false;
            pending.current = true;
            setRelocking(true);
            try {
                if (!await session.waitForPasswordGrant()) return false;
                if (session.getSnapshot().restrictionPending) {
                    // The lock mutation grants access before the editor GET (and
                    // possibly before its POST receipt). Never wait on that GET.
                    let grant: DocumentLockStatusDto;
                    try {
                        grant = await fetchDocumentLockStatus({ force: true });
                    } catch {
                        setLockFailed(true);
                        return false;
                    }
                    if (session.getSnapshot().restrictionPending) {
                        const onLeave = grant.autoLockPolicy === "on_leave";
                        if (!grant.unlocked || (onLeave && grant.unlockedDocumentId !== unlockedId)) {
                            setLockFailed(false);
                            session.discardPrivateChanges();
                            return true;
                        }
                        if (!manual && !onLeave) {
                            setLockFailed(false);
                            return true;
                        }
                        return await session.relockPending(lockServer);
                    }
                    const doc = session.getSnapshot().document;
                    if (!doc?.isLocked || doc.locked) return true;
                }
                if (session.getSnapshot().document?.locked) return true;
                let discard = false;
                for (;;) {
                    const ready = await session.prepareReadOnly();
                    const current = session.getSnapshot().document;
                    if (!current || current.id !== unlockedId || current.locked)
                        return false;
                    if (!current.isLocked && !session.getSnapshot().conflict?.isLocked) return ready;
                    if (ready) break;
                    const { promise, resolve } = createDeferred<Choice>();
                    question.current = resolve;
                    activateNotes?.("notes");
                    setAsking(true);
                    const choice = await promise;
                    if (choice === "stay") return false;
                    if (choice === "discard") {
                        discard = true;
                        break;
                    }
                }
                const grant = getCachedDocumentLockStatus();
                const mustLock =
                    manual || !grant || grant.autoLockPolicy === "on_leave";
                if (mustLock) return await session.relockPending(lockServer);
                if (discard) revoke();
                return true;
            } finally {
                pending.current = false;
                setRelocking(false);
            }
        },
        [session, unlockedId, activateNotes, revoke, lockServer],
    );

    useLayoutEffect(() => {
        if (!unlockedId) return;
        const leave = () => request(false);
        register?.({ id: unlockedId, leave });
        const forget = events?.registerPrivateLeave?.(unlockedId, leave);
        return () => {
            forget?.();
            register?.(null);
        };
    }, [unlockedId, register, request, events]);
    useEffect(() => {
        if (!unlockedId) return;
        if (restrictedId) {
            // There is no plaintext to guard yet. A status read here could
            // supersede the fresh grant check made by a simultaneous close.
            const hide = () => {
                if (getCachedDocumentLockStatus()?.autoLockPolicy === "on_leave")
                    relockDocumentLockKeepalive();
            };
            window.addEventListener("pagehide", hide);
            return () => window.removeEventListener("pagehide", hide);
        }
        let disposed = false;
        const valid = (grant: DocumentLockStatusDto | null) =>
            Boolean(
                grant?.unlocked &&
                grant.expiresAt &&
                grant.expiresAt > Date.now() &&
                (grant.autoLockPolicy !== "on_leave" ||
                    grant.unlockedDocumentId === unlockedId),
            );
        // The synchronous subscription replay may predate the GET that opened this editor.
        let replay = true;
        const forget = subscribeDocumentLockStatus((grant) => {
            if (valid(grant)) setStatus(grant);
            else if (!replay) revoke();
        });
        replay = false;
        const unsubscribe = events?.subscribeLock(({ documentId }) => {
            if (!documentId || documentId === unlockedId) revoke();
        });
        void fetchDocumentLockStatus({ force: true }).catch(() => {
            // Offline only the last verified grant for this document is usable.
            if (!disposed && !valid(getCachedDocumentLockStatus())) revoke();
        });
        function pageHide() {
            if (getCachedDocumentLockStatus()?.autoLockPolicy === "on_leave") {
                relockDocumentLockKeepalive();
            }
            revoke();
        }
        window.addEventListener("pagehide", pageHide);
        window.addEventListener("searcher:auth-expired", revoke);
        return () => {
            disposed = true;
            forget();
            unsubscribe?.();
            window.removeEventListener("pagehide", pageHide);
            window.removeEventListener("searcher:auth-expired", revoke);
            answer("stay");
        };
    }, [unlockedId, restrictedId, events, session, answer, revoke]);
    useEffect(() => {
        if (
            !unlockedId ||
            !status?.expiresAt ||
            (status.unlockedDocumentId &&
                status.unlockedDocumentId !== unlockedId)
        )
            return;
        // Refresh shortly before expiry to observe a server-side extension from a real edit.
        // An offline tab must redact at the last verified deadline, not wait for network I/O.
        const remaining = status.expiresAt - Date.now();
        const timer = window.setTimeout(revoke, Math.max(0, remaining));
        if (remaining <= 1500) return () => window.clearTimeout(timer);
        const refresh = window.setTimeout(() => {
            void fetchDocumentLockStatus({ force: true }).catch(() => {
                /* the verified deadline still applies */
            });
        }, remaining - 1000);
        return () => {
            window.clearTimeout(timer);
            window.clearTimeout(refresh);
        };
    }, [unlockedId, status?.expiresAt, status?.unlockedDocumentId, revoke]);
    useEffect(() => {
        if (!active && unlockedId && (restrictedId || status?.autoLockPolicy === "on_leave"))
            void request(false);
    }, [active, unlockedId, restrictedId, status?.autoLockPolicy, request]);

    return {
        relocking,
        relock: () => request(true),
        lockError: lockFailed && (
            <StatusBanner tone="error" density="compact">
                尚未确认服务器重新锁定。
                <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    data-doc-action="retry-lock"
                    disabled={relocking}
                    onClick={() => void (unlockedId ? request(true) : lockServer())}
                >
                    重试锁定
                </Button>
            </StatusBanner>
        ),
        confirmation: asking && (
            <AlertDialog
                scope="viewport"
                open
                onOpenChange={(open) => {
                    if (!open) answer("stay");
                }}
            >
                <AlertDialogContent data-document-private-guard>
                    <AlertDialogHeader>
                        <AlertDialogTitle>私密文档尚未保存</AlertDialogTitle>
                        <AlertDialogDescription>
                            修改不会保存在本机。放弃修改、授权到期或关闭浏览器后，未同步的内容将无法找回。
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel
                            data-private-leave="stay"
                            onClick={() => answer("stay")}
                        >
                            继续编辑
                        </AlertDialogCancel>
                        <Button
                            type="button"
                            variant="destructive"
                            data-private-leave="discard"
                            data-agent-confirm="放弃私密文档未同步的修改"
                            onClick={() => answer("discard")}
                        >
                            放弃修改
                        </Button>
                        <Button
                            type="button"
                            data-private-leave="retry"
                            onClick={() => answer("retry")}
                        >
                            重试保存
                        </Button>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        ),
    };
}
