import { useState } from "react";
import { BookOpen, FolderOpen, RefreshCw } from "lucide-react";
import type { Paper } from "../../lib/types.ts";
import { connect, disconnect, folderLink, readLink, sync, useSyncStatus, useZoteroAccount } from "../../lib/zotero/index.ts";
import { confirmDanger, ErrorText, Field } from "../../components/ui.tsx";

const KEY_PAGE = "https://www.zotero.org/settings/keys/new?name=Dashboard&library_access=1&notes_access=0&write_access=1";

/** Opens the paper in the Zotero app. Nothing is shown for papers that are not in Zotero. */
export function ReadButton({ paper, primary = false }: { paper: Paper; primary?: boolean }) {
  const link = readLink(paper);
  if (!link) return null;
  const title = paper.zotero_pdf_key ? "Open the PDF in Zotero" : "No PDF yet. Opens the paper in Zotero, where you can right-click it and choose Find Available PDF.";
  return <a className={`button read-button ${primary ? "primary" : "small"}`} href={link} title={title}><BookOpen size={14} /> {paper.zotero_pdf_key ? "Read" : "In Zotero"}</a>;
}

export function FolderLink({ zoteroKey }: { zoteroKey?: string | null }) {
  if (!zoteroKey) return null;
  return <a className="button" href={folderLink(zoteroKey)} title="Show this folder in Zotero"><FolderOpen size={14} /> Open in Zotero</a>;
}

/** Sync now, with the time of the last one. Hidden until Zotero is connected. */
export function SyncButton() {
  const { account } = useZoteroAccount();
  const { running, error, finishedAt } = useSyncStatus();
  if (!account) return null;
  const title = error || (finishedAt ? `In step with Zotero since ${finishedAt.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : "Sync with Zotero");
  return (
    <button className={error ? "sync-error" : ""} disabled={running} title={title} onClick={() => void sync(true)}>
      <RefreshCw size={14} className={running ? "spin" : ""} /> {running ? "Syncing…" : "Sync"}
    </button>
  );
}

/** Why the last sync did not finish, if it did not. */
export function SyncProblem() {
  const { error, running } = useSyncStatus();
  return error && !running ? <p className="error" role="status">Zotero: {error}</p> : null;
}

export function ZoteroSettings() {
  const { account } = useZoteroAccount();
  const { running, result } = useSyncStatus();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card pad" id="zotero">
      <h2 className="section-title">Zotero</h2>
      {account ? (
        <>
          <p className="small">Connected{account.username && <> as <strong>{account.username}</strong></>}. Every project and personal folder has the same folder in Zotero, with the same papers.</p>
          {result && !running && (
            <p className="small muted" role="status">
              Last sync: {result.addedHere} added here, {result.addedInZotero} added in Zotero, {result.removedHere + result.removedInZotero} taken out of folders.
              {result.loosePdfs > 0 && ` ${result.loosePdfs} PDF${result.loosePdfs > 1 ? "s have" : " has"} no paper details and can’t be listed here. Right-click in Zotero and choose Create Parent Item.`}
            </p>
          )}
          <SyncProblem />
          <div className="row">
            <SyncButton />
            <button disabled={busy || running} onClick={() => confirmDanger("Disconnect Zotero? Papers and folders stay on both sides; they just stop syncing.") && void run(disconnect)}>Disconnect</button>
          </div>
        </>
      ) : (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await connect(key.trim());
              setKey("");
            });
          }}
        >
          <p className="muted small">
            Keeps each project’s papers in a Zotero folder of the same name. In the Zotero app, turn on syncing under Settings → Sync. Then{" "}
            <a href={KEY_PAGE} target="_blank" rel="noreferrer">create a key</a> with <strong>library access</strong> and <strong>write access</strong>, and paste it here.
          </p>
          <Field label="Zotero key">
            <input required type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
          </Field>
          <p className="muted small">The key is stored in your private database and is not part of backups.</p>
          <div className="form-actions"><button className="primary" disabled={busy || !key.trim()}>{busy ? "Connecting…" : "Connect"}</button></div>
        </form>
      )}
      <ErrorText error={error} />
    </div>
  );
}
