# T-538: Dialog schliesst beim Klick nach unten ausserhalb

## Kontext
Status: umgesetzt
Prioritaet: low
Abhaengigkeiten: T-403

Der Settings-Dialog schloss, sobald die Maustaste losgelassen wurde - auch
dann, wenn sie innerhalb des Dialogs gedrueckt wurde. Beim Markieren von Text
im Dialog schloss er dadurch unerwartet, weil die Auswahl mit einem Zug nach
aussen endete.

**Ziel:** Der Dialog schliesst nur, wenn die Maustaste ausserhalb des Dialogs
gedrueckt wird.

**Abgrenzung:** Es aendert sich nur, wann der Dialog schliesst. Inhalt,
Bedienung und Layout bleiben unveraendert.

## Anforderungen
- [x] **Schliessen beim Druecken ausserhalb**: Ein Mausklick ausserhalb des Dialogs schliesst ihn. - **Beleg:** `src/renderer/src/components/SettingsDialog.tsx` (`onMouseDown` auf dem Overlay), UI-Test `the settings dialog stays open when the mouse is released outside after a click inside`.
- [x] **Bleib offen beim Loslassen ausserhalb**: Wird die Maustaste im Dialog gedrueckt und ausserhalb losgelassen, bleibt der Dialog offen. - **Beleg:** `src/renderer/src/components/SettingsDialog.tsx`, UI-Test `the settings dialog stays open when the mouse is released outside after a click inside`.
- [x] **Kein Schliessen durch Klicks im Dialog**: Klicks auf Felder und Knöpfe im Dialog schliessen ihn nicht. - **Beleg:** `src/renderer/src/components/SettingsDialog.tsx` (`event.target === event.currentTarget`).
- [x] **Escape und Schliessen-Knopf bleiben**: Der Dialog schliesst weiterhin ueber **Escape** und ueber den Schliessen-Knopf. - **Beleg:** `src/renderer/src/components/SettingsDialog.tsx`, `src/renderer/src/use-app-state.ts`.

## Approach
- **`onMouseDown` statt `onClick`**: Der Klick wird beim Loslassen ausgeloest und damit auch nach einer Auswahl im Dialog. Das Druecken loest sofort aus - und nur dort, wo die Taste gedrueckt wurde.
- **Der Zielvergleich entscheidet**: Nur ein Druck auf das Overlay selbst schliesst. Ein Druck auf ein Feld im Dialog erreicht das Overlay zwar auch, hat aber ein anderes Ziel.

## Grenzen
- Ein Zug, der ausserhalb beginnt und im Dialog endet, schliesst den Dialog beim Druecken. Das ist die gewuenschte Reihenfolge.
- Andere Dialoge (`About`, `Cost per model`, Verbindungstest) nutzen dieselbe Komponente und schliessen sich damit genauso.

## Verifikation
- `npm run test:unit` - 160 Node- und UI-Tests, davon ein neuer Fall ("the settings dialog stays open when the mouse is released outside after a click inside")
- `npm run typecheck`, `npm run lint`, `npm run check:specs`
