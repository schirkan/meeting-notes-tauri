# T-518: Echo cancellation - lokale Audio-Pipeline (Archiv)

## Kontext
Status: not working

Die lokale Verarbeitung wurde in v0.1.9 entfernt. Die folgenden Notizen sind
historisch und belegen keine Wirksamkeit auf Zielhardware.
Reifegrad: Alpha
Abhaengigkeiten: [T-517: Feature und Einstellungen](./T-517-echo-cancellation-alpha.md), [T-203: PCM](./T-203-audio-resampling-16khz-mono-pcm.md), [T-509: WASAPI](./T-509-audio-capture-auf-wasapirecorderbuilder-umstellen.md)

## Signalpfad

Der C#-Sidecar erhielt bereits zwei unabhaengige PCM-Quellen mit lokalen
Zeitmarken. Die Alpha sollte den Anteil des Lautsprechers im Mikrofonframe ueber
einen Managed-Ein-Tap-Filter abziehen; unveraendertes Mikrofon ging bei fehlender
Referenz, Warmup, Pause oder Stop an Azure. Keine Text-Deduplizierung, keine
neue Cloud-Verarbeitung, kein Roh-Audio in IPC, Logs oder Dateien.

## Fehleranalyse (24.11.2026)

Der Ein-Tap-Filter verlangte zum Einrasten eine Korrelation von mindestens 0,84 zu
**einer** verzoegerten Kopie. Ein direkter Schallpfad und eine aehnlich starke
Reflexion lagen jeweils darunter; die App schickte das Mikrofon dann unveraendert
an Azure (13,98 dB Daempfung bei einem Pfad, 0 dB bei zwei gleich starken Pfaden).
Die damaligen Tests modellierten jeweils nur eine verzoegerte Echokopie. Die Probe
belegt eine Grenze des Filters, nicht die Ursache auf dem Zielgeraet. Der
Hardware-Nachweis und die A/B-Abnahme stehen in
[T-519](./T-519-echo-cancellation-alpha-abnahme.md).

## Workboard
`4f1a482b-afa7-42a3-a933-ef145302a856`
