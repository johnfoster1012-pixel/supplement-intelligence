import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeLabelText } from "../src/label-analyzer/analyzer";
import {
  bridgeLabelAnalysisToEvidence,
  filterReviewedRecords,
  NON_DOSING_NOTICE,
  resolveCanonicalIngredientId,
  type EvidenceOutcomeRecord,
} from "../src/label-analyzer/evidence-bridge";

const reviewed: EvidenceOutcomeRecord[] = [
  {
    study_id: "PMID:23439798",
    ingredient: "ashwagandha",
    outcome: "Serum cortisol",
    preparation: "KSM-66",
    amount_mg_per_day: 600,
    amount_basis: "extract",
    source: "https://pmc.ncbi.nlm.nih.gov/articles/PMC3573577/",
    locator: "Table 5",
    editorial_status: "reviewed",
  },
  {
    study_id: "PMID:35253448",
    ingredient: "magnesium",
    outcome: "Systolic blood pressure",
    preparation: "Magnesium citrate",
    amount_mg_per_day: 450,
    amount_basis: "elemental",
    source: "https://pmc.ncbi.nlm.nih.gov/articles/PMC9075273/",
    locator: "Table 3",
    limitations: "Blood pressure was a secondary outcome.",
    editorial_status: "reviewed",
    assessments: [{
      claim: "Synthetic test claim",
      verdict: "insufficient",
      grade: "B",
      rationale: "Bridge fixture",
    }],
  },
  {
    study_id: "PMID:21159789",
    ingredient: "omega-3",
    outcome: "Serum triglycerides",
    preparation: "Omega-3-acid ethyl esters (prescription Lovaza)",
    amount_mg_per_day: null,
    amount_basis: "EPA+DHA",
    limitations: "Triglycerides were a secondary outcome.",
    source: "https://pmc.ncbi.nlm.nih.gov/articles/PMC3138218/",
    locator: "Table 3",
    editorial_status: "reviewed",
  },
];

function parse(...lines: string[]) {
  return analyzeLabelText(["Supplement Facts", "Serving Size: 1 Capsule", ...lines].join("\n"));
}

function compare(line: string) {
  return bridgeLabelAnalysisToEvidence(parse(line), reviewed).items[0];
}

test("P4-04 gates 1 and 2 require a reviewed record and a unique canonical ingredient", () => {
  const pending = [{ ...reviewed[0], editorial_status: "pending_review" }];
  assert.deepEqual(filterReviewedRecords(pending), []);
  const label = parse("Ashwagandha (as KSM-66 Root Extract) 300 mg *");
  const result = bridgeLabelAnalysisToEvidence(label, pending).items[0];
  assert.equal(result.comparison_status, "excluded_pending");
  assert.equal(result.provenance, null);
  assert.equal(result.studied_daily_mg, null);

  assert.equal(resolveCanonicalIngredientId("Magnesium (as Magnesium Citrate)"), "magnesium");
  assert.equal(resolveCanonicalIngredientId("Curcumin Phytosome"), null);
  assert.equal(resolveCanonicalIngredientId("Magnesium and Ashwagandha"), null);
  const unknown = compare("Curcumin Phytosome 500 mg *");
  assert.equal(unknown.comparison_status, "unmapped_ingredient");
  assert.ok(unknown.ingredient.review_reasons.includes("unmapped_ingredient"));
});

test("P4-04 gate 3 blocks proprietary blends and missing ingredient amounts", () => {
  const label = parse(
    "Calm Proprietary Blend 1,000 mg *",
    "Ashwagandha (as KSM-66) *",
    "Focus Proprietary Blend 300 mg *",
    "Magnesium (as Magnesium Citrate) 20 mg *",
    "Magnesium (as Magnesium Citrate, elemental) 450 mg 107%",
  );
  const result = bridgeLabelAnalysisToEvidence(label, reviewed);
  assert.deepEqual(result.items.map(item => item.proprietary_blend_total_raw), [
    "1,000 mg", "1,000 mg", "300 mg", "300 mg", null,
  ]);
  for (const item of result.items.slice(0, 4)) {
    assert.equal(item.comparison_status, "undisclosed_blend");
    assert.equal(item.label_per_serving_mg, null);
    assert.equal(item.studied_daily_mg, null);
    assert.equal(item.ratio_per_serving_to_study_daily, null);
    assert.equal(item.provenance, null);
  }
  assert.equal(result.items[4].comparison_status, "comparable");
  assert.equal(result.comparable_count, 1);
  assert.equal(result.needs_human_review, true);

  const missing = compare("Magnesium (as Magnesium Citrate)");
  assert.equal(missing.comparison_status, "missing_amount");
  assert.ok(missing.ingredient.review_reasons.includes("missing_amount"));
});

test("P4-04 gate 4 respects withheld amounts, mass units, preparation, and weight basis", () => {
  const omega = compare("Omega-3 Fish Oil 1,000 mg *");
  assert.equal(omega.comparison_status, "study_amount_withheld");
  assert.equal(omega.studied_daily_mg, null);
  assert.equal(omega.provenance?.studied_amount_mg_per_day, null);
  assert.deepEqual(omega.provenance?.flags, ["prescription_product", "secondary_outcome", "study_amount_withheld"]);

  for (const nonMass of ["400 IU", "400 CFU"]) {
    const item = compare("Magnesium (as Magnesium Citrate) " + nonMass + " 50%");
    assert.equal(item.comparison_status, "unit_mismatch");
    assert.equal(item.label_per_serving_mg, null);
  }
  for (const form of ["Magnesium Bisglycinate", "Magnesium", "Magnesium Citrate and Oxide"]) {
    const item = compare("Magnesium (as " + form + ") 400 mg 95%");
    assert.equal(item.comparison_status, "form_mismatch");
    assert.equal(item.studied_daily_mg, null);
    assert.equal(item.provenance?.study_id, "PMID:35253448");
  }
  const basis = compare("Magnesium (as Magnesium Citrate) 450 mg 107%");
  assert.equal(basis.comparison_status, "basis_unresolved");
  assert.equal(basis.studied_daily_mg, null);
});

test("P4-04 gate 5 compares only matching forms and bases with provenance", () => {
  const label = parse(
    "Magnesium (as Magnesium Citrate, elemental) 450 mg 107%",
    "Ashwagandha (as KSM-66 Root Extract) 300 mg *",
    "Magnesium (as citrate, elemental) 0.45 g 107%",
  );
  const result = bridgeLabelAnalysisToEvidence(label, reviewed);
  assert.equal(result.non_dosing_notice, NON_DOSING_NOTICE);
  assert.equal(result.comparable_count, 3);

  const [magnesium, ashwagandha, citrate] = result.items;
  assert.equal(magnesium.comparison_status, "comparable");
  assert.equal(magnesium.label_per_serving_mg, 450);
  assert.equal(magnesium.studied_daily_mg, 450);
  assert.equal(magnesium.ratio_per_serving_to_study_daily, 1);
  assert.equal(magnesium.provenance?.grade, "B");
  assert.equal(ashwagandha.comparison_status, "comparable");
  assert.equal(ashwagandha.label_per_serving_mg, 300);
  assert.equal(ashwagandha.studied_daily_mg, 600);
  assert.equal(ashwagandha.ratio_per_serving_to_study_daily, 0.5);
  assert.equal(ashwagandha.provenance?.study_id, "PMID:23439798");
  assert.equal(citrate.comparison_status, "comparable");
  assert.equal(citrate.ratio_per_serving_to_study_daily, 1);
});

test("P4-04 matches KSM-66 when the row name, not only the parenthetical, carries the brand", () => {
  for (const line of [
    "KSM-66 (Ashwagandha Root Extract) 600 mg *",
    "KSM-66 (Ashwagandha) 600 mg *",
    "KSM-66 Ashwagandha root extract (standardized to minimum 5% total Withanolides) 600 mg *",
    "organic KSM-66 Ashwagandha full-spectrum standardized extract (and less than 0.1% Withaferin A, standardized to 5% Withanolides) 600 mg *",
  ]) {
    const item = compare(line);
    assert.equal(item.comparison_status, "comparable", line);
    assert.equal(item.ratio_per_serving_to_study_daily, 1, line);
    assert.equal(item.provenance?.study_id, "PMID:23439798", line);
  }

  for (const line of [
    "Ashwagandha Root Extract (standardized to 5% Withanolides) 600 mg *",
    "KSM-66 and Sensoril (Ashwagandha Root Extract) 600 mg *",
    "KSM-66 (Ashwagandha Leaf Extract) 600 mg *",
    "KSM-66 Ashwagandha with Rhodiola 600 mg *",
  ]) {
    const item = compare(line);
    assert.equal(item.comparison_status, "form_mismatch", line);
    assert.equal(item.studied_daily_mg, null, line);
  }

  // A branded row inside a named blend stays blocked by gate 3.
  const blended = bridgeLabelAnalysisToEvidence(parse(
    "Cortisol Support Blend 800 mg *",
    "KSM-66 (Ashwagandha Root Extract) *",
  ), reviewed).items[1];
  assert.equal(blended.comparison_status, "undisclosed_blend");
  assert.equal(blended.proprietary_blend_total_raw, "800 mg");
});
