import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { DropIcon } from "../icons";
import { aura, type Mood } from "../lib/aura";
import { formatBytes } from "../lib/constraints";
import { fileNameFromPath } from "../lib/desktop";
import { containerLabel } from "../lib/desktop-engine";
import { desktopGuideHref, needsDesktopHandoff } from "../lib/docs-url";
import type { FitifactSession } from "../useFitifactSession";
import { RejectBlock } from "../useFitifactSession";
import { StatusIcon } from "./ResultPanel";

export type View = "before" | "after";

/** Mint is only for a file that met every rule. A result with a caveat keeps its own colors. */
export function moodOf({ dragging, state, showWork, resultReady, tone }: FitifactSession): Mood {
  if (dragging) return "opens";
  if (state === "processing") return showWork ? "works" : "checks";
  if (resultReady) return tone === "success" ? "fits" : "asks";
  return tone === "neutral" || tone === "info" ? "asks" : "stuck";
}

/** The frame is where a file is dropped, and then it is the photo itself, with the light around it. */
export function Stage({ session, mood, view }: { session: FitifactSession; mood: Mood; view: View }) {
  const {
    accept,
    cancel,
    chooseDesktopFile,
    chooseLabel,
    crop,
    cropPosition,
    desktop,
    downloadUrl,
    dragging,
    error,
    fileInputRef,
    heicPreviewMissing,
    inspectFacts,
    inspectFile,
    inspectingName,
    lastRejected,
    mediaAdapt,
    mediaArtifact,
    mediaPath,
    onDropKey,
    progress,
    resultReady,
    setCropPosition,
    showWork,
    sourceFile,
    sourceUrl,
    state,
    statusTitle,
    tone,
    useSampleImage,
  } = session;
  const canvas = useRef<HTMLCanvasElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const light = useRef<ReturnType<typeof aura> | null>(null);
  const [lit, setLit] = useState(false);
  const [photo, setPhoto] = useState<HTMLImageElement | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const processing = state === "processing";
  const adapted = state === "adapted" && !mediaArtifact ? downloadUrl : null;
  const shown = !showWork ? null : adapted && (view === "after" || !sourceUrl) ? adapted : sourceUrl;
  const name = sourceFile?.name ?? (mediaPath ? fileNameFromPath(mediaPath) : "");
  const made = state === "adapted" ? containerLabel(mediaAdapt?.validation?.artifact.container) : null;
  const cropping = crop && shown && !adapted && !processing ? crop : null;

  useEffect(() => {
    // The page comes first, then its light.
    const start = () => {
      light.current ??= aura(canvas.current!, frame.current!);
      setLit(true);
    };
    if (document.readyState === "complete") return start();
    addEventListener("load", start, { once: true });
    return () => removeEventListener("load", start);
  }, []);
  useEffect(() => {
    if (lit) light.current!.light(photo ? [photo] : []);
  }, [lit, photo, size]);
  useEffect(() => {
    if (lit) light.current!.set(mood);
  }, [lit, mood]);
  useEffect(() => {
    if (!shown) {
      setPhoto(null);
      setSize(null);
    }
  }, [shown]);

  function moveCrop(event: PointerEvent<HTMLElement>) {
    if (!cropping || !event.buttons) return;
    const box = event.currentTarget.getBoundingClientRect();
    const at = cropping.width < 1
      ? ((event.clientX - box.left) / box.width - cropping.width / 2) / (1 - cropping.width)
      : ((event.clientY - box.top) / box.height - cropping.height / 2) / (1 - cropping.height);
    const next = Math.round(Math.min(1, Math.max(0, at)) * 100);
    if (next !== cropPosition) setCropPosition(next);
  }

  const input = (
    <input
      hidden={desktop}
      id="image-file"
      ref={fileInputRef}
      className="visually-hidden"
      type="file"
      accept={accept}
      aria-describedby={showWork ? undefined : "image-help"}
      disabled={processing}
      onChange={(event) => {
        const file = event.currentTarget.files?.item(0);
        if (file) void inspectFile(file);
        event.currentTarget.value = "";
      }}
    />
  );
  const choose = (label: string, className: string) =>
    desktop ? (
      <button className={className} type="button" disabled={processing} onClick={() => void chooseDesktopFile()}>
        {label}
      </button>
    ) : (
      <label className={className} htmlFor="image-file">
        {label}
      </label>
    );

  return (
    <section
      className="stage"
      aria-label="Your file"
      style={
        size
          ? ({
              // The frame and the light behind it both take the photo's shape from here.
              "--ratio": size.width / size.height,
              "--natural": `${Math.max(size.width, 240)}px`,
              "--smooth": size.width < 40 ? "pixelated" : "auto",
            } as CSSProperties)
          : undefined
      }
    >
      <canvas ref={canvas} className="aura" aria-hidden="true" />
      <div
        ref={frame}
        className={`frame${size ? " has-photo" : ""}${showWork ? "" : " is-glass drop-zone drop-zone-hero"}${dragging ? " is-dragging" : ""}`}
        {...(showWork
          ? null
          : {
              role: "group",
              "aria-label": "Drop a file",
              "aria-disabled": processing || undefined,
              tabIndex: processing ? -1 : 0,
              onKeyDown: onDropKey,
            })}
      >
        {showWork ? (
          <>
            <div
              className={`photo${cropping ? " is-cropping" : ""}`}
              onPointerDown={(event) => {
                if (!cropping) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                moveCrop(event);
              }}
              onPointerMove={moveCrop}
            >
              {shown ? (
                <img
                  className="file-thumb"
                  src={shown}
                  draggable={false}
                  alt={shown === adapted ? `The adapted ${name || "image"}` : `Preview of ${name || "selected image"}`}
                  onLoad={({ currentTarget: image }) => {
                    setPhoto(image);
                    setSize({ width: image.naturalWidth || 1, height: image.naturalHeight || 1 });
                  }}
                />
              ) : (
                <span className="file-tile" aria-hidden="true">
                  {made ?? (name.includes(".") ? name.split(".").pop()!.slice(0, 5) : "File")}
                </span>
              )}
              {cropping ? (
                <span
                  className="crop-mask"
                  aria-hidden="true"
                  style={{
                    left: `${cropping.x * 100}%`,
                    top: `${cropping.y * 100}%`,
                    width: `${cropping.width * 100}%`,
                    height: `${cropping.height * 100}%`,
                  }}
                />
              ) : null}
            </div>
            {/* The words beside the photo say what the ring and the badge show. */}
            <svg className="trace" aria-hidden="true" style={{ strokeDashoffset: mood === "fits" ? 0 : 100 - (processing ? (progress?.percent ?? 0) : 0) }}>
              <rect pathLength="100" />
            </svg>
            <svg className="badge" viewBox="0 0 24 24" aria-hidden="true" data-on={resultReady || mood === "stuck" || undefined}>
              <path d={mood === "fits" ? "m5 12.5 4.5 4.5L19 7.5" : "M12 5v8.5m0 5v.01"} />
            </svg>
          </>
        ) : processing ? (
          <div className="inspecting" role="status" aria-labelledby="inspect-title">
            <h2 id="inspect-title">{inspectingName ? `Inspecting ${inspectingName}` : "Inspecting your file"}</h2>
            <p>{progress?.stage ?? "Reading the file locally"}</p>
            <progress aria-label="Processing file" />
            {!mediaPath ? (
              <button type="button" className="ft-btn ft-btn-secondary" onClick={() => void cancel()}>
                Cancel processing
              </button>
            ) : null}
          </div>
        ) : (
          <div className="invitation">
            <DropIcon className="drop-glyph" />
            <p>Drop a file</p>
            {choose(chooseLabel, "ft-btn button-label")}
            {input}
          </div>
        )}
      </div>

      {showWork ? (
        <>
          <div className="file-line">
            <div className="file-row">
              <strong>{name}</strong>
              {/* A dot can end a line, but never starts one. */}
              <span className="ft-numeric">
                {(inspectFacts ?? formatBytes(sourceFile?.size ?? 0)).replaceAll(" · ", "\u00a0· ")}
              </span>
              {heicPreviewMissing ? <span>Preview unavailable for this phone photo.</span> : null}
            </div>
            <div
              className="drop-zone drop-zone-compact"
              role="group"
              aria-label="Replace file"
              aria-disabled={processing}
              tabIndex={0}
              onKeyDown={onDropKey}
            >
              {choose("Choose another file", "ft-btn ft-btn-text button-label")}
              {input}
            </div>
          </div>
          <p className="local-note">On this device · original preserved</p>
          {lastRejected ? (
            <RejectBlock
              name={lastRejected.name}
              message={lastRejected.message}
              offerDesktop={!desktop && needsDesktopHandoff(lastRejected.message)}
            />
          ) : null}
        </>
      ) : (
        <>
          <div className="idle-status" role="status" aria-live="polite">
            {state !== "idle" && !processing ? (
              <div className={`idle-result tone-${tone}`}>
                <StatusIcon tone={tone} />
                <h2 className="status-title">{statusTitle}</h2>
                {lastRejected ? (
                  <RejectBlock
                    name={lastRejected.name}
                    message={lastRejected.message}
                    offerDesktop={!desktop && needsDesktopHandoff(lastRejected.message)}
                  />
                ) : error ? (
                  <p className="error-copy">{error.message}</p>
                ) : null}
              </div>
            ) : null}
          </div>
          <button
            className="ft-btn ft-btn-text drop-sample"
            type="button"
            onClick={() => void useSampleImage()}
            disabled={processing}
          >
            <span>Try a sample image</span> <span aria-hidden="true">↗</span>
          </button>
          <p id="image-help" className="formats">
            {desktop
              ? "Photos, video, and audio · JPEG PNG WebP HEIC TIFF BMP GIF · MP4 MOV WebM MKV · MP3 WAV FLAC M4A"
              : "Photos and video · JPEG PNG WebP HEIC TIFF BMP GIF · MP4 MOV WebM MKV · photos up to 32 MiB or 25 megapixels"}
            {desktop ? null : (
              <>
                {" · "}
                <a href={desktopGuideHref()}>Audio and HDR video on desktop.</a>
              </>
            )}
          </p>
        </>
      )}
    </section>
  );
}
