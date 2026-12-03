# Premium Liquid Glass — visual update

- Reworked the app-wide visual system to deep black and emerald with restrained violet/cyan ambient light.
- Replaced pale ceramic fills with layered translucent green gradients, specular top rims, thin luminous borders and restrained depth.
- Removed CSS `backdrop-filter`, `-webkit-backdrop-filter` and `filter: blur(...)` declarations from application stylesheets. No CSS blur is used to simulate glass.
- Retained the existing WebGL2 glass renderer and continuous shader animation; the CSS fallback is crisp gradient-based.
- Applied the shared visual language to cards, search fields, sheets, player, mini-player, navigation, controls and artwork accents.
- Kept screens, playback, accounts, listening rooms, provider integrations and business logic unchanged.
- Performance intent: retain requestAnimationFrame/WebGL rendering and compositor-friendly transitions; actual 120Hz performance requires device testing.
- Verification status: source changes reviewed. Typecheck, unit tests, production build, browser/GPU and physical-device checks remain pending until dependencies can be installed and the workflow runs.
