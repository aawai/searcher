import { crc32, inflateRawSync } from "node:zlib";
import { BACKUP_UPLOAD_MAX_SIZE } from "../../internal/hono/body-policy.ts";

export class ImportError extends Error {}

export function requireImport(ok: unknown, message: string): asserts ok {
    if (!ok) throw new ImportError(message);
}

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
export function decode(bytes: Uint8Array) {
    try {
        return decoder.decode(bytes);
    } catch {
        throw new ImportError("文件不是有效的 UTF-8 编码");
    }
}

export const reservedName = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
export function pathKey(path: string) {
    return path.normalize("NFC").toLowerCase();
}

export class ArchivePaths {
    private entries = new Map<
        string,
        { name: string; directory: boolean; explicit: boolean }
    >();

    add(path: string, directory = false) {
        const segments = path.split("/");
        requireImport(path.length <= 2048 && segments.length <= 32, "路径过长");
        let name = "";
        for (const [index, part] of segments.entries()) {
            requireImport(
                part &&
                    !/[\\<>:"|?*\p{Cc}]|[. ]$/u.test(part) &&
                    !reservedName.test(part) &&
                    Buffer.byteLength(part) <= 255,
                `无效或越界路径：${path}`,
            );
            name += (index ? "/" : "") + part;
            const explicit = index === segments.length - 1;
            const key = pathKey(name);
            const prior = this.entries.get(key);
            const dir = !explicit || directory;
            requireImport(
                !prior ||
                    (prior.name === name &&
                        prior.directory &&
                        dir &&
                        !(prior.explicit && explicit)),
                `路径重复或冲突：${path}`,
            );
            if (!prior || explicit)
                this.entries.set(key, { name, directory: dir, explicit });
        }
    }
}

export const MAX_MANIFEST_BYTES = 32 * 1024 * 1024;

export function checkDocumentCount(count: number) {
    requireImport(count <= 2000, "每个迁移包最多包含 2000 篇文档");
}

export class PackageBudget {
    private names = new ArchivePaths();
    private remaining = BACKUP_UPLOAD_MAX_SIZE;
    private count = 0;

    reserve(path: string, size: number) {
        requireImport(
            ++this.count <= 10000 && (this.remaining -= size) >= 0,
            "解包超过 500 MB 或 10000 项限制",
        );
        this.names.add(path.replace(/\/$/, ""), path.endsWith("/"));
    }
}

// Bound both declared and actual DEFLATE output. Never materialize an entry on disk,
// follow a symlink or index an object by a user-supplied filename.
export async function readPackage(files: File[], paths: string[]) {
    const entries = new Map<string, Uint8Array>();
    const budget = new PackageBudget();
    const damaged = "ZIP 文件损坏或格式不受支持";
    for (const [i, file] of files.entries()) {
        const path = paths[i] ?? file.name;
        if (!/\.zip$/i.test(path) || files.length !== 1) {
            budget.reserve(path, file.size);
            entries.set(path, new Uint8Array(await file.arrayBuffer()));
            continue;
        }
        const data = Buffer.from(await file.arrayBuffer());
        let end = data.length - 22;
        while (
            end >= 0 &&
            end >= data.length - 65557 &&
            data.readUInt32LE(end) !== 0x06054b50
        )
            end--;
        requireImport(
            end >= 0 &&
                data.readUInt32LE(end) === 0x06054b50 &&
                data.readUInt16LE(end + 20) + end + 22 === data.length &&
                !data.readUInt32LE(end + 4),
            damaged,
        );
        const total = data.readUInt16LE(end + 10);
        const start = data.readUInt32LE(end + 16);
        let pos = start;
        requireImport(
            start + data.readUInt32LE(end + 12) === end &&
                total === data.readUInt16LE(end + 8),
            damaged,
        );
        for (let n = 0; n < total; n++) {
            requireImport(
                pos + 46 <= end && data.readUInt32LE(pos) === 0x02014b50,
                damaged,
            );
            const method = data.readUInt16LE(pos + 10);
            const packed = data.readUInt32LE(pos + 20);
            const size = data.readUInt32LE(pos + 24);
            const nameSize = data.readUInt16LE(pos + 28);
            const local = data.readUInt32LE(pos + 42);
            const name = decode(data.subarray(pos + 46, pos + 46 + nameSize));
            budget.reserve(name, size);
            requireImport(
                (method === 0 || method === 8) &&
                    !(data[pos + 8] & 1) &&
                    (data[pos + 41] & 0xf0) !== 0xa0 &&
                    local + 30 <= start &&
                    data.readUInt32LE(local) === 0x04034b50 &&
                    data.readUInt16LE(local + 8) === method &&
                    data.readUInt16LE(local + 26) === nameSize &&
                    decode(data.subarray(local + 30, local + 30 + nameSize)) ===
                        name,
                damaged,
            );
            const body = local + 30 + nameSize + data.readUInt16LE(local + 28);
            requireImport(body + packed <= start, damaged);
            let bytes = data.subarray(body, body + packed);
            if (method === 8) {
                try {
                    bytes = inflateRawSync(bytes, {
                        maxOutputLength: Math.max(size, 1),
                    });
                } catch {
                    throw new ImportError(damaged);
                }
            }
            requireImport(
                bytes.length === size &&
                    crc32(bytes) === data.readUInt32LE(pos + 16),
                damaged,
            );
            if (!name.endsWith("/")) entries.set(name, bytes);
            pos +=
                46 +
                nameSize +
                data.readUInt16LE(pos + 30) +
                data.readUInt16LE(pos + 32);
        }
        requireImport(pos === end, damaged);
    }
    return entries;
}
