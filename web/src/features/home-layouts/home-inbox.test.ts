import { afterEach, expect, test, vi } from "vitest";
import { makeDocumentDto } from "../../testing/helpers.ts";
import {
    captureUnresolvedWrite,
    enterDocumentReadOnly,
    exitDocumentReadOnly,
    READ_ONLY_MESSAGE,
} from "../documents/document-readonly.ts";
import { mergeInboxFetch, submitHomeTask } from "./home-inbox.ts";
import { fetchInboxNote, quickAddTask } from "./home-notes-api.ts";

vi.mock("./home-notes-api.ts", () => ({
    fetchInboxNote: vi.fn(),
    quickAddTask: vi.fn(),
}));

const inbox = makeDocumentDto({ id: "tasks", kind: "inbox", version: 3 });
const owner = "inbox-owner";

afterEach(() => {
    exitDocumentReadOnly(owner, inbox.id);
    vi.resetAllMocks();
});

test("迟到的初始空结果或旧快照不覆盖刚新增的待办和本地勾选", () => {
    expect(mergeInboxFetch(inbox, null)).toBe(inbox);
    expect(mergeInboxFetch(inbox, { ...inbox, version: 2 })).toBe(inbox);
    expect(mergeInboxFetch(inbox, { ...inbox, body: "旧内容" })).toBe(inbox);
    const updated = { ...inbox, version: 4 };
    expect(mergeInboxFetch(inbox, updated)).toBe(updated);
});

test.each([inbox.id, "other"])("解析期间 %s 进入并退出只读，仅拒绝同一文档旧请求", async (id) => {
    const gate = captureUnresolvedWrite(owner);
    const lookup = Promise.withResolvers<typeof inbox>();
    vi.mocked(fetchInboxNote).mockReturnValueOnce(lookup.promise);
    vi.mocked(quickAddTask).mockResolvedValue(inbox);
    const pending = submitHomeTask(
        owner,
        undefined,
        "整理",
        () => undefined,
        (resolved) => !resolved || gate(resolved),
    );
    await enterDocumentReadOnly(owner, id, async () => true);
    exitDocumentReadOnly(owner, id);
    lookup.resolve(inbox);
    if (id === inbox.id) {
        await expect(pending).resolves.toBeNull();
        expect(quickAddTask).not.toHaveBeenCalled();
    } else {
        await expect(pending).resolves.toBe(inbox);
        expect(quickAddTask).toHaveBeenCalledWith(owner, {
            text: "整理",
            targetDocumentId: inbox.id,
        });
    }
});

test("默认添加解析真实待办身份后服从该文档只读", async () => {
    vi.mocked(fetchInboxNote).mockResolvedValue(inbox);
    await enterDocumentReadOnly(owner, inbox.id, async () => true);
    await expect(submitHomeTask(owner, undefined, "整理", () => undefined, () => true))
        .rejects.toThrow(READ_ONLY_MESSAGE);
    expect(quickAddTask).not.toHaveBeenCalled();
});

test("查询返回空前已获知待办身份，不能绕过只读", async () => {
    vi.mocked(fetchInboxNote).mockResolvedValue(null);
    await enterDocumentReadOnly(owner, inbox.id, async () => true);
    let id: string | undefined;
    const pending = submitHomeTask(owner, undefined, "整理", () => id, () => true);
    id = inbox.id;
    await expect(pending).rejects.toThrow(READ_ONLY_MESSAGE);
    expect(quickAddTask).not.toHaveBeenCalled();
});

test("仅确认尚无待办时才用默认快速添加；查询失败不写入", async () => {
    const submit = () => submitHomeTask(owner, undefined, "整理", () => undefined, () => true);
    vi.mocked(fetchInboxNote).mockRejectedValueOnce(new Error("查询失败"));
    await expect(submit()).rejects.toThrow("查询失败");
    expect(quickAddTask).not.toHaveBeenCalled();
    vi.mocked(fetchInboxNote).mockResolvedValue(null);
    vi.mocked(quickAddTask).mockResolvedValue(inbox);
    await expect(submit()).resolves.toBe(inbox);
    expect(quickAddTask).toHaveBeenCalledExactlyOnceWith(owner, { text: "整理" });
});
