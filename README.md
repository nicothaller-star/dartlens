# DartLens

Darts spielen und automatisch zählen mit zwei Handys als Kameras und einem iPad als Bildschirm.

## So geht's

1. iPad: Seite öffnen, „Bildschirm“ wählen. Es erscheint ein Raum-Code und ein QR-Code.
2. Handys: QR-Code scannen (oder „Kamera“ wählen und den Code eingeben). Handys fest neben die Scheibe stellen, am besten links unten und rechts unten.
3. Auf jedem Handy die Scheibe einmal markieren: auf den äußeren Rand des Doppelrings in der Mitte von 20, 6, 3 und 11 tippen.
4. Spiel starten und werfen. Falsch erkannte Darts auf dem iPad antippen und richtig setzen.

## Technik

- Reine Website (HTML, CSS, JavaScript), läuft auf GitHub Pages.
- Verbindung zwischen den Geräten mit WebRTC über PeerJS.
- Erkennung: Jedes Handy vergleicht das Bild mit einem Referenzbild der Scheibe. Ein neuer Dart ergibt einen länglichen Fleck. Daraus wird eine Linie auf der Scheibe berechnet, die durch die Spitze geht. Das iPad nimmt den Schnittpunkt der Linien beider Kameras.

## Tests

```
node test/accuracy.mjs 40 unten   # Genauigkeit mit künstlichen Bildern
```
