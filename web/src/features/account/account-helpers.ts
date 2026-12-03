import type { KeyboardEvent } from "react";
import { AUTH_CREDENTIAL_RULES, type UserDto } from "@shared/contracts.ts";
import {
    AVATAR_ALLOWED_MIME_TYPES,
    AVATAR_UPLOAD_MAX_BYTES,
    AVATAR_UPLOAD_MAX_MIB,
} from "@shared/avatar.ts";

export interface SessionDevice {
    id: string;
    isCurrent: boolean;
    userAgent: string | null;
    ip: string | null;
    createdAt: number;
    lastActiveAt: number | null;
    expiresAt: number;
}

export const PASSWORD_RULES = AUTH_CREDENTIAL_RULES.password;
export const PASSWORD_RULE_TEXT =
    `密码长度须为 ${PASSWORD_RULES.minLength}–${PASSWORD_RULES.maxLength} 个字符`;

const DIALOG_TABBABLE_SELECTOR =
    'a[href], area[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

export function handleDialogTabWrap(event: KeyboardEvent<HTMLElement>) {
    if (
        event.key !== "Tab" ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
    ) {
        return;
    }
    const candidates = Array.from(
        event.currentTarget.querySelectorAll<HTMLElement>(
            DIALOG_TABBABLE_SELECTOR,
        ),
    ).filter((el) =>
        el.tabIndex >= 0 &&
        !el.matches(":disabled") &&
        !el.hasAttribute("data-disabled") &&
        !el.hasAttribute("inert") &&
        !el.hasAttribute("data-base-ui-focus-guard") &&
        !el.hasAttribute("data-floating-ui-focus-guard") &&
        el.getAttribute("aria-hidden") !== "true" &&
        !el.closest('[aria-hidden="true"], [inert]') &&
        el.getAttribute("aria-disabled") !== "true" &&
        el.getClientRects().length > 0
    );
    if (candidates.length === 0) return;
    const first = candidates[0];
    const last = candidates[candidates.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
        if (
            active === first ||
            active === event.currentTarget ||
            !event.currentTarget.contains(active)
        ) {
            event.preventDefault();
            last.focus();
        }
    } else if (active === last || !event.currentTarget.contains(active)) {
        event.preventDefault();
        first.focus();
    }
}

export function describeDevice(userAgent: string | null): string {
    if (!userAgent) return "未知设备";

    let os = "未知系统";
    if (/Windows NT 10/i.test(userAgent)) os = "Windows 10/11";
    else if (/Windows/i.test(userAgent)) os = "Windows";
    else if (/Macintosh|Mac OS X/i.test(userAgent)) os = "macOS";
    else if (/Android/i.test(userAgent)) os = "Android";
    else if (/iPhone/i.test(userAgent)) os = "iPhone";
    else if (/iPad/i.test(userAgent)) os = "iPad";
    else if (/Linux/i.test(userAgent)) os = "Linux";

    let browser = "浏览器";
    if (/Edg\//i.test(userAgent)) browser = "Microsoft Edge";
    else if (/Chrome\//i.test(userAgent)) browser = "Chrome";
    else if (/Safari\//i.test(userAgent) && !/Chrome/i.test(userAgent)) {
        browser = "Safari";
    } else if (/Firefox\//i.test(userAgent)) browser = "Firefox";

    return `${browser} (${os})`;
}

export function formatSessionTime(
    timestamp: number | null | undefined,
): string {
    if (!timestamp) return "-";
    return new Date(timestamp).toLocaleString("zh-CN", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
    });
}

export function validateAvatarFile(
    file: Pick<File, "type" | "size">,
): string | null {
    if (
        !(AVATAR_ALLOWED_MIME_TYPES as readonly string[]).includes(file.type)
    ) {
        return "仅支持 PNG、JPEG、WebP 或 AVIF 格式图片";
    }
    if (file.size < 1 || file.size > AVATAR_UPLOAD_MAX_BYTES) {
        return `头像图片不能超过 ${AVATAR_UPLOAD_MAX_MIB} MB`;
    }
    return null;
}

export interface PasswordFieldError {
    field: "new" | "confirm";
    message: string;
}

export function validatePasswordChange(
    newPassword: string,
    confirmPassword: string,
): PasswordFieldError | null {
    if (
        newPassword.length < PASSWORD_RULES.minLength ||
        newPassword.length > PASSWORD_RULES.maxLength
    ) {
        return {
            field: "new",
            message: PASSWORD_RULE_TEXT,
        };
    }
    if (newPassword !== confirmPassword) {
        return {
            field: "confirm",
            message: "两次输入的新密码不一致",
        };
    }
    return null;
}

export function isProfileUnchanged(
    displayName: string,
    email: string,
    user: Pick<UserDto, "displayName" | "email">,
): boolean {
    return displayName === user.displayName && email === (user.email ?? "");
}

export function buildProfilePatch(
    displayName: string,
    email: string,
): { displayName: string; email: string | null } {
    const trimmedEmail = email.trim();
    return {
        displayName: displayName.trim(),
        email: trimmedEmail === "" ? null : trimmedEmail,
    };
}
