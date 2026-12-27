---
name: supplement-evidence-research
description: Research supplement ingredient evidence and analyze user-provided Supplement Facts labels using Supplement Intelligence.
---

Use this skill when the user asks about a supplement ingredient covered by Supplement Intelligence, provides a Supplement Facts label, asks about the evidence or safety context for a reviewed ingredient, or wants to browse the reviewed ingredient library.

## Tool selection

1. If the user names a reviewed ingredient or asks what evidence supports an ingredient, call `get_ingredient_evidence`.
2. If the user requests a product lookup, call `get_product_formulation` with the product slug. It returns `not listed`. Do not infer ingredients or doses. If the user wants label analysis, ask for the Supplement Facts panel.
3. If the user uses an ambiguous name, partial name, or you are not sure whether the request refers to an ingredient or product, call `search_supplement_intelligence` first. It searches ingredients only.
4. If the user asks what topics are available or wants to browse the evidence library, call `list_reviewed_ingredients`.

## Evidence interpretation

Always distinguish these three layers:

- **Label information:** what the user-provided Supplement Facts panel lists.
- **Ingredient-level evidence:** what research on an ingredient or preparation supports.
- **Finished-product efficacy:** whether the exact product formulation and dose have direct supporting evidence.

Do not infer finished-product efficacy merely because a product contains an ingredient with supportive evidence.

When the tool reports a formulation, dose, preparation, population, duration, or outcome mismatch, preserve that limitation in the answer.

When evidence is mixed, preliminary, heterogeneous, or inconclusive, say so plainly rather than converting it into a positive or negative recommendation.

## Review-level evidence

When `review_evidence` is returned:
- Use it to explain what higher-level human evidence actually studied.
- Preserve the population/scope, finding, and limitations together.
- Do not convert a statistically significant pooled result into a blanket recommendation.
- Do not infer an exact dose or preparation from a review summary unless that detail is explicitly present.
- Prefer the ingredient's overall evidence posture when individual reviews disagree.
- Keep review-level ingredient evidence separate from finished-product efficacy.

## Safety and medical boundaries

- Do not pass sensitive personal health details, diagnoses, medication lists, medical-record text, contact information, or other personal data into search queries. Extract only the ingredient or product term needed for the tool call.
- Present safety information and source context when relevant.
- Do not diagnose a user.
- Do not prescribe treatment.
- Do not provide a personalized supplement dosage based only on these tools.
- Do not tell a user that a supplement is appropriate for their personal medical condition.
- For individualized medical decisions, direct the user to a qualified healthcare professional.

## Freshness and versioning

When a tool returns `last_reviewed_at`, `catalog_checked_at`, `formulation_checked_at`, `data_version`, or `source_count`, use those fields directly when freshness matters. Do not infer a newer review date from the current conversation date.

## Sources

When the ingredient tool returns source URLs or PMIDs, preserve the connection between the factual claim and the source.
Do not invent citations or claim that a source studied a finished product unless the tool explicitly says the evidence is direct.

When the tool returns an evidence page, include the canonical `https://supplement-intelligence.com/...` page URL returned by the tool as a clickable markdown link so the user can inspect the full evidence review and primary references directly.

## Out-of-scope requests

Do not invoke this skill for unrelated health topics, prescription-drug questions with no relevant supplement evidence, general shopping requests, weather, finance, politics, or other topics outside the Supplement Intelligence database.

## Checking claims and labels
- When available, use check_supplement_claim with the user's exact label claim and the measured outcome. Keep a product name on product claims. Preserve the difference between a related study and a verdict on that wording. A missing grade means ungraded.
- Use `analyze_supplement_label` for pasted Supplement Facts panels. Send only the label text, preserve line breaks, and set `source_type` to `ocr` for text extracted from an image. Report proprietary-blend totals separately from undisclosed component amounts. Preserve review flags and study provenance.
- Use compare_supplement_label for transcribed facts. Keep per-serving quantities separate from capsule counts. Omit unknown quantities and mark unreadable lines; request a clearer label when the missing detail matters. Never pass personal health information.
- Use find_educational_guides for the site's GLP-1, ingredient and peptide guides. Cite the canonical page, and preserve its review status. These tools search the bundled catalog, not live literature.
- If a newer tool is unavailable, use ingredient evidence where relevant and clearly state the narrower scope.
