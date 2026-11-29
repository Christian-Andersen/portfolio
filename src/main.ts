import { type Column, columns, panels, site } from "./content.ts";
import { requireElement } from "./dom.ts";
import { GazeController, type GazeState } from "./gaze.ts";

import "./styles.css";

const grid = requireElement<HTMLElement>("#index-grid");
const panelDialog = requireElement<HTMLDialogElement>("#panel-dialog");
const panelKicker = requireElement<HTMLElement>("#panel-kicker");
const panelTitle = requireElement<HTMLElement>("#panel-title");
const panelBody = requireElement<HTMLElement>("#panel-body");
const panelClose = requireElement<HTMLButtonElement>("#panel-close");
const toggle = requireElement<HTMLButtonElement>("#gaze-toggle");
const toggleLabel = requireElement<HTMLElement>("#gaze-toggle-label");
const calibrate = requireElement<HTMLButtonElement>("#calibrate");
const statusPill = requireElement<HTMLElement>("#gaze-status");
const statusText = requireElement<HTMLElement>("#gaze-status-text");
const notice = requireElement<HTMLElement>("#gaze-notice");
const noticeText = requireElement<HTMLElement>("#gaze-notice-text");
const noticeClose = requireElement<HTMLButtonElement>("#gaze-notice-close");

let noticeTimer = 0;
let lastPanelTrigger: HTMLElement | null = null;

function showNotice(message: string): void {
  noticeText.textContent = message;
  notice.hidden = false;
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => {
    notice.hidden = true;
  }, 12000);
}

function hideNotice(): void {
  notice.hidden = true;
  window.clearTimeout(noticeTimer);
}

noticeClose.addEventListener("click", hideNotice);

function fillColumn(element: HTMLElement, column: Column, label: string): void {
  element.className = "index-column";
  element.dataset["gazeTarget"] = column.id;

  const index = document.createElement("span");
  index.className = "column-index";
  index.textContent = column.index;

  const main = document.createElement("span");
  main.className = "column-main";

  const name = document.createElement("span");
  name.className = "column-label";
  name.textContent = column.label;

  const meta = document.createElement("span");
  meta.className = "column-meta";
  meta.textContent = column.meta;

  main.append(name, meta);

  const action = document.createElement("span");
  action.className = "column-action";
  action.textContent = label;

  element.append(index, main, action);
}

function createColumn(column: Column): HTMLElement {
  const action = column.action;

  if (action.type === "link") {
    const anchor = document.createElement("a");
    anchor.href = action.href;
    fillColumn(anchor, column, "ENTER ↗");
    return anchor;
  }

  const button = document.createElement("button");
  button.type = "button";
  button.addEventListener("click", () => {
    openPanel(action.panelId);
  });
  fillColumn(button, column, "OPEN →");
  return button;
}

function openPanel(panelId: string): void {
  const panel = panels.find((candidate) => candidate.id === panelId);

  if (!panel) {
    return;
  }

  if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
    lastPanelTrigger = document.activeElement;
  }

  panelKicker.textContent = panel.kicker;
  panelTitle.textContent = panel.title;
  panelBody.replaceChildren();

  for (const block of panel.blocks) {
    if (block.type === "paragraph") {
      const paragraph = document.createElement("p");
      paragraph.textContent = block.text;
      panelBody.append(paragraph);
      continue;
    }

    if (block.type === "list") {
      const list = document.createElement("ul");
      for (const item of block.items) {
        const listItem = document.createElement("li");
        listItem.textContent = item;
        list.append(listItem);
      }
      panelBody.append(list);
      continue;
    }

    const links = document.createElement("div");
    links.className = "panel-links";

    for (const link of block.links) {
      const anchor = document.createElement("a");
      anchor.href = link.href;
      anchor.textContent = link.label;
      if (link.external) {
        anchor.target = "_blank";
        anchor.rel = "noreferrer";
      }
      links.append(anchor);
    }

    panelBody.append(links);
  }

  if (!panelDialog.open) {
    panelDialog.showModal();
  }

  document.body.classList.add("has-dialog");
  panelClose.focus();
}

panelClose.addEventListener("click", () => {
  panelDialog.close();
});

panelDialog.addEventListener("click", (event) => {
  if (event.target === panelDialog) {
    panelDialog.close();
  }
});

panelDialog.addEventListener("close", () => {
  document.body.classList.remove("has-dialog");
  lastPanelTrigger?.focus();
  lastPanelTrigger = null;
});

function updateGazeUi(state: GazeState): void {
  toggle.disabled = state.busy;
  toggle.setAttribute("aria-pressed", String(state.enabled));
  toggleLabel.textContent = state.busy
    ? "GAZE NAV: STARTING…"
    : state.enabled
      ? "GAZE NAV: ON"
      : "GAZE NAV: OFF";

  calibrate.hidden = !state.enabled;
  calibrate.disabled = state.calibrating;
  calibrate.textContent = state.calibrating ? "CALIBRATING…" : "CALIBRATE";

  document.body.classList.toggle("gaze-on", state.enabled);
  document.body.classList.toggle("gaze-calibrated", state.calibrated);
  statusPill.dataset["state"] = state.status;
}

const gaze = new GazeController({
  video: requireElement<HTMLVideoElement>("#gaze-video"),
  reticle: requireElement<HTMLElement>("#reticle"),
  statusPill,
  statusText,
  calibrationDialog: requireElement<HTMLDialogElement>("#calibration-dialog"),
  notice: showNotice,
  onStateChange: updateGazeUi,
  onActivate: (element) => {
    element.click();
  },
});

toggle.addEventListener("click", () => {
  if (gaze.enabled) {
    gaze.disable();
    return;
  }

  hideNotice();
  void gaze.enable();
});

calibrate.addEventListener("click", () => {
  gaze.openCalibration();
});

grid.addEventListener("keydown", (event) => {
  const active = document.activeElement;

  if (!(active instanceof HTMLElement) || !active.classList.contains("index-column")) {
    return;
  }

  const items = [...grid.querySelectorAll<HTMLElement>(".index-column")];
  const currentIndex = items.indexOf(active);

  if (currentIndex < 0) {
    return;
  }

  let nextIndex = currentIndex;

  switch (event.key) {
    case "ArrowRight":
    case "ArrowDown":
      nextIndex = Math.min(items.length - 1, currentIndex + 1);
      break;
    case "ArrowLeft":
    case "ArrowUp":
      nextIndex = Math.max(0, currentIndex - 1);
      break;
    case "Home":
      nextIndex = 0;
      break;
    case "End":
      nextIndex = items.length - 1;
      break;
    default:
      return;
  }

  if (nextIndex === currentIndex) {
    return;
  }

  event.preventDefault();
  items[nextIndex]?.focus();
});

function applySiteContent(): void {
  for (const element of document.querySelectorAll<HTMLElement>("[data-site-name]")) {
    element.textContent = site.name;
  }

  for (const element of document.querySelectorAll<HTMLElement>("[data-site-subtitle]")) {
    element.textContent = site.subtitle;
  }

  const github = document.querySelector<HTMLAnchorElement>("[data-site-github]");
  if (github) {
    github.href = site.githubUrl;
  }

  const hint = document.querySelector<HTMLElement>("[data-footer-hint]");
  if (hint) {
    hint.textContent = site.footerHint;
  }
}

applySiteContent();

for (const column of columns) {
  grid.append(createColumn(column));
}

updateGazeUi(gaze.getState());
