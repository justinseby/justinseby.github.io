import { beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { ZoteroApi } from "../src/lib/zotero/api.ts";
import { fromZotero, samePaper, toCreator, toZotero, type PaperFields } from "../src/lib/zotero/convert.ts";
import { syncZotero, type LinkRow, type Membership, type SyncFolder, type SyncPaper, type SyncStore } from "../src/lib/zotero/sync.ts";
import { FakeZotero } from "./fake-zotero.ts";

const fields = (title: string, more: Partial<PaperFields> = {}): PaperFields => ({ title, authors: [], year: null, publication: null, abstract: null, doi: null, arxiv_id: null, pmid: null, url: null, ...more });

/** The dashboard side in memory, with the same rules as the tables. */
class Dashboard implements SyncStore {
  folders: SyncFolder[] = [];
  papers: SyncPaper[] = [];
  members: Membership[] = [];
  links: LinkRow[] = [];
  version: number | null = null;
  seq = 0;
  failOn = "";

  folder(name: string, kind: SyncFolder["kind"] = "project", archived = false) {
    const f: SyncFolder = { kind, id: `f${++this.seq}`, name, zotero_key: null, zotero_name: null, archived };
    this.folders.push(f);
    return f;
  }
  paper(title: string, folders: SyncFolder[] = [], more: Partial<PaperFields> = {}) {
    const p: SyncPaper = { id: `p${++this.seq}`, ...fields(title, more), zotero_key: null, zotero_pdf_key: null };
    this.papers.push(p);
    for (const f of folders) this.members.push({ folder_id: f.id, paper_id: p.id });
    return p;
  }
  take(f: SyncFolder, p: SyncPaper) {
    this.members = this.members.filter((m) => m.folder_id !== f.id || m.paper_id !== p.id);
  }
  deletePaper(p: SyncPaper) {
    this.papers = this.papers.filter((x) => x.id !== p.id);
    this.members = this.members.filter((m) => m.paper_id !== p.id);
    this.links = this.links.map((l) => (l.paper_id === p.id ? { ...l, paper_id: null } : l));
  }
  titles(f: SyncFolder) {
    return this.members.filter((m) => m.folder_id === f.id).map((m) => this.papers.find((p) => p.id === m.paper_id)!.title).sort();
  }
  get(id: string) {
    return this.papers.find((p) => p.id === id)!;
  }

  private step(name: string) {
    if (this.failOn === name) throw new Error(`stopped at ${name}`);
  }
  async load() {
    return structuredClone({ folders: this.folders, papers: this.papers, members: this.members, links: this.links });
  }
  async invalidate() {
    this.version = null;
  }
  async updateFolder(f: SyncFolder, patch: object) {
    Object.assign(this.folders.find((x) => x.id === f.id)!, patch);
  }
  async updatePaper(id: string, patch: object) {
    this.step("updatePaper");
    Object.assign(this.get(id), patch);
  }
  async addPaper(values: any) {
    const p = { id: `p${++this.seq}`, ...values };
    for (const k of ["doi", "arxiv_id", "pmid", "zotero_key"]) assert.ok(!p[k] || !this.papers.some((x: any) => x[k] === p[k]), `duplicate ${k}`);
    this.papers.push(p);
    return structuredClone(p);
  }
  async addMember(f: SyncFolder, paper_id: string) {
    this.step("addMember");
    this.members.push({ folder_id: f.id, paper_id });
  }
  async removeMember(f: SyncFolder, paper_id: string) {
    this.take(f, this.get(paper_id));
  }
  async saveLinks(rows: LinkRow[]) {
    this.step("saveLinks");
    for (const r of rows) {
      this.links = this.links.filter((l) => l.collection_key !== r.collection_key || l.item_key !== r.item_key);
      this.links.push({ ...r });
    }
  }
  async dropLinks(c: string, items?: string[]) {
    this.links = this.links.filter((l) => l.collection_key !== c || (items && !items.includes(l.item_key)));
  }
}

let z: FakeZotero;
let d: Dashboard;
const sync = async (confirmRemovals = (_n: number) => true) => {
  const r = await syncZotero({ api: z.api(), store: d, lastVersion: d.version, confirmRemovals });
  d.version = r.version;
  return r;
};
const col = (f: SyncFolder) => d.folders.find((x) => x.id === f.id)!.zotero_key!;
/** Both sides show the same papers, and another sync has nothing left to do. */
async function settled(f: SyncFolder, titles: string[]) {
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(d.titles(f), titles, "dashboard");
    assert.deepEqual(z.titles(col(f)), titles, "Zotero");
    const r = await sync();
    assert.deepEqual([r.addedHere, r.addedInZotero, r.removedHere, r.removedInZotero, r.failed], [0, 0, 0, 0, 0]);
  }
}

beforeEach(() => {
  z = new FakeZotero();
  d = new Dashboard();
});

describe("folders", () => {
  test("projects and personal folders are created once, archived projects are not", async () => {
    const a = d.folder("Thesis");
    const b = d.folder("To discuss", "folder");
    d.folder("Old", "project", true);
    await sync();
    await sync();
    assert.deepEqual([...z.collections.values()].map((c) => c.data.name), ["Thesis", "To discuss"]);
    assert.ok(col(a) && col(b));
  });

  test("an existing Zotero folder with the same name is used, others are only listed", async () => {
    const k = z.addCollection("thesis");
    const other = z.addCollection("Hobby");
    z.addCollection("Boats", other);
    z.addItem({ title: "Already there" }, [k]);
    const f = d.folder("Thesis");
    const r = await sync();
    assert.equal(col(f), k);
    assert.deepEqual(r.onlyInZotero.map((c) => c.path), ["Hobby", "Hobby / Boats"]);
    await settled(d.folders[0], ["Already there"]);
  });

  test("renaming works from both sides", async () => {
    const f = d.folder("Thesis");
    await sync();
    d.folders[0].name = "PhD thesis";
    await sync();
    assert.equal(z.collections.get(col(f)).data.name, "PhD thesis");
    z.edit(col(f), { name: "Dissertation" });
    await sync();
    assert.equal(d.folders[0].name, "Dissertation");
  });

  test("a folder deleted in Zotero is made again and no paper is lost", async () => {
    const f = d.folder("Thesis");
    d.paper("One", [f]);
    await sync();
    const old = col(f);
    z.collections.delete(old);
    for (const i of z.items.values()) i.data.collections = [];
    z.version++;
    await sync();
    assert.notEqual(col(f), old);
    assert.equal(z.items.size, 1);
    await settled(f, ["One"]);
  });

  test("a folder deleted here and shown again does not lose its papers", async () => {
    const f = d.folder("Reading", "folder");
    d.paper("One", [f]);
    await sync();
    const key = col(f);
    d.folders = [];
    d.members = [];
    await sync();
    const again = d.folder("Reading", "folder");
    Object.assign(again, { zotero_key: key, zotero_name: "Reading" });
    await d.invalidate();
    await sync();
    await settled(again, ["One"]);
  });
});

describe("papers", () => {
  test("added on either side, they appear on the other", async () => {
    const f = d.folder("Thesis");
    d.paper("From here", [f], { doi: "10.1/a", authors: ["Ada Lovelace"] });
    await sync();
    z.addItem({ title: "From Zotero", DOI: "10.1/B", date: "2024-03-01" }, [col(f)]);
    await sync();
    await settled(f, ["From Zotero", "From here"]);
    assert.equal(d.papers.find((p) => p.title === "From Zotero")!.doi, "10.1/b");
  });

  test("removed on either side, they leave the folder but are not deleted", async () => {
    const f = d.folder("Thesis");
    const a = d.paper("A", [f]);
    d.paper("B", [f]);
    d.paper("C", [f]);
    await sync();
    await sync();
    d.take(f, a);
    await sync();
    const b = [...z.items.values()].find((i) => i.data.title === "B");
    z.edit(b.key, { collections: [] });
    await sync();
    await settled(f, ["C"]);
    assert.equal(z.items.size, 3);
    assert.equal(d.papers.length, 3);
  });

  test("other Zotero folders of a paper are left alone", async () => {
    const f = d.folder("Thesis");
    const own = z.addCollection("Own system");
    z.addItem({ title: "Shared", DOI: "10.1/s", tags: [{ tag: "x" }] }, [own]);
    const p = d.paper("Shared", [f], { doi: "10.1/s" });
    await sync();
    assert.equal(z.items.size, 1, "no second copy");
    assert.deepEqual(z.titles(own), ["Shared"]);
    await settled(f, ["Shared"]);
    d.take(f, p);
    await sync();
    assert.deepEqual(z.titles(own), ["Shared"]);
    assert.deepEqual([...z.items.values()][0].data.tags, [{ tag: "x" }]);
  });

  test("one paper in two folders is one Zotero item", async () => {
    const f = d.folder("One");
    const g = d.folder("Two", "folder");
    d.paper("Both", [f, g]);
    await sync();
    assert.equal(z.items.size, 1);
    await settled(f, ["Both"]);
    await settled(g, ["Both"]);
  });

  test("a paper deleted here leaves the Zotero folder and does not come back", async () => {
    const f = d.folder("Thesis");
    const p = d.paper("Gone", [f]);
    await sync();
    await sync();
    d.deletePaper(p);
    await sync();
    await settled(f, []);
    assert.equal(z.items.size, 1);
    assert.equal(d.papers.length, 0);
  });

  test("duplicates in Zotero are one paper here, and leave together", async () => {
    const k = z.addCollection("Thesis");
    z.addItem({ title: "Twin", DOI: "10.1/t" }, [k]);
    z.addItem({ title: "Twin", DOI: "10.1/T" }, [k]);
    const f = d.folder("Thesis");
    await sync();
    assert.equal(d.papers.length, 1);
    const again = await sync();
    assert.equal(again.removedInZotero, 0);
    d.take(f, d.papers[0]);
    await sync();
    await sync();
    assert.deepEqual(z.titles(k), []);
    assert.deepEqual(d.titles(f), []);
  });

  test("the PDF is picked up when it appears, and loose PDFs are counted", async () => {
    const f = d.folder("Thesis");
    const p = d.paper("Readable", [f]);
    await sync();
    const item = d.get(p.id).zotero_key!;
    const pdf = z.addItem({ itemType: "attachment", contentType: "application/pdf", parentItem: item, title: "PDF" });
    z.addItem({ itemType: "attachment", contentType: "application/pdf", title: "scan.pdf" }, [col(f)]);
    const r = await sync();
    assert.equal(d.get(p.id).zotero_pdf_key, pdf);
    assert.equal(r.loosePdfs, 1);
    assert.deepEqual(d.titles(f), ["Readable"]);
  });

  test("an item in the Zotero bin is added anew when the paper is put in a folder", async () => {
    const f = d.folder("Thesis");
    const g = d.folder("Second");
    const p = d.paper("Binned", [f]);
    await sync();
    z.edit(d.get(p.id).zotero_key!, { deleted: 1 });
    await sync();
    assert.deepEqual(d.titles(f), []);
    d.members.push({ folder_id: g.id, paper_id: p.id });
    await sync();
    await settled(g, ["Binned"]);
  });

  test("more papers than fit in one request", async () => {
    const f = d.folder("Big");
    for (let i = 0; i < 130; i++) d.paper(`Paper number ${i}`, [f], { doi: `10.1/${i}` });
    await sync();
    const k = col(f);
    for (let i = 0; i < 130; i++) z.addItem({ title: `Other number ${i}`, DOI: `10.2/${i}` }, [k]);
    await sync();
    assert.equal(d.titles(f).length, 260);
    assert.equal(z.titles(k).length, 260);
  });
});

describe("safety", () => {
  test("nothing is read again when Zotero did not change", async () => {
    const f = d.folder("Thesis");
    d.paper("One", [f]);
    await sync();
    await sync();
    z.log = [];
    await sync();
    assert.deepEqual(z.log, ["GET /collections"]);
  });

  test("large removals are not carried out without asking", async () => {
    const f = d.folder("Thesis");
    for (let i = 0; i < 12; i++) d.paper(`Paper ${i}`, [f]);
    await sync();
    await sync();
    d.members = [];
    await assert.rejects(sync(() => false), /12 papers/);
    assert.equal(z.titles(col(f)).length, 12);
    await sync();
    assert.equal(z.titles(col(f)).length, 0);
  });

  test("a sync that stops at any point is completed by the next one", async () => {
    for (const step of ["updatePaper", "addMember", "saveLinks"]) {
      z = new FakeZotero();
      d = new Dashboard();
      const k = z.addCollection("Thesis");
      z.addItem({ title: "Theirs", DOI: "10.1/x" }, [k]);
      const f = d.folder("Thesis");
      d.paper("Mine", [f], { doi: "10.1/y" });
      d.failOn = step;
      await assert.rejects(sync(), /stopped/);
      d.failOn = "";
      await sync();
      assert.equal(z.items.size, 2, step);
      await settled(f, ["Mine", "Theirs"]);
    }
  });

  test("stopping right after matching a folder does not make its papers look removed", async () => {
    const f = d.folder("First");
    await sync();
    await sync();
    const k = z.addCollection("Thesis");
    z.addItem({ title: "Theirs" }, [k]);
    await sync();
    const g = d.folder("Thesis");
    d.failOn = "addMember";
    await assert.rejects(sync(), /stopped/);
    d.failOn = "";
    await sync();
    await settled(g, ["Theirs"]);
    await settled(f, []);
  });

  test("a change made in Zotero while reading stops the sync", async () => {
    const f = d.folder("Thesis");
    await sync();
    z.addItem({ title: "One" }, [col(f)]);
    z.before = (p) => p.endsWith("/items") && z.version++;
    await assert.rejects(sync(), /being changed/);
    z.before = () => {};
    await sync();
    await settled(f, ["One"]);
  });

  test("a change made in Zotero while writing is kept and the rest is tried again", async () => {
    const f = d.folder("Thesis");
    const g = d.folder("Second");
    const p = d.paper("One", [f]);
    await sync();
    await sync();
    d.members.push({ folder_id: g.id, paper_id: p.id });
    const item = d.get(p.id).zotero_key!;
    let posts = 0;
    z.before = (path) => {
      if (path === "/items" && ++posts === 2) z.edit(item, { title: "One, corrected" });
    };
    const r = await sync();
    assert.equal(r.failed, 1);
    z.before = () => {};
    await sync();
    assert.deepEqual(z.titles(col(g)), ["One, corrected"]);
  });
});

describe("conversion", () => {
  const item = (data: object) => ({ key: "K", version: 1, data });

  test("identifiers are read from wherever Zotero keeps them", () => {
    assert.equal(fromZotero(item({ title: "a", DOI: "https://doi.org/10.1000/ABC" })).doi, "10.1000/abc");
    assert.equal(fromZotero(item({ title: "a", extra: "DOI: 10.1/x\nPMID: 123" })).pmid, "123");
    const pre = fromZotero(item({ title: "a", DOI: "10.48550/arXiv.2401.12345", archiveID: "arXiv:2401.12345", repository: "arXiv" }));
    assert.deepEqual([pre.doi, pre.arxiv_id], [null, "2401.12345"]);
    assert.equal(fromZotero(item({ title: "a", url: "http://arxiv.org/abs/2401.12345v2" })).arxiv_id, "2401.12345");
    assert.equal(fromZotero(item({ title: "a", DOI: "10.1038/2401.12345" })).arxiv_id, null);
  });

  test("a paper survives the trip to Zotero and back", () => {
    for (const p of [
      fields("Deep learning", { authors: ["Yann LeCun", "Plato"], year: 2015, publication: "Nature", abstract: "Text", doi: "10.1038/nature14539", pmid: "26017442", url: "https://doi.org/10.1038/nature14539" }),
      fields("A preprint", { authors: ["Ada Lovelace"], year: 2024, publication: "arXiv", arxiv_id: "2401.12345", url: "https://arxiv.org/abs/2401.12345" }),
    ]) assert.deepEqual(fromZotero(item(toZotero(p, []))), p);
  });

  test("author names are split sensibly", () => {
    assert.deepEqual(toCreator("Smith J"), { creatorType: "author", firstName: "J", lastName: "Smith" });
    assert.deepEqual(toCreator("van Rossum, Guido"), { creatorType: "author", firstName: "Guido", lastName: "van Rossum" });
    assert.deepEqual(toCreator("OpenAI"), { creatorType: "author", name: "OpenAI" });
  });

  test("different identifiers mean different papers, short titles are not enough", () => {
    assert.ok(samePaper(fields("X", { doi: "10.1/a" }), fields("Y", { doi: "10.1/a" })));
    assert.ok(!samePaper(fields("Same title of a paper", { doi: "10.1/a" }), fields("Same title of a paper", { doi: "10.1/b" })));
    assert.ok(samePaper(fields("Attention Is All You Need"), fields("Attention is all you need.")));
    assert.ok(!samePaper(fields("Editorial"), fields("Editorial")));
  });
});

test("read-only keys are recognised", async () => {
  assert.equal((await ZoteroApi.checkKey("good", z.fetch as typeof fetch)).canWrite, true);
  assert.equal((await ZoteroApi.checkKey("readonly", z.fetch as typeof fetch)).canWrite, false);
});
