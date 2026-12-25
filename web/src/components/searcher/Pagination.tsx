import type { ComponentProps } from "react";
import {
    Pagination as UiSdkPagination,
    PaginationItem as UiSdkPaginationItem,
    PaginationList as UiSdkPaginationList,
    PaginationNext as UiSdkPaginationNext,
    PaginationPrevious as UiSdkPaginationPrevious,
} from "@ui-sdk/react/pagination";
import { Button } from "../ui/button.tsx";
import { cn } from "../../lib/utils.ts";

/**
 * Footer of a paged management list: the total on the start side, page
 * buttons on the end side only when there is more than one page.
 */
export function Pagination(
    {
        total,
        page,
        pageCount,
        busy = false,
        onPageChange,
        label,
        className,
        ...props
    }: Omit<ComponentProps<"nav">, "children"> & {
        /** Already worded total, e.g. "共 6 位". */
        total: string;
        page: number;
        pageCount: number;
        busy?: boolean;
        onPageChange: (page: number) => void;
        label: string;
    },
) {
    const paged = pageCount > 1;
    const safePageCount = Math.max(1, pageCount);
    const renderStepButton: ComponentProps<
        typeof UiSdkPaginationPrevious
    >["render"] = (stepProps, state) => (
        <Button
            type="button"
            variant="outline"
            size="sm"
            {...stepProps}
            disabled={busy || state.disabled}
        />
    );
    return (
        <UiSdkPagination
            className={cn("pagination", className)}
            aria-label={label}
            page={Math.min(Math.max(1, page), safePageCount)}
            pageCount={safePageCount}
            disabled={busy}
            onPageChange={(nextPage) => onPageChange(nextPage)}
            {...props}
        >
            <span>
                {paged ? `${total} · 第 ${page} / ${pageCount} 页` : total}
            </span>
            {paged && (
                <UiSdkPaginationList className="action-group pagination-list">
                    <UiSdkPaginationItem>
                        <UiSdkPaginationPrevious render={renderStepButton}>
                            上一页
                        </UiSdkPaginationPrevious>
                    </UiSdkPaginationItem>
                    <UiSdkPaginationItem>
                        <UiSdkPaginationNext render={renderStepButton}>
                            下一页
                        </UiSdkPaginationNext>
                    </UiSdkPaginationItem>
                </UiSdkPaginationList>
            )}
        </UiSdkPagination>
    );
}
