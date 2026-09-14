import { Inspector } from "@/ui/inspector/Inspector";
import s from "./RightInspector.module.css";

export function RightInspector() {
  return (
    <div className={s.root}>
      <div className={s.header}>인스펙터</div>
      <div className={s.content}>
        <Inspector />
      </div>
    </div>
  );
}
