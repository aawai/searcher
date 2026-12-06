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
            Object.getOwnPropertyDescriptor(
                win.HTMLInputElement.prototype,
                "value",
            )?.set;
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
