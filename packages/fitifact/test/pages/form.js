// An upload page as they usually are. It knows nothing about Fitifact apart from the first line.
import "../../dist/auto.js";
import * as fitifact from "../../dist/index.js";

const check = ({ type, size }) => ["image/jpeg", "image/png"].includes(type) && size <= 2_000_000;

window.heard = [];
window.sent = [];
for (const form of document.forms) {
  form.photo.addEventListener("input", () => window.heard.push(`${form.id} input`));
  form.photo.addEventListener("change", ({ target }) => {
    window.heard.push(`${form.id} change`);
    const files = [...target.files];
    form.querySelector("output").value = !files.length
      ? ""
      : files.every(check)
        ? `Accepted ${files.map(({ name }) => name).join(", ")}`
        : "Only JPEG or PNG photos under 2 MB";
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(form, event.submitter);
    window.sent.push([form.id, data.get("how"), ...data.getAll("photo").map(({ name }) => name)].join(" "));
  });
}
window.fitifact = fitifact;
