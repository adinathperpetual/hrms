// Safety net for the whole app. If any screen hits an unexpected error, React would
// otherwise remove everything and leave a blank page. This shows a short message and a
// Reload button instead, so nobody is left looking at an empty screen.
import { Component } from 'react';

export default class CrashScreen extends Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error, info) { console.error('App crashed:', error, info?.componentStack); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="min-h-dvh flex items-center justify-center p-6 bg-bg text-ink">
        <div className="max-w-sm text-center">
          <h1 className="font-display font-bold text-xl">Something went wrong on this screen</h1>
          <p className="text-muted mt-2 text-[15px]">Nothing you saved was lost. Reload to continue.</p>
          <button type="button" className="btn-primary mt-5" onClick={() => window.location.reload()}>Reload</button>
        </div>
      </div>
    );
  }
}
