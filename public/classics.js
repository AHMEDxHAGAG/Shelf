"use strict";
// Public-only entry point. No account bootstrap, storage or private API client.
const $ = selector => document.querySelector(selector);
const dialog = $("dialog");
const search = $("input");
const subject = $("select");
const shelves = $("#shelves");
const chapters = $("#chapters");
const article = $("article");
const pageSize = 18;
let books = [];
let page = 0;
let current;
let pending;
let pdf;
function release() {
  pending?.abort();
  pdf?.destroy();
  pdf = undefined;
  article.replaceChildren();
}
let lastRequest = 0;

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function browse(index = 0) {
  const query = search.value.trim().toLowerCase();
  const results = books.filter(book =>
    (!subject.value || book.subject === subject.value) &&
    (book.title + " " + book.author).toLowerCase().includes(query));
  page = index;
  const start = page * pageSize;
  const visible = results.slice(start, start + pageSize);
  $("#count").textContent = visible.length
    ? (start + 1) + "–" + (start + visible.length) + " of " + results.length + " books"
    : "No matches. Try a different title, author or subject.";
  shelves.replaceChildren();
  visible.forEach((book, i) => {
    const slot = element("div", "");
    slot.className = "slot";
    const button = element("button", "");
    button.className = "book";
    button.title = book.title + " · " + book.author;
    const ornament = element("i", ["✦","❦","☾","❧","✧","✵"][i % 6]);
    ornament.setAttribute("aria-hidden", "true");
    button.append(ornament, element("strong", book.title), element("span", book.author.split(" · ")[0]));
    button.onclick = () => details(book);
    slot.append(button);
    shelves.append(slot);
  });
  $("main nav").hidden = results.length <= pageSize;
  $("#page").textContent = (page + 1) + " / " + Math.ceil(results.length / pageSize);
  $("#prev").disabled = !page;
  $("#next").disabled = start + pageSize >= results.length;
}

function details(book) {
  release();
  current = book;
  $("#category").textContent = book.subject;
  $("#title").textContent = book.title;
  $("#by").textContent = book.author;
  $("#summary").textContent = book.description;
  $("#rights").textContent = book.publisher + " · " + book.license;
  $("#evidence").href = book.evidence;
  $("#source").href = book.source;
  $("#info").hidden = false;
  $("#reader").hidden = true;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  $("#read").focus({preventScroll:true});
}

// Never insert source markup. XHTML stays in a detached XML document.
function renderText(raw) {
  const xml = new DOMParser().parseFromString(raw, "application/xml");
  if (xml.querySelector("parsererror")) throw new Error("Invalid section");
  const body = xml.querySelector("body");
  if (!body) throw new Error("Missing body");
  for (const node of body.querySelectorAll("script,style,svg")) node.remove();
  for (const br of body.querySelectorAll("br")) br.replaceWith("\n");
  for (const block of body.querySelectorAll("p,h1,h2,h3,h4,h5,h6,li,tr,dt,dd,blockquote,header,footer,div")) {
    block.append("\n\n");
  }
  const text = body.textContent.trim().replace(/\n[ \t]+/g, "\n").replace(/\n{3,}/g,"\n\n");
  if (!text) throw new Error("Empty section");
  article.textContent = text;
}

async function read(index) {
  pending?.abort();
  const controller = pending = new AbortController();
  chapters.selectedIndex = index;
  $("#before").disabled = index === 0;
  $("#after").disabled = index === chapters.length - 1;
  article.textContent = "Opening section…";
  article.focus({preventScroll:true});
  dialog.scrollTop = 0;
  try {
    // One outstanding request and at most two starts per second per tab.
    await new Promise(resolve => setTimeout(resolve, Math.max(0, lastRequest + 500 - Date.now())));
    controller.signal.throwIfAborted();
    lastRequest = Date.now();
    if (current.format === "pdf") {
      if (!pdf) {
        const { openBook } = await import("/public-reader.js");
        controller.signal.throwIfAborted();
        const doc = await openBook(current.source, current.size, controller.signal);
        if (controller.signal.aborted) return doc.destroy();
        pdf = doc;
        chapters.replaceChildren(...Array.from({length:pdf.pages}, (_,i) => new Option("Page " + (i+1), String(i))));
        $("#after").disabled = pdf.pages <= 1;
      }
      const canvas = await pdf.page(index + 1);
      if (!controller.signal.aborted) article.replaceChildren(canvas);
      return;
    }
    const url = new URL("text/" + current.chapters[index] + ".xhtml", current.evidence);
    const response = await fetch(url, {
      credentials:"omit", redirect:"error", cache:"no-store",
      signal:AbortSignal.any([controller.signal, AbortSignal.timeout(25000)])
    });
    if (!response.ok) throw new Error("Source unavailable");
    const raw = await response.text();
    controller.signal.throwIfAborted();
    renderText(raw);
  } catch {
    if (!controller.signal.aborted) {
      pdf?.destroy();
      pdf = undefined;
      article.textContent = "This section could not be opened. ";
      const retry = element("button", "Try again");
      retry.onclick = () => read(index);
      article.append(retry);
    }
  }
}

$("#read").onclick = () => {
  $("#info").hidden = true;
  $("#reader").hidden = false;
  chapters.replaceChildren(...(current.chapters ?? ["PDF"]).map((name,i) =>
    new Option((i+1) + " · " + name.replaceAll("-"," "), String(i))));
  read(0);
};
$("#back").onclick = () => details(current);
$("#close").onclick = () => dialog.close();
dialog.onclose = release;
chapters.onchange = () => read(chapters.selectedIndex);
$("#before").onclick = () => read(chapters.selectedIndex - 1);
$("#after").onclick = () => read(chapters.selectedIndex + 1);
search.oninput = subject.onchange = () => browse();
for (const [selector, delta] of [["#prev",-1],["#next",1]]) {
  $(selector).onclick = () => {
    browse(page + delta);
    shelves.querySelector("button")?.focus();
    $("#count").scrollIntoView();
  };
}
$("#view").onclick = () => {
  const list = shelves.classList.toggle("list");
  $("#view").setAttribute("aria-pressed",String(list));
  $("#view").textContent = list ? "Shelf view" : "List view";
};
$("#share").onclick = async () => {
  const url = location.origin + "/classics.html";
  try {
    await navigator.clipboard.writeText(url);
    $("#share").textContent = "Link copied";
    setTimeout(() => $("#share").textContent = "Copy library link ↗", 2000);
  } catch { prompt("Copy library link", url); }
};

const allowedPDFs = new Set([
  "https://media.githubusercontent.com/media/sarabander/sicp-pdf/5b3a5b2165c414a689873fd316a7293bc587b1c7/sicp.pdf",
  "https://leanprover-community.github.io/mathematics_in_lean/mathematics_in_lean.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/AlgebraAndTrigonometry-OP_1tE6R5r.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/CollegeAlgebra-OP.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/CollegeAlgCoreq-WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/ElementaryAlgebra-OP_Ft8T0ij.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/IntermediateAlgebra-OP_TyKO63g.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/Prealgebra-OP_oYhyXVE.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/Precalculus-OP_9wwF7YT.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/IntroductoryStatistics-OP_i6tAI7e.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/high-school-statistics_-_WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/AnatomyandPhysiology-OP.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/Astronomy-OP_zItt6LJ.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/Biology-OP_xQoZM8Z.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/Chemistry-OP_XdqVZpQ.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/ChemistryAtomsFirst-OP_1D7uBNB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/College_Physics-WEB_2s5sHvR.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/Physics_-_WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/Introduction_To_Computer_Science_-_WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/Additive_Manufacturing_Essentials_-_WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/Principles-of-Data-Science-WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/university-physics-volume-1_-_WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/university-physics-volume-2_-_WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/university-physics-volume-3_-_WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/introduction-intellectual-property_-_WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/Foundations_of_Information_Systems_-_WEB_oNlbGYl.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/principles-microeconomics-3e_-_WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/principles-macroeconomics-3e_-_WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/Introduction_to_Philosophy-WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/introduction-sociology-3e_-_WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/business-ethics_-_WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/Psychology2e_WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/WritingGuide-WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/Introduction_to_Political_Science_-_WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/IntroductiontoAnthropology-WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/World_History_Volume_2-WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/World_History_Volume_1-WEB.pdf"
]);
fetch("/classics.json", {credentials:"omit", redirect:"error"})
  .then(response => response.json())
  .then(data => {
    books = data.filter(book => book.format === "pdf"
      ? allowedPDFs.has(book.source) && book.evidence.startsWith("https://")
      :
      /^https:\/\/raw\.githubusercontent\.com\/standardebooks\/[\w.-]+\/[a-f0-9]{40}\/src\/epub\/content\.opf$/.test(book.evidence) &&
      book.chapters.length && book.chapters.every(name => /^[\w.-]+$/.test(name)) &&
      book.chapters.some(name => book.source === new URL("text/" + name + ".xhtml",book.evidence).href));
    if (!books.length) throw new Error("No editions");
    for (const name of [...new Set(books.map(book => book.subject))].sort()) subject.add(new Option(name,name));
    browse();
  })
  .catch(() => $("#count").textContent = "Library unavailable. Refresh to try again.");
