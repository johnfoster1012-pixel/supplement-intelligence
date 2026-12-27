# Supplement Intelligence portable plugin package v1.5.1

Version 1.5.1 lets ingredient and guide search understand short questions, common spellings and drug brand names, and removes outdated wording about tracked products.

Version 1.5.0 adds ingredient and peptide guides to GLP-1 guide search and updates the MCP Registry description to reflect the current tools.

This folder is the portable Agent Plugins package for Supplement Intelligence.

## Contents

- `plugin.json` — portable plugin manifest
- `mcp.json` — remote Streamable HTTP MCP server configuration
- `skills/supplement-evidence-research/SKILL.md` — workflow and evidence-interpretation instructions
- `EVALS.md` — golden prompts and failure conditions

## V1.4 label analysis and evidence

Use `analyze_supplement_label` to parse pasted Supplement Facts or OCR text and map eligible label rows to reviewed studies. It records proprietary-blend totals separately from undisclosed component amounts. The curated outcome catalog now has seven reviewed records, including ashwagandha, magnesium citrate, and prescription omega-3 evidence.

V1.4.1 fixes three label-analyzer gaps: blend headers with a stated total, a branded extract name on a root-extract row, and rows whose Daily Value the label footnotes as not established. Analyzer output from 1.4.0 can differ on those labels.

## V1.3 tools

The package adds claim checking, structured label comparisons and educational guide discovery. Ingredient-form search identifies the reviewed parent ingredient and explains its applicability.

## V1.2 evidence contract

V1.2 adds structured review-level evidence for the enriched ingredient records. The plugin receives the evidence finding together with population/scope and limitations so it can explain review-level evidence without converting pooled findings into finished-product claims.

## MCP server

https://mcp.supplement-intelligence.com/mcp

The production deployment includes an automated MCP client smoke test that initializes the connection, lists the tools, verifies synonym resolution, checks freshness metadata, and checks ingredient evidence and the `not listed` response from `get_product_formulation`. The plugin does not list products.

## Before public submission

Test the server in ChatGPT Developer mode and exercise the prompts in `EVALS.md`. Review public-directory metadata, legal/privacy URLs, branding assets, and submission requirements before uploading a release ZIP.

## Canonical release artifact

The plugin-package workflow runs on pull requests and on pushes to `main`. For public submission, use the ZIP artifact produced from the current `main` commit rather than a feature-branch artifact.

See `docs/PLUGIN_RELEASE_CHECKLIST.md` for the full release and submission sequence.
