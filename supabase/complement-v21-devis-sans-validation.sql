-- Complément V21 (02/12/2026) : plus de validation DOMetVIE des lignes du devis.
-- DOMetVIE lit toujours le devis, mais ne peut plus rien y écrire (avant : il pouvait changer le statut d'une ligne).
-- Facultatif : l'appli n'affiche déjà plus les boutons Valider / Refuser. À coller une fois dans Supabase > SQL Editor.
update public.droits set ecrire = false where type = 'devis' and role = 'domevie';
