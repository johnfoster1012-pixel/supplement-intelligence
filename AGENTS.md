# Working on supplement-intelligence.com

This repo is public, and the live site loads its pages from it. Never make it private. Merging a page, data or `worker.js` change to `main` deploys the site. The full list of paths is in `.github/workflows/deploy-cloudflare-worker.yml`.

## Before you start

- John approves every merge. Work on a branch, open one pull request per change, and never push to `main`.
- Current tasks and the full rules are in John's private operations repo. If you can read it, its `RULEBOOK.md` and `PLAN.md` win over this file. If you can't, ask John for the task.
- Never put private notes, unreleased data, emails, keys or referral IDs in this repo.

## Content rules

1. Every number has a primary source, with study type and size. Check it against the source before you use it.
2. No seller, affiliate, referral or "where to buy" links, and no new product pages.
3. No personal dosing. A page may give the dose a trial used, labelled as the dose studied.
4. Never say or imply that a supplement treats, cures or prevents a disease, including in titles and descriptions.
5. Publish no A, B or C grade that John hasn't confirmed.
6. Name industry funders. Keep the safety notes, including in meta descriptions.
7. Write at an 8th grade level or below.

## Don't change without John's OK for that named change

Existing URLs, `worker.js`, `wrangler.toml`, `openapi.json`, the JSON data files, `mcp-server`, `plugin` and `scripts`.

- Never delete `products-data.json`. Search, the API and the plugin read it.
- Keep the list of pages that return "gone".

## Before you ask for a merge

- Run the site tests, and put the results in the pull request.
- Save the status and title of every page in the sitemap. Compare them after deploy, and roll back if a page you didn't mean to change is different.
- Update `<lastmod>` in `sitemap.xml` for each page you changed.
- Don't change a title again until Search Console shows a crawl after the last change.
