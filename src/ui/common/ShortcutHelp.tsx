import { X } from "lucide-react";
import { SHORTCUTS } from "@/ui/shortcuts";
import { t } from "@/i18n";
import s from "./ShortcutHelp.module.css";

interface ShortcutHelpProps {
  open: boolean;
  onClose: () => void;
}

const GROUPS = ["editing", "navigation", "transport", "view"] as const;

const GROUP_LABELS = {
  editing: t("shortcuts.group.editing"),
  navigation: t("shortcuts.group.navigation"),
  transport: t("shortcuts.group.transport"),
  view: t("shortcuts.group.view"),
} as const;

export function ShortcutHelp({ open, onClose }: ShortcutHelpProps) {
  if (!open) return null;

  return (
    <div
      className={s.backdrop}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className={s.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcut-help-title"
      >
        <header className={s.header}>
          <div>
            <h2 id="shortcut-help-title">{t("shortcuts.title")}</h2>
            <p>{t("shortcuts.description")}</p>
          </div>
          <button
            className={s.close}
            type="button"
            onClick={onClose}
            aria-label={t("shortcuts.close")}
            autoFocus
          >
            <X size={18} />
          </button>
        </header>
        <div className={s.groups}>
          {GROUPS.map((group) => (
            <section className={s.group} key={group} aria-labelledby={`shortcut-group-${group}`}>
              <h3 id={`shortcut-group-${group}`}>{GROUP_LABELS[group]}</h3>
              <dl>
                {SHORTCUTS.filter((shortcut) => shortcut.group === group).map((shortcut) => (
                  <div className={s.row} key={`${shortcut.keys}-${shortcut.label}`}>
                    <dt>
                      <kbd>{shortcut.keys}</kbd>
                    </dt>
                    <dd>{shortcut.label}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </section>
    </div>
  );
}
