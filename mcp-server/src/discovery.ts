import { norm, search, type Catalog } from "./search";

// Discovery only: wording help for the two search tools. The original matching always
// runs first, and nothing here reaches identities(), claim checks or label comparisons.
// Word lists are explicit. Edit-distance matching would join different plants, such as
// barberry and bearberry.

type SearchRow = ReturnType<typeof search>[number] & {
  requested_form?: string;
  applicability?: string;
};
export type Guide = { title: string; url: string };

const words = (list: string) => list.trim().split(/\s+/);
const wordSet = (list: string) => new Set(words(list));

const spellings: Record<string, string> = {
  glp1: "glp 1",
  glp1s: "glp 1",
  "glp 1s": "glp 1",
  bpc157: "bpc 157",
  tb500: "tb 500",
  ghkcu: "ghk cu",
  semiglutide: "semaglutide",
  semaglutid: "semaglutide",
  wegovi: "wegovy",
  ozempik: "ozempic",
  monjaro: "mounjaro",
  mounjero: "mounjaro",
  tirzepitide: "tirzepatide",
  terzepatide: "tirzepatide",
  retatutride: "retatrutide",
  omega3: "omega 3",
  omega3s: "omega 3",
  "omega 3s": "omega 3",
  vit: "vitamin",
  vitd: "vitamin d",
  vitamind: "vitamin d",
  vitc: "vitamin c",
  vitaminc: "vitamin c",
  "coq 10": "coq10",
  "co q 10": "coq10",
  "coenzyme q 10": "coq10",
  tumeric: "turmeric",
  ashwaganda: "ashwagandha",
  ashwaghanda: "ashwagandha",
  ashwagandah: "ashwagandha",
  creatin: "creatine",
  magnesuim: "magnesium",
  magnisium: "magnesium",
  berberin: "berberine",
  probiotic: "probiotics",
  echinacia: "echinacea",
  glucosomine: "glucosamine",
};

// Other names for a reviewed ingredient.
const names: Record<string, string> = {
  "black cumin": "black seed oil",
  "black seed": "black seed oil",
  "black seeds": "black seed oil",
  nigella: "black seed oil",
  kalonji: "black seed oil",
  "black walnut": "black walnut hull",
  "fish oil": "omega 3",
  "indian ginseng": "ashwagandha",
  "ascorbic acid": "vitamin c",
  ubiquinone: "coq10",
  "prickly pear": "nopal",
};

// Forms with no separately reviewed record: return the parent ingredient and say so.
const relatedForms: Record<string, string> = {
  "magnesium l threonate": "magnesium",
  "magnesium threonate": "magnesium",
  "magnesium malate": "magnesium",
  "magnesium taurate": "magnesium",
  "creatine hcl": "creatine monohydrate",
  "creatine hydrochloride": "creatine monohydrate",
  ubiquinol: "coq10",
};
const formNote =
  "Parent ingredient record. Search did not identify a separately reviewed record for this form; general findings cannot establish a form-specific benefit.";

// These contain a reviewed ingredient's name but are something else.
const differentThings = ["american ginseng", "siberian ginseng", "magnesium stearate"];

// Words from record names that don't identify an ingredient by themselves.
const genericNameWords = wordSet(`
  acid acids alpha arvense asian balm black cactus chain coenzyme extract fatty ficus fish hull
  indica lemon long malate marianum milk minerals monohydrate nigra officinale officinalis oil
  omega oral pear peptides prickly root sativa seed thistle uva vitamin walnut
`);

const topicPhrases: Record<string, string> = {
  "joint pain": "osteoarthritis",
  "joints pain": "osteoarthritis",
  "knee pain": "osteoarthritis",
  "sore joints": "osteoarthritis",
  "achy joints": "osteoarthritis",
  "falling asleep": "sleep",
  "sleep better": "sleep",
  "muscle strength": "strength",
};

const grammar = wordSet(`
  a about actually all am an and any anyone are as at be been before but by can cant could
  d did do does doesn doesnt don dont during ever for from get gets getting give gives has have
  help helps helping how i if in into is isn isnt it its ll m make makes me my of on or our
  people please re really s say says should show so some someone something t take takes taking tell than that the
  their them there these they this to too use used using ve versus vs was we what when where
  which while who why will with would you your cause causes causing
`);
const questionWords = new Set([
  ...grammar,
  ...words(`
    after amount bad benefit benefits best better between boost boosts brand brands buy claim claims
    compare compared context cure cures daily day difference dosage dose doses effect effects effective evidence
    every find good health healthy high improve improves increase increases low l like lower lowers many much natural
    need prevent prevents product products proven reduce reduces relief relieve relieves research
    review reviews safe safely safety science side studied studies study supplement supplements
    support supports time treat treats trial trials true without work working works
  `),
]);
// Too broad to be a topic when they are all that is left of a question.
const notTopics = wordSet("adult adults human humans man men patient patients woman women");

function replacePhrases(tokens: string[], table: Record<string, string>): string[] {
  const out: string[] = [];
  for (let i = 0; i < tokens.length; ) {
    let size = Math.min(4, tokens.length - i);
    while (size > 0 && !Object.hasOwn(table, tokens.slice(i, i + size).join(" "))) size--;
    if (size) out.push(...table[tokens.slice(i, i + size).join(" ")].split(" "));
    else out.push(tokens[i]);
    i += size || 1;
  }
  return out;
}
const tokenize = (query: string) =>
  replacePhrases(norm(query).split(" ").filter(Boolean), spellings);

const sameWord = (a: string, b: string) =>
  a === b ||
  (Math.min(a.length, b.length) > 2 &&
    ([a + "s", a + "es"].includes(b) || [b + "s", b + "es"].includes(a)));

// Records use clinical words where people use everyday ones.
const clinicalWords: Record<string, string[]> = {
  kidney: ["renal"],
  liver: ["hepatic"],
  heart: ["cardiovascular", "cardiac"],
  pregnant: ["pregnancy"],
};

function recordWords(row: Record<string, unknown>): string[] {
  const reviews = Array.isArray(row.review_evidence) ? row.review_evidence.flatMap(Object.values) : [];
  return norm([row.name, row.summary, row.posture, row.studied_context, row.safety, ...reviews].join(" ")).split(" ");
}

function namedIngredient(phrase: string, records: Catalog): SearchRow[] {
  const parts = phrase.split(" ");
  if (Object.hasOwn(relatedForms, phrase))
    return search(relatedForms[phrase], records).slice(0, 1).map(row => ({
      ...row, match_kind: "related_form" as const, requested_form: phrase, applicability: formNote,
    }));
  return search(names[phrase] ?? phrase, records).filter(row =>
    row.match_kind === "related_form" ||
    (row.match_kind === "identity" &&
      (Object.hasOwn(names, phrase) ||
        [norm(row.slug), norm(row.name)].includes(phrase) ||
        parts.some(part => part.length > 2 && !genericNameWords.has(part)))));
}

function searchQuestion(query: string, records: Catalog): SearchRow[] {
  const tokens = replacePhrases(
    tokenize(query),
    Object.fromEntries(differentThings.map(phrase => [phrase, phrase.replaceAll(" ", "_")])),
  );
  const found = new Map<string, SearchRow>();
  const rest: string[] = [];
  for (let i = 0; i < tokens.length; ) {
    let size = Math.min(4, tokens.length - i);
    let rows: SearchRow[] = [];
    for (; size > 0; size--) {
      rows = namedIngredient(tokens.slice(i, i + size).join(" "), records);
      if (rows.length) break;
    }
    for (const row of rows) if (!found.has(row.slug)) found.set(row.slug, row);
    if (!rows.length) {
      // Keep "vitamin a" whole, so the leftover "vitamin" can't match vitamins C and D.
      if (tokens[i] === "vitamin" && /^[a-z]\d*$/.test(tokens[i + 1] ?? "")) {
        rest.push("vitamin_" + tokens[++i]);
      } else rest.push(tokens[i]);
    }
    i += size || 1;
  }
  const topic = rest.filter(word => !questionWords.has(word));

  if (found.size) {
    return [...found.values()].map(row => {
      const nameWords = norm(row.name).split(" ");
      const asked = [...new Set(topic)].filter(word => !nameWords.includes(word));
      const known = recordWords(records[row.slug]);
      const missing = asked.filter(word =>
        !word.split("_").every(part =>
          [part, ...(clinicalWords[part.replace(/s$/, "")] ?? [])].some(option =>
            known.some(other => sameWord(option, other)))));
      const list = (items: string[]) => items.join(", ").replaceAll("_", " ");
      const note = missing.length
        ? `Matched on the ingredient name. This record does not mention: ${list(missing)}. That is a gap in the record, not evidence either way.`
        : asked.length
          ? `Matched on the ingredient name. Read the record for what it says about: ${list(asked)}.`
          : "";
      const applicability = [row.applicability, note].filter(Boolean).join(" ");
      return applicability ? { ...row, applicability } : row;
    });
  }

  const phrase = topic.join(" ").replaceAll("_", " ");
  if (!phrase || topic.every(word => notTopics.has(word))) return [];
  const term = topicPhrases[phrase] ?? phrase;
  return search(term, records)
    .filter(row => row.match_kind === "topic")
    .map(row => ({
      ...row,
      applicability: `Topic match: this record mentions ${term}. A mention is not evidence of a benefit.`,
    }));
}

export function searchIngredients(query: string, records: Catalog): SearchRow[] {
  const direct = search(query, records);
  return direct.length ? direct : searchQuestion(query, records);
}

// Guides use generic drug names, US brand names or both.
const sameSubject = [
  words("semaglutide ozempic wegovy rybelsus"),
  words("tirzepatide zepbound mounjaro"),
  words("orforglipron foundayo"),
  words("loss lose losing"),
  words("gain gaining"),
  words("stopping stop stopped quit quitting"),
  words("pill tablet"),
  words("glycinate bisglycinate"),
];
// Subjects a guide covers that its title and address leave out.
const guideSubjects: Record<string, string> = {
  "/glp-1/muscle-loss": "semaglutide tirzepatide",
  "/glp-1/oral-glp-1": "semaglutide orforglipron",
  "/glp-1/stopping": "semaglutide tirzepatide",
};
// Narrow enough that a guide on the subject is still useful when the rest doesn't match.
const mainSubjects = wordSet(`
  berberine bpc creatine foundayo ghk magnesium mounjaro orforglipron ozempic retatrutide
  rybelsus semaglutide tb tirzepatide wegovy zepbound
`);
const softGuideWords = wordSet(`
  according benefit benefits best better compare compared context dosage dose doses dosing evidence good human like research science studies
  study supplement supplements trial trials work working works
`);

export function searchGuides<G extends Guide>(query: string, guides: G[]): { results: G[]; note?: string } {
  const text = (guide: G) => norm(guide.title + " " + guide.url.split("/").slice(3).join(" ")).split(" ");
  const typed = norm(query).split(" ").filter(Boolean);
  if (!typed.length) return { results: [] };
  const direct = guides.filter(guide => typed.every(word => text(guide).includes(word)));
  if (direct.length) return { results: direct };

  const mentions = (guide: G, word: string) => {
    const known = [...text(guide), ...words(guideSubjects[new URL(guide.url).pathname] ?? "")].filter(Boolean);
    const wanted = sameSubject.find(group => group.some(other => sameWord(word, other))) ?? [word];
    return wanted.some(option => known.some(other => sameWord(option, other)));
  };
  const matching = (needed: string[]) =>
    needed.length ? guides.filter(guide => needed.every(word => mentions(guide, word))) : [];

  // Keep the letter in "vitamin a".
  const content = tokenize(query).filter((word, i, all) => !grammar.has(word) || all[i - 1] === "vitamin");
  const firm = content.filter(word => !softGuideWords.has(word));
  if (!firm.length) return { results: [] };
  for (const needed of [content, firm]) {
    const results = matching(needed);
    if (results.length) return { results };
  }

  const subject = firm.filter(word => mainSubjects.has(word));
  const about = matching(subject);
  if (!about.length) return { results: [] };
  const missing = [...new Set(firm)].filter(word => !about.some(guide => mentions(guide, word)));
  return {
    results: about,
    note: "No guide title matches the whole search. These guides match its main subject only." +
      (missing.length ? ` Their titles do not mention: ${missing.join(", ")}.` : ""),
  };
}
