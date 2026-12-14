/**
 * Fit estimate that does not download and eval a remote catalog.
 * llmfit is used when it is installed; otherwise this is the whole answer.
 */

export type FitLabel = "perfect" | "good" | "runnable" | "marginal" | "too_tight" | "unknown";

export function quantBytesPerParam(quantization: string): number {
  const quant = quantization.toLowerCase();
  if (quant.startsWith("q2")) return 0.35;
  if (quant.startsWith("q3")) return 0.42;
  if (quant.startsWith("q4")) return 0.55;
  if (quant.startsWith("q5")) return 0.65;
  if (quant.startsWith("q6")) return 0.75;
  if (quant.startsWith("q8")) return 1.05;
  if (quant.startsWith("f16") || quant.startsWith("fp16")) return 2;
  if (quant.startsWith("f32") || quant.startsWith("fp32")) return 4;
  return 0.55;
}

/** Weights plus a rough KV cache, in GiB. */
export function estimateModelGiB(paramsBillions: number, quantization: string, contextTokens: number): number {
  const weights = Math.max(0, paramsBillions) * quantBytesPerParam(quantization);
  const contextK = Math.max(1, contextTokens) / 1000;
  const kv = Math.max(0, paramsBillions) * contextK * 0.02;
  return Math.round((weights + kv) * 10) / 10;
}

export function fitLabel(availableGiB: number, neededGiB: number): FitLabel {
  if (!Number.isFinite(availableGiB) || availableGiB <= 0 || !Number.isFinite(neededGiB) || neededGiB <= 0) {
    return "unknown";
  }
  const ratio = availableGiB / neededGiB;
  if (ratio >= 1.35) return "perfect";
  if (ratio >= 1.15) return "good";
  if (ratio >= 1) return "runnable";
  if (ratio >= 0.9) return "marginal";
  return "too_tight";
}

export function fitIsOk(label: FitLabel): boolean {
  return label === "perfect" || label === "good" || label === "runnable";
}

export function parseParamsBillions(model: string): number {
  const match = model.match(/(\d+(?:\.\d+)?)\s*b\b/i);
  if (!match) return 0;
  return Number(match[1]);
}

const QUANT_LADDER = ["Q4_K_M", "Q5_K_M", "Q6_K", "Q8_0", "F16"];

export function recommendQuant(paramsBillions: number, availableGiB: number, contextTokens: number): {
  quantization: string;
  neededGiB: number;
  fit: FitLabel;
} {
  let best: { quantization: string; neededGiB: number; fit: FitLabel } | null = null;
  for (const quantization of QUANT_LADDER) {
    const neededGiB = estimateModelGiB(paramsBillions, quantization, contextTokens);
    const fit = fitLabel(availableGiB, neededGiB);
    if (!fitIsOk(fit)) {
      if (!best) best = { quantization, neededGiB, fit };
      break;
    }
    best = { quantization, neededGiB, fit };
  }
  return (
    best ?? {
      quantization: "Q4_K_M",
      neededGiB: estimateModelGiB(paramsBillions, "Q4_K_M", contextTokens),
      fit: "unknown",
    }
  );
}
