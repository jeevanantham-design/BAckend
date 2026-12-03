-- Non-destructive migration for the existing public."Contact" table.
alter table public."Contact"
  add column if not exists company_or_project_type text,
  add column if not exists created_at timestamptz not null default now();

alter table public."Contact" enable row level security;

drop policy if exists "Public contact inserts only" on public."Contact";
create policy "Public contact inserts only"
on public."Contact"
for insert
to anon, authenticated
with check (
  length(trim("Name")) between 2 and 120
  and "Email" ~* '^[^[:space:]@]+@[^[:space:]@]+\\.[^[:space:]@]+$'
  and length(trim(coalesce(company_or_project_type, ''))) between 2 and 200
  and length(trim("Message")) between 10 and 5000
);

