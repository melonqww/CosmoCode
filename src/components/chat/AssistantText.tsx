import { VisualErrorBoundary, loadVisualModule } from "./VisualErrorBoundary";
import { VisualBlockView } from "./VisualBlocks";
import { parseVisualCode, looksLikeVisualCode } from "../../lib/visualBlocks";
import { useTranslation } from "react-i18next";
import { t } from "../../i18n";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  lazy,
  Suspense,
  createContext,
  useContext,
  useMemo,
  isValidElement,
  memo,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { CopyResultIcon } from "../ui/Icons";
const VisualScope = createContext("");
const VisualStreaming = createContext(false);
function plainText(value: ReactNode): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(plainText).join("");
  if (isValidElement<{ children?: ReactNode }>(value)) return plainText(value.props.children);
  return "";
}
function CodeBlock({ children }: { children?: ReactNode }) {
  useTranslation();
  const [state, setState] = useState<"idle" | "copied" | "error">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(() => setState("idle"), 2200);
    return () => window.clearTimeout(timer);
  }, [state]);
  const code = plainText(children);
  const child = Array.isArray(children) ? children[0] : children;
  const className = isValidElement<{ className?: string }>(child) ? child.props.className : "";
  const languageTag = className?.match(/language-([\w+-]+)/)?.[1] ?? "";
  const language = languageTag || t("Текст");
  const scope = useContext(VisualScope);
  const streaming = useContext(VisualStreaming);
  const visual = useMemo(() => parseVisualCode(code, languageTag), [code, languageTag]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setState("copied");
    } catch {
      setState("error");
    }
  }
  if (visual)
    return (
      <VisualErrorBoundary resetKey={code}>
        <VisualBlockView block={visual} scope={scope} />
      </VisualErrorBoundary>
    );
  if (streaming && looksLikeVisualCode(code, languageTag))
    return (
      <div className="visual-block visual-block-loading" role="status">
        <span className="activity-spinner" aria-hidden="true" />
        {t("Подготавливаем визуальный блок…")}
      </div>
    );
  return (
    <div className="assistant-code-block">
      <header>
        <span>{language}</span>
        <button
          type="button"
          className="code-block-copy"
          onClick={() => void copy()}
          data-tooltip={t("Скопировать содержимое блока")}
          aria-label={t("Скопировать содержимое блока")}
        >
          <CopyResultIcon />
          <span aria-live="polite">
            {state === "copied"
              ? t("Скопировано")
              : state === "error"
                ? t("Не удалось скопировать")
                : t("Копировать")}
          </span>
        </button>
      </header>
      <pre>{children}</pre>
    </div>
  );
}
export const AssistantText = memo(function AssistantText({
  text,
  blockScope = "",
  streaming = false,
}: {
  text: string;
  blockScope?: string;
  streaming?: boolean;
}) {
  useTranslation();
  const [error, setError] = useState("");
  const [mathAttempt, setMathAttempt] = useState(0);
  const MathMarkdown = useMemo(
    () => lazy(() => loadVisualModule(() => import("./MathMarkdown"))),
    [mathAttempt],
  );
  const safe = (address: string) => {
    try {
      const url = new URL(address);
      return ["https:", "http:"].includes(url.protocol) ? url.href : "";
    } catch {
      return "";
    }
  };
  const components: Components = {
    pre: CodeBlock,
    a: ({ href, children }) => (
      <a
        href={href}
        onClick={(event) => {
          event.preventDefault();
          if (href) void openUrl(href).catch(() => setError(t("Не удалось открыть ссылку.")));
        }}
      >
        {children}
      </a>
    ),
    img: ({ src, alt }) =>
      src ? (
        <a
          href={src}
          onClick={(event) => {
            event.preventDefault();
            void openUrl(src).catch(() => setError(t("Не удалось открыть изображение.")));
          }}
        >
          {alt || t("Открыть изображение")}
        </a>
      ) : null,
  };
  const containsMath = /\\+(?:ce|pu)\s*\{|\$\$|\\\(|\\\[|\$[^$\n]+\$/.test(text);
  return (
    <VisualScope.Provider value={blockScope}>
      <VisualStreaming.Provider value={streaming}>
        <div className="assistant-markdown">
          {containsMath ? (
            <VisualErrorBoundary
              resetKey={String(mathAttempt)}
              onRetry={() => setMathAttempt((value) => value + 1)}
            >
              <Suspense
                fallback={
                  <div className="math-loading" role="status">
                    {t("Подготавливаем математику…")}
                  </div>
                }
              >
                <MathMarkdown text={text} components={components} urlTransform={safe} />
              </Suspense>
            </VisualErrorBoundary>
          ) : (
            <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={safe} components={components}>
              {text}
            </ReactMarkdown>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      </VisualStreaming.Provider>
    </VisualScope.Provider>
  );
});
