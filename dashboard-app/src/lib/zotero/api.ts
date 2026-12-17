// Minimal client for the Zotero Web API v3 (https://www.zotero.org/support/dev/web_api/v3).
// Runs in the browser; the API key is only ever sent to api.zotero.org.

const BASE = "https://api.zotero.org";
const PAGE = 100; // most objects per read
const BATCH = 50; // most objects per write

export interface ZCollection {
  key: string;
  version: number;
  name: string;
  parent: string | null;
}

export interface ZItem {
  key: string;
  version: number;
  data: Record<string, any>;
}

/** Outcome of one object in a batch write. */
export interface WriteResult {
  key: string | null;
  error: string | null;
}

/** The library was edited while we were reading it, so what we have may be inconsistent. */
export class LibraryChanged extends Error {
  constructor() {
    super("Zotero was being changed at the same time. Try again in a moment.");
  }
}

export interface KeyInfo {
  userId: number;
  username: string;
  canWrite: boolean;
}

const sleep = (s: number) => new Promise((r) => setTimeout(r, s * 1000));
const chunks = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, (i + 1) * n));

export class ZoteroApi {
  private waitUntil = 0;
  private key: string;
  private userId: number;
  private fetcher: typeof fetch;

  constructor(key: string, userId: number, fetcher: typeof fetch = (...a) => fetch(...a)) {
    this.key = key;
    this.userId = userId;
    this.fetcher = fetcher;
  }

  static async checkKey(key: string, fetcher?: typeof fetch): Promise<KeyInfo> {
    const res = await new ZoteroApi(key, 0, fetcher).request("/keys/current");
    const k = await res.json();
    return { userId: k.userID, username: k.username ?? "", canWrite: !!k.access?.user?.library && !!k.access?.user?.write };
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const pause = this.waitUntil - Date.now();
      if (pause > 0) await sleep(pause / 1000);
      let res: Response;
      try {
        res = await this.fetcher(BASE + path, { ...init, cache: "no-store", headers: { "Zotero-API-Version": "3", "Zotero-API-Key": this.key, ...init.headers } });
      } catch {
        throw new Error("Could not reach Zotero. Check your internet connection.");
      }
      const backoff = Number(res.headers.get("Backoff") ?? 0);
      if (backoff) this.waitUntil = Date.now() + Math.min(backoff, 60) * 1000;
      if ((res.status === 429 || res.status === 503) && attempt < 3) {
        await sleep(Math.min(Number(res.headers.get("Retry-After")) || 2 ** attempt, 60));
        continue;
      }
      if (res.ok) return res;
      if (res.status === 403) throw new Error("Zotero refused the key. Check that it still exists and has write access.");
      if (res.status === 412) throw new LibraryChanged();
      throw new Error(`Zotero answered with an error (${res.status}).`);
    }
  }

  private lib(path: string) {
    return `/users/${this.userId}${path}`;
  }

  /** All pages of a listing. Throws if the library changes halfway, or differs from `version`. */
  private async all(path: string, version?: number): Promise<{ rows: any[]; version: number }> {
    const rows: any[] = [];
    for (;;) {
      const res = await this.request(this.lib(`${path}${path.includes("?") ? "&" : "?"}limit=${PAGE}&start=${rows.length}`));
      const v = Number(res.headers.get("Last-Modified-Version"));
      if (version !== undefined && v !== version) throw new LibraryChanged();
      version = v;
      const page = await res.json();
      rows.push(...page);
      if (!page.length || rows.length >= Number(res.headers.get("Total-Results"))) return { rows, version };
    }
  }

  async collections(): Promise<{ collections: ZCollection[]; version: number }> {
    const { rows, version } = await this.all("/collections");
    const collections = rows
      .filter((c) => !c.data.deleted)
      .map((c) => ({ key: c.key, version: c.version, name: c.data.name, parent: c.data.parentCollection || null }));
    return { collections, version };
  }

  /** Everything in a collection, papers and their attachments together. */
  async collectionItems(key: string, version?: number): Promise<{ items: ZItem[]; version: number }> {
    const r = await this.all(`/collections/${key}/items?itemType=-annotation`, version);
    return { items: r.rows, version: r.version };
  }

  async itemsByKey(keys: string[]): Promise<ZItem[]> {
    const out: ZItem[] = [];
    for (const part of chunks(keys, BATCH)) out.push(...(await this.all(`/items?itemKey=${part.join(",")}`)).rows);
    return out.filter((i) => !i.data.deleted);
  }

  async searchTop(words: string): Promise<ZItem[]> {
    const res = await this.request(this.lib(`/items/top?q=${encodeURIComponent(words)}&qmode=titleCreatorYear&limit=25`));
    return res.json();
  }

  /** Create or change objects. Those with a key and version are patched: other fields stay as they are. */
  async write(kind: "collections" | "items", objects: object[]): Promise<WriteResult[]> {
    const out: WriteResult[] = [];
    for (const part of chunks(objects, BATCH)) {
      const res = await this.request(this.lib(`/${kind}`), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(part) });
      const body = await res.json();
      part.forEach((_, i) => {
        const failed = body.failed?.[i];
        out.push(failed ? { key: null, error: failed.message ?? `error ${failed.code}` } : { key: body.successful?.[i]?.key ?? body.success?.[i] ?? body.unchanged?.[i] ?? null, error: null });
      });
    }
    return out;
  }
}
