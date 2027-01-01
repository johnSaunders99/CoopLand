# CoopLand · 碼嶼

[English](README.md) · [繁體中文](README.zh-TW.md) · [简体中文](README.zh-CN.md) · [Français](README.fr.md) · **Deutsch** · [Español](README.es.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

CoopLand bringt Claude Code, Codex, Antigravity, DeepSeek und weitere Coding-Agenten in eine Desktop-App für Windows, mit einer Vorschauversion für macOS. Jeder Agent lebt auf einer Pixel-Art-Insel mit einem eigenen Raum. Chatten Sie mit einer Insel, lassen Sie Inseln einander Arbeit übergeben, oder öffnen Sie den Arbeitsbereich und verteilen Sie eine Aufgabe auf mehrere Agenten.

**[Für Windows x64 oder macOS (Vorschau) herunterladen](https://github.com/johnSaunders99/CoopLand/releases/latest)**

![Die Inseln von Codex, Claude und Antigravity rund um einen gemeinsamen Hafen.](docs/images/pixel-islands.png)

## Warum CoopLand

- **Alle Agenten an einem Ort.** Nutzen Sie die CLIs, die Sie bereits installiert und angemeldet haben. CoopLand startet sie und zeigt ihre Arbeit, speichert aber nie Ihre Schlüssel.
- **Inseln, die zusammenarbeiten.** Ein Agent kann eine Aufgabe an eine andere Insel übergeben, auf das Ergebnis warten und weitermachen. Jede Übergabe geben Sie selbst frei.
- **Sehen, wohin die Tokens gehen.** Das Nutzungsbuch zeigt den Tokenverbrauch je Durchlauf, Auftrag und Insel. Kontingente sehen Sie nur, wenn der Anbieter sie meldet.
- **Wissen, wann Sie gebraucht werden.** Freigaben, Rückfragen und mögliche Hänger landen in einem Posteingang und als Systembenachrichtigungen.

## Erste Schritte

1. Verwenden Sie Windows 10 oder 11 **x64** oder macOS 12 oder neuer auf Apple Silicon oder Intel (Vorschau). Installieren Sie mindestens einen Agenten und melden Sie sich an: Claude Code, Codex (die CLI aus der ChatGPT-Desktop-App), Antigravity oder DeepSeek Harness.
2. Laden Sie das ZIP für Ihr System aus dem [Release 1.5.0](https://github.com/johnSaunders99/CoopLand/releases/tag/v1.5.0) herunter und vergleichen Sie die SHA-256-Prüfsumme mit den Release-Notes. Bisherige Version im Einsatz? Beenden Sie CoopLand und sichern Sie den gesamten Datenordner, bevor Sie die neue Version öffnen.
   - **Windows:** Entpacken Sie den **ganzen Ordner** aus `CoopLand-1.5.0-win-x64.zip` und öffnen Sie `CoopLand.exe`. Die Datei ist nicht signiert, daher kann SmartScreen beim ersten Start warnen.
   - **macOS:** Entpacken Sie `CoopLand-1.5.0-mac-arm64.zip` (Apple Silicon) oder `CoopLand-1.5.0-mac-x64.zip` (Intel) und öffnen Sie `CoopLand.app`. Die macOS-Vorschau hat nur eine Ad-hoc-Signatur, keine Apple Developer ID und keine Beglaubigung durch Apple. macOS kann den ersten Start blockieren. CoopLand liest `PATH` aus Ihrer Login-Shell und findet so CLIs, die mit Homebrew, npm oder den offiziellen Installationsskripten installiert wurden.
3. Beim ersten Start prüft CoopLand, welche Agenten installiert sind, und führt dabei nur `--version` aus. Wählen Sie die gewünschten aus, und jeder wird zu einer Insel.
4. Klicken Sie auf eine Insel, um ihren Raum zu öffnen und daneben zu chatten. Die erste Nachricht fragt nach einem Projektordner. Wird eine CLI nicht gefunden, geben Sie ihre ausführbare Datei in den **Inseleinstellungen** an.

Chats und Einstellungen liegen unter Windows in `%APPDATA%\CoopLand` und unter macOS in `~/Library/Application Support/CoopLand`, nicht neben der App. Um sie auf ein anderes Laufwerk zu legen, nutzen Sie **Speicherort ändern…** unter **Inseleinstellungen › Daten und Speicher**. Prüfpunkte werden nach 30 Tagen oder ab 2048 MB pro Projekt automatisch aufgeräumt; beide Grenzen lassen sich ändern.

## Funktionen

### Inseln und Räume

![Inselmodus: links der Raum von Claude Code, rechts der Chat.](docs/images/island-chat.png)

- **Inselmodus und Arbeitsmodus.** Ein Schalter wechselt zwischen einem einfachen Chat neben dem Raum einer Insel und dem vollen Arbeitsbereich mit Projekten, Chats, Aufgabenübersicht und Statistik. Der geöffnete Chat bleibt dabei offen.
- **Räume.** Unteragenten betreten den Raum, arbeiten an einem Schreibtisch, übergeben ihren Bericht an die Hauptfigur und gehen wieder. Hintergrundbefehle laufen als Maschinen. Klicken Sie auf eine Figur oder Maschine, um zu sehen, was sie tut, ihre Karte zu öffnen oder sie zu stoppen. Jeder Raum folgt dem Thema seiner Insel, oder Sie wählen selbst einen.
- **Zusammenarbeit der Inseln.** Ein Agent kann auf einer anderen Insel einen Arbeitsagenten starten, auf dessen Ergebnis warten und weitermachen. Die Freigabekarte zeigt beide Inseln, Modell, Aufwand, Zugriff und den vollständigen Prompt. Das Menü **Zusammenarbeiten** bietet vier Vorlagen: Übergabe, Zweitmeinung, Gemeinsame Prüfung und Bis zur Abnahme. Solange die Arbeit läuft, besucht der Arbeitsagent den Raum der auftraggebenden Insel, und ein Papierflieger bringt den Bericht zurück.
- **Desktop-Inseln.** Schalten Sie sie ein, um eine kompakte Inselleiste auf dem Desktop zu behalten, während Sie in anderen Fenstern arbeiten. Freigaben erledigen Sie dort, ohne das Hauptfenster zu öffnen.

### Agenten und Modelle

- **Empfohlene Agenten.** Claude Code, Codex, Antigravity und DeepSeek. DeepSeek läuft über DeepSeek Harness, wenn es installiert ist, sonst über Claude Code mit Ihrem eigenen API-Schlüssel.
- **Weitere Agenten.** **+ Insel hinzufügen** listet Gemini CLI, Qwen Code, OpenCode, Kiro, Kimi Code und Grok Build über ACP sowie DeepSeek, GLM und Kimi über Claude Code. CoopLand prüft die installierte Version und verlinkt die offizielle Installationsanleitung. Es installiert nie selbst eine CLI.
- **Modellauswahl.** Jede Insel zeigt die Modelle, die ihre CLI meldet, mit den Aufwandsstufen, die jedes Modell unterstützt. Das Abrufen der Liste sendet keine Nachricht.
- **Turbo für Antigravity.** Turbo erlaubt jeden Schritt eines Antigravity-Chats automatisch und hält jede automatische Freigabe im Chat fest.
- **Hintergrundarbeit und Unteragenten.** Unteragenten und Hintergrundbefehle von Claude und Codex erscheinen live als Karten mit eigenen Token-Zahlen und, wo die CLI es unterstützt, mit einer Stopp-Schaltfläche.

### Arbeitsbereich

![Eine Aufgabenübersicht mit Token-Aufschlüsselung und Ablaufzeitleiste.](docs/images/assignment-board.png)

- **Chats.** Chats aus verschiedenen CLIs liegen gemeinsam unter demselben Projekt. Setzen Sie einen Chat fort, prüfen Sie eine vorgeschlagene Aktion oder stoppen Sie einen Durchlauf, ohne das Terminal zu wechseln.
- **Aufgabenübersicht.** Verteilen Sie eine Aufgabe auf mehrere Inseln und legen Sie fest, welche Aufträge auf andere warten. Token-Zahlen erscheinen live für jeden Auftrag und für die ganze Aufgabe.
- **Posteingang.** Stilles Nachdenken, ein langsamer Befehl und ein möglicher Hänger sind getrennte Zustände. Freigaben, Rückfragen und Arbeit, die einen Blick braucht, landen im Posteingang und als Systembenachrichtigungen.
- **Schatten-Git-Prüfpunkte.** Vergleichen Sie ein Projekt vor und nach einem Durchlauf und sehen Sie sich eine Wiederherstellung an, bevor Sie sie anwenden. Die Snapshots liegen im Datenordner von CoopLand, nicht in der Git-Historie des Projekts.
- **Zustellbelege.** Kann CoopLand nach einem Neustart nicht bestätigen, dass ein Bericht oder eine Übergabe angekommen ist, sendet es sie nicht automatisch erneut. Prüfen Sie den Beleg und entscheiden Sie dann.

### Nutzung und Kontingente

![Statistik: tägliche Nutzung und Tokens nach Insel und Modell.](docs/images/usage-statistics.png)

- **Kontingente und Kosten.** Prüfen Sie vor dem Verteilen die Limits, die jede CLI meldet, und kontrollieren Sie abgeschlossene Durchläufe im Nutzungsbuch. Von einer CLI gemeldete Kosten, Schätzungen und Durchläufe ohne Preis werden getrennt geführt.
- **Statistik und Zeitleiste.** Tagessummen und Aufschlüsselungen nach Insel und Modell zeigen, wohin die Tokens gegangen sind. Die Zeitleiste einer Aufgabe zeigt, wann jeder Auftrag lief und wann er wartete.

### Sprachen

Die Oberfläche gibt es in traditionellem Chinesisch, vereinfachtem Chinesisch, Englisch, Französisch, Deutsch, Spanisch, Japanisch und Koreanisch. Beim ersten Start folgt sie der Systemsprache; in den Einstellungen können Sie sie jederzeit ändern.

## Datenschutz und Grenzen

- CoopLand läuft lokal und sendet keine Telemetrie. Es startet Ihre installierten CLIs und liest ihre Ausgabe; jede CLI verbindet sich mit ihrem eigenen Anbieter.
- CoopLand liest, speichert und extrahiert keine Schlüssel oder Anmeldedaten und ändert keine Konfigurationsdateien der CLIs. Inseln für DeepSeek, GLM und Kimi, die über Claude Code laufen, erhalten jeweils eine eigene Einstellungsdatei. Den Schlüssel fügen Sie dort selbst ein, und CoopLand liest ihn nie.
- Die Zusammenarbeit der Inseln nutzt einen lokalen Server, der nur auf 127.0.0.1 lauscht und nur Chats von CoopLand selbst antwortet.
- CoopLand liest das Git-Repository des Projekts, ohne hineinzuschreiben. Eine Wiederherstellung ändert nur die Arbeitsdateien, die Sie freigeben.
- Windows x64 wird voll unterstützt. Die macOS-Version ist eine Vorschau: Sie wurde auf den macOS-Build-Maschinen von GitHub getestet, aber noch nicht auf einem echten Mac. Keine der beiden Versionen aktualisiert sich selbst. Die App weist auf ein mögliches Risiko gegenüber den Nutzungsbedingungen hin, wenn Sie sich mit einem AI-Pro-Abo bei Antigravity anmelden.

## Aus dem Quellcode bauen

Installieren Sie Node.js 24 oder neuer. Führen Sie im Projektordner `npm ci` aus und doppelklicken Sie dann auf `啟動碼嶼.cmd`, oder führen Sie `npm run build` und danach `npm start` aus.

Für die Entwicklung startet `npm test` die Unit-Tests, `npm run e2e` die Desktop-Abläufe und `npm run l10n` die Sprachprüfungen. Die Tests nutzen nur simulierte Anbieter und rufen nie eine echte Agenten-CLI oder einen Modelldienst auf. `npm run pack:win` erstellt das portable Windows-ZIP, `npm run pack:mac` auf einem Mac das ZIP der macOS-App.

## Grafik und Lizenz

Der Quellcode von CoopLand steht unter der [MIT-Lizenz](LICENSE). Einige Figurengrafiken dürfen nur nichtkommerziell genutzt werden. Manche Bearbeitungen müssen unter denselben Bedingungen weitergegeben werden. Die [Bildnachweise und Nutzungsbedingungen](src/renderer/assets/island/CREDITS.md) nennen alle Quellen, darunter [meow-ai-arena](https://github.com/chen-006/meow-ai-arena).

> Referenz für das Figurendesign: 小叶子XIYZ (Bilibili); Grafik und Umsetzung: 喵了个猫了个咪了个猫.
