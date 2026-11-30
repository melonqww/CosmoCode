import { lazy, Suspense, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MathPlotBlock, FormulaBlock, MathSolutionBlock } from "../../lib/mathBlocks";
import { VisualErrorBoundary, loadVisualModule } from "./VisualErrorBoundary";
export function MathBlockLoader({ block }: { block: MathPlotBlock | FormulaBlock | MathSolutionBlock }) {
  const { t } = useTranslation(),
    [attempt, setAttempt] = useState(0);
  const View = useMemo(() => lazy(() => loadVisualModule(() => import("./MathBlocks"))), [attempt]);
  return (
    <VisualErrorBoundary resetKey={String(attempt)} onRetry={() => setAttempt((value) => value + 1)}>
      <Suspense
        fallback={
          <div className="math-loading" role="status">
            {t("Подготавливаем математику…")}
          </div>
        }
      >
        <View block={block} />
      </Suspense>
    </VisualErrorBoundary>
  );
}
