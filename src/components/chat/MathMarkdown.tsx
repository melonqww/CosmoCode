import "katex/contrib/mhchem";
import { useMemo } from "react";
import ReactMarkdown, { type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { normalizeMathMarkdown } from "../../lib/markdownMath";
import "katex/dist/katex.min.css";
import "./MathBlocks.css";
export default function MathMarkdown({
  text,
  components,
  urlTransform,
}: {
  text: string;
  components: Options["components"];
  urlTransform: Options["urlTransform"];
}) {
  const normalized = useMemo(() => normalizeMathMarkdown(text), [text]);
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[
        [rehypeKatex, { trust: false, maxExpand: 500, maxSize: 12, strict: "ignore", macros: {} }],
      ]}
      components={components}
      urlTransform={urlTransform}
    >
      {normalized}
    </ReactMarkdown>
  );
}
