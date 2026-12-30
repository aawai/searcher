import { Checkbox } from "../../components/ui/checkbox.tsx";
import { useEffect, useState } from "react";
import { useAiAccess } from "./ai-access.tsx";
import type { SourceSelection, SourceVersion } from "@shared/ai/sources.ts";
import type { SpaceSummary } from "@shared/ai/spaces.ts";
import { Button } from "../../components/ui/button.tsx";
import { useSpaceResource, spaceUrl } from "./space-resource.ts";
import {
    createDocumentEventSubscriptions,
    scheduleIdleConnect,
} from "../documents/document-event-subscriptions.ts";
import { subscribeAiEvents } from "./useAiEvents.ts";
import "./sources.css";

const listeners = new Map<() => void, boolean>();
let close: (() => void) | undefined;
export function useSourceEpoch(includeConversations = false) {
    const [epoch, setEpoch] = useState(0);
    useEffect(() => {
        const refresh = () => setEpoch((x) => x + 1);
        listeners.set(refresh, includeConversations);
        if (!close && typeof EventSource !== "undefined") {
            const notifyAll = () => {
                for (const notify of listeners.keys()) notify();
            };
            const unsubscribe = subscribeAiEvents((event) => {
                if (["source", "reset", "space"].includes(event.kind))
                    notifyAll();
                else if (event.kind === "conversation") {
                    for (const [notify, subscribed] of listeners)
                        if (subscribed) notify();
                }
            });
            const documents = createDocumentEventSubscriptions(undefined, {
                scheduleConnect: scheduleIdleConnect,
            });
            documents.subscribeAll(notifyAll);
            documents.subscribeLock(notifyAll);
            close = () => {
                unsubscribe();
                documents.dispose();
            };
        }
        window.addEventListener("searcher:auth-expired", refresh);
        return () => {
            listeners.delete(refresh);
            window.removeEventListener("searcher:auth-expired", refresh);
            if (!listeners.size) {
                close?.();
                close = undefined;
            }
        };
    }, [includeConversations]);
    return epoch;
}
export function asSelection({
    sourceId,
    versionId,
    revision,
}: SourceSelection): SourceSelection {
    return { sourceId, versionId, revision };
}
export function downloadUrl(v: SourceVersion) {
    return `${spaceUrl(v.spaceId)}/sources/${encodeURIComponent(v.sourceId)}/${encodeURIComponent(v.versionId)}/download`;
}
export function SourcePicker({
    spaceId,
    value,
    onChange,
    uniqueVersions = false,
}: {
    spaceId: string | null;
    uniqueVersions?: boolean;
    value: SourceSelection[];
    onChange: (items: SourceSelection[]) => void;
}) {
    const epoch = useSourceEpoch();
    const can = useAiAccess();
    const canSelect = can("knowledge", "send") && can("chat", "send");
    const sources = useSpaceResource<SourceVersion[]>("/api/ai/sources", epoch);
    const spaces = useSpaceResource<SpaceSummary[]>(
        spaceId ? null : "/api/ai/spaces",
        epoch,
    );
    const options =
        sources.data?.filter((v) => !spaceId || v.spaceId === spaceId) ?? [];
    const [expanded, setExpanded] = useState("");
    function unavailable(s: SourceSelection) {
        return (
            <Button
                key={`${s.sourceId}:${s.versionId}`}
                onClick={() => onChange(value.filter((v) => v !== s))}
            >
                移除已变更或不可用的版本
            </Button>
        );
    }
    function choice(v: SourceVersion) {
        const otherLink = (s: SourceSelection) =>
            s.sourceId !== v.sourceId || s.versionId !== v.versionId;
        const checked = value.some(
            (s) => !otherLink(s) && s.revision === v.revision,
        );
        const duplicate = uniqueVersions && value.some(
            (s) => s.versionId === v.versionId && s.sourceId !== v.sourceId,
        );
        return (
            <label
                className="source-choice"
                key={`${v.sourceId}:${v.versionId}`}
                data-ask-source={v.versionId}
            >
                <Checkbox
                    checked={checked}
                    disabled={!checked && (duplicate || !canSelect || v.available === false)}
                    onCheckedChange={() =>
                        onChange(
                            checked
                                ? value.filter(otherLink)
                                : [...value.filter(otherLink), asSelection(v)],
                        )
                    }
                />
                <span>
                    {v.title} · v{v.version}
                    {v.available === false && " · 不可用"}
                    {duplicate && " · 已通过另一处资料选择同一版本"}
                    {!!v.gaps?.length && (
                        <small>内容有缺口：{v.gaps.join("；")}</small>
                    )}
                    <small>
                        {!spaceId &&
                            spaces.data?.find((s) => s.id === v.spaceId)
                                ?.name}{" "}
                        {v.kind === "image"
                            ? "参考图 · 未识别文字"
                            : v.generated
                              ? "AI 转述 · 不作为独立证据"
                              : v.characters + " 字"}
                    </small>
                </span>
            </label>
        );
    }
    return (
        <div className="ask-sources">
            {sources.error ? (
                <Button onClick={sources.refresh}>资料加载失败，重试</Button>
            ) : sources.loading ? (
                <small>正在读取资料…</small>
            ) : !options.length ? (
                <small>
                    {can("spaces", "write") && can("knowledge", "write")
                        ? "暂无可用资料，请先在空间中添加。"
                        : "暂无可用资料。"}
                </small>
            ) : null}
            {options.map((v) => (
                <div key={v.sourceId}>
                    {!v.current && v.available && (
                        <small>当前版不可用，以下为可用历史版本</small>
                    )}
                    {choice(v)}
                    {v.version > 1 && (
                        <Button
                            variant="ghost"
                            aria-label={"历史版本：" + v.title}
                            aria-expanded={expanded === v.sourceId}
                            onClick={() =>
                                setExpanded(
                                    expanded === v.sourceId ? "" : v.sourceId,
                                )
                            }
                        >
                            历史版本
                        </Button>
                    )}
                    {v.version > 1 && (
                        <SourceHistory
                            current={v}
                            expanded={expanded === v.sourceId}
                            selected={value.filter((s) =>
                                s.sourceId === v.sourceId && s.revision === v.revision &&
                                s.versionId !== v.versionId,
                            )}
                            epoch={epoch}
                            choice={choice}
                            unavailable={unavailable}
                        />
                    )}
                </div>
            ))}
            {sources.data &&
                value
                    .filter(
                        (s) =>
                            !options.some(
                                (v) =>
                                    v.sourceId === s.sourceId &&
                                    v.revision === s.revision &&
                                    (v.versionId === s.versionId || v.version > 1),
                            ),
                    )
                    .map(unavailable)}
        </div>
    );
}

function SourceHistory({ current, expanded, selected, epoch, choice, unavailable }: {
    current: SourceVersion;
    expanded: boolean;
    selected: SourceSelection[];
    epoch: number;
    choice: (version: SourceVersion) => React.ReactNode;
    unavailable: (selection: SourceSelection) => React.ReactNode;
}) {
    const history = useSpaceResource<SourceVersion[]>(
        expanded || selected.length
            ? "/api/ai/sources/" + encodeURIComponent(current.sourceId) + "/history"
            : null,
        epoch,
    );
    if (history.loading) return <small>读取中…</small>;
    if (history.error) return <Button onClick={history.refresh}>重试</Button>;
    if (!history.data) return null;
    const available = history.data.filter((h) =>
        h.sourceId === current.sourceId && h.revision === current.revision &&
        h.versionId !== current.versionId && h.available,
    );
    return (
        <>
            {expanded && available.map(choice)}
            {selected.filter((s) => !available.some((v) => v.versionId === s.versionId))
                .map(unavailable)}
        </>
    );
}
