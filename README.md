# Chameleon Ultra — slot HF

Pagina in italiano per leggere e scrivere gli slot di emulazione HF di un **Chameleon Ultra** (RfidResearchGroup) via **Web Bluetooth**.

Non serve un account e non c’è un backend. L’app non chiama CDN, font o script esterni: HTML, CSS, JavaScript e icone stanno tutti in questo progetto. Il primo caricamento scarica il sito; da lì il service worker tiene la pagina **offline**.

**Sito:** https://marcobellinoroci-beep.github.io/chameleon-ultra-web/

## iPhone con Bluefy

Safari e Chrome su iPhone non hanno Web Bluetooth. Bluefy – Web BLE Browser (App Store, id `1492822055`) sì.

1. Installa Bluefy. Accendi il Bluetooth e, al primo uso, consenti a Bluefy di usarlo.
2. In Bluefy apri https://marcobellinoroci-beep.github.io/chameleon-ultra-web/
3. Tocca **Connetti** e scegli **ChameleonUltra**. Se il nome non compare, tocca **Connetti (tutti i dispositivi)**.
4. Se il telefono chiede il PIN di pairing, inserisci **123456**. È il PIN di fabbrica (`hw settings blekey`). Il pairing di fabbrica è spento, quindi il PIN compare solo se lo hai attivato. Il cambio vale dopo un riavvio del Chameleon.
5. Lascia Bluefy in primo piano, con lo schermo acceso: iOS sospende la pagina in background e le notifiche BLE si fermano.

La pagina usa solo `navigator.bluetooth.requestDevice`, con il servizio Nordic UART in `optionalServices` e nei filtri (`namePrefix: "Chameleon"` oppure il servizio `6e400001-…`). Non chiama `getDevices` né `watchAdvertisements`. Le scritture sono a blocchi di 20 byte. Se `writeValueWithoutResponse` manca o fallisce, la pagina passa a `writeValueWithResponse` e poi a `writeValue`.

## Android e PC con Chrome

Firefox non ha Web Bluetooth. Su Android e sul computer serve **Chrome**.

1. Accendi il Bluetooth. Se Android chiede la posizione per trovare i dispositivi BLE, attivala per il tempo della ricerca.
2. In Chrome apri https://marcobellinoroci-beep.github.io/chameleon-ultra-web/
3. Premi **Connetti** e scegli **ChameleonUltra**.
4. Se il pairing BLE è attivo, il PIN di fabbrica è **123456** (`DEFAULT_BLE_PAIRING_KEY` in `settings.h`, comando CLI `hw settings blekey`). Di fabbrica il pairing è spento (`ble_pairing_enable = false`) e Chrome parla subito con il servizio UART.
5. Per riaprirla senza rete: menu di Chrome → **Aggiungi a schermata Home**. Il service worker in `sw.js`, generato al build, ha scope `/chameleon-ultra-web/` e memorizza solo i file di questo percorso. Le aperture successive partono dalla cache.

Web Bluetooth funziona su **HTTPS** (questo sito) oppure su `http://127.0.0.1` / `http://localhost`. Un indirizzo IP della LAN in HTTP non è un contesto sicuro.

## Ordine dei byte dell’ATQA

Il campo usa l’ordine della CLI (`hf mf econfig --atqa`), cioè i byte sul filo, primo byte per primo. È l’ordine memorizzato dal firmware.

- `0400` sono i byte `04 00`. Un lettore che stampa l’ATQA come valore a 16 bit mostra **0x0004** (MIFARE Classic, UID da 4 byte).
- `4400` sono i byte `44 00`. Il lettore mostra **0x0044** (tipico UID a 7 byte).

`Applica econfig` scrive lo slot scelto e poi ripristina lo slot che era attivo, come `hf mf econfig` nella CLI. Per emularlo premi **Cambia slot**. Senza **Salva in flash** l’UID resta solo in RAM.

Valori di esempio già pronti nel modulo. Non sono un badge reale.

| Slot | UID | ATQA (ordine CLI) | SAK | Lettore |
| --- | --- | --- | --- | --- |
| 1 demo | `3A7F1C92` | `0400` | `08` | ATQA `0x0004` |
| 2 Esempio 7 byte | `04A1B2C3D4E580` | `4400` | `08` | ATQA `0x0044` |

## Cosa fa

- Connetti / Disconnetti il Chameleon sul Nordic UART Service
- Aggiorna slot: tipo HF, abilitazione, nome, UID, ATQA, SAK (slot 1–8)
- Cambia lo slot HF attivo
- Applica econfig: UID da 4, 7 o 10 byte, ATQA, SAK, nome opzionale
- Se lo slot non è già MIFARE Classic 1K, lo imposta, lo inizializza e abilita l’HF
- Salva in flash
- Rotazione UID: Play scrive UID casuali sullo slot attivo, Stop lascia l’ultimo

## Rotazione UID

Nel pannello **Rotazione UID**:

1. Connetti il Chameleon e leggi gli slot. La lunghezza proposta (4 o 7 byte) è quella dell’UID dello slot attivo. Puoi cambiarla prima di Play.
2. L’intervallo è in secondi, predefinito **30**. Deve essere maggiore di zero. Il numero viene riletto a ogni UID, quindi si può cambiare mentre la rotazione è in corso: vale dall’UID successivo.
3. **Play** genera un UID, lo applica con econfig sullo slot attivo e lascia **ATQA e SAK** come sono. Poi attende l’intervallo e ripete. Se ci sono più UID di esempio, Play tiene fisso ogni byte che è uguale in tutti gli esempi e sorteggia le posizioni in cui gli esempi differiscono. Con un solo esempio tiene fisso solo il primo byte. **Genera ora** scrive subito un UID con la stessa regola e lo aggiunge al registro, senza avviare il ciclo. Se Play è già attivo il pulsante si chiama **Prossimo**: interrompe l’attesa, applica un UID nuovo e fa ripartire l’intervallo da capo.
4. **Scheda modello**: incolla o apri un export JSON di ChameleonUltraGUI (UID, SAK, ATQA e 64 blocchi). **Carica scheda** scrive tutto il dump sullo slot attivo, come `hf mf eload` (opcode 4000, a blocchi da al massimo 31), poi imposta UID, ATQA, SAK e ATS con econfig. Da lì Genera, Genera ora, Play e Raffica usano sempre quella copia: a ogni UID il dump intero viene riscritto dal file (il blocco 0 ha l’UID nuovo e, per 4 byte, il BCC ricalcolato; i blocchi 1–63 sono gli stessi byte). La scheda non viene tolta dalla memoria né da `localStorage` durante la rotazione. **Rimuovi scheda** smette di usarla e non cancella lo slot.
5. **Genera** produce la quantità indicata (da 1 a 100) con la stessa regola e la mette nello stesso registro, con le caselle e il CSV. Non scrive il Chameleon. Vale per UID da 4 e da 7 byte. Se in un UID da 4 byte il primo byte fisso sarebbe `08` o `88`, quella posizione viene sorteggiata di nuovo fra i valori ammessi. Se tutti gli esempi da 7 byte iniziano con `04`, quel byte resta. Lo schema compare come `04xxxxxx4023xx`: i byte scritti sono fissi, `xx` è casuale. **Quasi-copia** (predefinito 25%) fa sì che, ogni tanto, l’UID sia invece la copia di un esempio con solo 1 o 2 byte non fissi cambiati. Non esce mai identico a un esempio. Vale per Genera, Genera ora, Prossimo e Play. 0 disattiva la quasi-copia. Gli esempi restano in `localStorage` su questo telefono o computer: riaprendo la pagina, anche dalla schermata Home, il campo si ricompila. **Cancella esempi** li toglie. Nessuna rete.
6. **Raffica** è separata da Play: niente attesa. Genera un UID, lo scrive con econfig, e appena la scrittura Bluetooth è finita fa il successivo. I comandi non si accavallano. **Pausa RFID** (predefinito 1 secondo, 0 = spenta) vale per Play e Raffica. Spegnere solo l’HF dello slot attivo non basta: il comando 1006 aggiorna il flag ma lascia acceso il periferico NFC, e se l’altro lato dello slot è già spento il firmware passa a uno slot che risponde ancora. La pausa disabilita HF e LF su tutti gli slot (1006, enable = 0) e poi riseleziona lo slot (1003): il firmware esegue `sense_end`, che chiude il radio NFC (`nrfx_nfct_uninit`). Un lettore non riceve ATQA né risposta LF. Allo scadere si riaccendono gli stessi slot, si riselecta quello di prima e si riscrive la scheda con lo stesso UID, ATQA e SAK. **Stop** ferma subito Play o Raffica: se una scrittura è già partita, quella finisce e non ne parte un’altra. Se la pausa era in corso, l’ultimo UID viene rimesso in emulazione. È solo in RAM finché non premi **Salva in flash**. Il registro tiene gli ultimi 500 UID.
7. Senza esempi, un UID da 4 byte non inizia con `08` né con `88` e uno da 7 byte inizia con `04` (prefisso NXP). Il pannello mostra l’UID attuale e gli ultimi generati, compresi quelli di **Genera**. Accanto a ogni UID c’è una casella. **Scarica CSV** salva le righe segnate; se non ne segni nessuna, salva tutto l’elenco. **Seleziona tutti** e **Deseleziona tutti** agiscono sull’elenco. Le colonne sono `timestamp`, `uid`, `length(bytes)`, `atqa`, `sak`. Il file è creato nel browser con un Blob, senza rete.

La rotazione non usa rete: il caso viene da `crypto.getRandomValues` e il timer è locale. Su iPhone tieni Bluefy in primo piano con lo schermo acceso, altrimenti iOS sospende la pagina e il timer si ferma. Se il Bluetooth cade, la rotazione si ferma e non tenta un’altra scrittura. Un errore di scrittura ferma il ciclo e lascia l’ultimo UID applicato con successo.

## Sviluppo in locale

`npm install` scarica solo Vite, in fase di sviluppo. L’app in esecuzione non lo usa. Il `base` di Vite è `/chameleon-ultra-web/`, lo stesso percorso del sito Pages, così asset e service worker coincidono con la pubblicazione.

```bash
npm install
npm test
npm run build
npm run preview
```

Apri [http://127.0.0.1:43123/chameleon-ultra-web/](http://127.0.0.1:43123/chameleon-ultra-web/).

`npm run build` produce `dist/` (sito con service worker, pubblicato su Pages) e `dist-single/index.html` (CSS e JavaScript nello stesso file, senza richieste esterne). Per servire `dist/` con un server statico qualunque, la cartella deve chiamarsi `chameleon-ultra-web` e stare sotto la radice del server, perché i percorsi assoluti partono da `/chameleon-ultra-web/`.

`npm run dev` è lo stesso indirizzo, con ricarica automatica. In sviluppo il service worker non viene registrato.

## Protocollo

Stesso frame della CLI ufficiale [ChameleonUltra](https://github.com/RfidResearchGroup/ChameleonUltra).

Frame (`software/script/chameleon_com.py`, `firmware/application/src/utils/netdata.h`):

```
11 | LRC1 | CMD u16 BE | STATUS u16 BE | LEN u16 BE | LRC2 | DATA | LRC3
```

`LRC` è il complemento a due su 8 bit della somma dei byte. Dal client lo status è `0x0000`. SOF = `0x11`, quindi LRC1 = `0xEF`.

BLE: Nordic UART in `firmware/nrf52_sdk/components/ble/ble_services/ble_nus/ble_nus.c`.

| Ruolo | UUID |
| --- | --- |
| Servizio | `6e400001-b5a3-f393-e0a9-e50e24dcca9e` |
| RX (scrivi verso il dispositivo) | `6e400002-b5a3-f393-e0a9-e50e24dcca9e` |
| TX (notify dal dispositivo) | `6e400003-b5a3-f393-e0a9-e50e24dcca9e` |

Il nome pubblicizzato è `ChameleonUltra`. Le risposte partono a blocchi di 20 byte finché l’MTU non sale.

| Comando CLI | Opcode | Payload |
| --- | --- | --- |
| `hw version` | 1000 GET_APP_VERSION | risposta: major, minor |
| `hw mode` | 1001 / 1002 | `0` emulatore, `1` lettore |
| `hw slot change` | 1003 SET_ACTIVE_SLOT | slot firmware 0–7 |
| `hw slot type` | 1004 + 1005 | slot + tipo u16 BE. MIFARE Classic 1K = 1001 |
| `hw slot enable --hf` | 1006 | slot, sense HF = 2, enable = 1 |
| `hw slot nick` | 1007 / 1038 | nome UTF-8, max 32 byte |
| `hw slot store` | 1009 SLOT_DATA_CONFIG_SAVE | vuoto |
| `hw slot list` | 1018, 1019, 1023, 4018, 4009 | info, abilitati, anticoll, config MF1 |
| `hf mf econfig` | 4001 / 4018 | `uidlen\|uid\|atqa[2]\|sak\|atslen\|ats` |

Gli slot della CLI partono da 1; sul filo sono 0–7. La lettura dell’elenco cambia slot solo per leggere l’anticollisione, poi ripristina lo slot attivo.

`npm test` confronta i frame generati qui con `struct.pack` della CLI (`chameleon_com.py`).
