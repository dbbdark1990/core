FROM python:3.13-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY zorg_dienst.py zorg_server.py pakketten_handmatig.json documenten_hersteld.json ./
USER 1000:1000
CMD ["python", "-u", "zorg_dienst.py"]
