import type { Hardware, ModelHardware } from "./hardwareAdvisor";
import { assessHardware } from "./hardwareAdvisor";
import { contextChoices } from "./modelCatalog";
/** Conservative starting point; leaves CPU capacity and RAM for interactive work. */
export function balancedModelSettings(
  hardware: Hardware,
  metadata: ModelHardware | null,
  threads: number,
  speechThreads: number,
  reserve: number,
  model: string,
) {
  const available = Math.max(0, hardware.availableRAMGB - reserve);
  const chatThreads = Math.min(256, Math.max(1, Math.floor(Math.max(1, threads - speechThreads) * 0.8)));
  const batch = Math.max(32, Math.min(512, Math.floor((available * 128) / 32) * 32));
  const assessment = assessHardware(hardware, metadata, 32000);
  let context: number | undefined;
  if (metadata && assessment.memory) {
    const memory = assessment.memory;
    const resident =
      Math.max(0, (metadata.residentSizeBytes ?? 0) - (metadata.residentVRAMBytes ?? 0)) / 1024 ** 3;
    const gpuBudget = Math.max(
      0,
      Math.min(
        (memory.gpuTotalGB ?? 0) * 0.8,
        (memory.gpuFreeGB ?? 0) + (metadata.residentVRAMBytes ?? 0) / 1024 ** 3,
      ),
    );
    const budget = (available + resident + gpuBudget) * 0.85;
    const perToken = memory.contextGB / 32000;
    const cap = Math.min(assessment.modelContextLimit ?? 32000, assessment.recommendedContext || 8192);
    const fits = contextChoices(model).filter(
      (value) => value <= cap && memory.weightsGB + memory.overheadGB + perToken * value <= budget,
    );
    context = fits[fits.length - 1];
  }
  return { num_thread: chatThreads, num_batch: batch, keep_alive: 180, context };
}
