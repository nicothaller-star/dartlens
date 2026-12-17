# DartLens

Darts spielen und automatisch zählen mit zwei Handys als Kameras und einem iPad als Bildschirm.

## So geht's

1. iPad: Seite öffnen, „Bildschirm“ wählen. Es erscheint ein Raum-Code und ein QR-Code.
2. Handys: QR-Code scannen (oder „Kamera“ wählen und den Code eingeben). Handys fest neben die Scheibe stellen, am besten links unten und rechts unten.
3. Die Handys messen die Scheibe automatisch ein (über 1.000 Punkte auf Ringen und Drähten) und führen die Messung alle paar Sekunden nach, falls ein Handy verrutscht. Nur als Notlösung kann man von Hand 4 Punkte setzen.
4. Spiel starten und werfen. Falsch erkannte Darts auf dem iPad antippen und richtig setzen.

## Technik

- Reine Website (HTML, CSS, JavaScript), läuft auf GitHub Pages.
- Verbindung zwischen den Geräten mit WebRTC über PeerJS.
- Einmessen (js/autocal.js): rote und grüne Ringe finden, Ellipse anpassen, Perspektive über die Bull-Mitte herausrechnen, Drehung an den Drähten bestimmen, dann an allen Kanten fein einpassen.
- Erkennung: Jedes Handy vergleicht das Bild mit einem Referenzbild der Scheibe. Ein neuer Dart ergibt einen länglichen Fleck. Daraus wird eine Linie auf der Scheibe berechnet, die durch die Spitze geht. Das iPad nimmt den Schnittpunkt der Linien beider Kameras.

## Tests

```
node test/accuracy.mjs 40 unten   # Genauigkeit der Dart-Erkennung mit künstlichen Bildern
node test/autocal.mjs             # Genauigkeit des automatischen Einmessens
```

## Caller-Stimme

Die natürliche englische Caller-Stimme besteht aus vorab erzeugten Aufnahmen in `audio/en-george/`,
erzeugt mit dem freien Sprachmodell Kokoro (Apache-2.0, Stimme „bm_george“) über `tools/gen_caller.py`.
Es ist keine Nachahmung einer echten Person.
