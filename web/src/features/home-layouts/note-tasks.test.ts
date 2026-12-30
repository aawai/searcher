import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    listTasks,
    removeTaskAt,
    replayTaskToggles,
    setTaskChecked,
    taskProgress,
    taskRowText,
} from "./note-tasks.ts";

test("setTaskChecked & listTasks handle document order and ignore fenced code blocks", () => {
    const body =
        "- [ ] a\n  - [x] b\n\n```\n- [ ] not a task\n```\n\n> - [ ] c\n1. [X] d\n";
    for (
        const [idx, checked, from, to] of [
            [0, true, "- [ ] a", "- [x] a"],
            [1, false, "- [x] b", "- [ ] b"],
            [2, true, "> - [ ] c", "> - [x] c"],
            [3, false, "1. [X] d", "1. [ ] d"],
        ] as const
    ) {
        assertEquals(
            setTaskChecked(body, idx, checked),
            body.replace(from, to),
        );
    }
    assertEquals(setTaskChecked(body, 4, true), null);

    const listBody =
        "- [ ] first\n  - [x] second\n\n```md\n- [ ] fenced\n```\n\n> - [ ] third\n1. [X] fourth\n";
    const tasks = listTasks(listBody);
    assertEquals(tasks, [
        { index: 0, text: "first", checked: false },
        { index: 1, text: "second", checked: true },
        { index: 2, text: "third", checked: false },
        { index: 3, text: "fourth", checked: true },
    ]);
    for (const task of tasks) {
        const flipped = setTaskChecked(listBody, task.index, !task.checked);
        assertEquals(
            listTasks(flipped ?? "")[task.index]?.checked,
            !task.checked,
        );
    }
});

test("taskRowText, replayTaskToggles, and taskProgress", () => {
    const body = "- [ ] buy milk\r\n  - [x] nested item\n- plain\n";
    assertEquals(taskRowText(body, 0), "buy milk");
    assertEquals(taskRowText(body, 1), "nested item");
    assertEquals(taskRowText(body, 2), null);
    assertEquals(
        taskRowText("```\n- [ ] not a task\n```\n- [ ] real", 0),
        "real",
    );

    assertEquals(
        replayTaskToggles("- [ ] a\n- [ ] b\nnew line\n- [x] c\n", [{
            index: 1,
            text: "b",
            checked: true,
        }]),
        "- [ ] a\n- [x] b\nnew line\n- [x] c\n",
    );
    assertEquals(
        replayTaskToggles("- [ ] a\n- [ ] changed\n", [{
            index: 1,
            text: "b",
            checked: true,
        }]),
        null,
    );
    assertEquals(
        replayTaskToggles("- [ ] a\n", [{
            index: 1,
            text: "a",
            checked: true,
        }]),
        null,
    );

    assertEquals(
        taskProgress(
            "- [ ] parent\n  - [x] child\n- ordinary\n\n```md\n- [x] example\n```\n\n> - [X] quoted",
        ),
        { done: 2, total: 3 },
    );
    assertEquals(taskProgress("no tasks\n\n```\n- [ ] example\n```"), null);
});

test("replayTaskToggles keeps source offsets for out-of-order, repeated and stale rows", () => {
    const body = "> - [ ] 父任务\r\n>   - [X] 子任务\r\n\r\n1. [ ] 末尾\r\n";
    const clicks = [
        { index: 2, text: "末尾", checked: true },
        { index: 0, text: "父任务", checked: true },
        { index: 1, text: "子任务", checked: false },
        { index: 0, text: "父任务", checked: false },
    ];
    assertEquals(
        replayTaskToggles(body, clicks),
        "> - [ ] 父任务\r\n>   - [ ] 子任务\r\n\r\n1. [x] 末尾\r\n",
    );
    assertEquals(replayTaskToggles(body.replace("子任务", "已更名"), clicks), null);
});

test("removeTaskAt removes first/middle/last/only tasks, handles CRLF, ignores fenced code, and promotes subtasks", () => {
    assertEquals(
        removeTaskAt("- [ ] first\n- [ ] second\n- [ ] third", 0),
        "- [ ] second\n- [ ] third",
    );
    assertEquals(
        removeTaskAt("- [ ] first\n- [ ] second\n- [ ] third", 1),
        "- [ ] first\n- [ ] third",
    );
    assertEquals(
        removeTaskAt("- [ ] first\n- [ ] second\n- [ ] third", 2),
        "- [ ] first\n- [ ] second",
    );
    assertEquals(removeTaskAt("- [ ] only", 0), "");
    assertEquals(removeTaskAt("- [ ] only\n", 0), "");
    assertEquals(
        removeTaskAt("- [ ] a\r\n- [ ] b\r\n- [ ] c", 1),
        "- [ ] a\r\n- [ ] c",
    );
    assertEquals(
        removeTaskAt("- [ ] a\r\n- [ ] b", 1),
        "- [ ] a",
    );
    assertEquals(
        removeTaskAt("```md\n- [ ] fenced\n```\n\n- [ ] real", 0),
        "```md\n- [ ] fenced\n```\n",
    );
    assertEquals(
        removeTaskAt(
            "- [ ] parent\n  - [ ] child 1\n  - [x] child 2\n- [ ] next",
            0,
        ),
        "- [ ] child 1\n- [x] child 2\n- [ ] next",
    );
    assertEquals(removeTaskAt("- [ ] only", -1), null);
    assertEquals(removeTaskAt("- [ ] only", 1), null);
});
