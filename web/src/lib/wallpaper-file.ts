import { createDeferred } from "./deferred.ts";

export function readFileAsDataUrl(file: File): Promise<string> {
    const { promise, resolve, reject } = createDeferred<string>();
    const reader = new FileReader();
    reader.onload = () =>
        typeof reader.result === "string"
            ? resolve(reader.result)
            : reject(new Error("读取本地壁纸文件失败"));
    reader.onerror = () => reject(new Error("读取本地壁纸文件失败"));
    reader.readAsDataURL(file);
    return promise;
}
