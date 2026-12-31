import { useMemo } from "react";

const localTime = new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "short",
    timeStyle: "medium",
});

export function useRepeatedTitles(rows: readonly { title: string }[] | undefined) {
    return useMemo(() => {
        const duplicates = new Set<string>();
        if (rows && rows.length > 1) {
            const seen = new Set<string>();
            for (const { title } of rows) {
                if (seen.has(title)) duplicates.add(title);
                else seen.add(title);
            }
        }
        return duplicates;
    }, [rows]);
}

export function ConversationTime({ value }: { value: number }) {
    return (
        <time data-ask-conversation-time="" dateTime={new Date(value).toISOString()}>
            {localTime.format(value)}
        </time>
    );
}
