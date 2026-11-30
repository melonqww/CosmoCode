import { chartLabelLayout } from "../../lib/chartLabels";
import { MathBlockLoader } from "./MathBlockLoader";
import { memo, useMemo, useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { locale } from "../../i18n";
import {
  visualFingerprint,
  type VisualBlock,
  type VisualTable,
  type VisualChart,
  type VisualTasks,
} from "../../lib/visualBlocks";
import "./VisualBlocks.css";
const colors = ["#8cadd0", "#b1a0cb", "#91baa4", "#c4b58f", "#93bfc3"];
function cell(value: unknown) {
  return value === null ? "—" : String(value);
}
export const VisualBlockView = memo(function VisualBlockView({
  block,
  scope = "",
}: {
  block: VisualBlock;
  scope?: string;
}) {
  return (
    <section
      className={"visual-block visual-" + block.type}
      data-cosmo-visual={JSON.stringify(block)}
      aria-label={block.title}
    >
      {block.title && (
        <header className="visual-block-heading">
          <strong>{block.title}</strong>
        </header>
      )}
      {block.type === "math_plot" || block.type === "formula" || block.type === "solution" ? (
        <MathBlockLoader key={visualFingerprint(block)} block={block} />
      ) : block.type === "table" ? (
        <VisualTableView block={block} />
      ) : block.type === "chart" ? (
        <VisualChartView block={block} />
      ) : block.type === "tasks" ? (
        <VisualTasksView key={scope + visualFingerprint(block)} block={block} scope={scope} />
      ) : (
        <div className="visual-cards-grid">
          {block.items.map((item, index) => (
            <article key={index}>
              <span>{item.label}</span>
              <strong>{item.value}</strong>
              {item.detail && <p>{item.detail}</p>}
            </article>
          ))}
        </div>
      )}
    </section>
  );
});
function VisualTableView({ block }: { block: VisualTable }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState(""),
    [sort, setSort] = useState<{ index: number; descending: boolean } | null>(null),
    [page, setPage] = useState(0),
    [copied, setCopied] = useState(false),
    [error, setError] = useState("");
  const rows = useMemo(() => {
    const search = query.trim().toLocaleLowerCase(locale());
    const found = block.rows
      .map((values, id) => ({ values, id }))
      .filter(
        (row) =>
          !search || row.values.some((value) => cell(value).toLocaleLowerCase(locale()).includes(search)),
      );
    if (sort)
      found.sort((a, b) => {
        const left = a.values[sort.index],
          right = b.values[sort.index];
        const result =
          typeof left === "number" && typeof right === "number"
            ? left - right
            : cell(left).localeCompare(cell(right), locale(), { numeric: true });
        return (sort.descending ? -result : result) || a.id - b.id;
      });
    return found;
  }, [block, query, sort]);
  const lastPage = Math.max(0, Math.ceil(rows.length / 20) - 1),
    activePage = Math.min(page, lastPage);
  async function copy() {
    try {
      await navigator.clipboard.writeText(
        [block.columns, ...rows.map((row) => row.values.map(cell))].map((row) => row.join("\t")).join("\n"),
      );
      setCopied(true);
      setError("");
    } catch {
      setError(t("Не удалось скопировать таблицу"));
    }
  }
  return (
    <>
      <div className="visual-table-tools">
        <input
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setPage(0);
            setCopied(false);
          }}
          placeholder={t("Поиск в таблице")}
          aria-label={t("Поиск в таблице")}
        />
        <button type="button" onClick={() => void copy()}>
          {t(copied ? "Скопировано" : "Копировать таблицу")}
        </button>
      </div>
      <div className="visual-table-scroll">
        <table>
          <thead>
            <tr>
              {block.columns.map((name, index) => (
                <th
                  key={index}
                  scope="col"
                  aria-sort={sort?.index === index ? (sort.descending ? "descending" : "ascending") : "none"}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSort((current) => ({
                        index,
                        descending: current?.index === index ? !current.descending : false,
                      }));
                      setPage(0);
                      setCopied(false);
                    }}
                  >
                    {name}
                    <span aria-hidden="true">
                      {sort?.index === index ? (sort.descending ? "↓" : "↑") : "↕"}
                    </span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(activePage * 20, activePage * 20 + 20).map((row) => (
              <tr key={row.id}>
                {row.values.map((value, index) => (
                  <td key={index}>{cell(value)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <p className="visual-empty">{t("Нет подходящих строк")}</p>}
      <footer className="visual-table-footer">
        <span>{t("Строк: {{count}}", { count: rows.length })}</span>
        {lastPage > 0 && (
          <div>
            <button
              type="button"
              disabled={activePage === 0}
              onClick={() => setPage(activePage - 1)}
              aria-label={t("Предыдущая страница")}
            >
              ‹
            </button>
            <span>
              {activePage + 1} / {lastPage + 1}
            </span>
            <button
              type="button"
              disabled={activePage === lastPage}
              onClick={() => setPage(activePage + 1)}
              aria-label={t("Следующая страница")}
            >
              ›
            </button>
          </div>
        )}
      </footer>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
function VisualChartView({ block }: { block: VisualChart }) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<{ point: number; series: number } | null>(null),
    [data, setData] = useState(false);
  const values = block.series.flatMap((series) => series.values);
  const minimum = Math.min(0, ...values),
    maximum = Math.max(0, ...values),
    range = maximum - minimum || 1;
  const left = 58,
    top = 18,
    width = 540,
    height = 190;
  const y = (value: number) => top + height - ((value - minimum) / range) * height;
  const x = (index: number) =>
    left +
    (block.style === "bar"
      ? ((index + 0.5) * width) / block.labels.length
      : block.labels.length === 1
        ? width / 2
        : (index * width) / (block.labels.length - 1));
  const format = (value: number) =>
    value.toLocaleString(locale(), { maximumFractionDigits: 2 }) + (block.unit ? " " + block.unit : "");
  const total = block.series[0].values.reduce((sum, value) => sum + value, 0);
  let angle = -Math.PI / 2;
  const donut = block.style === "donut",
    circular = donut || block.style === "pie";
  const layout = chartLabelLayout(block.labels),
    numbered = !circular && layout.numbered,
    ticks = layout.ticks;
  return (
    <>
      <div className="visual-chart-toolbar">
        <div className="visual-chart-legend">
          {(circular ? block.labels : block.series.map((series) => series.name)).map((name, index) => (
            <span key={index}>
              <i style={{ background: colors[index % colors.length] }} />
              {name}
            </span>
          ))}
        </div>
        <button type="button" onClick={() => setData((value) => !value)} aria-expanded={data}>
          {t(data ? "Скрыть данные" : "Показать данные")}
        </button>
      </div>
      <svg
        className="visual-chart-svg"
        viewBox="0 0 640 250"
        role="group"
        aria-label={block.title || t("График")}
      >
        {!circular && (
          <>
            {[0, 1, 2, 3, 4].map((index) => {
              const value = minimum + (range * index) / 4;
              return (
                <g key={index}>
                  <line
                    className="visual-chart-grid"
                    x1={left}
                    y1={y(value)}
                    x2={left + width}
                    y2={y(value)}
                  />
                  <text className="visual-chart-axis" x={left - 9} y={y(value) + 4} textAnchor="end">
                    {value.toLocaleString(locale(), { maximumFractionDigits: 1, notation: "compact" })}
                  </text>
                </g>
              );
            })}
            <line className="visual-chart-baseline" x1={left} y1={y(0)} x2={left + width} y2={y(0)} />
            {ticks.map((index) => (
              <text className="visual-chart-axis" key={index} x={x(index)} y={235} textAnchor="middle">
                {numbered ? String(index + 1) : block.labels[index]}
              </text>
            ))}
          </>
        )}
        {circular
          ? block.series[0].values.map((value, index) => {
              const from = angle,
                to = angle + (value / total) * Math.PI * 2;
              angle = to;
              if (!value) return null;
              const cx = 320,
                cy = 118,
                r = 88;
              const props = {
                tabIndex: 0,
                role: "img",
                className: "visual-chart-mark",
                onMouseEnter: () => setSelected({ point: index, series: 0 }),
                onFocus: () => setSelected({ point: index, series: 0 }),
                "aria-label": block.labels[index] + ": " + format(value),
              };
              if (value === total)
                return (
                  <circle
                    key={index}
                    {...props}
                    cx={cx}
                    cy={cy}
                    r={r}
                    fill={donut ? "none" : colors[index % colors.length]}
                    stroke={donut ? colors[index % colors.length] : "none"}
                    strokeWidth={donut ? 30 : 0}
                  />
                );
              const path =
                "M " +
                (cx + r * Math.cos(from)) +
                " " +
                (cy + r * Math.sin(from)) +
                " A " +
                r +
                " " +
                r +
                " 0 " +
                (to - from > Math.PI ? 1 : 0) +
                " 1 " +
                (cx + r * Math.cos(to)) +
                " " +
                (cy + r * Math.sin(to));
              return (
                <path
                  key={index}
                  {...props}
                  d={donut ? path : "M " + cx + " " + cy + " L " + path.slice(2) + " Z"}
                  fill={donut ? "none" : colors[index % colors.length]}
                  stroke={donut ? colors[index % colors.length] : "none"}
                  strokeWidth={donut ? 30 : 0}
                />
              );
            })
          : block.series.map((series, seriesIndex) => (
              <g key={seriesIndex}>
                {block.style === "line" && (
                  <polyline
                    fill="none"
                    stroke={colors[seriesIndex]}
                    strokeWidth={2.5}
                    points={series.values.map((value, index) => x(index) + "," + y(value)).join(" ")}
                  />
                )}
                {series.values.map((value, index) => {
                  const props = {
                    tabIndex: 0,
                    role: "img",
                    className: "visual-chart-mark",
                    fill: colors[seriesIndex],
                    onMouseEnter: () => setSelected({ point: index, series: seriesIndex }),
                    onFocus: () => setSelected({ point: index, series: seriesIndex }),
                    "aria-label": block.labels[index] + ", " + series.name + ": " + format(value),
                  };
                  if (block.style === "line")
                    return (
                      <circle
                        key={index}
                        {...props}
                        cx={x(index)}
                        cy={y(value)}
                        r={selected?.point === index && selected.series === seriesIndex ? 5 : 3.5}
                      />
                    );
                  const groupWidth = width / block.labels.length,
                    barWidth = Math.max(1, (groupWidth * 0.7) / block.series.length);
                  return (
                    <rect
                      key={index}
                      {...props}
                      x={left + index * groupWidth + groupWidth * 0.15 + seriesIndex * barWidth}
                      y={Math.min(y(value), y(0))}
                      width={Math.max(1, barWidth - 1)}
                      height={Math.max(1, Math.abs(y(value) - y(0)))}
                      rx={2}
                    />
                  );
                })}
              </g>
            ))}
        {donut && (
          <>
            <text className="visual-donut-value" x={320} y={116} textAnchor="middle">
              {total.toLocaleString(locale(), { maximumFractionDigits: 1, notation: "compact" })}
            </text>
            <text className="visual-chart-axis" x={320} y={140} textAnchor="middle">
              {block.unit || t("Всего")}
            </text>
          </>
        )}
      </svg>
      {numbered && (
        <ol className="visual-chart-labels">
          {block.labels.map((label, index) => (
            <li key={index}>
              <span>{index + 1}</span>
              <span>{label}</span>
            </li>
          ))}
        </ol>
      )}
      {circular && (
        <p className="visual-chart-note">
          {t("Сумма значений")}: {format(total)}. {t("Размер секторов рассчитан относительно этой суммы.")}
        </p>
      )}
      {block.labelsGenerated && (
        <p className="visual-chart-note">{t("Названия категорий не указаны — показаны номера.")}</p>
      )}
      <div className="visual-chart-readout" aria-live="polite">
        {selected ? (
          <>
            <strong>{block.labels[selected.point]}</strong>
            <span>
              {block.series[selected.series].name}:{" "}
              {format(block.series[selected.series].values[selected.point])}
            </span>
          </>
        ) : (
          <span>{t("Наведите на график, чтобы увидеть значения")}</span>
        )}
      </div>
      {data && (
        <VisualTableView
          block={{
            type: "table",
            columns: [t("Показатель"), ...block.series.map((series) => series.name)],
            rows: block.labels.map((label, index) => [
              label,
              ...block.series.map((series) => series.values[index]),
            ]),
          }}
        />
      )}
    </>
  );
}
function VisualTasksView({ block, scope }: { block: VisualTasks; scope: string }) {
  const snapshotRoot = useRef<HTMLDivElement>(null);
  const { t } = useTranslation(),
    key = "cosmocode-visual-tasks-v1:" + scope + ":" + visualFingerprint(block);
  const [done, setDone] = useState<boolean[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) || "null");
      if (
        Array.isArray(saved) &&
        saved.length === block.items.length &&
        saved.every((value) => typeof value === "boolean")
      )
        return saved;
    } catch {
      /* Checklist works without storage. */
    }
    return block.items.map((item) => !!item.done);
  });
  useEffect(() => {
    snapshotRoot.current
      ?.closest("[data-cosmo-visual]")
      ?.setAttribute(
        "data-cosmo-visual",
        JSON.stringify({
          ...block,
          items: block.items.map((item, index) => ({ ...item, done: done[index] })),
        }),
      );
  }, [block, done]);
  function toggle(index: number) {
    const next = done.map((value, id) => (id === index ? !value : value));
    setDone(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* Changes remain for this view. */
    }
  }
  const completed = done.filter(Boolean).length;
  return (
    <>
      <div className="visual-task-progress" ref={snapshotRoot}>
        <span>{t("Выполнено {{completed}} из {{total}}", { completed, total: done.length })}</span>
        <progress value={completed} max={done.length} />
      </div>
      <ul className="visual-task-list">
        {block.items.map((item, index) => (
          <li key={index} className={done[index] ? "checked" : ""}>
            <label>
              <input type="checkbox" checked={done[index]} onChange={() => toggle(index)} />
              <span>{item.text}</span>
            </label>
          </li>
        ))}
      </ul>
    </>
  );
}
