import * as z from "zod/v4";

export const supplementLabelToolInput = z.object({
  label_text: z.string()
    .max(12_000)
    .refine(text => text.trim().length > 0, "Label text is required.")
    .describe("Supplement Facts text transcribed from the label, with one row per line."),
  source_type: z.enum(["text", "ocr"]).optional()
    .describe("Use ocr for text extracted from an image. Defaults to text."),
});

export type MassUnit = "mcg" | "mg" | "g";
export type ActivityUnit = "IU" | "CFU" | "activity_unit" | "unknown";
export type IngredientUnit = MassUnit | ActivityUnit;

export type ReviewReason =
  | "missing_amount"
  | "proprietary_blend_undisclosed"
  | "ambiguous_unit"
  | "missing_daily_value"
  | "low_ocr_confidence"
  | "unmapped_ingredient";

export interface ServingInfo {
  serving_size_raw: string;
  servings_per_container_raw?: string | null;
  servings_per_container_num?: number | null;
}

export interface IngredientAmount {
  value: number | null;
  unit: IngredientUnit;
  raw_text: string;
  normalized_mg?: number | null;
}

export interface ParsedIngredient {
  line_index: number;
  raw_label_line: string;
  ingredient_name_raw: string;
  canonical_ingredient_id?: string | null;
  chemical_form?: string | null;
  amount: IngredientAmount;
  daily_value_percent?: number | null;
  is_proprietary_blend: boolean;
  parent_blend_name?: string | null;
  confidence: number;
  review_reasons: ReviewReason[];
}

export interface SupplementLabelAnalysis {
  schema_version: "1.0.0";
  source_type: "text" | "ocr" | "url" | "fixture";
  product_name?: string | null;
  brand_name?: string | null;
  serving_info: ServingInfo;
  ingredients: ParsedIngredient[];
  other_ingredients_raw?: string | null;
  allergens_raw?: string | null;
  proprietary_blend_total_raw?: string | null;
  overall_confidence: number;
  needs_human_review: boolean;
  warnings: string[];
}
