import { X } from "lucide-react";
import { SHORTCUTS } from "@/ui/shortcuts";
import s from "./ShortcutHelp.module.css";

interface ShortcutHelpProps {
  open: boolean;
  onClose: () => void;
}

const GROUPS = ["편집", "이동", "트랜스포트", "보기"] as const;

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
            <h2 id="shortcut-help-title">키보드 단축키</h2>
            <p>선택한 클립과 트랜스포트를 빠르게 제어합니다.</p>
          </div>
          <button className={s.close} type="button" onClick={onClose} aria-label="단축키 도움말 닫기" autoFocus>
            <X size={18} />
          </button>
        </header>
        <div className={s.groups}>
          {GROUPS.map((group) => (
            <section className={s.group} key={group} aria-labelledby={`shortcut-group-${group}`}>
              <h3 id={`shortcut-group-${group}`}>{group}</h3>
              <dl>
                {SHORTCUTS.filter((shortcut) => shortcut.group === group).map((shortcut) => (
                  <div className={s.row} key={`${shortcut.keys}-${shortcut.label}`}>
                    <dt><kbd>{shortcut.keys}</kbd></dt>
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
