-- V22 (09/12/2026) : comptes du personnel (mail + mot de passe), droits par fenêtre, fenêtre Administratif, espace salarié.
-- À coller une fois dans Supabase > SQL Editor, puis Run. Rejouable sans risque. Prérequis : V12 (gestion) et V16 (ouvriers).
--
-- Principe de sécurité : c'est la base qui décide, pas l'écran.
--  - Djalil (table admins) a tout, comme avant.
--  - Un compte du personnel (table comptes) a des droits par fenêtre : 1 = voir, 2 = modifier.
--  - Les documents de la fenêtre Administratif restent dans SharePoint ; la fonction « administratif » les lit avec
--    les droits de l'appelant (fonction droit('admin')). Un salarié ne reçoit que les fichiers de SON dossier.

-- 1. Comptes du personnel (créés par Djalil depuis Gestion > Accès et comptes, via la fonction « administratif »)
create table if not exists public.comptes (
  user_id  uuid primary key references auth.users (id) on delete cascade,
  email    text not null unique,
  nom      text not null default '',
  personne text,                                  -- fiche Personnel (P-NNN) : son planning
  dossier  text,                                  -- son dossier de documents dans Administratif (chemin depuis la racine)
  droits   jsonb not null default '{}'::jsonb,    -- {"admin":2,"plan":1,…}
  actif    boolean not null default true,
  cree_le  timestamptz not null default now(),
  maj_le   timestamptz not null default now()
);
alter table public.comptes enable row level security;
drop policy if exists comptes_afer on public.comptes;
create policy comptes_afer on public.comptes for all to authenticated
  using (public.est_afer()) with check (public.est_afer());
drop policy if exists comptes_moi on public.comptes;
create policy comptes_moi on public.comptes for select to authenticated using (user_id = auth.uid());

-- 2. Droit de l'utilisateur connecté sur une fenêtre : 2 pour Djalil, sinon ce qui est coché pour lui (0 si compte désactivé)
create or replace function public.droit(m text) returns int
language sql stable security definer set search_path = public as $$
  select case when public.est_afer() then 2 else coalesce((
    select case when c.droits ->> m in ('1', '2') then (c.droits ->> m)::int else 0 end
      from public.comptes c where c.user_id = auth.uid() and c.actif), 0) end;
$$;
revoke execute on function public.droit(text) from public, anon;
grant execute on function public.droit(text) to authenticated;

-- 3. Qui peut lire / écrire chaque type de fiche de la table gestion (en plus de Djalil, qui a tout).
--    Devis et factures, Comptabilité, Rentabilité et Chantiers SDB restent réservés à Djalil (prix).
create or replace function public.gestion_peut(t text, i text, ecrire boolean) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  proprio text;
  lecteurs text[];
begin
  if public.est_afer() then return true; end if;
  proprio := case
    when t in ('aff', 'envoi_planning', 'lien_ouvrier', 'coupe', 'stock') then 'plan'
    when t = 'reglage' and i = 'planning' then 'plan'
    when t in ('personne', 'absence', 'vehicule', 'materiel', 'entretien', 'carburant', 'depveh', 'depveh_photo',
               'excel_ecrire', 'excel_etat', 'excel_meta', 'excel_demande') then 'res'
    when t in ('client', 'opp') then 'cli'
    when t = 'chantier' then 'dash'
    when t in ('admmeta', 'demande', 'admjournal') then 'admin'
    else null end;
  if proprio is null then return false; end if;
  if ecrire then
    if t = 'chantier' then return public.droit('dash') = 2 or public.droit('plan') = 2; end if;
    if t = 'excel_ecrire' then return public.droit('res') = 2 or public.droit('plan') = 2; end if; -- congés posés depuis le planning
    if t = 'admjournal' then return false; end if; -- écrit seulement par la fonction
    return public.droit(proprio) = 2;
  end if;
  lecteurs := case
    when t in ('chantier', 'client') then array['dash', 'plan', 'res', 'cli']
    when t in ('aff', 'absence') then array['dash', 'plan', 'res']
    when t in ('personne', 'vehicule', 'materiel', 'excel_meta', 'excel_etat') then array['plan', 'res']
    else array[proprio] end;
  return exists (select 1 from unnest(lecteurs) x where public.droit(x) >= 1);
end $$;
revoke execute on function public.gestion_peut(text, text, boolean) from public, anon;
grant execute on function public.gestion_peut(text, text, boolean) to authenticated;

drop policy if exists gestion_droits_lire on public.gestion;
create policy gestion_droits_lire on public.gestion for select to authenticated using (public.gestion_peut(type, id, false));
drop policy if exists gestion_droits_ajouter on public.gestion;
create policy gestion_droits_ajouter on public.gestion for insert to authenticated with check (public.gestion_peut(type, id, true));
drop policy if exists gestion_droits_modifier on public.gestion;
create policy gestion_droits_modifier on public.gestion for update to authenticated
  using (public.gestion_peut(type, id, true)) with check (public.gestion_peut(type, id, true));
drop policy if exists gestion_droits_retirer on public.gestion;
create policy gestion_droits_retirer on public.gestion for delete to authenticated using (public.gestion_peut(type, id, true));

-- 4. Tableau de bord et planning : les chantiers SDB et leur avancement (photos, problèmes, PV), jamais les prix
drop policy if exists chantiers_droits on public.chantiers;
create policy chantiers_droits on public.chantiers for select to authenticated
  using (public.droit('dash') >= 1 or public.droit('plan') >= 1 or public.droit('res') >= 1 or public.droit('cli') >= 1);
drop policy if exists elements_droits on public.elements;
create policy elements_droits on public.elements for select to authenticated
  using (type in ('photo', 'pb', 'pv', 'etat') and (public.droit('dash') >= 1 or public.droit('plan') >= 1));

-- 5. Ce que l'appli demande à l'ouverture : qui suis-je, quels droits
create or replace function public.mon_compte() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'admin', public.est_afer(),
    'email', u.email,
    'nom', coalesce(c.nom, ''),
    'personne', c.personne,
    'dossier', c.dossier,
    'actif', coalesce(c.actif, false),
    'compte', c.user_id is not null,
    'droits', coalesce(c.droits, '{}'::jsonb))
  from auth.users u left join public.comptes c on c.user_id = u.id
  where u.id = auth.uid();
$$;
revoke execute on function public.mon_compte() from public, anon;
grant execute on function public.mon_compte() to authenticated;

-- 6. Espace salarié : son lien ouvrier (créé au besoin), pour réutiliser le planning de ouvrier.html
create or replace function public.mon_espace() returns json
language plpgsql security definer set search_path = public as $$
declare
  c public.comptes;
  rid text;
  l jsonb;
  j text;
begin
  select * into c from public.comptes where user_id = auth.uid();
  if c.user_id is null and not public.est_afer() then raise exception 'Ce compte n''a pas d''espace AFER'; end if;
  if c.user_id is not null and not c.actif then raise exception 'Ce compte est désactivé'; end if;
  if c.personne is null or c.personne = '' then
    return json_build_object('nom', coalesce(c.nom, ''), 'jeton', null, 'planning', false);
  end if;
  rid := 'p:' || c.personne;
  select data into l from public.gestion where type = 'lien_ouvrier' and id = rid;
  if l is null then
    j := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
    insert into public.gestion (type, id, data)
      values ('lien_ouvrier', rid, jsonb_build_object('jeton', j, 'actif', true, 'cree', now(), 'par', 'compte'));
    return json_build_object('nom', c.nom, 'jeton', j, 'planning', true);
  end if;
  if coalesce((l ->> 'actif')::boolean, false) = false then
    return json_build_object('nom', c.nom, 'jeton', null, 'planning', false, 'lien_coupe', true);
  end if;
  return json_build_object('nom', c.nom, 'jeton', l ->> 'jeton', 'planning', true);
end $$;
revoke execute on function public.mon_espace() from public, anon;
grant execute on function public.mon_espace() to authenticated;

-- 7. Demandes du salarié (document, congé, absence) : arrivent dans la fenêtre Administratif
create or replace function public.ma_demande(p_type text, p_texte text, p_du text, p_au text) returns text
language plpgsql security definer set search_path = public as $$
declare
  c public.comptes;
  nid text := 'D' || to_char(now(), 'YYYYMMDDHH24MISS') || substr(md5(random()::text), 1, 4);
begin
  select * into c from public.comptes where user_id = auth.uid() and actif;
  if c.user_id is null then raise exception 'Ce compte n''a pas d''espace AFER'; end if;
  if p_type not in ('document', 'conge', 'absence', 'autre') then raise exception 'Type de demande inconnu'; end if;
  if (select count(*) from public.gestion where type = 'demande' and data ->> 'uid' = auth.uid()::text
        and (data ->> 'at')::timestamptz > now() - interval '1 day') >= 20 then
    raise exception 'Trop de demandes aujourd''hui';
  end if;
  insert into public.gestion (type, id, data) values ('demande', nid, jsonb_build_object(
    'uid', auth.uid()::text, 'email', c.email, 'nom', c.nom, 'personne', c.personne, 'type', p_type,
    'texte', left(coalesce(p_texte, ''), 1000), 'du', nullif(left(coalesce(p_du, ''), 10), ''), 'au', nullif(left(coalesce(p_au, ''), 10), ''),
    'at', now(), 'statut', 'nouvelle'));
  return nid;
end $$;
revoke execute on function public.ma_demande(text, text, text, text) from public, anon;
grant execute on function public.ma_demande(text, text, text, text) to authenticated;

create or replace function public.mes_demandes() returns json
language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_object('id', id, 'type', data ->> 'type', 'texte', data ->> 'texte', 'du', data ->> 'du',
           'au', data ->> 'au', 'at', data ->> 'at', 'statut', data ->> 'statut', 'reponse', data ->> 'reponse') order by data ->> 'at' desc), '[]'::json)
    from (select * from public.gestion where type = 'demande' and data ->> 'uid' = auth.uid()::text
           order by data ->> 'at' desc limit 30) d;
$$;
revoke execute on function public.mes_demandes() from public, anon;
grant execute on function public.mes_demandes() to authenticated;

-- Contrôle : select email, droits, actif from public.comptes;   select public.mon_compte();
-- Fin. Le message attendu est « Success. No rows returned ».
