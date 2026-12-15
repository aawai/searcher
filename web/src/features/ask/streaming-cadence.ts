import { useEffect, useRef, useState } from "react";

export const THINKING_EXIT_MS = 110;
export const BODY_ARRIVE_MS = 220;
export const CARET_EXIT_MS = 170;

export interface StreamingCadenceInput {
    messageId: string | null;
    isStreaming: boolean;
    hasContent: boolean;
    thinkingLabel: string;
}

export interface StreamingCadenceState {
    /** Non-null for ~100ms after the first token arrives so the thinking row fades out in place. */
    exitingThinkingLabel: string | null;
    /** True briefly when live tokens begin landing so the body lifts gently from translateY(3px) -> 0. */
    bodyArriving: boolean;
    /** Active breathing ink-nib caret while streaming, 160ms fade-out on stop, else undefined. */
    streamCaretState: "active" | "exiting" | undefined;
    /** True once a live-streamed message finishes so the bottom action bar reveals softly. */
    justSettled: boolean;
}

/**
 * Coordinates the M4.3 assistant streaming cadence ("凝神 → 落字 → 停笔")
 * for live messages while leaving historical completed messages at rest.
 */
export function useStreamingCadence({
    messageId,
    isStreaming,
    hasContent,
    thinkingLabel,
}: StreamingCadenceInput): StreamingCadenceState {
    const isThinking = isStreaming && !hasContent;

    const [exitingThinkingLabel, setExitingThinkingLabel] = useState<
        string | null
    >(null);
    const [bodyArriving, setBodyArriving] = useState(
        () => isStreaming && hasContent,
    );
    const [caretExiting, setCaretExiting] = useState(false);
    const [justSettled, setJustSettled] = useState(false);

    const prevMessageIdRef = useRef<string | null>(messageId);
    const prevThinkingRef = useRef(isThinking);
    const prevThinkingLabelRef = useRef(thinkingLabel);
    const prevStreamingRef = useRef(isStreaming);
    const thinkingExitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
        null,
    );
    const caretExitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
        null,
    );

    useEffect(() => () => {
        if (thinkingExitTimerRef.current !== null) {
            clearTimeout(thinkingExitTimerRef.current);
            thinkingExitTimerRef.current = null;
        }
        if (caretExitTimerRef.current !== null) {
            clearTimeout(caretExitTimerRef.current);
            caretExitTimerRef.current = null;
        }
    }, []);

    useEffect(() => {
        if (!bodyArriving) return;
        const timer = setTimeout(() => setBodyArriving(false), BODY_ARRIVE_MS);
        return () => clearTimeout(timer);
    }, [bodyArriving]);

    useEffect(() => {
        if (prevMessageIdRef.current !== messageId) {
            prevMessageIdRef.current = messageId;
            prevThinkingRef.current = isThinking;
            prevThinkingLabelRef.current = thinkingLabel;
            prevStreamingRef.current = isStreaming;
            if (thinkingExitTimerRef.current !== null) {
                clearTimeout(thinkingExitTimerRef.current);
                thinkingExitTimerRef.current = null;
            }
            if (caretExitTimerRef.current !== null) {
                clearTimeout(caretExitTimerRef.current);
                caretExitTimerRef.current = null;
            }
            setExitingThinkingLabel(null);
            setCaretExiting(false);
            setJustSettled(false);
            setBodyArriving(isStreaming && hasContent);
            return;
        }

        if (prevThinkingRef.current && !isThinking && hasContent) {
            setExitingThinkingLabel(prevThinkingLabelRef.current);
            if (thinkingExitTimerRef.current !== null) {
                clearTimeout(thinkingExitTimerRef.current);
            }
            thinkingExitTimerRef.current = setTimeout(() => {
                thinkingExitTimerRef.current = null;
                setExitingThinkingLabel(null);
            }, THINKING_EXIT_MS);
            setBodyArriving(true);
        }

        if (prevStreamingRef.current && !isStreaming) {
            if (hasContent) {
                setCaretExiting(true);
                if (caretExitTimerRef.current !== null) {
                    clearTimeout(caretExitTimerRef.current);
                }
                caretExitTimerRef.current = setTimeout(() => {
                    caretExitTimerRef.current = null;
                    setCaretExiting(false);
                }, CARET_EXIT_MS);
            }
            setJustSettled(true);
        } else if (!prevStreamingRef.current && isStreaming) {
            setJustSettled(false);
            setCaretExiting(false);
            if (caretExitTimerRef.current !== null) {
                clearTimeout(caretExitTimerRef.current);
                caretExitTimerRef.current = null;
            }
        }

        prevThinkingRef.current = isThinking;
        prevThinkingLabelRef.current = thinkingLabel;
        prevStreamingRef.current = isStreaming;
    }, [messageId, isThinking, hasContent, isStreaming, thinkingLabel]);

    const streamCaretState: "active" | "exiting" | undefined =
        isStreaming && hasContent
            ? "active"
            : caretExiting
            ? "exiting"
            : undefined;

    return {
        exitingThinkingLabel,
        bodyArriving,
        streamCaretState,
        justSettled: justSettled && !isStreaming,
    };
}
