# Vitals

Je Apple Health-data in je eigen agents (Claude, ChatGPT, Grok, eigen bots), zonder abonnement en zonder tussenpartij.

Vitals is één klein serverproces met één databasebestand. Je iPhone stuurt er meetwaarden naartoe, je agents lezen ze via MCP of een gewone HTTP-API. Het bewaart bewust alleen wat telt voor de bewezen longevity-pijlers:

| Pijler | Wat wordt gemeten | Standaarddoel |
| --- | --- | --- |
| Slaap | duur, diepe slaap, REM, regelmaat van bedtijd | 7 uur of meer per nacht |
| Dagelijkse beweging | stappen | 8.000 per dag |
| Aerobe training | trainingsminuten (Apple Exercise Minutes) | 150 per week |
| Krachttraining | dagen met een kracht-work-out | 2 per week |
| Conditie | VO₂max en de trend daarin | niet dalen |
| Herstel | HRV en rusthartslag tegenover je eigen 60-dagen-basislijn | binnen je basislijn |
| Lichaamssamenstelling | gewicht, vetpercentage, taille | alleen de trend, geen oordeel |

Hartslag per minuut, voeding, mindfulness-minuten en de rest van Apple Health worden niet opgeslagen.

## Wat je agent krijgt

Drie tools, alle drie alleen-lezen:

- `get_longevity_briefing`: per pijler de stand tegenover je doel, plus de één of twee dingen die vandaag het meeste opleveren.
- `get_metrics`: dagwaarden of week- en maandgemiddelden, voor trends en detailvragen.
- `get_workouts`: je work-outs.

Zo ziet een briefing eruit (voorbeelddata):

```
Longevity briefing for Fri 2026-11-27 (last sync less than an hour ago)

FOCUS TODAY
1. Sleep: 7-night average is 6h19 against a 7h target. Lights out by 22:40 tonight to get 7h before your usual 05:55 wake-up.
2. Strength: plan 1 strength session before the week ends (3 days left incl. today); last one was 3 days ago.

PILLARS
[ATTENTION] Sleep: last night 6h34 (deep 1h19, REM 1h33); 7-night average 6h19 over 7 nights (target ≥7h); bedtime around 23:33 ±29 min
[ATTENTION] Daily movement: 7-day average 7282 steps/day (target 8000); today so far 3070
[ATTENTION] Aerobic exercise: 149 exercise min in the last 7 days (target 150/week); this week so far 90 min
[ATTENTION] Strength training: 1 strength day in the last 7 days (target 2/week); last session 3 days ago
[OK] Cardiorespiratory fitness: VO2max 46.2 ml/kg/min; 30-day average 45.9 vs 44.9 two to five months ago (+2.2%)
[ATTENTION] Recovery: HRV 7-day average 56 ms (-15% vs 60-day baseline 65); resting HR 55 bpm (+2 vs baseline 53)
[INFO] Body composition: weight 78.0 kg (-0.3 kg vs about 4 weeks ago); body fat 17.4% (2026-11-23)
```

De teksten voor agents zijn Engels; je agent antwoordt in de taal waarin je met hem praat. De beheerpagina is Nederlands.

## Starten

Nodig: Node.js 22.13 of nieuwer. Er zijn geen dependencies, dus geen `npm install`.

```bash
npm start            # start op http://localhost:4319
cat data/owner-key   # de eigenaarssleutel waarmee je inlogt
```

Uitproberen zonder iPhone:

```bash
npm run demo         # vult ./data met 120 dagen voorbeelddata
npm start
```

Instellingen (allemaal optioneel):

| Variabele | Standaard | Betekenis |
| --- | --- | --- |
| `OWNER_KEY` | gegenereerd in `data/owner-key` | sleutel voor de beheerpagina, minimaal 16 tekens |
| `PORT` | `4319` | poort |
| `DATA_DIR` | `./data` | map met `vitals.db` en `owner-key` |
| `PUBLIC_URL` | afgeleid uit het verzoek | het HTTPS-adres waarop de server van buiten bereikbaar is |

## Bereikbaar maken via HTTPS

Je iPhone en de cloud-agents moeten de server via HTTPS kunnen bereiken. De server spreekt zelf HTTP; HTTPS komt van wat je ervoor zet. Twee routes:

**Een computer die altijd aan staat (gratis).** Draai Vitals op een Mac mini, NAS of Raspberry Pi en zet er Tailscale Funnel voor:

```bash
npm start
tailscale funnel --bg 4319    # geeft een vast adres: https://<machine>.<tailnet>.ts.net
```

**Een container bij een hoster.** Elke hoster die een Docker-image met een schijf kan draaien werkt:

```bash
docker build -t vitals .
docker run -d --name vitals -p 4319:4319 -v vitals-data:/data -e OWNER_KEY='<lange willekeurige sleutel>' vitals
```

Zet `/data` op een blijvende schijf, anders ben je je data na een herstart kwijt.

## Koppelen

Open het HTTPS-adres en log in met de eigenaarssleutel. De pagina leidt je door twee stappen en vult adressen en sleutels voor je in.

### 1. iPhone

**Dagelijkse sync met een Opdracht (Shortcut).** Klik op *Maak sync-sleutel*. Bouw daarna één keer deze opdracht in de Opdrachten-app:

1. Voeg per meting de actie *Zoek gezondheidsmonsters* (Find Health Samples) toe, met het filter *Begindatum is in de laatste 3 dagen*.
2. Sluit af met *Haal inhoud van URL op* (Get Contents of URL): methode `POST`, adres `https://<jouw-adres>/ingest`, koptekst `Authorization: Bearer <sync-sleutel>`, aanvraagtekst JSON.
3. Voeg in de aanvraagtekst per meting tekstvelden toe volgens de tabel. Kies als waarde de monsters van die meting, met de eigenschap *Waarde*, *Begindatum* of *Einddatum*. Zet de datumnotatie van de datums bij voorkeur op ISO 8601 inclusief tijd. Sla je dat over, dan leest de server de standaardnotatie ook (bijvoorbeeld `27 nov 2026 om 08:05`), maar dan op de minuut en zonder tijdzone; het antwoord bevat dan een waarschuwing.

| Meting in Gezondheid | Veld: waarde | Veld: begin | Veld: einde |
| --- | --- | --- | --- |
| Stappen | `steps` | `steps_start` | `steps_end` |
| Trainingsminuten | `exercise_min` | `exercise_min_start` | `exercise_min_end` |
| Slaap | `sleep` | `sleep_start` | `sleep_end` |
| Hartslag in rust | `resting_hr` | `resting_hr_start` | |
| Hartslagvariabiliteit | `hrv` | `hrv_start` | |
| VO₂ max | `vo2max` | `vo2max_start` | |
| Gewicht | `weight` | `weight_start` | |
| Lichaamsvetpercentage | `body_fat` | `body_fat_start` | |

Metingen die je niet bijhoudt sla je over. Optioneel: `steps_source` en `exercise_min_source` met de eigenschap *Bron* maken het ontdubbelen van iPhone- en Watch-stappen nauwkeuriger, `waist` en `waist_start` voegen je taille toe, en `weight_unit` met `lb` als je in ponden weegt.

4. Automatisering → *App* → kies de app van je agent → *Is geopend* → *Voer direct uit* → je opdracht. Je data is dan vers op het moment dat je je agent iets vraagt. De iPhone geeft Gezondheid alleen vrij als hij ontgrendeld is, daarom deze trigger en geen vast tijdstip.
5. Krachttraining: Automatisering → *Apple Watch-work-out* → Krachttraining → *Eindigt* → *Haal inhoud van URL op* met hetzelfde adres en dezelfde koptekst en één tekstveld `workout` met de waarde `strength`. De Opdrachten-app kan work-outs niet uitlezen; dit legt elke krachtsessie vast op het moment dat je hem afrondt.

Opnieuw versturen van dezelfde dagen is veilig: dubbele metingen worden overschreven, niet opgeteld. Gaat er iets mis, dan zegt het antwoord van de server welk veld niet klopt.

**Historie in één keer.** Gezondheid-app → profielfoto → *Exporteer alle gezondheidsgegevens* → kies `export.zip` op de beheerpagina. Het bestand wordt in je browser uitgepakt en gefilterd; alleen de metingen van de pijlers gaan naar je server. Dit brengt ook al je eerdere work-outs mee.

### 2. Agents

Klik op *Maak agent-sleutel* en geef hem de naam van de agent. Je krijgt:

| Voor | Wat je invult |
| --- | --- |
| Claude, ChatGPT en andere apps met een veld voor een MCP-adres | `https://<jouw-adres>/mcp/<agent-sleutel>`, zonder authenticatie |
| Grok API, eigen bots en alles wat een header kan meesturen | MCP-adres `https://<jouw-adres>/mcp` met `Authorization: Bearer <agent-sleutel>` |
| Agents zonder MCP, zoals een custom GPT met Actions | schema `https://<jouw-adres>/openapi.json`, authenticatie Bearer |

De REST-API is dezelfde data zonder MCP:

```bash
curl -H "Authorization: Bearer <agent-sleutel>" https://<jouw-adres>/api/briefing
curl -H "Authorization: Bearer <agent-sleutel>" "https://<jouw-adres>/api/metrics?metrics=steps,sleep_min&days=30"
curl -H "Authorization: Bearer <agent-sleutel>" "https://<jouw-adres>/api/workouts?days=30"
```

## Beveiliging

- **Drie soorten toegang.** De eigenaarssleutel beheert alles. De sync-sleutel van je iPhone kan alleen schrijven. Agent-sleutels kunnen alleen lezen. Een gelekte agent-sleutel kan dus niets wijzigen, en een gelekte sync-sleutel kan niets uitlezen.
- **Per agent in te trekken** op de beheerpagina, zonder de andere koppelingen te raken.
- **Sleutels worden gehasht opgeslagen** (SHA-256) en één keer getoond.
- **Geen derde partij.** Data staat in `data/vitals.db` op jouw machine. Er zijn geen dependencies en er gaat geen verkeer naar buiten.
- **Beheerpagina:** HttpOnly-cookie met `SameSite=Strict`, afwijzing van verzoeken van andere sites, een strikte Content-Security-Policy en een rem op inlogpogingen.
- **Alles wissen** kan met één knop op de beheerpagina.

Waar je zelf op moet letten: gebruik altijd HTTPS, zet de schijf waarop `data/` staat versleuteld, en behandel het MCP-adres met de sleutel erin als een wachtwoord. Wat een agent eenmaal heeft gelezen, valt onder het privacybeleid van die agent.

## Waar de doelen vandaan komen

- Slaap: 7 uur of meer per nacht voor volwassenen (consensus van de American Academy of Sleep Medicine en de Sleep Research Society, 2015). Regelmaat telt apart mee: onregelmatige slaaptijden hangen samen met hogere sterfte, los van de duur (Windred e.a., *Sleep*, 2024).
- Stappen: het sterfterisico daalt tot ongeveer 8.000 à 10.000 stappen per dag onder de 60 jaar en 6.000 à 8.000 daarboven (Paluch e.a., *Lancet Public Health*, 2022).
- Aerobe training en kracht: 150 tot 300 minuten matig intensief bewegen per week en spierversterkende activiteit op minstens 2 dagen (WHO-richtlijn, 2020).
- Conditie: cardiorespiratoire fitheid is een van de sterkste voorspellers van levensduur, zonder bovengrens aan het voordeel (Mandsager e.a., *JAMA Network Open*, 2018).
- Herstel: de drempels voor HRV (10 en 20 procent onder je basislijn) en rusthartslag (3 en 6 slagen erboven) zijn vuistregels om een afwijking van je eigen normaal te signaleren, geen klinische grenzen.

Doelen pas je aan op de beheerpagina.

## Hoe de getallen tot stand komen

- De kalenderdag volgt de tijdzone waarin de meting is gedaan, niet die van de server. Reizen en zomertijd verschuiven niets.
- Stappen en trainingsminuten van iPhone en Watch overlappen. Per moment telt één bron: de Watch als die bekend is, anders de bron met de meeste activiteit.
- Een nacht loopt van 18:00 tot 18:00 en telt bij de dag waarop je wakker wordt. Slaaptijd is de vereniging van alle slaapfasen over alle bronnen. Zonder wearable wordt "in bed" als schatting gebruikt.

## Ontwikkelen

```bash
npm test        # eenheden plus de server van begin tot eind via HTTP
npm run dev     # herstart bij wijzigingen
```

```
server.js            startpunt
src/ingest.js        leest de payload van de Opdracht en van de export
src/aggregate.js     dagwaarden: ontdubbelen, nachten samenvatten
src/briefing.js      pijlers, doelen en de focus van vandaag
src/mcp.js           MCP-server (Streamable HTTP, stateless)
src/app.js           routes en toegangscontrole
public/              beheerpagina en de export-lezer die in de browser draait
```

## Nog niet in de praktijk getest

De server, de beheerpagina en de export-import zijn getest met automatische tests en in een echte browser. Drie dingen konden niet vanuit de ontwikkelomgeving worden gecontroleerd:

- De Opdracht is niet op een iPhone gedraaid. De stappen volgen de Opdrachten-app zoals bekend; de namen van acties en eigenschappen kunnen per iOS-versie iets afwijken. De server accepteert Nederlandse en Engelse notaties van getallen en slaapfasen en meldt precies wat hij niet kan lezen.
- De MCP-koppeling is getest met losse protocolverzoeken, niet met de apps van Claude, ChatGPT of Grok zelf.
- De Dockerfile is niet gebouwd.
