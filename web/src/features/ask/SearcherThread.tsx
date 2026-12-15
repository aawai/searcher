import { ThreadPrimitive } from "@assistant-ui/react";
import { useEffect, useRef, useState } from "react";
import { ArrowDown } from "lucide-react";
import { usePageHost } from "../../app/page-host.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Illustration } from "../../components/illustrations/Illustration.tsx";
import type { AiMessageDto } from "../../../../src/features/ai/types.ts";
import { SearcherUserMessage } from "./SearcherUserMessage.tsx";
import { SearcherAssistantMessage } from "./SearcherAssistantMessage.tsx";
import {
    SearcherComposer,
    type SearcherComposerProps,
} from "./SearcherComposer.tsx";
import { routes } from "../../app/routes.ts";
import { shouldUseVisualViewportHeight } from "./ask-ui-helpers.ts";
import { ASK_HANDOFF_BODY_NAME } from "./shared-target.ts";

export interface SearcherThreadProps extends SearcherComposerProps {
    handoffConversationId?: string | null;
    isStreaming: boolean;
    isAwaitingMeta?: boolean;
    streamingTextLength: number;
    terminalMessageStatus: AiMessageDto["status"] | null;
    modelsLoaded?: boolean;
}

function ConnectingIndicator({ empty = false }: { empty?: boolean }) {
    return (
        <div
            className={`ask-thinking-indicator${
                empty ? " ask-thinking-indicator--empty" : ""
            }`}
            aria-hidden={empty ? "true" : undefined}
        >
            <span
                className="ask-thinking-indicator__pulse"
                aria-hidden="true"
            />
            <span>正在连接模型…</span>
        </div>
    );
}

export function SearcherThread({
    handoffConversationId = null,
    isStreaming,
    isAwaitingMeta = false,
    streamingTextLength,
    terminalMessageStatus,
    modelsLoaded = true,
    ...composerProps
}: SearcherThreadProps) {
    const { Link, inWindow } = usePageHost();
    const threadRef = useRef<HTMLDivElement>(null);
    const [liveAnnouncement, setLiveAnnouncement] = useState("");
    const streamingTextLengthRef = useRef(streamingTextLength);
    streamingTextLengthRef.current = streamingTextLength;
    const wasStreamingRef = useRef(false);
    const lastAnnouncedLengthRef = useRef(0);
    useEffect(() => {
        const viewport = globalThis.visualViewport;
        const thread = threadRef.current;
        if (!viewport || !thread) return;
        let frame = 0;
        const update = () => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => {
                if (
                    !shouldUseVisualViewportHeight({
                        inWindow,
                        viewportHeight: viewport.height,
                        innerHeight: globalThis.innerHeight,
                    })
                ) {
                    thread.style.maxHeight = "";
                    return;
                }
                const available = viewport.height + viewport.offsetTop -
                    thread.getBoundingClientRect().top;
                thread.style.maxHeight = Math.max(0, available) + "px";
            });
        };
        viewport.addEventListener("resize", update);
        viewport.addEventListener("scroll", update);
        globalThis.addEventListener("resize", update);
        update();
        return () => {
            cancelAnimationFrame(frame);
            thread.style.maxHeight = "";
            viewport.removeEventListener("resize", update);
            viewport.removeEventListener("scroll", update);
            globalThis.removeEventListener("resize", update);
        };
    }, [inWindow]);
    useEffect(() => {
        if (!isStreaming) return;
        wasStreamingRef.current = true;
        lastAnnouncedLengthRef.current = streamingTextLengthRef.current;
        setLiveAnnouncement("正在生成回答。");
        const interval = globalThis.setInterval(() => {
            const length = streamingTextLengthRef.current;
            if (length <= lastAnnouncedLengthRef.current) return;
            lastAnnouncedLengthRef.current = length;
            setLiveAnnouncement(`回答仍在生成，已生成约 ${length} 个字。`);
        }, 10_000);
        return () => globalThis.clearInterval(interval);
    }, [isStreaming]);

    useEffect(() => {
        if (isStreaming || !wasStreamingRef.current) return;
        wasStreamingRef.current = false;
        setLiveAnnouncement(
            terminalMessageStatus === "failed"
                ? "回答生成失败，错误详情见当前消息。"
                : terminalMessageStatus === "interrupted"
                ? "回答已中断，详情见当前消息。"
                : terminalMessageStatus === "complete"
                ? "回答生成完成。"
                : "回答生成已结束。",
        );
    }, [isStreaming, terminalMessageStatus]);

    const { selectedModelId } = composerProps;
    const composer = <SearcherComposer {...composerProps} />;

    return (
        <ThreadPrimitive.Root ref={threadRef} className="ask-thread">
            <div
                className="sr-only ask-thread__live-status"
                role="status"
                aria-live="polite"
                aria-atomic="true"
            >
                {liveAnnouncement}
            </div>
            {/* Empty state: welcome & composer centered together */}
            <ThreadPrimitive.Empty>
                <div className="ask-empty-layout">
                    <div className="ask-empty-centered-unit">
                        <div className="ask-empty-hero">
                            <Illustration
                                name="empty-ask"
                                size="sm"
                                className="ask-empty-hero__illustration"
                            />
                            {(selectedModelId || modelsLoaded) && (
                                <h2 className="ask-empty-hero__title">
                                    {selectedModelId
                                        ? "开始新的问答"
                                        : "配置模型后即可开始提问"}
                                </h2>
                            )}
                            {modelsLoaded && !selectedModelId && (
                                <Button
                                    variant="default"
                                    className="ask-empty-hero__cta"
                                    render={<Link to={routes.settings("ai")} />}
                                >
                                    前往 AI 设置
                                </Button>
                            )}
                        </div>

                        {selectedModelId && (
                            <div className="ask-empty-composer-wrap">
                                {isAwaitingMeta && (
                                    <ConnectingIndicator empty />
                                )}
                                {composer}
                            </div>
                        )}
                    </div>
                </div>
            </ThreadPrimitive.Empty>

            {/* Populated state: assistant-ui Viewport & Messages */}
            <ThreadPrimitive.If empty={false}>
                <ThreadPrimitive.Viewport className="ask-thread__viewport">
                    <div
                        className="ask-thread__messages-inner"
                        data-shared-target={handoffConversationId
                            ? ASK_HANDOFF_BODY_NAME
                            : undefined}
                        data-handoff-conversation-id={handoffConversationId ??
                            undefined}
                    >
                        <ThreadPrimitive.Messages
                            components={{
                                UserMessage: SearcherUserMessage,
                                AssistantMessage: SearcherAssistantMessage,
                            }}
                        />
                        {isAwaitingMeta && (
                            <div
                                className="ask-assistant-msg-container"
                                aria-hidden="true"
                            >
                                <ConnectingIndicator />
                            </div>
                        )}
                    </div>
                </ThreadPrimitive.Viewport>

                <div className="ask-thread__dock">
                    <ThreadPrimitive.ScrollToBottom asChild>
                        <Button
                            variant="outline"
                            className="ask-jump-latest"
                            aria-label="跳到最新内容"
                        >
                            <ArrowDown size="1em" className="icon-sm" />
                            <span>跳到最新</span>
                        </Button>
                    </ThreadPrimitive.ScrollToBottom>
                    <div className="ask-thread__dock-gradient" />
                    <div className="ask-thread__dock-inner">{composer}</div>
                </div>
            </ThreadPrimitive.If>
        </ThreadPrimitive.Root>
    );
}
