import { AlertTriangle, RefreshCw } from 'lucide-react';
import React from 'react';
import { firebaseProjectConfig } from '../firebase';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  isQuotaError: boolean;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
      isQuotaError: false,
    };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    const raw = error?.message || 'An unexpected application error occurred.';
    let friendly = raw;
    let isQuotaError = raw.includes('Quota exceeded');

    try {
      const parsed = JSON.parse(raw) as { error?: string; operationType?: string; path?: string };
      if (parsed && typeof parsed.error === 'string') {
        friendly = `Firestore ${parsed.operationType ?? 'operation'} on "${parsed.path ?? 'unknown'}" failed: ${parsed.error}`;
        isQuotaError = parsed.error.includes('Quota exceeded');
      }
    } catch {
      // Keep original error message
    }

    return {
      hasError: true,
      errorMessage: friendly,
      isQuotaError,
    };
  }

  override componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('ErrorBoundary caught error:', error, info.componentStack);
  }

  override render() {
    if (this.state.hasError) {
      const upgradeUrl = `https://console.firebase.google.com/project/${firebaseProjectConfig.projectId}/firestore/databases/${firebaseProjectConfig.firestoreDatabaseId}/data?openUpgradeDialog=true`;
      return (
        <div className="min-h-screen bg-[#0B0E17] text-slate-100 flex items-center justify-center p-6">
          <div className="max-w-lg w-full border border-[#1E293B] bg-[#111827] rounded-lg p-6 space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-slate-100">
                  Workbench Recovery Notice
                </h2>
                <p className="text-xs text-slate-400 leading-relaxed font-mono">
                  {this.state.errorMessage}
                </p>
              </div>
            </div>

            {this.state.isQuotaError && (
              <div className="text-xs text-amber-200 bg-amber-950/30 border border-amber-800/60 rounded-md p-3 space-y-1.5">
                <p>
                  The Firestore free-tier daily quota has been reached and resets tomorrow. You can review Enterprise Spark limits or upgrade your database in the Firebase Console:
                </p>
                <a
                  href={upgradeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-block text-cyan-300 hover:text-cyan-200 underline underline-offset-2"
                >
                  Open Firestore Database Quota Settings
                </a>
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, errorMessage: '', isQuotaError: false })}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Return to Workbench
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
