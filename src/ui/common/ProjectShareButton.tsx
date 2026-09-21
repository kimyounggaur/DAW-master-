import { useEffect, useRef, useState } from "react";
import { Share2 } from "lucide-react";
import { prepareProjectShare } from "@/storage/projectFileSession";
import {
  canShareProjectFile,
  shareOrDownloadProject,
  type PreparedProjectShare,
} from "@/storage/projectShare";
import { useUiStore } from "@/state/uiStore";
import { t } from "@/i18n";
import s from "./ProjectShareButton.module.css";

interface ProjectShareButtonProps {
  className?: string;
}

export function ProjectShareButton({ className }: ProjectShareButtonProps) {
  const [prepared, setPrepared] = useState<PreparedProjectShare | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [sharing, setSharing] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const actionRef = useRef<HTMLButtonElement | null>(null);
  const hadDialogRef = useRef(false);
  const showToast = useUiStore((state) => state.showToast);

  useEffect(() => {
    if (prepared) {
      hadDialogRef.current = true;
      actionRef.current?.focus();
    } else if (hadDialogRef.current) {
      hadDialogRef.current = false;
      triggerRef.current?.focus();
    }
  }, [prepared]);

  useEffect(() => {
    if (!prepared) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        setPrepared(null);
        return;
      }
      if (event.key !== "Tab") return;
      const buttons = [...(dialogRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
      const first = buttons[0];
      const last = buttons.at(-1);
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [prepared]);

  const prepare = async (): Promise<void> => {
    if (preparing) return;
    setPreparing(true);
    try {
      setPrepared(await prepareProjectShare());
    } catch {
      showToast(t("share.prepareFailed"), "error");
    } finally {
      setPreparing(false);
    }
  };

  const share = async (): Promise<void> => {
    if (!prepared || sharing) return;
    setSharing(true);
    try {
      const result = await shareOrDownloadProject(prepared);
      if (result === "shared") showToast(t("share.shared"), "success");
      if (result === "downloaded") showToast(t("share.downloaded"), "success");
      setPrepared(null);
    } catch {
      showToast(t("share.failed"), "error");
    } finally {
      setSharing(false);
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        className={className}
        type="button"
        title={preparing ? t("file.preparingShare") : t("share.action")}
        aria-label={preparing ? t("file.preparingShare") : t("share.action")}
        disabled={preparing}
        onClick={() => void prepare()}
      >
        <Share2 size={14} aria-hidden="true" />
      </button>

      {prepared ? (
        <div className={s.backdrop} onPointerDown={() => setPrepared(null)}>
          <section
            ref={dialogRef}
            className={s.dialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="project-share-title"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <h2 id="project-share-title">{t("share.dialogTitle")}</h2>
            <p>
              {canShareProjectFile(prepared)
                ? t("share.systemDescription")
                : t("share.downloadDescription")}
            </p>
            <div className={s.actions}>
              <button type="button" disabled={sharing} onClick={() => setPrepared(null)}>
                {t("common.cancel")}
              </button>
              <button
                ref={actionRef}
                className={s.primary}
                type="button"
                disabled={sharing}
                aria-busy={sharing}
                onClick={() => void share()}
              >
                {canShareProjectFile(prepared)
                  ? t("share.systemAction")
                  : t("share.downloadAction")}
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </>
  );
}
