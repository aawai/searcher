import { useMemo, useState } from "react";
import type { AiConversationDto, AiMessageDto } from "@shared/ai/types.ts";
import type { ConversationSummary } from "@shared/ai/context.ts";
import { visibleMessageText } from "@shared/ai/projection.ts";
import { Button } from "../../components/ui/button.tsx";
import { Textarea } from "../../components/ui/textarea.tsx";
import {
    Select,
    SelectContent,
    SelectTrigger,
    SelectItem,
} from "../../components/ui/select.tsx";
import { useSpaceResource } from "./space-resource.ts";

export function summaryPath(
    conversation: AiConversationDto,
    messages: AiMessageDto[],
) {
    const byId = new Map(messages.map((m) => [m.id, m]));
    const path: AiMessageDto[] = [];
    let id = conversation.activeLeafMessageId;
    while (id) {
        const m = byId.get(id);
        if (
            !m ||
            m.conversationId !== conversation.id ||
            m.sideThreadId ||
            m.unloaded ||
            m.status === "streaming"
        )
            return null;
        byId.delete(id);
        if (!m.excluded) path.push(m);
        id = m.parentMessageId;
    }
    return path.reverse();
}
export function summaryCandidate(path: AiMessageDto[], throughId: string) {
    const end = path.findIndex((m) => m.id === throughId);
    if (end < 0) return "";
    const excerpts: string[] = [];
    const stride = Math.ceil((end + 1) / 200);
    const limit = Math.min(
        240,
        Math.floor(19000 / Math.ceil((end + 1) / stride)) - 6,
    );
    if (stride > 1) excerpts.push("以下为间隔抽样，未覆盖所有消息。");
    for (let index = 0; index <= end; index += stride) {
        const m = path[index];
        if (
            m.excluded ||
            m.status !== "complete" ||
            m.sideThreadId ||
            m.unloaded ||
            (m.context?.mode === "strict" &&
                m.role === "assistant" &&
                m.context.verification !== "verified")
        )
            continue;
        const text = visibleMessageText(m)
            .trim()
            .replace(/\s+/gu, " ");
        if (text)
            excerpts.push(
                (m.role === "assistant" ? "回答：" : "提问：") +
                    (text.length > limit ? text.slice(0, limit) + "…" : text),
            );
    }
    return excerpts.join("\n");
}
export type SummaryInput = Pick<ConversationSummary, "throughId" | "text">;
export function ContextSummary({
    conversation,
    messages,
    summary,
    busy,
    save,
    epoch,
    switching,
}: {
    conversation: AiConversationDto;
    messages: AiMessageDto[];
    summary: ConversationSummary | null | undefined;
    busy: boolean;
    save: (summary: SummaryInput | null) => void;
    epoch: number;
    switching: boolean;
}) {
    const [load, setLoad] = useState(false);
    const remote = useSpaceResource<{
        conversation: AiConversationDto;
        messages: AiMessageDto[];
    }>(
        load
            ? "/api/ai/conversations/" + encodeURIComponent(conversation.id)
            : null,
        epoch,
    );
    const path = useMemo(() => {
        if (
            remote.data &&
            (remote.data.conversation.revision !== conversation.revision ||
                remote.data.conversation.branchRevision !==
                    conversation.branchRevision)
        )
            return null;
        return summaryPath(conversation, remote.data?.messages ?? messages);
    }, [remote.data, conversation, messages]);
    const [draft, setDraft] = useState<{
        revision: number | undefined;
        branch: number | undefined;
        leaf: AiConversationDto["activeLeafMessageId"];
        through: string;
        text: string;
        base: ConversationSummary | null;
    }>();
    const through = draft?.through ?? (summary?.valid ? summary.throughId : "");
    const text = draft?.text ?? (summary?.valid ? summary.text : "");
    const items = useMemo(
        () =>
            path?.map((m, i) => ({
                value: m.id,
                label: `覆盖前 ${i + 1} 条，保留后 ${path.length - i - 1} 条 · ${m.role === "user" ? "提问" : "回答"} ${new Date(m.createdAt).toLocaleString("zh-CN")}`,
            })) ?? [],
        [path],
    );
    const selected = through
        ? items.find((i) => i.value === through)
        : items[Math.max(0, items.length - 3)];
    if (switching) return <p>发送后将切换到所选分支并清空原阶段摘要。本次不使用原摘要。</p>;
    if (summary === undefined) return null;
    const conflict = draft && (
        draft.revision !== conversation.revision ||
        draft.branch !== conversation.branchRevision ||
        draft.leaf !== conversation.activeLeafMessageId ||
        draft.base?.valid !== summary?.valid ||
        draft.base?.throughId !== summary?.throughId ||
        draft.base?.text !== summary?.text
    );
    function edit(through: string, text: string) {
        setDraft({
            revision: conversation.revision,
            branch: conversation.branchRevision,
            leaf: conversation.activeLeafMessageId,
            base: summary ?? null,
            through,
            text,
        });
    }
    if (conflict) return (
        <div className="ask-context-group">
            <p role="alert">对话分支或摘要版本已变化，请重新核对。</p>
            <Button onClick={() => setDraft(undefined)}>放弃草稿并重新核对</Button>
        </div>
    );
    return (
        <div className="ask-context-group">
            <small>
                本地摘录不会调用模型。保存后，摘要可替代本分支较早的消息。撤销摘要不会删除原消息，也无法收回已发送的内容。
            </small>
            {summary && (
                <>
                    <p>
                        {summary.valid
                            ? `已保存 · 覆盖 ${summary.count} 条`
                            : "摘要已失效，不会用于后续回答。请核对分支、排除的消息与来源后重新生成。"}
                    </p>
                    <Button
                        variant="ghost"
                        disabled={busy}
                        onClick={() => save(null)}
                    >
                        撤销摘要
                    </Button>
                </>
            )}
            {!path ? (
                load ? (
                    <p role="status">
                        {remote.loading
                            ? "读取当前分支…"
                            : remote.error ||
                              "分支变化或尚未生成完毕，请刷新。"}
                    </p>
                ) : (
                    <Button onClick={() => setLoad(true)}>
                        加载完整路径以审阅
                    </Button>
                )
            ) : !selected ? (
                <p>当前分支没有可摘要的消息。</p>
            ) : (
                <>
                    <Select
                        items={items}
                        value={selected.value}
                        onValueChange={(v) => {
                            if (v) edit(v, "");
                        }}
                    >
                        <SelectTrigger aria-label="摘要覆盖范围">
                            {selected.label}
                        </SelectTrigger>
                        <SelectContent>
                            {items.map((item) => (
                                <SelectItem key={item.value} value={item.value}>
                                    {item.label}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <Button
                        variant="ghost"
                        disabled={busy}
                        onClick={() =>
                            edit(selected.value, summaryCandidate(path, selected.value))
                        }
                    >
                        本地生成摘录（替换编辑内容）
                    </Button>
                    <Textarea
                        aria-label="审阅阶段摘要"
                        rows={6}
                        maxLength={20000}
                        value={text}
                        onValueChange={(value) => edit(selected.value, value)}
                    />
                    <Button
                        disabled={busy || !text.trim()}
                        onClick={() =>
                            save({
                                throughId: selected.value,
                                text: text.trim(),
                            })
                        }
                    >
                        确认并保存摘要
                    </Button>
                </>
            )}
        </div>
    );
}
