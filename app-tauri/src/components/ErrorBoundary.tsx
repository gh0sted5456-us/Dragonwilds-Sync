import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RotateCcw, RefreshCw } from "lucide-react";

interface ErrorBoundaryProps {
  children: ReactNode;
  label?: string;
  fullScreen?: boolean;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[ErrorBoundary]", this.props.label ?? "root", error, info.componentStack);
  }

  private handleReset = () => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    const { label, fullScreen } = this.props;
    return (
      <div
        role="alert"
        className={
          fullScreen
            ? "h-screen w-screen flex items-center justify-center bg-[#07080c] text-zinc-100 p-6"
            : "flex items-center justify-center p-6 min-h-[260px]"
        }
      >
        <div className="w-full max-w-lg rounded-2xl border border-rose-500/30 bg-zinc-950/90 p-6 space-y-4 shadow-2xl">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0 space-y-1">
              <h2 className="text-base font-semibold text-zinc-100">
                {label ? `${label} encountered an error` : "Something went wrong"}
              </h2>
              <p className="text-xs text-zinc-400">
                You can reset this view or reload the launcher. Your profiles and staged files on disk are unaffected.
              </p>
            </div>
          </div>
          <pre className="max-h-40 overflow-auto rounded-lg border border-white/10 bg-black/50 p-3 text-[11px] font-mono text-rose-200 whitespace-pre-wrap break-words select-text">
            {error.message || String(error)}
          </pre>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={this.handleReset}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 hover:bg-white/10 px-3.5 py-2 text-xs font-medium text-zinc-200"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              Reset View
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 px-3.5 py-2 text-xs font-semibold text-zinc-950"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              Reload Launcher
            </button>
          </div>
        </div>
      </div>
    );
  }
}
