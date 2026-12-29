import { closeHistory } from "@milkdown/prose/history";
import { Slice } from "@milkdown/prose/model";
import { documentAssetReferences } from "@shared/markdown.ts";
import { DOCUMENT_BODY_MAX_LENGTH } from "@shared/documents.ts";
import { api, json } from "../../lib/api.ts";
import { listDocumentAssets } from "./document-attachments-api.ts";
import type { MarkdownEditorHandle } from "../markdown-editor/types.ts";
import { captureDocumentWrite, runDocumentWrite } from "./document-readonly.ts";
import type { DocumentSession } from "./document-session-types.ts";
import { publishSourceEdit, spliceSourceBody } from "./document-replace.ts";

const SOURCE = "application/x-searcher-document";

export interface LinkRange {
    editor: MarkdownEditorHandle | null;
    source: HTMLTextAreaElement | null;
    from: number;
    to: number;
    revision: number;
    epoch: number;
}

function selectedMarkdown(range: LinkRange) {
    const { editor, source, from, to } = range;
    if (from === to) return;
    let text = source?.value.slice(from, to);
    if (editor) {
        const { state } = editor.view;
        const slice = state.selection.content();
        text = editor
            .serializeMarkdown(state.doc.copy(slice.content))
            .replace(/\n$/, "");
    }
    return text;
}

export function canCutWithoutSource(range: LinkRange) {
    const text = selectedMarkdown(range);
    return !text || (!assetUrl.test(text) && !documentAssetReferences(text).size);
}

export function copySelection(
    data: Pick<DataTransfer, "setData">,
    range: LinkRange,
    doc: { id: string; isLocked?: boolean } | null,
) {
    if (!doc || doc.isLocked) return false;
    const text = selectedMarkdown(range);
    if (!text) return false;
    data.setData("text/plain", text);
    data.setData(SOURCE, doc.id);
    return true;
}

const unknownSource =
    "无法核对附件来源，请从原文档重新复制完整的图片或附件链接";

// Markdown destinations may encode the scheme with entities or backslash escapes.
function mayContainAsset(text: string) {
    return text.includes("asset://") || /[&\\]/.test(text);
}

function checkAssets(before: string, after: string, fragment: string) {
    if (!mayContainAsset(after) && !mayContainAsset(fragment)) return;
    const final = documentAssetReferences(after);
    const pasted = documentAssetReferences(fragment);
    let existing: Set<string> | undefined;
    for (const id of final) {
        if (pasted.has(id)) continue;
        existing ??= documentAssetReferences(before);
        if (!existing.has(id)) throw new Error(unknownSource);
    }
    for (const id of pasted) {
        if (!final.has(id))
            throw new Error("此位置不支持附件，请在空行或源码模式粘贴");
    }
}

/** Preview and publish the same transaction. No failed paste should enter the undo stack. */
export function insertLinkContent(
    session: DocumentSession,
    range: LinkRange,
    markdown: string,
    preview = false,
) {
    const { editor, source, from, to } = range;
    const current = session.getSnapshot();
    if (
        current.revision !== range.revision ||
        current.editorEpoch !== range.epoch ||
        current.document?.locked
    ) {
        throw new Error("文档已变化，请重新选择位置");
    }
    if (source && source.isConnected && !source.readOnly) {
        const text = markdown.replace(/\r\n?/g, "\n");
        if (source.value !== current.body.replace(/\r\n?/g, "\n"))
            throw new Error("文档已变化，请重新选择位置");
        const body = spliceSourceBody(current.body, from, to, text);
        if (!session.beforeEdit({ body })) return false;
        checkAssets(current.body, body, text);
        if (!preview) {
            const doc = source.ownerDocument;
            const start = source.selectionStart;
            const end = source.selectionEnd;
            source.focus();
            if (doc.activeElement !== source)
                throw new Error("请返回源码编辑器重试");
            source.setSelectionRange(from, to);
            // Native input publishes through DocumentEditor's onChange, including undo.
            if (!publishSourceEdit(source, body, text)) {
                source.setSelectionRange(start, end);
                throw new Error("浏览器无法撤销此操作，请手动粘贴");
            }
        }
    } else if (editor && !editor.view.isDestroyed && editor.view.editable) {
        const { view } = editor;
        const tr = closeHistory(view.state.tr);
        if (markdown) {
            const parsed = editor.parseMarkdown(markdown);
            if (!parsed?.childCount)
                throw new Error("无法解析内容，请用源码模式粘贴");
            const inline =
                parsed.childCount === 1 &&
                parsed.firstChild?.type.name === "paragraph";
            const slice = inline
                ? Slice.maxOpen(parsed.content)
                : new Slice(parsed.content, 0, 0);
            tr.replaceRange(from, to, slice);
        } else {
            tr.deleteSelection();
        }
        const body = editor.serializeMarkdown(tr.doc);
        if (!session.beforeEdit({ body })) return false;
        checkAssets(current.body, body, markdown);
        if (!preview) {
            view.dispatch(tr.scrollIntoView());
            view.focus();
        }
    } else throw new Error("编辑器已切换，请重试");
    return true;
}

const assetUrl = /\/api\/documents\/[\w-]+\/assets\//i;

function completesAssetPath(range: LinkRange, text: string) {
    const { source, from, to } = range;
    if (!source) return false;
    const prefix = source.value.slice(0, from);
    const line =
        prefix.slice(prefix.lastIndexOf("\n") + 1) +
        text +
        source.value.slice(to).split("\n", 1)[0];
    const start = from - prefix.lastIndexOf("\n") - 1;
    for (const match of line.matchAll(
        /\/api\/documents\/[\w-]+\/assets\/[\w-]+/gi,
    )) {
        if (
            match.index < start + text.length &&
            match.index + match[0].length > start
        )
            return true;
    }
    return false;
}

export function handleLinkPaste(
    event: ClipboardEvent,
    userId: string,
    session: DocumentSession,
    range: LinkRange,
    alive: () => boolean,
    notify: (message: string) => void,
) {
    const data = event.clipboardData;
    if (!data) return;
    const sourceId = data.getData(SOURCE);
    const body = data.getData("text/plain");
    const html = data.getData("text/html");
    // Native ProseMirror cards can restore an ID without any Markdown or
    // source metadata. Never let parseDOM bypass the copy endpoint.
    if (
        /data-notes-attachment-card/i.test(html) ||
        (body && completesAssetPath(range, body)) ||
        (!sourceId &&
            (body.includes("asset://") ||
                html.includes("asset://") ||
                (mayContainAsset(body) && documentAssetReferences(body).size)))
    ) {
        event.preventDefault();
        event.stopPropagation();
        notify(unknownSource);
        return;
    }
    if (!sourceId && !assetUrl.test(html) && !assetUrl.test(body)) {
        // Clipboard managers can strip the source MIME type, leaving just an ID.
        const { source, from, to } = range;
        if (!source || !body || data.files.length) return;
        const after =
            source.value.slice(0, from) + body + source.value.slice(to);
        try {
            checkAssets(source.value, after, body);
        } catch {
            event.preventDefault();
            event.stopPropagation();
            notify(unknownSource);
        }
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    const target = session.getSnapshot().document;
    const id = target?.id ?? "";
    const writable = captureDocumentWrite(userId, id);
    async function paste() {
        if (!writable()) return;
        if (assetUrl.test(body) || assetUrl.test(html)) {
            throw new Error("无法核对附件来源，请从原文档重新复制");
        }
        if (body.length > DOCUMENT_BODY_MAX_LENGTH) {
            session.beforeEdit({ body });
            return;
        }
        const refs = mayContainAsset(body)
            ? documentAssetReferences(body)
            : null;
        if (!refs?.size) {
            if (body) insertLinkContent(session, range, body);
            return;
        }
        if (!sourceId || !target)
            throw new Error("请先保存目标文档，再从原文档复制附件");
        if (!insertLinkContent(session, range, body, true)) return;
        if (sourceId === id) {
            // MIME data is not proof of ownership. Existing references may include
            // staged files which intentionally do not appear in the public list.
            const owned = documentAssetReferences(session.getSnapshot().body);
            if ([...refs].some((asset) => !owned.has(asset))) {
                const assets = await listDocumentAssets(id);
                if (!alive() || !writable()) return;
                for (const asset of assets)
                    if (asset.documentId === id) owned.add(asset.assetId);
                if ([...refs].some((asset) => !owned.has(asset)))
                    throw new Error(unknownSource);
            }
            insertLinkContent(session, range, body);
            return;
        }
        notify("正在复制附件…");
        const copy = await runDocumentWrite(userId, id, () =>
            api<{ body: string }>(
                `/api/documents/${encodeURIComponent(id)}/copy-assets`,
                json("POST", { version: target.version, sourceId, body }),
            ),
        );
        // Retries can share a staged copy across tabs; only the server may expire it.
        try {
            if (!alive() || !writable()) return;
            const { document: latest, conflict } = session.getSnapshot();
            if (
                conflict ||
                latest?.id !== id ||
                latest.version !== target.version ||
                latest.isLocked !== target.isLocked
            ) {
                throw new Error("目标已变化，未插入附件，请重新粘贴");
            }
            const copied = documentAssetReferences(copy.body);
            if (
                copied.size !== refs.size ||
                [...refs].some((asset) => copied.has(asset))
            ) {
                throw new Error("附件未独立复制，请重新粘贴");
            }
            insertLinkContent(session, range, copy.body);
        } finally {
            if (alive()) notify("");
        }
    }
    return paste().catch((error: unknown) => {
        if (alive())
            notify(
                error instanceof Error ? error.message : "附件复制失败，请重试",
            );
    });
}
