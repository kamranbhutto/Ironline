/**
 * English / French. English text is the key: tr("Save part") returns the French text when
 * French is chosen and a translation exists, otherwise the English. Translations live in
 * ./fr/*.ts (one file per area so they can be edited apart); see ./GLOSSARY.md for the
 * shop words every translation uses.
 *
 * Only text people read goes through tr(). Values the code compares (status codes, option
 * values, ids, keys) and data people typed (part descriptions, work-center names) never do.
 *
 * The whole app is re-mounted when the language changes (see main.tsx), so tr() can be
 * called anywhere during render without subscribing.
 */
import { createElement, Fragment, useSyncExternalStore, type ReactNode } from "react";

export type Lang = "en" | "fr";
export const LANGS: { code: Lang; name: string }[] = [
  { code: "en", name: "English" },
  { code: "fr", name: "Français" },
];

type Dict = Record<string, string>;
const modules = import.meta.glob<{ default: Dict }>("./fr/*.ts", { eager: true });
/** Every French translation, merged from ./fr/*.ts. */
export const FR: Dict = Object.assign({}, ...Object.values(modules).map((m) => m.default));

const KEY = "ironline-lang";
function initial(): Lang {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "en" || saved === "fr") return saved;
  } catch {
    /* storage blocked: fall back to the browser language */
  }
  return typeof navigator !== "undefined" && navigator.language?.toLowerCase().startsWith("fr") ? "fr" : "en";
}

let lang: Lang = initial();
const listeners = new Set<() => void>();
if (typeof document !== "undefined") document.documentElement.lang = lang;

export const getLang = () => lang;
/** The locale for numbers and dates in the chosen language. */
export const locale = () => (lang === "fr" ? "fr-FR" : "en-US");

export function setLang(next: Lang) {
  if (next === lang) return;
  lang = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    /* not remembered in private mode */
  }
  if (typeof document !== "undefined") document.documentElement.lang = next;
  for (const l of listeners) l();
}

/** Re-render when the language changes. Used once at the top of the app. */
export function useLang(): Lang {
  return useSyncExternalStore(
    (cb) => (listeners.add(cb), () => listeners.delete(cb)),
    () => lang,
    () => lang,
  );
}

export type Vars = Record<string, string | number | null | undefined>;

/** Put values into {name} placeholders. */
export function fill(text: string, vars?: Vars): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k] ?? "") : m));
}

/** Translate English text (with optional {placeholders}) into the chosen language. */
export function tr(en: string, vars?: Vars): string {
  return fill(lang === "fr" ? FR[en] ?? en : en, vars);
}

/**
 * The same English word can need different French by context: "Receive" is a button
 * (Réceptionner) and a stock-move label (Réception). trc("verb", "Receive") looks up
 * "verb|Receive" first and falls back to tr("Receive"). English always shows the plain text.
 */
export function trc(context: string, en: string, vars?: Vars): string {
  if (lang === "fr" && FR[`${context}|${en}`]) return fill(FR[`${context}|${en}`]!, vars);
  return tr(en, vars);
}

/**
 * Singular or plural by count. Give both English forms; each is its own key in the
 * dictionaries. French uses the singular for 0 and 1, English only for 1. {n} is the count.
 */
export function trn(n: number, one: string, other: string, vars?: Vars): string {
  const single = lang === "fr" ? Math.abs(n) < 2 : n === 1;
  return tr(single ? one : other, { n, ...vars });
}

/**
 * Translate a message the server sent. The server gives the English template and its
 * values (see apps/api/src/ctx.ts HttpError); older or form-field messages only have the
 * English text, so a few fixed shapes are matched as well.
 */
export function trServer(message: string, template?: string, params?: Vars): string {
  if (lang === "en") return message;
  if (template) {
    const p: Vars = { ...params };
    // A status code in a message reads as its label.
    if (typeof p.status === "string") p.status = trStatus(p.status).toLowerCase();
    if (FR[template]) return fill(FR[template], p);
  }
  if (FR[message]) return FR[message];
  for (const [re, fr] of SHAPES) {
    const m = message.match(re);
    if (m) return fill(fr, { n: m[1] });
  }
  return message;
}

/** Form-field messages from apps/api/src/app.ts plainMessage() that carry a number. */
const SHAPES: [RegExp, string][] = [
  [/^At least (\d+) characters$/, "Au moins {n} caractères"],
  [/^Add at least (\d+)$/, "Ajoutez-en au moins {n}"],
  [/^Must be more than (-?[\d.]+)$/, "Doit être supérieur à {n}"],
  [/^Must be at least (-?[\d.]+)$/, "Doit être au moins égal à {n}"],
  [/^At most (\d+) characters$/, "Au plus {n} caractères"],
  [/^At most (\d+) entries$/, "Au plus {n} éléments"],
  [/^Must be less than (-?[\d.]+)$/, "Doit être inférieur à {n}"],
  [/^Must be at most (-?[\d.]+)$/, "Doit être au plus égal à {n}"],
];

/** "in_production" → "In production" in English, or its French label. */
export function trStatus(code: string): string {
  const en = code.replace(/_/g, " ");
  return tr(en.charAt(0).toUpperCase() + en.slice(1));
}

/**
 * Translate a sentence that holds elements (bold text, links, numbers in a span). Write the
 * English with {placeholders} and pass each element as a value:
 *   trJsx("Saved for this part: {box}, {n} a part.", { box: <b>{spec.perBox}</b>, n: cost })
 * Plain values are put in as text.
 */
export function trJsx(en: string, parts: Record<string, ReactNode>): ReactNode {
  const text = lang === "fr" ? FR[en] ?? en : en;
  const pieces = text.split(/\{(\w+)\}/);
  return createElement(Fragment, null, ...pieces.map((p, i) => (i % 2 === 1 ? (p in parts ? parts[p] : `{${p}}`) : p)));
}
