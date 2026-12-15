# Envoi des factures à Pennylane (10/12/2026)

> 15/12/2026 : `supabase/pennylane.ts` corrigée (les taux de TVA de l'appli sont des fractions, 0,2 pour 20 % ; unités des lignes ;
> nouveau modèle de document : plusieurs remises, factures déduites, primes). Si la fonction avait déjà été déployée, recoller ce fichier.

Dans Devis et factures, chaque facture ou avoir émis a un cadre « Pennylane » avec le bouton « Envoyer à Pennylane ».
La fonction Supabase `pennylane` dépose le PDF figé dans Pennylane. Pour un client société, Pennylane en fait une facture
électronique (Factur-X) et la transmet par la plateforme. Une facture n'est jamais envoyée deux fois. Aucun SQL à passer.

## 1. Dans Pennylane (une fois)
1. Passer à l'offre **Essentiel** : l'offre gratuite ne donne pas accès à l'API.
2. Paramètres › Connectivité › Développeurs › « Générer un jeton API ».
   - Nom : `appli AFER`
   - API V2 : **Lecture et écriture**
   - Expiration : 12 mois ou illimitée
   - Copier le jeton tout de suite : il ne s'affiche qu'une fois.

## 2. Dans Supabase (une fois)
1. Edge Functions › Secrets › ajouter `PENNYLANE_TOKEN` = le jeton copié.
2. Edge Functions › Deploy a new function › Via Editor, nom **`pennylane`**, coller le contenu de
   `supabase/pennylane.ts` (dépôt), déployer.
3. Dans l'appli : Devis et factures › Paramètres › « Tester la connexion » doit afficher « Connecté : … ».

## 3. Première facture
Envoyer une seule facture, puis vérifier dans Pennylane que les montants HT, TVA et TTC sont exacts, et que la
mention d'autoliquidation est présente. Si les montants des lignes sont faux, ajouter le secret
`PENNYLANE_LIGNE_TTC` = `0` (montant des lignes en HT) et réessayer sur la facture suivante.

## Ce qui part
- Client : créé dans Pennylane à la première facture, avec sa référence « afer-<client> » : nom, adresse, SIREN, TVA et e-mail de la fiche.
- Facture : PDF figé, numéro, date, échéance et lignes. S'il y a une remise globale, une ligne par taux de TVA.
  TVA 0 % (autoliquidation) envoyée comme « exempt ».
- Avoir : rattaché à sa facture si celle-ci est déjà dans Pennylane.
- Particulier : la facture est rangée dans Pennylane, sans transmission par la plateforme.
