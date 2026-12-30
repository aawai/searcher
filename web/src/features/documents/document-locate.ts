import { useContext, useLayoutEffect, useSyncExternalStore } from "react";
import { DocumentVisit } from "./document-navigation.tsx";
import type { DocumentSummaryDto } from "@shared/documents.ts";
import { createRandomId } from "@/lib/random-id.ts";

export interface DocumentLocate {
    query: string;
    version?: number;
    canReturn?: boolean;
    nonce: string;
    origin: "home" | "palette" | "sidebar";
    titleOnly?: boolean;
    bodyTerms?: string[];
}

interface Pending {
    userId: string;
    documentId: string;
    location: DocumentLocate;
    restore?: () => void;
}

let pending: Pending | null = null;
// Visits are window-local. Dropping a forward branch releases its callbacks.
const byUser = new Map<string, WeakMap<object, Pending>>();
let active: { visit: object; intent: Pending } | null = null;
const subscribers = new Set<() => void>();
function subscribe(notify: () => void) {
    subscribers.add(notify);
    return () => {
        subscribers.delete(notify);
    };
}
function publish(value: Pending | null) {
    pending = value;
    for (const notify of subscribers) notify();
}
function current(userId: string, documentId: string) {
    if (pending?.userId === userId && pending.documentId === documentId)
        return pending;
    return active?.intent.userId === userId &&
        active.intent.documentId === documentId
        ? active.intent
        : null;
}
export function useDocumentLocate(
    userId: string,
    documentId: string,
): DocumentLocate | null {
    const visit = useContext(DocumentVisit);
    const intent = useSyncExternalStore(subscribe, () => {
        if (pending?.userId === userId && pending.documentId === documentId)
            return pending;
        return visit?.id === documentId
            ? (byUser.get(userId)?.get(visit) ?? null)
            : null;
    });
    useLayoutEffect(() => {
        if (!intent || visit?.id !== documentId) return;
        let visits = byUser.get(userId);
        if (!visits) byUser.set(userId, (visits = new WeakMap()));
        visits.set(visit, intent);
        active = { visit, intent };
        if (pending === intent) publish(null);
        return () => {
            if (active?.intent === intent) active = null;
        };
    }, [userId, documentId, visit, intent]);
    return intent?.location ?? null;
}
export function requestDocumentLocate(
    userId: string,
    documentId: string,
    location: DocumentLocate,
    restore?: () => void,
) {
    publish({ userId, documentId, location: { ...location, canReturn: !!restore }, restore });
}
export function discardDocumentHit(userId: string, documentId: string, nonce: string) {
    const intent = current(userId, documentId);
    if (!intent || intent.location.nonce !== nonce) return;
    if (!intent.restore) return clearDocumentLocate(userId, documentId, nonce);
    const { origin, query, version, titleOnly, bodyTerms } = intent.location;
    if (version === undefined && titleOnly === undefined && !bodyTerms) return;
    const safe = { ...intent, location: { origin, query, nonce, canReturn: true } };
    if (active?.intent === intent) {
        byUser.get(userId)?.set(active.visit, safe);
        active.intent = safe;
    }
    publish(pending === intent ? safe : pending);
}
export function clearDocumentLocate(
    userId: string,
    documentId: string,
    nonce?: string,
) {
    const intent = current(userId, documentId);
    if (!intent || (nonce && intent.location.nonce !== nonce)) return;
    if (active?.intent === intent) {
        byUser.get(userId)?.delete(active.visit);
        active = null;
    }
    publish(pending === intent ? null : pending);
}
export function clearUserLocate(userId: string) {
    byUser.delete(userId);
    if (active?.intent.userId === userId) active = null;
    publish(pending?.userId === userId ? null : pending);
}
export function returnFromDocumentLocate(userId: string, documentId: string) {
    const intent = current(userId, documentId);
    if (!intent) return;
    clearDocumentLocate(userId, documentId, intent.location.nonce);
    intent.restore?.();
}

/** Only the query and match metadata survive the jump, never a result body or a URL. */
export function locateSearchResult(
    userId: string,
    item: DocumentSummaryDto,
    query: string,
    origin: DocumentLocate["origin"],
    restore: () => void,
) {
    if (!item.match) return;
    const nonce = createRandomId();
    requestDocumentLocate(
        userId,
        item.id,
        {
            nonce,
            query,
            origin,
            version: item.match.version,
            bodyTerms: item.match.bodyTerms,
            titleOnly: !item.match.bodyTerms.length,
        },
        restore,
    );
    return nonce;
}

export function searchContext(item: DocumentSummaryDto) {
    if (!item.match) return item.snippet;
    if (!item.match.bodyTerms.length) return "仅标题匹配";
    return (
        (item.match.title ? "标题和正文 · " : "") +
        item.match.excerpts.join(" · ")
    );
}
