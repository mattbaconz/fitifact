// The libraries that many sites build their upload boxes with, each set up the way its own guide
// shows, for JPEG photos of up to 500 KB. libraries.spec.ts bundles this into a page and names the
// library in the page's address.
import Uppy from "@uppy/core";
import "@uppy/core/css/style.min.css";
import Dashboard from "@uppy/dashboard";
import "@uppy/dashboard/css/style.min.css";
import Dropzone from "dropzone";
import "dropzone/dist/dropzone.css";
import { defineFilePond } from "filepond";
import { locale } from "filepond/locales/en-gb.js";
import * as FilePond4 from "filepond4";
import "filepond4/dist/filepond.css";
import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { useDropzone } from "react-dropzone";

const LIMIT = 500_000;
/** What the library let in, and what it turned down. */
const got: File[][] = [];
const refused: string[] = [];
Object.assign(window, { got, refused });

const app = document.getElementById("app")!;

const libraries: Record<string, () => void> = {
  "react-dropzone"() {
    const Zone = () => {
      const { getRootProps, getInputProps } = useDropzone({
        accept: { "image/jpeg": [".jpg", ".jpeg"] },
        maxSize: LIMIT,
        onDropAccepted: (files) => got.push([...files]),
        onDropRejected: (all) => refused.push(...all.map(({ errors }) => errors[0].message)),
      });
      return h(
        "div",
        { ...getRootProps(), id: "zone", style: { padding: 40, border: "2px dashed" } },
        h("input", getInputProps()),
        h("p", null, "Drag a photo here, or click to choose one"),
        h("em", null, "JPG only, max 500 KB"),
      );
    };
    createRoot(app).render(h(Zone));
  },

  dropzone() {
    app.innerHTML = `<form action="/upload" class="dropzone" id="zone"><div class="dz-message">Drop a photo here or click to upload.<br>JPG, up to 500 KB.</div></form>`;
    const zone = new Dropzone("#zone", {
      autoProcessQueue: false,
      acceptedFiles: ".jpg,.jpeg",
      filesizeBase: 1000,
      maxFilesize: LIMIT / 1_000_000,
      accept: (file, done) => {
        got.push([file]);
        done();
      },
    });
    zone.on("error", (_file, message) => refused.push(String(message)));
  },

  filepond() {
    app.innerHTML = `<label for="photo">Photo</label>
<file-pond accept="image/jpeg" max-size="500KB"><input id="photo" type="file"></file-pond>
<p>JPG, up to 500 KB</p>`;
    defineFilePond({ locale });
    let last = 0;
    document.querySelector("file-pond")!.addEventListener("entrieschange", (event) => {
      const [entry] = (event as CustomEvent<Array<{ file?: File }>>).detail;
      // It tells about the same file again with every step it takes.
      if (!entry?.file || entry.file.size === last) return;
      last = entry.file.size;
      if (last > LIMIT) refused.push(entry.file.name);
      else got.push([entry.file]);
    });
  },

  filepond4() {
    app.innerHTML = `<label for="photo">Photo</label><div id="zone"><input id="photo" type="file" accept="image/jpeg"></div><p>JPG, up to 500 KB</p>`;
    FilePond4.create(document.querySelector("input")!, {
      beforeAddFile: ({ file }) => {
        const fits = file.size <= LIMIT;
        if (fits) got.push([file as File]);
        else refused.push(file.name);
        return fits;
      },
    });
  },

  uppy() {
    app.innerHTML = `<button id="open" type="button">Add a photo</button>`;
    const uppy = new Uppy({ restrictions: { allowedFileTypes: [".jpg", ".jpeg"], maxFileSize: LIMIT } });
    uppy.use(Dashboard, { trigger: "#open", note: "JPG only, up to 500 KB" });
    uppy.on("file-added", ({ data }) => got.push([data as File]));
    uppy.on("restriction-failed", (_file, error) => refused.push(error.message));
  },
};

libraries[new URLSearchParams(location.search).get("with")!]();
