// The toolbar popup. A click on Fitifact's button lets it read this one page, so opening the popup
// is what switches photos on. It lists the upload boxes of the page with what each one asks for.
import { aura } from "../../../web/src/lib/aura";
import type { DiscordCap } from "../../../web/src/lib/destinations";
import { ImageWorkerClient } from "../../../web/src/worker/client";
import type { Box } from "./content";
import { compiler, quoted } from "./photos";
import { isOpen, plainWords, ruleFor } from "./rules";
import { fillPlans, savePlan } from "./sites";

/** A page with more boxes than this gets them checked as well, but not listed. */
const MOST_BOXES = 4;

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const power = byId<HTMLButtonElement>("power");
const boxes = byId("boxes");
const plan = byId<HTMLSelectElement>("plan");
const compile = compiler(new ImageWorkerClient());
const light = aura(byId<HTMLCanvasElement>("aura"), byId("photo"));

/** `on` is null where Fitifact can't run, so that there is nothing to switch. */
function say(title: string, detail: string, on: boolean | null) {
  byId("title").textContent = title;
  byId("detail").textContent = detail;
  power.hidden = on === null;
  power.ariaChecked = String(Boolean(on));
  byId("sheet").classList.toggle("off", !on);
  light.set(on ? "asks" : "stuck");
}

/** Runs in the page itself. Files that a script drops again have no entry, and some drop zones read nothing else. */
function giveEntries() {
  const own = DataTransferItem.prototype.webkitGetAsEntry;
  DataTransferItem.prototype.webkitGetAsEntry = function (this: DataTransferItem) {
    const entry = own.call(this);
    const file = entry ? null : this.getAsFile();
    if (!file) return entry;
    return {
      isFile: true,
      isDirectory: false,
      name: file.name,
      fullPath: `/${file.name}`,
      file: (done: (file: File) => void) => queueMicrotask(() => done(file)),
    } as unknown as FileSystemEntry;
  };
}

async function switchOn(tabId: number) {
  let found: Box[];
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: giveEntries });
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, func: () => globalThis.fitifact?.on() });
    found = result ?? [];
  } catch {
    // The browser keeps extensions off its own pages, its store, and a few more.
    return say("Can't run on this page", "Open the page with the upload box, then click Fitifact there.", null);
  }
  void chrome.action.setBadgeText({ tabId, text: "ON" });
  say(
    "On for this page",
    `${found.length ? "" : "No upload box here yet. "}Fitifact checks every photo you pick or drop here, before the page gets it.`,
    true,
  );
  boxes.replaceChildren(...(await Promise.all(found.slice(0, MOST_BOXES).map((box, index) => entry(tabId, box, index)))));
  boxes.hidden = !found.length;
}

async function switchOff(tabId: number) {
  await chrome.scripting.executeScript({ target: { tabId }, func: () => globalThis.fitifact?.off() });
  void chrome.action.setBadgeText({ tabId, text: "" });
  boxes.hidden = true;
  say("Off for this page", "Photos go to the page as they are.", false);
}

/** One upload box: what it asks for, in whose words, and what to do about it. */
async function entry(tabId: number, box: Box, index: number): Promise<HTMLElement> {
  const { rule, quotes } = await ruleFor(box, compile);
  const open = isOpen(rule);
  const item = document.createElement("li");
  const line = (tag: string, className: string, text: string) => {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = text;
    item.append(element);
  };
  line("h2", "box-name", box.name);
  line("p", "detail", open ? "The page doesn't say what it takes." : `Takes ${plainWords(rule)}`);
  if (quotes.length || box.typed) line("p", "quote", quotes.length ? quoted(quotes) : "Set by you");

  const actions = document.createElement("div");
  actions.className = "does";
  const action = (text: string, className: string, asked: "fit" | "rule") => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = text;
    button.addEventListener("click", async () => {
      await chrome.scripting.executeScript({
        target: { tabId },
        func: (index: number, asked: "fit" | "rule") => globalThis.fitifact?.open(index, asked),
        args: [index, asked],
      });
      window.close();
    });
    actions.append(button);
  };
  if (box.photo) action(`Fit ${box.photo}`, "ft-btn", "fit");
  action(open ? "Set the rule" : "Change the rule", "edit", "rule");
  item.append(actions);
  return item;
}

plan.addEventListener("change", () => void savePlan(plan.value as DiscordCap));
byId("open").addEventListener("click", () => {
  // getURL would give the passing address that pages get for the card, and Chrome opens no tab at that.
  void chrome.tabs.create({ url: "panel.html" });
  window.close();
});
void fillPlans(plan);
void chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  const tabId = tab?.id ?? -1;
  let on = true;
  power.addEventListener("click", () => {
    on = !on;
    void (on ? switchOn(tabId) : switchOff(tabId));
  });
  return switchOn(tabId);
});
