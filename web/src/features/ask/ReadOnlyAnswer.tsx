import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button.tsx";
import { AssistantMarkdown } from "./AssistantMarkdown.tsx";

export function ReadOnlyAnswer({ content }: { content: string }) {
    return (
        <div className="min-w-0">
            <AssistantMarkdown text={content} readOnly />
            <CopyAnswer key={content} content={content} />
        </div>
    );
}

function CopyAnswer({ content }: { content: string }) {
    const [feedback, setFeedback] = useState<"copied" | "failed" | null>(null);
    useEffect(() => {
        if (feedback !== "copied") return;
        const timer = setTimeout(() => setFeedback(null), 2000);
        return () => clearTimeout(timer);
    }, [feedback]);

    async function copy() {
        try {
            await navigator.clipboard.writeText(content);
            setFeedback("copied");
        } catch {
            setFeedback("failed");
        }
    }

    return (
        <div className="flex flex-wrap items-center gap-2 py-2">
            <Button
                type="button"
                variant="ghost"
                size="sm"
                data-ask-action="copy-comparison-answer"
                onClick={copy}
            >
                复制全文
            </Button>
            <span role="status">{feedback === "copied" && "已复制"}</span>
            {feedback === "failed" && (
                <span role="alert" className="text-[var(--danger)]">
                    复制失败，请选中正文后手动复制。
                </span>
            )}
        </div>
    );
}
