import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    type AskLoss,
    lossDescriptions,
    needsConfirmation,
    warnsOnUnload,
} from "./leave-loss.ts";

const NOTHING: AskLoss = {
    streaming: false,
    temporary: false,
    draft: false,
    attachments: false,
    imageDraft: false,
};

test("switching keeps text drafts of history conversations but not attachments", () => {
    assertEquals(
        needsConfirmation({ ...NOTHING, draft: true }, "switch"),
        false,
    );
    assertEquals(
        needsConfirmation({ ...NOTHING, attachments: true }, "switch"),
        true,
    );
    assertEquals(
        needsConfirmation({ ...NOTHING, streaming: true }, "switch"),
        true,
    );
    assertEquals(
        needsConfirmation({ ...NOTHING, temporary: true }, "switch"),
        true,
    );
});

test("an unsent image is local even in a saved conversation", () => {
    const loss = { ...NOTHING, imageDraft: true };
    for (const leave of ["switch", "close", "logout"] as const) {
        assertEquals(needsConfirmation(loss, leave), true);
        assertEquals(lossDescriptions(loss, leave), ["未提交的图片草稿和参考图选择将被丢弃。"]);
    }
    assertEquals(warnsOnUnload(loss), true);
});

test("closing and signing out lose every unsent draft", () => {
    for (const leave of ["close", "logout"] as const) {
        assertEquals(needsConfirmation(NOTHING, leave), false);
        assertEquals(
            needsConfirmation({ ...NOTHING, draft: true }, leave),
            true,
        );
    }
});

test("leaving the page warns for streams and unsent input only", () => {
    assertEquals(warnsOnUnload({ ...NOTHING, temporary: true }), false);
    assertEquals(warnsOnUnload({ ...NOTHING, streaming: true }), true);
    assertEquals(warnsOnUnload({ ...NOTHING, draft: true }), true);
    assertEquals(warnsOnUnload({ ...NOTHING, attachments: true }), true);
});

test("consequences distinguish kept history content from deleted temporary content", () => {
    assertEquals(
        lossDescriptions({ ...NOTHING, streaming: true }, "close"),
        [
            "回答将中断，已生成内容会保留。",
        ],
    );
    assertEquals(
        lossDescriptions(
            { ...NOTHING, streaming: true, temporary: true, draft: true },
            "close",
        ),
        [
            "回答将被终止且不保留。",
            "临时对话离开后将清空且无法恢复。",
        ],
    );
    assertEquals(lossDescriptions({ ...NOTHING, draft: true }, "switch"), []);
});
