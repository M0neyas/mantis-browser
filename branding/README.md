# Branding

- **Název:** Mantis Browser
- `logo.svg` – hlavní logo (hlava kudlanky: trojúhelník s velkýma očima v rozích a tykadly; zelená z loga `#22C55E` na tmavě zeleném zaobleném čtverci `#14532D`, bez přechodu). Zdroj pro všechny ikony.
- `logo-mono.svg` – jednobarevná kudlanka (`context-fill`, barva podle motivu) pro ikony v UI
  místo loga LibreWolfu (Nastavení → O aplikaci, sekce Mantis Browser v Nastavení).
- `window.svg` – ikona okna bez loga Firefoxu (Nastavení → Domů).
- `wordmark.svg` – logo s názvem pro okno „O aplikaci“. Text je zatím
  písmem systému – před buildem převést na křivky, aby nezávisel na fontech.

## Co z loga vyrobí build skript (ve WSL)

| Soubor v brandingu Firefoxu | Z čeho |
|---|---|
| `default16/22/24/32/48/64/128/256.png` | `logo.svg` |
| `firefox.ico`, `document.ico` (Windows, 16–256 px) | `logo.svg` |
| `VisualElements_70.png`, `VisualElements_150.png` (dlaždice Start) | `logo.svg` |
| `content/about-logo.png`, `about-logo@2x.png` | `logo.svg` |
| `content/about-wordmark.svg` | `wordmark.svg` |
| obrázky instalátoru (`wizHeader.bmp`, `wizWatermark.bmp`) | `logo.svg` |

Ikony v motivu prohlížeče přepisuje `prepare-source.sh` přímo ve zdrojích:
`sidebar/librewolf.svg`, `sidebar/firefox.svg`, `preferences/category-librewolf.svg` ← `logo-mono.svg`;
`icons/window-firefox.svg` ← `window.svg`; devtools `aboutdebugging-firefox-librewolf.svg` ← `logo.svg`.
