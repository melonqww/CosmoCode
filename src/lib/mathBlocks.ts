export type MathParameter = { name: string; value: number; min: number; max: number; step?: number };
export type MathPlotBlock = {
  type: "math_plot";
  title?: string;
  functions: { expression: string; label?: string }[];
  xRange: [number, number];
  yRange?: [number, number];
  parameters?: MathParameter[];
};
export type FormulaBlock = { type: "formula"; title?: string; latex: string; description?: string };
export type MathSolutionBlock = {
  type: "solution";
  title?: string;
  steps: { text: string; latex?: string }[];
  result?: string;
};
type Node = (x: number, variables: Record<string, number>) => number;
const functions: Record<string, { arity: number; fn: (...values: number[]) => number }> = {
  sin: { arity: 1, fn: Math.sin },
  cos: { arity: 1, fn: Math.cos },
  tan: { arity: 1, fn: Math.tan },
  asin: { arity: 1, fn: Math.asin },
  acos: { arity: 1, fn: Math.acos },
  atan: { arity: 1, fn: Math.atan },
  sqrt: { arity: 1, fn: Math.sqrt },
  abs: { arity: 1, fn: Math.abs },
  exp: { arity: 1, fn: Math.exp },
  ln: { arity: 1, fn: Math.log },
  log: { arity: 1, fn: Math.log },
  log10: { arity: 1, fn: Math.log10 },
  floor: { arity: 1, fn: Math.floor },
  ceil: { arity: 1, fn: Math.ceil },
  pow: { arity: 2, fn: Math.pow },
  min: { arity: 2, fn: Math.min },
  max: { arity: 2, fn: Math.max },
};
export function validMathParameterName(name: unknown): name is string {
  return (
    typeof name === "string" &&
    /^[a-zA-Z][a-zA-Z0-9_]{0,15}$/.test(name) &&
    !["x", "pi", "e", "constructor", "prototype", "__proto__"].includes(name) &&
    !Object.prototype.hasOwnProperty.call(functions, name)
  );
}
// A small expression grammar. No eval, Function constructor, property access, or JavaScript execution.
export function compileMathExpression(source: string, parameters: string[] = []): Node {
  if (source.length > 300) throw Error("Выражение слишком длинное");
  const expression = source
    .replace(/^\s*(?:y|f\s*\(\s*x\s*\))\s*=\s*/i, "")
    .replace(/[−–]/g, "-")
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/π/g, "pi")
    .replace(/²/g, "^2")
    .replace(/³/g, "^3")
    .replace(/\*\*/g, "^")
    .trim();
  const tokens: string[] = [];
  let offset = 0;
  while (offset < expression.length) {
    if (/\s/.test(expression[offset])) {
      offset++;
      continue;
    }
    const rest = expression.slice(offset);
    const token =
      rest.match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/)?.[0] ??
      rest.match(/^[a-zA-Z][a-zA-Z0-9_]*/)?.[0] ??
      (/[+\-*/^(),]/.test(rest[0]) ? rest[0] : undefined);
    if (!token) throw Error("Неподдерживаемый символ в выражении");
    tokens.push(token);
    offset += token.length;
    if (tokens.length > 180) throw Error("Выражение слишком сложное");
  }
  let position = 0,
    depth = 0;
  function parse(minimum = 0): Node {
    if (++depth > 36) throw Error("Слишком глубокое выражение");
    const token = tokens[position++];
    let left: Node;
    if (token === "+" || token === "-") {
      const child = parse(25);
      left = token === "-" ? (x, v) => -child(x, v) : child;
    } else if (token === "(") {
      left = parse();
      if (tokens[position++] !== ")") throw Error("Не закрыта скобка");
    } else if (token !== undefined && /^(?:\d|\.)/.test(token)) {
      const value = Number(token);
      if (!Number.isFinite(value)) throw Error("Некорректное число");
      left = () => value;
    } else if (token === "x" || (token === "t" && !parameters.includes("t"))) left = (x) => x;
    else if (token === "pi") left = () => Math.PI;
    else if (token === "e") left = () => Math.E;
    else if (token && parameters.includes(token)) left = (_x, v) => v[token];
    else if (token && Object.prototype.hasOwnProperty.call(functions, token)) {
      const definition = functions[token];
      if (tokens[position++] !== "(") throw Error("У функции должны быть скобки");
      const args: Node[] = [parse()];
      while (tokens[position] === ",") {
        position++;
        args.push(parse());
      }
      if (tokens[position++] !== ")" || args.length !== definition.arity)
        throw Error("Некорректные аргументы функции");
      left = (x, v) => definition.fn(...args.map((arg) => arg(x, v)));
    } else throw Error("Неизвестная переменная или функция: " + (token ?? "пустое выражение"));
    for (;;) {
      const next = tokens[position];
      const implicit =
        next !== undefined && (next === "(" || /^[a-zA-Z]/.test(next) || /^(?:\d|\.)/.test(next));
      const operator = implicit ? "*" : next;
      const precedence =
        operator === "+" || operator === "-"
          ? 10
          : operator === "*" || operator === "/"
            ? 20
            : operator === "^"
              ? 30
              : -1;
      if (precedence < minimum) break;
      if (!implicit) position++;
      const right = parse(operator === "^" ? precedence : precedence + 1),
        before = left;
      left =
        operator === "+"
          ? (x, v) => before(x, v) + right(x, v)
          : operator === "-"
            ? (x, v) => before(x, v) - right(x, v)
            : operator === "*"
              ? (x, v) => before(x, v) * right(x, v)
              : operator === "/"
                ? (x, v) => before(x, v) / right(x, v)
                : (x, v) => Math.pow(before(x, v), right(x, v));
    }
    depth--;
    return left;
  }
  const evaluate = parse();
  if (position !== tokens.length) throw Error("Некорректное выражение");
  return evaluate;
}
export function validMathRange(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every((n) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 1e6) &&
    value[1] - value[0] >= 1e-6 &&
    value[1] - value[0] <= 1e6
  );
}
export const mathBlocksInstruction = [
  "Mathematics: write inline LaTeX between $...$ and complete display formulas between $$ on separate lines. Use \\frac, \\sqrt, superscripts/subscripts, \\int, \\sum, \\lim, \\begin{aligned}, \\begin{cases}, \\begin{pmatrix} where appropriate. Use display math for long formulas and aligned derivations, so the full formula can scroll horizontally. Avoid incomplete formulas and do not use Markdown code fences for a formula unless showing its source code.",
  'For function graphs use a cosmocode JSON block: {"type":"math_plot","title":"Parabola and line","functions":[{"expression":"a*x^2+b*x+c","label":"Parabola"},{"expression":"2*x+1","label":"Line"}],"xRange":[-5,5],"yRange":[-5,10],"parameters":[{"name":"a","value":1,"min":-3,"max":3,"step":0.1},{"name":"b","value":0,"min":-5,"max":5},{"name":"c","value":0,"min":-5,"max":5}]}. yRange and parameters are optional. The app samples the function; do not generate hundreds of points.',
  "Expressions support x, pi, e, + - * / ^, parentheses, sin cos tan asin acos atan sqrt abs exp ln log log10 floor ceil pow min max; trig uses radians, ln/log are natural logarithms. Use explicit multiplication. No JavaScript, LaTeX syntax, conditionals or property access inside expression. Max 4 functions, 6 parameters, 300 characters per expression. For discontinuities (1/x, tan), specify a useful yRange.",
  'Formula block example: {"type":"formula","title":"Quadratic formula","latex":"x=\\\\frac{-b\\\\pm\\\\sqrt{b^2-4ac}}{2a}","description":"For a ≠ 0"}. The latex field contains only the expression, WITHOUT $ or $ wrappers. Always use \\frac{numerator}{denominator}, never a slash, for mathematical division; use braces for powers and complete cases/aligned environments. JSON requires DOUBLE backslashes for LaTeX commands. For a worked solution use {"type":"solution","title":"Solution","steps":[{"text":"Combine like terms","latex":"2x+4=10"},{"text":"Divide by 2","latex":"x=3"}],"result":"x=3"}. These blocks are mathematical explanations, NOT agent execution plans; do not call update_plan for them.',
  "For kinetics, use x as time (t is accepted as an alias unless declared as a parameter). Every other symbol such as k must be declared in parameters or replaced with a numeric value. Example: 0.8*exp(-x/2), xRange [0,10]. Match the title to the actual horizontal variable; concentration vs time is not rate vs concentration. An exponential decay alone does not establish reaction order.",
  "Renderers format expressions and draw numeric curves, but do not prove the model's calculations. Derive answers accurately, state domains/restrictions, and never claim a plot is a symbolic proof.",
].join("\n");

export const chemistryInstruction = [
  "Chemistry: mhchem is supported. Use inline $\\ce{H2O}$ or display $$ on separate lines. \\ce supports chemical species, coefficients, subscripts, charges, isotopes, bonds, states, reaction and equilibrium arrows.",
  "Examples: \\ce{H2SO4}, \\ce{SO4^2-}, \\ce{Fe^3+}, \\ce{^{14}6C}, \\ce{2 H2(g) + O2(g) -> 2 H2O(l)}, \\ce{N2 + 3 H2 <=> 2 NH3}, \\ce{CH3-CH2-OH}. Physical quantities: \\pu{1.5 mol/L}.",
  'Formula block: {"type":"formula","title":"Water formation","latex":"\\\\ce{2 H2 + O2 -> 2 H2O}"}. JSON needs doubled backslashes; latex fields have NO $ wrappers. Use type:solution for a chemistry explanation, with \\ce in latex fields. Do not produce HTML or JavaScript for chemical notation.',
  "In ordinary Markdown (including table cells), wrap every \\ce or \\pu command in $...$ and use ONE backslash before the command. Double backslashes are ONLY for JSON strings. Use short names on chart axes; put long reactions in a legend/table. Activation energies depend on mechanism and conditions: do not invent measured values; label illustrative values clearly.",
  "Balance coefficients correctly, conserve atoms and charges, distinguish formatting from chemical reasoning, and explain reaction conditions when relevant. Do not call update_plan merely to display a chemistry formula or solution.",
].join("\n");
