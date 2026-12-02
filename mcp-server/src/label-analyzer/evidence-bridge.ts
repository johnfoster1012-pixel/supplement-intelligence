import type { studies } from "../verify";
import { isMassUnit } from "./analyzer";
import type {
  ParsedIngredient,
  ReviewReason,
  SupplementLabelAnalysis,
} from "./schema";

type Study = (typeof studies)[number];
export type EvidenceOutcomeRecord = Pick<
  Study,
  "study_id" | "ingredient" | "outcome" | "preparation" | "amount_mg_per_day" | "source" | "locator"
> & Partial<Pick<Study, "preparation_detail" | "limitations" | "assessments">> & {
  amount_basis: string | null;
  editorial_status: string;
};

export type ComparisonStatus =
  | "comparable"
  | "excluded_pending"
  | "unmapped_ingredient"
  | "undisclosed_blend"
  | "missing_amount"
  | "study_amount_withheld"
  | "unit_mismatch"
  | "form_mismatch"
  | "basis_unresolved";

export interface EvidenceProvenance {
  study_id: string;
  ingredient: string;
  outcome: string;
  preparation: string;
  amount_basis: string | null;
  studied_amount_mg_per_day: number | null;
  grade: string | null;
  source: string;
  locator: string;
  limitations: string | null;
  flags: string[];
}

export interface MappedIngredientEvidence {
  ingredient: ParsedIngredient;
  canonical_ingredient_id: string | null;
  comparison_status: ComparisonStatus;
  reason: string;
  label_per_serving_mg: number | null;
  studied_daily_mg: number | null;
  ratio_per_serving_to_study_daily: number | null;
  proprietary_blend_total_raw: string | null;
  provenance: EvidenceProvenance | null;
  non_dosing_notice: string;
}

export interface LabelEvidenceBridgeResult {
  schema_version: "1.0.0";
  non_dosing_notice: string;
  total_ingredients: number;
  comparable_count: number;
  needs_human_review: boolean;
  items: MappedIngredientEvidence[];
}

export interface EvidenceBridgeOptions {
  proprietary_blend_total_raw?: string | null;
  label_amount_basis_by_line?: Readonly<Record<number, string>>;
}

export const NON_DOSING_NOTICE =
  "Ingredient-level study provenance only; not personalized medical or dosing advice and not a finished-product claim.";

const canonicalAliases = [
  ["ashwagandha", /\b(?:ashwagandha|withania\s+somnifera|ksm[\s-]?66)\b/i],
  ["magnesium", /\bmagnesium\b/i],
  ["omega-3", /\b(?:omega[\s-]?3|fish\s+oil|epa\s*(?:\+|and|\/)\s*dha)\b/i],
  ["berberine", /\bberberine\b/i],
  ["creatine-monohydrate", /\bcreatine\b/i],
  ["uva-ursi", /\buva[\s-]+ursi\b/i],
  ["horsetail", /\b(?:horsetail|equisetum\s+arvense)\b/i],
] as const;

function normalizeText(value: string | null | undefined): string {
  return (value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9+]+/g, " ")
    .replace(/\s*\+\s*/g, "+")
    .trim();
}

export function filterReviewedRecords(
  records: readonly EvidenceOutcomeRecord[],
): EvidenceOutcomeRecord[] {
  return records.filter(record => record.editorial_status === "reviewed");
}

export function resolveCanonicalIngredientId(rawName: string): string | null {
  const matches = canonicalAliases.filter(([, pattern]) => pattern.test(rawName));
  return matches.length === 1 ? matches[0][0] : null;
}

export function detectLabelAmountBasis(
  ingredient: ParsedIngredient,
  explicitBasis?: string | null,
): string | null {
  if (explicitBasis?.trim()) return normalizeText(explicitBasis);

  const text = ingredient.raw_label_line;
  const bases = [
    ["elemental", /\belemental\b/i],
    ["extract", /\b(?:extract|ksm[\s-]?66)\b/i],
    ["salt", /\b(?:salt|hcl|hydrochloride)\b/i],
    ["epa+dha", /\bepa\s*\+\s*dha\b/i],
  ] as const;
  const matches = bases.filter(([, pattern]) => pattern.test(text));
  return matches.length === 1 ? matches[0][0] : null;
}

function normalizeForm(value: string): string {
  return normalizeText(value)
    .replace(/^elemental\b\s*/, "")
    .replace(/\s*\belemental$/, "");
}

// Words that describe KSM-66 itself (an ashwagandha root extract) without naming
// another preparation or ingredient. Numbers are allowed for standardization text.
const ksm66Descriptors = new Set([
  "a", "and", "as", "ashwagandha", "certified", "contain", "containing", "contains",
  "extract", "full", "less", "made", "min", "minimum", "organic", "root",
  "somnifera", "spectrum", "standardised", "standardized", "than", "to", "total",
  "with", "withaferin", "withania", "withanolides",
]);

/**
 * True when the full ingredient name, parentheticals included, names KSM-66 and
 * otherwise only describes it, e.g. "KSM-66 (Ashwagandha Root Extract)" or
 * "KSM-66 Ashwagandha root extract (standardized to 5% withanolides)".
 */
function nameCarriesKsm66Only(rawName: string): boolean {
  const name = normalizeText(rawName);
  if (!/\bksm ?66\b/.test(name)) return false;
  return name.replace(/\bksm ?66\b/g, " ")
    .split(/[\s+]+/)
    .filter(Boolean)
    .every(word => ksm66Descriptors.has(word) || /^\d+$/.test(word));
}

export function isPreparationFormMatch(
  ingredient: ParsedIngredient,
  preparation: string,
): boolean {
  const studied = normalizeText(preparation);
  if (!studied) return false;

  const name = normalizeForm(ingredient.ingredient_name_raw);
  const form = ingredient.chemical_form ? normalizeForm(ingredient.chemical_form) : name;
  if (studied === "ksm 66" || studied === "ksm66") {
    return /^(?:(?:ashwagandha|withania somnifera) )?ksm ?66(?: (?:root )?extract)?$/.test(form) ||
      // The brand often leads the row name instead: "KSM-66 (Ashwagandha Root Extract)".
      nameCarriesKsm66Only(ingredient.ingredient_name_raw);
  }

  // A label can say "Magnesium (as citrate)" or spell out "Magnesium citrate".
  const ingredientName = normalizeForm(ingredient.ingredient_name_raw.split("(")[0]);
  return form === studied || (
    Boolean(ingredient.chemical_form) && ingredientName + " " + form === studied
  );
}

function buildProvenance(record: EvidenceOutcomeRecord): EvidenceProvenance {
  const flags: string[] = [];
  const notes = (record.preparation + " " + (record.preparation_detail ?? "") + " " + (record.limitations ?? "")).toLowerCase();
  if (/\b(?:prescription|lovaza)\b/.test(notes)) flags.push("prescription_product");
  if (notes.includes("secondary outcome")) flags.push("secondary_outcome");
  if (record.amount_mg_per_day === null) flags.push("study_amount_withheld");
  if (normalizeText(record.amount_basis) === "unverified") flags.push("study_basis_unverified");

  return {
    study_id: record.study_id,
    ingredient: record.ingredient,
    outcome: record.outcome,
    preparation: record.preparation,
    amount_basis: record.amount_basis,
    studied_amount_mg_per_day: record.amount_mg_per_day,
    grade: record.assessments?.[0]?.grade ?? null,
    source: record.source,
    locator: record.locator,
    limitations: record.limitations ?? null,
    flags,
  };
}

function withReviewReason(
  ingredient: ParsedIngredient,
  reason: ReviewReason,
): ParsedIngredient {
  return ingredient.review_reasons.includes(reason)
    ? ingredient
    : { ...ingredient, review_reasons: [...ingredient.review_reasons, reason] };
}

export function mapIngredientToEvidence(
  ingredient: ParsedIngredient,
  records: readonly EvidenceOutcomeRecord[],
  options?: EvidenceBridgeOptions,
): MappedIngredientEvidence {
  const canonicalId = ingredient.canonical_ingredient_id ??
    resolveCanonicalIngredientId(ingredient.ingredient_name_raw);
  const mappedIngredient = { ...ingredient, canonical_ingredient_id: canonicalId };
  const normalized = ingredient.amount.normalized_mg;
  const labelMg = isMassUnit(ingredient.amount.unit) &&
    typeof normalized === "number" && Number.isFinite(normalized) && normalized > 0
    ? normalized
    : null;
  const context = {
    ingredient: mappedIngredient,
    canonical_ingredient_id: canonicalId,
    label_per_serving_mg: labelMg,
    studied_daily_mg: null,
    ratio_per_serving_to_study_daily: null,
    proprietary_blend_total_raw: ingredient.is_proprietary_blend
      ? options?.proprietary_blend_total_raw ?? null
      : null,
    provenance: null,
    non_dosing_notice: NON_DOSING_NOTICE,
  };

  // Blend totals cannot stand in for any individual ingredient.
  if (ingredient.is_proprietary_blend) {
    const parent = ingredient.parent_blend_name;
    return {
      ...context,
      ingredient: withReviewReason(mappedIngredient, "proprietary_blend_undisclosed"),
      comparison_status: "undisclosed_blend",
      reason: parent
        ? 'Ingredient inside "' + parent + '" has no standalone amount.'
        : "The proprietary blend has no per-ingredient breakdown.",
      label_per_serving_mg: null,
    };
  }
  if (!canonicalId) {
    return {
      ...context,
      ingredient: withReviewReason(mappedIngredient, "unmapped_ingredient"),
      comparison_status: "unmapped_ingredient",
      reason: "Ingredient does not match a reviewed canonical record.",
    };
  }

  const matches = records.filter(record => normalizeText(record.ingredient) === normalizeText(canonicalId));
  const [study] = filterReviewedRecords(matches);
  if (!study) {
    return {
      ...context,
      comparison_status: matches.length ? "excluded_pending" : "unmapped_ingredient",
      reason: matches.length
        ? "Matching evidence is awaiting editorial review."
        : "No reviewed evidence record exists for this canonical ingredient.",
    };
  }

  const reviewed = { ...context, provenance: buildProvenance(study) };
  if (ingredient.amount.value === null) {
    return {
      ...reviewed,
      ingredient: withReviewReason(mappedIngredient, "missing_amount"),
      comparison_status: "missing_amount",
      reason: "The label does not disclose an ingredient amount.",
      label_per_serving_mg: null,
    };
  }
  if (study.amount_mg_per_day === null) {
    return {
      ...reviewed,
      comparison_status: "study_amount_withheld",
      reason: "The reviewed evidence record withholds the studied daily amount.",
    };
  }
  if (labelMg === null) {
    return {
      ...reviewed,
      ingredient: withReviewReason(mappedIngredient, "ambiguous_unit"),
      comparison_status: "unit_mismatch",
      reason: "The label unit cannot be reliably converted to a mass in mg.",
    };
  }
  if (!isPreparationFormMatch(mappedIngredient, study.preparation)) {
    return {
      ...reviewed,
      comparison_status: "form_mismatch",
      reason: "The label form does not match the studied preparation.",
    };
  }

  const studyBasis = normalizeText(study.amount_basis);
  const labelBasis = detectLabelAmountBasis(
    mappedIngredient,
    options?.label_amount_basis_by_line?.[ingredient.line_index],
  );
  if (!studyBasis || studyBasis === "unverified" || labelBasis !== studyBasis) {
    return {
      ...reviewed,
      comparison_status: "basis_unresolved",
      reason: "The label and study do not use the same verified weight basis.",
    };
  }

  const ratio = labelMg / study.amount_mg_per_day;
  return {
    ...reviewed,
    comparison_status: "comparable",
    reason: "The label and study use the same form and weight basis, with mass expressed in mg.",
    studied_daily_mg: study.amount_mg_per_day,
    ratio_per_serving_to_study_daily: Number.isFinite(ratio) ? Number(ratio.toFixed(2)) : null,
  };
}

export function bridgeLabelAnalysisToEvidence(
  analysis: SupplementLabelAnalysis,
  records: readonly EvidenceOutcomeRecord[],
  options?: Omit<EvidenceBridgeOptions, "proprietary_blend_total_raw">,
): LabelEvidenceBridgeResult {
  let blendTotal: string | null = null;
  const items = analysis.ingredients.map(ingredient => {
    if (!ingredient.is_proprietary_blend) {
      blendTotal = null;
    } else if (!ingredient.parent_blend_name) {
      blendTotal = ingredient.amount.raw_text || ingredient.raw_label_line;
    }
    return mapIngredientToEvidence(ingredient, records, {
      ...options,
      proprietary_blend_total_raw: blendTotal,
    });
  });

  const comparableCount = items.filter(item => item.comparison_status === "comparable").length;
  return {
    schema_version: "1.0.0",
    non_dosing_notice: NON_DOSING_NOTICE,
    total_ingredients: items.length,
    comparable_count: comparableCount,
    needs_human_review: analysis.needs_human_review || comparableCount !== items.length,
    items,
  };
}
