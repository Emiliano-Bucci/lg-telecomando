# Installare e provare Telecomando

## Installare sul telefono (Android 8 o successivo, arm64)

1. Copia `apk/Telecomando-0.1.3.apk` sul telefono (Google Drive, cavo USB, un messaggio a te stesso).
2. Aprilo dal telefono. Android chiede di consentire l'installazione da quell'app: consenti e torna indietro.
3. Tocca Installa. Se Play Protect avvisa che lo sviluppatore è sconosciuto, scegli di installare comunque: l'app non è sul Play Store.

Con il cavo e il debug USB attivo: `. ./android-env.sh && adb install -r apk/Telecomando-0.1.3.apk`.

## Aggiornare

Alza `version` in `src-tauri/tauri.conf.json`, poi `. ./android-env.sh && bash scripts/build-apk.sh`.
L'APK esce in `src-tauri/gen/android/app/build/outputs/apk/universal/release/`.

Serve la stessa chiave di firma, fuori da git: `~/.android/lg-telecomando/` (`release.jks` e
`keystore.properties` con la password; la build legge la copia in `src-tauri/gen/android/`).
Fanne una copia di sicurezza: senza, per aggiornare bisogna disinstallare l'app e abbinare di nuovo la TV.

## Prove con la TV vera

Finora l'app è stata provata solo con una TV simulata.

Prima: telefono e TV sulla stessa rete. Per l'accensione, attiva sulla TV l'accensione da
dispositivi mobili o via wifi (il nome della voce cambia con il modello).

1. **Trovare la TV**: apri l'app. Se non compare entro pochi secondi, inserisci l'IP che leggi nelle impostazioni di rete della TV.
2. **Abbinare**: accetta la richiesta sulla TV. Chiudi e riapri l'app: non deve chiederla di nuovo.
3. **Tasti**: frecce, OK, Indietro, Home. Un tocco, un passo. Riprova dopo qualche minuto di pausa.
4. **Impostazioni**: l'ingranaggio deve aprire il menu rapido della TV.
5. **Volume**: su, giù, muto; poi cambialo dal telecomando LG: il numero nell'app deve seguirlo.
6. **App**: le icone sono quelle vere? Netflix, Disney+, Prime Video, DAZN e YouTube sono tra i preferiti e si aprono?
7. **Canali e ingressi**: elenco, ricerca, apertura di un canale, cambio di HDMI.
8. **Preferiti**: aggiungi, togli, riordina, poi riapri l'app: l'ordine deve restare.
9. **Spegnere e accendere**: spegni dall'app e lasciala aperta: il pulsante per accendere deve comparire subito. Aspetta un minuto e toccalo. Riprova spegnendo con il telecomando LG.
10. **TV fuori dalla rete**: con la TV accesa ma scollegata dal wifi l'app deve dire «Non trovo la TV in rete», e dopo 10 secondi di accensione suggerire il telecomando LG o di staccare la corrente.
11. **Caduta del wifi**: spegni e riaccendi il wifi del telefono: deve ricollegarsi da sola.
12. **Scrivere**: apri la ricerca della TV, tocca Scrivi e digita: il testo deve comparire sulla TV. Netflix e YouTube di solito accettano solo le frecce.
