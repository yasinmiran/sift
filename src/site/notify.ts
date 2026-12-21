import { PUSH_URL, VAPID_PUBLIC_KEY } from "./page";

// The bell's own sheet, handed to page() as `styles` by the one page that
// builds this block. It used to sit in the shared chrome, where it dressed
// nothing: notifyBlock() is called on the index alone, so its 18 rules rode
// to all 33 day pages and 404.html as 1,585 bytes (356 gzipped) no selector
// there can match, about 3% of a day page's transfer. Read through the cssom
// rather than by reading, every rule queried against the page it ships on.
//
// It lives beside the markup and the script it dresses, so a later bell rule
// lands here rather than in the shared sheet by default. The tokens it reads
// (--muted, --border, --radius, --surface) are the shell's :root, which every
// page carries; page() interpolates this at the point the block held, because
// the print block's `.notify{display:none}` has to stay later than the flex.
export const NOTIFY_CSS = `.notify{margin:0;font-size:.9rem;color:var(--muted);display:flex;align-items:center;flex-wrap:wrap;gap:.6rem}
.notify[hidden]{display:none}
.notify-btn{font:inherit;font-size:.9rem;color:var(--body);background:none;border:1px solid var(--border);border-radius:var(--radius);padding:.4rem .8rem;cursor:pointer;transition:border-color .2s,color .2s;display:inline-flex;align-items:center;gap:.45rem}
/* Same guard as .notify above, and for the same reason: an author display
   declaration beats the ua sheet's [hidden]{display:none} whatever the
   specificity, so .notify-btn's inline-flex was laying out the install
   button notify.ts builds hidden. It shipped visible and dead on every
   load (its own handler returns until the browser offers the install
   event) and, 120px wide beside the bell, took .notify to 241px: past
   .head's wrap point under ~480px, so the archive dropped 54px when the
   bell landed. The day pages assert this sheet never names that event. */
.notify-btn[hidden]{display:none}
.notify-btn svg{width:15px;height:15px}
.notify-btn:not([aria-disabled="true"]):active{transform:translateY(1px);border-color:var(--accent)}
/* The bell holds its busy window in aria-disabled, not the property, so it
   keeps focus; the attribute is here so the window paints as it always did. */
.notify-btn:disabled,.notify-btn[aria-disabled="true"]{cursor:default;color:var(--muted)}
/* :hover matches a disabled button, :active does not, so the guard belongs in
   the selector. The sheet's earlier answer undid hover one declaration at a
   time and named border-color only, so the installed chip and every in-flight
   click lit --muted 4.13:1 -> --bold 12.39:1 under the pointer while reading
   dead everywhere else. :not() means a later declaration cannot leak either.
   aria-disabled needs the same guard twice over: a button that keeps focus
   matches :active as well, which the property would never have let it do. */
.notify-btn:not(:disabled):not([aria-disabled="true"]):hover{border-color:var(--accent);color:var(--bold)}
.notify-btn.busy{opacity:.55;cursor:progress}
.notify-btn .spin{animation:spin .9s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.notify-btn .spin{animation:none}}
/* The ios-only notify path (notify.ts, no PushManager): --muted measured
   4.13:1 here and 3.74:1 on the dialog's --surface below, both under AA. */
.notify-hint{font:inherit;font-size:.9rem;color:var(--body);background:none;border:none;padding:0;cursor:pointer;text-align:left;text-decoration:underline dotted var(--faint);text-underline-offset:3px}
.notify-hint:hover{color:var(--text)}
.install-help{background:var(--surface);color:var(--body);border:1px solid var(--border);border-radius:var(--radius);padding:1.5rem;max-width:22rem;font-size:.95rem}
.install-help::backdrop{background:rgba(0,0,0,.6)}
.install-help h2{font-family:"Fraunces",Georgia,serif;font-weight:600;color:var(--text);font-size:1.15rem;margin:0 0 .8rem}
.install-help ol{margin:0 0 1rem;padding-left:1.2rem}
.install-help li{margin:.4rem 0}
/* No colour: inherits the dialog's --body, 8.24:1. See .notify-hint. */
.help-note{font-size:.85rem;margin:0 0 1.2rem}`;

const BELL_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>';
const INSTALL_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
const CHECK_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
const SPIN_ICON =
  '<svg class="spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.2-8.56"/></svg>';

// iOS Safari only exposes PushManager to installed home-screen apps, so its
// absence gets the install hint rather than a dead button. All failures
// degrade silently back to the idle state. The install button appears only
// when the browser offers beforeinstallprompt and the app is not standalone.
//
// showModal() makes everything outside the dialog inert, so the dialog's own
// accessible name is the whole of a screen reader's orientation on entry, and
// a native <dialog> takes none from its contents: chromium's tree printed
// `dialog name=""` above the heading it sits on top of. aria-labelledby
// points at that heading rather than repeating it in an aria-label, so the
// name cannot drift from the words on screen. No instrument here reads it: a
// closed dialog is absent from the tree entirely, axe's aria-dialog-name
// selects [role="dialog"] and this element carries the role implicitly, and
// html-validate ships no rule for it, so site.test.ts is the gate.
export function notifyBlock(): string {
  return `<p id="notify" class="notify" hidden></p>
<dialog id="install-help" class="install-help" aria-labelledby="install-help-title">
<h2 id="install-help-title">get sift on your home screen</h2>
<ol>
<li>tap the share button in your browser’s toolbar</li>
<li>choose “Add to Home Screen” (in chrome it can sit further down the share sheet)</li>
<li>open sift from the new home screen icon</li>
<li>tap the bell there to turn on notifications</li>
</ol>
<p class="help-note">on iphone, notifications only work from the installed app, never from a browser tab; that is an apple rule, not ours.</p>
<button id="install-help-close" class="notify-btn">got it</button>
</dialog>
<script>
(() => {
  const slot = document.getElementById("notify");
  if (!("serviceWorker" in navigator)) return;
  const label = (icon, text) => icon + "<span>" + text + "</span>";
  const standalone = matchMedia("(display-mode: standalone)").matches;
  if (standalone || "onbeforeinstallprompt" in window) {
    const install = document.createElement("button");
    install.className = "notify-btn";
    install.innerHTML = label(${JSON.stringify(INSTALL_ICON)}, "install app");
    install.hidden = true;
    slot.append(install);
    let deferred = null;
    // localStorage remembers the install across tab visits. Two guards keep
    // it from lying after an uninstall: beforeinstallprompt (the browser's
    // authoritative "not installed") clears it, and the stamp decays after
    // 7 days unless a launch of the installed app refreshes it.
    const FLAG = "sift-installed";
    const FLAG_TTL = 7 * 864e5;
    const flag = (on) => { try { on ? localStorage.setItem(FLAG, String(Date.now())) : localStorage.removeItem(FLAG); } catch {} };
    const hasFlag = () => {
      try {
        const at = Number(localStorage.getItem(FLAG));
        return at > 0 && Date.now() - at < FLAG_TTL;
      } catch { return false; }
    };
    const markInstalled = () => {
      flag(true);
      install.innerHTML = "<span>installed</span>" + ${JSON.stringify(CHECK_ICON)};
      install.disabled = true;
      install.hidden = false;
      slot.hidden = false;
    };
    if (standalone) {
      markInstalled();
    } else {
      if (hasFlag()) markInstalled();
      window.addEventListener("beforeinstallprompt", (e) => {
        e.preventDefault();
        flag(false);
        deferred = e;
        install.innerHTML = label(${JSON.stringify(INSTALL_ICON)}, "install app");
        install.disabled = false;
        install.hidden = false;
        slot.hidden = false;
      });
      window.addEventListener("appinstalled", markInstalled);
      if ("getInstalledRelatedApps" in navigator) {
        navigator.getInstalledRelatedApps().then((apps) => { if (apps.length) markInstalled(); }).catch(() => {});
      }
      install.addEventListener("click", async () => {
        if (!deferred) return;
        deferred.prompt();
        const choice = await deferred.userChoice.catch(() => null);
        deferred = null;
        if (choice && choice.outcome === "accepted") markInstalled();
        else install.hidden = true;
      });
    }
  }
  if (!("PushManager" in window)) {
    const hint = document.createElement("button");
    hint.className = "notify-hint";
    hint.textContent = "install sift to your home screen (share, then add to home screen) to get notified of new digests.";
    slot.prepend(hint);
    const help = document.getElementById("install-help");
    hint.addEventListener("click", () => help.showModal());
    document.getElementById("install-help-close").addEventListener("click", () => help.close());
    slot.hidden = false;
    return;
  }
  const b64ToBytes = (b64) => {
    const pad = "=".repeat((4 - (b64.length % 4)) % 4);
    const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  };
  const btn = document.createElement("button");
  btn.className = "notify-btn";
  // The bell paints its idle face before it joins the row, because the row can
  // be un-hidden by the install path (a standalone launch, or the 7-day
  // installed flag) well before navigator.serviceWorker.ready lands. Appended
  // empty and filled on that promise, it sat in an installed reader's header
  // as a 28x15 blank button and took the archive down 54px when it filled:
  // cls 0.1859 against 0.0000074 with the label there from first paint.
  // Hiding it until ready instead measures worse (0.2177), because the row
  // then wraps late rather than not at all. render() still owns the reveal.
  const paint = (sub) => {
    btn.innerHTML = sub
      ? ${JSON.stringify(BELL_ICON)} + "<span>on</span>" + ${JSON.stringify(CHECK_ICON)}
      : label(${JSON.stringify(BELL_ICON)}, "notify me");
    btn.title = sub ? "tap to stop notifications" : "get a push when a new digest lands";
  };
  const render = (sub) => {
    paint(sub);
    slot.hidden = false;
  };
  paint(null);
  slot.prepend(btn);
  const ready = navigator.serviceWorker.ready;
  ready.then((reg) => reg.pushManager.getSubscription()).then(render).catch(() => {});
  // The busy window is held in aria, not in the disabled property. Chromium
  // drops focus from an element that becomes disabled, so the reader who
  // pressed enter on the bell was dropped onto <body> for the whole round trip
  // (activeElement BUTTON -> BODY at +150ms, the a11y tree's focused flag with
  // it) and never told how it ended: the label change this interaction exists
  // for, notify me -> on, landed on an element nothing was reading. The
  // attribute says the same "not now" without taking the button out of the
  // tree or the tab order, aria-busy puts the .busy opacity in words, and the
  // closure flag is the guard the property used to be. The install chip keeps
  // the property: "installed" is terminal, not a window.
  let busy = false;
  btn.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    btn.setAttribute("aria-disabled", "true");
    btn.setAttribute("aria-busy", "true");
    btn.classList.add("busy");
    const span = btn.querySelector("span");
    btn.innerHTML = label(${JSON.stringify(SPIN_ICON)}, span ? span.textContent : "");
    try {
      const reg = await ready;
      const existing = await reg.pushManager.getSubscription();
      if (existing) {
        await fetch("${PUSH_URL}/subscribe", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: existing.endpoint }) });
        await existing.unsubscribe();
        render(null);
        return;
      }
      if ((await Notification.requestPermission()) !== "granted") {
        render(null);
        return;
      }
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes("${VAPID_PUBLIC_KEY}") });
      const res = await fetch("${PUSH_URL}/subscribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(sub) });
      if (!res.ok) throw new Error("subscribe failed");
      render(sub);
    } catch {
      const sub = await (await ready).pushManager.getSubscription().catch(() => null);
      if (sub) await sub.unsubscribe().catch(() => {});
      render(null);
    } finally {
      busy = false;
      btn.removeAttribute("aria-disabled");
      btn.removeAttribute("aria-busy");
      btn.classList.remove("busy");
    }
  });
})();
</script>`;
}
