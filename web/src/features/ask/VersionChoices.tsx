import { useEffect, useState } from "react";
import type { ContextEntry, ContextReference, ContextSelection } from "@shared/ai/context.ts";
import type { SourceVersion } from "@shared/ai/sources.ts";
import { Button } from "../../components/ui/button.tsx";
import { api } from "../../lib/api.ts";
import { asSelection } from "./SourcePicker.tsx";
import { useSpaceResource } from "./space-resource.ts";

export function useContextEntries(body: string | undefined, scope: string) {
    const [result, setResult] = useState<{ body: string; scope: string; entries: ContextEntry[] }>();
    useEffect(() => {
        if (!body) return;
        const controller = new AbortController();
        const { signal } = controller;
        void api<ContextEntry[]>("/api/ai/context/references", { method: "POST", body, signal }).then(
            (entries) => { if (!signal.aborted) setResult({ body, scope, entries }); },
            () => { if (!signal.aborted) setResult(undefined); },
        );
        return () => controller.abort();
    }, [body, scope]);
    return result && result.body === body && result.scope === scope ? result.entries : undefined;
}

interface Props {
    conversationId?: string;
    spaceId: string | null;
    selection: ContextSelection;
    epoch: number;
    onChange: (patch: ContextSelection) => void;
}

export function VersionChoices({ conversationId, spaceId, selection, epoch, onChange }: Props) {
    const { references = [], sources = [] } = selection;
    const documents = references.filter((r) => r.type === "document" && r.start === undefined && r.end === undefined);
    const lookup = documents.length ? JSON.stringify({
        conversationId, spaceId,
        context: { references: documents.map(({ type, id }) => ({ type, id })) },
    }) : undefined;
    const entries = useContextEntries(lookup, String(epoch));
    const current = useSpaceResource<SourceVersion[]>(
        sources.length || references.some((r) => r.type === "source") ? "/api/ai/sources" : null,
        epoch, JSON.stringify([conversationId, spaceId]),
    );
    function latest(id: string) {
        return current.data?.find((v) => v.sourceId === id && v.current && v.available && (!spaceId || v.spaceId === spaceId));
    }
    function replace(ref: ContextReference, next: ContextReference) {
        onChange({ references: references.map((r) => r === ref ? next : r) });
    }
    function update(v: SourceVersion, versionId: string, apply: () => void) {
        return <Button key={`${v.sourceId}:${versionId}`} data-ask-update-version={v.sourceId} onClick={apply}>
            改用 {v.title} v{v.version}
        </Button>;
    }
    return <>
        {references.some((r) => r.type === "document" && r.start !== undefined) && (
            <p>文档选段不能自动换版。请移除失效选段，在最新文档中重新选择。</p>
        )}
        {entries && documents.map((ref) => {
            const entry = entries.find((r) => r.type === ref.type && r.id === ref.id);
            if (!entry?.version || entry.version === ref.version) return null;
            return <Button key={ref.id} data-ask-update-version={ref.id}
                onClick={() => replace(ref, { ...ref, version: entry.version })}>
                改用 {entry.title} v{entry.version}
            </Button>;
        })}
        {sources.map((s) => {
            const v = latest(s.sourceId);
            if (!v || v.revision === s.revision) return null;
            return update(v, s.versionId, () => onChange({
                sources: [...sources.filter((item) => item !== s && item.versionId !== v.versionId), asSelection(v)],
            }));
        })}
        {references.map((ref) => {
            const v = ref.type === "source" && latest(ref.id);
            if (!v || v.revision === ref.revision) return null;
            return update(v, ref.versionId!, () => replace(ref, {
                ...ref, version: v.version, versionId: v.versionId, revision: v.revision,
            }));
        })}
    </>;
}
