import assert from "node:assert/strict";
import { test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import worker from "../src/index";
import {
  NON_DOSING_NOTICE,
  type LabelEvidenceBridgeResult,
} from "../src/label-analyzer/evidence-bridge";
import type { SupplementLabelAnalysis } from "../src/label-analyzer/schema";
import { studies } from "../src/verify";

const originalRecords = [
  {
    id: "PMID:34111592",
    ingredient: "uva-ursi",
    line: "Uva ursi (as Defined uva ursi extract tablets) 105 mg *",
    status: "study_amount_withheld",
    flags: ["study_amount_withheld", "study_basis_unverified"],
  },
  {
    id: "PMID:24723963",
    ingredient: "horsetail",
    line: "Horsetail (as Standardized dried Equisetum arvense extract) 900 mg *",
    status: "comparable",
    flags: [],
  },
  {
    id: "PMID:18442638",
    ingredient: "berberine",
    line: "Berberine (as hydrochloride) 500 mg *",
    status: "study_amount_withheld",
    flags: ["study_amount_withheld"],
  },
  {
    id: "PMID:8828669",
    ingredient: "creatine-monohydrate",
    line: "Creatine monohydrate 3 g *",
    status: "study_amount_withheld",
    flags: ["study_amount_withheld", "study_basis_unverified"],
  },
] as const;

const phase3Records = [
  {
    id: "PMID:23439798",
    ingredient: "ashwagandha",
    line: "Ashwagandha (as KSM-66 Root Extract) 300 mg *",
    status: "comparable",
    flags: [],
    unavailable: "excluded_pending",
  },
  {
    id: "PMID:35253448",
    ingredient: "magnesium",
    line: "Magnesium (as citrate, elemental) 450 mg 107%",
    status: "comparable",
    flags: ["secondary_outcome"],
    unavailable: "unmapped_ingredient",
  },
  {
    id: "PMID:21159789",
    ingredient: "omega-3",
    line: "Omega-3 fish oil 1,000 mg *",
    status: "study_amount_withheld",
    flags: ["prescription_product", "secondary_outcome", "study_amount_withheld"],
    unavailable: "unmapped_ingredient",
  },
] as const;

const reviewedStudies = new Map(
  studies.filter(study => study.editorial_status === "reviewed").map(study => [study.study_id, study]),
);
const phase3Count = phase3Records.filter(row => reviewedStudies.has(row.id)).length;

test("MCP analyzer validates arguments and returns a readable summary for one ingredient", async () => {
  const client = new Client({ name: "label-analyzer-contract-test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("https://local.invalid/mcp"), {
      fetch: async (input, init) => worker.fetch(new Request(input, init), {}),
    }),
  );
  try {
    const response = await client.callTool({
      name: "analyze_supplement_label",
      arguments: { label_text: "Supplement Facts\nServing Size: 1 scoop\nCreatine monohydrate 3 g *" },
    });
    assert.ok(!response.isError, JSON.stringify(response.content));
    const result = response.structuredContent as {
      analysis: SupplementLabelAnalysis;
      evidence: LabelEvidenceBridgeResult;
    };
    assert.equal(result.analysis.source_type, "text");
    assert.equal(result.analysis.ingredients.length, 1);
    assert.equal(result.analysis.ingredients[0].amount.normalized_mg, 3_000);
    assert.equal(result.evidence.items[0].comparison_status, "study_amount_withheld");
    assert.equal(result.evidence.items[0].provenance?.study_id, "PMID:8828669");
    assert.deepEqual(response.content, [
      { type: "text", text: JSON.stringify(response.structuredContent) },
      { type: "text", text: "Label rows parsed: 1. Rows comparable with reviewed studies: 0. Review the flagged rows and label warnings." },
    ]);

    for (const [args, field] of [
      [{}, "label_text"],
      [{ label_text: 42 }, "label_text"],
      [{ label_text: " \n " }, "label_text"],
      [{ label_text: "a".repeat(12_001) }, "label_text"],
      [{ label_text: "Creatine 3 g", source_type: "url" }, "source_type"],
    ] as const) {
      const invalid = await client.callTool({ name: "analyze_supplement_label", arguments: args });
      assert.equal(invalid.isError, true, field);
      assert.match(JSON.stringify(invalid.content), new RegExp(field));
      assert.equal(invalid.structuredContent, undefined);
    }
  } finally {
    await client.close();
  }
});

test("MCP analyzer resolves " + (4 + phase3Count) + " reviewed outcome records from the bundled catalog", async () => {
  // The port can run before or after the approved evidence batch lands as a unit.
  assert.ok(phase3Count === 0 || phase3Count === phase3Records.length);
  for (const row of originalRecords) assert.ok(reviewedStudies.has(row.id), row.id);

  const client = new Client({ name: "label-analyzer-test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("https://local.invalid/mcp"), {
      fetch: async (input, init) => worker.fetch(new Request(input, init), {}),
    }),
  );
  try {
    const { tools } = await client.listTools();
    const tool = tools.find(item => item.name === "analyze_supplement_label");
    assert.ok(tool);
    assert.deepEqual(tool.annotations, {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
      idempotentHint: true,
    });
    assert.deepEqual(tool.inputSchema.required, ["label_text"]);
    assert.deepEqual(Object.keys(tool.inputSchema.properties ?? {}).sort(), ["label_text", "source_type"]);
    const toolNames = tools.map(item => item.name);
    for (const name of [
      "search_supplement_intelligence",
      "get_ingredient_evidence",
      "get_product_formulation",
      "list_reviewed_ingredients",
      "check_supplement_claim",
      "compare_supplement_label",
      "find_educational_guides",
    ]) {
      assert.ok(toolNames.includes(name), name);
    }
    const root = await worker.fetch(new Request("https://local.invalid/"), {});
    assert.equal(root.status, 200);
    const capabilities = await root.json() as { tools: string[] };
    assert.deepEqual(capabilities.tools.sort(), toolNames.sort());

    const labelText = [
      "Supplement Facts",
      "Serving Size: 2 Capsules",
      "Proprietary Blend 1,000 mg *",
      "Berberine *",
      "† Daily Value not established.",
      ...[...originalRecords, ...phase3Records].map(row => row.line),
      "Vitamin B12 25 mcg 1042%",
      "Vitamin D 400 IU *",
      "Lactobacillus acidophilus 2 billion CFU *",
    ].join("\n");
    const response = await client.callTool({
      name: "analyze_supplement_label",
      arguments: { label_text: labelText, source_type: "ocr" },
    });
    assert.ok(!response.isError, JSON.stringify(response.content));
    const result = response.structuredContent as {
      analysis: SupplementLabelAnalysis;
      evidence: LabelEvidenceBridgeResult;
      snapshot_revision: string;
    };
    assert.match(result.snapshot_revision, /^[\da-f]{64}$/);
    assert.equal(result.analysis.serving_info.serving_size_raw, "2 Capsules");
    assert.equal(result.analysis.source_type, "ocr");
    assert.deepEqual(result.analysis.ingredients.slice(-3).map(({ amount }) => [
      amount.value, amount.unit, amount.normalized_mg,
    ]), [
      [25, "mcg", 0.025],
      [400, "IU", null],
      [2_000_000_000, "CFU", null],
    ]);
    assert.equal(result.evidence.non_dosing_notice, NON_DOSING_NOTICE);
    assert.equal(result.evidence.total_ingredients, 12);
    assert.equal(result.evidence.comparable_count, phase3Count ? 3 : 1);
    assert.equal(result.evidence.needs_human_review, true);
    const [header, component, ...standalone] = result.evidence.items;
    for (const item of [header, component]) {
      assert.equal(item.comparison_status, "undisclosed_blend");
      assert.equal(item.proprietary_blend_total_raw, "1,000 mg");
      assert.equal(item.label_per_serving_mg, null);
      assert.equal(item.studied_daily_mg, null);
      assert.equal(item.provenance, null);
    }

    for (const [index, row] of [...originalRecords, ...phase3Records].entries()) {
      const item = standalone[index];
      const record = reviewedStudies.get(row.id);
      assert.equal(item.canonical_ingredient_id, row.ingredient);
      assert.equal(item.proprietary_blend_total_raw, null);
      if (!record) {
        assert.ok("unavailable" in row, row.id);
        assert.equal(item.comparison_status, row.unavailable);
        assert.equal(item.provenance, null);
        assert.equal(item.studied_daily_mg, null);
        continue;
      }
      assert.equal(item.comparison_status, row.status, row.id);
      assert.equal(item.studied_daily_mg, record.amount_mg_per_day, row.id);
      assert.equal(item.provenance?.study_id, row.id);
      assert.equal(item.provenance?.outcome, record.outcome);
      assert.equal(item.provenance?.studied_amount_mg_per_day, record.amount_mg_per_day);
      assert.equal(item.provenance?.amount_basis, record.amount_basis);
      assert.equal(item.provenance?.grade, record.assessments[0]?.grade ?? null);
      assert.equal(item.provenance?.source, record.source);
      assert.equal(item.provenance?.locator, record.locator);
      assert.deepEqual(item.provenance?.flags, row.flags);
      if (row.status === "study_amount_withheld") {
        assert.equal(item.ratio_per_serving_to_study_daily, null, row.id);
      }
    }
    assert.equal(standalone[1].ratio_per_serving_to_study_daily, 1);
    if (phase3Count) {
      assert.equal(standalone[4].ratio_per_serving_to_study_daily, 0.5);
      assert.equal(standalone[5].studied_daily_mg, 450);
      assert.equal(standalone[5].provenance?.amount_basis, "elemental");
      assert.equal(standalone[5].ratio_per_serving_to_study_daily, 1);
    }
  } finally {
    await client.close();
  }
});
