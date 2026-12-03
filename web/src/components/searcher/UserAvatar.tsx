import { Avatar, AvatarFallback, AvatarImage } from "@ui-sdk/react/avatar";
import type { UserDto } from "@shared/contracts.ts";
import { cn } from "../../lib/utils.ts";

export interface UserAvatarProps {
    user: Pick<UserDto, "displayName" | "username" | "avatarUrl">;
    className?: string;
    alt?: string;
}

export function UserAvatar({ user, className, alt }: UserAvatarProps) {
    const avatarUrl = user.avatarUrl ?? undefined;
    const initial = (user.displayName || user.username || "?")
        .slice(0, 1)
        .toUpperCase();

    return (
        <Avatar className="user-avatar-root">
            {avatarUrl && (
                <AvatarImage
                    src={avatarUrl}
                    alt={alt ?? ""}
                    className={cn("user-avatar-img", className)}
                    decoding="async"
                />
            )}
            <AvatarFallback className="user-avatar-fallback">
                {initial}
            </AvatarFallback>
        </Avatar>
    );
}
