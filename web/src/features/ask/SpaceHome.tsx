import { type ReactNode, useState } from "react";
import { useAiAccess } from "./ai-access.tsx";
import type {
    AiSpace,
    SpaceConversation,
    SpaceSummary,
    SpaceDecision,
    SpaceRemovalImpact,
} from "@shared/ai/spaces.ts";
import type { HistoryPage } from "@shared/ai/search.ts";
import { Button } from "../../components/ui/button.tsx";
import { Switch } from "../../components/ui/switch.tsx";
import { Input } from "../../components/ui/input.tsx";
import { Textarea } from "../../components/ui/textarea.tsx";
import {
    AlertDialog,
    AlertDialogContent,
    AlertDialogTitle,
    AlertDialogDescription,
    AlertDialogCancel,
    AlertDialogAction,
    AlertDialogFooter,
} from "../../components/ui/alert-dialog.tsx";
import { api, json } from "../../lib/api.ts";
import { PurposeDefaultsSettings } from "../ai-settings/PurposeDefaultsSettings.tsx";
import { SpaceSources } from "./SpaceSources.tsx";
import { useSourceEpoch } from "./SourcePicker.tsx";
import { MemoryPanel } from "./MemoryPanel.tsx";
import type { SpaceState } from "./SpaceNavigator.tsx";
import { spaceUrl, useSpaceResource } from "./space-resource.ts";
import { useConversationKeys, useVisibleConversations } from "./useVisibleConversations.tsx";
import { ConversationTime, useRepeatedTitles } from "./ConversationTime.tsx";
import "./spaces.css";

interface SpaceHomeProps {
    state: SpaceState;
    spaceId: string;
    onOpenConversation: (id: string, messageId?: string) => void;
    onNewConversation: (space: AiSpace, prompt: string) => void | Promise<void>;
    onClose: () => void;
    sources?: ReactNode;
    results?: ReactNode;
}
export function SpaceHome(props: SpaceHomeProps) {
    return <SpaceView key={JSON.stringify([props.state.userId, props.spaceId])} {...props} />;
}
function SpaceView({
    spaceId,
    state,
    onOpenConversation,
    onNewConversation,
    onClose,
    sources,
    results,
}: SpaceHomeProps) {
    const can = useAiAccess();
    const canWrite = can("spaces", "write");
    const space = state.spaces.find((item) => item.id === spaceId);
    const [prompt, setPrompt] = useState("");
    const [draft, setDraft] = useState<SpaceSummary>();
    const [query, setQuery] = useState("");
    const [term, setTerm] = useState("");
    const [cursor, setCursor] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [deleting, setDeleting] = useState<SpaceRemovalImpact>();
    const root = spaceUrl(spaceId);
    const [showDecisions, setShowDecisions] = useState(false);
    const [showSources, setShowSources] = useState(false);
    const sourceEpoch = useSourceEpoch();
    const decisions = useSpaceResource<SpaceDecision[]>(
        showDecisions && space ? root + "/decisions" : null,
        state.epoch,
        String(sourceEpoch),
    );
    const list = useSpaceResource<SpaceConversation[]>(
        space && !term ? root + "/conversations" : null,
        state.epoch,
    );
    const repeatedTitles = useRepeatedTitles(list.data);
    const { items, boundary, expand } = useVisibleConversations(list.data, spaceId);
    const onBoundaryKeyDown = useConversationKeys("[data-ask-space-home-conversation]", expand);
    const search = useSpaceResource<HistoryPage>(
        space && term
            ? "/api/ai/search?" +
                  new URLSearchParams({
                      spaceId,
                      query: term,
                      ...(cursor ? { cursor } : {}),
                  })
            : null,
        state.epoch,
    );
    const repeatedHits = useRepeatedTitles(search.data?.items);
    async function run(operation: () => Promise<void>) {
        if (busy) return;
        setError("");
        setBusy(true);
        try {
            await operation();
        } catch (e) {
            setError(e instanceof Error ? e.message : "操作失败");
        } finally {
            setBusy(false);
        }
    }
    return (
        <section className="ask-spaces ask-space-home" data-ask-space={spaceId} onKeyDown={onBoundaryKeyDown}>
            <header className="ask-space-line">
                <h2>
                    {space?.name ??
                        (state.loading
                            ? "加载中…"
                            : state.error
                              ? "加载失败"
                              : "空间已移除")}
                </h2>
                <Button variant="ghost" onClick={onClose}>
                    返回
                </Button>
            </header>
            {state.error && <Button onClick={state.refresh}>重新加载</Button>}
            {error && <p role="alert">{error}</p>}
            {space?.instruction && (
                <details className="ask-space-section">
                    <summary>空间说明 · 本空间对话的共同要求</summary>
                    <p>{space.instruction}</p>
                </details>
            )}
            {can("spaces", "send") && can("chat", "send") && (
                <form
                    className="ask-space-stack"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (space)
                            void run(async () => {
                                await onNewConversation(space, prompt.trim());
                            });
                    }}
                >
                    <Textarea
                        rows={3}
                        value={prompt}
                        onValueChange={setPrompt}
                        aria-label="在空间内新建对话"
                        placeholder="写下问题，或新建对话后添加附件"
                    />
                    <div className="ask-space-line">
                        <small>
                            {space &&
                                (space.historySearch
                                    ? "允许检索同空间其他对话"
                                    : "不读取其他对话历史")}
                        </small>
                        <Button
                            variant="default"
                            type="submit"
                            data-ask-action="space-chat"
                            data-agent-confirm={prompt.trim() ? "发送空间问题" : undefined}
                            disabled={busy || !space}
                        >
                            {prompt.trim() ? "发送" : "新建对话"}
                        </Button>
                    </div>
                </form>
            )}
            {(space || state.loading || (state.error && !state.unavailable)) && (
                <details
                    className="ask-space-section"
                    onToggle={(event) => {
                        if (event.currentTarget.open) setShowSources(true);
                    }}
                >
                    <summary data-ask-action="space-sources">
                        参考资料{space ? " · " + space.sourceCount : ""}
                    </summary>
                    {showSources &&
                        (sources ?? <SpaceSources spaceId={spaceId} paused={!space} />)}
                </details>
            )}
            {(space || state.loading) && (
                <>
                    <details
                        className="ask-space-section"
                        onToggle={(event) => {
                            if (event.currentTarget.open)
                                setShowDecisions(true);
                        }}
                    >
                        <summary>
                            记忆与决定
                        </summary>
                        {decisions.error && (
                            <Button onClick={decisions.refresh}>
                                决定加载失败，重试
                            </Button>
                        )}
                        {decisions.data?.map((item) => (
                            <article className="ask-space-item" key={item.id}>
                                <small>本对话决定 · 不共享给其他对话</small>
                                <strong>{item.topic}</strong>
                                <p>{item.content}</p>
                                <Button
                                    variant="link"
                                    onClick={() =>
                                        onOpenConversation(
                                            item.conversationId,
                                            item.sourceMessageId ?? undefined,
                                        )
                                    }
                                >
                                    {item.title}
                                </Button>
                            </article>
                        ))}
                        {showDecisions && (
                            <MemoryPanel
                                spaceId={spaceId}
                                epoch={state.epoch}
                                onOpenConversation={onOpenConversation}
                            />
                        )}
                    </details>
                    {results && (
                        <details className="ask-space-section">
                            <summary>成果</summary>
                            {results}
                        </details>
                    )}
                    <details
                        className="ask-space-section"
                        onToggle={(event) => {
                            if (event.currentTarget.open && space && !draft)
                                setDraft(space);
                        }}
                    >
                        <summary>空间设置</summary>
                        {canWrite && draft && (
                            <form
                                className="ask-space-stack"
                                onSubmit={(event) => {
                                    event.preventDefault();
                                    void run(async () => {
                                        const updated = await api<AiSpace>(
                                            root,
                                            json("PATCH", {
                                                expectedRevision:
                                                    draft.revision,
                                                name: draft.name,
                                                instruction: draft.instruction,
                                                historySearch:
                                                    draft.historySearch,
                                                toolPreference:
                                                    draft.toolPreference,
                                            }),
                                        );
                                        setDraft({ ...draft, ...updated });
                                        state.refresh();
                                    });
                                }}
                            >
                                <label>
                                    名称
                                    <Input
                                        required
                                        maxLength={100}
                                        disabled={busy}
                                        value={draft.name}
                                        onValueChange={(value) =>
                                            setDraft({
                                                ...draft,
                                                name: value,
                                            })
                                        }
                                    />
                                </label>
                                <label>
                                    空间说明（本空间共同要求）
                                    <Textarea
                                        rows={4}
                                        maxLength={8000}
                                        disabled={busy}
                                        value={draft.instruction}
                                        onValueChange={(value) =>
                                            setDraft({
                                                ...draft,
                                                instruction: value,
                                            })
                                        }
                                    />
                                </label>
                                <small>移出后不再继承空间说明。本对话要求请在对话内设置。</small>
                                <label className="ask-space-line">
                                    允许检索同空间其他对话
                                    <Switch
                                        disabled={busy}
                                        checked={draft.historySearch}
                                        onCheckedChange={(checked) =>
                                            setDraft({
                                                ...draft,
                                                historySearch: checked,
                                            })
                                        }
                                    />
                                </label>
                                <label className="ask-space-line">
                                    禁止使用工具
                                    <Switch
                                        disabled={busy}
                                        checked={draft.toolPreference === "off"}
                                        onCheckedChange={(checked) =>
                                            setDraft({
                                                ...draft,
                                                toolPreference: checked
                                                    ? "off"
                                                    : "ask",
                                            })
                                        }
                                    />
                                </label>
                                <small>
                                    修改从下一轮生效。关闭历史检索不删除原消息。解除工具限制不代表授权。

                                </small>
                                {space && space.revision !== draft.revision && (
                                    <Button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => setDraft(space)}
                                    >
                                        设置已变更，载入新版
                                    </Button>
                                )}
                                <div className="ask-space-line">
                                    <Button
                                        type="submit"
                                        variant="default"
                                        disabled={
                                            busy ||
                                            space?.revision !== draft.revision
                                        }
                                    >
                                        保存
                                    </Button>
                                </div>
                            </form>
                        )}
                        {canWrite && can("models", "write") && draft && (
                            <PurposeDefaultsSettings
                                key={state.epoch}
                                spaceId={spaceId}
                            />
                        )}
                        {space && (
                            <Button
                                variant="ghost-danger"
                                type="button"
                                disabled={busy || !space}
                                onClick={() =>
                                    run(async () =>
                                        setDeleting(
                                            await api<SpaceRemovalImpact>(
                                                root + "/impact",
                                                { cache: "no-store" },
                                            ),
                                        ),
                                    )
                                }
                            >
                                删除空间
                            </Button>
                        )}
                    </details>
                </>
            )}
            <form
                className="ask-space-line"
                onSubmit={(event) => {
                    event.preventDefault();
                    setTerm(query.trim());
                    setCursor("");
                }}
            >
                <Input
                    variant="search"
                    aria-label="搜索空间内对话"
                    placeholder="搜索空间内对话"
                    value={query}
                    onValueChange={(value) => {
                        setQuery(value);
                        if (!value) {
                            setTerm("");
                            setCursor("");
                        }
                    }}
                />
                <Button type="submit" disabled={!space}>
                    搜索
                </Button>
            </form>
            {(list.loading || search.loading) && <small>加载中…</small>}
            {(list.error || search.error) && (
                <Button onClick={term ? search.refresh : list.refresh}>
                    加载失败，重试
                </Button>
            )}
            {list.data?.length === 0 && <small>暂无对话</small>}
            {items?.map((item) => (
                <Button
                    variant="ghost"
                    className="ask-space-result"
                    key={item.id}
                    title={item.title}
                    data-ask-space-home-conversation={item.id}
                    onClick={() => onOpenConversation(item.id)}
                >
                    <span>{item.title}</span>
                    {repeatedTitles.has(item.title) && <ConversationTime value={item.updatedAt} />}
                </Button>
            ))}
            {boundary}
            {expand && (
                <Button variant="ghost" size="sm" onClick={expand}>
                    显示更多对话
                </Button>
            )}
            {search.data && <small>{search.data.total} 个匹配结果</small>}
            {search.data?.items.map((hit) => (
                <Button
                    variant="ghost"
                    className="ask-space-result"
                    key={hit.conversationId + ":" + hit.messageId}
                    onClick={() =>
                        onOpenConversation(
                            hit.conversationId,
                            hit.messageId ?? undefined,
                        )
                    }
                >
                    <span>{hit.title}</span>
                    {hit.messageId && <small>{hit.role === "user" ? "提问" : "回答"}</small>}
                    {repeatedHits.has(hit.title) && <ConversationTime value={hit.createdAt} />}
                </Button>
            ))}
            {search.data?.nextCursor && (
                <Button
                    onClick={() => setCursor(search.data?.nextCursor ?? "")}
                >
                    下一页
                </Button>
            )}
            {cursor && (
                <Button onClick={() => setCursor("")}>返回第一页</Button>
            )}
            <AlertDialog
                open={!!deleting}
                onOpenChange={(open) => {
                    if (!open) setDeleting(undefined);
                }}
            >
                <AlertDialogContent>
                    <AlertDialogTitle>
                        删除“{deleting?.name}”？
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                        {deleting?.conversationCount}{" "}
                        个对话将恢复独立。移除空间说明、{deleting?.memoryCount}{" "}
                        条记忆和 {deleting?.sourceCount}{" "}
                        份资料关联。保留原文档、附件及已保存成果。专属文件将失去访问入口，请先在参考资料中下载原件。
                    </AlertDialogDescription>
                    {!!deleting?.sourceCount && (
                        <a href={root + "/sources/export"} download>
                            导出可用资料与提取文本
                        </a>
                    )}
                    <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction
                            onClick={() => {
                                if (deleting)
                                    void run(async () => {
                                        await api(
                                            root,
                                            json("DELETE", {
                                                expectedRevision:
                                                    deleting.revision,
                                                token: deleting.token,
                                            }),
                                        );
                                        state.refresh();
                                        onClose();
                                    });
                            }}
                        >
                            删除
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </section>
    );
}
