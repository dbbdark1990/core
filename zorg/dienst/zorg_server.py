"""Eigen API en eigen MCP-server van de zorg-dienst. Alleen lezen.

/api/...  gewone JSON, /mcp  Model Context Protocol (streamable HTTP).
Huishoudelijke keuzes en kosten staan bewust niet in de API of MCP; die gaan alleen via MQTT naar Home Assistant.
"""
import functools
import os
import re

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.server.transport_security import TransportSecuritySettings

from starlette.concurrency import run_in_threadpool
from starlette.responses import FileResponse, JSONResponse

from zorg_dienst import McpFout

LIVE = {"get_wettelijke_parameters", "list_verzekeraars", "zoek_basisverzekeringen", "get_polis", "zoek_aanvullende_pakketten",
        "zoek_zorgaanbieder", "check_zorgaanbieder", "bereken_jaarkosten", "vergelijk_polissen", "vergelijk_jaren",
        "get_intake_schema", "get_bron"}
UITLEG = ("Nederlandse zorgverzekeringen: basispolissen, aanvullende pakketten, historie en bronnen. Bedragen in eurocent per maand. "
          "null betekent: onbekend in de bron. Vul dat nooit in met een schatting. peil = met de hand gecontroleerd op die datum, niet live.")


class Vragen:
    """Gedeelde vragen achter de API en de MCP-server."""

    def __init__(self, dienst):
        self.d = dienst

    def _jaar(self, jaar):
        j = str(jaar)
        if j not in self.d.archief.jaren:
            raise ValueError(f"jaar {j} is niet bewaard; wel: {', '.join(sorted(self.d.archief.jaren)) or 'nog geen'}")
        return j, self.d.archief.jaren[j]

    @staticmethod
    def _bronnen(d, p):
        return [d["bronnen"][i] for i in p.get("bron") or []] or [{"titel": "Officiële pagina", "url": p.get("url"), "datum": p.get("peil")}]

    def overzicht(self):
        return {"opgehaald": self.d.gelukt, "fout": self.d.fout, "bron": self.d.mcp.url, "jaren": {
            j: {"dataset": d["dataset"], "opgehaald": d["opgehaald"], "live": j in self.d.live, "wet": d["wet"],
                "basispolissen": len(d["basis"]), "pakketten": len(self.d.aanvullend(j))} for j, d in self.d.archief.jaren.items()}}

    def polissen(self, jaar, zoek=""):
        j, d = self._jaar(jaar)
        c = (self.d.controles.get(j) or {}).get("per", {})
        return [{**p, "bron": self._bronnen(d, p), "controle": c.get(p["id"])} for p in d["basis"]
                if zoek.lower() in f"{p['label']} {p['naam']}".lower()]

    def pakketten(self, jaar, zoek="", zorg=""):
        j, d = self._jaar(jaar)
        return [{**p, "bron": self._bronnen(d, p)} for p in self.d.aanvullend(j)
                if zoek.lower() in f"{p['label']} {p['naam']}".lower() and (not zorg or any(x["c"] == zorg for x in p["dek"]))]

    def historie(self, polis_id):
        """Alle gemeten standen van deze polis of dit pakket, over alle bewaarde jaren."""
        kern = re.sub(r"^\d{4}-", "", polis_id)
        return {k: [{"datum": x["d"], "cent": x["c"], "dataset": x["s"], "dekking": x["v"]} for x in v]
                for k, v in sorted(self.d.archief.regels.items()) if re.sub(r"^\d{4}-", "", k) == kern}


def _uitleg_bij_fout(werk):
    """De SDK verbergt gewone fouten; de vrager moet weten dat iets onbekend is."""
    @functools.wraps(werk)
    def f(*a, **k):
        try:
            return werk(*a, **k)
        except (ValueError, McpFout) as e:
            raise ToolError(str(e)) from e
    return f


def maak(dienst):
    v, m = Vragen(dienst), MCPServer("zorg-dienst", instructions=UITLEG, version="2.0")

    @m.tool()
    @_uitleg_bij_fout
    def overzicht() -> dict:
        """Welke jaren bewaard zijn, hoe vers ze zijn en wat het wettelijk eigen risico is."""
        return v.overzicht()

    @m.tool()
    @_uitleg_bij_fout
    def polissen(jaar: int, zoek: str = "") -> list[dict]:
        """Basispolissen van een jaar met premie per vrijwillig eigen risico (er), bronnen en controle met de tweede bron."""
        return v.polissen(jaar, zoek)

    @m.tool()
    @_uitleg_bij_fout
    def pakketten(jaar: int, zoek: str = "", zorg: str = "") -> list[dict]:
        """Aanvullende pakketten van een jaar. zoek: deel van verzekeraar of naam. zorg: categorie, bijvoorbeeld fysio of bril_lenzen."""
        return v.pakketten(jaar, zoek, zorg)

    @m.tool()
    @_uitleg_bij_fout
    def historie(polis_id: str) -> dict:
        """Hoe premie en dekking van een polis of pakket veranderden, over alle bewaarde jaren."""
        return v.historie(polis_id)

    @m.tool(description="Vraagt de externe MCP-bron nu rechtstreeks. tool is een van: " + ", ".join(sorted(LIVE)))
    @_uitleg_bij_fout
    def live_bron(tool: str, argumenten: dict) -> dict:
        if tool not in LIVE:
            raise ValueError(f"onbekende tool; kies uit {', '.join(sorted(LIVE))}")
        return dienst.mcp.tool(tool, argumenten)

    def pad(route, werk):
        @m.custom_route(route, methods=["GET"])
        async def antwoord(request):
            try:
                return JSONResponse(await run_in_threadpool(werk, request))
            except ValueError as e:
                return JSONResponse({"fout": str(e)}, 404)

    q = lambda r, n: r.query_params.get(n, "")
    pad("/api/overzicht", lambda r: v.overzicht())
    pad("/api/polissen", lambda r: v.polissen(q(r, "jaar"), q(r, "zoek")))
    pad("/api/pakketten", lambda r: v.pakketten(q(r, "jaar"), q(r, "zoek"), q(r, "zorg")))
    pad("/api/historie", lambda r: v.historie(q(r, "id")))

    @m.custom_route("/voorwaarden/{jaar}/{bestand}", methods=["GET"])
    async def document(request):
        jaar, naam = request.path_params["jaar"], request.path_params["bestand"]
        p = dienst.archief.map / "voorwaarden" / jaar / naam
        if not re.fullmatch(r"\d{4}", jaar) or not re.fullmatch(r"[0-9a-f]{20}\.(pdf|html)", naam) or not p.is_file():
            return JSONResponse({"fout": "document niet gevonden"}, 404)
        pdf = naam.endswith(".pdf")         # een bewaarde webpagina nooit als pagina uitvoeren
        return FileResponse(p, media_type="application/pdf" if pdf else "application/octet-stream", filename=naam,
                            content_disposition_type="inline" if pdf else "attachment", headers={"X-Content-Type-Options": "nosniff"})
    return m


def start(dienst):
    import uvicorn
    hosts = [h.strip() for h in os.environ.get("ZORG_HOSTS", "127.0.0.1:*,localhost:*").split(",") if h.strip()]
    app = maak(dienst).streamable_http_app(json_response=True, stateless_http=True,
                                           transport_security=TransportSecuritySettings(allowed_hosts=hosts))
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("ZORG_POORT", "8791")), log_level="warning")
