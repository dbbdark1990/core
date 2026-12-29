"""Zorg-dienst voor de NAS: haalt zorgverzekeringsdata op via MCP, controleert die met een
tweede bron, bewaart de historie en de vastgezette jaren, en praat met Home Assistant via MQTT.
De eigen API en de eigen MCP-server staan in zorg_server.py.

Regel: een waarde die de bron niet geeft blijft leeg. Er wordt niets geschat.
"""
import base64
import gzip
import hashlib
import ipaddress
import json
import logging
import os
import re
import socket
import tempfile
import threading
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

log = logging.getLogger("zorg")
MCP_URL = os.environ.get("ZORG_MCP_URL", "https://mcp.zorgverzekering.chat/mcp")
CONTROLE_URL = "https://zorgkieswijzer.nl/gegevens/zorgpremies.json"
VERVERS_S = 6 * 3600
MIN_VERVERS_S = 300
MAX_DOC = 30_000_000
ER_OPTIES = ("0", "100", "200", "300", "400", "500")
SENSOREN = {"data": "Zorg gegevens", "jaren": "Zorg jaren", "antwoord": "Zorg antwoord"}
HIER = Path(__file__).parent


VORM = 4      # ophogen als haal_jaar andere velden levert; dan wordt alles opnieuw opgehaald


def nu():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class McpFout(Exception):
    pass


class McpClient:
    """Eén aanroep is één POST; de server is stateless en alleen-lezen."""

    def __init__(self, url=MCP_URL, pauze=0.15):
        self.url, self.pauze = url, pauze

    def _post(self, body):
        req = urllib.request.Request(self.url, json.dumps(body).encode(), {
            "Content-Type": "application/json", "Accept": "application/json, text/event-stream",
            "User-Agent": "zorg-dienst/2.0"})
        with urllib.request.urlopen(req, timeout=40) as r:
            t = r.read().decode("utf-8")
        if t.lstrip().startswith(("event:", "data:")):
            t = "".join(x[5:].strip() for x in t.splitlines() if x.startswith("data:"))
        return json.loads(t)

    def tool(self, naam, args):
        laatste = None
        for poging in range(3):
            try:
                r = self._post({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                                "params": {"name": naam, "arguments": args}})
                break
            except (OSError, ValueError) as e:
                laatste = e
                time.sleep(2 * (poging + 1))
        else:
            raise McpFout(f"{naam}: geen antwoord ({laatste})")
        time.sleep(self.pauze)
        if "result" not in r:
            raise McpFout(f"{naam}: {str(r.get('error'))[:200]}")
        res = r["result"]
        if res.get("isError"):
            raise McpFout(res["content"][0]["text"][:300])
        return res.get("structuredContent") or json.loads(res["content"][0]["text"])

    def alles(self, naam, args, sleutel):
        rijen, bronnen, cursor, gezien = [], {}, None, set()
        while True:
            r = self.tool(naam, {**args, **({"cursor": cursor} if cursor else {})})
            rijen += r["data"][sleutel]
            for b in r.get("bronnen") or []:
                bronnen[b["id"]] = b
            meta = r.get("meta") or {}
            cursor = meta.get("cursor")
            if not cursor or cursor in gezien:
                return rijen, bronnen, meta
            gezien.add(cursor)


def schrijf_json(pad, d):
    """Eerst volledig wegschrijven, dan pas omwisselen: nooit een half bestand."""
    pad = Path(pad)
    pad.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=pad.parent, prefix=".zorg-")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, separators=(",", ":"))
        f.flush()
        os.fsync(f.fileno())
    os.chmod(tmp, 0o644)
    os.replace(tmp, pad)


def _url(u):
    """Bronadres zonder de volgcodes die de vergelijker eraan plakt."""
    if not str(u or "").startswith("https://"):
        return None
    p = urllib.parse.urlsplit(u)
    q = [(k, v) for k, v in urllib.parse.parse_qsl(p.query) if not k.startswith("utm_")]
    return urllib.parse.urlunsplit((p.scheme, p.netloc, p.path, urllib.parse.urlencode(q), ""))


def _hersteld():
    """Officiële adressen voor documenten waarvan de link in de MCP-bron dood is."""
    p = HIER / "documenten_hersteld.json"
    return json.loads(p.read_text("utf-8")) if p.exists() else {}


HERSTELD = _hersteld()


def _bron(b):
    u = _url(b.get("url"))
    return {"titel": b.get("titel"), "url": HERSTELD.get(u, {}).get("url", u), "versie": b.get("versie"), "datum": b.get("datum")}


def haal_jaar(mcp, jaar):
    """Alle polissen en pakketten van één verzekeringsjaar, compact."""
    wet = mcp.tool("get_wettelijke_parameters", {"jaar": jaar})
    polissen, bronnen = {}, {}
    with ThreadPoolExecutor(4) as ex:       # beperkt aantal tegelijk, de bron is van iemand anders
        per_er = list(ex.map(lambda er: (er, mcp.alles("zoek_basisverzekeringen", {"jaar": jaar, "eigenRisico": er, "limit": 50}, "polissen")), ER_OPTIES))
        fv = ex.submit(mcp.alles, "zoek_aanvullende_pakketten", {"jaar": jaar, "leeftijd": 40}, "pakketten")
        fk = ex.submit(mcp.alles, "zoek_aanvullende_pakketten", {"jaar": jaar, "leeftijd": 10}, "pakketten")
        (volw, br, _), (kind, _, _) = fv.result(), fk.result()
        bronnen.update(br)
        bij = dict(zip((p["polisId"] for p in volw), ex.map(
            lambda p: mcp.tool("get_polis", {"polisId": p["polisId"]})["data"]["polis"], volw)))
    for er, (rijen, br, meta) in per_er:
        bronnen.update(br)
        for p in rijen:
            q = polissen.setdefault(p["polisId"], {
                "id": p["polisId"], "naam": p["naam"], "vid": p["verzekeraarId"], "label": p["verzekeraarLabel"],
                "concern": p.get("concern"), "type": p.get("type"), "keuze": p.get("zorgkeuze"),
                "def": p.get("premieDefinitief"), "url": p.get("detailUrl"), "bron": p.get("bronIds") or [],
                "ng": (p.get("vergoedingNietGecontracteerd") or {}).get("ziekenhuis"), "er": {}})
            if p.get("premieMaandCent") is not None:
                q["er"][er] = p["premieMaandCent"]
    kindprijs = {p["polisId"]: p.get("premieCentMaand") for p in kind}
    pakketten = [{
        "id": p["polisId"], "naam": p["naam"], "vid": p["verzekeraarId"], "label": p["verzekeraarLabel"],
        "soort": p["soort"], "cent": p.get("premieCentMaand"), "kind": kindprijs.get(p["polisId"]),
        "accept": p.get("acceptatie"), "wacht": p.get("wachttijdMaanden"), "url": p.get("detailUrl"),
        "bij": bij[p["polisId"]].get("basisPolisIds"), "dicht": bij[p["polisId"]].get("gesloten"),
        "maxlft": bij[p["polisId"]].get("maxInstapleeftijd"), "bron": p.get("bronIds") or [],
        "dek": [{"c": d["categorie"], "n": d.get("maxAantal"), "max": d.get("maxBedragCent"),
                 "pct": d.get("percentage"), "keer": d.get("maxBedragPerBehandelingCent"),
                 "per": d.get("periode"), "met": d.get("gedeeldMet") or [], "stapel": bool(d.get("stapelbaar")),
                 "t": (d.get("voorwaardenTekst") or "")[:160]}
                for d in p.get("dekkingen") or [] if not d.get("variant")]} for p in volw]
    lijst = [b for b in bronnen.values() if _url(b.get("url"))]     # verwijzingen worden korte nummers
    nr = {b["id"]: i for i, b in enumerate(lijst)}
    for x in [*polissen.values(), *pakketten]:
        x["bron"] = [nr[i] for i in x["bron"] if i in nr]
    w = wet["data"]
    return {
        "basis": sorted(polissen.values(), key=lambda p: p["er"].get("0") or 10**9),
        "aanvullend": pakketten,
        "wet": {"status": w.get("status"), "er": w.get("verplichtEigenRisicoCent"),
                "gvs": (w.get("eigenBijdragen") or {}).get("geneesmiddelenGvsMaxPerJaarCent"),
                "deadline": w.get("overstapDeadline"), "url": _url(w.get("bronUrl")), "datum": w.get("bronDatum")},
        "dataset": meta.get("datasetVersie"), "opgehaald": nu(), "vorm": VORM,
        "bronnen": [_bron(b) for b in lijst],
    }


# ── tweede bron: dezelfde premie moet ook daar staan ─────────────────────────
ANDERE_NAAM = {"de-christelijke-zorgverzekeraar": "dcz", "nationale-nederlanden": "nn", "vgz-bewuzt": "bewuzt",
               "izz-door-vgz": "izz", "umc-zorgverzekering": "umc", "asr-ik-kies-zelf": "ik-kies-zelf"}
RUIS = {"nn", "bewust", "verzekerd", "polis", "basisverzekering", "zorgverzekering", "verzekering", "verzekeringen", "uc", "variant", "door", "van", "vgz", "2026", "2027"}


def _woorden(naam, label):
    los = {w for w in re.findall(r"[a-z0-9]+", label.lower())}
    w = re.findall(r"[a-z0-9]+", re.sub(r"polis\b", " ", naam.lower()))
    return frozenset(x for x in w if x not in RUIS and x not in los)


def haal_controle(jaar, er_cent):
    q = urllib.parse.urlencode({"year": jaar, "deductible": er_cent // 100})
    req = urllib.request.Request(f"{CONTROLE_URL}?{q}", headers={"User-Agent": "zorg-dienst/2.0", "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))["rows"]


def controleer(basis, rijen):
    """Vergelijkt premies. Koppelt alleen op naam, nooit op prijs: anders bewijst de controle niets."""
    uit = {p["id"]: {"st": "niet gevonden"} for p in basis}
    alleen_daar = []
    for r in rijen:
        vid = ANDERE_NAAM.get(r["insurer_slug"], r["insurer_slug"])
        ps = [p for p in basis if p["vid"] == vid]
        w = _woorden(r["policy"], r["insurer"])
        m = [p for p in ps if _woorden(p["naam"], p["label"]) == w]
        if not m and len(ps) == 1 and sum(ANDERE_NAAM.get(x["insurer_slug"], x["insurer_slug"]) == vid for x in rijen) == 1:
            m = ps
        if len(m) != 1:
            alleen_daar.append(f"{r['insurer']} {r['policy']}")
            continue
        cent = round(r["monthly_premium_eur"] * 100)
        uit[m[0]["id"]] = {"st": "gelijk" if cent == m[0]["er"].get("0") else "verschil", "cent": cent, "op": r.get("checked_on")}
    return {"per": uit, "alleen_daar": alleen_daar, "bron": CONTROLE_URL, "tijd": nu()}


# ── historie: elke gewijzigde premie of dekking krijgt een regel met datum ───
class Archief:
    """Verdwijnt een jaar uit de bron, dan blijft de laatste stand hier staan."""

    def __init__(self, map_):
        self.map = Path(map_)
        self.regels = self._lees("historie.json") or {}
        self.jaren = {p.stem: json.loads(p.read_text("utf-8")) for p in sorted((self.map / "jaren").glob("[0-9]*.json"))}

    def _lees(self, naam):
        p = self.map / naam
        return json.loads(p.read_text("utf-8")) if p.exists() else None

    def bewaar(self, jaar, d):
        for soort in ("basis", "aanvullend"):
            for p in d[soort]:
                prijs = p["er"].get("0") if soort == "basis" else p.get("cent")
                dek = hashlib.sha256(json.dumps(p.get("dek") or p.get("ng"), sort_keys=True).encode()).hexdigest()[:12]
                l = self.regels.setdefault(p["id"], [])
                if not l or l[-1]["c"] != prijs or l[-1]["v"] != dek:
                    l.append({"d": d["opgehaald"][:10], "c": prijs, "v": dek, "s": d["dataset"]})
        schrijf_json(self.map / "historie.json", self.regels)
        schrijf_json(self.map / "versies" / f"{jaar}-{re.sub(r'[^0-9A-Za-z._-]', '_', str(d['dataset']))}.json", d)
        schrijf_json(self.map / "jaren" / f"{jaar}.json", d)
        self.jaren[jaar] = d

    def wijzigingen(self):
        """Alleen wat na de eerste meting veranderde."""
        return {k: v for k, v in self.regels.items() if len(v) > 1}


# ── polisvoorwaarden: kopie op de NAS zodra een jaar wordt vastgezet ─────────
def _openbaar(url):
    host = urllib.parse.urlsplit(url).hostname
    if not url.startswith("https://") or not host:
        return False
    return all(ipaddress.ip_address(a[4][0].split("%")[0]).is_global for a in socket.getaddrinfo(host, 443))


class _Veilig(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not _openbaar(newurl):
            raise ValueError("doorverwijzing naar een niet-openbaar adres")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def haal_document(url, map_):
    """Bewaart één document en geeft de vingerafdruk terug. Een webpagina wordt als zodanig gemeld."""
    if not _openbaar(url):
        raise ValueError("geen openbaar https-adres")
    req = urllib.request.Request(url, headers={"User-Agent": "zorg-dienst/2.0"})
    with urllib.request.build_opener(_Veilig).open(req, timeout=60) as r:
        inhoud = r.read(MAX_DOC + 1)
    if len(inhoud) > MAX_DOC:
        raise ValueError("document is groter dan 30 MB")
    pdf = inhoud[:5] == b"%PDF-"
    if not pdf and b"<html" not in inhoud[:4000].lower():
        raise ValueError("geen pdf en geen webpagina")
    sha = hashlib.sha256(inhoud).hexdigest()
    naam = f"{sha[:20]}.{'pdf' if pdf else 'html'}"
    pad = Path(map_) / naam
    pad.parent.mkdir(parents=True, exist_ok=True)
    if not pad.exists():
        tmp = pad.with_suffix(".tmp")
        tmp.write_bytes(inhoud)
        os.replace(tmp, pad)
    return {"bestand": naam, "soort": "pdf" if pdf else "webpagina", "sha256": sha, "bytes": len(inhoud), "bewaard": nu()}


class Opslag:
    """Vastgezette jaren en aangevinkte zorg; blijft op de NAS staan."""

    POSTEN = ("basis", "aanvullend", "eigenrisico", "zelf")

    def __init__(self, pad):
        self.pad, self.slot = Path(pad), threading.Lock()
        self.pad.parent.mkdir(parents=True, exist_ok=True)
        self.d = {"jaren": {}, "profiel": None}
        if self.pad.exists():
            self.d.update(json.loads(self.pad.read_text("utf-8")))   # kapot bestand: stoppen, niet overschrijven

    def _schrijf(self):
        schrijf_json(self.pad, self.d)

    @classmethod
    def _bedragen(cls, b):
        if not isinstance(b, dict):
            raise ValueError("bedragen ontbreken")
        uit = {}
        for k in cls.POSTEN:
            v = b.get(k)
            if v is None:
                uit[k] = None
            elif isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= 10_000_000:
                uit[k] = v
            else:
                raise ValueError(f"ongeldig bedrag bij {k}")
        return uit

    @staticmethod
    def _jaar(j):
        if not isinstance(j, int) or isinstance(j, bool) or not 2006 <= j <= 2100:
            raise ValueError("ongeldig jaar")
        return str(j)

    def vastzetten(self, o):
        j, b = self._jaar(o.get("jaar")), self._bedragen(o.get("begroot"))
        if b["basis"] is None:
            raise ValueError("premie basisverzekering ontbreekt")
        with self.slot:
            r = self.d["jaren"].setdefault(j, {})
            if r.get("begroot"):
                raise ValueError(f"{j} staat al vast; maak het eerst los")
            r.update(begroot=b, keuze=str(o.get("keuze") or "")[:600], polisId=str(o.get("polisId") or "")[:100],
                     pakketIds=[str(x)[:100] for x in (o.get("pakketIds") or [])[:12]], delen=self._delen(o.get("delen")),
                     onzeker=[str(x)[:200] for x in (o.get("onzeker") or [])[:12]],
                     bronnen=[{"t": str(x.get("t"))[:160], "u": str(x.get("u"))[:300], "d": str(x.get("d") or "")[:80]}
                              for x in (o.get("bronnen") or [])[:12] if str(x.get("u", "")).startswith("https://")],
                     dataset=str(o.get("dataset") or "")[:20], vastgezet=nu())
            self._schrijf()

    @staticmethod
    def _delen(l):
        """Losse prijzen per polis en pakket, zodat later te zien is waaruit de premie bestond."""
        uit = []
        for x in (l or [])[:16]:
            c = x.get("cent")
            if not isinstance(c, int) or isinstance(c, bool) or not 0 <= c <= 1_000_000:
                raise ValueError("ongeldige deelprijs")
            uit.append({"wie": str(x.get("wie"))[:40], "wat": str(x.get("wat"))[:160], "cent": c})
        return uit

    def voorwaarden(self, jaar, docs):
        with self.slot:
            r = self.d["jaren"].get(str(jaar))
            if r and r.get("begroot"):
                r["voorwaarden"] = docs
                self._schrijf()

    def losmaken(self, o):
        j = self._jaar(o.get("jaar"))
        with self.slot:
            r = self.d["jaren"].get(j)
            if not r or not r.get("begroot"):
                raise ValueError(f"{j} staat niet vast")
            echt = {k: r[k] for k in ("werkelijk", "omschrijving", "werkelijk_op") if k in r}
            if echt:
                self.d["jaren"][j] = echt
            else:
                del self.d["jaren"][j]
            self._schrijf()

    def werkelijk(self, o):
        j, b = self._jaar(o.get("jaar")), self._bedragen(o.get("werkelijk"))
        with self.slot:
            r = self.d["jaren"].setdefault(j, {})
            if all(v is None for v in b.values()):
                for k in ("werkelijk", "omschrijving", "werkelijk_op"):
                    r.pop(k, None)
                if not r:
                    del self.d["jaren"][j]
            else:
                r.update(werkelijk=b, omschrijving=str(o.get("omschrijving") or "")[:200], werkelijk_op=nu())
            self._schrijf()

    def profiel(self, o):
        p = o.get("profiel")
        if not isinstance(p, dict) or len(json.dumps(p)) > 8000:
            raise ValueError("ongeldig profiel")
        with self.slot:
            self.d["profiel"] = p
            self._schrijf()


def lees_extra(naam="extra_bronnen.json"):
    """Met de hand gecontroleerde gegevens. Niet live; elk onderdeel heeft een bron en een datum."""
    p = Path(os.environ.get("ZORG_DATA", "/data")) / naam
    p = p if p.exists() else HIER / naam
    try:
        return json.loads(p.read_text("utf-8")) if p.exists() else None
    except ValueError as e:
        log.error("%s onleesbaar: %s", p, e)
        return None


class Dienst:
    def __init__(self, stuur, opslag, archief, mcp=None, controle=haal_controle, document=haal_document):
        self.stuur, self.opslag, self.archief = stuur, opslag, archief
        self.mcp, self.controle, self.document = mcp or McpClient(), controle, document
        self.fout, self.gelukt, self.gestart = None, None, 0
        self.live, self.controles = set(), {}
        self.ophalen = threading.Lock()

    # ── gegevens ──
    def aanvullend(self, jaar):
        """Pakketten uit de MCP-bron, aangevuld met officiële gegevens van merken die daar ontbreken."""
        eigen = self.archief.jaren[jaar]["aanvullend"]
        er = {p["vid"] for p in eigen}
        hand = lees_extra("pakketten_handmatig.json") or {}
        return eigen + [p for p in hand.get(jaar, []) if p["vid"] not in er]

    def beeld(self):
        return {"opgehaald": self.gelukt, "fout": self.fout, "bron": MCP_URL, "extra": lees_extra(),
                "jaren": {j: {**d, "aanvullend": self.aanvullend(j), "live": j in self.live, "controle": self.controles.get(j)}
                          for j, d in self.archief.jaren.items()},
                "wijzigingen": self.archief.wijzigingen()}

    def meld_data(self):
        """Ingepakt, want uitgepakt is het bijna 1 MB en dat is te veel voor een sensor."""
        ruw = json.dumps(self.beeld(), ensure_ascii=False, separators=(",", ":")).encode()
        self.stuur("data", self.gelukt or "onbekend", {
            "fout": self.fout, "opgehaald": self.gelukt, "bron": MCP_URL, "jaren": sorted(self.archief.jaren),
            "gz": base64.b64encode(gzip.compress(ruw, 9, mtime=0)).decode()})
        self.schrijf_agent()

    def schrijf_agent(self):
        """Bestand voor de zorgagent in de AI-supervisor: alleen marktgegevens en totalen, geen aangevinkte zorg."""
        jaren = {}
        for j, d in self.archief.jaren.items():
            pk, c = self.aanvullend(j), (self.controles.get(j) or {}).get("per", {})
            met = {p["vid"] for p in pk}
            jaren[j] = {
                "dataset": d["dataset"], "opgehaald": d["opgehaald"], "live": j in self.live, "wet": d["wet"],
                "basispolissen": len(d["basis"]), "pakketten": len(pk),
                "zonder_pakketten": sorted({p["label"] for p in d["basis"] if p["vid"] not in met}),
                "laagste_basis": [{"id": p["id"], "naam": f"{p['label']} {p['naam']}", "cent": p["er"].get("0"), "url": p["url"]} for p in d["basis"][:5]],
                "controle": {s: sum(x["st"] == s for x in c.values()) for s in ("gelijk", "verschil", "niet gevonden")} if c else None,
                "verschillen": [k for k, x in c.items() if x["st"] == "verschil"]}
        vast = {j: {"begroot": r.get("begroot"), "werkelijk": r.get("werkelijk"), "polisId": r.get("polisId"), "pakketIds": r.get("pakketIds"),
                    "voorwaarden_bewaard": sum("bestand" in v for v in r.get("voorwaarden") or [])} for j, r in self.opslag.d["jaren"].items()}
        schrijf_json(self.archief.map / "uitvoer" / "zorg.json", {
            "versie": 1, "tijd": nu(), "bron": MCP_URL, "opgehaald": self.gelukt, "fout": self.fout, "jaren": jaren, "vastgezet": vast,
            "wijzigingen": [{"id": k, "van": v[-2]["c"], "naar": v[-1]["c"], "datum": v[-1]["d"], "dekking_gewijzigd": v[-1]["v"] != v[-2]["v"]}
                            for k, v in sorted(self.archief.wijzigingen().items(), key=lambda x: x[1][-1]["d"], reverse=True)[:50]]})

    def meld_jaren(self):
        self.stuur("jaren", str(len(self.opslag.d["jaren"])), self.opslag.d)
        self.schrijf_agent()

    def ververs(self):
        if not self.ophalen.acquire(blocking=False):
            return
        try:
            self.gestart, live, fouten = time.time(), set(), []
            j0 = datetime.now().year
            for j in (j0 - 1, j0, j0 + 1):
                try:
                    versie = (self.mcp.tool("get_wettelijke_parameters", {"jaar": j}).get("meta") or {}).get("datasetVersie")
                    oud = self.archief.jaren.get(str(j))
                    if not (oud and versie and oud["dataset"] == versie and oud.get("vorm") == VORM):
                        self.archief.bewaar(str(j), haal_jaar(self.mcp, j))
                    live.add(str(j))
                except McpFout as e:
                    if "niet ondersteund" not in str(e):
                        fouten.append(f"{j}: {e}")
                except (KeyError, TypeError) as e:
                    fouten.append(f"{j}: onverwachte vorm van het antwoord ({e!r})")
            for j in live:
                d = self.archief.jaren[j]
                try:
                    if d["wet"]["er"]:
                        rijen = self.controle(int(j), d["wet"]["er"])
                        self.controles[j] = controleer(d["basis"], rijen) if rijen else None
                except (OSError, ValueError, KeyError) as e:      # tweede bron weg is geen reden om niets te tonen
                    log.warning("controle %s: %s", j, e)
                    self.controles[j] = {"per": {}, "alleen_daar": [], "bron": CONTROLE_URL, "fout": str(e)[:120], "tijd": nu()}
            self.fout = "; ".join(fouten) or (None if live else "bron geeft geen enkel jaar terug")
            if not self.fout:
                self.live, self.gelukt = live, nu()
            log.info("opgehaald: %s fout=%s", sorted(live), self.fout)
            self.meld_data()
        finally:
            self.ophalen.release()

    def bewaar_voorwaarden(self, jaar, ids):
        """Haalt de brondocumenten van polis en pakketten op. Wat niet lukt, wordt met reden genoteerd."""
        d, docs = self.archief.jaren.get(str(jaar)), {}
        if not d:
            return
        for p in [*d["basis"], *self.aanvullend(str(jaar))]:
            if p["id"] in ids:
                for b in [d["bronnen"][i] for i in p.get("bron") or []] or [
                        {"titel": f"{p['label']} {p['naam']}", "url": u, "datum": p.get("peil")} for u in dict.fromkeys([p["url"], *p.get("doc", [])])]:
                    docs.setdefault(b["url"], {"titel": b["titel"], "url": b["url"], "datum": b.get("datum"), "bij": []})["bij"].append(f"{p['label']} {p['naam']}")
        for x in docs.values():
            try:
                x.update(self.document(x["url"], self.archief.map / "voorwaarden" / str(jaar)))
            except (OSError, ValueError) as e:
                code = getattr(e, "code", None)
                weg = code == 404 or "notfound" in (getattr(e, "url", None) or "")
                x["fout"] = ("het document staat niet meer op dit adres" if weg else
                             f"de site weigert automatisch ophalen (code {code})" if code in (401, 403, 429) else
                             "site niet bereikbaar" if isinstance(e, OSError) else str(e)[:160])
        self.opslag.voorwaarden(jaar, list(docs.values()))
        self.meld_jaren()

    # ── opdrachten van de kaart ──
    def opdracht(self, ruw):
        oid = None
        try:
            o = json.loads(ruw)
            if not isinstance(o, dict):
                raise ValueError("opdracht is geen object")
            oid, soort = str(o.get("id") or "")[:40], o.get("soort")
            if soort in ("vastzetten", "losmaken", "werkelijk", "profiel"):
                getattr(self.opslag, soort)(o)
                self.meld_jaren()
                self.klaar(oid, soort, {"ok": True})
                if soort == "vastzetten":
                    r = self.opslag.d["jaren"][str(o["jaar"])]
                    self.bewaar_voorwaarden(o["jaar"], {r["polisId"], *r["pakketIds"]})
            elif soort == "ververs":
                if time.time() - self.gestart < MIN_VERVERS_S:
                    raise ValueError("minder dan 5 minuten geleden al opgehaald")
                threading.Thread(target=self.ververs, daemon=True).start()
                self.klaar(oid, soort, {"ok": True})
            elif soort == "vergelijk_jaren":
                pid = str(o.get("polisId"))
                if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,99}", pid):
                    raise ValueError("ongeldige polis")
                r = self.mcp.tool("vergelijk_jaren", {"polisId": pid, "jaarA": int(o["jaarA"]), "jaarB": int(o["jaarB"])})
                self.klaar(oid, soort, {"ok": True, "data": r["data"], "bronnen": [_bron(b) for b in r.get("bronnen") or []],
                                        "dataset": (r.get("meta") or {}).get("datasetVersie")})
            else:
                raise ValueError("onbekende opdracht")
        except (ValueError, KeyError, TypeError, AttributeError, McpFout) as e:
            self.klaar(oid, "fout", {"ok": False, "fout": str(e)[:300]})

    def klaar(self, oid, soort, d):
        self.stuur("antwoord", nu(), {"id": oid, "soort": soort, **d})


def ontdekking(naam):
    return {"name": SENSOREN[naam], "unique_id": f"zorg_{naam}", "default_entity_id": f"sensor.zorg_{naam}",
            "state_topic": f"zorg/{naam}/stand", "json_attributes_topic": f"zorg/{naam}/attributen",
            "availability_topic": "zorg/status", "icon": "mdi:hospital-box-outline",
            "device": {"identifiers": ["zorg_dienst"], "name": "Zorg-dienst"}}


def main():
    import paho.mqtt.client as mqtt
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="zorg_dienst")
    if os.environ.get("MQTT_USER"):
        c.username_pw_set(os.environ["MQTT_USER"], os.environ.get("MQTT_PASS"))
    c.will_set("zorg/status", "offline", qos=1, retain=True)

    def stuur(naam, stand, attr):
        c.publish(f"zorg/{naam}/attributen", json.dumps(attr, ensure_ascii=False, separators=(",", ":")), qos=1, retain=True)
        c.publish(f"zorg/{naam}/stand", stand, qos=1, retain=True)

    data = Path(os.environ.get("ZORG_DATA", "/data"))
    d = Dienst(stuur, Opslag(data / "zorg.json"), Archief(data))
    import zorg_server
    threading.Thread(target=zorg_server.start, args=(d,), daemon=True).start()

    def verbonden(cl, _u, _f, reden, _p):
        if reden.is_failure:
            log.error("MQTT geweigerd: %s", reden)
            return
        for n in SENSOREN:
            cl.publish(f"homeassistant/sensor/zorg_{n}/config", json.dumps(ontdekking(n)), qos=1, retain=True)
        cl.publish("zorg/status", "online", qos=1, retain=True)
        cl.subscribe("zorg/opdracht", qos=1)
        d.meld_jaren()
        if d.archief.jaren:
            d.meld_data()        # na een herstart meteen de bewaarde stand tonen

    def bericht(_c, _u, m):
        if not m.retain:       # een bewaarde opdracht nooit opnieuw uitvoeren
            threading.Thread(target=d.opdracht, args=(m.payload,), daemon=True).start()

    c.on_connect, c.on_message = verbonden, bericht
    c.connect(os.environ.get("MQTT_HOST", "127.0.0.1"), int(os.environ.get("MQTT_PORT", "1883")))
    c.loop_start()
    while True:
        d.ververs()
        time.sleep(VERVERS_S if not d.fout else 900)


if __name__ == "__main__":
    from zorg_dienst import main as begin      # zelfde module als zorg_server gebruikt, anders zijn het twee soorten McpFout
    begin()
