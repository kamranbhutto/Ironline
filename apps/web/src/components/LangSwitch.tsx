import { Languages } from "lucide-react";
import { getLang, LANGS, setLang, tr, type Lang } from "../i18n/index.ts";
import { leave } from "./Unsaved.tsx";

/** English / Français switch. The choice is kept in this browser. */
export function LangSwitch({ className = "" }: { className?: string }) {
  return (
    <label className={`flex items-center gap-1 rounded-lg px-1.5 text-muted hover:bg-panel-2 hover:text-ink ${className}`}>
      <Languages className="h-4 w-4" aria-hidden />
      <span className="sr-only">{tr("Language")}</span>
      <select
        value={getLang()}
        onChange={(e) => {
          const next = e.target.value as Lang;
          leave(() => setLang(next));
        }}
        className="cursor-pointer bg-transparent py-2 text-xs font-medium outline-none"
      >
        {LANGS.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
      </select>
    </label>
  );
}
