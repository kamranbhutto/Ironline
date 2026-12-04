/** Status and kind codes shown as labels (format.ts label() and trStatus()). */
export default {
  // customers
  Prospect: "Prospect",
  Active: "Actif",
  Inactive: "Inactif",
  // work centers
  Machine: "Machine",
  Labor: "Main-d'œuvre",
  Outside: "Sous-traitance",
  Continue: "Continuer",
  Stop: "Arrêter",
  // items
  Manufactured: "Fabriqué",
  Purchased: "Acheté",
  Material: "Matière",
  Service: "Service",
  // quotes and orders
  Draft: "Brouillon",
  Sent: "Envoyé",
  Won: "Gagné",
  Lost: "Perdu",
  Expired: "Expiré",
  Cancelled: "Annulé",
  Confirmed: "Confirmée",
  "In production": "En production",
  Ready: "Prêt",
  Shipped: "Expédiée",
  Closed: "Clôturé",
  // jobs and operations
  Planned: "Planifié",
  Released: "Lancé",
  "In progress": "En cours",
  Complete: "Terminé",
  Pending: "En attente",
  Running: "En marche",
  Done: "Terminé",
  // labor, sampling
  Setup: "Réglage",
  Run: "Production",
  First: "Premier",
  "Every n": "Tous les n",
  All: "Tous",
  // stock moves
  Receive: "Réception",
  Consume: "Consommation",
  Return: "Retour",
  Remnant: "Chute",
  Adjust: "Ajustement",
  Count: "Comptage",
  "Move out": "Sortie",
  "Move in": "Entrée",
  // purchase orders
  Partial: "Partielle",
  Received: "Reçue",
  // packaging kinds
  Carton: "Carton",
  Tote: "Bac",
  Crate: "Caisse",
  Pallet: "Palette",
  Vehicle: "Véhicule",
  // file entities
  Item: "Article",
  Job: "OF",
  Quote: "Devis",
  Customer: "Client",
  "Sales order": "Commande client",
  "Stock lot": "Lot de stock",
} satisfies Record<string, string>;
