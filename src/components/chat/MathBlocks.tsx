import "katex/contrib/mhchem";
import { normalizeLatex } from "../../lib/latexFormatting";
import MathMarkdown from "./MathMarkdown";
import { memo, useId, useMemo, useState, useRef, useEffect, type MouseEvent } from "react";
import katex from "katex";
import "katex/dist/katex.min.css";
import { useTranslation } from "react-i18next";
import { locale } from "../../i18n";
import {
  compileMathExpression,
  type MathPlotBlock,
  type FormulaBlock,
  type MathSolutionBlock,
} from "../../lib/mathBlocks";
import "./MathBlocks.css";
const colors = ["#8cadd0", "#b1a0cb", "#91baa4", "#c4b58f"];
export const MathFormula = memo(function MathFormula({ latex }: { latex: string }) {
  const { t } = useTranslation(),
    [copied, setCopied] = useState(false),
    [error, setError] = useState("");
  const rendered = useMemo(() => {
    try {
      return {
        html: katex.renderToString(normalizeLatex(latex), {
          displayMode: true,
          throwOnError: true,
          trust: false,
          strict: "ignore",
          output: "htmlAndMathml",
          maxExpand: 500,
          maxSize: 12,
          macros: {},
        }),
        invalid: false,
      };
    } catch {
      return { html: "", invalid: true };
    }
  }, [latex]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(normalizeLatex(latex));
      setCopied(true);
      setError("");
    } catch {
      setError(t("Не удалось скопировать формулу"));
    }
  }
  return (
    <div className="math-formula">
      <div className="math-formula-content">
        {rendered.invalid ? (
          <>
            <p role="status">{t("Формула содержит неподдерживаемую запись")}</p>
            <code>{latex}</code>
          </>
        ) : (
          <div dangerouslySetInnerHTML={{ __html: rendered.html }} />
        )}
      </div>
      <button
        type="button"
        className="math-copy-formula"
        onClick={() => void copy()}
        data-tooltip={t(copied ? "Скопировано" : "Копировать формулу")}
        aria-label={t("Копировать формулу")}
      >
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <rect x="7" y="6" width="10" height="11" rx="1.5" />
          <path d="M12 6V3H3v10h4" />
        </svg>
      </button>
      {error && <small role="alert">{error}</small>}
    </div>
  );
});
function FormulaView({ block }: { block: FormulaBlock }) {
  return (
    <div className="math-formula-block">
      <MathFormula latex={block.latex} />
      {block.description && <MathMarkdown text={block.description} components={{}} urlTransform={() => ""} />}
    </div>
  );
}
function SolutionView({ block }: { block: MathSolutionBlock }) {
  const { t } = useTranslation();
  return (
    <div className="math-solution">
      <ol>
        {block.steps.map((step, index) => (
          <li key={index}>
            <span className="math-solution-number">{index + 1}</span>
            <div>
              <MathMarkdown text={step.text} components={{}} urlTransform={() => ""} />
              {step.latex && <MathFormula latex={step.latex} />}
            </div>
          </li>
        ))}
      </ol>
      {block.result && (
        <div className="math-solution-result">
          <strong>{t("Ответ")}</strong>
          <MathFormula latex={block.result} />
        </div>
      )}
    </div>
  );
}
function numeric(value: number) {
  return value.toLocaleString(locale(), { maximumSignificantDigits: 6 });
}
function PlotView({ block }: { block: MathPlotBlock }) {
  const snapshotRoot = useRef<HTMLDivElement>(null);
  const { t } = useTranslation(),
    clipId = "math-plot-" + useId().replace(/:/g, "");
  const [range, setRange] = useState<[number, number]>(block.xRange),
    [variables, setVariables] = useState<Record<string, number>>(() =>
      Object.fromEntries((block.parameters ?? []).map((p) => [p.name, p.value])),
    );
  const [cursor, setCursor] = useState<number | null>(null),
    [enabled, setEnabled] = useState(() => block.functions.map(() => true)),
    [showValues, setShowValues] = useState(false);
  const compiled = useMemo(
    () =>
      block.functions.map((fn) => {
        try {
          return {
            evaluate: compileMathExpression(
              fn.expression,
              (block.parameters ?? []).map((p) => p.name),
            ),
            error: "",
          };
        } catch (error) {
          return {
            evaluate: undefined,
            error: error instanceof Error ? error.message : "Некорректное выражение",
          };
        }
      }),
    [block],
  );
  useEffect(() => {
    const holder = snapshotRoot.current?.closest("[data-cosmo-visual]");
    if (!holder) return;
    const visible = block.functions.filter((_fn, index) => enabled[index]);
    holder.setAttribute(
      "data-cosmo-visual",
      JSON.stringify({
        ...block,
        functions: visible.length ? visible : block.functions,
        xRange: range,
        parameters: (block.parameters ?? []).map((parameter) => ({
          ...parameter,
          value: variables[parameter.name],
        })),
      }),
    );
  }, [block, range, variables, enabled]);
  const samples = useMemo(
    () =>
      compiled.map((fn) =>
        Array.from({ length: 501 }, (_, index) => {
          const x = range[0] + ((range[1] - range[0]) * index) / 500;
          let y: number | undefined;
          try {
            y = fn.evaluate?.(x, variables);
          } catch {
            y = undefined;
          }
          return { x, y: typeof y === "number" && Number.isFinite(y) && Math.abs(y) < 1e12 ? y : null };
        }),
      ),
    [compiled, range, variables],
  );
  const domain = useMemo(() => {
    if (block.yRange) return block.yRange;
    const all = samples
      .flatMap((series, index) => (enabled[index] ? series.flatMap((p) => (p.y === null ? [] : [p.y])) : []))
      .sort((a, b) => a - b);
    if (!all.length) return [-5, 5] as [number, number];
    let low = all[0],
      high = all[all.length - 1];
    const robustLow = all[Math.floor((all.length - 1) * 0.02)],
      robustHigh = all[Math.ceil((all.length - 1) * 0.98)];
    if (high - low > 20 * Math.max(robustHigh - robustLow, 1)) {
      low = robustLow;
      high = robustHigh;
    }
    const padding = Math.max((high - low) * 0.08, Math.abs(high) * 0.02, 1e-4);
    return [low - padding, high + padding] as [number, number];
  }, [samples, block.yRange, enabled]);
  const left = 65,
    top = 20,
    width = 540,
    height = 250,
    xSpan = range[1] - range[0],
    ySpan = domain[1] - domain[0];
  const px = (x: number) => left + ((x - range[0]) / xSpan) * width,
    py = (y: number) => top + height - ((y - domain[0]) / ySpan) * height;
  const selected = cursor === null ? null : Math.max(0, Math.min(500, cursor));
  const paths = useMemo(
    () =>
      samples.map((series) => {
        let path = "",
          pen = false,
          previous = 0;
        for (const point of series) {
          if (point.y === null || point.y < domain[0] - ySpan * 0.02 || point.y > domain[1] + ySpan * 0.02) {
            pen = false;
            continue;
          }
          const y = py(point.y);
          if (pen && Math.abs(y - previous) > height * 0.65) pen = false;
          path += (pen ? " L " : " M ") + px(point.x).toFixed(2) + " " + y.toFixed(2);
          pen = true;
          previous = y;
        }
        return path;
      }),
    [samples, domain, range],
  );
  function zoom(factor: number) {
    const center = (range[0] + range[1]) / 2,
      span = Math.max(1e-6, Math.min(1e6, xSpan * factor));
    const low = Math.max(-1e6, Math.min(1e6 - span, center - span / 2));
    setRange([low, low + span]);
    setCursor(null);
  }
  function selectAt(event: MouseEvent<SVGSVGElement>) {
    const svg = event.currentTarget,
      point = svg.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    const matrix = svg.getScreenCTM();
    if (!matrix) return;
    const local = point.matrixTransform(matrix.inverse());
    setCursor(Math.round(((local.x - left) / width) * 500));
  }
  return (
    <div className="math-plot" ref={snapshotRoot}>
      <div className="math-plot-toolbar">
        <div className="math-plot-functions">
          {block.functions.map((fn, index) => (
            <button
              type="button"
              key={index}
              aria-pressed={enabled[index]}
              data-tooltip={"y = " + fn.expression}
              onClick={() =>
                setEnabled((current) => current.map((value, id) => (id === index ? !value : value)))
              }
            >
              <i style={{ background: colors[index], opacity: enabled[index] ? 1 : 0.3 }} />
              <span>{fn.label || "y = " + fn.expression}</span>
            </button>
          ))}
        </div>
        <div className="math-plot-actions">
          <button
            type="button"
            onClick={() => zoom(0.66)}
            data-tooltip={t("Приблизить график")}
            aria-label={t("Приблизить график")}
          >
            +
          </button>
          <button
            type="button"
            onClick={() => zoom(1.5)}
            data-tooltip={t("Отдалить график")}
            aria-label={t("Отдалить график")}
          >
            −
          </button>
          <button
            type="button"
            onClick={() => {
              setRange(block.xRange);
              setVariables(Object.fromEntries((block.parameters ?? []).map((p) => [p.name, p.value])));
              setCursor(null);
            }}
          >
            {t("Сбросить")}
          </button>
        </div>
      </div>
      {compiled.some((fn) => fn.error) && (
        <p className="math-plot-warning" role="status">
          {t("Не удалось построить некоторые функции. Проверьте запись выражений.")}
          {compiled.map(
            (fn, index) =>
              fn.error && (
                <span className="math-plot-error-detail" key={index}>
                  {block.functions[index].label || "f" + (index + 1)}: {fn.error.startsWith("Неизвестная переменная или функция: ")
                    ? t("Неизвестная переменная или функция: {{name}}", {name:fn.error.slice("Неизвестная переменная или функция: ".length).replace("пустое выражение", t("пустое выражение"))})
                    : t(fn.error)}
                </span>
              ),
          )}
        </p>
      )}
      <svg
        className="math-plot-svg"
        viewBox="0 0 640 320"
        role="group"
        tabIndex={0}
        aria-label={block.title || t("График функций")}
        onMouseMove={selectAt}
        onMouseLeave={() => setCursor(null)}
        onFocus={() => setCursor(250)}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            setCursor((current) =>
              Math.max(0, Math.min(500, (current ?? 250) + (event.key === "ArrowRight" ? 5 : -5))),
            );
          }
        }}
      >
        <defs>
          <clipPath id={clipId}>
            <rect x={left} y={top} width={width} height={height} />
          </clipPath>
        </defs>
        {Array.from({ length: 6 }, (_, index) => {
          const x = range[0] + (xSpan * index) / 5,
            y = domain[0] + (ySpan * index) / 5;
          return (
            <g key={index}>
              <line className="math-plot-grid" x1={px(x)} x2={px(x)} y1={top} y2={top + height} />
              <line className="math-plot-grid" x1={left} x2={left + width} y1={py(y)} y2={py(y)} />
              <text className="math-plot-label" x={px(x)} y={top + height + 20} textAnchor="middle">
                {numeric(x)}
              </text>
              <text className="math-plot-label" x={left - 9} y={py(y) + 4} textAnchor="end">
                {numeric(y)}
              </text>
            </g>
          );
        })}
        {range[0] <= 0 && range[1] >= 0 && (
          <line className="math-plot-axis" x1={px(0)} x2={px(0)} y1={top} y2={top + height} />
        )}
        {domain[0] <= 0 && domain[1] >= 0 && (
          <line className="math-plot-axis" x1={left} x2={left + width} y1={py(0)} y2={py(0)} />
        )}
        <text className="math-plot-label" x={620} y={top + height + 20}>
          x
        </text>
        <text className="math-plot-label" x={left - 24} y={12}>
          y
        </text>
        <g clipPath={"url(#" + clipId + ")"}>
          {paths.map(
            (path, index) =>
              enabled[index] && (
                <path key={index} d={path} fill="none" stroke={colors[index]} strokeWidth={2.4} />
              ),
          )}
          {selected !== null && (
            <>
              <line
                className="math-plot-cursor"
                x1={px(samples[0][selected].x)}
                x2={px(samples[0][selected].x)}
                y1={top}
                y2={top + height}
              />
              {samples.map(
                (series, index) =>
                  enabled[index] &&
                  series[selected].y !== null && (
                    <circle
                      key={index}
                      cx={px(series[selected].x)}
                      cy={py(series[selected].y!)}
                      r={4}
                      fill={colors[index]}
                    />
                  ),
              )}
            </>
          )}
        </g>
      </svg>
      <div className="math-plot-readout" aria-live="polite">
        {selected === null ? (
          <span>{t("Наведите на график, чтобы увидеть значения")}</span>
        ) : (
          <>
            <strong>x = {numeric(samples[0][selected].x)}</strong>
            {samples.map(
              (series, index) =>
                enabled[index] && (
                  <span key={index}>
                    {block.functions[index].label || "f" + (index + 1)}:{" "}
                    {series[selected].y === null ? t("Не определено") : numeric(series[selected].y!)}
                  </span>
                ),
            )}
          </>
        )}
      </div>
      {(block.parameters ?? []).map((p) => (
        <label className="math-plot-parameter" key={p.name}>
          <span>
            {p.name} = {numeric(variables[p.name])}
          </span>
          <input
            type="range"
            min={p.min}
            max={p.max}
            step={p.step ?? (p.max - p.min) / 100}
            value={variables[p.name]}
            onChange={(event) =>
              setVariables((current) => ({ ...current, [p.name]: Number(event.target.value) }))
            }
            aria-label={p.name}
          />
          <small>
            {numeric(p.min)} … {numeric(p.max)}
          </small>
        </label>
      ))}
      <div className="math-plot-bottom">
        <small>
          {t("График построен численно. Разрывы и область определения учитываются при отображении.")}
        </small>
        <button type="button" onClick={() => setShowValues((value) => !value)}>
          {t(showValues ? "Скрыть данные" : "Показать данные")}
        </button>
      </div>
      {showValues && (
        <div className="visual-table-scroll">
          <table>
            <thead>
              <tr>
                <th>x</th>
                {block.functions.map((fn, index) => (
                  <th key={index}>{fn.label || fn.expression}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: 21 }, (_, row) => row * 25).map((index) => (
                <tr key={index}>
                  <td>{numeric(samples[0][index].x)}</td>
                  {samples.map((series, id) => (
                    <td key={id}>{series[index].y === null ? "—" : numeric(series[index].y!)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
export default function MathBlockView({
  block,
}: {
  block: MathPlotBlock | FormulaBlock | MathSolutionBlock;
}) {
  return block.type === "math_plot" ? (
    <PlotView block={block} />
  ) : block.type === "formula" ? (
    <FormulaView block={block} />
  ) : (
    <SolutionView block={block} />
  );
}
