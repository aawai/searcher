import type { Window } from "happy-dom";
import type { AiMessageDto } from "./types.ts";

export function makeAiMessage(
    overrides: Partial<AiMessageDto> & Pick<AiMessageDto, "id" | "role">,
): AiMessageDto {
    const content = overrides.content ?? `Message ${overrides.id}`;
    return {
        conversationId: "c-1",
        parentMessageId: null,
        content,
        parts: [{ type: "text", text: content }],
        providerId: null,
        modelId: null,
        status: "complete",
        variantGroupId: null,
        inputTokens: null,
        outputTokens: null,
        createdAt: 1000,
        ...overrides,
    };
}

export function setInputValue(
    input: HTMLInputElement,
    value: string,
    win: Window,
): void {
    const setter =
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")
            ?.set ??
        Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")
            ?.set;
    if (setter) {
        setter.call(input, value);
    } else {
        input.value = value;
    }
    input.dispatchEvent(
        new win.Event("input", { bubbles: true }) as unknown as Event,
    );
    input.dispatchEvent(
        new win.Event("change", { bubbles: true }) as unknown as Event,
    );
    input.dispatchEvent(
        new win.KeyboardEvent("keyup", { bubbles: true }) as unknown as Event,
    );
}

// Wire format from before structured references. Never use for new requests.
export function legacyMentionFixture(
    notes: readonly {
        id: string;
        title: string;
        body: string;
        truncated: boolean;
    }[],
    userMessage: string,
): string {
    const trimmedMessage = userMessage.trim();
    if (notes.length === 0) return trimmedMessage;

    const blocks = notes.map((note, idx) => {
        const header = `[引用笔记 ${idx + 1}] ${note.title}`;
        const body = note.body.trim();
        const suffix = note.truncated
            ? `\n[内容已截断，仅包含前 6000 字符]`
            : "";
        return `${header}\n${body || "（空笔记）"}${suffix}`;
    });

    const contextBlock = `<referenced_notes>\n${blocks.join(
        "\n\n---\n\n",
    )}\n</referenced_notes>`;

    return trimmedMessage
        ? `${contextBlock}\n\n${trimmedMessage}`
        : contextBlock;
}
