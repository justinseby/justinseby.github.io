-- Personal paper folders and the Zotero link. Run after 008. Safe to re-run.
-- Every project and every paper folder is mirrored as one Zotero collection.

-- ── Personal folders (projects already have project_papers) ─────────────────

create table if not exists public.paper_folders (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name        text not null check (length(trim(name)) > 0),
  zotero_key  text,                     -- key of the matching Zotero collection
  zotero_name text,                     -- name both sides had at the last sync
  created_at  timestamptz not null default now()
);
create unique index if not exists paper_folders_zotero_uq on public.paper_folders (user_id, zotero_key) where zotero_key is not null;
select private.secure_table('public.paper_folders');

create table if not exists public.folder_papers (
  folder_id uuid not null references public.paper_folders(id) on delete cascade,
  paper_id  uuid not null references public.papers(id) on delete cascade,
  user_id   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  added_at  timestamptz not null default now(),
  primary key (folder_id, paper_id)
);
create index if not exists folder_papers_paper_idx on public.folder_papers (paper_id);
select private.secure_table('public.folder_papers');

-- ── Zotero keys on existing records ─────────────────────────────────────────

alter table public.projects add column if not exists zotero_key text;
alter table public.projects add column if not exists zotero_name text;
alter table public.papers   add column if not exists zotero_key text;      -- the item
alter table public.papers   add column if not exists zotero_pdf_key text;  -- its PDF attachment
create unique index if not exists projects_zotero_uq on public.projects (user_id, zotero_key) where zotero_key is not null;
create unique index if not exists papers_zotero_uq   on public.papers   (user_id, zotero_key) where zotero_key is not null;

-- ── The connection (one row). Holds a secret, so it is left out of backups. ──

create table if not exists public.zotero_account (
  user_id         uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  api_key         text not null,
  zotero_user_id  bigint not null,
  username        text not null default '',
  library_version bigint,               -- Zotero library version at the last complete sync
  synced_at       timestamptz
);
select private.secure_table('public.zotero_account');

-- What both sides agreed on at the last sync. Comparing against it tells "added here" apart
-- from "removed there". paper_id turns null when the paper is deleted in the dashboard.
create table if not exists public.zotero_links (
  user_id        uuid not null default auth.uid() references auth.users(id) on delete cascade,
  collection_key text not null,
  item_key       text not null,
  paper_id       uuid references public.papers(id) on delete set null,
  primary key (user_id, collection_key, item_key)
);
create index if not exists zotero_links_paper_idx on public.zotero_links (paper_id);
select private.secure_table('public.zotero_links');
