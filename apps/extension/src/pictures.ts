// Small pictures of the files that the card is about.

/** Enough for the largest place on the card, on a dense screen. */
const WIDEST = 640;
const TALLEST = 400;

type Picture = Promise<HTMLCanvasElement | null>;
const drawn = new WeakMap<Blob, Picture>();

/** Draws a photo, or a moment of a video. Null when the browser can't show it. */
export function pictureOf(file: Blob, isVideo = false): Picture {
  let picture = drawn.get(file);
  if (!picture) drawn.set(file, (picture = (isVideo ? ofVideo(file) : ofPhoto(file)).catch(() => null)));
  return picture;
}

async function ofPhoto(file: Blob): Picture {
  const bitmap = await createImageBitmap(file);
  const picture = small(bitmap, bitmap.width, bitmap.height);
  bitmap.close();
  return picture;
}

async function ofVideo(file: Blob): Picture {
  const video = document.createElement("video");
  const url = URL.createObjectURL(file);
  try {
    await new Promise((resolve, reject) => {
      video.onseeked = resolve;
      video.onerror = reject;
      // The very first moment is often black.
      video.onloadedmetadata = () => (video.currentTime = Math.min(1, (video.duration || 0) / 2));
      video.muted = true;
      video.src = url;
    });
    return video.videoWidth ? small(video, video.videoWidth, video.videoHeight) : null;
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

function small(source: CanvasImageSource, width: number, height: number): HTMLCanvasElement {
  const scale = Math.min(WIDEST / width, TALLEST / height);
  const picture = blank(width * scale, height * scale);
  const paper = picture.getContext("2d")!;
  // A tiny one shows its pixels instead of a blur.
  paper.imageSmoothingEnabled = scale < 8;
  paper.imageSmoothingQuality = "high";
  paper.drawImage(source, 0, 0, picture.width, picture.height);
  return picture;
}

function blank(width: number, height: number): HTMLCanvasElement {
  return Object.assign(document.createElement("canvas"), {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
  });
}

/** Stands in for a photo that the browser can't show, in its shape, so that there is something to crop. */
export function standIn(width: number, height: number): HTMLCanvasElement {
  const scale = Math.min(WIDEST / width, TALLEST / height);
  const picture = blank(width * scale, height * scale);
  const paper = picture.getContext("2d")!;
  paper.fillStyle = "#8a9690";
  paper.fillRect(0, 0, picture.width, picture.height);
  return picture;
}
