import type {
  IngredientAmount,
  IngredientUnit,
  MassUnit,
  ParsedIngredient,
  ReviewReason,
  ServingInfo,
  SupplementLabelAnalysis,
} from "./schema";

export function isMassUnit(unit: IngredientUnit): unit is MassUnit {
  return unit === "mcg" || unit === "mg" || unit === "g";
}

export function normalizeMassToMg(value: number, unit: MassUnit): number {
  if (unit === "mcg") return value / 1000;
  if (unit === "g") return value * 1000;
  return value;
}

export function parseUnitToken(rawToken: string): {
  unit: IngredientUnit;
  multiplier: number;
  ambiguous: boolean;
} {
  const token = rawToken.trim().toLowerCase();
  if (/^(?:mcg|[µμu]g|micrograms?)$/.test(token)) {
    return { unit: "mcg", multiplier: 1, ambiguous: token === "ug" };
  }
  if (/^(?:mg|milligrams?)$/.test(token)) {
    return { unit: "mg", multiplier: 1, ambiguous: false };
  }
  if (/^(?:g|grams?)$/.test(token)) {
    return { unit: "g", multiplier: 1, ambiguous: false };
  }
  if (/^(?:iu|i\.u\.)$/.test(token)) {
    return { unit: "IU", multiplier: 1, ambiguous: true };
  }
  if (/^(?:billion|b)\s*cfu$/.test(token)) {
    return { unit: "CFU", multiplier: 1_000_000_000, ambiguous: false };
  }
  if (/^(?:million|m)\s*cfu$/.test(token)) {
    return { unit: "CFU", multiplier: 1_000_000, ambiguous: false };
  }
  if (token === "cfu") {
    return { unit: "CFU", multiplier: 1, ambiguous: false };
  }
  return { unit: "unknown", multiplier: 1, ambiguous: true };
}

const emptyAmount: IngredientAmount = {
  value: null,
  unit: "unknown",
  raw_text: "",
  normalized_mg: null,
};

function readAmount(line: string) {
  // Parentheticals usually identify the form or standardization of the active ingredient.
  const outsideParentheses = line.replace(/\([^()]*(?:\([^()]*\)[^()]*)*\)/g, form => " ".repeat(form.length));
  const match = /(?<![\p{L}\p{N}.,/+−–—-])(\d+(?:,\d{3})*(?:\.\d+)?|\.\d+)\s*((?:billion|million|[bm])\s*cfu|micrograms?|milligrams?|grams?|mcg|[µμu]g|mg|g|iu|i\.u\.|cfu)(?![\p{L}\p{N}/])/iu.exec(outsideParentheses);
  if (!match) return null;

  const start = match.index;
  if (/\d\s*[-–—/]\s*$/.test(outsideParentheses.slice(0, start))) return null;
  const end = start + match[0].length;
  const { unit, multiplier, ambiguous } = parseUnitToken(match[2]);
  const parsed = Number(match[1].replace(/,/g, "")) * multiplier;
  const value = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  const mass = value !== null && isMassUnit(unit) ? normalizeMassToMg(value, unit) : null;
  const amount: IngredientAmount = {
    value,
    unit,
    raw_text: line.slice(start, end),
    normalized_mg: mass !== null && Number.isFinite(mass) && mass > 0 ? mass : null,
  };
  return { amount, start, end, ambiguous };
}

export function parseAmountFromLine(line: string): IngredientAmount {
  return readAmount(line)?.amount ?? { ...emptyAmount };
}

function extractChemicalForm(name: string): string | null {
  const form = /\(([^()]*(?:\([^()]*\)[^()]*)*)\)/.exec(name)?.[1];
  return form?.trim().replace(/^as\s+/i, "") || null;
}

export function analyzeLabelText(
  rawText: string,
  options?: {
    source_type?: SupplementLabelAnalysis["source_type"];
    product_name?: string | null;
    brand_name?: string | null;
  },
): SupplementLabelAnalysis {
  const sourceType = options?.source_type ?? "text";
  const servingInfo: ServingInfo = {
    serving_size_raw: "",
    servings_per_container_raw: null,
    servings_per_container_num: null,
  };
  const ingredients: ParsedIngredient[] = [];
  const warnings: string[] = [];
  let proprietaryBlendTotalRaw: string | null = null;
  let activeBlendName: string | null = null;
  let otherIngredientsRaw: string | null = null;
  let allergensRaw: string | null = null;
  let inFooter = false;

  const isOcrNoisy = /suppl3ment\s*facts/i.test(rawText) || sourceType === "ocr";
  if (isOcrNoisy) {
    warnings.push("OCR or noisy label text detected. Verify ingredient amounts and serving size manually.");
  }

  for (const [lineIndex, rawLine] of rawText.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line) continue;

    if (/^suppl[e3]ment\s*facts\s*:?\s*$/i.test(line)) {
      activeBlendName = null;
      inFooter = false;
      continue;
    }
    const other = /^other\s+ingredients?\s*:\s*(.*)$/i.exec(line);
    const allergens = /^(?:allergens?(?:\s+information)?|contains)\s*:\s*(.*)$/i.exec(line);
    if (other || allergens) {
      activeBlendName = null;
      inFooter = true;
      if (other) otherIngredientsRaw = other[1] || null;
      if (allergens) allergensRaw = allergens[1] || null;
      continue;
    }
    if (inFooter) continue;

    const servingSize = /^serving\s*size\s*:\s*(.+)$/i.exec(line);
    if (servingSize) {
      servingInfo.serving_size_raw = servingSize[1];
      continue;
    }
    const perContainer = /^servings\s*per\s*container\s*:\s*(.+)$/i.exec(line);
    if (perContainer) {
      servingInfo.servings_per_container_raw = perContainer[1];
      const count = /\d+(?:,\d{3})*(?:\.\d+)?/.exec(perContainer[1]);
      const parsed = count ? Number(count[0].replace(/,/g, "")) : NaN;
      servingInfo.servings_per_container_num = Number.isFinite(parsed) ? parsed : null;
      continue;
    }
    if (/^[*†‡]*\s*(?:percent\s+)?daily\s*values?(?:\s*\(dv\))?\s+(?:not\s+established|are\s+based\b)/i.test(line)) {
      activeBlendName = null;
      continue;
    }
    if (/^(?:amount\s+per\s+serving(?:\s+%\s*(?:daily value|dv))?|%\s*(?:daily value|dv))$/i.test(line)) {
      continue;
    }

    const locatedAmount = readAmount(line);
    const amount = locatedAmount?.amount ?? { ...emptyAmount };
    const dv = /(?:^|\s)(\d+(?:\.\d+)?)\s*%(?:\s*(?:dv|daily value))?[\s*†‡]*$/i.exec(line);
    const percent = dv ? Number(dv[1]) : NaN;
    const dailyValue = Number.isFinite(percent) ? percent : null;
    const nameWithAmount = dv ? line.slice(0, dv.index) : line;
    const name = (locatedAmount
      ? nameWithAmount.slice(0, locatedAmount.start) + " " + nameWithAmount.slice(locatedAmount.end)
      : nameWithAmount
    ).replace(/\s*[*†‡]+\s*$/g, "").replace(/\s+/g, " ").trim();
    if (!name) continue;

    const isBlendHeader = /\bproprietary\s*blend\b/i.test(name);
    // A disclosed Supplement Facts row with its own % DV ends a preceding blend.
    if (!isBlendHeader && dailyValue !== null && amount.value !== null) {
      activeBlendName = null;
    }
    const parentBlend = isBlendHeader ? null : activeBlendName;
    if (isBlendHeader) {
      activeBlendName = name;
      proprietaryBlendTotalRaw = amount.raw_text || line;
    }

    const reviewReasons: ReviewReason[] = [];
    if (parentBlend !== null) reviewReasons.push("proprietary_blend_undisclosed");
    if (amount.value === null) reviewReasons.push("missing_amount");
    if (locatedAmount?.ambiguous) reviewReasons.push("ambiguous_unit");
    if (!isBlendHeader && parentBlend === null && dailyValue === null) {
      reviewReasons.push("missing_daily_value");
    }
    if (isOcrNoisy && amount.value === null) reviewReasons.push("low_ocr_confidence");

    const confidence = isBlendHeader
      ? amount.value !== null ? 0.85 : 0.6
      : reviewReasons.length === 0
        ? 0.96
        : Math.max(0.35, Number((0.9 - reviewReasons.length * 0.15).toFixed(2)));

    ingredients.push({
      line_index: lineIndex,
      raw_label_line: line,
      ingredient_name_raw: name,
      canonical_ingredient_id: null,
      chemical_form: isBlendHeader ? null : extractChemicalForm(name),
      amount,
      daily_value_percent: dailyValue,
      is_proprietary_blend: isBlendHeader || parentBlend !== null,
      parent_blend_name: parentBlend,
      confidence,
      review_reasons: reviewReasons,
    });
  }

  if (!servingInfo.serving_size_raw) {
    warnings.push("Serving size missing or not parsed from label text.");
  }
  const overallConfidence = ingredients.length > 0
    ? Number((ingredients.reduce((sum, ingredient) => sum + ingredient.confidence, 0) / ingredients.length).toFixed(2))
    : 0.5;
  const needsHumanReview = ingredients.length === 0 || !servingInfo.serving_size_raw || isOcrNoisy ||
    ingredients.some(ingredient => ingredient.is_proprietary_blend || ingredient.review_reasons.length > 0);

  return {
    schema_version: "1.0.0",
    source_type: sourceType,
    product_name: options?.product_name ?? null,
    brand_name: options?.brand_name ?? null,
    serving_info: servingInfo,
    ingredients,
    other_ingredients_raw: otherIngredientsRaw,
    allergens_raw: allergensRaw,
    proprietary_blend_total_raw: proprietaryBlendTotalRaw,
    overall_confidence: overallConfidence,
    needs_human_review: needsHumanReview,
    warnings,
  };
}
