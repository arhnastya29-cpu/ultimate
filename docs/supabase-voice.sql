-- Запись разговоров: две таблицы в том же проекте Supabase, что и синхронизация (таблица vaults).
-- Выполнить один раз в Supabase → SQL Editor. Содержимое зашифровано паролем синхронизации, ключ в облако не попадает.
create table if not exists voice_chunks (
  id text primary key,                 -- "<session_id>-<seq>"
  vault_id text not null,
  session_id text not null,
  seq int not null,                    -- с 0, без пропусков; последний кусок kind = 'stop'
  kind text not null default 'audio',  -- 'audio' | 'stop'
  mime text,
  seconds real,
  blob text,                           -- зашифрованный звук: "p1.<iv>.<ciphertext>"
  created_at timestamptz default now()
);
create index if not exists voice_chunks_session on voice_chunks (session_id, seq);
create index if not exists voice_chunks_vault_created on voice_chunks (vault_id, created_at);   -- воркер читает очередь по полке в порядке поступления
alter table voice_chunks enable row level security;
drop policy if exists voice_chunks_all on voice_chunks;
create policy voice_chunks_all on voice_chunks for all to anon using (true) with check (true);

create table if not exists voice_sessions (
  id text primary key,                 -- = session_id
  vault_id text not null,
  blob text,                           -- зашифрованный JSON статуса (расшифровка, пункты, итог)
  updated_at timestamptz default now()
);
alter table voice_sessions enable row level security;
drop policy if exists voice_sessions_all on voice_sessions;
create policy voice_sessions_all on voice_sessions for all to anon using (true) with check (true);
