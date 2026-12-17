// A small in-memory Zotero server: the parts of the Web API the sync uses, with library and
// object versions, patch semantics and per-object failures.
import { ZoteroApi } from "../src/lib/zotero/api.ts";

export class FakeZotero {
  version = 1;
  seq = 0;
  collections = new Map<string, any>();
  items = new Map<string, any>();
  log: string[] = [];
  /** Runs before each request, to change things halfway through a sync. */
  before: (path: string) => void = () => {};

  key = () => `KEY${String(++this.seq).padStart(5, "0")}`;
  addCollection(name: string, parent: string | false = false) {
    const key = this.key();
    this.collections.set(key, { key, version: ++this.version, data: { key, name, parentCollection: parent } });
    return key;
  }
  addItem(data: Record<string, unknown>, collections: string[] = []) {
    const key = this.key();
    this.items.set(key, { key, version: ++this.version, data: { itemType: "journalArticle", creators: [], ...data, collections } });
    return key;
  }
  edit(key: string, data: Record<string, unknown>) {
    const o = this.items.get(key) ?? this.collections.get(key);
    o.version = ++this.version;
    Object.assign(o.data, data);
  }
  titles(collection: string) {
    return [...this.items.values()].filter((i) => i.data.collections?.includes(collection) && !i.data.deleted).map((i) => i.data.title).sort();
  }

  fetch = async (input: any, init: any = {}): Promise<Response> => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/users\/\d+/, "");
    this.log.push(`${init.method ?? "GET"} ${path}`);
    this.before(path);
    const reply = (body: unknown, total = 0, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Last-Modified-Version": String(this.version), "Total-Results": String(total) } });
    if (path === "/keys/current") return reply({ userID: 7, username: "tester", access: { user: { library: true, write: init.headers["Zotero-API-Key"] !== "readonly" } } });

    if (init.method === "POST") {
      const kind = path === "/items" ? this.items : this.collections;
      const out: any = { successful: {}, success: {}, unchanged: {}, failed: {} };
      const version = ++this.version;
      (JSON.parse(init.body) as any[]).forEach(({ key, version: seen, ...data }, i) => {
        const old = key && kind.get(key);
        if (old && old.version !== seen) return (out.failed[i] = { key, code: 412, message: "changed since" });
        const k = key ?? this.key();
        const o = { key: k, version, data: { ...old?.data, ...data } };
        kind.set(k, o);
        out.successful[i] = o;
        out.success[i] = k;
      });
      return reply(out);
    }

    const live = [...this.items.values()].filter((i) => !i.data.deleted);
    let rows: any[];
    const inCollection = path.match(/^\/collections\/(\w+)\/items$/);
    if (path === "/collections") rows = [...this.collections.values()];
    else if (inCollection) {
      const top = live.filter((i) => i.data.collections?.includes(inCollection[1]));
      rows = [...top, ...live.filter((i) => top.some((t) => t.key === i.data.parentItem))];
    } else if (path === "/items/top") {
      const words = url.searchParams.get("q")!.toLowerCase().split(" ");
      rows = live.filter((i) => !i.data.parentItem && words.every((w) => String(i.data.title).toLowerCase().includes(w)));
    } else rows = live.filter((i) => url.searchParams.get("itemKey")!.split(",").includes(i.key));
    const start = Number(url.searchParams.get("start") ?? 0);
    return reply(structuredClone(rows.slice(start, start + Number(url.searchParams.get("limit")))), rows.length);
  };

  api = () => new ZoteroApi("k", 7, this.fetch as typeof fetch);
}
