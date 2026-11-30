import { contextChoices } from "./modelCatalog";

/** One set of context marks and rounding rules for every local chat surface. */
export function resolveLocalModelContext(model: string, trainedLimit: number | undefined, preferred: number, allowCompact: boolean, runningLimit?: number) {
  const marks = contextChoices(model, allowCompact, trainedLimit);
  if (runningLimit && runningLimit > marks[marks.length - 1]) marks.push(runningLimit);
  const limit = marks.reduce((best, choice) => Math.abs(choice - preferred) < Math.abs(best - preferred) ? choice : best, marks[0]);
  return {marks, limit};
}
