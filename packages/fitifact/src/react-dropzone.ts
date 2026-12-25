/**
 * react-dropzone's `useDropzone`, with photos made to fit before it checks them:
 *
 *   import { useDropzone } from "fitifact/react-dropzone";
 *
 * Its own `accept` and `maxSize` say what has to fit, and its own checks still have the last word.
 */
import { fromEvent, type FileWithPath } from "file-selector";
import { useEffect, useRef, type MouseEvent } from "react";
import {
  ErrorCode,
  useDropzone as useTheirs,
  type DropzoneInputProps,
  type DropzoneOptions,
  type DropzoneState,
} from "react-dropzone";
import { formatsFor, offerEveryPhoto, takesNameOf, tokensOf, typeOf } from "./accept.js";
import { fitOrKeep, type FittedFile } from "./fitted.js";
import type { FitOptions } from "./index.js";

export * from "react-dropzone";
export type { FittedFile };

/** The options of react-dropzone, with two more limits and a say in every change. */
export type FittingDropzoneOptions = DropzoneOptions & Pick<FitOptions, "maxWidth" | "maxHeight" | "onPlan">;

const results = new WeakMap<File, FittedFile>();

/** What was done to a file that came through this drop zone, or why it could not be made to fit. */
export function fitOf(file: File): FittedFile | undefined {
  return results.get(file);
}

export function useDropzone(options: FittingDropzoneOptions = {}): DropzoneState {
  const { maxWidth, maxHeight, onPlan, getFilesFromEvent = fromEvent, validator, ...theirs } = options;
  const { maxSize, maxFiles, multiple } = theirs;
  const running = useRef<AbortController>(undefined);
  /** The files of a choice that holds more than the drop zone takes. */
  const crowd = useRef<File[]>([]);
  useEffect(() => () => running.current?.abort(), []);

  const zone: DropzoneState = useTheirs({
    ...theirs,
    async getFilesFromEvent(event) {
      const accept = zone.getInputProps<DropzoneInputProps>().accept;
      if ("type" in event && event.type.startsWith("drag")) {
        const found = await getFilesFromEvent(event);
        return found.map((item) => (isDragged(item) ? onceFitted(item, accept) : item));
      }

      // Before the files are read, because a large folder may take longer than the choice after it.
      running.current?.abort();
      const { signal } = (running.current = new AbortController());
      const maxBytes = maxSize && Number.isFinite(maxSize) ? Math.floor(maxSize) : undefined;
      const files: File[] = [];
      try {
        const found = (await getFilesFromEvent(event)) as File[];
        signal.throwIfAborted();
        // react-dropzone refuses them all when there are too many, so none is changed first.
        const wanted = found.filter((file) => looksWanted(file, tokensOf(accept)));
        crowd.current = wanted.length > (multiple === false ? 1 : maxFiles || Infinity) ? found : [];
        if (crowd.current.length) return found;
        for (const original of found) {
          const result = await fitOrKeep(original, { accept, maxBytes, maxWidth, maxHeight, onPlan, signal });
          results.set(result.file, result);
          files.push(withPath(result));
        }
      } catch (error) {
        // Newer files took over, or the page is gone. Nobody is waiting for these any more, and
        // older versions of react-dropzone would report them all the same.
        if (signal.aborted) return new Promise<never>(() => {});
        throw error;
      }
      return files;
    },
    validator(file) {
      // Without this, a HEIC photo would only hear that it has the wrong type.
      if (crowd.current.includes(file)) return { code: ErrorCode.TooManyFiles, message: "Too many files" };
      // react-dropzone can't measure pixels, so a photo that broke those limits would slip through.
      const problem = maxWidth || maxHeight ? fitOf(file)?.problem : undefined;
      return problem ? { code: problem.code, message: problem.message } : (validator?.(file) ?? null);
    },
  });

  // With any validator react-dropzone won't say yes during a drag, but this one only counts files.
  const sure = zone.isDragUnknown && !validator && !maxWidth && !maxHeight;
  return {
    ...zone,
    ...(sure && { isDragAccept: true, isDragUnknown: false }),
    getInputProps: (props) =>
      zone.getInputProps({
        ...props!,
        onClick(event: MouseEvent<HTMLInputElement>) {
          props?.onClick?.(event);
          offerEveryPhoto(event.currentTarget);
        },
      }),
  };
}

/** A file that the drop zone takes, or a photo that could become one. */
function looksWanted(file: File, tokens: string[]): boolean {
  const ending = /\.[^.]*$/.exec(file.name.toLowerCase())?.[0] ?? "";
  return takesNameOf(file, tokens) || formatsFor([file.type, ending]).length > 0;
}

/** While files are still being dragged, a page sees their types but not the files. */
function isDragged(item: File | DataTransferItem): item is DataTransferItem {
  return "kind" in item;
}

/** Shows a photo as what it would become, so the drop zone says yes to HEIC while it is dragged. */
function onceFitted(item: DataTransferItem, accept: string | undefined): DataTransferItem {
  const target = formatsFor(tokensOf(accept)).find((format) => ["jpeg", "png", "webp"].includes(format));
  if (!target || !item.type || !formatsFor([item.type]).length) return item;
  return { kind: item.kind, type: typeOf(target) } as DataTransferItem;
}

/** react-dropzone gives files a path, which many pages show as the name. */
function withPath({ file, original }: FittedFile): File {
  const { relativePath } = original as Partial<FileWithPath>;
  if (file === original || !relativePath) return file;
  const value = relativePath.replace(/[^/]*$/, file.name);
  return Object.defineProperties(file, {
    path: { value, enumerable: true },
    relativePath: { value, enumerable: true },
  });
}
