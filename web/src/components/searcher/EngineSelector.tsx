import { type ReactNode, useState } from "react";
import { AlertTriangle, ChevronDown, RotateCw } from "lucide-react";
import { ChromeIcon } from "../ui/retro-pixel-icons.tsx";
import { ENGINE_IDS, type EngineId, SEARCH_ENGINES } from "@shared/engines.ts";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip.tsx";
import type { Reachability } from "./SearcherSearchInput.tsx";

function EngineSvg({
    className = "icon-md",
    fill = "none",
    children,
}: {
    className?: string;
    fill?: string;
    children: ReactNode;
}) {
    return (
        <svg
            width="1em"
            height="1em"
            viewBox="0 0 24 24"
            fill={fill}
            xmlns="http://www.w3.org/2000/svg"
            className={`engine-icon ${className}`}
            aria-hidden="true"
        >
            {children}
        </svg>
    );
}

// Brand engine paths, viewBoxes, and colors remain unchanged; sizes use icon tokens.
export function GoogleIcon({ className = "icon-md" }: { className?: string }) {
    return (
        <EngineSvg className={className}>
            <path
                d="M22.5 12.25c0-.82-.07-1.61-.21-2.37H12v4.49h5.9c-.25 1.37-1.02 2.53-2.18 3.3v2.75h3.53c2.07-1.9 3.25-4.71 3.25-8.17z"
                fill="#4285F4"
            />
            <path
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.53-2.75c-.98.66-2.23 1.06-3.75 1.06-2.88 0-5.32-1.94-6.19-4.56H2.16v2.84C3.96 20.48 7.71 23 12 23z"
                fill="#34A853"
            />
            <path
                d="M5.81 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.16C1.41 8.56 1 10.23 1 12s.41 3.44 1.16 4.93l3.65-2.84z"
                fill="#FBBC05"
            />
            <path
                d="M12 5.38c1.62 0 3.07.56 4.21 1.66l3.16-3.16C17.45 2.09 14.97 1 12 1 7.71 1 3.96 3.52 2.16 7.07l3.65 2.84c.87-2.62 3.31-4.53 6.19-4.53z"
                fill="#EA4335"
            />
        </EngineSvg>
    );
}

// Microsoft Bing "b" mark and brand color from Simple Icons (CC0, simple-icons@9.21.0).
export function BingIcon({ className = "icon-md" }: { className?: string }) {
    return (
        <EngineSvg className={className} fill="#258FFA">
            <path d="M20.176 15.406a6.48 6.48 0 01-1.736 4.414c1.338-1.47.803-3.869-1.003-4.635-.862-.305-2.488-.85-3.367-1.158a1.834 1.834 0 01-.932-.818c-.381-.975-1.163-2.968-1.548-3.948-.095-.285-.31-.625-.265-.938.046-.598.724-1.003 1.276-.754l3.682 1.888c.621.292 1.305.692 1.796 1.172a6.486 6.486 0 012.097 4.777zm-1.44 1.888c-.264-1.194-1.135-1.744-2.216-2.028-1.527.902-4.853 2.878-6.952 4.13-1.103.68-2.13 1.35-2.919 1.242a2.866 2.866 0 01-2.77-2.325c-.012-.048-.008-.03-.001.01a6.4 6.4 0 00.947 2.653 6.498 6.498 0 005.486 3.022c1.908.062 3.536-1.153 5.099-2.096.292-.188.804-.496 1.332-.831l1.423-1.51c.553-.577.764-1.426.571-2.267zm-12.04 2.97c.422 0 .822-.1 1.173-.29.355-.215.964-.579 1.7-1.018L9.57 4.502c0-.99-.497-1.864-1.257-2.382-.08-.059-2.91-1.901-2.99-1.956-.605-.432-1.523.045-1.5.797v14.887l.417 2.36a2.488 2.488 0 002.455 2.056z" />
        </EngineSvg>
    );
}

export function BaiduIcon({ className = "icon-md" }: { className?: string }) {
    return (
        <EngineSvg className={className} fill="#2932E1">
            <path d="M9.154 0C7.71 0 6.54 1.658 6.54 3.707c0 2.051 1.171 3.71 2.615 3.71 1.446 0 2.614-1.659 2.614-3.71C11.768 1.658 10.6 0 9.154 0zm7.025.594C14.86.58 13.347 2.589 13.2 3.927c-.187 1.745.25 3.487 2.179 3.735 1.933.25 3.175-1.806 3.422-3.364.252-1.555-.995-3.364-2.362-3.674a1.218 1.218 0 0 0-.261-.03zM3.582 5.535a2.811 2.811 0 0 0-.156.008c-2.118.19-2.428 3.24-2.428 3.24-.287 1.41.686 4.425 3.297 3.864 2.617-.561 2.262-3.68 2.183-4.362-.125-1.018-1.292-2.773-2.896-2.75zm16.534 1.753c-2.308 0-2.617 2.119-2.617 3.616 0 1.43.121 3.425 2.988 3.362 2.867-.063 2.553-3.238 2.553-3.988 0-.745-.62-2.99-2.924-2.99zm-8.264 2.478c-1.424.014-2.708.925-3.323 1.947-1.118 1.868-2.863 3.05-3.112 3.363-.25.309-3.61 2.116-2.864 5.42.746 3.301 3.365 3.237 3.365 3.237s1.93.19 4.171-.31c2.24-.495 4.17.123 4.17.123s5.233 1.748 6.665-1.616c1.43-3.364-.808-5.109-.808-5.109s-2.99-2.306-4.736-4.798c-1.072-1.665-2.348-2.268-3.528-2.257zm-2.234 3.84l1.542.024v8.197H7.758c-1.47-.291-2.055-1.292-2.13-1.462-.072-.173-.488-.976-.268-2.343.635-2.049 2.447-2.196 2.447-2.196h1.81zm3.964 2.39v3.881c.096.413.612.488.612.488h1.614v-4.343h1.689v5.782h-3.915c-1.517-.39-1.59-1.465-1.59-1.465v-4.317zm-5.458 1.147c-.66.197-.978.708-1.05.928-.076.22-.247.78-.1 1.269.294 1.095 1.248 1.144 1.248 1.144h1.37v-3.34z" />
        </EngineSvg>
    );
}

export function DuckDuckGoIcon(
    { className = "icon-md" }: { className?: string },
) {
    return (
        <EngineSvg className={className}>
            <circle cx="12" cy="12" r="11" fill="#DE5833" />
            <path
                d="M12.2 4.5c-2.8 0-4.8 2.2-4.8 4.8 0 1.2.4 2.2 1.2 3-.5 1-1.5 1.8-2.6 2.1 2.2.8 4.8.2 6.1-1.3.4.1.8.2 1.2.2 2.8 0 4.9-2.2 4.9-4.8s-2.1-4-4.8-4.8c-.4-.1-.8-.2-1.2-.2z"
                fill="#FFFFFF"
            />
            <circle cx="14" cy="8.2" r="0.9" fill="#222222" />
            <path
                d="M15.5 9.2c1.2.3 2.8.8 3.5 1.6-1.1.7-2.7.7-3.8.3l.3-1.9z"
                fill="#F6A838"
            />
            <path
                d="M11 16.8l2.2.8-1.2.8 2.4.6-2.2.8c-.8-.8-1.1-2-1.2-3z"
                fill="#65BC46"
            />
        </EngineSvg>
    );
}

const ENGINE_ICONS: Partial<
    Record<EngineId, (props: { className?: string }) => ReactNode>
> = {
    google: GoogleIcon,
    bing: BingIcon,
    baidu: BaiduIcon,
    duckduckgo: DuckDuckGoIcon,
};

export function EngineIcon(
    { id, className = "icon-md" }: { id: EngineId; className?: string },
) {
    const Icon = ENGINE_ICONS[id];
    if (Icon) return <Icon className={className} />;
    return (
        <span
            className="engine-mark w-[var(--icon-md)] h-[var(--icon-md)] grid place-items-center bg-[var(--surface-soft)] text-[var(--foreground)] rounded-[var(--control-radius)] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium"
            aria-hidden="true"
        >
            {((id as string) ?? "?")[0]?.toUpperCase() ?? "?"}
        </span>
    );
}

export function EngineSelector(
    {
        engine,
        onEngineChange,
        reachability,
        onCheck,
        isChecking = false,
    }: {
        engine: EngineId;
        onEngineChange: (id: EngineId) => void;
        reachability: Reachability;
        onCheck?: () => void;
        isChecking?: boolean;
    },
) {
    const [menuOpen, setMenuOpen] = useState(false);
    const current = SEARCH_ENGINES.find((item) => item.id === engine);
    function chooseEngine(value: string) {
        const id = ENGINE_IDS.find((candidate) => candidate === value);
        if (id) onEngineChange(id);
    }

    return (
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger
                className="search-engine inline-flex items-center justify-center gap-1 h-[var(--control-height)] px-2 border-0 rounded-[var(--radius-search-inner)] bg-transparent text-[var(--search-placeholder)] shrink-0"
                data-menu-open={menuOpen ? "true" : undefined}
                aria-label={`当前搜索引擎：${
                    current?.label || engine
                }；切换搜索引擎`}
            >
                <EngineIcon id={engine || "bing"} className="icon-md" />
                <ChromeIcon
                    name="chevron-down"
                    fallback={ChevronDown}
                    size="1em"
                    className="icon-sm"
                    aria-hidden="true"
                />
            </DropdownMenuTrigger>
            <DropdownMenuContent sideOffset={10}>
                <DropdownMenuRadioGroup
                    aria-label="搜索引擎"
                    value={engine}
                    onValueChange={chooseEngine}
                >
                    {SEARCH_ENGINES.map((item) => {
                        const status = reachability[item.id];
                        const statusText = status
                            ? (status.ok
                                ? `可连接 · ${status.latency}ms`
                                : "连接失败")
                            : "";
                        return (
                            <DropdownMenuRadioItem
                                key={item.id}
                                value={item.id}
                                closeOnClick
                            >
                                <EngineIcon id={item.id} className="icon-md" />
                                <span>{item.label}</span>
                                {status && (
                                    <Tooltip>
                                        <TooltipTrigger
                                            render={
                                                <span
                                                    className={status.ok
                                                        ? "engine-status engine-status--online shrink-0 ms-auto inline-flex items-center justify-center"
                                                        : "engine-status engine-status--failed shrink-0 ms-auto inline-flex items-center justify-center text-[var(--danger)]"}
                                                    role="img"
                                                    aria-label={statusText}
                                                >
                                                    {status.ok
                                                        ? (
                                                            <span
                                                                className="status-dot online block w-2 h-2 rounded-full bg-[var(--success)]"
                                                                aria-hidden="true"
                                                            />
                                                        )
                                                        : (
                                                            <AlertTriangle
                                                                size="1em"
                                                                className="icon-sm"
                                                                aria-hidden="true"
                                                            />
                                                        )}
                                                </span>
                                            }
                                        />
                                        <TooltipContent>
                                            {statusText}
                                        </TooltipContent>
                                    </Tooltip>
                                )}
                            </DropdownMenuRadioItem>
                        );
                    })}
                </DropdownMenuRadioGroup>
                {onCheck && (
                    <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                            closeOnClick={false}
                            disabled={isChecking}
                            onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                onCheck();
                            }}
                            onSelect={(e) => {
                                e.preventDefault();
                                onCheck();
                            }}
                        >
                            <RotateCw
                                size="1em"
                                className={`icon-sm ${
                                    isChecking ? "animate-spin" : ""
                                }`}
                                aria-hidden="true"
                            />
                            <span>
                                {isChecking ? "检测中…" : "检测连接"}
                            </span>
                        </DropdownMenuItem>
                    </>
                )}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
