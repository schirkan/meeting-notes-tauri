# T-517: Echo cancellation (Alpha) - Archiv

## Kontext
Status: not working

Die Alpha wurde in v0.1.9 entfernt: Praxistests zeigten keine verlaessliche
Verbesserung der Mikrofon-Transkripte ([T-519](./T-519-echo-cancellation-alpha-abnahme.md)).
Alte Einstellungen werden ignoriert und beim Speichern nicht mehr ausgegeben
(Beleg: `settings.rs` behandelt `user.transcription.echoCancellation` nicht).
Dieser Eintrag bewahrt die Entscheidung; die damaligen Implementierungsbelege
wurden mit dem Feature geloescht.
Reifegrad: Alpha
Prioritaet: medium
Abhaengigkeiten: [T-403: Einstellungen](./T-403-settings-dialog-mit-verbindung-testen-button.md), [T-511: Transkriptionsquellen](./T-511-transkriptions-quellen-auswaehlen.md)

## Bedienung und Vertrag (historisch)

Der Schalter stand unter **Settings > Transcription > Echo cancellation (Alpha)**
und steuerte `user.transcription.echoCancellation` (Default `false`). Er galt
nur bei gleichzeitig aktivem Mikrofon und Speaker-Loopback. Die App bearbeitete
nur den Mikrofonpfad vor Azure Speech; Wiedergabe und ausgehender Ton anderer
Apps blieben unveraendert. Technischer Ablauf in [T-518](./T-518-echo-cancellation-audio-pipeline.md),
Hardware-Nachweis in [T-519](./T-519-echo-cancellation-alpha-abnahme.md).

## Workboard
`4f1a482b-afa7-42a3-a933-ef145302a856`
