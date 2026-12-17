import { assertEquals, assertRejects } from "@std/assert";
import { SearcherAttachmentAdapter } from "./SearcherAttachmentAdapter.ts";

const textFile = (content: string, name: string) =>
    new File([content], name, { type: "text/plain" });

Deno.test("SearcherAttachmentAdapter: prevents count leak if processFileToAttachment fails and preserves 4-file limit", async () => {
    const adapter = new SearcherAttachmentAdapter();
    const origReadAsText = FileReader.prototype.readAsText;
    FileReader.prototype.readAsText = function () {
        queueMicrotask(() => {
            this.onerror?.(
                new ProgressEvent("error") as unknown as ProgressEvent<
                    FileReader
                >,
            );
        });
    };

    try {
        await assertRejects(
            () =>
                adapter.add({
                    file: textFile("corrupt payload", "failed.txt"),
                }),
            Error,
            "读取文件失败",
        );
        assertEquals(adapter.count, 0);

        FileReader.prototype.readAsText = origReadAsText;
        for (let i = 1; i <= 4; i++) {
            const added = await adapter.add({
                file: textFile(`file ${i}`, `f${i}.txt`),
            });
            assertEquals(Boolean(added.id), true);
        }
        assertEquals(adapter.count, 4);

        await assertRejects(
            () => adapter.add({ file: textFile("file 5", "f5.txt") }),
            Error,
            "最多只能添加 4 个附件",
        );
    } finally {
        FileReader.prototype.readAsText = origReadAsText;
    }
});

Deno.test("SearcherAttachmentAdapter: remove, reset, accept filter, and onError callback", async () => {
    const adapter = new SearcherAttachmentAdapter();
    const att1 = await adapter.add({ file: textFile("one", "one.txt") });
    const att2 = await adapter.add({ file: textFile("two", "two.txt") });
    assertEquals(adapter.count, 2);

    await adapter.remove(att1);
    assertEquals(adapter.count, 1);
    await adapter.remove(att1);
    assertEquals(adapter.count, 1);
    await adapter.remove(att2);
    assertEquals(adapter.count, 0);
    await adapter.remove(att2);
    assertEquals(adapter.count, 0);

    await adapter.add({ file: textFile("hello", "test.txt") });
    adapter.reset();
    assertEquals(adapter.count, 0);
    for (let i = 0; i < 4; i++) {
        await adapter.add({ file: textFile(`content ${i}`, `file-${i}.txt`) });
    }
    assertEquals(adapter.count, 4);

    assertEquals(adapter.accept, ".png,.jpg,.jpeg,.webp,.txt,.md,.csv,.json");
    adapter.updateState(false);
    // Always keep image extensions visible in picker so user gets actionable error
    assertEquals(adapter.accept, ".png,.jpg,.jpeg,.webp,.txt,.md,.csv,.json");
    adapter.updateState(true);
    assertEquals(adapter.accept, ".png,.jpg,.jpeg,.webp,.txt,.md,.csv,.json");

    let reportedError: string | null = null;
    const errAdapter = new SearcherAttachmentAdapter((err) => {
        reportedError = err;
    });
    errAdapter.updateState(false);
    await assertRejects(
        () =>
            errAdapter.add({
                file: new File(["fake image"], "photo.png", {
                    type: "image/png",
                }),
            }),
        Error,
        "当前模型不支持图片，请切换支持图片的模型，或在 AI 设置中开启该模型的视觉能力",
    );
    assertEquals(
        reportedError,
        "当前模型不支持图片，请切换支持图片的模型，或在 AI 设置中开启该模型的视觉能力",
    );
});
