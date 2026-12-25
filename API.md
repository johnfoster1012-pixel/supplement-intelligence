# Supplement Intelligence API

The public API is read-only and exposes the current verification-first ingredient evidence model.

Base URL:

`https://supplement-intelligence.com/api/v1`

## Endpoints

### API index
`GET /api/v1`

Returns API version, record counts, and endpoint discovery.

### Search
`GET /api/v1/search?q=creatine`

Searches reviewed ingredient evidence and educational guides. A successful search with no matches returns HTTP 200 with an empty results list. Invalid queries return HTTP 400. Use 2 to 120 characters with at least two letters or digits.

### Products
`GET /api/v1/products`

Returns an empty list with a count of zero.

`GET /api/v1/products/{slug}`

Returns HTTP 404 with “Product not listed”.

### Ingredients
`GET /api/v1/ingredients`

Returns the reviewed ingredient evidence index.

`GET /api/v1/ingredients/{slug}`

Returns evidence posture, summary, studied context, safety context, product-directness notes, an empty products list, and sources. The optional `last_reviewed_at` field reflects an individual review. A missing ingredient returns HTTP 404 when the catalog is available.

## OpenAPI

`GET /openapi.json`

The OpenAPI 3.1 contract is intended for developers and future tool/MCP integration.

## Interpretation rules

1. Ingredient-level evidence is not automatically finished-product evidence.
2. Manufacturer pages establish formulation facts only; they do not establish efficacy.
3. Products marked Under Review do not have a finalized finished-product evidence grade.
4. A missing complete ingredient panel is represented explicitly rather than inferred from marketing copy.

## CORS and caching

The API allows cross-origin read access for GET/HEAD requests and uses short public caching for successful reads.

If the ingredient catalog cannot load, the API uses its last good copy when available. Without one, the API index, search, ingredient list and ingredient detail return HTTP 503. Wait for the number of seconds in `Retry-After` before retrying. Both HTTP 400 and HTTP 503 responses use `Cache-Control: no-store`.

## Plugin preparation

See `plugin/TOOL_DESIGN.md` for the proposed MCP tool surface.

## Deployment status

Deployment health checks verify the API index, search, ingredient, product, and OpenAPI endpoints after each relevant production deploy.


## Structured review-level evidence

Ingredient-detail responses may include a `review_evidence` array. Each entry represents a verified higher-level human evidence source and includes:

- PMID and source URL
- study/review type
- population or review scope
- evidence scope/outcome
- main finding
- important limitations
- evidence directness
- verification date

A pooled or statistically significant finding must not be interpreted as a finished-product efficacy claim. Review-level summaries also must not be used to infer an exact dose, formulation, duration, or comparator unless that detail is explicitly supplied.
