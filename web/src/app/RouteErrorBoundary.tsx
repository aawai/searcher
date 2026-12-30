import React, { type ReactNode } from "react";
import { PageShell } from "../components/searcher/PageShell.tsx";
import { PageHeader } from "../components/searcher/PageHeader.tsx";
import { ActionGroup, LoadingState } from "../components/searcher/semantic.tsx";
import { Illustration } from "../components/illustrations/Illustration.tsx";
import { Button } from "../components/ui/button.tsx";

export interface RouteErrorBoundaryProps {
    children: ReactNode;
    locationKey?: string;
}

interface RouteErrorBoundaryState {
    hasError: boolean;
    error: Error | null;
    lastLocationKey?: string;
}

export class RouteErrorBoundary extends React.Component<
    RouteErrorBoundaryProps,
    RouteErrorBoundaryState
> {
    constructor(props: RouteErrorBoundaryProps) {
        super(props);
        this.state = {
            hasError: false,
            error: null,
            lastLocationKey: props.locationKey,
        };
    }

    static getDerivedStateFromError(
        error: Error,
    ): Partial<RouteErrorBoundaryState> {
        return { hasError: true, error };
    }

    static getDerivedStateFromProps(
        props: RouteErrorBoundaryProps,
        state: RouteErrorBoundaryState,
    ): Partial<RouteErrorBoundaryState> | null {
        if (state.lastLocationKey !== props.locationKey) {
            return {
                hasError: false,
                error: null,
                lastLocationKey: props.locationKey,
            };
        }
        return null;
    }

    override componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
        console.error("Route chunk loading failed:", error, errorInfo);
    }

    override render() {
        return this.state.hasError ? <RouteErrorFallback /> : this.props.children;
    }
}

// A failed deployment can also take down the lazy illustration chunk. Keep
// recovery controls in the static shell even if its decoration cannot load.
class ErrorIllustration extends React.Component<object, { failed: boolean }> {
    override state = { failed: false };

    static getDerivedStateFromError() {
        return { failed: true };
    }

    override render() {
        return this.state.failed ? null : (
            <Illustration
                name="load-error"
                size="md"
                className="system-illustration--utility"
            />
        );
    }
}

export function RouteErrorFallback() {
    return (
        <PageShell
            archetype="utility"
            role="alert"
            aria-live="assertive"
            data-testid="route-error-boundary"
        >
            <div className="route-error-fallback">
                <ErrorIllustration />
                <PageHeader title="页面加载失败" />
                <ActionGroup>
                    <Button
                        type="button"
                        variant="default"
                        onClick={() => globalThis.location.reload()}
                        data-testid="route-retry-button"
                    >
                        重试
                    </Button>
                    <Button
                        type="button"
                        variant="ghost"
                        onClick={() => {
                            globalThis.location.href = "/";
                        }}
                    >
                        返回首页
                    </Button>
                </ActionGroup>
            </div>
        </PageShell>
    );
}

export function RouteLoadingFallback() {
    return (
        <div
            role="status"
            aria-busy="true"
            className="route-loading-fallback"
            data-testid="route-loading-fallback"
        >
            <LoadingState announce={false}>加载中…</LoadingState>
        </div>
    );
}
