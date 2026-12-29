import { posix } from "node:path";
import { documentBindings, documentHref } from "../../shared/document-links.ts";
import type {
    DocumentImportItem,
    DocumentImportOptions,
    DocumentImportPreview,
} from "../../shared/document-import.ts";
import {
    DOCUMENT_JSON_MAX_BYTES,
    DOCUMENT_MAX_ASSETS_PER_DOC,
    DOCUMENT_TITLE_MAX_LENGTH,
} from "../../shared/documents.ts";
import {
    documentAssetReferences,
    documentDisplayTitle,
} from "../documents/markdown.ts";
import { type UploadAssetInput, validateAsset } from "../documents/assets.ts";
import {
    checkDocumentCount,
    decode,
    ImportError,
    MAX_MANIFEST_BYTES,
    requireImport,
} from "./archive.ts";
import {
    destinations,
    digest,
    internalAssetUrl,
    type Manifest,
    type PackageDoc,
    PERSONAL_ASSET_DIR,
    PERSONAL_EXPORT_MARKER,
    readManifest,
} from "./package.ts";

export interface SourceFolder {
    id: string;
    name: string;
}
export interface Source {
    item: DocumentImportItem;
    title: string | null;
    body: string;
    folders: SourceFolder[];
    assets: Map<string, UploadAssetInput & { mounted: boolean }>;
    urls: Map<number, string>;
    manifestDoc?: PackageDoc;
}

export function fail(item: DocumentImportItem, message: string) {
    if (item.status === "ready") {
        item.status = "failed";
        item.message = message;
    }
}

export function render(
    source: Source,
    sources: Map<string, Source>,
    assets: Map<string, string>,
) {
    if (!source.urls.size && !assets.size) return source.body;
    const expected: string[] = [];
    const body = destinations(source.body, (url, index) => {
        const path = source.urls.get(index);
        if (!path) return url;
        if (assets.has(path)) return `asset://${assets.get(path)}`;
        const target = sources.get(path);
        requireImport(target, "链接目标缺失");
        const hash = url.indexOf("#");
        let section: string | null = null;
        if (hash >= 0) {
            try {
                section = decodeURIComponent(url.slice(hash + 1));
            } catch {
                throw new ImportError("章节链接编码无效");
            }
        }
        const href = documentHref(target.item.targetId, section);
        expected.push(href);
        return href;
    });
    const bindings = documentBindings(body);
    requireImport(
        bindings.length === expected.length &&
            bindings.every(
                ({ id, section }, i) => documentHref(id, section) === expected[i],
            ),
        "无法绑定文档链接，请使用行内 Markdown 链接",
    );
    if (assets.size) {
        const refs = documentAssetReferences(body);
        // Unused definitions map to destinations without holding the asset.
        for (const asset of source.manifestDoc?.assets ?? []) {
            requireImport(
                asset.listed !== refs.has(assets.get(asset.path)!),
                `清单附件引用不符：${asset.name}`,
            );
        }
        for (const [path, id] of assets) {
            requireImport(
                source.assets.get(path)?.mounted || refs.has(id),
                "正文无法持有附件：" + path,
            );
        }
    }
    return body;
}

function folderChain(
    path: string,
    folders: Map<string, SourceFolder>,
    stripNotes: boolean,
) {
    const parts = path.split("/").slice(0, -1);
    let prefix = "";
    const result: SourceFolder[] = [];
    for (const name of parts) {
        prefix = prefix ? `${prefix}/${name}` : name;
        if (stripNotes && prefix === "notes") continue;
        result.push(folders.get(prefix) ?? { id: prefix, name });
    }
    return result;
}

function resolvePath(path: string, url: string) {
    if (!url || url.startsWith("#")) return;
    if (/^[a-z][a-z\d+.-]*:/i.test(url) || url.startsWith("/")) return;
    const raw = url.split(/[?#]/, 1)[0];
    if (!raw) return;
    let relative: string;
    try {
        relative = decodeURIComponent(raw);
    } catch {
        throw new ImportError("链接编码无效");
    }
    const target = posix.join(posix.dirname(path), relative);
    requireImport(
        !relative.startsWith("/") &&
            !relative.includes("\\") &&
            target !== ".." &&
            !target.startsWith("../"),
        "附件或链接超出选择范围",
    );
    return target;
}

const imageTypes: Record<string, string> = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
};

function loadAsset(
    path: string,
    bytes: Uint8Array | undefined,
    entry?: PackageDoc["assets"][number],
) {
    requireImport(bytes, `缺少附件：${path}`);
    if (entry)
        requireImport(
            bytes.length === entry.size && digest(bytes) === entry.sha256,
            `附件校验不符：${path}`,
        );
    const mimeType =
        entry?.mimeType ?? imageTypes[posix.extname(path).toLowerCase()] ?? "";
    const asset = {
        bytes,
        originalName: entry?.name ?? posix.basename(path),
        kind: entry?.kind,
        mimeType,
        mounted: entry?.mounted ?? false,
    };
    validateAsset(asset);
    return asset;
}

function personalManifest(bytes: Uint8Array) {
    if (bytes.byteLength > MAX_MANIFEST_BYTES) return false;
    try {
        const data = JSON.parse(decode(bytes));
        return (
            data?.version === 2 &&
            Array.isArray(data.directories) &&
            Array.isArray(data.documents)
        );
    } catch {
        // Ordinary directories may contain unrelated documents.json files.
        return false;
    }
}

function personalBookmarks(bytes: Uint8Array | undefined) {
    return (
        bytes !== undefined &&
        new TextDecoder().decode(bytes.subarray(-PERSONAL_EXPORT_MARKER.length)) ===
            PERSONAL_EXPORT_MARKER
    );
}

export function plan(
    entries: Map<string, Uint8Array>,
    options: DocumentImportOptions,
) {
    const preview: DocumentImportPreview = {
        batchId: options.batchId,
        previewId: crypto.randomUUID(),
        notebookId: options.notebookId ?? null,
        warnings: [],
        items: [],
        manifest: "absent",
    };
    const sources = new Map<string, Source>();
    const bytes = entries.get("documents.json");
    let manifest: Manifest | undefined;
    if (bytes && options.plain) preview.manifest = "ignored";
    else if (bytes) {
        try {
            manifest = readManifest(entries, bytes);
            preview.manifest = "valid";
        } catch {
            preview.manifest = "invalid";
            preview.warnings.push(
                "清单与文件不符，请修复或明确改按普通 Markdown 重新预览",
            );
            return { preview, sources };
        }
    }
    const choices = new Map(options.choices?.map((c) => [c.path, c]));
    const folders = new Map(
        manifest?.directories.map((folder) => [folder.path, folder]),
    );
    const docs = new Map<string, PackageDoc | undefined>(
        manifest?.documents.map((doc) => [doc.path, doc]),
    );
    const ids = new Map(manifest?.documents.map((doc) => [doc.id, doc.path]));
    const used = new Set(["documents.json", "bookmarks.html"]);
    // Plain mode ignores bindings, not the personal package's import boundary.
    const personal =
        !!manifest ||
        personalBookmarks(entries.get("bookmarks.html")) ||
        (!!bytes && personalManifest(bytes));
    if (!manifest) {
        for (const [path, file] of entries) {
            // Never interpret an attachment (including a previous export's
            // documents.json) as package metadata outside the document tree.
            if (
                personal &&
                (!path.startsWith("notes/") ||
                    path.includes(`/${PERSONAL_ASSET_DIR}/`))
            )
                continue;
            // Detect wrapped exports even alongside unrelated system files.
            // Without either identifier, directory names alone are ordinary
            // Markdown content, not evidence of a personal export.
            if (
                (path.endsWith("/bookmarks.html") && personalBookmarks(file)) ||
                (path.endsWith("/documents.json") && personalManifest(file))
            )
                throw new ImportError(
                    "个人导出包不能嵌套，请选择原 ZIP 或直接打包导出目录内的文件",
                );
            if (/\.(?:md|markdown)$/i.test(path)) docs.set(path, undefined);
        }
    }
    checkDocumentCount(docs.size);
    for (const [path, doc] of docs) {
        used.add(path);
        const choice = choices.get(path);
        const title = doc
            ? doc.title
            : posix.basename(path, posix.extname(path));
        const chain = folderChain(path, folders, personal);
        const item: DocumentImportItem = {
            path,
            title: title ?? "",
            emptyTitle: !title,
            directory: chain.map((f) => f.name).join(" / "),
            targetId:
                choice?.action === "overwrite"
                    ? (choice.targetId ?? "")
                    : crypto.randomUUID(),
            group: 0,
            dependencies: [],
            status: choice?.action === "skip" ? "skipped" : "ready",
            action: choice?.action ?? "create",
            conflicts: [],
            attachments: doc?.assets.length ?? 0,
        };
        const source: Source = {
            item,
            title,
            folders: chain,
            body: "",
            assets: new Map(),
            urls: new Map(),
            manifestDoc: doc,
        };
        sources.set(path, source);
        preview.items.push(item);
        const deps = new Set<string>();
        try {
            const file = entries.get(path);
            requireImport(file, `文档缺失：${path}`);
            requireImport(
                file.byteLength <= DOCUMENT_JSON_MAX_BYTES,
                "正文超过大小限制",
            );
            const text = decode(file);
            source.body = doc
                ? text.slice(doc.prefix.length, text.length - doc.suffix.length)
                : text;
            requireImport(
                !source.body.includes("\0") &&
                    item.title.length <= DOCUMENT_TITLE_MAX_LENGTH,
                "文档含无效字符或标题、正文超限",
            );
            item.title = documentDisplayTitle(title, source.body);
            const assets = new Map(doc?.assets.map((a) => [a.path, a]));
            const referenced = new Set<string>();
            let count = 0;
            destinations(source.body, (url, index) => {
                count++;
                requireImport(
                    !/^(?:asset:|\/documents\/)/i.test(url) &&
                        !internalAssetUrl(url),
                    "不支持直接绑定原账户链接或附件",
                );
                const slot = doc?.links[index];
                if (slot === null) return url;
                const target = resolvePath(path, url);
                if (doc) {
                    requireImport(
                        slot &&
                            target &&
                            ("documentId" in slot
                                ? target === ids.get(slot.documentId)
                                : target === slot.assetPath &&
                                  assets.has(target)),
                        "清单链接不符",
                    );
                }
                if (!target) return url;
                requireImport(
                    !personal || target.startsWith("notes/"),
                    "个人导出包只能迁入文档目录内的文件",
                );
                if (docs.has(target)) deps.add(target);
                else referenced.add(target);
                source.urls.set(index, target);
                return url;
            });
            if (doc) {
                requireImport(!doc.unresolved, "原文档含无法导出的附件");
                requireImport(doc.links.length === count, "清单链接不符");
                for (const p of referenced)
                    requireImport(assets.has(p), `清单缺少附件：${p}`);
            }
            const paths = doc ? assets.keys() : referenced.values();
            item.attachments = doc?.assets.length ?? referenced.size;
            let files = 0;
            for (const p of paths) {
                used.add(p);
                const asset = loadAsset(p, entries.get(p), assets.get(p));
                source.assets.set(p, asset);
                if (
                    asset.kind === "file" ||
                    (!asset.kind && !asset.mimeType.startsWith("image/"))
                )
                    files++;
            }
            requireImport(
                files <= DOCUMENT_MAX_ASSETS_PER_DOC,
                "当前附件超过 50 个",
            );
        } catch (error) {
            fail(item, error instanceof Error ? error.message : "文件无法读取");
        }
        item.dependencies = [...deps];
    }
    for (const path of entries.keys()) {
        if (
            !used.has(path) &&
            !(personal && /^(conversations|sources)\//.test(path))
        )
            preview.warnings.push(`未迁入不支持或未引用的文件：${path}`);
    }
    const titles = new Map<string, string[]>();
    for (const item of preview.items) {
        const paths = titles.get(item.title) ?? [];
        paths.push(item.path);
        titles.set(item.title, paths);
    }
    for (const [title, paths] of titles) {
        if (paths.length > 1)
            preview.warnings.push(
                `批次内同名《${title}》：${paths.join("、")}，默认分别新建`,
            );
    }
    if (!sources.size) preview.warnings.push("没有可迁入的 Markdown 文档");
    return { preview, sources };
}

// Tarjan emits sinks first: each dependency is committed before any caller.
export function commitOrder(sources: Map<string, Source>) {
    const stack: Source[] = [];
    const open = new Set<Source>();
    const groups: Source[][] = [];
    const indices = new Map<Source, number>();
    function visit(source: Source): number {
        const index = indices.size;
        indices.set(source, index);
        let low = index;
        stack.push(source);
        open.add(source);
        for (const path of source.item.dependencies) {
            const dep = sources.get(path)!;
            if (!indices.has(dep)) low = Math.min(low, visit(dep));
            else if (open.has(dep)) low = Math.min(low, indices.get(dep)!);
        }
        if (index === low) {
            const group: Source[] = [];
            let member: Source;
            do {
                member = stack.pop()!;
                member.item.group = groups.length + 1;
                open.delete(member);
                group.push(member);
            } while (member !== source);
            groups.push(group);
        }
        return low;
    }
    for (const source of sources.values())
        if (!indices.has(source)) visit(source);
    return groups;
}
