import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeLabelText, normalizeMassToMg, parseAmountFromLine } from "../src/label-analyzer/analyzer";

test("normalizes mass while preserving IU and CFU as activity units", () => {
  assert.equal(normalizeMassToMg(500, "mcg"), 0.5);
  assert.equal(normalizeMassToMg(2, "g"), 2000);
  assert.equal(normalizeMassToMg(400, "mg"), 400);
  for (const [line, unit, value, mg] of [
    ["Vitamin D 50 mcg", "mcg", 50, 0.05],
    ["Vitamin B12 500 µg", "mcg", 500, 0.5],
    ["Vitamin K 75 μg", "mcg", 75, 0.075],
    ["Magnesium 400mg", "mg", 400, 400],
    ["Creatine 2 g", "g", 2, 2000],
    ["Vitamin E 100 IU", "IU", 100, null],
    ["Vitamin E 100 I.U.", "IU", 100, null],
    ["Probiotic 12 CFU", "CFU", 12, null],
    ["Probiotic 10 Billion CFU *", "CFU", 10_000_000_000, null],
    ["Probiotic 2.5 million CFU", "CFU", 2_500_000, null],
  ] as const) {
    const amount = parseAmountFromLine(line);
    assert.deepEqual([amount.unit, amount.value, amount.normalized_mg], [unit, value, mg], line);
  }
  assert.equal(parseAmountFromLine("Magnesium −400 mg").value, null);
  assert.equal(parseAmountFromLine("Magnesium 400-450 mg").value, null);
  assert.equal(parseAmountFromLine("Magnesium 1/2 mg").value, null);
  assert.equal(parseAmountFromLine("Magnesium 450 mg/g").value, null);
});

test("parses the single-active magnesium fixture with a clean name and chemical form", () => {
  const label = analyzeLabelText([
    "Supplement Facts",
    "Serving Size: 2 Capsules",
    "Servings Per Container: 60",
    "Magnesium (as Magnesium Bisglycinate) 400 mg 95%",
  ].join("\n"), { source_type: "fixture" });

  assert.deepEqual(label.serving_info, {
    serving_size_raw: "2 Capsules",
    servings_per_container_raw: "60",
    servings_per_container_num: 60,
  });
  assert.equal(label.ingredients.length, 1);
  const [magnesium] = label.ingredients;
  assert.equal(magnesium.ingredient_name_raw, "Magnesium (as Magnesium Bisglycinate)");
  assert.equal(magnesium.chemical_form, "Magnesium Bisglycinate");
  assert.equal(magnesium.amount.normalized_mg, 400);
  assert.equal(magnesium.daily_value_percent, 95);
  assert.equal(label.needs_human_review, false);
});

test("preserves chemical-form parentheticals and strips only the labeled amount and DV", () => {
  const label = analyzeLabelText([
    "Supplement Facts",
    "Serving Size: 1 Capsule",
    "G Blend (as extract standardized to 5% and 5 mg marker) 200 mg 12.5% DV †",
    "Magnesium (as citrate, elemental) 0.45 g 107%*",
    "Horsetail (Standardized dried Equisetum arvense extract) 900 mg *",
  ].join("\n"));

  const [extract, magnesium, horsetail] = label.ingredients;
  assert.equal(extract.ingredient_name_raw, "G Blend (as extract standardized to 5% and 5 mg marker)");
  assert.equal(extract.chemical_form, "extract standardized to 5% and 5 mg marker");
  assert.equal(extract.amount.normalized_mg, 200);
  assert.equal(extract.daily_value_percent, 12.5);
  assert.equal(magnesium.ingredient_name_raw, "Magnesium (as citrate, elemental)");
  assert.equal(magnesium.chemical_form, "citrate, elemental");
  assert.equal(magnesium.amount.normalized_mg, 450);
  assert.equal(horsetail.chemical_form, "Standardized dried Equisetum arvense extract");
});

test("parses the original mixed-unit label fixture", () => {
  const label = analyzeLabelText([
    "Supplement Facts",
    "Serving Size: 1 Capsule",
    "Servings Per Container: 30",
    "Vitamin D3 50 mcg 250%",
    "Vitamin E 100 IU 67%",
    "Vitamin B12 500 µg 20833%",
    "Lactobacillus acidophilus 10 Billion CFU *",
    "* Daily Value not established.",
  ].join("\n"), { source_type: "fixture" });

  assert.equal(label.ingredients.length, 4);
  const [vitaminD, vitaminE, vitaminB, probiotic] = label.ingredients;
  assert.equal(vitaminD.amount.normalized_mg, 0.05);
  assert.equal(vitaminB.amount.normalized_mg, 0.5);
  assert.equal(vitaminE.amount.normalized_mg, null);
  assert.ok(vitaminE.review_reasons.includes("ambiguous_unit"));
  assert.equal(probiotic.amount.value, 10_000_000_000);
  assert.equal(probiotic.amount.normalized_mg, null);
  assert.equal(label.needs_human_review, true);
});

test("preserves the original blend total and flags each undisclosed ingredient", () => {
  const label = analyzeLabelText([
    "Supplement Facts",
    "Serving Size: 2 Capsules",
    "Servings Per Container: 30",
    "Proprietary Blend 1,200 mg *",
    "L-Theanine *",
    "Rhodiola rosea Root Extract *",
    "Citicoline *",
    "* Daily Value not established.",
  ].join("\n"), { source_type: "fixture" });

  assert.equal(label.proprietary_blend_total_raw, "1,200 mg");
  assert.equal(label.ingredients.filter(ingredient => ingredient.is_proprietary_blend).length, 4);
  for (const ingredient of label.ingredients.slice(1)) {
    assert.equal(ingredient.parent_blend_name, "Proprietary Blend");
    assert.equal(ingredient.amount.normalized_mg, null);
    assert.ok(ingredient.review_reasons.includes("proprietary_blend_undisclosed"));
  }
  assert.equal(label.needs_human_review, true);
});

test("exits a blend at a disclosed % DV row or a footnote and keeps label footers out", () => {
  const label = analyzeLabelText([
    "Supplement Facts",
    "Serving Size: 2 Capsules",
    "Calm Proprietary Blend 1,200 mg *",
    "L-Theanine 10 mg *",
    "Magnesium (as Magnesium Citrate) 450 mg 107%",
    "Focus Proprietary Blend 250 mg *",
    "Citicoline *",
    "† Daily Value not established.",
    "Creatine monohydrate 3 g *",
    "Other Ingredients: Fish oil",
    "Contains: Fish",
    "Magnesium 200 mg",
  ].join("\n"));

  const [calm, theanine, magnesium, focus, citicoline, creatine] = label.ingredients;
  assert.equal(label.ingredients.length, 6);
  assert.equal(calm.is_proprietary_blend, true);
  assert.equal(theanine.parent_blend_name, "Calm Proprietary Blend");
  assert.equal(magnesium.is_proprietary_blend, false);
  assert.equal(focus.is_proprietary_blend, true);
  assert.equal(citicoline.parent_blend_name, "Focus Proprietary Blend");
  assert.equal(creatine.is_proprietary_blend, false);
  assert.equal(label.other_ingredients_raw, "Fish oil");
  assert.equal(label.allergens_raw, "Fish");
});

test("flags the original noisy OCR label as incomplete", () => {
  const label = analyzeLabelText("SUPPL3MENT FACTS\nCurcumin Phytosome extract", { source_type: "ocr" });

  assert.equal(label.needs_human_review, true);
  assert.equal(label.ingredients.length, 1);
  const [curcumin] = label.ingredients;
  assert.equal(curcumin.amount.value, null);
  assert.ok(curcumin.review_reasons.includes("low_ocr_confidence"));
  assert.match(label.warnings.join(" "), /missing.*serving|serving size missing/i);
});
