/** What automatic mode and the drop zone share: a file is fitted, or handed on as it was. */
import { fit, FitError, type FitCheck, type FitOptions } from "./index.js";

export interface FittedFile {
  original: File;
  /** What the upload gets: the photo that fits, or the original when it was left alone. */
  file: File;
  changes: string[];
  checks: FitCheck[];
  /** Why the original was left alone although it does not fit. */
  problem?: FitError;
}

/** Fits a file, or keeps the original with the reason. It throws only when `signal` stops it. */
export async function fitOrKeep(original: File, options: FitOptions): Promise<FittedFile> {
  const leftAlone = { original, file: original, changes: [], checks: [] };
  try {
    const { file, changes, checks } = await fit(original, options);
    return { original, file, changes, checks };
  } catch (problem) {
    if (options.signal?.aborted) throw problem;
    // A mistake in the page, such as data-max-bytes="2MB" or an engine that its policy blocks, is for
    // its developer to see. The page still gets its file.
    const known = problem instanceof FitError;
    if (!known || ["unavailable", "failed"].includes(problem.code)) console.error(problem);
    return known && problem.code !== "declined" ? { ...leftAlone, problem } : leftAlone;
  }
}
