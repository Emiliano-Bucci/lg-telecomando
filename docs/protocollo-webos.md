# Protocollo della TV LG webOS (SSAP)

LG non documenta questo protocollo per app esterne. Quanto segue viene dal codice di due client aperti, letto il 26/12/2026: `home-assistant-libs/aiowebostv` (A, Apache-2.0) e `hobbyquaker/lgtv2` (L, MIT). **Niente di questo è ancora stato provato sulla TV vera.**

## Trasporto
- `wss://IP:3001`, poi `ws://IP:3000` se fallisce. Il certificato della TV è autofirmato: non si verifica con le CA; si salva la sua impronta al primo abbinamento e si confronta dopo.
- I firmware dal 2023 accettano solo wss, le TV prima del 2018 solo ws (README L).

## Registrazione
1. `{"id":"hello","type":"hello","payload":{}}`, poi la richiesta `ssap://system/getSystemInfo` con id `get_sys_info`: A le manda prima della registrazione perché le versioni recenti le vogliono.
2. `{"type":"register","id":"register_0","payload":{"forcePairing":false,"pairingType":"PROMPT","client-key":<chiave salvata, assente la prima volta>,"manifest":{...}}}`. Il manifest completo, con la firma, è in `pairing.json` di L (MIT) e in `handshake.py` di A.
3. Risposte: `{"type":"response","payload":{"pairingType":"PROMPT"}}` = la TV mostra la richiesta; `{"type":"registered","payload":{"client-key":"..."}}` = accettato; `{"type":"error","error":"403 cancelled"}` = rifiutato.
4. I firmware nuovi possono rifiutare il manifest firmato: a un `error` prima del prompt si ritenta una volta senza `signatures` e `signed`, con i loro permessi uniti a quelli in cima.
5. La TV annulla il prompt dopo 120 s; A aspetta 130 s.

## Messaggi
- Richiesta: `{"id":"1","type":"request","uri":"ssap://audio/setVolume","payload":{"volume":10}}`. Sottoscrizione: `"type":"subscribe"`. La risposta ha lo stesso `id`.
- Errore: `type:"error"` con `error`, oppure `returnValue:false` con `errorCode` ed `errorText`.

## URI (prefisso `ssap://`)
| Funzione | URI | Payload e risposta |
|---|---|---|
| App | `com.webos.applicationManager/listLaunchPoints` | `launchPoints[]`: `id`, `title`, `icon` |
| Apri app | `system.launcher/launch` | `{id}` |
| Canali | `tv/getChannelList` | `channelList[]`: `channelId`, `channelNumber`, `channelName` |
| Apri canale | `tv/openChannel` | `{channelId}` |
| Canale su, giù | `tv/channelUp`, `tv/channelDown` | |
| Ingressi | `tv/getExternalInputList` | `devices[]`: `id`, `label`, `connected`, `appId` |
| Cambia ingresso | `tv/switchInput` | `{inputId}` |
| App in primo piano | `com.webos.applicationManager/getForegroundAppInfo` | `appId` |
| Volume | `audio/getVolume` | `volumeStatus:{volume,muteStatus}` oppure `{volume,muted}` |
| Volume su, giù | `audio/volumeUp`, `audio/volumeDown` | |
| Muto | `audio/setMute` | `{mute}` |
| Spegni | `system/turnOff` | la risposta può non arrivare |
| Modello | `system/getSystemInfo` | `modelName` |
| MAC | `com.webos.service.connectionmanager/getinfo` | `wiredInfo.macAddress`, `wifiInfo.macAddress` |

Non confermati dal codice letto, da provare sulla TV: `icon` delle app, `channelNumber` e `channelName`, `modelName`. Un campo assente non deve far fallire la lista.
Su webOS 6.0 `getChannelList` senza canali sintonizzati può chiudere il socket (README L): si trova l'elenco vuoto e ci si ricollega.

## Tasti
`ssap://com.webos.service.networkinput/getPointerInputSocket` risponde con `socketPath`, un secondo WebSocket. Un tasto è il testo `type:button\nname:HOME\n\n`.
Nomi usati: `UP DOWN LEFT RIGHT ENTER BACK HOME MENU 0`-`9`. `MENU` apre il menu rapido delle impostazioni della TV; un comando che apra direttamente le impostazioni complete non risulta nel codice letto.

## Accensione e ricerca
- Wake-on-LAN: 6 byte `FF` più il MAC ripetuto 16 volte, UDP porta 9 a `255.255.255.255`, al broadcast della /24 e all'IP della TV, ogni 2 s finché la TV non è accesa, ai MAC cablato e Wi-Fi riletti a ogni connessione. Serve l'opzione della TV ("Accensione tramite Wi-Fi" o simile).
- Ricerca: M-SEARCH SSDP a `239.255.255.250:1900` con `ST: urn:lge-com:service:webos-second-screen:1`. Questo ST **non** compare nel codice letto: è da provare; l'indirizzo a mano resta sempre disponibile.
- Stato di accensione: `com.webos.service.tvpower/power/getPowerState` (`state`, `processing`). Un socket aperto non prova che la TV sia accesa: in standby può restare aperto senza rispondere (visto sulla TV vera), quindi l'app lo controlla ogni 4 s.
- Tastiera: `com.webos.service.ime/registerRemoteKeyboard` (sottoscrizione, `currentWidget.focus`), `insertText` `{text, replace: 0}`, `deleteCharacters` `{count}`, `sendEnterKey`. Vale solo per i campi con la tastiera di sistema. Non ancora provato sulla TV vera.
