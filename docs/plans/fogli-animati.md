# Fogli animati e trascinabili

Oggi `src/ui/layout/Sheet.tsx` appare e sparisce di colpo e non si trascina. Lo usano cinque fogli: Numeri, Scrivi e Ingressi (montati da `src/App.tsx`), il foglio di un'app o di un canale (`src/shared/ItemSheet.tsx`, montato da `AppsScreen` e `ChannelsScreen`) e la conferma «Dimenticare la TV?» in `TvInfoScreen`. Tutti si montano con `{condizione && <Foglio />}`: alla chiusura il nodo sparisce subito e l'uscita non può animarsi.

La soluzione ha due parti. `SheetPresence` tiene montato il foglio finché l'uscita è finita; `Sheet` contiene la molla, il gesto e il backdrop. I singoli fogli restano quasi uguali.

Regole per tutti i task:
- Librerie: `@react-spring/web` e `@use-gesture/react`, già installate prima della run. Nessun altro pacchetto.
- I test usano la TV finta, mai quella vera.
- Testi in italiano, codice e commit in inglese, colori solo dai token.
- Fuori perimetro: le animazioni di tasti, tab e pagine.
- I test guardano gli stati, senza attese fisse (`waitForTimeout` vietato nei test nuovi).

## Contratto tra i due task
- `src/ui/layout/SheetPresence.tsx` esporta `SheetPresence` e `useSheetPresence()`.
- `<SheetPresence>{aperto && <Foglio />}</SheetPresence>`: quando il figlio diventa falso, l'ultimo figlio resta montato, con `present: false`, fino alla chiamata di `onExited`.
- Se il figlio ricompare durante l'uscita, il nodo in uscita si smonta e ne nasce uno nuovo (chiave nuova): stato interno da zero, come oggi a ogni apertura. Il nuovo parte dalla posizione a cui era arrivato il vecchio, quindi a schermo non c'è un salto.
- `useSheetPresence()` restituisce `{ present: boolean, onExited: () => void, position: { current: number | null } }`. In `position` il foglio in uscita scrive quanti pixel di sé sono ancora visibili (altezza meno `y`); quello nuovo parte da `y` = propria altezza meno quel valore, limitata tra 0 e la propria altezza, poi rimette `null`. Il bordo superiore resta così nello stesso punto anche se il foglio nuovo ha un'altezza diversa. `SheetPresence` rimette `null` anche a uscita finita: l'apertura successiva parte dal bordo inferiore. Fuori da un `SheetPresence` vale `present: true`, `onExited` non fa nulla e `position.current` è `null`.
- Classi usate dai test: `.velo` il contenitore a tutto schermo che riceve il tocco fuori dal foglio, `.velo-fondo` lo sfondo scuro (elemento a sé, dentro `.velo`), `.foglio` il pannello con `role="dialog"`, `.foglio header` la testata, `.foglio-corpo` la parte che scorre.

## Task
- [x] T1 — Foglio condiviso con molla, trascinamento e uscita animata | tipo: ui | file: src/ui/layout/Sheet.tsx, src/ui/layout/SheetPresence.tsx, src/ui/layout/useSheetMotion.ts, src/ui/layout/shouldDismiss.ts, src/ui/useReducedMotion.ts, src/ui/layout/layout.css, src/dev/pages/foglio.tsx, src/ui/layout/Sheet.test.tsx, src/ui/layout/SheetPresence.test.tsx, src/ui/layout/shouldDismiss.test.ts, e2e/fogli.spec.ts | dipende da: -
  - AC1: QUANDO il figlio di `SheetPresence` diventa falso IL SISTEMA DEVE tenere montato lo stesso nodo con `present: false`, smontarlo solo alla chiamata di `onExited`, e montare un'istanza nuova con `present: true` e stato da zero se il figlio ricompare prima; `position` vale `null` a uscita finita → verifica: unit `presenza: smonta solo a uscita finita`
  - AC2: QUANDO inizia l'uscita IL SISTEMA DEVE nascondere subito il foglio agli strumenti di accessibilità, riportare il focus all'elemento di prima, ignorare Esc, X e tocco sul backdrop, e non toccare più il focus quando il nodo si smonta → verifica: unit `foglio: focus durante l'uscita`
  - AC3: QUANDO si rilascia il foglio IL SISTEMA DEVE chiuderlo con velocità verso il basso oltre 0,5 px/ms, tenerlo aperto con velocità verso l'alto oltre 0,5 px/ms, e negli altri casi chiuderlo solo oltre la soglia, che è il minore tra 120 px e un terzo dell'altezza; se il dito è fermo da più di 50 ms la velocità vale 0 → verifica: unit `rilascio: distanza e velocità`
  - AC4: QUANDO si trascina il foglio verso il basso e il dito resta giù a metà IL SISTEMA DEVE spostarlo degli stessi pixel del dito e dare a `.velo-fondo` un'opacità di 1 meno spostamento diviso altezza, senza mai superare la posizione aperta se il dito va verso l'alto → verifica: e2e `foglio: trascinamento`
  - AC5: QUANDO si rilascia prima della soglia da fermo, o il genitore rifiuta la chiusura, IL SISTEMA DEVE riportare il foglio alla posizione aperta con opacità 1 → verifica: e2e `foglio: trascinamento`
  - AC6: QUANDO si rilascia oltre la soglia, o con un colpo veloce verso il basso più corto della soglia, IL SISTEMA DEVE chiamare la chiusura una volta sola e portare il foglio verso il basso dalla posizione del dito, senza tornare più in alto → verifica: e2e `foglio: trascinamento`
  - AC7: QUANDO il foglio entra o esce IL SISTEMA DEVE muoverlo tra il bordo inferiore e la posizione aperta senza rimbalzo, con l'opacità di `.velo-fondo` legata alla posizione in ogni fotogramma, e togliere `.velo` dal documento a uscita finita; durante l'uscita un punto sopra la schermata sotto deve colpire quella schermata, e una riapertura deve far risalire il foglio dalla posizione a cui era arrivato → verifica: e2e `foglio: entrata e uscita`
  - AC8: MENTRE è attivo il movimento ridotto IL SISTEMA DEVE aprire e chiudere il foglio senza nessun fotogramma in posizione intermedia → verifica: e2e `foglio: entrata e uscita`
  - AC9: QUANDO si usa un dito vero IL SISTEMA DEVE, con il contenuto più alto dello spazio, far scorrere `.foglio-corpo` lasciando fermo il foglio e trascinarlo dalla testata; con il contenuto che ci sta, trascinarlo anche dal corpo e da un pulsante senza attivarlo; un tocco su un pulsante lo attiva una volta → verifica: e2e `foglio: scorrimento e tocchi`
  - INV1: focus iniziale, X, tocco sul backdrop ed Esc funzionano come oggi con `Sheet` montato da solo → verifica: unit `foglio: focus e chiusura`
  - INV2: Tab e Shift+Tab girano dentro il foglio ai due estremi, e senza `SheetPresence` il focus torna all'elemento di prima allo smontaggio → verifica: unit `foglio: Tab e ritorno del focus`
  - movimento: il foglio entra dal basso ed esce verso il basso, per mostrare da dove viene e dove va; il backdrop si scurisce con la sua posizione; il gesto risponde al dito. Nient'altro si anima.
  - Un solo valore animato, `y` in pixel (0 aperto, altezza del pannello chiuso). L'opacità di `.velo-fondo` si calcola da `y`. `.velo-fondo` ha il colore `var(--velo)` e `pointer-events: none`; `.velo` è trasparente e resta il genitore diretto di `.foglio`, perché il test esistente lo tocca come backdrop.
  - Molla: `tension: 320`, `friction: 36`, `clamp: true`. Al rilascio parte da `y` corrente con la velocità del dito, in px/ms con il segno (positiva verso il basso). L'altezza si misura prima del primo disegno e di nuovo a ogni partenza, perché il contenuto può cambiare (elenco degli ingressi, tastiera del telefono).
  - Alla chiusura il componente chiama `onClose` e si comporta secondo `present`: se resta `true` il genitore ha rifiutato e il foglio torna aperto; se diventa `false` esce. Durante il trascinamento X, Esc e indietro partono dalla posizione corrente.
  - Il foglio si riprende mentre entra o mentre torna su: il trascinamento parte dalla `y` a schermo. Durante l'uscita no, perché i tocchi devono passare alla schermata sotto; riaprirlo in quel momento lo fa risalire da dove si trova (vedi il contratto).
  - Durante l'uscita `.velo` ha `inert`, `aria-hidden="true"` e `pointer-events: none`. I test esistenti cercano il foglio per ruolo subito dopo la chiusura: `aria-hidden` li tiene verdi.
  - Se l'altezza misurata è 0 (jsdom) entrata e uscita sono immediate. `matchMedia` in jsdom non esiste: `useReducedMotion` lo legge con un controllo e reagisce ai cambi. Non usare `useReducedMotion` di react-spring, che cambia un'impostazione globale e in jsdom fallisce.
  - Con il movimento ridotto apertura, chiusura e ritorno sono immediati; il trascinamento segue comunque il dito.
  - Zona del gesto: tutto il foglio quando il contenuto ci sta; solo la testata quando `.foglio-corpo` scorre. `touch-action: none` dove si trascina, `pan-y` sul corpo che scorre. Quando il contenuto ci sta, `.foglio-corpo` ha lui stesso `touch-action: none`: con `overflow: auto` è un contenitore di scorrimento e il valore messo su `.foglio` non varrebbe al suo interno, quindi il browser interromperebbe il gesto con `pointercancel`. La misura si rifà quando il contenuto o la finestra cambiano altezza (`ResizeObserver`, con un controllo perché in jsdom manca). Il gesto non parte da `input` e `textarea`. Un trascinamento finito sopra il backdrop non conta come tocco sul backdrop.
  - A scorrere è `.foglio-corpo`, non più `.foglio`: la testata resta visibile. `.foglio` non ritaglia il contenuto (niente `overflow: hidden`), perché l'avviso `.avviso` di Ingressi è `position: fixed` dentro il foglio e può stare più in alto del pannello.
  - Il focus iniziale usa `preventScroll: true`: all'inizio il pannello è fuori dallo schermo.
  - Funziona con `StrictMode`, attivo in `src/main.tsx`: effetti montati due volte non devono perdere l'entrata né il ritorno del focus. I test unit `presenza: smonta solo a uscita finita` e `foglio: focus durante l'uscita` montano dentro `<StrictMode>`, perché gli e2e girano su una build di produzione dove non ha effetto.
  - Pagina di prova `/?pagina=foglio&caso=<nome>`, con `SheetPresence`. In ogni caso: un pulsante `Apri` in alto, un pulsante `Sotto: <n>` in alto che conta i tocchi, il testo `Chiusure: <n>` che conta le chiamate a `onClose`; il foglio ha titolo `Prova` e un pulsante `Tocchi: <n>` che conta i tocchi. Casi: `corto` (contenuto che ci sta, più alto di 360 px), `lungo` (40 righe), `rifiuta` (come `corto`, ma `onClose` conta e non chiude), `avviso` (foglio basso con un `Toast`).
  - Negli e2e: i fotogrammi si raccolgono nella pagina con `requestAnimationFrame` (posizione di `.foglio`, opacità di `.velo-fondo`, `document.elementFromPoint` sul pulsante `Sotto`) e si controllano dopo. I gesti di `foglio: scorrimento e tocchi` usano tocchi veri con `Input.dispatchTouchEvent` via CDP, perché il mouse non prova `touch-action`; gli altri gesti usano `page.mouse`. Per un rilascio da fermo il test registra nella pagina l'istante dell'ultimo `pointermove` e, con il dito giù, aspetta con `page.waitForFunction` che siano passati più di 50 ms. Per la riapertura durante l'uscita il ciclo dei fotogrammi preme `Apri` da sé quando il foglio è tra il 20% e l'80% della corsa. In `foglio: trascinamento` il caso `avviso` controlla che l'avviso resti visibile e si sposti con il foglio.
  - Riferimento in sola lettura per l'idea: `~/Desktop/projects/finanza/src/ui/dialog/`. Non copiarne le convenzioni.
  - screenshot toccati: nessuno
- [x] T2 — Uscita animata in tutti i fogli dell'app | tipo: ui | file: src/App.tsx, src/shared/ItemSheet.tsx, src/screens/apps/AppsScreen.tsx, src/screens/channels/ChannelsScreen.tsx, src/screens/tv-info/TvInfoScreen.tsx, src/screens/sheets/InputsSheet.tsx, src/back-layers.test.ts, src/App.test.tsx, e2e/fogli-app.spec.ts | dipende da: T1
  - AC1: QUANDO si chiude ognuno dei fogli Numeri, Scrivi, Ingressi, app, canale e «Dimenticare la TV?» IL SISTEMA DEVE farlo uscire verso il basso e togliere `.velo` dal documento a uscita finita, con la stessa uscita per X, tocco sul backdrop, Esc, indietro e Annulla → verifica: e2e `fogli dell'app: uscita`
  - AC2: QUANDO si tocca Canali nel foglio Numeri IL SISTEMA DEVE mostrare subito la scheda Canali con il foglio che finisce di uscire sopra di essa → verifica: e2e `fogli dell'app: uscita`
  - AC3: MENTRE il foglio di un'app è ancora montato in uscita IL SISTEMA DEVE usare il tasto indietro per lasciare la scheda App, con un solo passo → verifica: unit `indietro: durante l'uscita del foglio`
  - AC4: MENTRE Ingressi è ancora montato in uscita con un cambio ingresso in corso, e si è aperto Numeri, IL SISTEMA DEVE lasciare aperto Numeri quando la TV risponde; lo stesso vale per il foglio di un'app chiuso durante «Apri sulla TV» quando si è aperto quello di un'altra app → verifica: unit `fogli: una risposta in ritardo non chiude il foglio nuovo`
  - INV1: ogni apertura e chiusura dal telecomando funziona come oggi → verifica: unit `app montata: ogni apertura del telecomando`
  - INV2: il tasto indietro chiude prima il foglio, poi la pagina, poi la scheda → verifica: unit `navigazione: indietro del telefono`
  - INV3: il tasto indietro chiude il foglio della pressione lunga e resta nella scheda → verifica: unit `indietro: chiude il foglio della pressione lunga e resta nella scheda`
  - INV4: il percorso completo con i fogli di app e canale resta uguale → verifica: e2e `percorso: dal primo avvio a un nuovo preferito`
  - INV5: Scrivi mette il focus nel campo e si chiude con indietro → verifica: e2e `scrivi: dal telecomando al campo della TV`
  - movimento: gli stessi di T1, applicati a tutti i fogli; nessuna animazione propria dei singoli fogli.
  - Un `SheetPresence` per ogni foglio: chiuderne uno e aprirne subito un altro fa uscire il primo mentre entra il secondo.
  - In `src/App.tsx` i tre fogli si montano accanto alla scheda e a `TabBar`, non dentro la scheda Telecomando: altrimenti il passaggio a Canali smonterebbe Numeri di colpo.
  - `src/navigation.ts` non cambia. In `ItemSheet` il livello del tasto indietro resta attivo solo con `present: true`: `useBackLayer(present, onClose)`.
  - Le risposte della TV che arrivano durante l'uscita non chiamano `onClose`: vale per `InputsSheet` e per `open()` in `ItemSheet`, anche a foglio già smontato.
  - Se sparisce la schermata sotto (TV dimenticata, collegamento perso, apertura di Modifica preferiti) il foglio va via con lei, senza animazione: è voluto.
  - I test unit di AC3 e AC4 danno al pannello un'altezza finta (`offsetHeight` e `getBoundingClientRect`), altrimenti in jsdom l'uscita è immediata. Per tenere ferma l'uscita senza dipendere dai tempi usano `Globals.assign({ frameLoop: 'demand' })` di `@react-spring/web`, rimesso a `'always'` a fine test, e controllano che `.velo` sia ancora nel documento prima di proseguire. In AC4 le risposte di `switchInput` e `launchApp` si trattengono con una promessa risolta dal test.
  - L'e2e `fogli dell'app: uscita` parte dalla TV simulata abbinata e raccoglie i fotogrammi come in T1; ogni foglio usa un modo di chiusura diverso.
  - screenshot toccati: nessuno

## Prova sul telefono
Dopo la run serve un APK nuovo, installato sopra la 0.1.1. Un test non misura fluidità e sensazione del gesto. Le prove 1-8 non dipendono dalla risposta della TV, ma l'app deve essere collegata per mostrare il telecomando.
1. Apri e chiudi Numeri cinque volte con la X: il movimento è fluido, senza scatti né lampi all'inizio e alla fine.
2. Trascina Numeri lentamente dalla testata e fermati a metà: il foglio resta sotto il dito e lo sfondo si schiarisce. Rilascia poco sotto la partenza: torna su.
3. Trascina oltre un terzo e rilascia, poi prova un colpo breve e veloce: si chiude tutte e due le volte, continuando il movimento del dito.
4. Lancia il foglio verso il basso e poi riaprilo subito; riprendilo mentre torna su: nessun salto.
5. Inizia il trascinamento sopra una cifra: il foglio si muove e la cifra non parte. Un tocco normale sulla cifra la invia.
6. Apri Scrivi: la tastiera si apre senza far saltare il foglio. Chiudilo trascinando: tastiera e foglio scendono insieme.
7. Chiudi un foglio e tocca subito un tasto del telecomando: il tasto risponde.
8. Chiudi con il gesto o il tasto indietro di Android: stessa uscita, un solo livello alla volta. Il trascinamento verso il basso non deve aprire le notifiche né tornare alla schermata Home.
9. Tieni premuta un'app, poi un canale: il foglio sale mentre il dito è ancora giù, e il rilascio non attiva niente.
10. Nelle impostazioni di Android attiva «Rimuovi animazioni» e riapri l'app: i fogli appaiono e spariscono senza spostarsi.

## Autorizzazioni
- commit su branch: sì
- push branch claude/v1-telecomando: sì
- PR/merge/release: chiedi a fine piano

## Domande aperte
- Prima della run vanno installati e committati i due pacchetti: `npm install @react-spring/web@10.1.2 @use-gesture/react@10.3.1`. Serve la conferma dell'utente.
- T1: «si può riprendere mentre si muove» e «mentre esce non blocca i tocchi» si escludono durante l'uscita. Scelta: in uscita i tocchi passano sotto; il foglio si riprende in entrata e mentre torna su.
- T1: un foglio con contenuto che scorre si trascina solo dalla testata, anche quando l'elenco è in cima.
- T1 (MINOR del revisore): il task ha 11 file, 4 dei quali sono test. Resta intero: dividerlo allungherebbe la catena a tre task sugli stessi file.
- T1: nessuna lineetta in cima al foglio per suggerire il trascinamento, perché il design approvato non la prevede. Si può aggiungere.
- Altri punti che avrebbero bisogno di movimento, fuori da questo piano: l'avviso (`Toast`) che appare e sparisce di colpo; il cambio di scheda; l'apertura delle pagine Preferiti, Aggiungi preferito e La tua TV; il passaggio dalle schermate di stato al telecomando; i preferiti tolti o aggiunti nell'editor; il passaggio dai segnaposto agli elenchi di app e canali; la pressione sui pulsanti dentro i fogli e sulle righe degli elenchi, che oggi non dà risposta visiva.
