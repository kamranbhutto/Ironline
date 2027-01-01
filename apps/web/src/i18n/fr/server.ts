/**
 * Messages the server sends (apps/api/src). The key is the English template from the API,
 * {placeholders} included; trServer() fills in the values. A {status} value arrives as its
 * translated label in lower case ("brouillon", "en cours"), so it is quoted rather than
 * agreed like an adjective.
 */
export default {
  // ── General (app.ts, ctx.ts) ──
  "Please check the highlighted fields": "Veuillez vérifier les champs en surbrillance",
  "A record with this number or code already exists": "Un enregistrement avec ce numéro ou ce code existe déjà",
  "Something went wrong on the server": "Une erreur s'est produite sur le serveur",
  "Too many attempts. Wait a few minutes and try again.": "Trop de tentatives. Patientez quelques minutes puis réessayez.",
  "Request blocked: wrong origin": "Requête bloquée : origine incorrecte",
  "Please log in": "Veuillez vous connecter",
  "Your role does not allow this action": "Votre rôle ne permet pas cette action",
  "Unknown record type": "Type d'enregistrement inconnu",
  "Choose a file to upload": "Choisissez un fichier à téléverser",

  // ── Form fields (app.ts plainMessage) ──
  Required: "Requis", // same key as the "Required" quantity column (supply.ts); reads well for both
  "Add at least one": "Ajoutez-en au moins un",
  "Enter a number": "Saisissez un nombre",
  "Choose yes or no": "Choisissez oui ou non",
  "Not a valid value": "Valeur non valide",
  "Enter a valid e-mail address": "Saisissez une adresse e-mail valide",
  "Choose one from the list": "Choisissez dans la liste",
  "Enter a valid date": "Saisissez une date valide",
  "Not in the right format": "Format incorrect",
  "Choose one of the options": "Choisissez l'une des options",
  // zod's own wording, passed through for rules plainMessage does not reword
  "Invalid input": "Saisie non valide",
  "Invalid key in record": "Clé non valide",

  // ── Form rules (zod refine / custom messages) ──
  "Enter at least one part": "Saisissez au moins une pièce",
  "Enter a quantity": "Saisissez une quantité",
  "Choose a reason": "Choisissez un motif",
  "Write a message, add a photo, or choose an alert reason": "Écrivez un message, ajoutez une photo ou choisissez un motif d'alerte",
  "Too many settings": "Trop de paramètres",
  "A vendor is listed twice": "Un fournisseur figure deux fois",
  "Mark exactly one vendor as primary": "Désignez un seul fournisseur principal",
  "Each balloon needs its own number": "Chaque bulle doit avoir son propre numéro",
  "Say how often to check (every N pieces)": "Indiquez la fréquence de contrôle (toutes les N pièces)",
  "Every measured balloon needs a target value": "Chaque bulle mesurée doit avoir une valeur nominale",

  // ── Not found ──
  "Customer not found": "Client introuvable",
  "Contact not found": "Contact introuvable",
  "Record not found": "Enregistrement introuvable",
  "File not found": "Fichier introuvable",
  "Operation not found": "Opération introuvable",
  "Material not found": "Matière introuvable",
  "Location not found": "Emplacement introuvable",
  "Lot not found": "Lot introuvable",
  "Item not found": "Pièce introuvable",
  "Work center not found": "Poste de travail introuvable",
  "Sales order line not found": "Ligne de commande client introuvable",
  "Job not found": "OF introuvable",
  "Packaging item not found": "Article d'emballage introuvable",
  "Vendor not found": "Fournisseur introuvable",
  "Purchase order not found": "Bon de commande introuvable",
  "Quote not found": "Devis introuvable",
  "Dataset not found": "Jeu de données introuvable",
  "Report not found": "Rapport introuvable",
  "Sales order not found": "Commande client introuvable",

  // ── Records from another shop (common.ts assertOwned) ──
  "Unknown customer": "Client inconnu",
  "Unknown item": "Pièce inconnue",
  "Unknown component item": "Composant inconnu",
  "Unknown work center": "Poste de travail inconnu",
  "Unknown location": "Emplacement inconnu",
  "Unknown vendor": "Fournisseur inconnu",

  // ── Accounts ──
  "An account with this e-mail already exists. Log in instead.": "Un compte existe déjà avec cette adresse e-mail. Connectez-vous plutôt.",
  "Wrong e-mail or password": "Adresse e-mail ou mot de passe incorrect",
  "This account is not a member of any shop": "Ce compte n'appartient à aucun atelier",

  // ── Customers, parts, work centers ──
  "Customer code {code} is already used": "Le code client {code} est déjà utilisé",
  "Work center {code} already exists": "Le poste de travail {code} existe déjà",
  "Part {partNumber} rev {revision} already exists": "La pièce {partNumber} ind. {revision} existe déjà",
  "An item cannot be a component of itself": "Une pièce ne peut pas être son propre composant",

  // ── Files ──
  "Files can be up to {mb} MB": "Les fichiers sont limités à {mb} Mo",
  "The 3D view is still being prepared": "La vue 3D est encore en préparation",
  // stored with the file and shown on its 3D view (previews.ts)
  "This CAD file could not be read. Try exporting it again as STEP AP214 or AP242.":
    "Impossible de lire ce fichier CAO. Essayez de le réexporter en STEP AP214 ou AP242.",
  "Preparing the 3D view took too long": "La préparation de la vue 3D a pris trop de temps",
  "Preparing the 3D view failed": "La préparation de la vue 3D a échoué",

  // ── Shop floor ──
  "Your role cannot record shop-floor work": "Votre rôle ne permet pas de saisir le travail d'atelier",
  "Release the job before starting work on it": "Lancez l'OF avant de commencer à travailler dessus",
  "Waiting for the pieces: {jobs} must be finished first": "En attente des pièces : {jobs} doivent d'abord être terminés",
  "This operation is already complete": "Cette opération est déjà terminée",
  "This operation is not ready yet: the step before has not counted a good part yet": "Cette opération n'est pas encore prête : l'étape précédente n'a pas encore compté de pièce bonne",
  "No parts are waiting here: count them at the step before first": "Aucune pièce n'attend ici : comptez-les d'abord à l'étape précédente",
  "Step {step} is still making parts for this step. Pause the timer here, and complete this step after step {step}.": "L'étape {step} produit encore des pièces pour cette étape. Mettez le chrono en pause ici et terminez cette étape après l'étape {step}.",
  "Pick the material before starting: {materials}": "Prélevez la matière avant de démarrer : {materials}",
  "You have no timer running on this operation": "Vous n'avez aucun chronomètre en cours sur cette opération",
  "Release the job before completing operations": "Lancez l'OF avant de terminer des opérations",
  "Release the job before recording parts": "Lancez l'OF avant de saisir des pièces",
  "Only {quantity} has been picked, so at most that can be returned": "Seulement {quantity} a été prélevé ; vous ne pouvez pas retourner davantage",

  // ── Stock ──
  "Location {code} already exists": "L'emplacement {code} existe déjà",
  "That would take the lot below zero": "Le lot passerait en dessous de zéro",
  "Remnants can only be saved for catalogue materials": "Les chutes ne peuvent être enregistrées que pour les matières du catalogue",
  "Only {quantity} has been picked for this job": "Seulement {quantity} a été prélevé pour cet OF",
  "A lot appears twice in the sheet": "Un lot figure deux fois dans la feuille",
  "The sheet has lots that are not in this shop. Download a fresh sheet.":
    "La feuille contient des lots qui ne sont pas dans cet atelier. Téléchargez une nouvelle feuille.",

  // ── Jobs ──
  "Job {number} already exists for this line": "L'OF {number} existe déjà pour cette ligne",
  "A planned job cannot move to {status}": "Un OF planifié ne peut pas passer au statut « {status} »",
  "A released job cannot move to {status}": "Un OF lancé ne peut pas passer au statut « {status} »",
  "A in progress job cannot move to {status}": "Un OF en cours ne peut pas passer au statut « {status} »",
  "A complete job cannot move to {status}": "Un OF terminé ne peut pas passer au statut « {status} »",
  "A closed job cannot move to {status}": "Un OF clôturé ne peut pas passer au statut « {status} »",
  "A cancelled job cannot move to {status}": "Un OF annulé ne peut pas passer au statut « {status} »",
  "Add at least one operation before releasing the job": "Ajoutez au moins une opération avant de lancer l'OF",
  "This assembly would need more than {max} piece jobs. Split it into smaller assemblies.":
    "Cet assemblage nécessiterait plus de {max} sous-OF. Divisez-le en assemblages plus petits.",
  "This job is not for a catalogue part, so there is no part routing to copy":
    "Cet OF ne porte pas sur une pièce du catalogue ; il n'y a donc pas de gamme à copier",
  "Work has started on this job, so its routing can no longer be replaced":
    "Le travail a commencé sur cet OF ; sa gamme ne peut plus être remplacée",
  "Time or material is already booked on this job, so its routing can no longer be replaced":
    "Du temps ou de la matière est déjà imputé sur cet OF ; sa gamme ne peut plus être remplacée",

  // ── Job chat ──
  "Your role can read the chat but not post in it": "Votre rôle permet de lire la discussion, mais pas d'y écrire",
  "That photo is not attached to this job": "Cette photo n'est pas jointe à cet OF",

  // ── Packaging ──
  "{code} is already in the packaging library": "{code} figure déjà dans la bibliothèque d'emballages",

  // ── Purchasing ──
  "A vendor called {name} already exists": "Un fournisseur nommé {name} existe déjà",
  "Line {line} needs an item or a description": "La ligne {line} doit avoir une pièce ou une désignation",
  "Only a draft purchase order can be edited": "Seul un bon de commande brouillon peut être modifié",
  "Part of this order has been received, so it cannot be cancelled": "Une partie de cette commande a été réceptionnée ; elle ne peut donc pas être annulée",
  "A {status} order cannot be marked sent": "Une commande au statut « {status} » ne peut pas être marquée comme envoyée",
  "A {status} order cannot be marked cancelled": "Une commande au statut « {status} » ne peut pas être marquée comme annulée",
  "A {status} order cannot be marked draft": "Une commande au statut « {status} » ne peut pas repasser en brouillon",
  "Mark the order as sent before receiving it": "Marquez la commande comme envoyée avant de la réceptionner",
  "A {status} order cannot be received": "Une commande au statut « {status} » ne peut pas être réceptionnée",
  "A received line is not on this order": "Une ligne réceptionnée ne fait pas partie de cette commande",
  "{description}: only {quantity} left to receive": "{description} : il ne reste que {quantity} à réceptionner",

  // ── Quality ──
  "A balloon points at a drawing that is not attached to this part": "Une bulle renvoie à un plan qui n'est pas joint à cette pièce",
  "This job already has readings, so its inspection plan is locked": "Cet OF a déjà des mesures ; son plan de contrôle est donc verrouillé",
  "The part has no inspection plan yet. Add balloons on the part's Inspection plan tab first.":
    "La pièce n'a pas encore de plan de contrôle. Ajoutez d'abord des bulles dans l'onglet Plan de contrôle de la pièce.",
  "This job makes {quantity} pieces": "Cet OF fabrique {quantity} pièces",
  "A reading points at a balloon that is not on this job": "Une mesure renvoie à une bulle qui n'est pas sur cet OF",
  "Balloon {number} needs a measured value": "La bulle {number} doit avoir une valeur mesurée",

  // ── Quotes ──
  "The contact does not belong to this customer": "Ce contact n'appartient pas à ce client",
  "A {status} quote cannot be edited": "Un devis au statut « {status} » ne peut pas être modifié",
  "Unknown action {action}": "Action inconnue : {action}",
  "Cannot send a {status} quote": "Impossible d'envoyer un devis au statut « {status} »",
  "Cannot reopen a {status} quote": "Impossible de rouvrir un devis au statut « {status} »",
  "Cannot lose a {status} quote": "Impossible de marquer comme perdu un devis au statut « {status} »",
  "Cannot cancel a {status} quote": "Impossible d'annuler un devis au statut « {status} »",
  "Add at least one line before sending the quote": "Ajoutez au moins une ligne avant d'envoyer le devis",
  "A {status} quote cannot be converted": "Un devis au statut « {status} » ne peut pas être converti",
  "Choose at least one line of this quote": "Choisissez au moins une ligne de ce devis",

  // ── Reports ──
  "Unknown dataset": "Jeu de données inconnu",
  "\"{column}\" is not a column of {dataset}": "« {column} » n'est pas une colonne de {dataset}",
  "Your role can read reports but not save them": "Votre rôle permet de lire les rapports, mais pas de les enregistrer",
  "Your role can read reports but not delete them": "Votre rôle permet de lire les rapports, mais pas de les supprimer",
  "Your role can read reports but not change them": "Votre rôle permet de lire les rapports, mais pas de les modifier",

  // ── Sales orders ──
  "This order is {status}; it cannot be shipped": "Cette commande est au statut « {status} » ; elle ne peut pas être expédiée",
  "A line is not on this order": "Une ligne ne fait pas partie de cette commande",
  "Line {line}: only {quantity} left to ship": "Ligne {line} : il ne reste que {quantity} à expédier",
  "Ship the order before closing it": "Expédiez la commande avant de la clôturer",
  "A {status} order cannot be cancelled": "Une commande au statut « {status} » ne peut pas être annulée",
  "Part of this order has shipped; it cannot be cancelled": "Une partie de cette commande a été expédiée ; elle ne peut pas être annulée",
  "Job {number} has started; finish or cancel it first": "L'OF {number} a démarré ; terminez-le ou annulez-le d'abord",
} satisfies Record<string, string>;
