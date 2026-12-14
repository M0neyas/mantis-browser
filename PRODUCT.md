# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

(Desktop browser UI on Windows: Firefox chrome styled by `theme/userChrome.css`, plus extension pages in `extension/` rendered as web pages inside the browser.)

## Users

Two audiences, served equally:

- **Everyday Czech users** on Windows – family-and-friends type users who want a safe, clean browser without configuring anything.
- **Privacy-minded power users** – people who would otherwise pick LibreWolf and like to tweak VPN, encrypted DNS, containers, workspaces.

The product is simple by default with depth available. UI is Czech or English by Windows language.

## Product Purpose

Mantis Browser is a fast, private web browser for Windows built on LibreWolf (Firefox): no telemetry, ad and cookie-banner blocking, a one-click browser-only VPN, and Czech-specific shopping protection. Success: a user installs it, everything sensible is already on, and the extras are one click away when they want them.

## Positioning

LibreWolf's privacy with defaults and tools tuned for Czech users: ČOI risky e-shop warnings, CZK conversion at the ČNB rate, Czech quick searches (@mapy @heureka @csfd @seznam), WireGuard VPN just for the browser with kill switch, automatic encrypted DNS that steps aside on home/corporate networks, a Czech installer and one-click signed updates.

## Operating Context

- Browser chrome: compact two-row layout (tabs + collapsible address bar on one row, bookmarks + add-ons below), page edge-to-edge with rounded top corners.
- Extension surfaces: new tab (clock, search with suggestions, top sites, protection stats, saved sessions), Mantis Settings (categorised, searchable), welcome page, apps sidebar (WhatsApp, Messenger, Discord… and notes), VPN popup and kill-switch blocked page, open-in-other-browser popup, QR page.
- Distributed via Microsoft Store and a downloadable installer.

## Capabilities and Constraints

- Light and dark follow the system; Appearance presets (Night, Neon, Synthwave, Ocean, Violet, Sunset, Day) and a custom theme with five colours plus accent recolour the chrome through the WebExtension theme API and `--mb-accent`.
- New tab supports a green tinted background option and custom wallpaper.
- Extension pages cannot load remote resources; anything they use ships in `extension/`.
- Chrome styling is plain CSS baked into `browser-shared.css` at build time; it must follow Firefox theme variables so presets and light/dark keep working.

## Brand Commitments

- Name: Mantis Browser. Logo: green mantis mark (`branding/logo.svg`).
- The logo green (#22c55e) stays the brand accent across browser and pages.
- Theme presets and custom accent must keep working.
- The green tinted new-tab background stays as an option.
- The layout stays compact; losing the space-saving two-row chrome is not acceptable.
- Must not look like stock Firefox/LibreWolf.

## Evidence on Hand

README feature list, `_locales/{cs,en}/messages.json` copy, real protection stats computed locally. No testimonials, user counts or benchmarks exist; do not fabricate them.

## Product Principles

1. Sensible protection is on by default; nothing installs itself.
2. Depth is available but never in the way of the everyday user.
3. Space for the page comes first; chrome stays compact.
4. Czech context is a feature, not a translation.

## Accessibility & Inclusion

Text and controls meet WCAG AA contrast in light and dark; respect reduced motion; full keyboard operation (shortcuts are a core feature).
