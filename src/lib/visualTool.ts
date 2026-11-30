import {parseVisualBlock} from "./visualBlocks";
export const visualTool = {
  type:"function" as const,
  function:{name:"create_visual",description:"Create a rendered table, chart or infographic cards in the current answer. Supply actual content. No file or external service is needed. The application displays the result; do not repeat its JSON in the final answer.",parameters:{type:"object",properties:{
    type:{type:"string",enum:["table","chart","cards"]},title:{type:"string"},
    columns:{type:"array",items:{type:"string"}},rows:{type:"array",items:{type:"array",items:{type:["string","number","boolean","null"]}}},
    style:{type:"string",enum:["bar","line","pie","donut"]},labels:{type:"array",items:{type:"string"}},series:{type:"array",items:{type:"object",properties:{name:{type:"string"},values:{type:"array",items:{type:"number"}}},required:["name","values"],additionalProperties:false}},
    items:{type:"array",items:{type:"object",properties:{label:{type:"string"},value:{type:["string","number"]},detail:{type:"string"}},required:["label","value"],additionalProperties:false}},
  },required:["type"],additionalProperties:false}},
};
export function createVisual(args:Record<string,unknown>) {
  const block=parseVisualBlock(JSON.stringify(args));
  if(!block || !["table","chart","cards"].includes(block.type))throw Error("Invalid visual content. Tables require columns and equally sized rows; charts require labels and series; cards require items with label and value.");
  return block;
}
