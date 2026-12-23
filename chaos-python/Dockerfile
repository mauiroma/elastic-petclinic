# Python 3.12: it must match the interpreter the operator auto-instrumentation image was built for (native wheels)
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /srv
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY app app
USER 1000
EXPOSE 8080
# No OpenTelemetry here: the OpenTelemetry Operator injects the Python auto-instrumentation at startup.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8080"]
