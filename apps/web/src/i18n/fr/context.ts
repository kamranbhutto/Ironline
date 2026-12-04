/**
 * Words whose French depends on where they are shown, looked up with trc(context, "English").
 * verb = a button that does something; nav = the side navigation; agg = report totals;
 * po = purchase orders (feminine: la commande).
 */
export default {
  "verb|Open": "Ouvrir",
  "verb|Complete": "Terminer",
  "verb|Return": "Rendre",
  "verb|Receive": "Réceptionner",
  "verb|Adjust": "Ajuster",
  "po|Mark as sent": "Marquer envoyée",
  "nav|Setup": "Paramétrage",
  "agg|Count": "Nombre",
} satisfies Record<string, string>;
