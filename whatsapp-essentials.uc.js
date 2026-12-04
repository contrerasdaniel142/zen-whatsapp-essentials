// ==UserScript==
// @name           WhatsApp to Essentials
// @description    Opens WhatsApp links in your WhatsApp Web tab pinned in Essentials, without reloading it.
// @include        main
// ==/UserScript==

(() => {
  const WA_HOST = "web.whatsapp.com";
  const TOPIC = "http-on-modify-request";
  const MSG = "waess:result";
  const TIMEOUT_MS = 8000;
  let lastRequestId = 0;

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

  // Prioriza la de Esenciales; si no, cualquier pestaña fijada de WhatsApp Web.
  function findWhatsAppTab() {
    const isWa = (t) => {
      try {
        return new URL(tabUrl(t)).hostname === WA_HOST;
      } catch {
        return false;
      }
    };
    const tabs = [...gBrowser.tabs].filter(isWa);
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
    if (location.origin !== "https://web.whatsapp.com" || !/^\d+$/.test(phone ?? "")) {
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
        const result = await findChat(wid, "createChat");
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
    const box = gBrowser.getNotificationBox(waTab.linkedBrowser);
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
    const startURI = browser.currentURI?.spec;
    const startBC = browser.browsingContext;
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
        // Sin respuesta y la pestaña navegó entretanto: no recargar encima.
        if (!r && (browser.currentURI?.spec !== startURI || browser.browsingContext !== startBC)) return;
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
      // Solo tras una acción del usuario (clic/tecla en la página, otra app) o cargas del propio navegador
      // (barra de direcciones, marcadores): una web no puede activarlo por su cuenta.
      if (!loadInfo.hasValidUserGestureActivation && !loadInfo.triggeringPrincipal?.isSystemPrincipal) return;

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
      const id = ++lastRequestId;

      // Si el enlace abrió una pestaña nueva y vacía, se cierra.
      const wasBlank = !sourceTab.pinned && (!browser.currentURI || browser.currentURI.spec === "about:blank");

      setTimeout(() => {
        gBrowser.selectedTab = waTab;
        markLatest(waTab, id);
        if (!link.phone) {
          if (link.text) copyAndNotify(waTab, link.text); // sin número: el usuario elige el chat
        } else if (waTab.hasAttribute("pending")) {
          reload(waTab, link.target); // pestaña dormida: no hay página donde abrir el chat
        } else {
          handleInTab(waTab, link, id);
        }
      }, 0);

      // Si se abrió como Glance (vista previa de Zen), se cierra al acabar su animación; si no, se quita la pestaña.
      if (wasBlank) {
        setTimeout(() => {
          if (!sourceTab.isConnected) return;
          if (sourceTab.hasAttribute("zen-glance-tab") && window.gZenGlanceManager) {
            gZenGlanceManager.closeGlance({ noAnimation: true, skipPermitUnload: true });
          } else {
            gBrowser.removeTab(sourceTab);
          }
        }, 800);
      }
    },
  };

  Services.obs.addObserver(observer, TOPIC);
  window.addEventListener("unload", () => Services.obs.removeObserver(observer, TOPIC), { once: true });
})();
