-- V23 (11/12/2026) : fenêtre « Fiches de paie », séparée de la fenêtre Administratif.
-- À coller une fois dans Supabase > SQL Editor, puis Run. Rejouable sans risque. Prérequis : V22.
--
-- Rien d'autre ne change dans la base : le droit « paie » (Aucun / Voir / Modifier) se range dans comptes.droits comme les
-- autres fenêtres, et public.droit('paie') le lit déjà. Ce fichier ouvre seulement l'historique de la fenêtre Fiches de paie
-- (type paiejournal, écrit par la fonction administratif) aux comptes qui ont ce droit, et à eux seuls.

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
    when t = 'paiejournal' then 'paie' -- V23 : historique de la fenêtre Fiches de paie
    else null end;
  if proprio is null then return false; end if;
  if ecrire then
    if t = 'chantier' then return public.droit('dash') = 2 or public.droit('plan') = 2; end if;
    if t = 'excel_ecrire' then return public.droit('res') = 2 or public.droit('plan') = 2; end if; -- congés posés depuis le planning
    if t in ('admjournal', 'paiejournal') then return false; end if; -- écrits seulement par la fonction
    return public.droit(proprio) = 2;
  end if;
  lecteurs := case
    when t in ('chantier', 'client') then array['dash', 'plan', 'res', 'cli']
    when t in ('aff', 'absence') then array['dash', 'plan', 'res']
    when t in ('personne', 'vehicule', 'materiel', 'excel_meta', 'excel_etat') then array['plan', 'res']
    else array[proprio] end;
  return exists (select 1 from unnest(lecteurs) x where public.droit(x) >= 1);
end $$;

-- Contrôle : select public.gestion_peut('paiejournal', 'x', false);  -- true pour Djalil, false pour un compte sans droit « paie »
-- Fin. Le message attendu est « Success. No rows returned ».
