/** What an AI window holds that would not survive being left. */
export interface AskLoss {
    /** A generation is running. */
    streaming: boolean;
    /** Signing out cancels pending work across the account, including other conversations. */
    backgroundWork?: boolean;
    /** Inline entry or a rollout that does not permit continued execution. */
    cancelOnLeave?: boolean;
    /** The shown conversation is temporary: it is deleted when released. */
    temporary: boolean;
    /** A first image was accepted but this window has not yet loaded its conversation. */
    adoptingImage?: boolean;
    /** Unsent text in the composer, or kept for another conversation. */
    draft: boolean;
    /** Attachments chosen but not yet sent. */
    attachments: boolean;
    /** Local image editing state is never part of the saved text draft. */
    imageDraft: boolean;
}

/**
 * - `switch`: another conversation replaces the shown one. Text drafts of
 *   history conversations are kept in memory; attachments are not.
 * - `close`: the window and everything it holds is destroyed.
 * - `logout`: the account's windows are destroyed.
 */
export type AskLeave = "switch" | "close" | "logout";

function stopsGeneration(loss: AskLoss, leave: AskLeave) {
    return leave === "logout" ? loss.streaming || !!loss.backgroundWork
        : loss.streaming && (loss.temporary || !!loss.cancelOnLeave);
}

export function needsConfirmation(loss: AskLoss, leave: AskLeave): boolean {
    return stopsGeneration(loss, leave) || loss.temporary || loss.attachments ||
        loss.imageDraft || (leave !== "switch" && loss.draft);
}

/** A resumable conversation survives a disconnected browser. */
export function warnsOnUnload(loss: AskLoss): boolean {
    return (loss.streaming && (loss.temporary || !!loss.cancelOnLeave)) ||
        (loss.temporary && !!loss.adoptingImage) || loss.draft || loss.attachments || loss.imageDraft;
}

export const LEAVE_TITLES: Record<AskLeave, string> = {
    switch: "切换对话？",
    close: "关闭 AI？",
    logout: "退出登录？",
};

export const LEAVE_ACTIONS: Record<AskLeave, string> = {
    switch: "切换",
    close: "关闭",
    logout: "退出",
};

/** The consequences to show, most severe first; empty when nothing is lost. */
export function lossDescriptions(loss: AskLoss, leave: AskLeave): string[] {
    const items: string[] = [];
    if (stopsGeneration(loss, leave)) {
        items.push(
            leave === "logout"
                ? "此账户正在生成和等待生成的内容都将停止。"
                : loss.temporary
                ? "回答将被终止且不保留。"
                : "回答将中断，已生成内容会保留。",
        );
    }
    if (loss.temporary) items.push("临时对话离开后将清空且无法恢复。");
    if (loss.imageDraft) items.push("未提交的图片草稿和参考图选择将被丢弃。");
    if (loss.temporary) return items;
    const losesDraft = loss.draft && leave !== "switch";
    if (loss.attachments && losesDraft) {
        items.push("未发送的内容和附件将被丢弃。");
    } else if (loss.attachments) {
        items.push("未发送的附件将被丢弃。");
    } else if (losesDraft) {
        items.push("未发送的内容将被丢弃。");
    }
    return items;
}
