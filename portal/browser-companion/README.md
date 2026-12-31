# NaturVitale Browser-Begleiter

Lokale Manifest-V3-Erweiterung für Chrome, Edge und Chromium-kompatible Browser.

## Installation

1. Archiv entpacken.
2. Browser-Erweiterungen öffnen und den Entwicklermodus aktivieren.
3. „Entpackte Erweiterung laden“ wählen und den entpackten Ordner öffnen.
4. Öffne im Dashboard einen Agenten-Auftrag mit deiner Website-Adresse.
5. Öffne genau diese Website und klicke die Erweiterung an.
6. Gib die freigegebene HTTPS-Adresse ein und bestätige „Sichtbaren Text lesen“.

## Sicherheitsgrenzen

Zusätzliche Websites erhalten keine dauerhafte Berechtigung. `activeTab` und `scripting` erlauben einen einmaligen Zugriff auf die aktive Seite erst nach einem Klick auf das Erweiterungssymbol. Vor dem Lesen muss der Nutzer eine eigene HTTPS-Adresse eingeben; ihr Origin muss exakt zur gerade geöffneten Website passen. Gelesen werden höchstens 6.000 Zeichen sichtbarer Text. Formularfelder, Schaltflächen, eingebettete Frames, versteckte Inhalte und bearbeitbare Felder werden ausgelassen. Passwörter, Cookies, Tokens und Sitzungsdaten werden nicht gelesen. Der Text bleibt im Popup; nur nach einem weiteren Klick wird er kurzzeitig im sitzungsgebundenen Erweiterungsspeicher für das Dashboard bereitgestellt. Er ist zehn Minuten nutzbar und wird beim nächsten Dashboard-Aufruf oder spätestens mit Ende der Browser-Sitzung verworfen. Er wird nicht automatisch übertragen. Erst nach Prüfung und Absenden des Agenten-Auftrags wird er an NaturVitale gesendet und dort wie ein normaler Nutzerauftrag verarbeitet. Für bisherige Social-Setup-Aufträge bleiben die fest eingetragenen Plattform-Content-Scripts auf NaturVitale und offiziellen Plattformdomains beschränkt. Login, MFA, CAPTCHA, Einwilligungen und externe Aktionen bleiben beim Nutzer.
