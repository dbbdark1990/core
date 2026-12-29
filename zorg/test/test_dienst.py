"""python -m unittest zorg/test/test_dienst.py (met requirements.txt geïnstalleerd)"""
import json
import socket
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent.parent / "dienst"))
import zorg_dienst as z  # noqa: E402
import zorg_server as srv  # noqa: E402

JAAR = {"basis": [{"id": "2026-v-basis", "naam": "V Basis polis", "vid": "v", "label": "V", "er": {"0": 15000}, "ng": 75, "url": "https://x.nl/b", "bron": [0]}],
        "aanvullend": [{"id": "2026-v-plus", "naam": "Plus", "vid": "v", "label": "V", "cent": 1000, "dek": [{"c": "fysio", "n": 9}], "url": "https://x.nl/p", "bron": []}],
        "wet": {"er": 38500, "status": "definitief"}, "dataset": "2026.1", "opgehaald": "2026-01-02T00:00:00+00:00", "vorm": z.VORM,
        "bronnen": [{"titel": "Voorwaarden", "url": "https://x.nl/v.pdf", "datum": "2026-01-01"}]}


def kopie(**k):
    return {**json.loads(json.dumps(JAAR)), **k}


class Mcp:
    url = "https://bron"

    def __init__(self): self.versie, self.stuk = "2026.1", False

    def tool(self, naam, args):
        if self.stuk:
            raise z.McpFout("geen antwoord")
        if args["jaar"] != 2026:
            raise z.McpFout("Jaar wordt niet ondersteund.")
        return {"meta": {"datasetVersie": self.versie}}


class Basis(unittest.TestCase):
    def setUp(self):
        self.t = tempfile.TemporaryDirectory()
        self.addCleanup(self.t.cleanup)
        self.map, self.uit, self.mcp = Path(self.t.name), {}, Mcp()
        self.d = self.nieuw()

    def nieuw(self):
        return z.Dienst(lambda n, s, a: self.uit.__setitem__(n, a), z.Opslag(self.map / "zorg.json"), z.Archief(self.map), mcp=self.mcp,
                        controle=lambda j, e: [], document=lambda u, m: {"bestand": "a" * 20 + ".pdf", "sha256": "a" * 64, "bytes": 1})

    def stuur(self, **o):
        self.d.opdracht(json.dumps({"id": "1", **o}))
        return self.uit["antwoord"]

    def vast(self, **k):
        return self.stuur(**{"soort": "vastzetten", "jaar": 2026, "polisId": "2026-v-basis", "pakketIds": ["2026-v-plus"], "keuze": "V", "delen": [{"wie": "V1", "wat": "B", "cent": 15000}],
                             "begroot": {"basis": 180000, "aanvullend": 12000, "eigenrisico": None, "zelf": 0}, **k})


class Historie(Basis):
    def test_wijziging_krijgt_een_regel_gelijk_niet(self):
        a = self.d.archief
        a.bewaar("2026", kopie()); a.bewaar("2026", kopie(opgehaald="2026-02-02T"))
        self.assertEqual(a.wijzigingen(), {})
        n = kopie(opgehaald="2026-03-03T", dataset="2026.2"); n["basis"][0]["er"]["0"] = 15500
        a.bewaar("2026", n)
        self.assertEqual([(x["d"], x["c"]) for x in a.wijzigingen()["2026-v-basis"]], [("2026-01-02", 15000), ("2026-03-03", 15500)])
        self.assertEqual(len(list((self.map / "versies").iterdir())), 2)

    def test_jaar_blijft_na_verdwijnen_en_herstart(self):
        self.d.archief.bewaar("2025", kopie())
        with mock.patch.object(z, "haal_jaar", return_value=kopie()):
            self.d.ververs()
        d = self.nieuw()
        self.assertEqual(sorted(d.archief.jaren), ["2025", "2026"])
        self.assertEqual(self.d.live, {"2026"})

    def test_zelfde_versie_wordt_niet_opnieuw_opgehaald_nieuwe_wel(self):
        with mock.patch.object(z, "haal_jaar", side_effect=lambda m, j: kopie(dataset=self.mcp.versie)) as h:
            self.d.ververs(); self.d.ververs(); self.assertEqual(h.call_count, 1)
            self.mcp.versie = "2026.2"; self.d.ververs(); self.assertEqual(h.call_count, 2)

    def test_storing_laat_oude_gegevens_en_tijd_staan(self):
        with mock.patch.object(z, "haal_jaar", return_value=kopie()):
            self.d.ververs()
        t = self.d.gelukt; self.mcp.stuk = True; self.d.ververs()
        self.assertEqual(self.d.gelukt, t); self.assertIn("geen antwoord", self.d.fout); self.assertIn("2026", self.d.archief.jaren)


class Opdrachten(Basis):
    def setUp(self):
        super().setUp(); self.d.archief.bewaar("2026", kopie())

    def test_vastzetten_bewaart_voorwaarden_en_weigert_overschrijven(self):
        self.vast()
        r = self.d.opslag.d["jaren"]["2026"]
        self.assertEqual({v["url"]: v["bestand"][-3:] for v in r["voorwaarden"]}, {"https://x.nl/v.pdf": "pdf", "https://x.nl/p": "pdf"})
        self.assertIsNone(r["begroot"]["eigenrisico"])
        self.assertIn("staat al vast", self.vast()["fout"])
        self.assertTrue(self.stuur(soort="losmaken", jaar=2026)["ok"]); self.assertTrue(self.vast()["ok"])

    def test_mislukt_document_wordt_met_reden_genoteerd(self):
        def stuk(u, m): raise ValueError("geen pdf en geen webpagina")
        self.d.document = stuk; self.vast()
        self.assertTrue(all(v["fout"].startswith("geen pdf") and "bestand" not in v for v in self.d.opslag.d["jaren"]["2026"]["voorwaarden"]))

    def test_ongeldige_opdrachten(self):
        for o in ({"soort": "x"}, {"soort": "vastzetten"}, {"soort": "vergelijk_jaren", "polisId": "../x", "jaarA": 1, "jaarB": 2}):
            self.assertFalse(self.stuur(**o)["ok"])
        self.assertFalse(self.vast(begroot={"basis": 1.5})["ok"]); self.d.opdracht(b"geen json"); self.assertFalse(self.uit["antwoord"]["ok"])

    def test_bestand_voor_agent_bevat_geen_aangevinkte_zorg(self):
        self.stuur(soort="profiel", profiel={"volw": [{"zorg": [{"k": "GEHEIMEZORG"}]}]}); self.vast(keuze="GEHEIMEZORG")
        t = (self.map / "uitvoer" / "zorg.json").read_text()
        self.assertNotIn("GEHEIMEZORG", t); self.assertEqual(json.loads(t)["vastgezet"]["2026"]["begroot"]["basis"], 180000)


class Controle(unittest.TestCase):
    def test_koppelt_op_naam_en_nooit_op_prijs(self):
        b = [{"id": str(i), "naam": n, "vid": "cz", "label": "CZ", "er": {"0": c}} for i, (n, c) in enumerate([("CZ Zorgbewustpolis", 100), ("CZ Zorg-op-maatpolis", 200), ("CZ Zorgvariatiepolis", 300)])]
        rij = lambda p, e: {"insurer_slug": "cz", "insurer": "CZ", "policy": p, "monthly_premium_eur": e}
        r = z.controleer(b, [rij("Zorgbewust", 1.0), rij("Zorg-op-maat", 2.5), rij("Onbekend", 3.0)])
        self.assertEqual([r["per"][x]["st"] for x in "012"], ["gelijk", "verschil", "niet gevonden"]); self.assertEqual(r["alleen_daar"], ["CZ Onbekend"])


class Documenten(unittest.TestCase):
    def test_alleen_openbaar_https(self):
        for ip in ("127.0.0.1", "192.168.1.5", "169.254.169.254", "::1"):
            with mock.patch.object(socket, "getaddrinfo", return_value=[(0, 0, 0, "", (ip, 443))]):
                with self.assertRaises(ValueError): z.haal_document("https://x.nl/a.pdf", "/nergens")
        with self.assertRaises(ValueError): z.haal_document("http://x.nl/a.pdf", "/nergens")


class Server(Basis):
    def test_api_mcp_en_document(self):
        from starlette.testclient import TestClient
        from mcp.server.transport_security import TransportSecuritySettings
        self.d.archief.bewaar("2026", kopie())
        app = srv.maak(self.d).streamable_http_app(json_response=True, stateless_http=True, transport_security=TransportSecuritySettings(allowed_hosts=["nas:*"]))
        with TestClient(app, base_url="http://nas:8791") as c:
            self.assertEqual(c.get("/api/polissen?jaar=2026&zoek=basis").json()[0]["bron"][0]["url"], "https://x.nl/v.pdf")
            self.assertEqual(c.get("/api/pakketten?jaar=2026&zorg=bril_lenzen").json(), []); self.assertEqual(c.get("/api/polissen?jaar=1999").status_code, 404)
            self.assertEqual(c.get("/api/historie?id=2027-v-basis").json()["2026-v-basis"][0]["cent"], 15000)
            self.assertEqual(c.get("/voorwaarden/2026/..%2f..%2fzorg.json").status_code, 404)
            h = {"Accept": "application/json, text/event-stream"}
            vraag = lambda m, p, **k: c.post("/mcp", headers={**h, **k}, json={"jsonrpc": "2.0", "id": 1, "method": m, "params": p})
            self.assertEqual({t["name"] for t in vraag("tools/list", {}).json()["result"]["tools"]}, {"overzicht", "polissen", "pakketten", "historie", "live_bron"})
            self.assertIn("V Basis polis", vraag("tools/call", {"name": "polissen", "arguments": {"jaar": 2026}}).text)
            self.assertIn("onbekende tool", vraag("tools/call", {"name": "live_bron", "arguments": {"tool": "wis", "argumenten": {}}}).text)
            self.assertGreaterEqual(vraag("tools/list", {}, Host="kwaad.example").status_code, 400)


if __name__ == "__main__":
    unittest.main()
