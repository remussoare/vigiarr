import React, { Component, type ReactNode } from 'react';
import i18n from '../i18n';

interface ErrorBoundaryProps {
  children: ReactNode;
  fallbackTitle?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error?: Error;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('ErrorBoundary caught error:', error, errorInfo);
  }

  handleReset = () => {
    this.setState({ hasError: false, error: undefined });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex flex-col items-center justify-center p-8 min-h-[300px] text-center bg-surface text-ink border border-border rounded-2xl m-4">
          <div className="w-12 h-12 rounded-full bg-rose-500/15 text-rose-500 flex items-center justify-center mb-4">
            <span className="material-symbols-rounded text-2xl">error</span>
          </div>
          <h3 className="text-lg font-bold text-ink mb-2">
            {this.props.fallbackTitle || i18n.t('ui:errorBoundary.title')}
          </h3>
          <p className="text-xs text-muted max-w-md mb-6 leading-relaxed">
            {this.state.error?.message || i18n.t('ui:errorBoundary.message')}
          </p>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={this.handleReset}
              className="px-4 py-2 rounded-xl bg-surface-2 hover:bg-surface-3 text-ink text-xs font-bold border border-border transition-all cursor-pointer"
            >
              {i18n.t('ui:errorBoundary.retry')}
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-xl bg-selected-bg text-selected-ink hover:opacity-90 text-xs font-bold shadow-md transition-all cursor-pointer"
            >
              {i18n.t('ui:errorBoundary.reload')}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
