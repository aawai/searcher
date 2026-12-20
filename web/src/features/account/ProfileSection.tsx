import {
    type ChangeEvent,
    type SubmitEvent,
    useEffect,
    useRef,
    useState,
} from "react";
import { ChevronDown, Crop, ExternalLink, Trash2, Upload } from "lucide-react";
import type { UserDto } from "@shared/contracts.ts";
import {
    AVATAR_ALLOWED_MIME_TYPES,
    type AvatarCrop,
    type AvatarMetaDto,
} from "@shared/avatar.ts";
import { Button, buttonVariants } from "../../components/ui/button.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import { Input } from "../../components/ui/input.tsx";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../../components/ui/alert-dialog.tsx";
import {
    SettingsGroup,
    SettingsRow,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import { AvatarCropDialog } from "../../components/searcher/AvatarCropDialog.tsx";
import { UserAvatar } from "../../components/searcher/UserAvatar.tsx";
import { api, json } from "../../lib/api.ts";
import { errorMessage } from "../../app/state.tsx";
import type { PageHost } from "../../app/page-host.tsx";
import {
    buildProfilePatch,
    isProfileUnchanged,
    validateAvatarFile,
} from "./account-helpers.ts";

interface ProfileSectionProps {
    host: PageHost;
    user: UserDto;
    authSession: object;
    updateProfile: (user: UserDto) => void;
    isCurrent: () => boolean;
}

export function ProfileSection({
    host,
    user,
    authSession,
    updateProfile,
    isCurrent,
}: ProfileSectionProps) {
    // Profile state
    const [displayName, setDisplayName] = useState(user.displayName);
    const [email, setEmail] = useState(user.email ?? "");
    const [profileSaving, setProfileSaving] = useState(false);
    const [profileSuccess, setProfileSuccess] = useState("");
    const [profileError, setProfileError] = useState("");

    // Avatar state
    const avatarInputRef = useRef<HTMLInputElement>(null);
    const [avatarMeta, setAvatarMeta] = useState<AvatarMetaDto | null>(null);
    const [avatarActionError, setAvatarActionError] = useState("");
    const [avatarActionSuccess, setAvatarActionSuccess] = useState("");
    const [cropDialogOpen, setCropDialogOpen] = useState(false);
    const [cropMode, setCropMode] = useState<"upload" | "recrop">("upload");
    const [cropFile, setCropFile] = useState<File | null>(null);
    const [cropPreviewUrl, setCropPreviewUrl] = useState<string | null>(null);
    const [avatarSaving, setAvatarSaving] = useState(false);
    const [avatarDialogError, setAvatarDialogError] = useState("");
    const [removeAvatarOpen, setRemoveAvatarOpen] = useState(false);
    const [removeAvatarPending, setRemoveAvatarPending] = useState(false);

    useEffect(() => {
        setDisplayName(user.displayName);
        setEmail(user.email ?? "");
    }, [user]);

    useEffect(() => {
        let cancelled = false;
        void api<{ avatar: AvatarMetaDto | null }>("/api/account/avatar")
            .then((res) => {
                if (!cancelled && isCurrent()) {
                    setAvatarMeta(res.avatar);
                }
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [authSession, user.id]);

    useEffect(() => {
        return () => {
            if (cropPreviewUrl && cropPreviewUrl.startsWith("blob:")) {
                URL.revokeObjectURL(cropPreviewUrl);
            }
        };
    }, [cropPreviewUrl]);

    const closeCropDialog = () => {
        if (avatarSaving) return;
        setCropDialogOpen(false);
        setCropFile(null);
        setAvatarDialogError("");
        setCropPreviewUrl((prev) => {
            if (prev && prev.startsWith("blob:")) URL.revokeObjectURL(prev);
            return null;
        });
    };

    const handleAvatarFileChange = (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (!file) return;
        setAvatarActionError("");
        setAvatarActionSuccess("");
        const validationError = validateAvatarFile(file);
        if (validationError) {
            setAvatarActionError(validationError);
            return;
        }
        const objectUrl = URL.createObjectURL(file);
        setCropMode("upload");
        setCropFile(file);
        setCropPreviewUrl(objectUrl);
        setAvatarDialogError("");
        setCropDialogOpen(true);
    };

    const handleOpenRecrop = () => {
        if (!avatarMeta) return;
        setAvatarActionError("");
        setAvatarActionSuccess("");
        setCropMode("recrop");
        setCropFile(null);
        setCropPreviewUrl(avatarMeta.originalUrl);
        setAvatarDialogError("");
        setCropDialogOpen(true);
    };

    const handleConfirmAvatarCrop = async (crop: AvatarCrop) => {
        setAvatarSaving(true);
        setAvatarDialogError("");
        try {
            let res: { avatar: AvatarMetaDto; avatarUrl: string };
            if (cropMode === "upload") {
                if (!cropFile) return;
                const form = new FormData();
                form.append("avatar", cropFile);
                form.append("cropX", String(crop.x));
                form.append("cropY", String(crop.y));
                form.append("cropSize", String(crop.size));
                res = await api<{ avatar: AvatarMetaDto; avatarUrl: string }>(
                    "/api/account/avatar",
                    { method: "POST", body: form },
                );
            } else {
                res = await api<{ avatar: AvatarMetaDto; avatarUrl: string }>(
                    "/api/account/avatar/crop",
                    json("PATCH", crop),
                );
            }
            if (!isCurrent()) return;
            setAvatarMeta(res.avatar);
            updateProfile({ ...user, avatarUrl: res.avatarUrl });
            setAvatarActionSuccess(
                cropMode === "recrop" ? "头像裁剪已更新" : "头像已更新",
            );
            setCropDialogOpen(false);
            setCropFile(null);
            setCropPreviewUrl((prev) => {
                if (prev && prev.startsWith("blob:")) URL.revokeObjectURL(prev);
                return null;
            });
        } catch (err) {
            if (isCurrent()) setAvatarDialogError(errorMessage(err));
        } finally {
            if (isCurrent()) setAvatarSaving(false);
        }
    };

    const handleConfirmRemoveAvatar = async () => {
        setRemoveAvatarPending(true);
        setAvatarActionError("");
        setAvatarActionSuccess("");
        try {
            await api<{ avatarUrl: null }>("/api/account/avatar", {
                method: "DELETE",
            });
            if (!isCurrent()) return;
            setAvatarMeta(null);
            updateProfile({ ...user, avatarUrl: null });
            setRemoveAvatarOpen(false);
            setAvatarActionSuccess("头像已移除");
        } catch (err) {
            if (isCurrent()) {
                setAvatarActionError(errorMessage(err));
                setRemoveAvatarOpen(false);
            }
        } finally {
            if (isCurrent()) setRemoveAvatarPending(false);
        }
    };

    const handleSaveProfile = async (e: SubmitEvent<HTMLFormElement>) => {
        e.preventDefault();
        setProfileError("");
        setProfileSuccess("");
        setProfileSaving(true);
        try {
            const res = await api<{ user: UserDto }>(
                "/api/account",
                json("PATCH", buildProfilePatch(displayName, email)),
            );
            if (!isCurrent()) return;
            updateProfile(res.user);
            setProfileSuccess("个人资料已保存");
        } catch (err) {
            if (isCurrent()) setProfileError(errorMessage(err));
        } finally {
            if (isCurrent()) setProfileSaving(false);
        }
    };

    const profileUnchanged = isProfileUnchanged(displayName, email, user);

    return (
        <>
            <form className="account-profile flex flex-col gap-3 min-w-0 mb-5" onSubmit={handleSaveProfile}>
                <SettingsGroup title="个人资料">
                    <div className="account-identity-row flex items-center justify-between gap-4 px-[var(--space-card-padding)] py-4 min-w-0">
                        <div className="account-identity-main flex items-center gap-3 min-w-0">
                            <span className="account-avatar inline-flex flex-none items-center justify-center overflow-hidden rounded-[var(--radius-pill)] text-[var(--foreground)] font-semibold" aria-hidden="true">
                                <UserAvatar user={user} />
                            </span>
                            <div className="account-identity-text flex flex-col gap-[var(--space-half)] min-w-0">
                                <p className="account-identity-name m-0 font-semibold [overflow-wrap:anywhere]">
                                    {user.displayName}
                                </p>
                                <p className="account-identity-meta m-0 text-[var(--muted)] [overflow-wrap:anywhere]">
                                    @{user.username}
                                </p>
                            </div>
                        </div>
                        <div className="account-identity-actions flex flex-none items-center">
                            <input
                                ref={avatarInputRef}
                                type="file"
                                accept={AVATAR_ALLOWED_MIME_TYPES.join(",")}
                                className="sr-only"
                                aria-hidden="true"
                                tabIndex={-1}
                                onChange={handleAvatarFileChange}
                            />
                            {user.avatarUrl || avatarMeta
                                ? (
                                    <DropdownMenu>
                                        <DropdownMenuTrigger
                                            className={buttonVariants({
                                                variant: "outline",
                                                size: "sm",
                                            })}
                                        >
                                            <span>编辑头像</span>
                                            <ChevronDown
                                                size="1em"
                                                className="icon-sm"
                                                aria-hidden="true"
                                            />
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent sideOffset={6}>
                                            <DropdownMenuItem
                                                onClick={() =>
                                                    avatarInputRef.current
                                                        ?.click()}
                                            >
                                                <Upload
                                                    size="1em"
                                                    className="icon-sm"
                                                    aria-hidden="true"
                                                />
                                                <span>更换</span>
                                            </DropdownMenuItem>
                                            {avatarMeta && (
                                                <>
                                                    <DropdownMenuItem
                                                        onClick={handleOpenRecrop}
                                                    >
                                                        <Crop
                                                            size="1em"
                                                            className="icon-sm"
                                                            aria-hidden="true"
                                                        />
                                                        <span>裁剪</span>
                                                    </DropdownMenuItem>
                                                    <DropdownMenuItem
                                                        render={
                                                            <a
                                                                href={avatarMeta
                                                                    .originalUrl}
                                                                target="_blank"
                                                                rel="noopener noreferrer"
                                                            />
                                                        }
                                                    >
                                                        <ExternalLink
                                                            size="1em"
                                                            className="icon-sm"
                                                            aria-hidden="true"
                                                        />
                                                        <span>查看原图</span>
                                                    </DropdownMenuItem>
                                                </>
                                            )}
                                            <DropdownMenuSeparator />
                                            <DropdownMenuItem
                                                variant="destructive"
                                                onClick={() =>
                                                    setRemoveAvatarOpen(true)}
                                            >
                                                <Trash2
                                                    size="1em"
                                                    className="icon-sm"
                                                    aria-hidden="true"
                                                />
                                                <span>移除</span>
                                            </DropdownMenuItem>
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                )
                                : (
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        onClick={() =>
                                            avatarInputRef.current?.click()}
                                    >
                                        上传头像
                                    </Button>
                                )}
                        </div>
                    </div>
                    <SettingsRow
                        title="昵称"
                        labelFor="account-display-name"
                        className="account-field-row"
                    >
                        <Input
                            id="account-display-name"
                            name="displayName"
                            type="text"
                            autoComplete="name"
                            required
                            maxLength={40}
                            data-field="standalone"
                            className="account-field-input w-full"
                            value={displayName}
                            onChange={(e) => {
                                setDisplayName(e.target.value);
                                if (profileSuccess) setProfileSuccess("");
                                if (profileError) setProfileError("");
                            }}
                        />
                    </SettingsRow>
                    <SettingsRow
                        title="邮箱"
                        labelFor="account-email"
                        className="account-field-row"
                    >
                        <Input
                            id="account-email"
                            name="email"
                            type="email"
                            autoComplete="email"
                            spellCheck={false}
                            placeholder="name@example.com"
                            data-field="standalone"
                            className="account-field-input w-full"
                            value={email}
                            onChange={(e) => {
                                setEmail(e.target.value);
                                if (profileSuccess) setProfileSuccess("");
                                if (profileError) setProfileError("");
                            }}
                        />
                    </SettingsRow>
                    <div
                        className="account-card-footer flex items-center justify-between gap-3 px-[var(--space-card-padding)] py-2.5 bg-[var(--surface-ink-1)]"
                        data-dirty={!profileUnchanged || undefined}
                    >
                        <div className="account-profile-actions flex items-center justify-end gap-2 shrink-0">
                            {!profileUnchanged && (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    disabled={profileSaving}
                                    onClick={() => {
                                        setDisplayName(user.displayName);
                                        setEmail(user.email ?? "");
                                        setProfileError("");
                                        setProfileSuccess("");
                                    }}
                                >
                                    重置
                                </Button>
                            )}
                            <Button
                                type="submit"
                                variant={profileUnchanged
                                    ? "outline"
                                    : "default"}
                                size="sm"
                                disabled={profileSaving || profileUnchanged}
                            >
                                {profileSaving ? "保存中…" : "保存"}
                            </Button>
                        </div>
                    </div>
                </SettingsGroup>
                {avatarActionSuccess && (
                    <StatusBanner tone="success">
                        {avatarActionSuccess}
                    </StatusBanner>
                )}
                {avatarActionError && (
                    <StatusBanner tone="error">
                        {avatarActionError}
                    </StatusBanner>
                )}
                {profileSuccess && (
                    <StatusBanner tone="success">
                        {profileSuccess}
                    </StatusBanner>
                )}
                {profileError && (
                    <StatusBanner tone="error">{profileError}</StatusBanner>
                )}
            </form>

            <AvatarCropDialog
                open={host.active && cropDialogOpen}
                mode={cropMode}
                imageUrl={cropPreviewUrl}
                initialCrop={cropMode === "recrop" ? avatarMeta?.crop : null}
                saving={avatarSaving}
                error={avatarDialogError}
                onOpenChange={(next) => {
                    if (!next) closeCropDialog();
                }}
                onConfirm={handleConfirmAvatarCrop}
            />

            <AlertDialog
                open={host.active && removeAvatarOpen}
                onOpenChange={(next) => {
                    if (!next && !removeAvatarPending) {
                        setRemoveAvatarOpen(false);
                    }
                }}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>移除头像</AlertDialogTitle>
                        <AlertDialogDescription>
                            将同时删除保留的原图。
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel disabled={removeAvatarPending}>
                            取消
                        </AlertDialogCancel>
                        <AlertDialogAction
                            variant="destructive"
                            disabled={removeAvatarPending}
                            data-agent-confirm="移除当前头像并删除保留的原图"
                            onClick={handleConfirmRemoveAvatar}
                        >
                            {removeAvatarPending ? "移除中…" : "移除"}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </>
    );
}
