import assert from "node:assert/strict";
import { test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import guides from "../data/guides.json";
import ingredientSnapshot from "../data/ingredient-evidence.json";
import worker from "../src/index";
import { searchGuides, searchIngredients } from "../src/discovery";
import { search, type Catalog } from "../src/search";

const records = ingredientSnapshot.ingredients as unknown as Catalog;
const slugs = (query: string) => searchIngredients(query, records).map(row => row.slug);
const paths = (query: string) => searchGuides(query, guides).results.map(guide => new URL(guide.url).pathname);

test("questions, spellings and other names find the reviewed ingredient", () => {
  for (const [query, expected] of [
    ["Creatine weight gain", ["creatine-monohydrate"]],
    ["Does creatine cause weight gain?", ["creatine-monohydrate"]],
    ["Magnesium for sleep", ["magnesium"]],
    ["Black cumin", ["black-seed-oil"]],
    ["tumeric for inflammation", ["curcumin"]],
    ["ashwaganda side effects", ["ashwagandha"]],
    ["omega3", ["omega-3"]],
    ["vit d", ["vitamin-d"]],
    ["ashwagandha vs valerian for sleep", ["ashwagandha", "valerian"]],
    ["can I take coq 10 with warfarin", ["coenzyme-q10"]],
  ] as const) assert.deepEqual(slugs(query), expected, query);
  for (const query of ["Joint pain", "Do you have evidence on something for joint pain?"]) {
    assert.deepEqual(slugs(query).sort(), ["collagen-peptides", "curcumin", "glucosamine", "msm"], query);
  }
});

test("a question match says what the record does not cover", () => {
  const [sleep] = searchIngredients("Magnesium for sleep", records);
  assert.match(sleep.applicability ?? "", /does not mention: sleep\. That is a gap/);
  const [weight] = searchIngredients("Does creatine cause weight gain?", records);
  assert.match(weight.applicability ?? "", /Read the record for what it says about: weight, gain/);
  const [form] = searchIngredients("is magnesium threonate good for memory", records);
  assert.equal(form.match_kind, "related_form");
  assert.equal(form.requested_form, "magnesium threonate");
  assert.match(form.applicability ?? "", /separately reviewed record.*does not mention: memory/);
  for (const row of searchIngredients("Joint pain", records)) {
    assert.equal(row.match_kind, "topic");
    assert.match(row.applicability ?? "", /mentions osteoarthritis\. A mention is not evidence/);
  }
});

test("searches with no reviewed match still return nothing", () => {
  for (const query of [
    "Wegovy", "GLP-1", "BPC-157", "ParaCleanse", "Does vitamin E help skin?", "is vitamin a good for eyes",
    "vitamin b12", "does cinnamon lower blood sugar", "omega 6 fatty acids", "grape seed oil",
    "american ginseng for energy", "magnesium stearate", "cannabis sativa", "blessed thistle", "barberry",
    "morinda", "supplements for women", "does it work", "What is the weather tomorrow?", "constructor", "__proto__",
  ]) assert.deepEqual(slugs(query), [], query);
  for (const query of ["Joint pain", "Black cumin", "does it work", "dosage", "glp1 hair loss", "vitamin a", "constructor"]) {
    assert.deepEqual(paths(query), [], query);
  }
});

test("guide search handles spacing, brand names and questions", () => {
  assert.deepEqual(paths("glp1"), paths("GLP-1"));
  assert.equal(paths("glp1").length, 16);
  for (const [query, expected] of [
    ["bpc157", ["/peptides/bpc-157"]],
    ["Does creatine cause weight gain?", ["/ingredients/creatine-weight-gain"]],
    ["Magnesium for sleep", ["/ingredients/magnesium-glycinate-vs-citrate"]],
    ["Mounjaro side effects", ["/glp-1/tirzepatide-side-effects"]],
    ["Foundayo", ["/glp-1/oral-glp-1"]],
    ["lose muscle on ozempic", ["/glp-1/muscle-loss"]],
    ["Do GLP-1 supplements and boosters actually work according to human trials?", ["/glp-1/glp-1-supplements"]],
  ] as const) assert.deepEqual(paths(query), expected, query);
  assert.ok(paths("Wegovy").includes("/glp-1/tirzepatide-vs-semaglutide"));
  assert.ok(!paths("Wegovy").includes("/glp-1/tirzepatide-side-effects"));
  assert.equal(searchGuides("Wegovy", guides).note, undefined);
  assert.match(searchGuides("Is Wegovy safe?", guides).note ?? "", /main subject only.*do not mention: safe/);
});

test("a search that already worked keeps its exact results", () => {
  for (const row of Object.values(records)) {
    for (const query of [String(row.name), ...String(row.name).split(/[^\w-]+/)].filter(word => word.length > 1)) {
      const before = search(query, records);
      if (before.length) assert.deepEqual(searchIngredients(query, records), before, query);
    }
  }
});

test("every tool logs one count and never its input", async () => {
  const client = new Client({ name: "log-test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL("https://local.invalid/mcp"), {
    fetch: async (input, init) => worker.fetch(new Request(input, init), {}),
  }));
  const lines: string[] = [];
  const original = console.log;
  const secret = "zqxprivate";
  const calls: Array<[string, Record<string, unknown>]> = [
    ["search_supplement_intelligence", { query: secret }],
    ["get_ingredient_evidence", { slug: secret }],
    ["get_product_formulation", { slug: secret }],
    ["list_reviewed_ingredients", {}],
    ["find_educational_guides", { query: secret }],
    ["check_supplement_claim", { claim: secret, ingredient: secret, outcome: secret }],
    ["compare_supplement_label", { product: secret, ingredients: [{ name: secret }] }],
    ["analyze_supplement_label", { label_text: `Supplement Facts\n${secret} 100 mg` }],
  ];
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name).sort(), calls.map(([name]) => name).sort());
    assert.doesNotMatch(JSON.stringify(tools), /tracked product/i);
    console.log = (...args: unknown[]) => { lines.push(args.join(" ")); };
    for (const [name, args] of calls) await client.callTool({ name, arguments: args });
  } finally {
    console.log = original;
    await client.close();
  }
  const events = lines.map(line => JSON.parse(line));
  assert.deepEqual(events.map(event => event.tool), calls.map(([name]) => name));
  assert.deepEqual(events.map(event => event.status), calls.map(([name]) => name === "get_ingredient_evidence" ? "error" : "success"));
  for (const event of events) {
    assert.deepEqual(Object.keys(event).sort(), ["data_version", "duration_ms", "event", "status", "tool"]);
  }
  assert.doesNotMatch(lines.join("\n"), new RegExp(secret));
});
