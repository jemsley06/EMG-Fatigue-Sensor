# Build context is the repository root:  fly deploy -c fly.worker.toml
FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY worker/requirements.txt worker/requirements.txt
RUN pip install --no-cache-dir -r worker/requirements.txt
COPY emg/__init__.py emg/metrics.py emg/session.py emg/
COPY worker/ worker/
RUN useradd --create-home app
USER app
EXPOSE 8080
CMD ["python", "-m", "worker.main"]
