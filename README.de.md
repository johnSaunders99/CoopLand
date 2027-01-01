# <img src="build/icon.png" width="36" align="top" alt=""> CoopLand

[English](README.md) · [繁體中文](README.zh-TW.md) · [简体中文](README.zh-CN.md) · [Français](README.fr.md) · **Deutsch** · [Español](README.es.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

CoopLand bringt Ihre KI-Assistenten fürs Programmieren in einem Fenster zusammen. Lassen Sie Claude Code die Seite bauen und Codex den Code prüfen, ohne Antworten von Chat zu Chat zu kopieren.

**Download 1.5.0** · [Windows x64](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-win-x64.zip) · macOS-Vorschau: [Apple-Chip](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-mac-arm64.zip) / [Intel](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-mac-x64.zip)

![Neben dem Zimmer von Claude Code entsteht im Chat ein Wegweiser für einen Spaziergang am Meer](docs/images/island-chat.de.png)

## Vom Chat zur fertigen Datei

**Ideen vergleichen.** Was kommt beim Spaziergang am Meer zuerst: Karte oder Wegbeschreibung? Unter **Runder Tisch** machen zwei oder drei Modelle eigene Vorschläge und bewerten sie gegenseitig anonym. Sie entscheiden.

**Arbeit aufteilen.** Wählen Sie im Chat **In Aufgabe umwandeln**. Ein Assistent gestaltet die Seite für den Weg vom Café zum Leuchtturm. Ein anderer prüft, ob die Rampe auf dem Handy leicht zu finden ist.

**Datei finden.** Legen Sie `seaside-walk.html` als Endergebnis fest. Sobald die Datei fertig ist, zeigt ein Klick auf **Ergebnisse** sie im Ordner an.

## Zurück auf den Inseln

Jeder Assistent hat eine eigene Insel. Wenn eine Frage oder eine Freigabe ansteht, leuchtet der Briefkasten am Steg.

Stellen Sie auf dem **Dorfplatz** eine Bank in den Park. Vielleicht sehen Sie dort nach Feierabend zwei Bewohner zusammen lesen. Für die 20 Bewohner gibt es 58 Looks.

<p align="center"><img src="docs/images/pixel-islands.de.png" width="680" alt="Die Pixelinseln von Codex, Claude Code, DeepSeek und Gemini rund um den Steg"></p>

## Erste Schritte

1. Installieren Sie **ein** Kommandozeilenprogramm (CLI), etwa Claude Code, Codex, Antigravity oder DeepSeek Harness, und melden Sie sich dort an. Es gelten die Preise und Limits Ihres Anbieters.
2. Entpacken Sie das ganze ZIP-Archiv. Öffnen Sie unter Windows 10/11 x64 `CoopLand.exe`, unter macOS ab Version 12 `CoopLand.app`.
3. Wählen Sie auf der Startseite einen Assistenten aus. Besuchen Sie seine Insel und wählen Sie einen Projektordner für den ersten Chat.

**Sie wechseln die Version?** Beenden Sie CoopLand und sichern Sie den gesamten Datenordner, bevor Sie die neue Version öffnen.

<details>
<summary>Download prüfen, Mac-Version wählen und weitere Assistenten hinzufügen</summary>

Vergleichen Sie vor dem Entpacken die SHA-256-Prüfsumme mit den [Versionshinweisen](https://github.com/johnSaunders99/CoopLand/releases/tag/v1.5.0). Bei einer Abweichung starten Sie die App nicht. Unter „Über diesen Mac“ sehen Sie, ob Sie einen Apple-Chip der M-Serie oder einen Intel-Prozessor haben.

Die Windows-Version ist nicht signiert. SmartScreen kann Sie beim ersten Start warnen. Die Mac-Vorschau hat nur eine Ad-hoc-Signatur, keine Apple Developer ID und keine Beglaubigung durch Apple. macOS kann den ersten Start blockieren. Die Tests liefen bisher nur auf den Mac-Build-Rechnern von GitHub.

Beim ersten Start prüft CoopLand die Versionen installierter CLIs, nicht Ihre Anmeldung. Es installiert nichts für Sie. Fehlt eine CLI, tragen Sie unter **Inseleinstellungen** den vollständigen Pfad ein. Auf dem Mac prüft CoopLand auch den `PATH` Ihrer Login-Shell.

Unter **Insel hinzufügen** finden Sie auch Gemini CLI, Qwen Code, Qoder CLI, OpenCode, Kiro CLI, Kimi Code und Grok Build. In den Einstellungen stehen acht Sprachen zur Auswahl.

[Updates](https://github.com/johnSaunders99/CoopLand/releases/latest) installieren Sie manuell. Den Datenordner finden Sie unter **Inseleinstellungen → Daten und Speicher**. Standardmäßig liegt er unter `%APPDATA%\CoopLand` (Windows) oder `~/Library/Application Support/CoopLand` (macOS). Behalten Sie die alte Version und entpacken Sie die neue separat.

</details>

<details>
<summary>Datenschutz, Kosten und Dateizugriff</summary>

CoopLand speichert Chats und Einstellungen lokal, sendet keine Telemetriedaten und liest oder speichert keine CLI-Zugangsdaten. Für DeepSeek, GLM oder Kimi über Claude Code tragen Sie Ihren API-Schlüssel in die separate Konfigurationsdatei der Insel ein. CoopLand liest sie nicht.

Die Zusammenarbeit der Inseln läuft über einen lokalen Dienst, der nur auf `127.0.0.1` Anfragen aus CoopLand-Chats annimmt. Die CLIs können Anfragen und Projektinformationen an ihre Anbieter senden.

Am runden Tisch erhält jedes Modell die Frage und den Kontext. Die Modelle teilen ihre Vorschläge zur Bewertung und nutzen jeweils ihr eigenes Kontingent. Auch Gruppenchats verbrauchen Tokens. Das Tagebuch der Bewohner bleibt auf diesem Gerät und wird nicht an die Modelle gesendet.

Die Verbrauchsübersicht summiert nur die von der CLI gemeldeten Kosten. Ein fehlender Wert bedeutet nicht, dass Ihr Kontingent aufgebraucht ist.

Prüfen Sie vor der Aufgabenverteilung die Zugriffsrechte. Assistenten können Dateien ändern und Befehle ausführen. **Turbo** genehmigt Anfragen in diesem Chat automatisch. Prüfen Sie bei Antigravity mit AI Pro die Bedingungen Ihres Tarifs.

**Ergebnisse** zeigt die Datei nur im Ordner an, ohne sie auszuführen. Mit installiertem Git können Sie über Prüfpunkte Änderungen vergleichen und eine Wiederherstellung vorab ansehen. Dabei entstehen keine Commits im Projektverlauf.

</details>

<details>
<summary>Aus dem Quellcode bauen und testen</summary>

Führen Sie mit Node.js ab Version 24 im Projektordner `npm ci`, `npm run build` und `npm start` aus. Unter Windows können Sie nach `npm ci` auch das [Startskript](啟動碼嶼.cmd) verwenden.

`npm test` startet die Unit-Tests, `npm run e2e` prüft die Desktop-Abläufe und `npm run l10n` die Übersetzungen. Die Tests verwenden simulierte Anbieter. Das ZIP-Archiv erstellen Sie unter Windows mit `npm run pack:win` oder auf dem Mac mit `npm run pack:mac`.

</details>

## Grafik und Lizenz

Der Quellcode von CoopLand steht unter der [MIT-Lizenz](LICENSE). Einige Figurengrafiken dürfen nur nichtkommerziell genutzt werden. Manche Bearbeitungen müssen unter denselben Bedingungen weitergegeben werden. Die [Bildnachweise und Nutzungsbedingungen](src/renderer/assets/island/CREDITS.md) nennen alle Quellen, darunter [meow-ai-arena](https://github.com/chen-006/meow-ai-arena).

> Referenz für das Figurendesign: 小叶子XIYZ (Bilibili); Grafik und Umsetzung: 喵了个猫了个咪了个猫.
