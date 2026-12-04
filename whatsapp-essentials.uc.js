// ==UserScript==
// @name           WhatsApp to Essentials
// @description    Opens WhatsApp links in your WhatsApp Web tab pinned in Essentials, without reloading it.
// @version        1.3.5
// @include        main
// ==/UserScript==

(() => {
  const WA_HOST = "web.whatsapp.com";
  const TOPIC = "http-on-modify-request";
  const MSG = "waess:result";
  // Respaldo si la página no responde. Peor caso con número: módulos 4 s + buscar contacto 3 s + abrir 5 s = 12 s;
  // sin número: módulos 4,2 s + descarga de la lista 3 s.
  const TIMEOUT_MS = 15000;
  let lastRequestId = 0;
  const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");

  // Datos del enlace de WhatsApp ({phone, text, target}), o null si no es un enlace para chatear/compartir.
  function parseLink(uri) {
    let url;
    try {
      url = new URL(uri.spec);
    } catch {
      return null;
    }
    const host = url.hostname.replace(/^www\./, "");
    let phone = url.searchParams.get("phone") || "";
    const text = url.searchParams.get("text") || "";

    if (host === "wa.me") {
      phone = url.pathname;
    } else if (host === "api.whatsapp.com" || host === WA_HOST) {
      if (!/^\/send\/?$/.test(url.pathname)) return null;
    } else {
      return null;
    }
    phone = phone.replace(/\D/g, "");

    const target = new URL(`https://${WA_HOST}/send`);
    if (phone) target.searchParams.set("phone", phone);
    if (text) target.searchParams.set("text", text);
    return { phone, text, target: target.href };
  }

  function tabUrl(tab) {
    const spec = tab.linkedBrowser?.currentURI?.spec;
    if (spec && spec !== "about:blank") return spec;
    // Pestaña sin cargar todavía (dormida): la URL está en la sesión.
    try {
      return JSON.parse(SessionStore.getTabState(tab)).entries?.at(-1)?.url || "";
    } catch {
      return "";
    }
  }

  const hostOf = (browser) => {
    try {
      return browser.currentURI.host;
    } catch {
      return "";
    }
  };

  // Ventana a la que pertenece una pestaña (en Zen, `ownerGlobal` puede llegar vacío desde el script).
  const winOf = (tab) => tab.ownerDocument?.defaultView || window;

  // Prioriza la de Esenciales; si no, cualquier pestaña fijada de WhatsApp Web.
  function findWhatsAppTab() {
    const isWa = (t) => {
      try {
        return new URL(tabUrl(t)).hostname === WA_HOST;
      } catch {
        return false;
      }
    };
    // Busca en esta ventana y en las demás ventanas normales (los «Compartir» suelen abrirse en una ventana emergente).
    const wins = [window, ...Services.wm.getEnumerator("navigator:browser")]
      .filter((w, i, all) => all.indexOf(w) === i && w.gBrowser && w.toolbar.visible
        && PrivateBrowsingUtils.isWindowPrivate(w) === PrivateBrowsingUtils.isWindowPrivate(window));
    const tabs = wins.flatMap((w) => [...w.gBrowser.tabs]).filter(isWa);
    return tabs.find((t) => t.hasAttribute("zen-essential")) || tabs.find((t) => t.pinned) || null;
  }

  /*
   * openInLoadedWhatsApp: adaptada de TabHero (https://github.com/klederson/tabhero,
   * extension/whatsapp.js), licencia MIT, © klederson. Cambios: reintento hasta 4 s
   * mientras WhatsApp arranca, campo `opened` y retirada si llega una petición más nueva.
   * Se ejecuta DENTRO de la página de WhatsApp (sandbox con su principal), no aquí.
   */
  async function openInLoadedWhatsApp({ phone, text, id }) {
    const fail = (code, opened = false) => ({ ok: false, code, opened });
    text = text || null;
    if (location.origin !== "https://web.whatsapp.com" || (phone ? !/^\d+$/.test(phone) : text === null)) {
      return fail("invalid-request");
    }
    const load = (name) => {
      for (const loader of [globalThis.require, globalThis.importNamespace]) {
        if (typeof loader !== "function") continue;
        try {
          const module = loader(name);
          if (module) return module;
        } catch {
          // El módulo puede no estar listo todavía. Nunca parchear el cargador de la página.
        }
      }
      return null;
    };
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    const stale = () => globalThis.__waessLatest !== id;

    try {
      if (!phone) {
        // Sin número: la lista «Send message to» de WhatsApp (la misma que abre /send?text= al arrancar).
        let jsr, modals, react;
        const pickerDeadline = Date.now() + 4000;
        for (;;) {
          jsr = load("JSResourceForInteraction");
          modals = load("WAWebModalManager")?.ModalManager;
          react = load("react");
          if (typeof jsr === "function" && typeof modals?.open === "function" && react?.createElement
            && load("WAWebCmd")?.Cmd && load("WAWebCmd").Cmd.isMainLoaded !== false) break;
          if (Date.now() > pickerDeadline) return fail("unavailable");
          await sleep(200);
        }
        // Límite de 3 s: si la descarga tarda más, se recarga y no debe abrirse luego otra lista encima.
        const Picker = await Promise.race([jsr("WAWebSendMsgModalImpl.react").load(), sleep(3000).then(() => null)]);
        if (typeof Picker !== "function") return fail("unavailable");
        if (stale()) return fail("superseded");
        modals.open(react.createElement(Picker, { msgText: text }));
        return { ok: true, code: "", opened: true };
      }

      let cmd, factory, chats, findChat, compose;
      const modulesDeadline = Date.now() + 4000;
      for (;;) {
        cmd = load("WAWebCmd")?.Cmd;
        factory = load("WAWebWidFactory");
        chats = load("WAWebChatCollection")?.ChatCollection ?? load("WAWebCollections")?.Chat;
        findChat = load("WAWebFindChatAction")?.findOrCreateLatestChat;
        compose = text !== null ? load("WAWebComposeBoxActions")?.ComposeBoxActions : null;
        const ready = cmd?.openChatBottom && factory?.createWid && chats?.get
          && (text === null || typeof compose?.setTextContent === "function")
          && cmd.isMainLoaded !== false;
        if (ready) break;
        if (Date.now() > modulesDeadline) {
          return fail(cmd?.isMainLoaded === false ? "not-ready" : "unavailable");
        }
        await sleep(200);
      }

      const wid = factory.createWid(`${phone}@c.us`);
      let chat = chats.get(wid);
      if (!chat) {
        if (typeof findChat !== "function") return fail("unavailable");
        const result = await Promise.race([findChat(wid, "createChat"), sleep(3000).then(() => null)]);
        chat = result?.chat?.id ? chats.get(result.chat.id) : null;
      }
      if (!chat) return fail("contact-not-found");

      const version = load("WAWebBuildConstants")?.VERSION_STR ?? globalThis.Debug?.VERSION;
      const parts = typeof version === "string" ? version.split(/[.-]/).slice(0, 3).map(Number) : null;
      const oldSignature = parts && parts.length === 3 && parts.every(Number.isFinite)
        && (parts[0] < 2 || (parts[0] === 2 && (parts[1] < 3000 || (parts[1] === 3000 && parts[2] <= 1029960097))));
      if (stale()) return fail("superseded");
      if (!chat.active) {
        const opened = oldSignature ? await cmd.openChatBottom(chat) : await cmd.openChatBottom({ chat });
        if (opened === false && !chat.active) return fail("open-failed");
      }
      const deadline = Date.now() + 5000;
      while (!chat.active && Date.now() < deadline) await sleep(50);
      if (!chat.active) return fail("open-failed");

      if (stale()) return fail("superseded", true);
      if (text !== null) {
        try {
          chat.setComposeContents({ text, timestamp: Math.floor(Date.now() / 1000) });
          compose.setTextContent(chat, text);
        } catch {
          return fail("text-failed", true);
        }
      }
      return { ok: true, code: "", opened: true };
    } catch {
      // No exponer excepciones internas (pueden incluir el número o el texto).
      return fail("internal-error");
    }
  }

  // Código del frame script: corre en el proceso de la pestaña, ejecuta la función en un
  // sandbox con el principal de la página y devuelve solo primitivos.
  function frameScriptSource(id, payload) {
    return `(() => {
      const reply = (r) => sendAsyncMessage(${JSON.stringify(MSG)}, {
        id: ${id}, ok: !!(r && r.ok), code: String((r && r.code) || ""), opened: !!(r && r.opened),
      });
      try {
        const sb = Components.utils.Sandbox(content, { sandboxPrototype: content, wantXrays: false });
        sb.__waessPayload = Components.utils.cloneInto(${JSON.stringify(payload)}, sb);
        const p = Components.utils.evalInSandbox(
          "(" + ${JSON.stringify(openInLoadedWhatsApp.toString())} + ")(__waessPayload)", sb);
        p.then(reply, () => reply({ code: "internal-error" }));
      } catch (e) {
        reply({ code: "inject-failed" });
      }
    })();`;
  }

  // Marca en la página de WhatsApp cuál es la petición más reciente; las anteriores se retiran solas.
  function markLatest(waTab, id) {
    if (waTab.hasAttribute("pending")) return;
    try {
      waTab.linkedBrowser.messageManager.loadFrameScript(
        `data:application/javascript,content.wrappedJSObject.__waessLatest=${id}`,
        false
      );
    } catch {
      // Si no se puede marcar, la petición se da por superada y acaba en la recarga de respaldo.
    }
  }

  function reload(waTab, target) {
    waTab.linkedBrowser.loadURI(Services.io.newURI(target), {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
  }

  function copiedLabel() {
    return Services.locale.appLocaleAsBCP47.startsWith("es")
      ? "Texto copiado: elige el chat y pega con Ctrl+V"
      : "Text copied: pick a chat and paste with Ctrl+V";
  }

  // Copia el texto y muestra una barra de aviso en la pestaña de WhatsApp durante 8 s.
  function copyAndNotify(waTab, text) {
    Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(text);
    const box = winOf(waTab).gBrowser.getNotificationBox(waTab.linkedBrowser);
    Promise.resolve(
      box.appendNotification("waess-copied", {
        label: copiedLabel(),
        priority: box.PRIORITY_INFO_MEDIUM,
      })
    ).then((n) => setTimeout(() => n && box.removeNotification(n), 8000), () => {});
  }

  // Abre el chat dentro de la pestaña cargada; recarga solo si el chat no llegó a abrirse.
  function handleInTab(waTab, link, id) {
    const browser = waTab.linkedBrowser;
    const mm = browser.messageManager;
    let done = false;
    let timer = null;

    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        mm.removeMessageListener(MSG, listener);
        if (id !== lastRequestId || !waTab.isConnected) return; // más nueva, o pestaña cerrada
        if (r?.ok) return;
        if (r?.opened) {
          if (link.text) copyAndNotify(waTab, link.text); // chat abierto pero falló el texto
          return;
        }
        // Sin respuesta (p. ej. la pestaña cambió de proceso al cargar): recargar solo si sigue en WhatsApp.
        if (!r && hostOf(browser) !== WA_HOST) return;
        reload(waTab, link.target);
      } catch {
        // La pestaña pudo cerrarse o cambiar de proceso durante la espera: no hay nada que hacer.
      }
    };
    const listener = (msg) => {
      if (msg.data?.id === id) finish(msg.data);
    };

    mm.addMessageListener(MSG, listener);
    timer = setTimeout(() => finish(null), TIMEOUT_MS);
    try {
      mm.loadFrameScript(
        "data:application/javascript;charset=utf-8," +
          encodeURIComponent(frameScriptSource(id, { phone: link.phone, text: link.text, id })),
        false
      );
    } catch {
      finish({ code: "inject-failed" });
    }
  }

  const observer = {
    observe(subject) {
      const channel = subject.QueryInterface(Ci.nsIHttpChannel);
      const loadInfo = channel.loadInfo;
      if (loadInfo?.externalContentPolicyType !== Ci.nsIContentPolicy.TYPE_DOCUMENT) return;
      // Como la app instalada: cualquier enlace de WhatsApp que abra una página (los «Compartir» de
      // Facebook y otras webs se abren por script, sin gesto del usuario).

      const link = parseLink(channel.URI);
      if (!link) return;

      const browser = loadInfo.browsingContext?.top?.embedderElement;
      const sourceTab = browser && gBrowser.getTabForBrowser(browser);
      if (!sourceTab) return; // no es de esta ventana

      const waTab = findWhatsAppTab();

      // Sin pestaña de Esenciales: se queda en su pestaña, pero va directo a WhatsApp Web.
      if (!waTab) {
        if (channel.URI.host !== WA_HOST) channel.redirectTo(Services.io.newURI(link.target));
        return;
      }
      if (waTab === sourceTab) return; // la propia pestaña de WhatsApp: no tocar (evita bucles)

      channel.cancel(Cr.NS_BINDING_ABORTED);

      // Abierta solo para este enlace: vacía, o abierta hace < 3 s sin más historial (p. ej. tras l.facebook.com).
      const blank = !browser.currentURI || browser.currentURI.spec === "about:blank";
      const historyCount = browser.browsingContext?.sessionHistory?.count ?? Infinity;
      const justOpened = (since) => blank || (since && Date.now() - since < 3000 && historyCount <= 1);
      const isGlance = sourceTab.hasAttribute("zen-glance-tab") && !!window.gZenGlanceManager;
      const isPopup = !window.toolbar.visible && gBrowser.tabs.length === 1 && justOpened(windowBorn);
      const wasBlank = !sourceTab.pinned && !isGlance && justOpened(tabBorn.get(sourceTab));

      // Lo atiende la ventana de WhatsApp, con sus temporizadores: esta puede ser una emergente que se cierra.
      const waWin = winOf(waTab);
      const go = () => (waWin.__waessRoute || route)(waTab, link);

      // Glance (vista previa de Zen) abierta solo para este enlace y que es la actual: se cierra y luego se va
      // a WhatsApp. Cualquier otra Glance se deja como está.
      if (isGlance && (blank || historyCount <= 1) && gBrowser.selectedTab === sourceTab) {
        closeGlanceThen(sourceTab, go);
        return;
      }

      waWin.setTimeout(go, 0); // waWin nunca es una emergente (findWhatsAppTab las excluye): sobrevive al cierre
      if (isPopup) {
        setTimeout(() => window.close(), 0);
      } else if (wasBlank) {
        setTimeout(() => sourceTab.isConnected && gBrowser.removeTab(sourceTab), 800);
      }
    },
  };

  // Glance: cambiar de pestaña o cerrarla mientras se anima su apertura la rompe (TypeError en Zen).
  // Se espera a que acabe (máx. 3 s; si no, no se toca), se cierra como su X (con tope de 1,5 s por si su
  // promesa no se resuelve) y luego se sigue siempre. Ver .egm/investigacion-glance-restauracion.md.
  function closeGlanceThen(glanceTab, next) {
    const glance = gZenGlanceManager;
    const animating = () => glance.animatingOpen || glance._animating;
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    (async () => {
      const deadline = Date.now() + 3000;
      while (animating() && Date.now() < deadline) await sleep(50);
      // Solo si sigue siendo la Glance de este enlace (el usuario pudo cambiar de pestaña) y no es la única
      // pestaña (entonces Zen abre una nueva y deja la Glance bloqueada).
      const stillOurs = glanceTab.isConnected && glanceTab.hasAttribute("zen-glance-tab")
        && gBrowser.selectedTab === glanceTab && gBrowser.tabs.length > 1;
      if (animating() || !stillOurs) return;
      await Promise.race([glance.closeGlance({ onTabClose: true, skipPermitUnload: true }), sleep(1500)]);
    })()
      .catch((e) => console.error("[WhatsApp to Essentials]", e))
      .finally(next);
  }

  // Muestra WhatsApp y abre el chat o la lista «Send message to». Corre en la ventana de la pestaña de WhatsApp.
  function route(waTab, link) {
    if (!waTab.isConnected) return; // se cerró mientras se cerraba la Glance
    const id = ++lastRequestId;
    const waWin = winOf(waTab);
    const wantsChat = !!(link.phone || link.text);
    const pending = waTab.hasAttribute("pending");
    if (wantsChat && pending) {
      // Pestaña dormida: al seleccionarla, Zen la restaura con su dirección guardada, que pisaría el enlace.
      // Se carga el enlace cuando Firefox avisa de que acabó (SSTabRestored); respaldo a los 10 s.
      let fired = false;
      const loadLink = () => {
        if (fired) return;
        fired = true;
        waTab.removeEventListener("SSTabRestored", loadLink);
        if (waTab.isConnected && id === lastRequestId) reload(waTab, link.target);
      };
      waTab.addEventListener("SSTabRestored", loadLink);
      setTimeout(loadLink, 10000);
    }
    waWin.gBrowser.selectedTab = waTab;
    if (waWin !== window) waWin.focus();
    markLatest(waTab, id);
    if (!wantsChat || pending) return;
    if (hostOf(waTab.linkedBrowser) !== WA_HOST) {
      reload(waTab, link.target); // descargada sin restauración pendiente: cargar el enlace directamente
    } else {
      handleInTab(waTab, link, id);
    }
  }
  window.__waessRoute = route;

  // Cuándo se abrió esta ventana y cada pestaña, para reconocer las que abre un «Compartir».
  const windowBorn = Date.now();
  const tabBorn = new WeakMap();
  gBrowser.tabContainer.addEventListener("TabOpen", (e) => tabBorn.set(e.target, Date.now()));

  // Si algo falla, el enlace sigue su curso normal y el error queda en la Consola del navegador.
  const safeObserver = {
    observe(subject) {
      try {
        observer.observe(subject);
      } catch (e) {
        console.error("[WhatsApp to Essentials]", e);
      }
    },
  };
  Services.obs.addObserver(safeObserver, TOPIC);
  window.addEventListener("unload", () => Services.obs.removeObserver(safeObserver, TOPIC), { once: true });
})();
