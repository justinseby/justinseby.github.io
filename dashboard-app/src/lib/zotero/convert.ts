// Translation between Zotero items and dashboard papers, and deciding when two are the same paper.
import type { ZItem } from "./api.ts";

export interface PaperFields {
  title: string;
  authors: string[];
  year: number | null;
  publication: string | null;
  abstract: string | null;
  doi: string | null;
  arxiv_id: string | null;
  pmid: string | null;
  url: string | null;
}

const clean = (s: unknown) => (typeof s === "string" ? s.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim() : "");
/** "Field: value" lines that Zotero keeps in Extra. */
const extra = (data: Record<string, any>, field: string) => String(data.extra ?? "").match(new RegExp(`^${field}:\\s*(.+)$`, "im"))?.[1].trim() ?? "";
const ARXIV_DOI = /^10\.48550\/arxiv\./i;

export const isPaper = (i: ZItem) => !i.data.parentItem && !["attachment", "note", "annotation"].includes(i.data.itemType) && !i.data.deleted && !!clean(i.data.title);
export const isPdf = (i: ZItem) => i.data.itemType === "attachment" && i.data.contentType === "application/pdf" && !i.data.deleted;

export function fromZotero(item: ZItem): PaperFields {
  const d = item.data;
  const rawDoi = (clean(d.DOI) || extra(d, "DOI")).replace(/^https?:\/\/(dx\.)?doi\.org\//i, "").toLowerCase();
  const arxivText = [d.archiveID, rawDoi.match(ARXIV_DOI) && rawDoi, d.url, extra(d, "arXiv")].filter(Boolean).join(" ");
  const arxiv = arxivText.match(/(?:arxiv[:./]\s*(?:org\/(?:abs|pdf)\/)?)(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})/i)?.[1] ?? null;
  const year = Number(String(d.date ?? "").match(/\b(1[6-9]\d\d|2[01]\d\d)\b/)?.[1]) || null;
  const pmid = (clean(d.PMID) || extra(d, "PMID")).match(/^\d+$/)?.[0] ?? null;
  const creators = (d.creators ?? []) as { creatorType: string; firstName?: string; lastName?: string; name?: string }[];
  const authors = creators.filter((c) => c.creatorType === "author");
  return {
    title: clean(d.title),
    authors: (authors.length ? authors : creators).map((c) => c.name || [c.firstName, c.lastName].filter(Boolean).join(" ")).filter(Boolean),
    year,
    publication: clean(d.publicationTitle || d.proceedingsTitle || d.bookTitle || d.repository || d.university || d.publisher || d.websiteTitle) || null,
    abstract: clean(d.abstractNote) || null,
    doi: rawDoi.startsWith("10.") && !ARXIV_DOI.test(rawDoi) ? rawDoi : null,
    arxiv_id: arxiv,
    pmid,
    url: clean(d.url) || (rawDoi.startsWith("10.") ? `https://doi.org/${rawDoi}` : null),
  };
}

/** "Ada Lovelace", "Lovelace, Ada" and PubMed's "Lovelace A" all become first and last name. */
export function toCreator(name: string) {
  const creatorType = "author";
  if (name.includes(",")) {
    const [last, ...first] = name.split(",");
    return { creatorType, firstName: first.join(",").trim(), lastName: last.trim() };
  }
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return { creatorType, name: name.trim() };
  const tail = parts.pop()!;
  return /^\p{Lu}{1,3}$/u.test(tail) ? { creatorType, firstName: tail, lastName: parts.join(" ") } : { creatorType, firstName: parts.join(" "), lastName: tail };
}

export function toZotero(p: PaperFields, collections: string[]) {
  const common = {
    title: p.title,
    creators: p.authors.map(toCreator),
    abstractNote: p.abstract ?? "",
    date: p.year ? String(p.year) : "",
    url: p.url ?? "",
    extra: p.pmid ? `PMID: ${p.pmid}` : "",
    tags: [],
    collections,
    relations: {},
  };
  return p.arxiv_id && !p.doi
    ? { itemType: "preprint", ...common, repository: "arXiv", archiveID: `arXiv:${p.arxiv_id}`, DOI: `10.48550/arXiv.${p.arxiv_id}` }
    : { itemType: "journalArticle", ...common, publicationTitle: p.publication ?? "", DOI: p.doi ?? "" };
}

export const normalTitle = (t: string) => clean(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Same identifier, or the same title when no identifier or year contradicts it. */
export function samePaper(a: PaperFields, b: PaperFields): boolean {
  for (const id of ["doi", "arxiv_id", "pmid"] as const) if (a[id] && a[id] === b[id]) return true;
  for (const id of ["doi", "arxiv_id", "pmid"] as const) if (a[id] && b[id]) return false;
  const title = normalTitle(a.title);
  if (!title || title !== normalTitle(b.title)) return false;
  // Short titles such as "Editorial" are not telling enough without a matching year.
  return a.year && b.year ? a.year === b.year : title.length >= 20;
}
