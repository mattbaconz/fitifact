import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  DesktopDownload,
  DiscordIntro,
  ProductExamples,
  ProductIntro,
  ProductProof,
} from "./components/ProductIntro";
import { RequirementsPanel } from "./components/RequirementsPanel";
import { ResultPanel } from "./components/ResultPanel";
import { SettingsDrawer } from "./components/SettingsDrawer";
import { SetupDialog } from "./components/SetupDialog";
import { moodOf, Stage, type View } from "./components/Stage";
import { BrandMark, MenuIcon } from "./icons";
import { FAMILY_LABEL, profilePlainSummary } from "./lib/destinations";
import { desktopGuideHref, publicDocsHref } from "./lib/docs-url";
import { summarizeTarget } from "./lib/target-summary";
import { SetupSheet } from "./SetupSheet";
import { useFitifactSession } from "./useFitifactSession";

// A destination page ships its guide as static HTML after #root, so it is readable
// before the app boots; the app moves that node into place below the scene.
const DISCORD_PAGE = document.documentElement.dataset.for === "discord";
const pageGuide = document.getElementById("page-guide");

function PageGuide() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (pageGuide) ref.current?.append(pageGuide);
  }, []);
  return pageGuide ? <div ref={ref} className="page-guide-slot" /> : null;
}

export function App() {
  const session = useFitifactSession();
  const {
    resultReady,
    showWork,
    focusPasteOverride,
    sidebarOpen,
    setSidebarOpen,
    notice,
    setNotice,
    state,
    setDragging,
    onDrop,
    desktop,
    useSampleImage,
    target,
    targetDirty,
    confirmedConstraintsJson,
    desktopTarget,
    activeFamily,
    setupOpen,
    setSetupOpen,
    setup,
    doctor,
    setSetup,
    commitSetup,
    refreshDoctor,
  } = session;
  const mood = moodOf(session);
  // The form ticks two formats when no rule names one, but until someone edits it, any format passes.
  const anyFormat = !targetDirty && confirmedConstraintsJson?.includes('"image.format"') === false;
  const [view, setView] = useState<View>("after");
  // Once a destination is set, its form folds to one line, unless the person opened it.
  const [expanded, setExpanded] = useState(false);
  const chosen = Boolean(target || desktopTarget);
  const open = expanded || !chosen;
  const form = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    // A result folds the form. Losing one doesn't: that's what an edit in the open form does.
    if (resultReady) setExpanded(false);
    setView("after");
  }, [resultReady]);
  useLayoutEffect(() => {
    // The button that was pressed folds away, so the line takes the focus.
    if (!open && form.current?.contains(document.activeElement)) form.current.querySelector("summary")?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (showWork) {
      window.scrollTo({ top: 0 });
      document.getElementById("top")?.focus({ preventScroll: true });
    }
  }, [showWork]);
  useEffect(() => {
    if (state !== "adapted") return;
    const frame = requestAnimationFrame(() => {
      const heading = document.getElementById("status-title");
      heading?.focus({ preventScroll: true });
      // The photo stays in view where there is room for all three.
      for (const part of [document.querySelector(".result-actions"), heading]) part?.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
    return () => cancelAnimationFrame(frame);
  }, [state]);
  function changeRequirements() {
    setExpanded(true);
    focusPasteOverride();
  }
  return (
    <div
      className={`app-shell ${showWork ? "has-file" : "is-idle"}`}
      // A file can be dropped anywhere on the page.
      onDragOver={(event) => {
        event.preventDefault();
        if (state !== "processing" && !desktop) setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <a className="skip-link" href="#top">
        Skip to workspace
      </a>
      <header className="site-header" inert={sidebarOpen}>
        <a
          className="wordmark"
          href={import.meta.env.BASE_URL}
          aria-label="Fitifact home"
        >
          <BrandMark className="brand-mark" />
          <span>Fitifact</span>
        </a>
        <nav className="desktop-nav" aria-label="Main navigation">
          <a
            href={
              showWork
                ? `${publicDocsHref()}plans-and-reports/`
                : "#how-it-works"
            }
          >
            How it works
          </a>
          <a href={publicDocsHref()}>Docs</a>
          <a href={showWork || desktop ? desktopGuideHref() : "#download"}>
            Downloads
          </a>
        </nav>
        <button
          type="button"
          className="ft-btn ft-btn-secondary menu-button"
          aria-label="Settings and navigation"
          aria-expanded={sidebarOpen}
          aria-controls="app-sidebar"
          onClick={() => setSidebarOpen((open) => !open)}
        >
          <MenuIcon /> <span>Settings</span>
        </button>
      </header>
      {notice ? (
        <div className="global-notice" role="status">
          {notice}
          <button
            type="button"
            className="ft-btn ft-btn-text"
            onClick={() => setNotice("")}
          >
            Dismiss
          </button>
        </div>
      ) : null}
      <main id="top" tabIndex={-1} inert={sidebarOpen}>
        <div className="scene" data-mood={mood} data-file={showWork || undefined}>
          {showWork ? null : DISCORD_PAGE ? (
            <DiscordIntro
              cap={setup.discordCap}
              onCap={(discordCap) => commitSetup({ ...setup, discordCap })}
            />
          ) : (
            <ProductIntro />
          )}
          {/* It stays in its place in the tree, so that the frame can grow into the photo. */}
          <Stage session={session} mood={mood} view={view} />
          {showWork ? (
            <div className="words">
              <h1 className="visually-hidden">Adapt a file</h1>
              <div className="requirements-column">
                <details ref={form} className="requirements-disclosure" open={open}>
                  <summary
                    hidden={!chosen}
                    onClick={(event) => {
                      event.preventDefault();
                      setExpanded(!open);
                    }}
                  >
                    <strong>{activeFamily ? FAMILY_LABEL[activeFamily] : "Your requirements"}</strong>
                    <span className="fold-rules target-summary">
                      {target
                        ? summarizeTarget(anyFormat ? { ...target, formats: [] } : target)
                        : desktopTarget?.profile
                          ? profilePlainSummary(desktopTarget.profile, setup.discordCap)
                          : desktopTarget && "Custom media constraints"}
                    </span>
                    <span className="fold-action">{open ? "Close" : "Change"}</span>
                  </summary>
                  {/* It never folds under the hands of someone who is typing. */}
                  <div onInput={() => setExpanded(true)}>
                    <RequirementsPanel
                      session={session}
                      changeRequirements={changeRequirements}
                      fold={() => setExpanded(false)}
                    />
                  </div>
                </details>
              </div>
              <ResultPanel
                session={session}
                changeRequirements={changeRequirements}
                view={view}
                setView={setView}
              />
            </div>
          ) : null}
        </div>
        {showWork ? null : (
          <>
            {DISCORD_PAGE ? (
              <PageGuide />
            ) : (
              <ProductExamples
                onSample={(scenario) => void useSampleImage(scenario)}
                disabled={state === "processing"}
              />
            )}
            {desktop ? null : (
              <>
                <ProductProof />
                <DesktopDownload />
              </>
            )}
          </>
        )}
      </main>
      <footer className="site-footer" inert={sidebarOpen}>
        <span>
          Fitifact <span className="muted">/</span> Minimum change. Verified
          fit.
        </span>
        <nav aria-label="Footer">
          <a href={publicDocsHref()}>Docs</a>
          <a href="https://github.com/mattbaconz/fitifact">GitHub</a>
          <a href={`${publicDocsHref()}privacy-and-limitations/`}>Privacy</a>
        </nav>
        <p>Local · nothing is uploaded</p>
      </footer>
      {setupOpen ? (
        <SetupDialog onClose={() => setSetupOpen(false)}>
          <SetupSheet
            setup={setup}
            doctor={doctor}
            confirmLabel="Save preferences"
            onChange={setSetup}
            onConfirm={() => {
              commitSetup(setup, true);
              setSetupOpen(false);
            }}
            onDismiss={() => setSetupOpen(false)}
            onRecheck={refreshDoctor}
          />
        </SetupDialog>
      ) : null}
      <SettingsDrawer session={session} />
    </div>
  );
}
