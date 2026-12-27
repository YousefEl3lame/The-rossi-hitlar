# ROSSI & HITLAR — MAGI / Owner modules

This folder is a staged import from the upstream Rei Ayanami bot, with the visible bot branding changed to **𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹** and the official WhatsApp channel link set to:
https://whatsapp.com/channel/0029Vb9gBRl3WHTTN2NMD336

## Important integration status

These files are **not activated by the current bot runtime** yet. The current repository uses its own command engine and WhatsApp service, while these modules expect the upstream MAGI kernel/context contract. The upstream dispatcher also imports `units/toggles/welcome.js` and `units/toggles/antidelete.js`, which are not part of this import.

Do not assume that copying these files makes their commands available. An adapter and compatibility work are still required before enabling them in the live bot.

The upstream `owner` modules that directly execute arbitrary JavaScript or shell commands (`eval.js`, `shell.js`, and `myscript.js`) were intentionally not copied.
