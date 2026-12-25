import { readdir } from "node:fs/promises";
import { join } from "node:path";

export interface WalkEntry {
    path: string;
    name: string;
    isFile: boolean;
    isDirectory: boolean;
    isSymlink: boolean;
}

/**
 * 读取目录下的所有文件
 * @param {String} dirpath 文件夹路径
 * @param {String} ext 文件格式过滤
 * @returns
 */
export async function getFilesByWalk(
    dirpath: string,
    ext?: string,
): Promise<WalkEntry[]> {
    const entries: WalkEntry[] = [];

    async function visit(dir: string): Promise<void> {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
            const fullPath = join(dir, entry.name);
            if (entry.isDirectory()) {
                await visit(fullPath);
            } else if (entry.isFile()) {
                if (ext && !entry.name.endsWith(ext)) {
                    continue;
                }
                entries.push({
                    path: fullPath,
                    name: entry.name,
                    isFile: true,
                    isDirectory: false,
                    isSymlink: entry.isSymbolicLink(),
                });
            }
        }
    }

    await visit(dirpath);
    return entries;
}
