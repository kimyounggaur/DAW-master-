import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { ChevronDown, Clock3, FileDown, FilePlus2, FolderOpen, Save, SaveAll } from "lucide-react";
import { useProjectFileStore } from "@/state/projectFileStore";
import { t } from "@/i18n";
import {
  createNewProject,
  openProjectBundleFile,
  openRecentProject,
  refreshRecentProjects,
  saveProjectFile,
} from "@/storage/projectFileSession";
import s from "./FileMenu.module.css";

const recentDateFormatter = new Intl.DateTimeFormat("ko-KR", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function focusMenuItem(menu: HTMLDivElement | null, direction: 1 | -1): void {
  if (!menu) return;
  const items = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
  if (items.length === 0) return;
  const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
  const nextIndex =
    currentIndex < 0
      ? direction === 1
        ? 0
        : items.length - 1
      : (currentIndex + direction + items.length) % items.length;
  items[nextIndex]?.focus();
}

export function FileMenu() {
  const dirty = useProjectFileStore((state) => state.dirty);
  const currentFileName = useProjectFileStore((state) => state.currentFileName);
  const operationActive = useProjectFileStore((state) => state.operation !== null);
  const recentProjects = useProjectFileStore((state) => state.recentProjects);
  const recentLoading = useProjectFileStore((state) => state.recentLoading);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    void refreshRecentProjects();
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const onPointerDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const runAndClose = (action: () => unknown | Promise<unknown>): void => {
    setOpen(false);
    void action();
  };

  const onFileChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) runAndClose(() => openProjectBundleFile(file));
  };

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      rootRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      focusMenuItem(menuRef.current, 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      focusMenuItem(menuRef.current, -1);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const items = menuRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled)',
      );
      items?.[event.key === "Home" ? 0 : items.length - 1]?.focus();
    }
  };

  return (
    <div className={s.root} ref={rootRef}>
      <button
        className={s.trigger}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        title={currentFileName ?? t("file.menuTitle")}
        onClick={() => setOpen((visible) => !visible)}
      >
        {t("file.menu")}
        {dirty ? (
          <>
            <span className={s.dirtyDot} aria-hidden="true" />
            <span className={s.srOnly}>{t("file.unsavedChanges")}</span>
          </>
        ) : null}
        <ChevronDown size={13} aria-hidden="true" />
      </button>

      <input
        ref={inputRef}
        className={s.fileInput}
        type="file"
        accept=".flowdaw,application/x-flowdaw"
        onChange={onFileChange}
        tabIndex={-1}
        aria-hidden="true"
      />

      {open ? (
        <div
          className={s.menu}
          ref={menuRef}
          role="menu"
          aria-label={t("file.projectMenu")}
          onKeyDown={onMenuKeyDown}
        >
          <button
            type="button"
            role="menuitem"
            disabled={operationActive}
            onClick={() => runAndClose(createNewProject)}
          >
            <FilePlus2 size={15} aria-hidden="true" />
            <span>{t("file.newProject")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={operationActive}
            onClick={() => {
              setOpen(false);
              inputRef.current?.click();
            }}
          >
            <FolderOpen size={15} aria-hidden="true" />
            <span>{t("file.openFlowdaw")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={operationActive}
            onClick={() => runAndClose(() => saveProjectFile("save"))}
          >
            <Save size={15} aria-hidden="true" />
            <span>{t("file.save")}</span>
            <kbd>{t("file.saveShortcut")}</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={operationActive}
            onClick={() => runAndClose(() => saveProjectFile("save-as"))}
          >
            <SaveAll size={15} aria-hidden="true" />
            <span>{t("file.saveAs")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={operationActive}
            onClick={() => runAndClose(() => saveProjectFile("export"))}
          >
            <FileDown size={15} aria-hidden="true" />
            <span>{t("file.exportFlowdaw")}</span>
          </button>

          <div className={s.separator} role="separator" />
          <div className={s.sectionLabel} role="presentation">
            <Clock3 size={13} aria-hidden="true" />
            {t("file.recentProjects")}
          </div>
          {recentLoading ? <div className={s.empty}>{t("common.loading")}</div> : null}
          {!recentLoading && recentProjects.length === 0 ? (
            <div className={s.empty}>{t("file.noRecentProjects")}</div>
          ) : null}
          {!recentLoading
            ? recentProjects.map((project) => (
                <button
                  className={s.recentItem}
                  type="button"
                  role="menuitem"
                  key={project.id}
                  disabled={operationActive}
                  onClick={() => runAndClose(() => openRecentProject(project.id))}
                >
                  <span className={s.recentTitle}>{project.title}</span>
                  <span className={s.recentMeta}>
                    {t("file.recentMetadata", {
                      date: recentDateFormatter.format(project.updatedAt),
                      count: project.trackCount,
                    })}
                  </span>
                </button>
              ))
            : null}
        </div>
      ) : null}
    </div>
  );
}
