# WhatsApp to Essentials

A Zen Browser mod (for [Sine](https://github.com/CosmoCreeper/Sine)) that opens WhatsApp links (`wa.me`, `api.whatsapp.com/send`, `web.whatsapp.com/send`) in your WhatsApp Web tab pinned in Essentials, as if it were the app, without reloading it.

## Install

1. Install [Sine](https://github.com/CosmoCreeper/Sine) in Zen Browser.
2. Install **WhatsApp to Essentials** from the Sine marketplace, or add `contrerasdaniel142/zen-whatsapp-essentials` in Sine's install field. Installing from a repo requires enabling **Enable installing JS from unofficial sources** in Sine's settings.
3. Restart Zen.
4. Pin `https://web.whatsapp.com` in Essentials.

## How it behaves

- **Link with a phone number**: opens that chat inside the already loaded tab, with the text pre-filled, without reloading.
- **Link without a number** (for example, Facebook's "Share"): switches to WhatsApp and shows WhatsApp's own *Send message to* picker with the text ready, like the desktop app, without reloading. Picking a chat and confirming sends the message, as in WhatsApp.
- **Share popups**: the blank popup window or tab a "Share" button leaves behind is closed.
- **WhatsApp tab unloaded, or opening fails**: reloads the tab with the chat as a fallback.

With no WhatsApp tab open, the link goes straight to WhatsApp Web in the same tab.

## Privacy & behavior

- Like the installed app, it handles any WhatsApp link a page opens, including "Share" buttons that open it by script. A page could therefore switch you to your WhatsApp tab or pre-fill a message, which you would see immediately.
- It never sends a message for you: you always press Send (or confirm the chat in *Send message to*).
- If a chat opens but its text can't be filled in, the text is copied to your clipboard and a bar tells you to paste it.
- The mod makes no network requests of its own; opening the chat uses WhatsApp Web just as the original link would (the fallback reload sends the number and text to WhatsApp Web, like the link).
- The notification follows Zen's interface language (English or Spanish).

## Limitations

- Phone numbers must include the country code (for example `wa.me/57310…`, not `wa.me/310…`); otherwise WhatsApp reports the number as invalid.
- `whatsapp://` links are not intercepted.
- "The last link wins" assumes one window per WhatsApp tab.
- It uses WhatsApp Web's internal modules, which can change: if they do, the mod falls back to reloading.

## Troubleshooting

If opening without a reload always falls back to reloading, check in Zen:

1. **Browser Console** (Ctrl+Shift+J, set to *Parent process*): `typeof gBrowser.selectedBrowser.messageManager?.loadFrameScript` should return `"function"`.
2. **WhatsApp tab console** (F12): `typeof require("WAWebCmd")?.Cmd?.openChatBottom` should return `"function"`.

## Credits

- Opening chats without reloading is adapted from [TabHero](https://github.com/klederson/tabhero), MIT License, © 2026 Klederson Bueno.

## License

MIT, see [LICENSE](LICENSE).

## Español

Mod de Zen Browser (para Sine) que abre los enlaces de WhatsApp (`wa.me`, `api.whatsapp.com/send`, `web.whatsapp.com/send`) en tu pestaña de WhatsApp Web fijada en Essentials, como si fuera la app, sin recargarla.

**Instalación:** instala Sine, luego «WhatsApp to Essentials» desde su tienda o añade `contrerasdaniel142/zen-whatsapp-essentials` en el campo de instalación (para instalar desde un repo hay que activar «Enable installing JS from unofficial sources»). Reinicia Zen y fija `https://web.whatsapp.com` en Esenciales.

**Los tres casos:** un enlace con número abre ese chat dentro de la pestaña ya cargada, con el texto escrito, sin recargar; un enlace sin número (por ejemplo, Compartir de Facebook) cambia a WhatsApp y muestra su lista «Send message to» con el texto listo, como la app de escritorio, sin recargar (al elegir el chat y confirmar, se envía, como en WhatsApp); la ventanita en blanco que deja un «Compartir» se cierra; si la pestaña está dormida o la apertura falla, recarga la pestaña con el chat como respaldo. Sin pestaña de WhatsApp, el enlace va directo a WhatsApp Web en la misma pestaña.

**Privacidad:** como la app instalada, atiende cualquier enlace de WhatsApp que abra una página, también los «Compartir» que se abren por script (una web podría llevarte a WhatsApp o dejar un mensaje escrito, y lo verías al momento); nunca envía el mensaje por ti (siempre pulsas Enviar); si un chat se abre pero no se puede escribir el texto, lo copia al portapapeles y te avisa; no hace peticiones de red propias (abrir el chat usa WhatsApp Web igual que el enlace, y la recarga de respaldo le envía el número y el texto como lo haría el enlace); y el aviso sigue el idioma de la interfaz de Zen.

**Limitaciones:** el número debe llevar el código de país (`wa.me/57310…`, no `wa.me/310…`); no intercepta `whatsapp://`; «gana el último enlace» supone una ventana por pestaña de WhatsApp; usa módulos internos de WhatsApp Web, que pueden cambiar: si cambian, recurre a recargar.
