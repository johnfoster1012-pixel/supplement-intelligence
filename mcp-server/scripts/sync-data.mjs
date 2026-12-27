import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { runInNewContext } from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const mcpDir = path.resolve(scriptDir, "..");
const repoRoot = path.resolve(mcpDir, "..");
const dataDir = path.join(mcpDir, "data");

mkdirSync(dataDir, { recursive: true });

// The public snapshot must never bundle the archived catalog or its links.
const json = JSON.parse(readFileSync(path.join(repoRoot, 'ingredient-evidence.json'), 'utf8'));
for (const row of Object.values(json.ingredients)) {
  row.products = [];
  row.product_directness = 'Ingredient research alone does not establish finished-product efficacy.';
}
const dandelion = json.ingredients.dandelion;
if (dandelion?.studied_context) {
  dandelion.studied_context = dandelion.studied_context.replace('V-ITAREN lists dandelion root, which', 'Dandelion root');
}
writeFileSync(path.join(dataDir, 'ingredient-evidence.json'), JSON.stringify(json));

// Read the actual route maps without dispatching a request or scanning ordinary ingredient pages.
const worker = readFileSync(path.join(repoRoot, "worker.js"), "utf8");
const sections = runInNewContext(
  worker + "\n;({ 'glp-1': GLP1_GUIDES, ingredients: INGREDIENT_TOPIC_GUIDES, peptides: PEPTIDE_GUIDES })",
  { addEventListener() {} },
  { filename: "worker.js", timeout: 1000 },
);

const guides = Object.entries(sections).flatMap(([section, routes]) => {
  if (!routes.size) throw Error("Empty guide registry: " + section);
  // Keep the previous filename order for existing GLP-1 results.
  const entries = [...routes].sort((a, b) => a[1].file.localeCompare(b[1].file));
  return entries.map(([slug, { file }]) => {
    if (!file || !file.startsWith(section + "/") || !/^[a-z0-9-]+\/[a-z0-9-]+\.html$/.test(file))
      throw Error(`Invalid guide file for ${section}/${slug}`);
    const html = readFileSync(path.join(repoRoot, file), "utf8");
    const title = /<title>([^<]+)<\/title>/i.exec(html)?.[1]?.split(" | ")[0].trim();
    const url = /<link rel="canonical" href="([^"]+)"/i.exec(html)?.[1];
    const route = slug ? section + "/" + slug : section;
    if (!title || url !== "https://supplement-intelligence.com/" + route)
      throw Error("Missing title or invalid canonical URL in " + file);
    return {
      title,
      url,
      content_type: "educational_guide",
      review_status: html.includes(
        "not been reviewed by a medically qualified person",
      )
        ? "Page states no medically qualified review"
        : "Formal review not documented",
      literature_search_date:
        html.match(
          /PubMed search(?:es)? run on ([A-Za-z]+ \d{1,2}, \d{4})/,
        )?.[1] ?? null,
      last_evidence_review: null,
    };
  });
});
writeFileSync(path.join(dataDir, "guides.json"), JSON.stringify(guides));

// Snapshot identity tracks content even when legacy catalog dates are unchanged.
const { createHash } = await import("node:crypto");
const hash = createHash("sha256");
for (const filename of [
  "ingredient-evidence.json",
  "guides.json",
])
  hash.update(filename).update(readFileSync(path.join(dataDir, filename)));
hash.update(readFileSync(path.join(mcpDir, "evidence/outcomes.json")));
writeFileSync(
  path.join(dataDir, "revision.json"),
  JSON.stringify({ id: hash.digest("hex") }),
);
