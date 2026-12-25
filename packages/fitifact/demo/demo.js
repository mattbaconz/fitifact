// Both forms run the code below, and none of it knows about Fitifact. This line and two attributes in
// the HTML are all that the second form needs.
import "../dist/auto.js";
import { fit } from "../dist/index.js";

const TYPES = { "image/jpeg": "JPEG", "image/png": "PNG" };
const LIMIT = 2_000_000;

for (const form of document.forms) form.photo.addEventListener("change", () => check(form));

function check(form) {
  const [file] = form.photo.files;
  const kind = file && (TYPES[file.type] ?? file.name.split(".").pop().toUpperCase());
  const rules = file && [
    [file.type in TYPES, kind],
    [file.size <= LIMIT, `${(Math.ceil(file.size / 10_000) / 100).toFixed(2)} MB`],
  ];
  const verdict = !file ? "No photo" : rules.every(([passes]) => passes) ? "Accepted" : "Refused";
  form.dataset.verdict = verdict;
  form.querySelector("output").value = verdict;
  form.querySelector(":scope > p").hidden = verdict !== "Refused";
  form.querySelectorAll("li").forEach((row, at) => {
    const [passes, value] = rules?.[at] ?? [];
    row.className = passes === undefined ? "" : passes ? "ft-tone-success" : "ft-tone-danger";
    row.querySelector("use").setAttribute("href", passes === undefined ? "#open" : passes ? "#yes" : "#no");
    row.querySelector("b").textContent = value ?? "";
  });

  const [kindInBox, picture] = form.querySelectorAll(".box b, .box img");
  URL.revokeObjectURL(picture.src);
  kindInBox.textContent = kind;
  kindInBox.hidden = !file;
  picture.hidden = true;
  picture.onload = () => (picture.hidden = false);
  if (file) picture.src = URL.createObjectURL(file);
}

/** Gives a photo to both forms, the way a page's own drop area does. */
function give(file) {
  const choice = new DataTransfer();
  choice.items.add(file);
  for (const { photo } of document.forms) {
    photo.files = choice.files;
    photo.dispatchEvent(new Event("change", { bubbles: true }));
  }
  document.querySelector(".forms").scrollIntoView({ block: "nearest" });
}

// The page has one sample. The other two are made from it.
const iphone = async () => new File([await (await fetch("IMG_4821.HEIC")).blob()], "IMG_4821.HEIC");
const asJpeg = async (maxBytes) => (await fit(await iphone(), { accept: "image/jpeg", maxBytes })).file;
const SAMPLES = { iphone, large: () => asJpeg(), fits: () => asJpeg(LIMIT / 2) };

for (const button of document.querySelectorAll("[data-sample]")) {
  button.addEventListener("click", async () => {
    button.ariaBusy = "true";
    try {
      give(await SAMPLES[button.dataset.sample]());
    } finally {
      button.ariaBusy = null;
    }
  });
}
document.querySelector("#own").addEventListener("change", ({ target }) => {
  if (target.files.length) give(target.files[0]);
  target.value = "";
});
