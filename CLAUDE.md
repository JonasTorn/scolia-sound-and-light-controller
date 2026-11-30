# Scolia Light Controller - Projektkontext

Detta dokument innehåller all kontext som behövs för att göra ändringar i projektet.

## Projektöversikt

**Syfte:** Styra LightShark-belysning och ljudeffekter baserat på dartkast från Scolia smart darttavla.

**Huvudflöde:**

1. Scolia darttavla detekterar kast via kamera
2. Scolia SBC skickar event till Scolia Cloud
3. Vår app (src/index.ts → Application.ts) tar emot THROW_DETECTED via WebSocket
4. App triggar LightShark executor via OSC baserat på kasttyp
5. Vid TAKEOUT_FINISHED (pilar tas ut) → återställ till basbelysning
6. Playwright öppnar Scolia webbapp och övervakar DOM för bust/leg-won/set-won

## Arkitektur

**Refactored (Phase 1-4 Complete):** TypeScript OOP architecture with dependency injection

```
src/Application.ts (Main bootstrap)
  ├─ src/core/ConfigManager.ts (Config loader)
  ├─ src/core/GameState.ts (State management + persistence → data/throw-history.json)
  ├─ src/core/EventOrchestrator.ts (10-step throw orchestrator)
  │  ├─ src/core/EffectResolver.ts (Throw → effect mapping)
  │  └─ src/core/SpecialEventDetector.ts (20 data-driven events)
  ├─ src/core/GameLog.ts (Live stats tracker → data/game-log.json)
  ├─ src/core/HistoryStore.ts (One-time Scolia export reader → data/scolia-history.json)
  ├─ src/core/ScoreboardServer.ts (HTTP server for scoreboard UI on port 3456)
  ├─ src/controllers/LightSharkController.ts (OSC UDP)
  ├─ src/controllers/SoundController.ts (Cross-platform audio)
  ├─ src/controllers/KNXController.ts (KNX/IP gateway)
  └─ src/controllers/PlaywrightController.ts (Browser + DOM polling → data/scolia-cookies.json)

Data Flow:
Scolia WebSocket → Application.handleScoliaMessage()
              → EventOrchestrator.handleThrowDetected()
                  → EffectResolver.resolve() → LightSharkController.triggerExecutor()
                  → SpecialEventDetector.detect() → SoundController.playSound()
                  → KNXController.triggerAction()
                  → GameState updates + persistence

DOM Events:
Playwright → PlaywrightController.on('bust'|'leg-won'|'set-won')
         → Application.handleBustDetected() → SoundController.playSound()
```

**Old Architecture** (Replaced):

- 864-line index.js with all orchestration logic
- 430+ lines of hardcoded if-chains for special events
- Global state variables
- Duplicated logic in simulator.js

---

## Arkitektur

```
Scolia Darttavla → Scolia Cloud (WebSocket) → index.js → LightShark (OSC)
                                                       → KNX (KNXnet/IP)
                                                       → Ljud (afplay / PowerShell)

Scolia Webbapp ← Playwright (DOM-polling) → index.js → Ljud (bust/leg-won/set-won)

KNX IP-gateway ──extern länk──→ LightShark (KNX allOff/allOn påverkar LightShark)
```

## Viktiga filer (TypeScript Refactored)

### src/Application.ts (Main bootstrap)

- Instantiates all controllers + orchestrator (dependency injection)
- Manages WebSocket connection to Scolia
- Routes THROW_DETECTED → EventOrchestrator
- Handles Playwright events (bust, leg-won, set-won)
- Graceful shutdown (SIGINT/SIGTERM handlers)

### src/core/EventOrchestrator.ts (Main orchestrator)

- 10-step throw handling: parse → effect → lights → KNX → special events → sound
- Handles THROW_DETECTED, TAKEOUT_FINISHED, TAKEOUT_STARTED
- Coordinates LightShark, Sound, KNX, state updates
- No global variables (all injected)

### src/core/GameState.ts (State management + persistence)

- Encapsulates ALL mutable state (throw history, executor tracking, KNX state)
- Tracks special event fired (prevents duplicates)
- Saves/loads state to `data/throw-history.json`
- Max 100 throws in history (bounded memory)

### src/core/GameLog.ts (Live stats tracker)

- Records every game played while the app is running
- Tracks per-player: wins, 180s, busts, eliminations
- Persists to `data/game-log.json` after every game (survives restarts)
- `getPlayerStats(vipPlayers, vipMin, afterMs?)` — afterMs filters out games before history export date to avoid double-counting with HistoryStore
- Fed by: `game-started` → `startGame()`, `set-won` → `endGame()`, special event "180" → `recordOneEighty()`, `bust` → `recordBust()`, `eliminated` → `recordElimination()`

### src/core/HistoryStore.ts (Historical Scolia data)

- Reads `data/scolia-history.json` (one-time export from Scolia API)
- Filters by date range (one season) and `vipMinPlayers`
- Provides `PlayerStats[]` for games before the export date
- Optional — app falls back to GameLog-only if file not present

### src/core/ScoreboardServer.ts (Scoreboard HTTP server)

- Serves scoreboard HTML + `/api/stats` JSON on port 3456 (configurable)
- Stats are merged from HistoryStore (historical) + GameLog (live, after export date)
- Scoreboard auto-refreshes every 30s, rotates between leaderboard and Hall of Fame views

### src/core/EffectResolver.ts (Effect mapping)

- Maps throws to LightShark executors (priority logic)
- Miss → dark, Bullseye → strobe, T20 → color + strobe, colored segments → color
- Testable in isolation

### src/core/SpecialEventDetector.ts (Data-driven events)

- Replaces 430-line if-chain with strategy pattern
- 8 detector strategies: sumLastN, consecutivePattern, sequentialSegments, etc.
- Reads from `specialEvents.config.ts` (20 declarative events)
- Easy to add new events without code changes

### src/config/specialEvents.config.ts

- Declares all 20 special events (180, 120, 1-2-3, 911, etc.)
- Per-event: detector strategy, parameters, sound, effects
- Non-programmers can add events by editing config

### src/controllers/ (I/O abstraction)

- **LightSharkController.ts** — OSC UDP client
- **SoundController.ts** — Cross-platform (Windows/macOS/Linux)
- **KNXController.ts** — KNX/IP gateway
- **PlaywrightController.ts** — Browser automation + DOM polling for bust/win detection

### src/utils/

- **Logger.ts** — Logging with file rotation
- **SectorParser.ts** — Parse "s14", "d20", "t19" → typed ParsedThrow
- **TypeValidator.ts** — Validate config + payloads (schema validation)

### src/types/index.ts

- Comprehensive TypeScript definitions
- GameThrow, LightSharkExecutor, EffectResolution, etc.
- Controller interfaces (ILightSharkController, ISoundController, etc.)

### src/index.ts (Entry point)

- 6 lines: Create Application, call start()

### src/simulator.ts (Effect tester)

- Tests effect resolution without hardware
- Demonstrates architecture
- Uses Application class (no duplication)

### tests/core/ (Unit tests)

- GameState.test.ts (22 tests, 100% coverage)
- EffectResolver.test.ts (18 tests)
- SpecialEventDetector.test.ts (9 tests)
- **Total: 49 passing tests**

---

## Viktiga filer (Old - Deprecated)

- WebSocket-anslutning till Scolia (`wss://game.scoliadarts.com/api/v1/social`)
- Hanterar events: `THROW_DETECTED`, `TAKEOUT_FINISHED`, `TAKEOUT_STARTED`
- Parsear sektor-strängar från Scolia (t.ex. "s14", "d20", "t19", "25", "50")
- Triggar LightShark executors baserat på `config.json`
- Spelar ljud vid kast, special events och takeout
- Startar Playwright för bust/win-detection via Scolia webbapp

### lib/playwright.js

- Öppnar Scolia webbapp i Chromium via Playwright
- Auto-login med sparade cookies eller credentials
- DOM-polling (200ms intervall) för att detektera:
  - **Bust** — element med `statusInfoBusted` + `isBusted` i class
  - **Leg won** — `winnerTile` med text "Won the Leg"
  - **Set won** — `winnerTile` med text "Won the Set"
- Emittar events: `bust`, `leg-won`, `set-won`
- Hanterar automatiskt: cookie-popup, "Finish & View Stats" (30s delay), post-game reload, board selection
- Fullscreen via CDP (`Browser.setWindowBounds`)
- Ljudblockering via Web Audio API hook (`addInitScript`):
  - **Permanent blockering:** specifika offsets i Scolias audio sprite (bust=580.8s)
  - **Temporär mute:** `window.__scoliaMuted` flagga blockerar ALLT Scolia-ljud medan våra egna ljud spelas
- `muteAudio()` / `unmuteAudio()` — sätter `__scoliaMuted` via `page.evaluate()`, anropas av SoundController
- Auto-restart vid browser-krasch

### lib/lightshark.js

- OSC-kommunikation med LightShark
- `triggerExecutor(page, column, row)` - Triggar executor via OSC
- OSC-adress: `/LS/Executor/{page}/{column}/{row}` med värde 0.0 (toggle)
- Port: 8000 (UDP)

### lib/logger.js

- Loggning till konsol och fil
- Metoder: `info()`, `success()`, `warn()`, `error()`, `debug()`

### lib/sound.js

- Ljuduppspelning via `afplay` (macOS med volymstöd), `play-sound` (Linux) och PowerShell (Windows)
- `playSound(eventName)` - Spelar ljud fire-and-forget, mutar Scolia-ljud i browsern under uppspelning
- `playSoundWithFallback(specific, fallback)` - Försöker segment-specifikt ljud först (t.ex. `triple_20`), faller tillbaka till generellt (t.ex. `triple`)
- `setMuteCallbacks(onMute, onUnmute)` - Kopplas till PlaywrightController.muteAudio/unmuteAudio i index.js
- Stöd per ljud: `volume` (0.0–2.0, default 1.0), `enabled` (true/false)
- Kräver WAV-filer i `sounds/`-mappen
- **Browser-mute under uppspelning:** Mutar allt Scolia-ljud medan vårt ljud spelas. Unmute sker via:
  - **Windows:** Timer baserad på WAV-filens duration (läser header: byteRate + dataSize, +300ms buffer)
  - **macOS:** `afplay` process exit
  - **Linux:** `play-sound` callback

### lib/knx.js

- KNX IP-gateway kommunikation via `knx` npm-paket
- `connect()` - Anslut till KNX gateway
- `write(groupAddress, value, dpt)` - Skriv till gruppadress
- `triggerAction(actionName)` - Kör namngiven action från config (t.ex. 'allOff', 'allOn')
- `disconnect()` - Koppla ner

## Nuvarande ljuslogik (colorMode)

Finns i `index.js` → `handleThrowDetected()`:

```javascript
// Prioritetsordning:
1. Miss (points === 0) → noScoreExecutor (LightShark) + KNX allOff (om KNX aktivt)
2. Bullseye 50p → bullseyeExecutor (Moln Ow Strobe) + Strobe overlay 3s
3. Bull 25p → greenExecutor (LED Green)
4. Trippel 20 → redExecutor + Strobe overlay 3s
5. Dubbel/Trippel på rött segment → redExecutor
6. Dubbel/Trippel på grönt segment → greenExecutor
7. Singel → Släck senaste färg + KNX allOn om lampor var släckta
```

### Strobe overlay (T20 + Bullseye 50p)

Vid Triple 20 och Bullseye 50p triggas en extra strobe-effekt (LED Strobe Fast, 1/5/3) ovanpå den vanliga färgen. Stroben körs i 3 sekunder och togglas sedan av automatiskt — färgen (röd/bullseye) lyser kvar.

- Config: `colorMode.triple20Strobe` med `executor` och `durationMs`
- State: `strobeTimer` — global timer som rensas vid takeout, reconnect och SIGINT
- Om ny strobe triggas medan en pågår → föregående rensas först (toggle av + clearTimeout)

### KNX-interaktion med LightShark

KNX har en extern fysisk länk till LightShark. Detta innebär:

- **KNX allOff** → Släcker ALL belysning (inkl. LightShark via extern länk)
- **KNX allOn** → Återställer basbelysning (3k 100% på LightShark)
- **Färg-kast efter miss** → Triggar LightShark-färg direkt UTAN KNX allOn (färg-executors funkar oberoende av 3k 100%)
- **Singel efter miss** → KNX allOn (återställer 3k 100%)
- **Timing viktigt:** KNX allOn skickas bara vid singlar/icke-färg-kast för att undvika att 3k 100% skriver över färgen

### Darttavlans färgschema

- **Röda segment:** 20, 18, 13, 10, 2, 3, 7, 8, 14, 12
- **Gröna segment:** 1, 4, 6, 15, 17, 19, 16, 11, 9, 5
- **Bullseye (50p):** Röd
- **Bull (25p):** Grön

### Viktiga variabler

- `lastTriggeredExecutor` - Sparar senast triggade executor för att kunna släcka vid nästa kast/takeout
- `lastSpecialExecutors[]` - Sparar 180-executors för att kunna toggla av vid takeout
- `knxLightsOff` - Boolean som spårar om KNX har släckt lamporna (true efter miss)
- `strobeTimer` - Timer för T20/Bullseye strobe auto-off (rensas vid takeout/reconnect/SIGINT)
- `throwHistory[]` - Sparar kasthistorik för special events. Nollställs vid takeout (ny spelares tur) och WebSocket-reconnect. Sentinels på kastobjekt förhindrar dubbletter: `_180played`, `_120played`, `_123played`, `_threeOnesPlayed`, `threeMissPlayed`, `_threeSixesPlayed`, `_007played`, `_420played`, `_1337played`, `_tripleSevenPlayed`, `_69played`, `_112played`, `_911played`, `_67played`, `_1904played`, `_1888played`, `_99played`, `_21played`, `_23played`, `_404played`
- Alla state-variabler nollställs vid WebSocket-reconnect (`ws.on('close')`)

## LightShark Executor Grid (Page 1)

Baserat på användarens setup:

| Col | Row 1        | Row 2           | Row 3           | Row 4        | Row 5       | Row 6         |
| --- | ------------ | --------------- | --------------- | ------------ | ----------- | ------------- |
| 1   | 3k 100%      | 3k Col          | Color 1         | Colour 2     | Colour 3    | Neon Fire     |
| 2   | LED Red      | LED Green       | LED Blue        | LED Cyan     | LED Mag     | LED Lav       |
| 3   | Led Pink Amb | LED Amb Lav     | LED Mag Yell    | LED Blue Mag | LED Lav Red | LED Mag Green |
| 4   | -            | -               | -               | -            | -           | -             |
| 5   | Strobe OFF   | LED Strobe Slow | LED Strobe Fast | -            | -           | -             |

### Viktiga executors i nuvarande config

- **3k 100%** (1/1/1) - Basbelysning, alltid på
- **LED Red** (1/2/1) - Röd färg för röda segment
- **LED Green** (1/2/2) - Grön färg för gröna segment
- **Moln Ow Strobe** (1/6/6) - Bullseye 50p effekt
- **LED Strobe Fast** (1/5/3) - Strobe overlay för T20 och Bullseye (3s timed)
- **LED Dim OFF** (1/8/4) - Släcker lampor (miss)
- **LED Ow Rnd Strobe** (1/6/2) - 180-effekt (del 1)
- **LED Speed x4** (1/7/2) - 180-effekt (del 2)

## Scolia API Events

### THROW_DETECTED payload

```javascript
{
  sector: "s14" | "d20" | "t19" | "25" | "50" | "None",
  coordinates: [x, y],
  bounceout: boolean
}
```

### Sektor-format

- `s{num}` - Single (t.ex. "s14" = single 14)
- `d{num}` - Double (t.ex. "d20" = double 20)
- `t{num}` - Triple (t.ex. "t19" = triple 19)
- `Bull` - Bull (Scolia skickar samma för inner/outer!)
- `None` - Miss

**OBS:** Scolia skickar "Bull" för både 25p och 50p. Vi använder koordinater för att skilja:

- Distance ≤ 7 enheter från centrum → Inner bull (50p)
- Distance > 7 enheter → Outer bull (25p)

### parseSector() output

```javascript
{ points: number, multiplier: number, segment: number }
// Exempel: "d20" → { points: 40, multiplier: 2, segment: 20 }
```

## Config.json struktur (aktuell)

```javascript
{
  "scolia": {
    "serialNumber": "...",      // Scolia serienummer
    "accessToken": "...",       // API-nyckel
    "serverUrl": "wss://...",   // WebSocket URL
    "simulationMode": false,    // true = ingen Scolia-anslutning
    "reconnectDelay": 5000      // ms mellan återanslutningsförsök
  },
  "lightshark": {
    "enabled": true,
    "ip": "192.168.6.242",
    "oscPort": 8000,
    "throwEffect": {
      "enabled": true,
      "colorMode": {
        "enabled": true,
        "redExecutor": { "page": 1, "column": 2, "row": 1 },
        "greenExecutor": { "page": 1, "column": 2, "row": 2 },
        "bullseyeExecutor": { "page": 1, "column": 6, "row": 6 },
        "redSegments": [20, 18, 13, 10, 2, 3, 7, 8, 14, 12],
        "greenSegments": [1, 4, 6, 15, 17, 19, 16, 11, 9, 5],
        "bull25": "green",
        "triple20Strobe": {
          "executor": { "page": 1, "column": 5, "row": 3 },
          "durationMs": 3000
        }
      },
      "noScoreExecutor": { "page": 1, "column": 8, "row": 4 }
    }
  },
  "special_events": {
    "180": {
      "enabled": true,
      "lightshark_executors": [
        { "page": 1, "column": 6, "row": 2 },
        { "page": 1, "column": 7, "row": 2 }
      ]
    },
    "120": { "enabled": true },
    "one_two_three": { "enabled": true },
    "three_ones": { "enabled": true },
    "three_sixes": { "enabled": true },
    "double_oh_seven": { "enabled": true },
    "four_twenty": { "enabled": true },
    "thirteen_thirty_seven": { "enabled": true },
    "triple_seven": { "enabled": true },
    "sixty_nine": { "enabled": true },
    "one_one_two": { "enabled": true },
    "nine_one_one": { "enabled": true },
    "six_seven": { "enabled": true },
    "nineteen_oh_four": { "enabled": true },
    "eighteen_eighty_eight": { "enabled": true },
    "ninety_nine": { "enabled": true },
    "twenty_one": { "enabled": true },
    "twenty_three": { "enabled": true },
    "four_oh_four": { "enabled": true }
  },
  "playwright": {
    "enabled": true,
    "url": "https://game.scoliadarts.com",
    "fullscreen": true,
    "pollIntervalMs": 200,
    "cookieFile": "./scolia-cookies.json",
    "credentials": {
      "email": "...",
      "password": "..."
    }
  },
  "sound": {
    "enabled": true,
    "soundsDir": "./sounds",
    "sounds": {
      "miss": { "file": "miss.wav" },
      "bullseye": { "file": "headshot.wav" },
      "bull25": { "file": "ultrakill.wav" },
      "double": { "file": "doublekill.wav" },
      "triple": { "file": "triplekill.wav" },
      "triple_20": { "file": "godlike.wav" },
      "triple_19": { "file": "dominating.wav" },
      "triple_18": { "file": "unstoppable.wav" },
      "triple_17": { "file": "rampage.wav" },
      "single_1": { "file": "cd1.wav" },
      "180": { "file": "monsterkill.wav" },
      "120": { "file": "120.wav" },
      "one_two_three": { "file": "one_two_three.wav" },
      "three_ones": { "file": "three_ones.wav" },
      "three_misses": { "file": "lostmatch.wav" },
      "takeout": { "file": "draw.wav", "volume": 0.25 },
      "bust": { "file": "tjockis.wav", "volume": 2.0 },
      "leg_won": { "file": "holy-shit.wav" },
      "set_won": { "file": "set_won.wav" },
      "one_one_two": { "file": "one_one_two.wav" },
      "nine_one_one": { "file": "nine_one_one.wav" },
      "six_seven": { "file": "six_seven.wav" },
      "nineteen_oh_four": { "file": "nineteen_oh_four.wav" },
      "eighteen_eighty_eight": { "file": "eighteen_eighty_eight.wav" },
      "ninety_nine": { "file": "ninety_nine.wav" },
      "twenty_one": { "file": "twenty_one.wav" },
      "twenty_three": { "file": "twenty_three.wav" },
      "four_oh_four": { "file": "four_oh_four.wav" }
    }
  },
  "knx": {
    "enabled": false,
    "gateway": "192.168.6.169",
    "port": 3671,
    "actions": {
      "allOff": [{ "ga": "0/0/1", "value": 5 }],
      "allOn": [{ "ga": "0/0/1", "value": 0 }]
    }
  },
  "logging": { ... }
}
```

## Vanliga ändringar

### Lägga till ny executor-effekt

1. Identifiera executor-koordinater (page/column/row) i LightShark
2. Lägg till i relevant sektion i `config.json`
3. Uppdatera logiken i `handleThrowDetected()` i `index.js`

### Ändra färgmappning

Redigera `colorMode` i `config.json`:

- `redSegments` / `greenSegments` - Vilka segment som är röda/gröna
- `redExecutor` / `greenExecutor` - Vilka executors som triggas

### Lägga till nytt ljud

1. Ladda ner från YouTube: `yt-dlp -x --audio-format wav -o "sounds/namn.%(ext)s" "https://youtu.be/VIDEO_ID"`
2. Konvertera till PCM WAV (krävs för Windows): `ffmpeg -i sounds/namn.wav -acodec pcm_s16le -ar 44100 -ac 2 sounds/namn_pcm.wav -y && mv sounds/namn_pcm.wav sounds/namn.wav`
3. Lägg till mappning i `config.json` → `sound.sounds`
4. Segment-specifika: namnge `{type}_{segment}` (t.ex. `double_20`)
5. Trigga via `sound.playSound('eventName')` eller `sound.playSoundWithFallback('specific', 'fallback')`

### Lägga till nytt event

1. Lägg till case i `handleScoliaMessage()` switch-sats
2. Skapa handler-funktion vid behov

## Ljudlogik

### Kast-ljud (via WebSocket THROW_DETECTED)

Triggas parallellt med ljuseffekter (fire-and-forget) i `handleThrowDetected()`:

```javascript
// Special events har högst prio (checkSpecialEvents()):
1. 180 → ljuseffekt only (3 senaste kast = 180p totalt, eget ljud disabled)
2. 120 → '120' (2x triple 20 i rad)
3. 1-2-3 → 'one_two_three' (singel 1 → 2 → 3 i följd)
4. 3x singel 1 → 'three_ones' (sad trombone)
5. 69 → 'sixty_nine' (6p följt av 9p)
6. 7-7-7 → 'triple_seven' (3x singel 7 i rad)
7. 1337 → 'thirteen_thirty_seven' (13p, 3p, 7p i följd)
8. 420 → 'four_twenty' (4p följt av 20p)
9. 007 → 'double_oh_seven' (miss, miss, singel 7)
10. 666 → 'three_sixes' (3x 6p i rad)
11. 404 → 'four_oh_four' (singel 4, miss, singel 4)
12. 1904 → 'nineteen_oh_four' (singel 19, miss, singel 4)
13. 1888 → 'eighteen_eighty_eight' (singel 18, singel 8, singel 8)
14. 112 → 'one_one_two' (singel 1, singel 1, singel 2)
15. 911 → 'nine_one_one' (singel 9, singel 1, singel 1)
16. 21 → 'twenty_one' (singel 2, singel 1)
17. 23 → 'twenty_three' (singel 2, singel 3)
18. 67 → 'six_seven' (singel 6, singel 7)
19. 99 → 'ninety_nine' (2x singel 9 i rad)
20. Tre missar i rad → 'lostmatch'
// Om inget special event spelades:
3. Miss → 'miss' (miss.wav)
4. Bullseye 50p → 'bullseye' (headshot.wav)
5. Bull 25p → 'bull25' (ultrakill.wav)
6. Trippel → 'triple_{segment}' med fallback till 'triple'
7. Dubbel → 'double_{segment}' med fallback till 'double'
8. Singel 1 → 'single_1' (cd1.wav)
```

Segment-specifika ljud har prioritet via `playSoundWithFallback()`:

- T20 → godlike, T19 → dominating, T18 → unstoppable, T17 → rampage, T7 → triple_7 (jackpot)
- Övriga tripplar → triplekill (generellt)

### Spel-ljud (via Playwright DOM-polling)

- Bust → 'bust' (tjockis.wav, volume 2.0)
- Leg won → 'leg_won' (set_won.wav)
- Set won → 'set_won' (monsterkill.wav)

### Takeout-ljud (via WebSocket TAKEOUT_FINISHED)

- Takeout → 'takeout' (draw.wav, volume 0.25)

## Viktigt att veta

1. **OSC är fire-and-forget** - Inget bekräftelsesvar från LightShark
2. **Ljud är fire-and-forget** - Varje play() spawnar ny process, blockerar inte
3. **Bull skickas som "Bull"** - Scolia skiljer inte på inner/outer i sektorn, vi använder koordinater (dist ≤ 7 = 50p)
4. **3k 100% ska aldrig triggas manuellt** - Den är alltid på, andra executors skriver över
5. **Executors är toggle-baserade** - Trigga samma executor två gånger = av. Kod förhindrar dubbel-toggle via `lastTriggeredExecutor`
6. **Cross-platform ljud** - macOS: afplay, Linux: aplay/mpg123, Windows: PowerShell SoundPlayer
7. **KNX extern länk till LightShark** - KNX allOff/allOn påverkar LightShark. Färg-executors triggas direkt utan KNX allOn för att undvika att 3k 100% skriver över färgen
8. **KNX allOn bara vid singlar** - Vid färg-kast (dubbel/trippel) efter miss skickas INTE KNX allOn — färg-executors funkar oberoende
9. **Playwright bust-detection via DOM** - Räknar `statusInfoBusted`-element, detekterar ökning (hanterar konsekutiva busts)
10. **Scolia Social API skickar inte matchstart/matchslut** - Bust/win detekteras via Playwright DOM-polling istället

## Refactoring Summary (Completed Phase 1-4)

### What Changed?

- **Language**: JavaScript → TypeScript (strict mode, full type safety)
- **Architecture**: Monolithic 864-line index.js → 7 focused classes
- **Special Events**: 430-line if-chain → data-driven config (20 events)
- **State**: Global variables → GameState class with persistence
- **Tests**: 0 tests → 49 unit tests (100% passing)
- **Entry Point**: `npm start` (index.js) → `npm start` (src/index.ts via ts-node)

### Benefits

1. **Clarity**: 100% self-documenting code (class names, typed methods)
2. **Maintainability**: Easy to understand data flow (Scolia → Orchestrator → Controllers)
3. **Debugging**: Type safety catches errors at compile time (no implicit any)
4. **Extensibility**: Add special events by editing config (no code changes needed)
5. **Testability**: 49 unit tests for business logic (GameState, EffectResolver, SpecialEventDetector)
6. **Resilience**: GameState persistence prevents state loss on crashes
7. **Bug Fixes**: Clear separation of concerns eliminates implicit bugs

### Migration Notes

- Old `lib/` files (lightshark.js, sound.js, knx.js, playwright.js) moved to `src/controllers/` (converted to TS)
- Old `index.js` functionality now in `src/Application.ts` + `src/index.ts`
- `config.json` structure unchanged (still required for startup)
- All runtime data files now live in `data/` folder:
  - `data/scolia-cookies.json` — generated automatically (Playwright login cookies)
  - `data/throw-history.json` — persisted throw state (survives crashes)
  - `data/game-log.json` — live game stats (grows after each game)
  - `data/scolia-history.json` — committed to git, one-time Scolia history export

### Running

- **Production**: `npm start` (ts-node + WebSocket to Scolia)
- **Simulator**: `npm run simulate` (test effects without hardware)
- **Tests**: `npm test` (49 Jest tests, TypeScript)
- **Build**: `npm run build` (compiles TypeScript to dist/)
- **Dev**: `npm run dev` (ts-node-dev with auto-restart)

---

## Körning

```bash
# Starta (ljus + ljud + Playwright)
npm start

# Test/Simulator
npm run simulate
```

## Game push (stats to Digiwise intern app)

`src/controllers/GamePublisher.ts` writes every finished (non-aborted) game to `data/game-archive/` (permanent local copy, never deleted) and queues it in `data/game-outbox/`, then POSTs it to the receiver, one game at a time, oldest first. Config: `gamePush` in `config.json`; `url` + `token` go in `config.secrets.json` under `gamePush` (without them games are only queued, nothing is lost). Retries every `retryIntervalMs` (default 5 min) and at startup. Replies 400/413/415/422 move the file to `data/game-outbox/rejected/`; anything else (401, 404, 5xx, network) is retried.

Request contract (receiver must upsert on `scoliaId` — the same game can arrive twice):

```
POST <gamePush.url>
Content-Type: application/json
X-Dart-Token: <gamePush.token>

{
  "format": "scolia-dart-game/1",
  "scoliaId": "6a9015d100253e38d2b782cf",
  "queuedAt": "2026-11-17T20:15:00.000Z",
  "summary": {
    "startTime": "2026-11-17T19:47:45.521Z",
    "gameMode": "X01",
    "players": ["Sony", "Groggen", "Laser"],      // guests appear as "Guest 1", ...
    "winner": "Groggen",                           // null if unknown
    "perPlayer": { "<nick>": { "eliminations", "eliminated", "oneEighties", "hundredPlus", "highestRound", "busts" } }
  },
  "payload": { ... }   // raw API::GAME::GAME_ENDED_STATISTICS payload, untouched (game.history.sets[].legs[].rounds[] = every dart)
}
```

`busts` exists only in `summary` (Scolia doesn't report busts; counted live from the DOM). Any 2xx = accepted. Redirects are not followed (`redirect: "manual"`): a 3xx is logged and retried, since following it would turn the POST into a GET whose 200 would drop the game unsaved.

**Older games (backfill, one-time):** games from before `data/game-archive/` existed (2026-08-10 – 2026-11-17) have no darts. `npm run backfill-games` (on MadrixPC, after `npm run build`; add `-- --dry-run` to only count) queues them in `data/game-outbox/` with `summary` only — no `payload` — and `summary.source` set to `"scolia-history"` or `"game-log"`. It picks the same games as the scoreboard: all of `data/scolia-history.json` plus `data/game-log.json` games after the export's `fetchedAt`, minus games already in the archive. History-export games have no `busts`. Game-log records from before 2026-10-01 have no `scoliaId`; their own `id` is sent as `scoliaId`. The running app sends the queue on its next retry or restart.

## Scoreboard (viewing from Mac)

The scoreboard runs on the remote PC at port 3456. To view it on your Mac, run `npm run scoreboard` — it opens an SSH tunnel in the background (reusing one if it's already up) and opens the browser. Close the tunnel with `pkill -f "3456:127.0.0.1:3456"`.

Manual alternative:

1. Open a terminal on Mac (not the one SSH'd into remote) and run:
   ```bash
   ssh -L 3456:127.0.0.1:3456 madrix@100.117.114.10
   ```
2. Open `http://127.0.0.1:3456` in your browser (keep the terminal open)
3. Raw stats JSON: `http://127.0.0.1:3456/api/stats`

The `-L` flag sets up port forwarding — your local port 3456 tunnels through SSH to port 3456 on the remote. The server never needs to be exposed to the internet.

## Remote PC (MadrixPC) — viktigt

**Appen körs från kompilerad JS i `dist/`, inte via ts-node.**
Script path: `C:\users\madrix\scolia-new\dist\index.js`

Detta betyder att `git pull` INTE räcker — du måste alltid bygga om efter pull:

```bash
git pull
npm run build
pm2 restart scolia-new
```

**Verifiera att allt är rätt efter restart:**

```bash
# Kontrollera status och att DEBUG inte är satt
pm2 show scolia-new
pm2 env 3 | grep DEBUG   # ska vara tomt

# Kolla loggarna — inga "DOM snapshot saved" var 10:e sekund = DEBUG är av
pm2 logs scolia-new --lines 30
```

**Ljud-filer** synkas INTE via git (`sounds/` är gitignorerad).
Kopiera nya ljud manuellt med scp från Mac:
```bash
scp sounds/filnamn.wav madrix@100.117.114.10:~/scolia-new/sounds/
```

## Filer som rensats bort

- `test-disco-reset.js` - Testfil
- `test-random-executor.js` - Testfil
- `PROJEKTSTRUKTUR.md` - Utdaterad dokumentation
- `INSTALLATIONSGUIDE.md` - Utdaterad dokumentation
- `README_SV.md` - Utdaterad dokumentation
- `webapp/` - Next.js webapp (ersatt av Playwright DOM-polling mot Scolias webbapp)
- REST API (Express) - Borttaget, poängspårning sköts nu av Scolia + Playwright
- `gameState` / `handleGameThrow()` / `advanceTurn()` / `revertTurn()` - Intern spellogik borttagen

---

## Bug Fixes (Post-Refactor)

### Application.ts import paths (fixed 2026-06-03)
`Application.ts` used `../` import prefixes as if it were inside a subdirectory, but it lives at the `src/` root. Fixed to `./` — matching how `simulator.ts` already did it. This caused `npm run build` to fail with TS2307 errors (ts-node was unaffected).

### jest.config.js ts-jest deprecation (fixed 2026-06-03)
Moved ts-jest config from deprecated `globals` to `transform` option (required by ts-jest v29+).

### 120 detection regression (fixed 2026-06-03)
The `consecutivePattern` detector in `SpecialEventDetector.ts` was comparing `t.segment` against pattern values and required `multiplier === 1` (singles only). This meant two T20s never matched `pattern: [60, 60]`. Fixed to compare `t.points` against the pattern — so `[60, 60]` correctly means "two throws worth 60 points each". The old `index.js` checked `segment === 20 && multiplier === 3` explicitly; the new code is more general and readable.

**Note on `consecutivePattern`:** Pattern values are **point totals per throw**, not segment numbers. `pattern: [60, 60]` = two throws of 60 points each (T20+T20). Works for any multiplier.

---

## Git Branches

- **`main`** — Active development (TypeScript refactor). Default branch.
- **`original`** — Untouched fork of the original JavaScript codebase. Kept for reference.

---

## Future Roadmap

### Next immediate steps
1. **Test against real hardware** — verify TypeScript refactor behaves identically to old `index.js`
2. **EventOrchestrator unit tests** — mock-based tests for the 10-step throw pipeline (currently 0% tested)

### Game mode support (planned)
Goal: different light/sound setups per Scolia game mode (501, Half It, Elimination, etc.)
- Add `gameMode` field to `GameState` (detected via Playwright DOM or Scolia API)
- Extend `specialEvents.config.ts` to support per-mode event sets
- Keep config-driven approach — avoid hardcoding anything 501-specific

### Player & score detection (planned)
- Scolia Social API only sends throw-by-throw data — no scores, no player names, no game mode
- **Playwright scraping** is the practical path: player names, scores, and game mode are visible in the Scolia web app DOM
- Could save per-player throw history to enable a future scoreboard

### Unified event config (optional refactor)
Currently `gameEventsConfig` and `specialEventsConfig` are separate objects with slightly different shapes. `gameEventsConfig` handles externally-triggered events (bust, win, takeout — from DOM/WebSocket) while `specialEventsConfig` handles throw-pattern events (180, 69, etc.). The effects they produce are identical. A future refactor could merge them into a single `eventsConfig` with a `trigger` field (`"game:bust"` vs `{ detector: "sumLastN", params: {...} }`), making the whole system one place to look. Low priority — current split works fine.

### Scoreboard (DONE — built into this app)

- **HistoryStore** reads `data/scolia-history.json` — a one-time export from Scolia's API via `scripts/export-scolia-history.js` (browser console paste-in script, run while logged into game.scoliadarts.com as Laser)
- **GameLog** tracks all future games live from WebSocket/DOM events
- Scoreboard merges both sources — HistoryStore for historical wins/180s, GameLog for live eliminations/busts and new games after export date
- The export is only needed for games before GameLog existed (2026-08-10 – 2026-08-27). New seasons need no export — GameLog has every game since, kept for years (cap 50 000 records).

### Seasons

`scoreboard.seasons` in `config.json` lists seasons as `{ "name", "start": "YYYY-MM-DD" }`. Each runs from local midnight on its start date until the next season starts (`src/core/Seasons.ts`). A new season starts every New Year; add the next year's entry ahead of time and the scoreboard switches by itself at midnight (the current season is picked per request). The table and "10 senaste" are per season; "Today" ignores seasons.

- `GET /api/seasons` — all seasons, oldest first, with `current` and `started`
- `GET /api/stats?season=2026` / `GET /api/games/recent?season=2026` — an older season (no `season` = current; unknown name = 404)

The scoreboard page doesn't have a season picker yet; it always shows the current season. A picker only needs `/api/seasons` plus `?season=` on its two fetches.
- Scolia REST API (`/api/games`, `/api/games/{id}`) only returns the logged-in user's games — not board-wide. Use Laser's account (plays every game) for the export.
- `GET /api/games` caps at 10 results per page. `startDate` param is an upper bound, not lower bound — don't use it for season filtering; filter in HistoryStore instead.
