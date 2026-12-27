import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import pluginManifest from "../../plugin-package/plugin.json";
import registryManifest from "../../server.json";
import packageManifest from "../package.json";
import worker from "../src/index";
import { search as discover } from "../src/search";
import { checkClaim, compareLabel, labelInput, studies } from "../src/verify";

// Check nested text for withheld study amounts while allowing mg/dL concentrations.
const studyDose = /\d[\d.,]*\s*(?:mg|mcg|µg|g|milligrams?|grams?)\b(?!\/dL\b)/i;

test("reviewed study records retain endpoint units, populations and unknown mass bases", () => {
  for (const [id, basis, endpoint, estimate, unit, days, endpointDay, randomized, completed, population] of [
    ["PMID:18442638", "salt", "HbA1c", -1.99, "percentage points", 91, 91, 36, 31, /15 berberine completers/],
    ["PMID:8828669", "unverified", "Muscle total creatine", 20.28, "mmol/kg dry muscle", 28, 29, null, 9, /nine healthy men/i],
  ] as const) {
    const matches = studies.filter(study => study.study_id === id);
    assert.equal(matches.length, 1, id);
    const [study] = matches;
    assert.equal(study.editorial_status, "reviewed");
    assert.deepEqual(study.assessments, []);
    assert.equal(study.last_evidence_review, "2026-11-25");
    assert.equal(study.amount_mg_per_day, null);
    assert.equal(study.amount_basis, basis);
    assert.equal(study.outcome, endpoint);
    assert.equal(study.effect?.estimate, estimate);
    assert.equal(study.effect?.unit, unit);
    assert.equal(study.effect?.time_days, endpointDay);
    assert.equal(study.duration_days, days);
    assert.equal(study.n_randomized, randomized);
    assert.equal(study.n_completed, completed);
    assert.match(study.population, population);
    if (study.ingredient === "berberine") {
      assert.equal(study.schedule, null);
      assert.doesNotMatch(JSON.stringify(study), studyDose);
    }
  }
});

test("discovery ranks identities before prefixes and topics, and rejects short or embedded fragments", () => {
  const catalog = {
    topic: { name: "Other", summary: "Example topic" },
    prefix: { name: "Examplelong" },
    exact: { name: "Example" },
  };
  assert.deepEqual(
    discover("example", catalog).map(({ slug, match_kind }) => [slug, match_kind]),
    [["exact", "identity"], ["prefix", "partial_identity"], ["topic", "topic"]],
  );
  for (const fragment of ["exa", "ampl", "exam lon"]) {
    assert.deepEqual(discover(fragment, catalog), [], fragment);
  }
  assert.deepEqual(discover("root", { herb: { name: "Rooted" } }), []);
});

test("worker MCP transport: discovery, retrieval, claim, label and guide responses", async () => {
  const client = new Client({ name: "local-catalog-test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("https://local.invalid/mcp"), {
      fetch: async (input, init) => worker.fetch(new Request(input, init), {}),
    }),
  );
  try {
    const version = packageManifest.version;
    assert.equal(pluginManifest.version, version);
    assert.equal(registryManifest.version, version);
    assert.equal(client.getServerVersion()?.version, version);
    for (const path of ["/", "/health"]) {
      const response = await worker.fetch(new Request(`https://local.invalid${path}`), {});
      assert.equal(response.status, 200, path);
      assert.equal((await response.json()).version, version, path);
    }

    const call = async (name: string, args: Record<string, unknown>) => {
      const r = await client.callTool({ name, arguments: args });
      assert.ok(!r.isError, JSON.stringify(r.content));
      return r.structuredContent as any;
    };
    assert.ok(
      (await client.listTools()).tools.some(
        (t) => t.name === "compare_supplement_label",
      ),
    );
    const search = async (query: string) =>
      (await call("search_supplement_intelligence", { query })).results;
    assert.deepEqual(await search("VITALPRO"), []);
    for (const slug of ["vitalpro", "zilara-paracleanse", "orygn-ignyt", "unknown-product"]) {
      const result = await client.callTool({name: "get_product_formulation", arguments: {slug}});
      assert.ok(!result.isError);
      assert.equal((result.structuredContent as Record<string, unknown> | undefined)?.status, "not listed");
      assert.match(JSON.stringify(result.content), /not listed/i);
      assert.doesNotMatch(JSON.stringify(result), /https?:|formulation_source|commercial_disclosure/);
    }
    assert.ok((await client.callTool({name: "get_product_formulation", arguments: {slug: "../invalid"}})).isError);
    assert.doesNotMatch(JSON.stringify(await call("get_ingredient_evidence", {slug: "berberine"})), /s-balance|nourish/i);
    const f = await search("Magnesium-Bisglycinate");
    assert.equal(f[0].slug, "magnesium");
    assert.match(f[0].applicability, /separately reviewed/);
    const g = await search("magnesium glycinate");
    assert.equal(g[0].slug, "magnesium");
    const walnut = await search("black walnut hull");
    assert.equal(walnut[0].slug, "black-walnut-hull");
    assert.ok(walnut.every((x: any) => x.type === "ingredient"));
    assert.deepEqual(await search("ParaCleanse"), []);
    const library = await call("list_reviewed_ingredients", {});
    for (const row of library.ingredients) assert.deepEqual(row.related_products, []);
    assert.deepEqual((await call("get_ingredient_evidence", {slug: "fulvic-acid"})).products, []);
    for (const [q, s] of [
      ["Magnesum", "magnesium"],
      ["Co Q10", "coenzyme-q10"],
      ["vitamin D", "vitamin-d"],
      ["Withania somnifera", "ashwagandha"],
      ["fish oil", "omega-3"],
    ])
      assert.equal((await search(q))[0]?.slug, s, q);
    assert.ok(
      (await search("better sleep")).some((r: any) => r.slug === "valerian"),
    );
    assert.deepEqual(await search("unreviewed imaginary compound"), []);
    assert.deepEqual(await search("palatial"), []);
    for (const [query, slug, kind] of [
      ["magnes", "magnesium", "partial_identity"],
      ["creat", "creatine-monohydrate", "partial_identity"],
      ["berb", "berberine", "partial_identity"],
      ["vitamin D3", "vitamin-d", "related_form"],
      ["d3", "vitamin-d", "related_form"],
    ]) {
      const [first] = await search(query);
      assert.equal(first?.slug, slug, query);
      assert.equal(first.match_kind, kind, query);
    }
    const partialClaim = await call("check_supplement_claim", {
      claim: "Lowers HbA1c", ingredient: "berb", outcome: "HbA1c",
    });
    assert.equal(partialClaim.status, "needs_clarification");
    assert.equal(partialClaim.grade, null);
    assert.ok(!(partialClaim.reviewed_studies ?? []).length);
    const partialLabel = await call("compare_supplement_label", {
      ingredients: [{ name: "berb" }],
    });
    assert.equal(partialLabel.rows[0].status, "not_in_catalog");
    const c = await call("check_supplement_claim", {
      claim: "Lowers cortisol by 30%",
      ingredient: "ashwagandha",
      outcome: "cortisol",
      product: "Example",
    });
    assert.equal(c.status, "not_assessed");
    assert.equal(c.grade, null);
    assert.ok(c.related_review_summaries.length);
    assert.equal(c.finished_product_evidence, "not_assessed");
    assert.deepEqual(c.reviewed_studies.map((s: any) => s.study_id), ["PMID:23439798"]);
    assert.equal(
      (
        await call("check_supplement_claim", {
          claim: "Improves sleep",
          outcome: "sleep",
        })
      ).status,
      "needs_clarification",
    );
    const glucose = await call("check_supplement_claim", {
      ingredient: "berberine",
      claim: "Supports healthy blood sugar",
      outcome: "blood glucose",
    });
    assert.equal(glucose.coverage, "related_outcome_studies_available");
    for (const outcome of ["blood glucose", "blood sugar", "fasting glucose"]) {
      const result = outcome === "blood glucose" ? glucose : await call("check_supplement_claim", {
        ingredient: "berberine", outcome, claim: "Supports healthy blood sugar", product: "S-BALANCE",
      });
      assert.deepEqual(result.related_outcome_studies.map((s: any) => [s.study_id, s.outcome]),
        outcome === "fasting glucose" ? [] : [["PMID:18442638", "HbA1c"]]);
      assert.deepEqual(result.reviewed_studies, []);
      assert.equal(result.status, "not_assessed");
      assert.equal(result.grade, null);
      assert.equal(result.finished_product_evidence, "not_assessed");
    }
    assert.equal(glucose.status, "not_assessed");
    assert.equal(glucose.grade, null);
    assert.deepEqual(glucose.reviewed_studies, []);
    const review = glucose.related_review_summaries.find(
      (r: { pmid: string }) => r.pmid === "36467075",
    );
    assert.equal(review?.url, "https://pubmed.ncbi.nlm.nih.gov/36467075/");
    assert.match(review.population, /type 2 diabetes/i);
    assert.match(review.limitations, /formulation/);

    const equivalence = await call("check_supplement_claim", {
      ingredient: "berberine",
      claim: "S-BALANCE is as effective as semaglutide.",
      outcome: "glycemic control",
      product: "S-BALANCE",
    });
    assert.equal(equivalence.coverage, "related_review_only");
    assert.equal(equivalence.status, "not_assessed");
    assert.equal(equivalence.grade, null);
    assert.deepEqual(equivalence.reviewed_assessments, []);
    assert.equal(equivalence.finished_product_evidence, "not_assessed");

    for (const [ingredient, outcome, claim] of [
      ["berberine", "HbA1c", "Berberine is equivalent to metformin for HbA1c."],
      ["creatine-monohydrate", "muscle total creatine", "Increases muscle total creatine."],
    ]) {
      const result = await call("check_supplement_claim", { ingredient, outcome, claim });
      assert.equal(result.pending_source_reviews, 0, ingredient);
      assert.equal(result.reviewed_studies.length, 1);
      assert.equal(result.reviewed_studies[0].effect.estimate, ingredient === "berberine" ? -1.99 : 20.28);
      assert.equal(result.coverage, "outcome_studies_available");
      assert.deepEqual(result.reviewed_assessments, []);
      assert.equal(result.status, "not_assessed");
      assert.equal(result.grade, null);
      assert.equal(result.finished_product_evidence, "not_assessed");
      if (ingredient === "berberine") {
        assert.doesNotMatch(JSON.stringify(result), studyDose);
      }
    }
    const berberineLabel = await call("compare_supplement_label", {
      ingredients: [{ name: "berberine" }],
    });
    assert.equal(berberineLabel.rows[0].label_mg_per_day, null);
    assert.equal(berberineLabel.rows[0].quantity_status, "incomplete_serving_or_amount");
    assert.equal(berberineLabel.rows[0].reviewed_comparisons.length, 1);
    assert.equal(berberineLabel.rows[0].reviewed_comparisons[0].study_id, "PMID:18442638");
    assert.equal(berberineLabel.rows[0].reviewed_comparisons[0].amount_comparison, "not_comparable");
    assert.equal(berberineLabel.rows[0].reviewed_comparisons[0].studied_mg_per_day, null);
    assert.doesNotMatch(JSON.stringify(berberineLabel), studyDose);

    const creatine = await call("compare_supplement_label", {
      servings_per_day: 1,
      ingredients: [
        { name: "creatine monohydrate", amount_per_serving: 3000, unit: "mg" },
      ],
    });
    assert.equal(creatine.rows[0].label_mg_per_day, 3000);
    assert.equal(creatine.rows[0].quantity_status, "label_mass_only");
    assert.match(creatine.rows[0].label_mg_per_day_note, /not a recommended dose/);
    assert.equal(creatine.rows[0].reviewed_comparisons.length, 1);
    assert.equal(creatine.rows[0].reviewed_comparisons[0].study_id, "PMID:8828669");
    assert.equal(creatine.rows[0].reviewed_comparisons[0].amount_comparison, "not_comparable");
    assert.equal(creatine.rows[0].reviewed_comparisons[0].studied_mg_per_day, null);
    assert.equal(creatine.finished_product_evidence, "not_assessed");

    const phase3Claims = [
      {
        ingredient: "ashwagandha",
        outcome: "cortisol",
        otherOutcome: "salivary cortisol",
        related: false,
        claim: "In adults with chronic stress, KSM-66 lowered serum cortisol more than placebo over 60 days in one randomized trial.",
        studyId: "PMID:23439798",
        status: "supported_with_limits",
        estimate: -3.2,
        unit: "ug/dL",
      },
      {
        ingredient: "magnesium",
        outcome: "systolic BP",
        otherOutcome: "diastolic blood pressure",
        related: true,
        claim: "Magnesium citrate lowers blood pressure in overweight adults.",
        studyId: "PMID:35253448",
        status: "insufficient",
        estimate: 1,
        unit: "mmHg",
      },
      {
        ingredient: "omega-3",
        outcome: "TG",
        otherOutcome: "blood lipids",
        related: true,
        claim: "In adults with moderately raised triglycerides, the higher EPA+DHA dose lowered triglycerides more than placebo over 8 weeks; the lower dose did not.",
        studyId: "PMID:21159789",
        status: "supported_with_limits",
        estimate: -63.6,
        unit: "mg/dL",
      },
    ];
    for (const { ingredient, outcome, otherOutcome, related, claim, studyId, status, estimate, unit } of phase3Claims) {
      const result = await call("check_supplement_claim", { ingredient, outcome, claim });
      assert.equal(result.coverage, "outcome_studies_available", ingredient);
      assert.equal(result.pending_source_reviews, 0, ingredient);
      assert.equal(result.status, status, ingredient);
      assert.equal(result.grade, "B", ingredient);
      assert.equal(result.reviewed_studies.length, 1, ingredient);
      const [study] = result.reviewed_studies;
      assert.equal(study.study_id, studyId);
      assert.equal(study.editorial_status, "reviewed");
      assert.equal(study.last_evidence_review, "2026-12-01");
      assert.equal(study.effect.estimate, estimate);
      assert.equal(study.effect.unit, unit);
      if (ingredient === "ashwagandha") {
        assert.match(study.effect.measure, /ashwagandha minus placebo .*P = 0\.002/);
        assert.equal(study.locator, "Materials and Methods: KSM-66 extract description; Results: Serum cortisol levels; Table 5.");
      }
      if (ingredient === "magnesium") {
        assert.equal(study.preparation, "Magnesium citrate");
        assert.equal(study.amount_mg_per_day, 450);
        assert.equal(study.amount_basis, "elemental");
        assert.match(study.limitations, /secondary outcome/i);
      }
      if (ingredient === "omega-3") {
        assert.equal(study.amount_mg_per_day, null);
        assert.equal(study.amount_basis, "EPA+DHA");
        assert.equal(study.schedule, null);
        assert.match(study.preparation, /prescription/i);
        assert.match(study.limitations, /secondary outcome/i);
        assert.doesNotMatch(JSON.stringify(study), studyDose);
      }

      const other = await call("check_supplement_claim", { ingredient, outcome: otherOutcome, claim });
      assert.deepEqual(other.reviewed_studies, []);
      assert.deepEqual(other.reviewed_assessments, []);
      assert.deepEqual(other.related_outcome_studies.map((s: any) => s.study_id), related ? [studyId] : []);
      assert.equal(other.status, "not_assessed");
      assert.equal(other.grade, null);
    }

    const phase3Label = await call("compare_supplement_label", {
      servings_per_day: 1,
      ingredients: [
        { name: "magnesium", form: "Magnesium citrate", amount_per_serving: 450, unit: "mg", basis: "elemental" },
        { name: "omega-3" },
      ],
    });
    const [magnesiumRow, omega3Row] = phase3Label.rows;
    assert.equal(magnesiumRow.reviewed_comparisons.length, 1);
    const [magnesiumComparison] = magnesiumRow.reviewed_comparisons;
    assert.equal(magnesiumComparison.study_id, "PMID:35253448");
    assert.equal(magnesiumComparison.studied_mg_per_day, 450);
    assert.equal(magnesiumComparison.amount_comparison, "same_daily_mass");
    assert.equal(omega3Row.reviewed_comparisons.length, 1);
    const [omega3Comparison] = omega3Row.reviewed_comparisons;
    assert.equal(omega3Comparison.study_id, "PMID:21159789");
    assert.equal(omega3Comparison.studied_mg_per_day, null);
    assert.equal(omega3Comparison.amount_comparison, "not_comparable");
    assert.doesNotMatch(JSON.stringify(omega3Comparison), studyDose);

    const trial = await call("check_supplement_claim", {
      ingredient: "uva-ursi",
      outcome: "urinary symptoms",
      claim:
        "Uva ursi was shown to be equivalent to fosfomycin for urinary symptoms in women with suspected uncomplicated UTI.",
    });
    assert.equal(trial.status, "exaggerated");
    assert.equal(trial.reviewed_studies[0].study_id, "PMID:34111592");
    assert.equal(trial.grade, null);
    assert.match(trial.reviewed_studies[0].safety_findings, /pyelonephritis/);
    assert.equal(trial.reviewed_studies[0].citation.doi, "10.1016/j.cmi.2021.05.032");
    const horsetail = await call("compare_supplement_label", {
      serving_size: "2 capsules",
      servings_per_day: 1,
      ingredients: [
        {
          name: "horsetail",
          amount_per_serving: 0.9,
          unit: "g",
          basis: "extract",
          form: "Standardized dried Equisetum arvense extract",
        },
      ],
    });
    assert.equal(
      horsetail.rows[0].reviewed_comparisons[0].amount_comparison,
      "same_daily_mass",
    );
    assert.equal(
      horsetail.rows[0].reviewed_comparisons[0].study_id,
      "PMID:24723963",
    );
    for (const [name, args] of [
      ["get_ingredient_evidence", { slug: "magnesium" }],
      ["get_product_formulation", { slug: "zilara-paracleanse" }],
      ["list_reviewed_ingredients", {}],
    ] as const) {
      assert.match(
        (await call(name, args)).snapshot_revision,
        /^[a-f0-9]{64}$/,
      );
    }
    const label = await call("compare_supplement_label", {
      product: "ParaCleanse",
      serving_size: "2 capsules",
      ingredients: [
        { name: "magnesium glycinate", blend_total_only: true },
        { name: "unknown", unreadable: true },
      ],
    });
    assert.equal(label.tracked_product, null);
    assert.equal(label.rows[0].label_mg_per_day, null);
    assert.equal(
      label.rows[0].quantity_status,
      "individual_amount_undisclosed",
    );
    assert.equal(label.rows[1].status, "clarify_unreadable_label");
    assert.ok(
      (
        await call("find_educational_guides", { query: "GLP-1 patches" })
      ).results.some(
        (x: any) =>
          x.url.endsWith("glp-1-patches") &&
          x.content_type === "educational_guide",
      ),
    );
    for (const [query, path] of [
      ["magnesium glycinate", "/ingredients/magnesium-glycinate-vs-citrate"],
      ["magnesium glycinate vs citrate", "/ingredients/magnesium-glycinate-vs-citrate"],
      ["creatine weight gain", "/ingredients/creatine-weight-gain"],
      ["BPC-157", "/peptides/bpc-157"],
      ["muscle loss", "/glp-1/muscle-loss"],
    ]) {
      const guides = await call("find_educational_guides", { query });
      assert.equal(guides.scope, "published GLP-1, ingredient and peptide guides");
      assert.ok(guides.results.some((guide: { url: string }) =>
        guide.url === "https://supplement-intelligence.com" + path), query);
    }
    assert.deepEqual((await call("find_educational_guides", { query: "uva-ursi" })).results, []);
    assert.equal(
      (
        await client.callTool({
          name: "compare_supplement_label",
          arguments: {
            ingredients: [{ name: "unknown", amount_per_serving: -1 }],
          },
        })
      ).isError,
      true,
    );
  } finally {
    await client.close();
  }
});
test("synthetic reviewed decisions require exact wording; pending assessments cannot grade a claim", () => {
  const cat = { example: { name: "Example" } };
  for (const verdict of [
    "supported_with_limits",
    "exaggerated",
    "contradicted",
    "insufficient",
  ] as const) {
    const record = {
      ...studies[0],
      editorial_status: "reviewed" as const,
      ingredient: "example",
      assessments: [
        {
          claim: "Exact example claim.",
          verdict,
          grade: "B" as const,
          rationale: "Synthetic test only.",
        },
      ],
    };
    const inp = {
      ingredient: "example",
      outcome: "cortisol",
      claim: "Exact example claim.",
    };
    assert.equal(checkClaim(inp, cat, [record]).status, verdict);
    for (const changed of [
      { claim: "Not exact example claim." },
      { product: "Example product" },
      { outcome: "sleep" },
    ])
      assert.equal(
        checkClaim({ ...inp, ...changed }, cat, [record]).grade,
        null,
      );
    assert.equal(
      checkClaim(inp, cat, [{ ...record, editorial_status: "pending_review" }])
        .grade,
      null,
    );
  }
});
test("synthetic reviewed study: daily mass comparison requires form, units, basis and serving information", () => {
  const db = [
    {
      ...studies[0],
      ingredient: "example",
      preparation: "TEST",
      editorial_status: "reviewed" as const,
    },
  ];
  const row = {
    name: "example",
    form: "TEST",
    basis: "extract",
    amount_per_serving: 0.3,
    unit: "g",
  };
  const run = (fields = {}, servings: number | undefined = 2) => {
    const result = compareLabel(
      labelInput.parse({
        servings_per_day: servings,
        ingredients: [{ ...row, ...fields }],
      }),
      { example: { name: "Example" } },
      db,
    ).rows[0];
    return "reviewed_comparisons" in result
      ? result.reviewed_comparisons[0]?.amount_comparison
      : undefined;
  };
  assert.equal(run(), "same_daily_mass");
  assert.equal(
    run({ amount_per_serving: 300, unit: "mcg" }),
    "different_daily_mass",
  );
  for (const fields of [
    { form: "Other" },
    { basis: "compound" },
    { basis: "elemental" },
    { basis: undefined },
    { blend_total_only: true },
    { amount_per_serving: undefined },
  ])
    assert.equal(run(fields), "not_comparable");
});

test("broad glycemic queries retrieve specific endpoints without equating them", () => {
  const scopes = ["Fasting plasma glucose", "2-hour postprandial blood glucose", "HbA1c"];
  const cat = { example: {
    name: "Example",
    review_evidence: [
      ...scopes.map(evidence_scope => ({ evidence_scope })),
      { evidence_scope: "Blood sugar", editorial_status: "pending_review" },
    ],
  } };
  const claim = "Equivalent to semaglutide for glucose control.";
  const run = (outcome: string, product?: string) =>
    checkClaim({ ingredient: "example", claim, outcome, product }, cat, []);
  for (const [outcome, expected] of [
    ["blood sugar", scopes], ["Blood glucose.", scopes], ["glycemic control", scopes],
    ["fasting glucose", [scopes[0]]], ["postprandial glucose", [scopes[1]]],
    ["hemoglobin A1c", [scopes[2]]], ["HbA1c", [scopes[2]]],
    ["body weight", []], ["blood glucose variability", []],
  ] as const) {
    const result = run(outcome);
    assert.ok("related_review_summaries" in result);
    assert.deepEqual(result.related_review_summaries.map(r => r.evidence_scope), expected, outcome);
    assert.equal(result.status, "not_assessed");
    assert.equal(result.grade, null);
  }
  const product = run("blood sugar", "Example formula");
  assert.equal(product.finished_product_evidence, "not_assessed");
  assert.equal(product.status, "not_assessed");
});

test("related reviews never authorize a verdict for another endpoint or a pending study", () => {
  const claim = "The synthetic endpoint decreased by 2.5%.";
  const record = {
    ...studies[0], ingredient: "example", terms: ["fasting glucose"],
    related_outcome_terms: ["blood sugar"],
    editorial_status: "reviewed" as const,
    assessments: [{
      claim,
      verdict: "supported_with_limits" as const,
      grade: "B" as const,
      rationale: "Test fixture.",
    }],
  };
  const cat = { example: { name: "Example", review_evidence: [{ evidence_scope: "Fasting glucose" }] } };
  const input = { ingredient: "example", claim, outcome: "blood sugar" };
  assert.equal(checkClaim(input, cat, [record]).status, "not_assessed");
  for (const changedClaim of [
    "The synthetic endpoint decreased by 25%.",
    "The synthetic endpoint did not decrease by 2.5%.",
  ]) {
    const result = checkClaim({ ...input, outcome: "fasting glucose", claim: changedClaim }, cat, [record]);
    assert.equal(result.status, "not_assessed");
    assert.equal(result.grade, null);
  }
  for (const [outcome, count] of [["fasting glucose", 1], ["blood sugar", 0]] as const) {
    const pending = checkClaim(
      { ...input, outcome },
      cat,
      [{ ...record, editorial_status: "pending_review" }],
    );
    assert.ok("pending_source_reviews" in pending);
    assert.equal(pending.pending_source_reviews, count);
    assert.deepEqual(pending.reviewed_studies, []);
    assert.deepEqual(pending.related_outcome_studies, []);
    assert.deepEqual(pending.reviewed_assessments, []);
    assert.equal(pending.grade, null);
  }
  const missing = checkClaim(input, { example: { name: "Example" } }, []);
  assert.ok("coverage" in missing);
  assert.equal(missing.coverage, "no_reviewed_outcome_match");
  const ambiguous = checkClaim(input, { a: { name: "Example A" }, b: { name: "Example B" } }, []);
  assert.equal(ambiguous.status, "needs_clarification");
  assert.ok("candidates" in ambiguous);
  assert.deepEqual(ambiguous.candidates, ["a", "b"]);
});

test("daily label mass uses explicit units and frequency; blends and unknowns stay unquantified", () => {
  const run = (item: Record<string, unknown>, servings?: number) => {
    const [row] = compareLabel(labelInput.parse({
      servings_per_day: servings, ingredients: [{ name: "example", ...item }],
    }), { example: { name: "Example" } }, []).rows;
    assert.ok("label_mg_per_day" in row);
    assert.deepEqual(row.reviewed_comparisons, []);
    return row;
  };
  assert.equal(run({ amount_per_serving: 3, unit: "g" }, 1).label_mg_per_day, 3000);
  assert.equal(run({ amount_per_serving: 3000, unit: "mg" }, 1).label_mg_per_day, 3000);
  assert.equal(run({ amount_per_serving: 250, unit: "mcg" }, 2).label_mg_per_day, 0.5);
  const mg = { amount_per_serving: 30, unit: "mg" };
  const blend = run({ ...mg, blend_total_only: true }, 1);
  assert.equal(blend.label_mg_per_day, null);
  assert.equal(blend.quantity_status, "individual_amount_undisclosed");
  for (const row of [
    run(mg), run({ unit: "mg" }, 1), run({ amount_per_serving: 30 }, 1),
    run({ amount_per_serving: Number.MAX_VALUE, unit: "g" }, 1),
  ]) {
    assert.equal(row.label_mg_per_day, null);
    assert.equal(row.quantity_status, "incomplete_serving_or_amount");
  }
});
