import type { ContextSelection } from "@shared/ai/context.ts";
import { createRandomId } from "../../lib/random-id.ts";
import type { ConversationFullData } from "../ask/types.ts";
import type { ImageDraft } from "../ask/image-ui.ts";
import type { WorkbenchDraft } from "../omnibox/workbench.ts";

export interface NewDraft extends WorkbenchDraft {
    selection?: ContextSelection;
    autoSend?: boolean;
    imageRecovery?: { draft: ImageDraft; reason: string };
    temporary?: boolean;
}

type Transfer =
    | { kind: "answer"; conversation: ConversationFullData }
    | { kind: "draft"; draft: NewDraft };

export interface InlineAnswerLiveEvent {
    conversation: ConversationFullData;
    isStreaming: boolean;
    stop?: () => void;
}

type Listener = (event: InlineAnswerLiveEvent) => void;

/** One instance per login, not per user ID. History only carries a one-use ticket. */
export class AiHandoff {
    readonly owner: string;
    #disposed = false;
    #pending: { ticket: string; value: Transfer } | null = null;
    #streams = new Map<string, InlineAnswerLiveEvent>();
    #listeners = new Map<string, Set<Listener>>();

    constructor(owner: string) {
        this.owner = owner;
    }

    #offer(value: Transfer) {
        if (this.#disposed) return null;
        const ticket = createRandomId();
        this.#pending = { ticket, value };
        return { aiTicket: ticket };
    }

    #lookup(state: unknown) {
        if (
            !this.#pending ||
            !state ||
            typeof state !== "object" ||
            !("aiTicket" in state)
        )
            return null;
        return state.aiTicket === this.#pending.ticket
            ? this.#pending.value
            : null;
    }

    offerAnswer(conversation: ConversationFullData) {
        if (conversation.conversation.userId !== this.owner) return null;
        return this.#offer({ kind: "answer", conversation });
    }

    // Render can be retried. Consume the matched ticket only after React commits.
    peekAnswer(routeId: string | undefined, state: unknown) {
        const value = this.#lookup(state);
        return value?.kind === "answer" &&
            value.conversation.conversation.id === routeId
            ? value.conversation
            : null;
    }

    releaseAnswer(state: unknown) {
        if (this.#lookup(state)?.kind === "answer") this.#pending = null;
    }

    offerDraft(draft: NewDraft) {
        return this.#offer({ kind: "draft", draft });
    }

    takeDraft(state: unknown) {
        const value = this.#lookup(state);
        if (value?.kind !== "draft") return null;
        this.#pending = null;
        return value.draft;
    }

    publish(event: InlineAnswerLiveEvent) {
        const { id, userId } = event.conversation.conversation;
        if (this.#disposed || userId !== this.owner) return;
        if (event.isStreaming) this.#streams.set(id, event);
        else this.#streams.delete(id);
        this.#listeners.get(id)?.forEach((listener) => listener(event));
    }

    getLive(id: string) {
        return this.#streams.get(id) ?? null;
    }

    clearLive(id: string) {
        this.#streams.delete(id);
    }

    subscribe(id: string, listener: Listener) {
        if (this.#disposed) return () => {};
        let listeners = this.#listeners.get(id);
        if (!listeners) {
            listeners = new Set();
            this.#listeners.set(id, listeners);
        }
        listeners.add(listener);
        const active = this.getLive(id);
        if (active) listener(active);
        return () => {
            listeners.delete(listener);
            if (!listeners.size && this.#listeners.get(id) === listeners)
                this.#listeners.delete(id);
        };
    }

    dispose() {
        this.#disposed = true;
        this.#pending = null;
        this.#listeners.clear();
        for (const stream of this.#streams.values()) stream.stop?.();
        this.#streams.clear();
    }
}
