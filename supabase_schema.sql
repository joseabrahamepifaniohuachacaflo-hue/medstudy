-- MedStudy: esquema inicial para Supabase
-- Ejecuta este archivo en Supabase > SQL Editor > New query > Run.
-- Todas las tablas y archivos quedan privados por usuario mediante RLS.

create extension if not exists pgcrypto;

create table if not exists public.study_materials (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  source_type text not null default 'file'
    check (source_type in ('file','text','youtube')),
  storage_path text,
  mime_type text,
  size_bytes bigint,
  text_content text,
  source_url text,
  course text,
  created_at timestamptz not null default now()
);

create table if not exists public.quizzes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  material_id uuid references public.study_materials(id) on delete set null,
  title text not null,
  course text,
  settings jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.quiz_questions (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes(id) on delete cascade,
  position integer not null,
  question_type text not null default 'multiple_choice',
  prompt text not null,
  options jsonb not null default '[]'::jsonb,
  correct_answer jsonb,
  explanation text,
  source_reference text,
  created_at timestamptz not null default now(),
  unique (quiz_id, position)
);

create table if not exists public.quiz_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  quiz_id uuid not null references public.quizzes(id) on delete cascade,
  answers jsonb not null default '{}'::jsonb,
  score numeric(5,2),
  correct_count integer not null default 0,
  total_count integer not null default 0,
  completed_at timestamptz not null default now()
);

create table if not exists public.flashcards (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  material_id uuid references public.study_materials(id) on delete set null,
  front text not null,
  back text not null,
  course text,
  next_review_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.study_materials enable row level security;
alter table public.quizzes enable row level security;
alter table public.quiz_questions enable row level security;
alter table public.quiz_attempts enable row level security;
alter table public.flashcards enable row level security;

drop policy if exists "Users manage own study materials" on public.study_materials;
create policy "Users manage own study materials"
on public.study_materials for all to authenticated
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

drop policy if exists "Users manage own quizzes" on public.quizzes;
create policy "Users manage own quizzes"
on public.quizzes for all to authenticated
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

drop policy if exists "Users manage questions in own quizzes" on public.quiz_questions;
create policy "Users manage questions in own quizzes"
on public.quiz_questions for all to authenticated
using (
  exists (select 1 from public.quizzes q
          where q.id = quiz_id and q.user_id = auth.uid())
)
with check (
  exists (select 1 from public.quizzes q
          where q.id = quiz_id and q.user_id = auth.uid())
);

drop policy if exists "Users manage own attempts" on public.quiz_attempts;
create policy "Users manage own attempts"
on public.quiz_attempts for all to authenticated
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

drop policy if exists "Users manage own flashcards" on public.flashcards;
create policy "Users manage own flashcards"
on public.flashcards for all to authenticated
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

-- Private bucket for PDFs, slides and notes.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'medical-materials',
  'medical-materials',
  false,
  20971520,
  array[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/plain',
    'text/markdown',
    'text/csv',
    'text/tab-separated-values',
    'text/html',
    'application/json',
    'application/xml',
    'application/rtf',
    'text/rtf',
    'application/vnd.oasis.opendocument.text',
    'application/vnd.oasis.opendocument.presentation',
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'application/octet-stream'
  ]
)
on conflict (id) do update set
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists "Users access own medical files" on storage.objects;
create policy "Users access own medical files"
on storage.objects for all to authenticated
using (
  bucket_id = 'medical-materials'
  and (storage.foldername(name))[1] = auth.uid()::text
)
with check (
  bucket_id = 'medical-materials'
  and (storage.foldername(name))[1] = auth.uid()::text
);
