# Mise en place V22 : Administratif, espaces salariés et accès

À faire une seule fois, connecté avec le compte chantier@aferfrance.com. Environ 5 minutes. Rien à refaire côté Microsoft : les secrets `MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET` et l'autorisation `Sites.ReadWrite.All` sont déjà en place depuis la copie SharePoint.

## 1. Brancher la base (1 min)

1. https://supabase.com/dashboard > projet « chantierafer's Project » > SQL Editor > New query.
2. Colle tout le contenu de https://raw.githubusercontent.com/chantierafer/suivi-chantier/main/supabase/complement-v22-comptes-administratif.sql > Run.
3. Message attendu : « Success. No rows returned ». Tu peux le relancer sans risque.

Ça crée la table des comptes (qui voit quoi), protège chaque fenêtre côté serveur et ajoute les demandes des salariés. Toi (table admins) tu gardes l'accès à tout.

## 2. Installer la fonction (3 min)

1. Ouvre https://raw.githubusercontent.com/chantierafer/suivi-chantier/main/supabase/administratif.ts, Ctrl+A puis Ctrl+C.
2. Edge Functions > Deploy a new function > Via Editor.
3. Nom : `administratif` (exactement). Efface le code d'exemple, colle le tien.
4. Désactive « Verify JWT » (la fonction vérifie elle-même qui appelle), puis Deploy.
5. Dans les secrets des Edge Functions, vérifie que `MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET` sont bien là (ils sont partagés par toutes les fonctions).

## 3. Premier lancement

1. Ouvre la gestion > Administratif > Documents. Tant que le dossier « Administratif AFER » (SharePoint, data - Documents) est vide, l'appli propose un bouton pour créer l'arborescence RH de départ (les 9 dossiers de ta capture). Rien d'autre n'est touché dans SharePoint.
2. Accès et comptes > « + Compte » : mail, nom, la fiche du personnel liée, les fenêtres ouvertes. L'appli donne un mot de passe provisoire et un message prêt à copier avec le lien de l'espace salarié :
   https://chantierafer.github.io/suivi-chantier/espace.html
3. Premiers comptes prévus : contact@aferfrance.com, gestion@aferfrance.com.

## À savoir

- Les fiches de paie et contrats d'un salarié se rangent dans « Administratif AFER > RH > Documents du personnel > NOM Prénom » (sous-dossiers Fiches de paie, Contrat, Autres documents ; le dossier est modifiable dans la fiche du compte). Il ne voit que son dossier, contrôlé par le serveur.
- Devis et factures, Comptabilité, Rentabilité et Chantiers SDB restent réservés aux comptes « Tout ».
- Un compte désactivé ne peut plus se connecter ; le réactiver suffit.
- Si une fenêtre affiche « La fonction administratif n'est pas encore installée », c'est l'étape 2 qui manque.
