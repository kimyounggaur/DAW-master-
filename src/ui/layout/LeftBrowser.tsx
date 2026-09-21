import { useEffect, useRef, useState } from "react";
import { useUiStore, type LeftTab } from "@/state/uiStore";
import { useProjectStore } from "@/state/projectStore";
import { listSamples, putSample, type SampleMeta } from "@/storage/opfs";
import { preloadPeaks } from "@/storage/peakCache";
import { engine } from "@/audio/engine";
import { t } from "@/i18n";
import { buildTemplate, type TemplateKind } from "@/ui/onboarding/templates";
import s from "./LeftBrowser.module.css";

const TABS: { id: LeftTab; label: string }[] = [
  { id: "samples", label: t("browser.samples") },
  { id: "instruments", label: t("browser.instruments") },
  { id: "effects", label: t("browser.effects") },
  { id: "templates", label: t("browser.templates") },
];

export function LeftBrowser() {
  const tab = useUiStore((s) => s.leftTab);
  const setTab = useUiStore((s) => s.setLeftTab);

  return (
    <div className={s.root}>
      <div className={s.tabs} role="tablist" aria-label={t("browser.types")}>
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            aria-controls="browser-content"
            className={`${s.tab} ${tab === t.id ? s.active : ""}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div
        className={s.content}
        id="browser-content"
        role="tabpanel"
        aria-label={TABS.find((item) => item.id === tab)?.label}
      >
        {tab === "samples" ? <SamplesPanel /> : null}
        {tab === "instruments" ? <InstrumentsPanel /> : null}
        {tab === "effects" ? <EffectsPanel /> : null}
        {tab === "templates" ? <TemplatesPanel /> : null}
      </div>
    </div>
  );
}

function SamplesPanel() {
  const [samples, setSamples] = useState<SampleMeta[]>([]);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const showToast = useUiStore((st) => st.showToast);

  useEffect(() => {
    void listSamples().then(setSamples);
  }, []);

  const onPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;
    await engine.init();
    for (const f of Array.from(files)) {
      try {
        const id = await putSample(f, f.name);
        void preloadPeaks(id);
        showToast(t("browser.importedFile", { name: f.name }), "success");
      } catch {
        showToast(t("browser.importFailed", { name: f.name }), "error");
      }
    }
    setSamples(await listSamples());
    if (fileInput.current) fileInput.current.value = "";
  };

  const startDrag = (e: React.DragEvent<HTMLDivElement>, id: string) => {
    e.dataTransfer.setData("application/x-flowdaw-sample", id);
    e.dataTransfer.effectAllowed = "copy";
  };

  return (
    <>
      <div className={s.section}>{t("browser.importedSamples")}</div>
      {samples.length === 0 ? (
        <div className={s.placeholder}>{t("browser.noSamples")}</div>
      ) : (
        samples.map((sm) => (
          <div
            key={sm.id}
            className={s.item}
            draggable
            onDragStart={(e) => startDrag(e, sm.id)}
            title={t("browser.sampleDetails", {
              name: sm.name,
              duration: sm.duration.toFixed(2),
              size: Math.round(sm.size / 1024),
            })}
          >
            <span className={s.name}>{sm.name || sm.id.slice(0, 8)}</span>
            <span className={s.meta}>
              {sm.duration ? t("browser.sampleDuration", { duration: sm.duration.toFixed(1) }) : ""}
            </span>
          </div>
        ))
      )}
      <input
        ref={fileInput}
        className={s.fileInput}
        type="file"
        accept="audio/*"
        multiple
        tabIndex={-1}
        aria-hidden="true"
        onChange={onPick}
      />
      <button className={s.upload} type="button" onClick={() => fileInput.current?.click()}>
        {t("browser.importAudio")}
      </button>
    </>
  );
}

function InstrumentsPanel() {
  return (
    <>
      <div className={s.section}>{t("browser.builtInInstruments")}</div>
      <div
        className={s.item}
        draggable
        data-instrument="simpleSynth"
        onDragStart={(event) => startDeviceDrag(event, "simpleSynth", "instrument")}
      >
        <span className={s.name}>{t("browser.simpleSynth")}</span>
        <span className={s.meta}>{t("browser.synthGroup")}</span>
      </div>
      <div
        className={s.item}
        draggable
        data-instrument="drumSampler"
        onDragStart={(event) => startDeviceDrag(event, "drumSampler", "instrument")}
      >
        <span className={s.name}>{t("browser.drumSampler")}</span>
        <span className={s.meta}>{t("browser.drumGroup")}</span>
      </div>
    </>
  );
}

function EffectsPanel() {
  const fx = [
    { kind: "eq3", name: t("browser.eq3"), group: t("browser.groupEq") },
    {
      kind: "compressor",
      name: t("browser.compressor"),
      group: t("browser.groupDynamics"),
    },
    { kind: "delay", name: t("browser.delay"), group: t("browser.groupTime") },
    { kind: "reverb", name: t("browser.reverb"), group: t("browser.groupSpace") },
    { kind: "limiter", name: t("browser.limiter"), group: t("browser.groupDynamics") },
  ];
  return (
    <>
      <div className={s.section}>{t("browser.effects")}</div>
      {fx.map((f) => (
        <div
          key={f.kind}
          className={s.item}
          draggable
          data-effect={f.kind}
          onDragStart={(event) => startDeviceDrag(event, f.kind, "effect")}
        >
          <span className={s.name}>{f.name}</span>
          <span className={s.meta}>{f.group}</span>
        </div>
      ))}
    </>
  );
}

function startDeviceDrag(
  event: React.DragEvent<HTMLDivElement>,
  kind: string,
  category: "effect" | "instrument",
): void {
  event.dataTransfer.setData("application/x-flowdaw-device", JSON.stringify({ kind, category }));
  event.dataTransfer.effectAllowed = "copy";
}

function TemplatesPanel() {
  const showToast = useUiStore((st) => st.showToast);
  return (
    <>
      <div className={s.section}>{t("browser.templates")}</div>
      <div className={s.templateList}>
        <TemplateRow
          id="lofi"
          name={t("template.lofiName")}
          desc={t("template.lofiDescription")}
          onLoad={showToast}
        />
        <TemplateRow
          id="pop"
          name={t("template.popName")}
          desc={t("template.popDescription")}
          onLoad={showToast}
        />
        <TemplateRow
          id="edm"
          name={t("template.edmName")}
          desc={t("template.edmDescription")}
          onLoad={showToast}
        />
        <TemplateRow
          id="kpop"
          name={t("template.kpopName")}
          desc={t("template.kpopDescription")}
          onLoad={showToast}
        />
        <TemplateRow
          id="empty"
          name={t("template.emptyName")}
          desc={t("template.emptyDescription")}
          onLoad={showToast}
        />
      </div>
    </>
  );
}

function TemplateRow({
  id,
  name,
  desc,
  onLoad,
}: {
  id: TemplateKind;
  name: string;
  desc: string;
  onLoad: (msg: string, kind?: "info" | "error" | "success") => void;
}) {
  return (
    <button
      type="button"
      className={s.item}
      onClick={() => {
        if (id === "empty") useProjectStore.getState().createEmptyProject();
        else useProjectStore.getState().loadProject(buildTemplate(id));
        onLoad(t("browser.templateLoaded", { name }), "success");
      }}
      title={desc}
    >
      <span className={s.name}>{name}</span>
      <span className={s.meta}>{desc}</span>
    </button>
  );
}
