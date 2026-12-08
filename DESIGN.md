# DESIGN.md — Atamagri Greenhouse Dashboard

## 1. Discovery & Direction
- **Artifact**: IoT Greenhouse Live Monitoring & Calibration Dashboard (`atamagri.app/gh` and offline ESP32 AP `http://atamagri.gh`)
- **Audience**: Greenhouse farmers, technicians, and agritech operators checking field conditions on mobile or laptop, often in bright daylight.
- **Primary Outcome**: Understand crop moisture, climate, light, power, and pump state in under 3 seconds, then calibrate or toggle relay with minimal friction.
- **3-Word Aesthetic Essence**: *Botanical Field Instrument*
- **Brand Adjectives**: Grounded, Crisp, Immediate, Trustworthy
- **Dials**: `ENERGY 2 / RHYTHM 2 / MOTION 1`

## 2. Color System (Atamagri Brand Palette)
Anchored to Atamagri's real brand identity (`frontend/tailwind.config.js`), never generic Tailwind slate/emerald or purple gradients.

| Role | Token | Hex | OKLCH | Purpose |
|---|---|---|---|---|
| Canvas | `--bg` | `#F4F1E7` | `oklch(0.956 0.015 95)` | Warm botanical linen background (glare-friendly) |
| Surface | `--surface` | `#FFFFFF` | `oklch(1 0 0)` | Clean instrument card surface |
| Recessed Surface | `--surface-2` | `#ECE8DC` | `oklch(0.930 0.016 93)` | Track backgrounds, segmented tabs, table headers |
| Border | `--border` | `#DFDACE` | `oklch(0.888 0.016 92)` | Crisp 1px structural edge (no stacked diffuse shadows) |
| Primary Ink | `--fg` | `#173822` | `oklch(0.300 0.065 150)` | Primary text and headings (>11:1 contrast on canvas) |
| Muted Ink | `--muted` | `#4E6254` | `oklch(0.465 0.028 150)` | Secondary labels (>5.5:1 contrast on white/canvas) |
| Dominant Brand | `--brand` | `#1F4D2E` | `oklch(0.360 0.075 150)` | Primary actions, active navigation, deep hero scrim |
| Optimal Accent | `--accent` | `#3B7A20` | `oklch(0.510 0.130 136)` | Optimal crop state, active leaf accent |
| Sunlight Highlight | `--sun` | `#F7E69B` | `oklch(0.920 0.095 95)` | Solar/light indicator highlight (paired with `#5C4706` ink) |
| Dry / Alert | `--danger` | `#B42318` | `oklch(0.505 0.185 28)` | Dry soil, high temp, error state |
| Wet / Water | `--water` | `#1D5A8A` | `oklch(0.465 0.100 242)` | High soil moisture / humidity |
| Caution | `--warn` | `#9A5B04` | `oklch(0.530 0.130 68)` | Pending sync or moderate alert |

## 3. Typography
- **Display / Headings**: `Merriweather` (700) — Atamagri's editorial agricultural serif. Used only on page/panel headings.
- **Body / UI / Readouts**: `Poppins` (400, 500, 600, 700) — geometric clarity for short labels and live metrics.
- **Numerals**: `font-variant-numeric: tabular-nums` on every sensor figure and table column to prevent layout jitter during live polling.
- **Text Discipline**: Concise 1-2 word labels; no instructional paragraphs, no em dashes, no buzzwords.

## 4. Layout, Radius & Shadow Rules
- **Spacing Base**: `4px` (`16px` inside cards, `24px` between distinct sections).
- **Radius**: Max two radii — `16px` (`rounded-2xl`) for panels/cards, `10px` (`rounded-lg`) for controls/inputs. No pill-everything sprawl.
- **Elevation**: Crisp 1px warm borders (`#DFDACE`) on flat surfaces. No diffuse drop shadows stacked on bordered cards.
- **Signature Move**: Asymmetric Hero Field Panel combining real greenhouse photography (`/images/farm1.png`) with a live radial soil-health gauge on the left, paired with the real Atamagri IoT sensor hardware panel (`/images/product-sensor.png`) showing live power, light, and pump state on the right.

## 5. Iconography & Imagery
- **Icons**: Lucide icons (`strokeWidth={1.75}`) on web; matched minimalist inline SVGs on offline ESP32 dashboard. Every icon maps directly to a physical measurement (thermometer, droplet, sun, bolt, sprout, cellular bars, power).
- **Imagery**: Authentic Atamagri assets only (`/images/logo.png`, `/images/farm1.png`, `/images/product-sensor.png`, `/images/sensor_suhu_dan_kelembapan-removebg-preview.png`). No stock clipart or generic blobs.
- **Data-Driven Visuals**: Radial moisture arc, soil-zone track with visible optimal target band (`soil_dry_min` to `soil_wet_max`), 4-bar cellular CSQ signal indicator, and tabbed trend chart.

## 6. Motion & Accessibility
- **Motion**: `150ms–200ms ease-out` on state transitions and meter fills only; respects `prefers-reduced-motion`.
- **Accessibility**: WCAG 2.2 AA contrast verified, visible keyboard focus rings, >=44px mobile touch targets, real `<label>` bindings, status never communicated by color alone (always paired with icon + short label).
- **States**: Explicit loading skeleton, empty state, and error recovery state.
