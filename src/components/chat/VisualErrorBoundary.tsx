import { Component, type ErrorInfo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
type Props = {
  children: ReactNode;
  resetKey?: string;
  onRetry?: () => void;
  fallback: (retry: () => void) => ReactNode;
};
class RenderBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("CosmoCode: visual block could not render", error, info.componentStack);
  }
  componentDidUpdate(previous: Props) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }
  retry = () => {
    this.props.onRetry?.();
    this.setState({ failed: false });
  };
  render() {
    return this.state.failed ? this.props.fallback(this.retry) : this.props.children;
  }
}
export function VisualErrorBoundary({
  children,
  resetKey,
  onRetry,
}: {
  children: ReactNode;
  resetKey?: string;
  onRetry?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <RenderBoundary
      resetKey={resetKey}
      onRetry={onRetry}
      fallback={(retry) => (
        <div className="visual-block-error" role="alert">
          <p>{t("Не удалось показать этот блок. Чат продолжает работать.")}</p>
          {onRetry && (
            <button type="button" onClick={retry}>
              {t("Повторить загрузку")}
            </button>
          )}
        </div>
      )}
    >
      {children}
    </RenderBoundary>
  );
}
export async function loadVisualModule<T>(load: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await load();
    } catch (error) {
      lastError = error;
      if (attempt < 2) await new Promise((resolve) => window.setTimeout(resolve, 300 * (attempt + 1)));
    }
  }
  throw lastError;
}
