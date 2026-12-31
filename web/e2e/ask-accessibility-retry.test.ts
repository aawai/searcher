import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import type { Locator, Page } from "playwright";
import { aiModels } from "../../src/db/ai-schema.ts";
import type {
    AiMessageDto,
    ChatStreamRequest,
} from "../../src/features/ai/types.ts";
import type { DocumentDto } from "../../src/shared/documents.ts";
import type { ConversationFullData } from "../src/features/ask/types.ts";
import {
    apiRequest,
    openE2eHarness,
    seedAiSessionUser,
    visitWithSession,
} from "./helpers/production-app.ts";
import { settlePresentation } from "./helpers/browser.ts";
import { assertTouchSlot, hitSize } from "./helpers/touch-target.ts";

interface AskDocumentCitation {
    type: "document";
    documentId: string;
    title: string;
    snippet: string;
}

type AskFixtureGlobals = typeof globalThis & {
    __recordAskStreamRequest?: (request: ChatStreamRequest) => Promise<number>;
    __askStreamControls?: Record<number, {
        appendToken: (text: string) => void;
        fail: (reason: string) => void;
    }>;
    __askDocumentCitation?: AskDocumentCitation;
};

const RESPONSE_PLANS: readonly (readonly [string, AiMessageDto["status"]])[] = [
    ["部分回答", "failed"],
    ["重试成功的回答", "complete"],
    ["中断前的内容", "interrupted"],
    ["中断后重试成功", "complete"],
];

function makeMessage(
    fields:
        & Pick<
            AiMessageDto,
            "id" | "conversationId" | "role" | "content" | "createdAt"
        >
        & Partial<AiMessageDto>,
): AiMessageDto {
    return {
        parentMessageId: null,
        parts: [{ type: "text", text: fields.content }],
        providerId: null,
        modelId: null,
        status: "complete",
        variantGroupId: null,
        inputTokens: null,
        outputTokens: null,
        ...fields,
    };
}

async function selectModel(page: Page, name: RegExp) {
    await page.locator('[data-ask-action="model"]').click();
    await page.getByRole("menuitemradio", { name }).click();
}

async function sendPrompt(page: Page, composer: Locator, text: string) {
    await composer.fill(text);
    await page.locator('[data-ask-action="send"]').click();
}

async function assertCompletedNoAlert(page: Page, text: string) {
    await page.getByText(text, { exact: true }).waitFor();
    assertEquals(
        await page.locator(".ask-assistant-msg-container")
            .filter({ hasText: text }).locator("[role='alert']").count(),
        0,
    );
}

async function waitLiveStatus(
    page: Page,
    expected: string,
    mode: "exact" | "includes" = "exact",
) {
    await page.waitForFunction(
        ({ expected, mode }) => {
            const text = document.querySelector(".ask-thread__live-status")
                ?.textContent?.trim() ?? "";
            return mode === "exact"
                ? text === expected
                : text.includes(expected);
        },
        { expected, mode },
    );
}

test("Ask: mobile guidance, local failure and interrupted retry (#204)", async () => {
    await using harness = await openE2eHarness();
    const user = await seedAiSessionUser(harness.app, "ask_ui_204", { plainAppearance: true });
    await harness.app.store.run((db) =>
        db.insert(aiModels).values({
            id: "model_stability_no_tools_204",
            providerId: user.providerId,
            modelId: "mock-model-no-tools",
            displayName: "无工具模型",
            enabled: true,
            visibleToUsers: true,
            isDefault: false,
            supportsText: true,
            supportsVision: false,
            supportsTools: false,
            supportsStreaming: true,
            updatedAt: Date.now(),
        })
    );

    await harness.withPage(
        {
            viewport: { width: 390, height: 844 },
            isMobile: true,
            hasTouch: true,
        },
        async (page) => {
            const conversationId = `ask_ux_204_${crypto.randomUUID()}`;
            const requests: ChatStreamRequest[] = [];
            const stopped: string[] = [];
            let canonicalConversation: ConversationFullData | null = null;
            let citationDocument:
                | Pick<DocumentDto, "id" | "displayTitle">
                | null = null;

            const buildConversation = (
                request: ChatStreamRequest,
                requestNumber: number,
            ): ConversationFullData => {
                const previous = request.regenerateMessageId
                    ? canonicalConversation?.messages ?? []
                    : [];
                const prevAssistant = previous.find((m) =>
                    m.id === request.regenerateMessageId
                );
                const userMessageId = prevAssistant?.parentMessageId ??
                    `ask-user-${requestNumber}`;
                const assistantMessageId = `ask-assistant-${requestNumber}`;
                const now = Date.now();
                const [responseText, status] =
                    RESPONSE_PLANS[requestNumber - 1] ??
                        RESPONSE_PLANS[RESPONSE_PLANS.length - 1];
                const assistantParts: NonNullable<AiMessageDto["parts"]> = [
                    { type: "text", text: responseText },
                ];
                if (requestNumber === 2 && citationDocument) {
                    assistantParts.push({
                        type: "sources",
                        sources: [{
                            type: "document",
                            documentId: citationDocument.id,
                            title: citationDocument.displayTitle,
                            snippet: "引用的笔记内容",
                        }],
                    });
                }
                const messages = previous.filter((m) =>
                    m.id !== assistantMessageId
                );
                if (!messages.some((m) => m.id === userMessageId)) {
                    messages.push(makeMessage({
                        id: userMessageId,
                        conversationId,
                        role: "user",
                        content: request.message,
                        createdAt: now,
                    }));
                }
                messages.push(makeMessage({
                    id: assistantMessageId,
                    conversationId,
                    parentMessageId: userMessageId,
                    role: "assistant",
                    content: responseText,
                    parts: assistantParts,
                    providerId: user.providerId,
                    modelId: "mock-model-standard",
                    status,
                    variantGroupId: request.regenerateMessageId ?? null,
                    createdAt: now + 1,
                }));
                return {
                    conversation: {
                        id: conversationId,
                        userId: user.id,
                        title: request.message.slice(0, 60),
                        interaction: request.interaction ?? (request.regenerateMessageId
                            ? canonicalConversation?.conversation.interaction : undefined),
                        historyEnabled: true,
                        activeLeafMessageId: assistantMessageId,
                        systemInstruction: null,
                        createdAt: now,
                        updatedAt: now,
                    },
                    messages,
                };
            };

            await page.exposeFunction(
                "__recordAskStreamRequest",
                (request: ChatStreamRequest) => {
                    requests.push(request);
                    canonicalConversation = buildConversation(
                        request,
                        requests.length,
                    );
                    return requests.length;
                },
            );
            await page.addInitScript(({ conversationId }) => {
                const globals = globalThis as AskFixtureGlobals;
                const nativeFetch = globalThis.fetch.bind(globalThis);
                globalThis.fetch = async (input, init) => {
                    const url = input instanceof Request
                        ? input.url
                        : String(input);
                    if (
                        new URL(url, location.origin).pathname !==
                            "/api/ai/chat/stream"
                    ) return nativeFetch(input, init);
                    const request = JSON.parse(
                        String(init?.body ?? "{}"),
                    ) as ChatStreamRequest;
                    const record = globals.__recordAskStreamRequest;
                    if (!record) {
                        throw new Error("Ask SSE fixture is not ready");
                    }
                    const n = await record(request);
                    const userMessageId = `ask-user-${n % 2 === 0 ? n - 1 : n}`;
                    const encoder = new TextEncoder();
                    return new Response(
                        new ReadableStream<Uint8Array>({
                            start(controller) {
                                const write = (event: string, data: unknown) =>
                                    controller.enqueue(
                                        encoder.encode(
                                            `event: ${event}\ndata: ${
                                                JSON.stringify(data)
                                            }\n\n`,
                                        ),
                                    );
                                write("meta", {
                                    conversationId,
                                    userMessageId,
                                    assistantMessageId: `ask-assistant-${n}`,
                                    title: request.message.slice(0, 60),
                                });
                                if (n === 1) {
                                    write("token", "部分");
                                    (globals.__askStreamControls ??= {})[n] = {
                                        appendToken: (t) => write("token", t),
                                        fail: (reason) => {
                                            write("error", reason);
                                            controller.close();
                                        },
                                    };
                                    return;
                                }
                                if (n === 3) {
                                    write("token", "中断前的内容");
                                    init?.signal?.addEventListener(
                                        "abort",
                                        () => controller.close(),
                                        { once: true },
                                    );
                                    return;
                                }
                                write(
                                    "token",
                                    n === 2
                                        ? "重试成功的回答"
                                        : "中断后重试成功",
                                );
                                if (n === 2) {
                                    const citation =
                                        globals.__askDocumentCitation;
                                    if (!citation) {
                                        throw new Error(
                                            "Document citation fixture is not ready",
                                        );
                                    }
                                    write("sources", { sources: [citation] });
                                }
                                write("done", {});
                                controller.close();
                            },
                        }),
                        { headers: { "Content-Type": "text/event-stream", "X-Ai-Task-Id": "turn-" + n } },
                    );
                };
            }, { conversationId });

            await page.route("**/api/ai/tasks/*/cancel", async (route) => {
                const request = route.request();
                stopped.push(request.method() + " " + new URL(request.url()).pathname);
                await route.fulfill({ json: { status: true, data: { status: "cancel_requested" } } });
            });
            await page.route(
                url=>url.pathname===`/api/ai/conversations/${conversationId}`,
                (route) =>
                    canonicalConversation
                        ? route.fulfill({
                            status: 200,
                            contentType: "application/json",
                            body: JSON.stringify({
                                status: "success",
                                data: canonicalConversation,
                            }),
                        })
                        : route.continue(),
            );

            await visitWithSession(page, harness.app, user, "/ask");
            const createdDocument = await apiRequest<DocumentDto>(
                page,
                "/api/documents",
                "POST",
                {
                    title: "AI 来源笔记",
                    body: "此长笔记应由 AI 来源卡片打开。",
                },
            );
            citationDocument = {
                id: createdDocument.id,
                displayTitle: createdDocument.displayTitle,
            };
            await page.evaluate((doc) => {
                (globalThis as AskFixtureGlobals).__askDocumentCitation = {
                    type: "document",
                    documentId: doc.id,
                    title: doc.displayTitle,
                    snippet: "引用的笔记内容",
                };
            }, citationDocument);

            assertEquals(
                // e2e-copy-ok: explicit a11y/label contract assertion
                await page.getByRole("group", { name: "示例问题" }).count(),
                0,
            );
            const composer = page.locator(".ask-composer__textarea");
            await composer.waitFor({ state: "visible" });
            assertEquals(await composer.inputValue(), "");
            await composer.fill("用一个生活化例子解释机器学习");
            // The window's own title bar replaces the page's return-home control.
            assertEquals(
                await page.locator('a[href="/"].ask-back-home').or(
                    page.locator('main a[href="/"]'),
                ).count(),
                0,
            );
            const historyBtn = page.locator('[data-ask-action="history"]');
            const historyBox = await historyBtn.boundingBox();
            const historyHit = await hitSize(historyBtn);
            assert(
                historyBox && historyBox.height <= 38 &&
                    historyHit.width >= 44 && historyHit.height >= 44,
                `history button box=${JSON.stringify(historyBox)} hit=${
                    JSON.stringify(historyHit)
                }`,
            );

            await settlePresentation(page);
            await assertTouchSlot(historyBtn);
            const tools = page.locator(
                ".ask-composer__tools-left .ask-composer__icon-btn",
            );
            for (const name of ["add", "web-search-toggle", "settings"]) {
                assert(await page.locator('[data-ask-action="' + name + '"]').isVisible());
            }
            for (const tool of await tools.all()) {
                await assertTouchSlot(tool, 36);
            }
            await assertTouchSlot(page.locator('[data-ask-action="send"]'));

            const toolbarFits = await page
                .locator(".ask-composer__toolbar")
                .evaluate((toolbar) => {
                    const bounds = toolbar.getBoundingClientRect();
                    return toolbar.scrollWidth <= toolbar.clientWidth &&
                        Array.from(toolbar.children).every((child) => {
                            const box = child.getBoundingClientRect();
                            return box.left >= bounds.left &&
                                box.right <= bounds.right;
                        });
                });
            assertEquals(toolbarFits, true, "390px composer controls must fit");

            const moreSettings = page.locator('[data-ask-action="settings"]');
            const documentSwitch = page.locator('[data-ask-tool="documents"]');
            const appsSwitch = page.locator('[data-ask-tool="apps"]');

            await moreSettings.click();
            await selectModel(page, /无工具模型/);
            await moreSettings.click();
            // e2e-copy-ok: localized feedback/confirm dialog contract assertion
            await page.getByText(
                "当前模型不支持工具",
                { exact: true },
            ).waitFor({ state: "visible" });
            assertEquals(await documentSwitch.isDisabled(), true);
            assertEquals(await appsSwitch.isDisabled(), true);

            await selectModel(page, /标准稳定模型/);
            await moreSettings.click();
            await documentSwitch.click();
            assertEquals(
                await documentSwitch.getAttribute("aria-checked"),
                "true",
            );
            assertEquals(
                await appsSwitch.getAttribute("aria-checked"),
                "false",
            );
            await appsSwitch.click();
            const mobileToolIndicator = await page.locator(
                ".ask-composer__tools-left",
            ).evaluate((toolsLeft) => {
                const trigger = toolsLeft.querySelector<HTMLElement>(
                    '[data-tools-active="true"]',
                );
                const dot = toolsLeft.querySelector<HTMLElement>(
                    ".ask-composer__tools-dot",
                );
                return Boolean(
                    trigger &&
                        dot &&
                        getComputedStyle(dot).display !== "none",
                );
            });
            assertEquals(mobileToolIndicator, true);
            await page.keyboard.press("Escape");
            await page.locator(".ask-composer__settings-panel").waitFor({
                state: "hidden",
            });

            await composer.click();
            await sendPrompt(page, composer, "解释数据可视化");
            const liveStatus = page.locator(".ask-thread__live-status");
            await waitLiveStatus(page, "正在生成回答。");
            assertEquals(await liveStatus.getAttribute("aria-live"), "polite");
            await page.evaluate(() =>
                (globalThis as AskFixtureGlobals).__askStreamControls?.[1]
                    ?.appendToken("回答")
            );
            // e2e-copy-ok: legacy UI control pending dedicated hook
            await page.getByText("部分回答", { exact: true }).waitFor();
            assertEquals(await liveStatus.textContent(), "正在生成回答。");
            await page.evaluate(() =>
                (globalThis as AskFixtureGlobals).__askStreamControls?.[1]
                    ?.fail("Provider\u0000 failure\nTry again")
            );
            const globalError = page.locator(".status-banner[role='alert']");
            await globalError.waitFor({ state: "visible" });
            assertEquals(
                (await globalError.textContent())?.includes("Provider"),
                true,
            );

            const failedMessage = page.locator(
                ".ask-interrupted-banner[role='alert']",
            );
            await failedMessage.getByText("Provider failure Try again", {
                exact: true,
            }).waitFor({ state: "visible" });
            const retryButton = failedMessage.locator(
                '[data-ask-action="retry"]',
            );
            const retryBox = await retryButton.boundingBox();
            const retryHit = await hitSize(retryButton);
            assert(
                retryBox && retryBox.height <= 38 &&
                    retryHit.width >= 44 && retryHit.height >= 44,
                `retry button box=${JSON.stringify(retryBox)} hit=${
                    JSON.stringify(retryHit)
                }`,
            );
            await waitLiveStatus(page, "回答生成失败", "includes");
            await settlePresentation(page);
            await assertTouchSlot(retryButton);
            await retryButton.tap();
            await assertCompletedNoAlert(page, "重试成功的回答");
            await waitLiveStatus(page, "回答生成完成。");
            assertEquals(requests.length, 2);
            assertEquals(requests[1].message, "解释数据可视化");
            assertEquals(requests[1].regenerateMessageId, "ask-assistant-1");
            assertEquals(requests[0].tools, {
                documents: true,
                apps: true,
                webSearch: false,
                images:false,
            });
            // e2e-copy-ok: legacy UI control pending dedicated hook
            const documentCitation = page.getByRole("button", {
                name: `打开文档：${createdDocument.displayTitle}`,
            });
            await documentCitation.waitFor({ state: "visible" });
            assertEquals(
                // e2e-copy-ok: legacy UI control pending dedicated hook
                await page.getByText("文档", { exact: true }).count() > 0,
                true,
            );
            await documentCitation.click();
            await page.waitForURL((url) =>
                url.origin === harness.origin &&
                url.pathname === "/" &&
                (url.search === "" || url.search === "?view=notes")
            );
            await page.locator('[data-notes-field="title"]').waitFor();
            assertEquals(requests[1].tools, requests[0].tools);

            await page.route("**/api/ai/capabilities", async (route) => {
                const response = await route.fetch();
                const payload = await response.json() as {
                    data: { tools: { documents: boolean } };
                };
                payload.data.tools.documents = false;
                await route.fulfill({
                    response,
                    body: JSON.stringify(payload),
                });
            });

            await page.goto(harness.origin + "/ask");
            await page.locator(".ask-empty-composer-wrap").waitFor({
                state: "visible",
            });
            await moreSettings.click();
            assertEquals(await documentSwitch.isDisabled(), true);
            assertEquals(
                await documentSwitch.getAttribute("aria-checked"),
                "false",
            );
            assertEquals(await appsSwitch.isDisabled(), false);
            assertEquals(
                await appsSwitch.getAttribute("aria-checked"),
                "false",
            );
            await page.keyboard.press("Escape");
            await sendPrompt(page, composer, "停下来后继续");
            // e2e-copy-ok: dynamic fixture entity text
            await page.getByText("中断前的内容", { exact: true }).waitFor();
            await page.locator('[data-ask-action="stop"]').click();
            await page.locator('[data-ask-status="interrupted"]')
                .waitFor({ state: "visible" });
            await retryButton.click();
            await assertCompletedNoAlert(page, "中断后重试成功");
            assertEquals(requests.length, 4);
            assertEquals(stopped, ["POST /api/ai/tasks/turn-3/cancel"]);
            assertEquals(requests[3].message, "停下来后继续");
            assertEquals(requests[3].regenerateMessageId, "ask-assistant-3");
            assertEquals(requests[2].tools, {
                documents: false,
                apps: false,
                webSearch: false,
                images:false,
            });
            assertEquals(requests[3].tools, requests[2].tools);
        },
    );
});
