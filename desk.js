// The association's page. It holds no knowledge of the shop's data: it sends a
// question to the shop's published agent network and shows what comes back.
import { Engine } from "./runtime/engine.js";

const hostedModel = "alibaba/qwen3.8-flash";
const otariEuRouter = "https://eu.api.otari.ai/api/v1";
const keyPrefix = "otk_";
const euKeyPrefix = "otk_v1_eu_";
const bytesPerKilobyte = 1000;
const examples = [
  "Which category earned the most last quarter?",
  "Rank the regions by units sold this year.",
  "What was the best product last quarter?",
  "Which customers bought the Wool Throw?",
];

const $ = (id) => document.getElementById(id);
const sizeOf = (value) =>
  new TextEncoder().encode(JSON.stringify(value)).length;

/** Written by scripts/build-association.mjs: the shop's name and addresses. */
const shop = await (await fetch("./shop.json")).json();
let engine;
let key = "";
let busy = false;

/** The runtime calls this before anything is sent to another site. */
function askConsent({ peerLabel, peerOrigin, requestText }) {
  const dialog = $("consent");
  $("consent-shop").textContent = peerLabel;
  $("consent-host").textContent = peerOrigin;
  $("consent-text").textContent = requestText;
  dialog.returnValue = "decline";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue), {
      once: true,
    });
  });
}

async function startEngine() {
  const next = new Engine({
    originUrl: new URL("./", location.href).href,
    byokKey: key || undefined,
    modelOverride: key ? hostedModel : undefined,
    routerOverride: key.startsWith(euKeyPrefix) ? otariEuRouter : undefined,
  });
  next.onConsent = askConsent;
  await next.loadTop();
  return next;
}

/** Notes every reply that comes back over the bridge, whoever asked for it. */
function recordReplies(target) {
  const replies = [];
  const execute = target.actions.execute.bind(target.actions);
  target.actions.execute = async (...args) => {
    const receipts = await execute(...args);
    for (const receipt of receipts ?? []) replies.push(receipt);
    return receipts;
  };
  return {
    replies,
    stop: () => {
      target.actions.execute = execute;
    },
  };
}

/** Without a model, the page itself hands the question to the shop's agent. */
async function askDirectly(question) {
  const decision = await engine.requestConsent({
    kind: "network",
    peerLabel: shop.name,
    peerOrigin: new URL(shop.network).host,
    requestText: question,
  });
  if (decision === "decline") return "You chose not to ask the shop.";
  const { base, network } = await engine.resolveRemote(
    shop.network,
    [],
    null,
    engine.top.manifest,
  );
  const action = engine.actions
    .catalog({ base, network: network.name })
    .find(({ name }) => name === "ask_sales");
  if (!action) throw new Error("The shop does not take questions right now.");
  const [receipt] = await engine.actions.execute(
    engine.actions.prepare({
      kind: "action",
      action: action.ref,
      arguments: { question },
    }),
    () => true,
    crypto.randomUUID(),
  );
  if (receipt.status !== "succeeded")
    throw new Error("The shop's agent did not answer.");
  return receipt.result.message;
}

async function askAssistant(question) {
  engine.resetHistory();
  return (await engine.runTurn(question)).text;
}

function describeQuery({ action, query } = {}) {
  if (!action) return "No query. It answered without looking anything up.";
  const fields = Object.entries(query).map(([name, value]) => {
    const label = name.replaceAll("_", " ");
    return `${label}: ${String(value).replaceAll("_", " ")}`;
  });
  return `${action.replaceAll("_", " ")} (${fields.join(", ")})`;
}

function showExchange(question, replies) {
  const answered = replies.filter(({ status }) => status === "succeeded");
  $("exchange").hidden = answered.length === 0;
  if (answered.length === 0) return;
  const results = answered.map(({ result }) => result);
  const last = results.at(-1);
  $("sent").textContent = key
    ? "One question, written by its assistant"
    : question;
  $("chosen").textContent = last.status
    ? describeQuery(last)
    : "A typed query, chosen by the AI model";
  const bytes = results.reduce((sum, result) => sum + sizeOf(result), 0);
  const book = Math.round(shop.orderBookBytes / bytesPerKilobyte);
  $("received").textContent =
    `${bytes.toLocaleString("en-US")} bytes. The shop's whole order book is about ${book} KB.`;
  $("raw").textContent = JSON.stringify(results, null, 2);
  $("suggestions").replaceChildren(...choices(last.suggestions ?? []));
}

const choices = (questions) =>
  questions.map((question) => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = question;
    button.disabled = busy;
    button.addEventListener("click", () => ask(question));
    item.append(button);
    return item;
  });

function setBusy(value) {
  busy = value;
  for (const control of document.querySelectorAll("main button"))
    control.disabled = value;
}

async function ask(question) {
  if (busy) return;
  setBusy(true);
  $("question").value = question;
  $("reply").hidden = false;
  $("reply").dataset.state = "running";
  $("asked").textContent = question;
  $("answer").textContent = "Asking the shop…";
  $("exchange").hidden = true;
  $("suggestions").replaceChildren();
  let recorder;
  try {
    engine ??= await startEngine();
    recorder = recordReplies(engine);
    const text = await (key ? askAssistant(question) : askDirectly(question));
    $("answer").textContent = text;
    showExchange(question, recorder.replies);
    $("reply").dataset.state = "done";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // A provider could echo the key back in an error.
    const safe = key ? message.replaceAll(key, "[key]") : message;
    $("answer").textContent = `No answer this time. ${safe}`;
    $("reply").dataset.state = "failed";
  } finally {
    recorder?.stop();
    setBusy(false);
    $("asked").focus({ preventScroll: true });
  }
}

/** Finds the key in Otari's sample command too, which its Copy button gives. */
function readKey(pasted) {
  const [key, next] = pasted.match(/otk_[\w-]+(.?)/u) ?? [];
  // Dots or an ellipsis mean that part of the key is hidden.
  return key && !/[•*…]/u.test(next ?? "") ? key.replace(/[^\w-]$/u, "") : "";
}

/** The key lives only in this module, and goes only to the Otari router. */
function useKey(next) {
  key = next;
  engine = undefined;
  $("key").value = "";
  $("key-problem").textContent = "";
  $("key-state").textContent = key
    ? "Your key is in use. The box is empty because the key stays hidden. Ask a question above."
    : "";
  $("forget").hidden = !key;
  $("asker").textContent = key
    ? "the association's assistant, on a hosted model at Otari"
    : "this page, with no AI model";
}

$("ask").addEventListener("submit", (event) => {
  event.preventDefault();
  const question = $("question").value.trim();
  if (question) void ask(question);
});
$("settings").addEventListener("submit", (event) => {
  event.preventDefault();
  if (busy) return;
  const next = readKey($("key").value);
  if (next) useKey(next);
  else
    $("key-problem").textContent =
      `Paste a whole Otari key. It begins with ${keyPrefix}`;
});
$("forget").addEventListener("click", () => useKey(""));

$("shop").textContent = shop.name;
$("shop-page").href = shop.page;
$("examples").replaceChildren(...choices(examples));
// The page's buttons start disabled, so that nothing is submitted before now.
setBusy(false);
