import { useEffect, useState } from "react";
import { useProjectStore } from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import { useUiStore } from "@/state/uiStore";
import { t } from "@/i18n";
import { TEMPLATES, buildTemplate, type TemplateKind } from "./templates";
import s from "./Onboarding.module.css";

const VISITED_KEY = "flowdaw.visited";

export function Onboarding() {
  const [open, setOpen] = useState(false);
  const [coach, setCoach] = useState<null | "play" | "clip">(null);
  const isPlaying = useTransportStore((st) => st.isPlaying);

  useEffect(() => {
    try {
      if (!localStorage.getItem(VISITED_KEY)) setOpen(true);
    } catch {
      setOpen(true);
    }
  }, []);

  useEffect(() => {
    if (open) return;
    if (isPlaying) {
      setCoach(null);
      return;
    }
    const timer = setTimeout(() => setCoach("play"), 5000);
    return () => clearTimeout(timer);
  }, [open, isPlaying]);

  useEffect(() => {
    if (!isPlaying) return;
    const timer = setTimeout(() => setCoach("clip"), 10000);
    return () => clearTimeout(timer);
  }, [isPlaying]);

  const choose = (kind: TemplateKind) => {
    try { localStorage.setItem(VISITED_KEY, "1"); } catch { /* noop */ }
    if (kind !== "empty") {
      const proj = buildTemplate(kind);
      useProjectStore.getState().loadProject(proj);
      useUiStore.getState().showToast(
        t("onboarding.loaded", { name: TEMPLATES.find((item) => item.id === kind)?.name ?? "" }),
        "success",
      );
    }
    setOpen(false);
  };

  const skip = () => {
    try { localStorage.setItem(VISITED_KEY, "1"); } catch { /* noop */ }
    setOpen(false);
  };

  if (!open && !coach) return null;

  return (
    <>
      {open && (
        <div className={s.overlay}>
          <div className={s.dialog}>
            <h2 className={s.title}>{t("onboarding.welcome")}</h2>
            <p className={s.subtitle}>
              {t("onboarding.question")}
            </p>
            <div className={s.cards}>
              {TEMPLATES.map((t) => (
                <div
                  key={t.id}
                  className={`${s.card} ${t.id === "empty" ? s.empty : ""}`}
                  onClick={() => choose(t.id)}
                >
                  <span className={s.cardTitle}>{t.name}</span>
                  <span className={s.cardDesc}>{t.description}</span>
                </div>
              ))}
            </div>
            <div className={s.actions}>
              <span>{t("onboarding.demoHint")}</span>
              <button className={s.skip} onClick={skip}>
                {t("onboarding.skip")}
              </button>
            </div>
          </div>
        </div>
      )}
      {coach === "play" && !open && (
        <div className={`${s.coach} ${s.play}`}>{t("onboarding.playCoach")}</div>
      )}
      {coach === "clip" && !open && (
        <div className={`${s.coach} ${s.clip}`}>{t("onboarding.clipCoach")}</div>
      )}
    </>
  );
}
