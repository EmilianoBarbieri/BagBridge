# BagBridge 3.0.0

Programma gratuito e open source per fotografi: libreria delle foto, sviluppo RAW, maschere AI e scatto collegato (tethering).
Gestisci la tua libreria, sviluppa file RAW a 16 bit e connetti la fotocamera direttamente dal tuo computer.

## Novità della 3.0

- Interfaccia con la struttura della 2.x: tre spazi di lavoro (Libreria, Sviluppo, Cattura); in Sviluppo e Cattura miniature verticali a sinistra e strumenti a destra, divisi nei moduli Tutti, Livelli, Tono, Colore, Effetti, Ottica e Uscita; Istogramma e Livelli sempre in cima. Ogni strumento si riordina trascinandolo, passa nell'altro pannello, si stacca in una finestra mobile e si riaggancia, e si può mostrare anche negli altri spazi (menu ⋯). Tema scuro e chiaro, aree di lavoro salvabili, scorciatoie da tastiera, italiano e inglese.
- Libreria senza catalogo: esplora cartelle, dischi, NAS e cloud. Stelle, etichette colorate e parole chiave salvate in XMP (compatibile con 2.x, Adobe Bridge e Lightroom). Rinomina di gruppo con annulla.
- Motore RAW a 16 bit sulla GPU (LibRaw, matrici colore camera, bilanciamento del bianco in kelvin, recupero alte luci, varianti/copie virtuali, esportazione TIFF/PNG 16 bit, JPEG/WebP con profili ICC).
- Strumenti: curve, ruote dei colori, editor colore, bianco e nero, vignettatura, grana, 32 simulazioni pellicola con nomi propri, LUT .cube, nitidezza, riduzione rumore, chiarezza/struttura, correzione obiettivi Lensfun, prospettiva, ritaglio e raddrizzamento.
- Fino a 8 livelli di regolazione (in ordine di sovrapposizione, Sfondo in fondo) con pennello, penna Bézier, gradienti lineari/radiali, gamma colore (ruota con spicchio), gamma di luminosità (Ombre, Mezzitoni, Luci) e maschere AI offline: soggetto/sfondo, profondità, oggetti con un clic, cielo, persone, volti. Pellicole anche su livelli separati.
- Scope (istogramma, forma d'onda, parade, vettorscopio), contagocce del bilanciamento (W), Normalizza, Incarnato, preset di bianco e nero, prospettiva con guide e raddrizzamento automatico (Auto, Livella, Verticale, Completo).
- Ritocco (polvere, correggi, clona) e rimozione automatica della polvere del sensore (strumento Ritocco → «Trova e togli la polvere»: i cerchi verdi restano modificabili).
- Prima/dopo intero (Y) e diviso (Maiusc+Y), cronologia delle modifiche, G per passare tra foto singola e griglia, «Rigenera anteprime» (pulsante ⟳ nella barra del browser o ⇧⌘P).
- Unioni di più scatti: in Libreria seleziona le foto, clic destro → Unisci → HDR, Focus stacking o Panoramica. Il risultato è un DNG lineare accanto alla prima foto («_HDR», «_Focus», «_Pano»), che si sviluppa come un RAW anche in altri programmi. Le panoramiche sono su una sola fila di scatti.
- Stili e preset (modulo Colore): «Importa…» legge gli stili di Capture One (.costyle, .costylepack, con le pellicole dei profili ICC trasformate in LUT), i preset di Lightroom / Camera Raw (.xmp, .lrtemplate, con i filtri graduati e radiali come livelli), i profili DCP (.dcp, per esempio le pellicole VSCO: tabelle colore e curva del profilo applicate come look; un avviso indica se il profilo è stato fatto per un'altra fotocamera) e cartelle di LUT .cube, anche dentro archivi .zip. Ogni cartella diventa una raccolta; passando sopra uno stile lo vedi sulla foto, con un clic lo applichi alle foto selezionate. La conversione è approssimata (i motori sono diversi): il simbolo ≈ indica cosa non è identico. Nitidezza, rumore, obiettivo e prospettiva non vengono importati.
- Apri con (clic destro su una miniatura o sulla foto, in Libreria e in Sviluppo): Photoshop, Lightroom, Bridge, Capture One, Affinity, ArtCraft e gli altri programmi trovati, oppure «Altra applicazione…». «Apri sviluppata con» crea prima un TIFF 16 bit Adobe RGB della foto sviluppata («_BB» nel nome) accanto all'originale.
- Viraggio a colori (ombre e luci) nel pannello Bilanciamento colore.
- Gradienti lineari e radiali parametrici come in Capture One: dopo averli disegnati restano modificabili con le maniglie nel visore (lineare: inizio, fine, centro per spostarlo; radiale: centro, raggi e rotazione, sfumatura; Maiusc = cerchio / stessa direzione), sono elencati nel pannello Livelli (Canc elimina quello selezionato) e si possono rasterizzare (pulsante «Rasterizza») per ritoccarli a pennello.
- Maschera di messa a fuoco (tasto F o pulsante nella barra): colora le zone più nitide; soglia e colore nella barra che compare sul visore. Funziona anche sul Live View dello spazio Cattura.
- Livelli: doppio clic sul nome (o clic destro → Rinomina) per rinominarli.
- Stili su un livello separato (Stili e preset → «Su un nuovo livello», o clic destro sullo stile): «Intensità dello stile» nel pannello Livelli lo dosa da 0 a 100 %, la gomma o una maschera lo limitano a una zona.
- Nuovo da appunti (Libreria, clic destro o ⌥⌘N, solo se negli appunti c'è un'immagine): una schermata o un'immagine copiata diventa un file PNG/TIFF nella cartella aperta («Appunti <data> <ora>»).
- Profilo «Come la fotocamera» (Colore → Base), predefinito per i RAW mai modificati: BagBridge misura il JPEG che la fotocamera ha salvato nel RAW (quello delle miniature) e parte dallo stesso tono, dagli stessi colori e dalla stessa correzione della vignettatura (con la correzione dell'obiettivo attiva vale quella), così l'immagine nel visore non cambia più dopo l'apertura. Si può tornare a «Standard» come predefinito nello stesso strumento.
- Bilanciamento del bianco: Come scattato, Automatico, Luce diurna, Nuvoloso, Ombra, Tungsteno, Fluorescente, Flash, Personalizzato.
- 48 stili inclusi (Stili e preset → BagBridge): correzioni rapide, ritratto, paesaggio, bianco e nero, pellicola, cinema e creativi.
- Gradiente radiale: l'ellisse interna tratteggiata (piena intensità) si trascina da sola; muovendo il bordo esterno resta ferma (Alt: lo segue).
- Cmd+I (Ctrl+I su Windows) inverte le maschere dei livelli selezionati; Cmd/Ctrl-clic e Maiusc-clic nella lista selezionano più livelli.
- Tethering per Fujifilm, Nikon, Canon e Sony con Live View (dove supportato), nomi dei file e regolazioni applicate al prossimo scatto. Le modifiche fatte con BagBridge 2.x si aprono in 3.0.

## Requisiti

- Mac con Apple Silicon (M1 o successivo): macOS 14 Sonoma o successivo.
- Mac Intel: macOS 11 o successivo (incluso Mac Pro 2013 con macOS 11 o 12).
- Windows 10/11 a 64 bit con Microsoft Edge o Google Chrome installati.
- Circa 2 GB di spazio libero su disco. Non serve internet: i modelli AI sono inclusi.

## Installazione su Mac

Apri `BagBridge_Mac_ARM_v3.0.0.dmg` (Apple Silicon) o `BagBridge_Mac_INTEL_v3.0.0.dmg` (Intel) e trascina BagBridge nella cartella Applicazioni.
Al primo avvio: l'app non è firmata da Apple (firma ad-hoc), quindi fai clic destro → Apri → Apri.
Se macOS continua a bloccarla, apri Terminale ed esegui una volta: `xattr -cr /Applications/BagBridge.app`.

## Installazione su Windows

Fai doppio clic su `BagBridge_Setup_x64_v3.0.0.exe` e segui l'installazione; poi avvia **BagBridge** dal menu Start.
Windows SmartScreen potrebbe mostrare un avviso: clicca "Ulteriori informazioni" → "Esegui comunque".
L'app ha una finestra propria (usa Microsoft WebView2, già presente in Windows 11 e in Windows 10 aggiornato; se manca si apre in una finestra di Edge/Chrome). Se non si apre nulla, avvia `BagBridge_con_console.bat` nella cartella di installazione: la finestra nera mostra l'errore da segnalare.
Per disinstallarla: Impostazioni › App.

## Tethering

Collega la fotocamera con un cavo USB dati. Chiudi altri programmi che usano la fotocamera (app di importazione, utility del produttore).
Impostazione da scegliere sulla fotocamera:

| Marca | Impostazione sulla fotocamera |
|---|---|
| Fujifilm (X-H2 e simili) | menu Connessione → «Scatto USB tethering AUTO» |
| Sony (A7R II/III e simili) | «Connessione USB» → «PC remoto» |
| Nikon (D810 e simili DSLR) | nessuna impostazione, fotocamera accesa |
| Canon EOS (5DS R e simili) | nessuna impostazione, fotocamera accesa, Wi-Fi spento |

Apri lo spazio Cattura: la fotocamera si collega da sola (se ce ne sono più di una, scegli quella giusta nell'elenco). I file vengono salvati nella cartella di destinazione (predefinita `Immagini/BagBridge Capture`) con il modello di nome scelto; gli scatti premendo il pulsante otturatore della fotocamera vengono scaricati automaticamente.
Nota: su Windows il tethering utilizza il driver di sistema (niente da installare); è una novità della 3.0, ancora sperimentale.

## Prova del tethering

Strumento incluso per verificare una fotocamera e scrivere un report:
- Su Windows: fai doppio clic su `Prova_Tethering.bat` nella cartella BagBridge.
- Su Mac: fai doppio clic su `Prova_Tethering_Mac.command` nel DMG (BagBridge deve essere già nelle Applicazioni).
Elenca le fotocamere, si connette, legge le impostazioni, chiede prima di modificarne una (e la ripristina), prima di scattare e prima della Live View.
Risultato: una cartella `BagBridge_prova_tethering_<data>` sul Desktop con `registro.txt` da inviare allo sviluppatore quando si segnala un problema.

## Dove sono le mie modifiche

Le modifiche sono non distruttive: le regolazioni sono salvate in `BagBridge/Settings/*.bagdev.json` accanto alle foto, stelle e parole chiave in XMP. I file originali non vengono mai modificati. Le cartelle possono essere spostate su un altro computer.

## Sostieni BagBridge
BagBridge è gratuito e open source. Se ti è utile, puoi sostenerne lo sviluppo con una donazione su PayPal, di importo libero:
il cuore ♥ in alto a destra nell'app, oppure Impostazioni → Sostieni BagBridge, oppure questo link:
https://www.paypal.com/donate/?business=BDAQVYDHMKLU8&no_recurring=0&currency_code=EUR

## Licenza e componenti open source

BagBridge è gratuito e open source. L'elenco dei componenti e delle licenze si trova in `OPEN_SOURCE_LICENSES.md`.
Codice sorgente e rilasci: https://github.com/EmilianoBarbieri/BagBridge .
Per segnalare problemi, usa la sezione "Issues" del repository.
