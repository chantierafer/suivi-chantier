# Mise en place V23 : fenêtre « Fiches de paie », à part de l'Administratif

Fait le 11/12/2026. Deux choses à installer, dans cet ordre, connecté au projet Supabase « chantierafer's Project ».

## 1. La fonction (2 min)

Edge Functions > `administratif` > Code : remplacer tout le code par celui de `supabase/administratif.ts`, puis Deploy.
« Verify JWT » reste désactivé. Aucun nouveau secret : les fiches de paie sont dans le même SharePoint (data - Documents),
dossier « Fiches de paie AFER » (modifiable par le secret facultatif `SP_DOSSIER_PAIE`).

## 2. La base (30 s)

SQL Editor : coller `supabase/complement-v23-fiches-de-paie.sql` > Run. Message attendu : « Success. No rows returned ».
Il ouvre l'historique de la fenêtre Fiches de paie aux seuls comptes qui ont ce droit.

## Ce qui change

- Nouvelle fenêtre **Fiches de paie** (menu Administratif) : SharePoint « Fiches de paie AFER », avec « Salariés actuels »,
  « Anciens salariés » et « Bulletins groupés (plusieurs salariés) ». Rien de cet espace n'apparaît dans la fenêtre
  Administratif : ni liste, ni recherche, ni lien, ni historique.
- **Accès et comptes** : nouvelle colonne « Fiches de paie » (Aucun / Voir / Modifier). Tout le monde est sur « Aucun »,
  sauf les comptes « Tout ».
- **Espace salarié** : chaque salarié voit ses fiches de paie, rangées dans « Fiches de paie AFER › Salariés actuels ›
  <même nom que son dossier de documents> » (ou « Anciens salariés »), et seulement les siennes.
- Dans la fiche d'un compte, donner son dossier de documents crée son dossier de fiches de paie s'il manque. L'appli ne crée
  plus « Fiches de paie / Contrat / Autres documents » dans le dossier de documents.
- Une fiche de paie rangée par erreur dans Administratif se passe dans l'autre espace avec l'action `transferer` de la
  fonction (droit « Modifier » dans les deux fenêtres).
