import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

/** IMP-020: a render crash used to blank the whole page. Show a recoverable
 *  message instead — progress is in localStorage, so a reload is safe. */
class ErrorBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) {
    // eslint-disable-next-line no-console
    console.error('GitLearn fell over:', error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex h-dvh items-center justify-center bg-bg p-6 text-fg">
        <div className="max-w-md rounded-xl border border-border bg-surface p-5">
          <h1 className="mb-2 text-[16px] font-semibold">Something went wrong</h1>
          <p className="mb-4 text-[13px] leading-relaxed text-fg-muted">
            GitLearn hit an unexpected error. Your saved progress is still in this browser —
            reloading usually fixes it.
          </p>
          <button type="button" onClick={() => window.location.reload()}
            className="min-h-[32px] rounded-lg border border-accent bg-accent px-3 py-1.5 text-xs font-semibold text-[#04121f]">
            Reload GitLearn
          </button>
        </div>
      </div>
    );
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
