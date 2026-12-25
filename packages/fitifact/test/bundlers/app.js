// One small app for all bundlers: a marked upload box, and a drop zone on the older react-dropzone
// that most sites still use. It has no JSX, so no bundler needs a loader for it.
import "fitifact/auto";
import { fitOf, useDropzone } from "fitifact/react-dropzone";
import { createElement as h, useState } from "react";

export function App() {
  const [chosen, setChosen] = useState("");
  const zone = useDropzone({ accept: { "image/jpeg": [] }, maxSize: 2_000_000 });
  return h(
    "main",
    null,
    h("input", {
      id: "box",
      type: "file",
      accept: "image/jpeg",
      "data-fitifact": true,
      onChange: ({ target }) => setChosen(target.files[0]?.name),
    }),
    h("output", { id: "box-says" }, chosen),
    h("div", zone.getRootProps(), h("input", zone.getInputProps({ id: "zone" }))),
    h("output", { id: "zone-says" }, zone.acceptedFiles.map((file) => `${file.name}: ${fitOf(file)?.changes[0]}`)),
  );
}
