// The same form twice. Only the import of useDropzone differs.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { useDropzone as useTheirs } from "react-dropzone";
import * as fitifact from "../../dist/index.js";
import { fitOf, useDropzone } from "../../dist/react-dropzone.js";

const extra = JSON.parse(new URLSearchParams(location.search).get("options") ?? "{}");

function Zone({ id, use }) {
  const zone = use({
    accept: { "image/jpeg": [".jpg", ".jpeg"], "image/png": [] },
    maxSize: 2_000_000,
    ...extra,
    ...(window.read && { getFilesFromEvent: window.read }),
    onDrop: (accepted) => window.heard.push([id, ...accepted.map(({ name }) => name)].join(" ")),
  });
  const drag = ["isDragAccept", "isDragReject", "isDragUnknown"].find((state) => zone[state]);
  return (
    <div {...zone.getRootProps({ id })}>
      <input {...zone.getInputProps()} />
      <i>{drag}</i>
      <b>{zone.isProcessing && "Working"}</b>
      <ul>
        {zone.acceptedFiles.map((file) => (
          <li key={file.path ?? file.name}>
            Accepted {file.path ?? file.name}. {fitOf(file)?.changes[0]}
          </li>
        ))}
        {zone.fileRejections.map(({ file, errors }) => (
          <li key={file.path}>
            Refused {file.path}: {errors.map(({ code }) => code).join(" ")}. {fitOf(file)?.problem?.message}
          </li>
        ))}
      </ul>
    </div>
  );
}

window.heard = [];
window.fitifact = fitifact;
createRoot(document.querySelector("#app")).render(
  <StrictMode>
    <Zone id="plain" use={useTheirs} />
    <Zone id="fitted" use={useDropzone} />
  </StrictMode>,
);
