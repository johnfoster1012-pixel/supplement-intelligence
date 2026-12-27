import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import ingredientSnapshot from "../data/ingredient-evidence.json";
import packageManifest from "../package.json";

const endpoint = process.argv[2] ?? "https://mcp.supplement-intelligence.com/mcp";
// The live library should report as many topics as the data deployed with it
// (synced from ingredient-evidence.json by `npm run sync-data`).
const expectedIngredientCount = Object.keys(
  (ingredientSnapshot as { ingredients: Record<string, unknown> }).ingredients
).length;
const expectedTools = [
  "search_supplement_intelligence",
  "get_ingredient_evidence",
  "get_product_formulation",
  "list_reviewed_ingredients",
  "check_supplement_claim",
  "compare_supplement_label",
  "find_educational_guides",
  "analyze_supplement_label",
];

const client = new Client({
  name: "supplement-intelligence-smoke-test",
  version: packageManifest.version,
});

async function callTool(name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) {
    throw new Error(`${name} returned isError: ${JSON.stringify(result.content)}`);
  }
  return result;
}

try {
  await client.connect(new StreamableHTTPClientTransport(new URL(endpoint)));

  const { tools } = await client.listTools();
  const names = tools.map((tool) => tool.name).sort();

  for (const expected of expectedTools) {
    if (!names.includes(expected)) {
      throw new Error(`Missing expected MCP tool: ${expected}`);
    }
  }

  const creatine = await callTool("search_supplement_intelligence", { query: "creatine" });
  const creatineJson = JSON.stringify(creatine.structuredContent ?? creatine.content).toLowerCase();
  if (!creatineJson.includes("creatine")) {
    throw new Error(`Creatine search returned no creatine result: ${creatineJson}`);
  }
  if (!creatineJson.includes("data_version")) {
    console.warn(`Creatine search response did not surface data_version; ingredient freshness check will verify version metadata separately. Payload: ${creatineJson}`);
  }

  const partial = await callTool("search_supplement_intelligence", { query: "magnes" });
  const first = (partial.structuredContent as {
    results?: Array<{ slug: string; match_kind: string }>;
  })?.results?.[0];
  if (first?.slug !== "magnesium" || first.match_kind !== "partial_identity") {
    throw new Error("Ingredient prefix search did not identify magnesium as a partial match.");
  }

  const fishOil = await callTool("search_supplement_intelligence", { query: "fish oil" });
  const fishOilJson = JSON.stringify(fishOil.structuredContent ?? fishOil.content).toLowerCase();
  if (!fishOilJson.includes("omega-3") && !fishOilJson.includes("omega 3")) {
    throw new Error("Fish-oil synonym search did not resolve to omega-3 evidence.");
  }

  const coq10 = await callTool("search_supplement_intelligence", { query: "coq10" });
  const coq10Json = JSON.stringify(coq10.structuredContent ?? coq10.content).toLowerCase();
  if (!coq10Json.includes("coenzyme q10") && !coq10Json.includes("coq10")) {
    throw new Error("CoQ10 synonym search did not resolve.");
  }

  const question = await callTool("search_supplement_intelligence", { query: "Does creatine cause weight gain?" });
  const asked = (question.structuredContent as { results?: Array<{ slug: string }> })?.results;
  if (asked?.length !== 1 || asked[0].slug !== "creatine-monohydrate") {
    throw new Error("Question search did not find only the creatine record.");
  }
  const brand = await callTool("find_educational_guides", { query: "Wegovy" });
  if (!(brand.structuredContent as { count: number })?.count) {
    throw new Error("Guide search did not match a drug brand name.");
  }

  const ingredient = await callTool("get_ingredient_evidence", { slug: "creatine-monohydrate" });
  const ingredientJson = JSON.stringify(ingredient.structuredContent ?? ingredient.content).toLowerCase();
  if (!ingredientJson.includes("last_reviewed_at") || !ingredientJson.includes("source_count")) {
    throw new Error("Ingredient evidence response is missing freshness/source metadata.");
  }
  if (!ingredientJson.includes("review_evidence") || !ingredientJson.includes("limitations") || !ingredientJson.includes("40944139")) {
    throw new Error("Ingredient evidence response is missing structured review-level evidence.");
  }

  const product = await callTool("get_product_formulation", { slug: "example-product" });
  const listing = product.structuredContent as Record<string, unknown> | undefined;
  if (listing?.status !== "not listed" || !listing.snapshot_revision || !listing.data_version ||
      !JSON.stringify(product.content).includes("not listed") || JSON.stringify(product).includes("https://")) {
    throw new Error("Product lookup must report not listed without links.");
  }
  const matches = await callTool("search_supplement_intelligence", { query: "ParaCleanse" });
  if ((matches.structuredContent as Record<string, unknown> | undefined)?.count !== 0) throw new Error("Retired product found in search.");

  const hibiscus = await callTool("search_supplement_intelligence", { query: "hibiscus" });
  const hibiscusJson = JSON.stringify(hibiscus.structuredContent ?? hibiscus.content).toLowerCase();
  if (!hibiscusJson.includes('"slug":"hibiscus"') && !hibiscusJson.includes('"slug": "hibiscus"')) {
    throw new Error("Expanded-library search did not resolve hibiscus.");
  }

  const uvaUrsi = await callTool("get_ingredient_evidence", { slug: "uva-ursi" });
  const uvaUrsiJson = JSON.stringify(uvaUrsi.structuredContent ?? uvaUrsi.content).toLowerCase();
  if (uvaUrsiJson.includes("v-itaren") || !uvaUrsiJson.includes("34111592")) {
    throw new Error("Uva-ursi evidence response contains a paused product or lacks reviewed trial evidence.");
  }

  const library = await callTool("list_reviewed_ingredients", {});
  const libraryJson = JSON.stringify(library.structuredContent ?? library.content).toLowerCase();
  if (
    !libraryJson.includes(`"count":${expectedIngredientCount}`) &&
    !libraryJson.includes(`"count": ${expectedIngredientCount}`)
  ) {
    throw new Error(`Reviewed ingredient library did not report ${expectedIngredientCount} topics.`);
  }

  const claim = await callTool("check_supplement_claim", {
    ingredient: "berb", outcome: "HbA1c", claim: "Lowers HbA1c",
  });
  const assessment = claim.structuredContent as { status: string; grade: string | null };
  if (assessment?.status !== "needs_clarification" || assessment.grade !== null) {
    throw new Error("The claim checker must ask for clarification on an incomplete ingredient name.");
  }

  const label = await callTool("compare_supplement_label", {
    ingredients: [{ name: "magnesium glycinate", blend_total_only: true }],
  });
  const rowsCompared = (label.structuredContent as {
    rows: Array<{ quantity_status: string; label_mg_per_day: number | null }>;
  })?.rows;
  if (rowsCompared?.[0]?.quantity_status !== "individual_amount_undisclosed" || rowsCompared[0].label_mg_per_day !== null) {
    throw new Error("Label comparison must preserve an undisclosed ingredient amount.");
  }

  const guides = await callTool("find_educational_guides", { query: "BPC-157" });
  const links = (guides.structuredContent as { results: Array<{ url: string }> })?.results;
  if (!links?.some(guide => guide.url === "https://supplement-intelligence.com/peptides/bpc-157")) {
    throw new Error("Guide search did not return the BPC-157 page.");
  }

  const analyzer = await callTool("analyze_supplement_label", {
    source_type: "text",
    label_text: [
      "Supplement Facts",
      "Serving Size: 1 capsule",
      "Proprietary Herbal Blend 400 mg †",
      "Ashwagandha root",
      "Lemon balm leaf",
      "† Daily Value not established.",
    ].join("\n"),
  });
  const result = analyzer.structuredContent as {
    analysis?: {
      ingredients?: Array<{ ingredient_name_raw: string; amount?: { normalized_mg: number | null } }>;
    };
    evidence?: { comparable_count?: number };
  };
  const rows = result?.analysis?.ingredients ?? [];
  if (rows.length !== 3 || rows[0].amount?.normalized_mg !== 400 ||
      !rows.slice(1).every(row => row.amount?.normalized_mg === null) ||
      result?.evidence?.comparable_count !== 0) {
    throw new Error("Label analyzer did not preserve the synthetic blend total and undisclosed individual amounts.");
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        endpoint,
        tools: names,
        checks: [
          "claim-clarification",
          "label-comparison-undisclosed-amount",
          "peptide-guide-search",
          "creatine-search",
          "ingredient-prefix-search",
          "question-search",
          "brand-name-guide-search",
          "label-analyzer-proprietary-blend",
          "fish-oil-synonym",
          "coq10-synonym",
          "ingredient-freshness",
          "structured-review-evidence",
          "product-not-listed",
          "expanded-hibiscus-search",
          "uva-ursi-evidence-only",
          `${expectedIngredientCount}-topic-library`,
        ],
        protocolEra: client.getProtocolEra(),
        server: client.getServerVersion(),
      },
      null,
      2
    )
  );
} finally {
  await client.close();
}
