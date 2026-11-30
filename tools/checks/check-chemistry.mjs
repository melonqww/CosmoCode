import {build} from "esbuild";
import Module from "node:module";
const entry=String.raw`
import assert from "node:assert/strict";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import katex from "katex";
import "katex/contrib/mhchem";
import MathMarkdown from "./src/components/chat/MathMarkdown";
import {normalizeMathMarkdown} from "./src/lib/markdownMath";
import {normalizeLatex} from "./src/lib/latexFormatting";
import {compileMathExpression} from "./src/lib/mathBlocks";
import {chartLabelLayout} from "./src/lib/chartLabels";
import {parseVisualBlock} from "./src/lib/visualBlocks";
import {VisualBlockView} from "./src/components/chat/VisualBlocks";
let passed=0;
function check(name,run){run();passed++;console.log("PASS "+name);}
check("Doubled slash in inline chemistry",()=>{
 assert.equal(normalizeMathMarkdown("$\\\\ce{2H2(g) + O2(g) -> 2H2O(l)}$"),"$\\ce{2H2(g) + O2(g) -> 2H2O(l)}$");
});
check("Bare table reaction and nested isotope braces",()=>{
 assert.equal(normalizeMathMarkdown("| \\ce{^{14}6C} | \\ce{SO4^2-} |"),"| $\\ce{^{14}6C}$ | $\\ce{SO4^2-}$ |");
});
check("Protect source examples",()=>{
 const source="\x60\\ce{H2O}\x60\n~~~json\n{\"latex\":\"\\\\ce{H2O}\"}\n~~~";
 assert.equal(normalizeMathMarkdown(source),source);
});
check("Incomplete command is left intact",()=>assert.equal(normalizeMathMarkdown("\\ce{H2O"),"\\ce{H2O"));
check("Chemistry display, math systems, and physical units render",()=>{
 for(const formula of ["\\\\ce{2 H2(g) + O2(g) -> 2 H2O(l)}","\\ce{SO4^2-}","\\ce{^{14}6C}","\\ce{N2 + 3 H2 <=> 2 NH3}","\\pu{1.5 mol/L}","\\begin{cases}x+y=2\\\\x-y=0\\end{cases}"]){
  const html=katex.renderToString(normalizeLatex(formula),{throwOnError:true});
  assert.ok(html.includes("katex"));assert.ok(!html.includes("katex-error"));
 }
 assert.equal(normalizeLatex("\\pu{1.5 mol/L}"),"\\pu{1.5 mol/L}");
});
check("Actual Markdown chemistry renders within a table",()=>{
 const html=renderToStaticMarkup(React.createElement(MathMarkdown,{text:"| Реакция |\n|---|\n| \\ce{2H2 + O2 -> 2H2O} |",components:{},urlTransform:()=>""}));
 assert.ok(html.includes("<td><span class=\"katex\""));assert.ok(!html.includes("katex-error"));assert.ok(html.includes("<msub>"));
});
check("Doubled slash Markdown does not print ce as letters",()=>{
 const html=renderToStaticMarkup(React.createElement(MathMarkdown,{text:"$\\\\ce{2H2(g) + O2(g) -> 2H2O(l)}$",components:{},urlTransform:()=>""}));
 assert.ok(!html.includes("katex-error"));assert.ok(!html.includes(">c</"));assert.ok(!html.includes(">e</"));
});
check("Both screenshot kinetics produce 501 finite decreasing samples",()=>{
 for(const [expression,initial,tau] of [["0.8*exp(-t/2)",0.8,2],["1.5*exp(-t/5)",1.5,5]] as const){
  const fn=compileMathExpression(expression);let last=Infinity;
  for(let i=0;i<=500;i++){const t=i/50,value=fn(t,{});assert.ok(Number.isFinite(value)&&value<=last);assert.ok(Math.abs(value-initial*Math.exp(-t/tau))<1e-12);last=value;}
 }
});
check("Explicit t parameter retains its value",()=>assert.equal(compileMathExpression("t*x",["t"])(3,{t:2}),6));
check("Unknown symbols and JavaScript still rejected",()=>{
 for(const expr of ["k*x","Math.exp(-x)","constructor(x)","(()=>1)()"])assert.throws(()=>compileMathExpression(expr));
 assert.throws(()=>compileMathExpression("k*x"),/k/);
});
check("Long chart labels become numbers with full labels below",()=>{
 assert.equal(chartLabelLayout(["Реакция H₂ + O₂ → H₂O","Реакция CH₄ + 2O₂ → CO₂ + H₂O","Замещение метана хлором","Кислотная нейтрализация"]).numbered,true);
 assert.equal(chartLabelLayout(["A","B","C"]).numbered,false);
 const dense=chartLabelLayout(Array.from({length:60},(_,i)=>"Категория "+i));assert.equal(dense.numbered,true);assert.equal(dense.ticks.length,3);
});

check("Screenshot pie without labels is parsed and rendered as two sectors",()=>{
 const source={type:"chart",style:"pie",title:"Распределение продуктов в конце реакции (%)",series:[{name:"Образованные продукты",values:[65,30]}]};
 const block=parseVisualBlock(JSON.stringify(source));
 assert.ok(block?.type==="chart");assert.equal(block.style,"pie");
 assert.deepEqual(block.labels,["1","2"]);assert.equal(block.labelsGenerated,true);assert.deepEqual(block.series[0].values,[65,30]);
 const html=renderToStaticMarkup(React.createElement(VisualBlockView,{block}));
 assert.equal((html.match(/class="visual-chart-mark"/g)||[]).length,2);
 assert.ok(html.includes("M 320 118 L"));assert.ok(html.includes("95"));assert.ok(!html.includes("NaN"));
 assert.ok(html.includes("numbers are shown"));assert.ok(!html.includes("assistant-code-block"));
});
check("Circular diagrams reject negative, zero-only and multiple series",()=>{
 for(const values of [[0,0],[-1,5]])assert.equal(parseVisualBlock(JSON.stringify({type:"chart",style:"pie",series:[{name:"A",values}]})),null);
 assert.equal(parseVisualBlock(JSON.stringify({type:"chart",style:"pie",labels:["A"],series:[{name:"A",values:[1]},{name:"B",values:[2]}]})),null);
});
check("Single-category pie and donut render complete circles",()=>{
 for(const style of ["pie","donut"]){
  const block=parseVisualBlock(JSON.stringify({type:"chart",style,labels:["A"],series:[{name:"A",values:[5]}]}));assert.ok(block);
  const html=renderToStaticMarkup(React.createElement(VisualBlockView,{block}));assert.ok(html.includes("<circle"));assert.ok(!html.includes("NaN"));
 }
});

console.log(passed+" checks passed");
`;

const result=await build({stdin:{contents:entry,resolveDir:process.cwd(),sourcefile:"chemistry-check.tsx",loader:"tsx"},bundle:true,platform:"node",format:"cjs",write:false,jsx:"automatic",loader:{".css":"empty"},logLevel:"silent"});
const runner=new Module(process.cwd()+"/tools/.chemistry-check.cjs");
runner.filename=process.cwd()+"/tools/.chemistry-check.cjs";
runner.paths=Module._nodeModulePaths(process.cwd());
globalThis.document={documentElement:{lang:"en"}};
runner._compile(result.outputFiles[0].text,runner.filename);
