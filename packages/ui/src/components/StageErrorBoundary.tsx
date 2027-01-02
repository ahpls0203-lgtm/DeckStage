import React from 'react';

interface StageErrorBoundaryProps {
  label?: string;
  resetKey?: string | number;
  publicOutput?: boolean;
  onStageFailure?: () => void;
  children: React.ReactNode;
}

interface StageErrorBoundaryState {
  hasError: boolean;
  message: string;
}

/**
 * Fault-isolation boundary for live presentation stages and slide cards.
 * Guarantees that an unexpected rendering error on a single slide or popup
 * never crashes the whole presentation window or locks out navigation controls.
 */
export class StageErrorBoundary extends React.Component<
  StageErrorBoundaryProps,
  StageErrorBoundaryState
> {
  constructor(props: StageErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown): StageErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error),
    };
  }

  componentDidCatch(): void {
    this.props.onStageFailure?.();
  }

  componentDidUpdate(prevProps: StageErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, message: '' });
    }
  }

  override render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }
    // 观众端永远不输出标题、路径、异常文本或工作台操作。
    if (this.props.publicOutput) {
      return <div aria-hidden="true" style={{ position: 'absolute', inset: 0, background: '#000' }} />;
    }
    return (
      <div
        style={{
          width: '100%',
          height: '100%',
          background: '#0B0C0F',
          color: '#E5E7EB',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 10,
          padding: 20,
          textAlign: 'center',
          fontSize: 13,
        }}
      >
        <div style={{ fontWeight: 600, color: '#F87171' }}>
          {this.props.label ? `${this.props.label} 渲染已自动隔离` : '当前画面渲染异常，已安全隔离'}
        </div>
        <div style={{ color: '#9CA3AF', maxWidth: 420, fontSize: 12 }}>
          演示主控与翻页/关闭操作不受影响。{this.state.message ? `(${this.state.message})` : ''}
        </div>
        <button
          type="button"
          className="ds-btn"
          onClick={() => this.setState({ hasError: false, message: '' })}
        >
          重试渲染
        </button>
      </div>
    );
  }
}
