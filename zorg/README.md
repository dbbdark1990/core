# Zorgverzekering in ui-live

| Map | Inhoud |
|---|---|
| `dienst/` | Container voor de NAS: haalt gegevens op, bewaart historie en voorwaarden, eigen API en eigen MCP-server |
| `ui_live/` | Kaart `custom:ui-zorg` en de weergave `zorg.json` |
| `agent/` | Lezer, prompt en voorbeeld voor de zorgagent in de AI-supervisor |
| `gereedschap/` | Zet verzamelde pakketten om en controleert elk citaat opnieuw bij de bron |
| `test/` | Tests voor de berekening en de dienst |
| `docs/` | [Installeren](docs/INSTALLEREN.md) en [AI-agent](docs/AI-AGENT.md) |

## Herkomst van de gegevens

1. MCP-server van Zorgverzekering.chat: basispolissen, pakketten, dekking en wettelijke bedragen (2026 en 2027).
2. Open gegevens van ZorgKieswijzer: tweede bron voor de basispremies van 2027. Koppeling alleen op naam, nooit op prijs.
3. Officiële pagina's en voorwaarden van de verzekeraars: 215 aanvullende pakketten 2027 van 19 merken die nog niet in de MCP-bron staan
   (`dienst/pakketten_handmatig.json`, gelezen op 2026-12-29). Bij elke premie en dekking stond een letterlijk citaat dat opnieuw bij de bron
   is gecontroleerd. Deze lijst ververst niet vanzelf. Zodra de MCP-bron pakketten van een merk geeft, gaan die voor.

Ontbreekt iets, dan staat er ONBEKEND. Er wordt niets geschat.

## API en MCP (poort 8791, alleen lezen, alleen marktgegevens)

- `GET /api/overzicht`, `/api/polissen`, `/api/pakketten`, `/api/historie`, `/voorwaarden/<jaar>/<bestand>`
- MCP op `/mcp` met de tools `overzicht`, `polissen`, `pakketten`, `historie` en `live_bron`

De aangevinkte zorg en de eigen kosten staan niet in de API of de MCP-server.

## Testen

    node --test zorg/test/test_rekenen.js
    python zorg/test/test_dienst.py
