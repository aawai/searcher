import type {
    Attachment,
    AttachmentAdapter,
    CompleteAttachment,
    PendingAttachment,
} from "@assistant-ui/react";
import {
    processFileToAttachment,
    validateAttachmentFile,
} from "./attachment-utils.ts";
import { createRandomId } from "../../lib/random-id.ts";

export interface PendingAttachmentProcessing {
    id: string;
    name: string;
}

export class SearcherAttachmentAdapter implements AttachmentAdapter {
    private currentCount = 0;
    private generation = 0;
    private supportsVision = true;
    private activeIds = new Set<string>();
    private onProcessingStart?: (item: PendingAttachmentProcessing) => void;
    private onProcessingEnd?: (id: string) => void;
    public accept = "*";

    private readonly errors = new Map<string, { message: string }>();

    constructor(private readonly onError?: (message: string | null) => void) {}

    private reportError(name: string, reason: string) {
        const message = name && !reason.includes(name) ? `${name}：${reason}` : reason;
        this.errors.set(name, { message });
        this.publishErrors();
    }

    private publishErrors() {
        this.onError?.(Array.from(this.errors.values(), (error) => error.message).join("；") || null);
    }

    public clearErrors() {
        if (!this.errors.size) return;
        this.errors.clear();
        this.onError?.(null);
    }

    public setOnProcessingCallbacks(
        onStart?: (item: PendingAttachmentProcessing) => void,
        onEnd?: (id: string) => void,
    ) {
        this.onProcessingStart = onStart;
        this.onProcessingEnd = onEnd;
    }

    public get count(): number {
        return this.currentCount;
    }

    public updateState(supportsVision: boolean) {
        this.supportsVision = supportsVision;
        // Allow selecting arbitrary text/code files and images; binary vs UTF-8
        // text sniffing and vision-capability checks produce actionable errors.
        this.accept = "*";
    }

    public reset() {
        this.generation++;
        this.currentCount = 0;
        this.activeIds.clear();
        this.errors.clear();
    }

    async add(state: { file: File }): Promise<PendingAttachment> {
        const name = state.file.name;
        // Only this specific error can be resolved by the read about to start.
        const retry = this.errors.get(name);
        const validation = validateAttachmentFile(
            state.file,
            this.currentCount,
            this.supportsVision,
        );

        if (!validation.valid) {
            this.reportError(name, validation.reason);
            throw new Error(validation.reason);
        }
        this.currentCount++;
        const generation = this.generation;

        let item;
        // Text and image readers are asynchronous too, including pasted files.
        const pendingId = createRandomId();
        this.onProcessingStart?.({ id: pendingId, name: state.file.name });
        try {
            item = await processFileToAttachment(state.file, validation.type);
        } catch (err) {
            if (generation !== this.generation) throw err;
            if (this.currentCount > 0) this.currentCount--;
            const msg = err instanceof Error ? err.message : String(err);
            this.reportError(name, msg);
            throw err;
        } finally {
            this.onProcessingEnd?.(pendingId);
        }

        if (generation !== this.generation)
            throw new DOMException("草稿已切换", "AbortError");
        const id = item.id;
        this.activeIds.add(id);
        if (retry && this.errors.get(name) === retry) {
            this.errors.delete(name);
            this.publishErrors();
        }

        if (item.type === "image") {
            return {
                id,
                type: "image",
                name,
                file: state.file,
                status: { type: "requires-action", reason: "composer-send" },
                content: [
                    {
                        type: "image",
                        image: item.data,
                    },
                ],
            };
        }

        return {
            id,
            type: "document",
            name,
            file: state.file,
            status: { type: "requires-action", reason: "composer-send" },
            content: [
                {
                    type: "file",
                    data: item.data,
                    mimeType: item.mimeType,
                    filename: item.name,
                },
            ],
        };
    }

    send(this: void, attachment: PendingAttachment): Promise<CompleteAttachment> {
        return Promise.resolve({
            id: attachment.id,
            type: attachment.type,
            name: attachment.name,
            file: attachment.file,
            status: { type: "complete" },
            content: attachment.content ?? [],
        });
    }

    remove(attachment: Attachment): Promise<void> {
        if (attachment?.id && this.activeIds.has(attachment.id)) {
            this.activeIds.delete(attachment.id);
            if (this.currentCount > 0) this.currentCount--;
        } else if (!attachment?.id && this.currentCount > 0) {
            this.currentCount--;
        }
        return Promise.resolve();
    }
}
